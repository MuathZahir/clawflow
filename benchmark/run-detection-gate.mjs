// Deterministic detection gate for the clawflow escaped-bug benchmark.
//
// For each seeded-bug flow in examples/invite-demo it:
//   1. boots the demo server on a unique port
//   2. scripts the user interaction via `clawflow verify --flow-file`
//   3. checks whether clawflow flagged the seeded runtime bug
//
// This does NOT use an LLM. It proves the expectation contracts actually
// detect each bug, which is the validity precondition for the agent trials.

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const demoServer = join(repoRoot, "examples", "invite-demo", "server.mjs");
const cli = join(repoRoot, "dist", "cli", "clawflow.js");
const expectationsDir = join(repoRoot, "benchmark", "expectations");

const FLOWS = {
  invite: [
    { action: "fill", locator: { kind: "testId", testId: "invite-email" }, value: "teammate@example.com" },
    { action: "click", locator: { kind: "testId", testId: "invite-submit" } },
    { action: "wait", load_state: "networkidle" },
    { action: "wait", ms: 500 }
  ],
  project: [
    { action: "fill", locator: { kind: "testId", testId: "project-name" }, value: "Northstar Mobile Launch" },
    { action: "click", locator: { kind: "testId", testId: "project-submit" } },
    { action: "wait", load_state: "networkidle" },
    { action: "wait", ms: 500 }
  ],
  checkout: [
    { action: "click", locator: { kind: "testId", testId: "checkout-submit" } },
    { action: "wait", load_state: "networkidle" },
    { action: "wait", ms: 800 }
  ],
  export: [
    { action: "click", locator: { kind: "testId", testId: "export-submit" } },
    { action: "wait", load_state: "networkidle" },
    { action: "wait", ms: 500 }
  ],
  support: [
    { action: "click", locator: { kind: "testId", testId: "support-submit" } },
    { action: "wait", load_state: "networkidle" },
    { action: "wait", ms: 500 }
  ]
};

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, shell: false });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function startDemo(port) {
  const child = spawn(process.execPath, [demoServer], {
    env: { ...process.env, PORT: String(port) },
    stdio: "ignore"
  });
  return child;
}

async function waitForServer(port, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function gateFlow(flow, port, tmp) {
  const server = startDemo(port);
  try {
    if (!(await waitForServer(port))) {
      return { flow, detected: false, error: "demo server did not start" };
    }
    const flowFile = join(tmp, `${flow}.flow.json`);
    writeFileSync(flowFile, JSON.stringify(FLOWS[flow]));
    const expectationFile = join(expectationsDir, `${flow}.json`);

    const { stdout, stderr } = await run(process.execPath, [
      cli, "verify",
      "--base-url", `http://127.0.0.1:${port}`,
      "--expectation-file", expectationFile,
      "--flow-file", flowFile,
      "--generate-repro"
    ], { cwd: repoRoot });

    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { flow, detected: false, error: `unparseable CLI output: ${stderr.slice(0, 200) || stdout.slice(0, 200)}` };
    }

    const issues = parsed.issues ?? [];
    const evaluations = parsed.evaluations ?? [];
    const failedEval = evaluations.some((e) => e.status === "failed");
    const detected = issues.length > 0 || failedEval;
    const repro = (parsed.repros ?? [])[0] ?? null;

    return {
      flow,
      detected,
      verdict: parsed.verdict,
      issue_types: issues.map((i) => i.type),
      failed_eval: failedEval,
      repro_flake_score: repro?.quality?.flake_score ?? repro?.flake_score ?? null
    };
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
  }
}

const flowsToRun = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(FLOWS);
const tmp = mkdtempSync(join(tmpdir(), "clawflow-gate-"));
const results = [];
let port = 3210;
for (const flow of flowsToRun) {
  process.stderr.write(`gating ${flow} on :${port} ... `);
  const r = await gateFlow(flow, port, tmp);
  process.stderr.write(`${r.detected ? "DETECTED" : "MISSED"}${r.error ? ` (${r.error})` : ""}\n`);
  results.push(r);
  port += 1;
}

console.log(JSON.stringify({ results }, null, 2));
const missed = results.filter((r) => !r.detected);
process.exit(missed.length ? 1 : 0);
