import { createServer } from "node:http";
import { once } from "node:events";
import { core } from "../core/flowfix-core.js";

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
          <button data-testid="open-help">Open help</button>
          <button data-testid="noop-step">Dismiss tip</button>
          <button data-testid="invite-submit">Send invite</button>
          <p id="status">Ready</p>
        </main>
        <script>
          function marker(name, phase, data = {}) {
            console.info("[clawflow:marker]", JSON.stringify({
              feature: "invite_teammates",
              name,
              phase,
              expectation_id: window.__expectationId,
              data
            }));
          }

          document.querySelector('[data-testid="invite-submit"]').addEventListener('click', async () => {
            marker("invite.submit.started", "start");
            const response = await fetch('/api/invites');
            if (response.ok) {
              marker("invite.submit.api_succeeded", "checkpoint", { status: response.status });
              document.querySelector('#status').textContent = "Still working";
              return;
            }
            marker("invite.submit.failed", "failure", { status: response.status });
          });

          document.querySelector('[data-testid="open-help"]').addEventListener('click', () => {
            document.querySelector('#status').textContent = "Help opened";
          });

          document.querySelector('[data-testid="noop-step"]').addEventListener('click', () => {
            document.querySelector('#status').setAttribute('data-tip-dismissed', 'true');
          });
        </script>
      </body>
    </html>`);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Could not bind expectation smoke server.");
}

const baseUrl = `http://127.0.0.1:${address.port}`;
let sessionId: string | undefined;

