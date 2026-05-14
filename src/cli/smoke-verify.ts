import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const server = createServer((request, response) => {
  if (request.url === "/api/invites") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }

  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html>
    <html>
      <head>
        <title>Clawflow Invite Smoke</title>
      </head>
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
const clawflowPort = await findFreePort();
const smokeDir = path.resolve(process.cwd(), "artifacts", "smoke-verify");
mkdirSync(smokeDir, { recursive: true });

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

try {
  const cliPath = path.resolve(process.cwd(), "dist", "cli", "clawflow.js");
  const result = await runCli([
    cliPath,
    "verify",
    "--base-url",
    baseUrl,
    "--timeout-ms",
    "15000",
    "--expect-title",
    "Invite Smoke",
    "--expect-markers",
    expectationPath,
    "--flow-file",
    flowPath,
    "--generate-repro"
  ], { CLAWFLOW_PORT: String(clawflowPort) });

  if (result.status !== 0) {
    throw new Error(`verify command failed:\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }

  const output = JSON.parse(result.stdout) as {
    verdict?: string;
    app_identity?: { title?: string; title_matched?: boolean };
    issues?: Array<{ id: string; type: string }>;
    summaries?: Array<{ missing_signals?: string[] }>;
    repros?: Array<{ repro?: { steps?: Array<{ action: string; value?: string }> } }>;
  };

  if (output.verdict !== "failed") {
    throw new Error(`Expected failed verify verdict. Found: ${JSON.stringify(output, null, 2)}`);
  }
  if (output.app_identity?.title !== "Clawflow Invite Smoke" || output.app_identity.title_matched !== true) {
    throw new Error(`Expected verify output to include matched app identity. Found: ${JSON.stringify(output.app_identity, null, 2)}`);
  }
  if (!output.issues?.some((issue) => issue.type === "feature_expectation_failed")) {
    throw new Error(`Expected feature expectation issue. Found: ${JSON.stringify(output, null, 2)}`);
  }
  if (!output.summaries?.some((summary) => summary.missing_signals?.some((signal) => signal.includes("invite.submit.success_visible")))) {
    throw new Error(`Expected missing success marker summary. Found: ${JSON.stringify(output.summaries, null, 2)}`);
  }
  if (!output.repros?.some((entry) => entry.repro?.steps?.some((step) => step.action === "fill" && step.value === "teammate@example.test"))) {
    throw new Error(`Expected generated repro to include scripted fill value. Found: ${JSON.stringify(output.repros, null, 2)}`);
  }

  const invalidResult = await runCli([
    cliPath,
    "verify",
    "--base-url",
    baseUrl,
    "--expect-markers",
    expectationPath,
    "--expectation-file",
    expectationPath
  ], { CLAWFLOW_PORT: String(clawflowPort) });
  if (invalidResult.status === 0 || !invalidResult.stderr.includes("Use either --expectation-file or --expect-markers")) {
    throw new Error(`Expected conflicting expectation flags to fail. Found:\nstdout:\n${invalidResult.stdout}\nstderr:\n${invalidResult.stderr}`);
  }

  const wrongTitleResult = await runCli([
    cliPath,
    "verify",
    "--base-url",
    baseUrl,
    "--expect-title",
    "Different App",
    "--expect-markers",
    expectationPath,
    "--flow-file",
    flowPath
  ], { CLAWFLOW_PORT: String(clawflowPort) });
  if (wrongTitleResult.status !== 0) {
    throw new Error(`Expected wrong title check to return a failed JSON verdict, not a CLI error. Found:\nstdout:\n${wrongTitleResult.stdout}\nstderr:\n${wrongTitleResult.stderr}`);
  }
  const wrongTitleOutput = JSON.parse(wrongTitleResult.stdout) as { verdict?: string; stage?: string; app_identity?: { title_matched?: boolean } };
  if (wrongTitleOutput.verdict !== "failed" || wrongTitleOutput.stage !== "app_identity" || wrongTitleOutput.app_identity?.title_matched !== false) {
    throw new Error(`Expected wrong title check to fail at app_identity stage. Found: ${JSON.stringify(wrongTitleOutput, null, 2)}`);
  }

  const invalidArtifactList = await runCli([
    cliPath,
    "artifact",
    "list"
  ], { CLAWFLOW_PORT: String(clawflowPort) });
  if (invalidArtifactList.status === 0 || !invalidArtifactList.stderr.includes("Usage: clawflow artifact list --owner-type")) {
    throw new Error(`Expected artifact list usage error. Found:\nstdout:\n${invalidArtifactList.stdout}\nstderr:\n${invalidArtifactList.stderr}`);
  }

  const agentBrowserResult = await runCli([
    cliPath,
    "verify",
    "--base-url",
    baseUrl,
    "--timeout-ms",
    "15000",
    "--expect-markers",
    expectationPath,
    "--agent-browser"
  ], { CLAWFLOW_PORT: String(clawflowPort) });
  if (agentBrowserResult.status !== 0) {
    throw new Error(`Expected agent-browser handoff to succeed. Found:\nstdout:\n${agentBrowserResult.stdout}\nstderr:\n${agentBrowserResult.stderr}`);
  }
  const handoff = JSON.parse(agentBrowserResult.stdout) as {
    stage?: string;
    session?: { id?: string; browser_cdp_port?: number };
    cdp_check?: { status?: string; observed_urls?: string[] };
    agent_browser?: { commands?: string[] };
  };
  if (handoff.stage !== "agent_browser_handoff" || handoff.cdp_check?.status !== "matched") {
    throw new Error(`Expected matched agent-browser handoff. Found: ${JSON.stringify(handoff, null, 2)}`);
  }
  if (handoff.cdp_check.observed_urls?.length !== 1 || !handoff.cdp_check.observed_urls[0]?.startsWith(baseUrl)) {
    throw new Error(`Expected handoff to expose exactly one app page target. Found: ${JSON.stringify(handoff.cdp_check, null, 2)}`);
  }
  if (!handoff.session?.id || !handoff.session.browser_cdp_port) {
    throw new Error(`Expected handoff to include session id and CDP port. Found: ${JSON.stringify(handoff, null, 2)}`);
  }
  if (!handoff.agent_browser?.commands?.some((command) => command.includes(`--cdp ${handoff.session?.browser_cdp_port}`))) {
    throw new Error(`Expected handoff commands to include the CDP port. Found: ${JSON.stringify(handoff.agent_browser, null, 2)}`);
  }
  const completeHandoff = await runCli([
    cliPath,
    "session",
    "complete",
    "--session-id",
    handoff.session.id
  ], { CLAWFLOW_PORT: String(clawflowPort) });
  if (completeHandoff.status !== 0) {
    throw new Error(`Expected handoff session completion to succeed. Found:\nstdout:\n${completeHandoff.stdout}\nstderr:\n${completeHandoff.stderr}`);
  }
  const completedHandoff = JSON.parse(completeHandoff.stdout) as {
    evaluations?: Array<{ status?: string; missing_signals?: unknown[] }>;
    completion?: { marker_count?: number; inconclusive_reason?: string };
  };
  if (!completedHandoff.evaluations?.some((evaluation) => evaluation.status === "inconclusive" && (evaluation.missing_signals?.length ?? 0) > 0)) {
    throw new Error(`Expected undriven handoff completion to report an inconclusive evaluation with missing signals. Found: ${JSON.stringify(completedHandoff, null, 2)}`);
  }
  if (completedHandoff.completion?.marker_count !== 0 || !completedHandoff.completion.inconclusive_reason) {
    throw new Error(`Expected undriven handoff completion to include a no-marker inconclusive reason. Found: ${JSON.stringify(completedHandoff.completion, null, 2)}`);
  }

  console.log(JSON.stringify(output, null, 2));
} finally {
  server.close();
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
          reject(new Error("Could not allocate a Clawflow smoke port."));
          return;
        }
        resolve(port);
      });
    });
  });
}
