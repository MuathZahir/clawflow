import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DAEMON_CAPABILITIES,
  ISSUE_REPRO_DAEMON_CAPABILITIES
} from "../daemon/capabilities.js";

const smokeDir = path.resolve(process.cwd(), "artifacts", "smoke-daemon");
mkdirSync(smokeDir, { recursive: true });

const cliPath = path.resolve(process.cwd(), "dist", "cli", "clawflow.js");

const daemonLifecycle = await exerciseDaemonLifecycle();
const staleOwnedRestart = await exerciseOwnedStaleRestart();
const unsafeRefusal = await exerciseUnsafeRefusal();

console.log(JSON.stringify({ daemon_lifecycle: daemonLifecycle, stale_owned_restart: staleOwnedRestart, unsafe_refusal: unsafeRefusal }, null, 2));

async function exerciseDaemonLifecycle(): Promise<unknown> {
  const port = await findFreePort();
  const env = { CLAWFLOW_PORT: String(port) };

  try {
    const started = parseDaemonResponse(await runCli([cliPath, "daemon", "start"], env), "daemon start");
    expectCompatible(started.daemon, "daemon start");

    const restarted = parseDaemonResponse(await runCli([cliPath, "daemon", "restart"], env), "daemon restart");
    expectCompatible(restarted.daemon, "daemon restart");
    if (!started.daemon.pid || !restarted.daemon.pid || started.daemon.pid === restarted.daemon.pid) {
      throw new Error(`Expected daemon restart to replace the process. Found start=${started.daemon.pid} restart=${restarted.daemon.pid}`);
    }

    const status = parseDaemonResponse(await runCli([cliPath, "daemon", "status"], env), "daemon status");
    expectCompatible(status.daemon, "daemon status");

    return { port, start_pid: started.daemon.pid, restart_pid: restarted.daemon.pid, capabilities: status.daemon.capabilities };
  } finally {
    await stopDaemonIfRunning(port);
  }
}