try {
  const session = await core.startSession({ base_url: baseUrl, headless: true, started_by: "system" });
  sessionId = session.id;
  const expectation = core.createExpectation({
    project_id: session.project_id,
    session_id: session.id,
    feature_name: "Invite teammates",
    intent_summary: "A user can send a teammate invite and see confirmation.",
    source: "agent_declared",
    status: "active",
    triggers: [{ kind: "click", target: { test_id: "invite-submit" } }],
    expected_signals: [
      { kind: "marker_seen", name: "invite.submit.started" },
      { kind: "marker_seen", name: "invite.submit.api_succeeded" },
      { kind: "marker_seen", name: "invite.submit.success_visible" },
      { kind: "visible_text", text: "Invite sent" },
      { kind: "network_success", url_includes: "/api/invites" }
    ],
    failure_signals: [
      { kind: "marker_seen", name: "invite.submit.failed" },
      { kind: "failed_api_request", url_includes: "/api/invites" },
      { kind: "frontend_error" }
    ]
  });

  const page = core.browserRuntime.getActivePage(session.id);
  if (!page) {
    throw new Error("Managed page was not available.");
  }

  await page.evaluate((expectationId) => {
    window.__expectationId = expectationId;
  }, expectation.id);
  await page.getByTestId("open-help").click();
  await page.getByTestId("invite-submit").click();
  await page.getByTestId("noop-step").click();
  await page.waitForTimeout(500);
  await core.stopSession(session.id);

  const issues = core.listIssues(session.id);
  const expectationIssue = issues.find((issue) => issue.type === "feature_expectation_failed");
  if (!expectationIssue) {
    throw new Error(`Expected feature_expectation_failed issue. Found: ${JSON.stringify(issues, null, 2)}`);
  }

  const bundle = core.getIssueBundle(expectationIssue.id);
  if (bundle.expectation?.id !== expectation.id) {
    throw new Error(`Expected issue bundle to include expectation. Found: ${JSON.stringify(bundle, null, 2)}`);
  }

  if (bundle.evaluation?.status !== "violated") {
    throw new Error(`Expected violated evaluation in bundle. Found: ${JSON.stringify(bundle.evaluation, null, 2)}`);
  }

  if (!bundle.evaluation.missing_signals.some((signal) => signal.name === "invite.submit.success_visible")) {
    throw new Error(`Expected missing success marker. Found: ${JSON.stringify(bundle.evaluation.missing_signals, null, 2)}`);
  }

  if (!bundle.evaluation.missing_signals.some((signal) => signal.kind === "visible_text" && signal.name === "Invite sent")) {
    throw new Error(`Expected missing visible text. Found: ${JSON.stringify(bundle.evaluation.missing_signals, null, 2)}`);
  }

  const artifactTypes = new Set(bundle.artifacts.map((artifact) => artifact.artifact_type));
  for (const expectedType of ["trace", "screenshot", "dom_snapshot", "aria_snapshot"] as const) {
    if (!artifactTypes.has(expectedType)) {
      throw new Error(`Expected ${expectedType} artifact in issue bundle. Found: ${JSON.stringify(bundle.artifacts, null, 2)}`);
    }
  }

  const repro = await core.generateRepro(expectationIssue.id);
  if (repro.flake_score !== 0) {
    throw new Error(`Expected deterministic expectation repro flake_score 0. Found: ${repro.flake_score}`);
  }
  if (!repro.minimization || repro.minimization.removed_step_count < 2) {
    throw new Error(`Expected repro minimization to remove both nonessential steps. Found: ${JSON.stringify(repro.minimization, null, 2)}`);
  }
  if (repro.steps.some((step) => step.action === "click" && step.locator.kind === "testId" && step.locator.testId === "open-help")) {
    throw new Error(`Expected repro minimization to drop open-help click. Found: ${JSON.stringify(repro.steps, null, 2)}`);
  }
  if (repro.steps.some((step) => step.action === "click" && step.locator.kind === "testId" && step.locator.testId === "noop-step")) {
    throw new Error(`Expected repro minimization to drop noop-step click. Found: ${JSON.stringify(repro.steps, null, 2)}`);
  }
  if (!repro.steps.some((step) => step.action === "click" && step.locator.kind === "testId" && step.locator.testId === "invite-submit")) {
    throw new Error(`Expected minimized repro to keep invite submit click. Found: ${JSON.stringify(repro.steps, null, 2)}`);
  }

  if (!repro.assertions.some((assertion) => assertion.kind === "marker_seen" && assertion.name === "invite.submit.success_visible")) {
    throw new Error(`Expected repro to assert missing success marker. Found: ${JSON.stringify(repro.assertions, null, 2)}`);
  }
  if (!repro.assertions.some((assertion) => assertion.kind === "visible_text" && assertion.text === "Invite sent")) {
    throw new Error(`Expected repro to assert visible success text. Found: ${JSON.stringify(repro.assertions, null, 2)}`);
  }

  const validation = await core.runRepro(repro.id, baseUrl);
  if (validation.status !== "failed") {
    throw new Error(`Expected expectation-aware repro to fail against broken app. Found: ${JSON.stringify(validation, null, 2)}`);
  }

  const fixAttempt = core.startFixAttempt(expectationIssue.id, "Render invite success confirmation.");
  const patchText = [
    "diff --git a/app/invite.tsx b/app/invite.tsx",
    "--- a/app/invite.tsx",
    "+++ b/app/invite.tsx",
    "@@",
    "+setStatus('Invite sent');",
    "+marker('invite.submit.success_visible', 'success');"
  ].join("\n");
  const patchedAttempt = await core.recordFixPatch(fixAttempt.id, patchText, "Record proposed invite success patch.");
  if (patchedAttempt.status !== "patch_recorded" || !patchedAttempt.patch_artifact_id) {
    throw new Error(`Expected patch_recorded fix attempt. Found: ${JSON.stringify(patchedAttempt, null, 2)}`);
  }
  const patchContent = await core.readArtifactContent(patchedAttempt.patch_artifact_id);
  if (!patchContent.content.includes("invite.submit.success_visible")) {
    throw new Error(`Expected patch artifact content to be retrievable. Found: ${patchContent.content}`);
  }
  const rolledBackAttempt = core.rollbackFixAttempt(fixAttempt.id);
  if (rolledBackAttempt.status !== "rolled_back") {
    throw new Error(`Expected rolled_back fix attempt. Found: ${JSON.stringify(rolledBackAttempt, null, 2)}`);
  }

  console.log(
    JSON.stringify(
      {
        session: core.store.requireSession(session.id),
        issue: expectationIssue,
        expectation: bundle.expectation,
        evaluation: bundle.evaluation,
        repro,
        validation,
        fix_attempt: rolledBackAttempt
      },
      null,
      2
    )
  );
} finally {
  if (sessionId) {
    const session = core.store.getSession(sessionId);
    if (session?.status === "running") {
      await core.stopSession(sessionId);
    }
  }
  server.close();
}

declare global {
  interface Window {
    __expectationId?: string;
  }
}
