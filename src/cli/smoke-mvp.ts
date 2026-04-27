import { createServer } from "node:http";
import { once } from "node:events";
import { core } from "../core/flowfix-core.js";

let fixed = false;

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
          <h1>Team settings</h1>
          <label>Email <input data-testid="invite-email" aria-label="Email" /></label>
          <button data-testid="invite-submit">Send invite</button>
          <p id="status">Ready</p>
        </main>
        <script>
          const fixed = ${fixed ? "true" : "false"};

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
            const response = await fetch('/api/invites', { method: 'POST' });
            if (response.ok) {
              marker("invite.submit.api_succeeded", "checkpoint", { status: response.status });
              if (fixed) {
                marker("invite.submit.success_visible", "success");
                document.querySelector('#status').textContent = "Invite sent";
              } else {
                document.querySelector('#status').textContent = "Still working";
              }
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
  throw new Error("Could not bind MVP smoke server.");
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
    intent_summary: "A user can invite a teammate and see a durable success confirmation.",
    source: "agent_declared",
    status: "active",
    triggers: [{ kind: "click", target: { test_id: "invite-submit" } }],
    expected_signals: [
      { kind: "marker_seen", name: "invite.submit.started" },
      { kind: "marker_seen", name: "invite.submit.api_succeeded" },
      { kind: "marker_seen", name: "invite.submit.success_visible" },
      { kind: "visible_text", text: "Invite sent" },
      { kind: "network_success", url_includes: "/api/invites", method: "POST" }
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
  await page.getByTestId("invite-submit").click();
  await page.waitForTimeout(500);
  await core.stopSession(session.id);

  const issue = core.listIssues(session.id).find((candidate) => candidate.type === "feature_expectation_failed");
  if (!issue) {
    throw new Error(`Expected feature_expectation_failed issue. Found: ${JSON.stringify(core.listIssues(session.id), null, 2)}`);
  }

  const initialBundle = core.getIssueBundle(issue.id);
  if (!initialBundle.summary.diagnosis.includes("Invite teammates")) {
    throw new Error(`Expected agent-facing bundle summary. Found: ${JSON.stringify(initialBundle.summary, null, 2)}`);
  }
  if (!initialBundle.summary.missing_signals.some((signal) => signal.includes("invite.submit.success_visible"))) {
    throw new Error(`Expected missing success marker in summary. Found: ${JSON.stringify(initialBundle.summary, null, 2)}`);
  }
  if (initialBundle.summary.likely_fix_area !== "frontend post-success state/rendering") {
    throw new Error(`Expected likely_fix_area hint in summary. Found: ${JSON.stringify(initialBundle.summary, null, 2)}`);
  }

  const repro = await core.generateRepro(issue.id);
  const failingValidation = await core.runRepro(repro.id, baseUrl);
  if (failingValidation.status !== "failed") {
    throw new Error(`Expected repro to fail before the fix. Found: ${JSON.stringify(failingValidation, null, 2)}`);
  }

  const bundleWithRepro = core.getIssueBundle(issue.id);
  if (bundleWithRepro.summary.repro_id !== repro.id) {
    throw new Error(`Expected issue bundle summary to reference generated repro. Found: ${JSON.stringify(bundleWithRepro.summary, null, 2)}`);
  }

  const attempt = core.startFixAttempt(issue.id, "Render the invite success state after a successful API response.");
  const patchText = [
    "diff --git a/app/team-settings.tsx b/app/team-settings.tsx",
    "--- a/app/team-settings.tsx",
    "+++ b/app/team-settings.tsx",
    "@@",
    "+setStatus('Invite sent');",
    "+marker('invite.submit.success_visible', 'success');"
  ].join("\n");
  await core.recordFixPatch(attempt.id, patchText, "Manual MVP fix: render invite success confirmation.");

  fixed = true;
  const validatedAttempt = await core.validateFixAttempt(attempt.id, baseUrl);
  if (validatedAttempt.status !== "validated" || validatedAttempt.validation?.status !== "passed") {
    throw new Error(`Expected validated fix attempt. Found: ${JSON.stringify(validatedAttempt, null, 2)}`);
  }

  const validatedIssue = core.store.requireIssue(issue.id);
  if (validatedIssue.status !== "validated") {
    throw new Error(`Expected issue to be marked validated. Found: ${JSON.stringify(validatedIssue, null, 2)}`);
  }

  console.log(
    JSON.stringify(
      {
        session: core.store.requireSession(session.id),
        issue: validatedIssue,
        bundle_summary: bundleWithRepro.summary,
        repro,
        failing_validation: failingValidation,
        fix_attempt: validatedAttempt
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