async function exerciseOwnedStaleRestart(): Promise<unknown> {
  const app = await startVerifyApp();
  const daemonPort = await findFreePort();
  const env = { CLAWFLOW_PORT: String(daemonPort) };
  const ownedScriptPath = path.join(smokeDir, "owned-stale", "src", "api", "server.js");
  const ownedProcess = await startFakeDaemon(ownedScriptPath, daemonPort);

  try {
    const result = await runCli([
      cliPath,
      "verify",
      "--base-url",
      app.baseUrl,
      "--timeout-ms",
      "15000",
      "--expect-markers",
      app.expectationPath,
      "--flow-file",
      app.flowPath,
      "--generate-repro"
    ], env);

    if (result.status !== 0) {
      throw new Error(`Expected stale Clawflow-owned daemon to restart cleanly.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    }

    const output = JSON.parse(result.stdout) as {
      verdict?: string;
      issues?: Array<{ type: string }>;
      repros?: Array<{ repro?: { steps?: Array<{ action?: string; value?: string }> } }>;
    };
    if (output.verdict !== "failed") {
      throw new Error(`Expected verify verdict failed after restart. Found: ${JSON.stringify(output, null, 2)}`);
    }
    if (!output.issues?.some((issue) => issue.type === "feature_expectation_failed")) {
      throw new Error(`Expected feature expectation failure after restart. Found: ${JSON.stringify(output, null, 2)}`);
    }
    if (!output.repros?.some((entry) => entry.repro?.steps?.some((step) => step.action === "fill" && step.value === "teammate@example.test"))) {
      throw new Error(`Expected generated repro to preserve the scripted fill step. Found: ${JSON.stringify(output.repros, null, 2)}`);
    }

    await waitForExit(ownedProcess, 5000, "owned stale daemon");

    const status = parseDaemonResponse(await runCli([cliPath, "daemon", "status"], env), "daemon status after stale restart");
    expectCompatible(status.daemon, "daemon status after stale restart");

    return {
      port: daemonPort,
      restarted_pid: status.daemon.pid,
      verdict: output.verdict
    };
  } finally {
    app.server.close();
    await stopDaemonIfRunning(daemonPort);
    await forceStopProcess(ownedProcess.pid);
  }
}

async function exerciseUnsafeRefusal(): Promise<unknown> {
  const daemonPort = await findFreePort();
  const env = { CLAWFLOW_PORT: String(daemonPort) };
  const scriptPath = path.join(smokeDir, "unrelated-listener.js");
  const unrelatedProcess = await startFakeDaemon(scriptPath, daemonPort);

  try {
    const result = await runCli([cliPath, "issue", "generate-repro", "--issue-id", "iss_fake"], env);
    if (result.status === 0) {
      throw new Error(`Expected unrelated process on the daemon port to fail.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    }

    const missing = ISSUE_REPRO_DAEMON_CAPABILITIES.filter((capability) => capability !== "control_api");
    if (!result.stderr.includes(missing.join(", "))) {
      throw new Error(`Expected missing capability error. Found stderr:\n${result.stderr}`);
    }
    if (!result.stderr.includes("I could not verify that the process")) {
      throw new Error(`Expected ownership refusal in stderr. Found:\n${result.stderr}`);
    }
    if (!(await isProcessAlive(unrelatedProcess.pid))) {
      throw new Error("Expected unrelated listener to remain alive after refusal.");
    }

    return { port: daemonPort, refused: true };
  } finally {
    await forceStopProcess(unrelatedProcess.pid);
  }
}

function parseDaemonResponse(
  result: { status: number | null; stdout: string; stderr: string },
  label: string
): { daemon: { pid?: number; compatible?: boolean; capabilities?: string[]; missing_capabilities?: string[] } } {
  if (result.status !== 0) {
    throw new Error(`${label} failed.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  return JSON.parse(result.stdout) as { daemon: { pid?: number; compatible?: boolean; capabilities?: string[]; missing_capabilities?: string[] } };
}

function expectCompatible(
  daemon: { compatible?: boolean; capabilities?: string[]; missing_capabilities?: string[] },
  label: string
): void {
  if (!daemon.compatible) {
    throw new Error(`${label} should report a compatible daemon. Found: ${JSON.stringify(daemon, null, 2)}`);
  }
  for (const capability of DAEMON_CAPABILITIES) {
    if (!daemon.capabilities?.includes(capability)) {
      throw new Error(`${label} did not report capability ${capability}. Found: ${JSON.stringify(daemon, null, 2)}`);
    }
  }
}

async function startVerifyApp(): Promise<{
  baseUrl: string;
  expectationPath: string;
  flowPath: string;
  server: ReturnType<typeof createServer>;
}> {
  const server = createServer((request, response) => {
    if (request.url === "/api/invites") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html>
      <html>
        <body>
          <main>
            <label>Email <input data-testid="invite-email" aria-label="Email" /></label>
            <button data-testid="invite-submit">Send invite</button>
            <p id="status">Ready</p>
          </main>
          <script>
            function marker(name, phase, data = {}) {
              console.info("[clawflow:marker]", JSON.stringify({
                feature: "invite_teammates",
                name,
                phase,
                data
              }));
            }

            document.querySelector('[data-testid="invite-submit"]').addEventListener('click', async () => {
              marker("invite.submit.started", "start");
              const response = await fetch('/api/invites', { method: 'POST' });
              if (response.ok) {
                marker("invite.submit.api_succeeded", "checkpoint", { status: response.status });
                document.querySelector('#status').textContent = "Still working";
                return;
              }
              marker("invite.submit.failed", "failure", { status: response.status });
            });
          </script>
        </body>
      </html>`);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not bind verify smoke server.");
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const expectationPath = path.join(smokeDir, "marker-expectation.json");
  const flowPath = path.join(smokeDir, "flow.json");
  writeFileSync(
    expectationPath,
    JSON.stringify(
      {
        feature: "invite_teammates",
        intent: "A user can invite a teammate and see confirmation.",
        expect: [
          "invite.submit.started",
          "invite.submit.api_succeeded",
          "invite.submit.success_visible"
        ],
        fail_on: ["invite.submit.failed"]
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(
    flowPath,
    JSON.stringify(
      {
        actions: [
          { action: "fill", locator: { kind: "testId", testId: "invite-email" }, value: "teammate@example.test" },
          { action: "click", locator: { kind: "testId", testId: "invite-submit" } },
          { action: "wait", ms: 500 }
        ]
      },
      null,
      2
    ),
    "utf8"
  );

  return { baseUrl, expectationPath, flowPath, server };
}

async function startFakeDaemon(scriptPath: string, port: number): Promise<ReturnType<typeof spawn>> {
  mkdirSync(path.dirname(scriptPath), { recursive: true });
  writeFileSync(
    scriptPath,
    `import { createServer } from "node:http";
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT);
const server = createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok" }));
    return;
  }
  response.writeHead(503, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "stale test daemon" }));
});
server.listen(port, host);
`,
    "utf8"
  );

  const child = spawn(process.execPath, [scriptPath], {
    cwd: process.cwd(),
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"]
  });
  child.stderr.setEncoding("utf8");
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  await waitForHealth(port);
  if (stderr.trim() !== "") {
    throw new Error(`Fake daemon failed to start: ${stderr}`);
  }
  return child;
}

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for listener on port ${port}.`);
}

function runCli(
  args: string[],
  env: Record<string, string>
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : undefined;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        if (!port) {
          reject(new Error("Could not allocate a smoke port."));
          return;
        }
        resolve(port);
      });
    });
  });
}

async function stopDaemonIfRunning(port: number): Promise<void> {
  try {
    const status = await runCli([cliPath, "daemon", "status"], { CLAWFLOW_PORT: String(port) });
    if (status.status !== 0) {
      return;
    }
    const payload = JSON.parse(status.stdout) as { daemon?: { pid?: number; running?: boolean } };
    if (payload.daemon?.running && payload.daemon.pid) {
      await forceStopProcess(payload.daemon.pid);
    }
  } catch {
    // best-effort cleanup
  }
}

async function forceStopProcess(pid: number | undefined): Promise<void> {
  if (!pid || !(await isProcessAlive(pid))) {
    return;
  }

  if (os.platform() === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
    return;
  }

  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // best-effort cleanup
  }
}

async function waitForExit(child: ReturnType<typeof spawn>, timeoutMs: number, label: string): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }

  const result = await Promise.race([
    once(child, "close").then(() => "closed"),
    sleep(timeoutMs).then(() => "timeout")
  ]);
  if (result !== "closed") {
    throw new Error(`Timed out waiting for ${label} to exit.`);
  }
}

async function isProcessAlive(pid: number | undefined): Promise<boolean> {
  if (!pid) {
    return false;
  }

  if (os.platform() === "win32") {
    const result = spawnSync("tasklist", ["/FI", `PID eq ${pid}`], {
      encoding: "utf8",
      windowsHide: true
    });
    return result.status === 0 && result.stdout.includes(String(pid));
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
