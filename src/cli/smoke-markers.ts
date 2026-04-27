import { createServer } from "node:http";
import { once } from "node:events";
import { core } from "../core/flowfix-core.js";
import type { CreateExpectationInput } from "../types.js";

const server = createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html>
    <html>
      <body>
        <button data-testid="emit-marker">Emit marker</button>
        <script>
          console.info("ordinary console info should not be persisted");
          document.querySelector('[data-testid="emit-marker"]').addEventListener('click', () => {
            console.info("[clawflow:marker]", JSON.stringify({
              feature: "invite_teammates",
              name: "invite.submit.api_succeeded",
              phase: "checkpoint",
              expectation_id: "exp_smoke",
              data: {
                status: 200,
                capture_evidence: true,
                token: "secret-token",
                email: "person@example.com",
                nested: { raw: "ignored" }
              }
            }));
          });
        </script>
      </body>
    </html>`);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Could not bind marker smoke server.");
}

const baseUrl = `http://127.0.0.1:${address.port}`;
let sessionId: string | undefined;

try {
  const expectationCountBeforeInvalidInputs = core.listExpectations().length;
  expectCreateExpectationRejected(
    {
      feature_name: "Invalid trigger",
      intent_summary: "Bare marker names should be rejected.",
      triggers: ["invite.submit.started"],
      expected_signals: [{ kind: "marker_seen", name: "invite.submit.started" }]
    },
    ["triggers[0]", "Do not pass bare marker names"]
  );
  expectCreateExpectationRejected(
    {
      feature_name: "Invalid expected signal",
      intent_summary: "Bare marker names should be rejected.",
      triggers: [{ kind: "manual_session_start" }],
      expected_signals: ["invite.submit.success_visible"]
    },
    ["expected_signals[0]", "Do not pass bare marker names"]
  );
  expectCreateExpectationRejected(
    {
      feature_name: "Invalid failure signal",
      intent_summary: "Bare marker names should be rejected.",
      triggers: [{ kind: "manual_session_start" }],
      expected_signals: [{ kind: "marker_seen", name: "invite.submit.started" }],
      failure_signals: ["invite.submit.failed"]
    },
    ["failure_signals[0]", "Do not pass bare marker names"]
  );
  expectCreateExpectationRejected(
    {
      feature_name: "Invalid kind",
      intent_summary: "Unknown expectation kinds should be rejected.",
      triggers: [{ kind: "manual_session_start" }],
      expected_signals: [{ kind: "marker", name: "invite.submit.started" }]
    },
    ["expected_signals[0].kind", "unknown kind"]
  );
  if (core.listExpectations().length !== expectationCountBeforeInvalidInputs) {
    throw new Error("Invalid expectation inputs should not be persisted.");
  }

  const session = await core.startSession({ base_url: baseUrl, headless: true, started_by: "system" });
  sessionId = session.id;
  const expectationPerfStarted = performance.now();
  for (let index = 0; index < 50; index += 1) {
    core.createExpectation({
      project_id: session.project_id,
      session_id: session.id,
      feature_name: `Perf expectation ${index + 1}`,
      intent_summary: "Expectation creation should stay within a loose local threshold.",
      source: "agent_declared",
      status: "active",
      triggers: [{ kind: "manual_session_start" }],
      expected_signals: [{ kind: "marker_seen", name: "invite.submit.api_succeeded" }],
      failure_signals: []
    });
  }
  const expectationPerfMs = performance.now() - expectationPerfStarted;
  if (expectationPerfMs > 3000) {
    throw new Error(`Expected 50 createExpectation calls to stay under a loose local threshold. Found: ${expectationPerfMs.toFixed(2)}ms`);
  }

  const page = core.browserRuntime.getActivePage(session.id);
  if (!page) {
    throw new Error("Managed page was not available.");
  }

  await page.getByTestId("emit-marker").click();
  const backendMarker = core.ingestRuntimeMarker(session.id, {
    source: "backend",
    trace_id: "trc_smoke_backend",
    feature: "invite_teammates",
    name: "invite.api.db_write_succeeded",
    phase: "checkpoint",
    data: {
      status: 200,
      email: "backend@example.com",
      nested: { ignored: true }
    }
  });
  await page.waitForTimeout(900);
  await core.stopSession(session.id);

  const events = core.store.getEvents(session.id);
  const markers = core.listMarkers(session.id);
  if (markers.length !== 2) {
    throw new Error(`Expected exactly two runtime_marker events. Found: ${JSON.stringify(markers, null, 2)}`);
  }

  const marker = markers.find((candidate) => candidate.payload.source !== "backend");
  const backendPersistedMarker = markers.find((candidate) => candidate.payload.source === "backend");
  if (!marker || marker.payload.feature !== "invite_teammates" || marker.payload.name !== "invite.submit.api_succeeded") {
    throw new Error(`Unexpected frontend marker payload: ${JSON.stringify(markers, null, 2)}`);
  }

  if (marker.payload.data?.status !== 200) {
    throw new Error(`Expected marker data.status to be preserved. Found: ${JSON.stringify(marker.payload.data)}`);
  }

  if (marker.payload.data?.token !== "[redacted]" || marker.payload.data?.email !== "[redacted]") {
    throw new Error(`Expected unsafe marker data to be redacted. Found: ${JSON.stringify(marker.payload.data)}`);
  }

  if ("nested" in (marker.payload.data ?? {})) {
    throw new Error(`Expected non-primitive marker data to be dropped. Found: ${JSON.stringify(marker.payload.data)}`);
  }

  const markerEvidenceEvents = events.filter(
    (event) =>
      (event.type === "screenshot_ref" || event.type === "dom_snapshot_ref" || event.type === "aria_snapshot_ref") &&
      Number(event.payload.related_event_seq) === marker.seq
  );
  for (const expectedType of ["screenshot_ref", "dom_snapshot_ref", "aria_snapshot_ref"] as const) {
    if (!markerEvidenceEvents.some((event) => event.type === expectedType)) {
      throw new Error(
        `Expected marker-triggered ${expectedType} checkpoint. Found: ${JSON.stringify(markerEvidenceEvents, null, 2)}`
      );
    }
  }
  if (!markerEvidenceEvents.every((event) => String(event.payload.checkpoint_label).includes("marker_invite_submit_api_succeeded"))) {
    throw new Error(`Expected marker-triggered checkpoint labels to reference the marker. Found: ${JSON.stringify(markerEvidenceEvents, null, 2)}`);
  }

  if (
    !backendPersistedMarker ||
    backendPersistedMarker.payload.name !== "invite.api.db_write_succeeded" ||
    backendPersistedMarker.payload.trace_id !== "trc_smoke_backend"
  ) {
    throw new Error(`Expected backend marker ingest to persist source and trace_id. Found: ${JSON.stringify(markers, null, 2)}`);
  }
  if (backendPersistedMarker.payload.data?.email !== "[redacted]" || "nested" in (backendPersistedMarker.payload.data ?? {})) {
    throw new Error(`Expected backend marker data to reuse the sanitizer. Found: ${JSON.stringify(backendPersistedMarker.payload.data)}`);
  }
  if (backendPersistedMarker.id !== backendMarker.id) {
    throw new Error(`Expected ingestRuntimeMarker to return the stored event. Found: ${JSON.stringify({ backendMarker, backendPersistedMarker }, null, 2)}`);
  }

  const persistedText = JSON.stringify(events);
  if (persistedText.includes("ordinary console info should not be persisted")) {
    throw new Error("Ordinary console.info output was persisted.");
  }

  const expectation = core.createExpectation({
    project_id: session.project_id,
    feature_name: "Invite teammates",
    intent_summary: "Submitting an invite should show a confirmation.",
    source: "agent_declared",
    status: "active",
    triggers: [{ kind: "click", target: { test_id: "emit-marker" } }],
    expected_signals: [{ kind: "marker_seen", name: "invite.submit.api_succeeded" }],
    failure_signals: [{ kind: "marker_seen", name: "invite.submit.failed" }]
  });
  const attached = core.attachExpectationToSession(expectation.id, session.id);
  if (attached.session_id !== session.id) {
    throw new Error(`Expected attached expectation to reference session. Found: ${JSON.stringify(attached, null, 2)}`);
  }

  const evaluation = core.addExpectationEvaluation({
    expectation_id: expectation.id,
    session_id: session.id,
    status: "satisfied",
    matched_trigger_seq: marker.seq,
    satisfied_signals: [{ kind: "marker_seen", name: "invite.submit.api_succeeded", event_seq: marker.seq, matched: true }],
    missing_signals: [],
    failure_signals: []
  });

  if (!core.listExpectations({ sessionId: session.id }).some((candidate) => candidate.id === expectation.id)) {
    throw new Error("Expected listExpectations to include the attached expectation.");
  }

  if (!core.listExpectationEvaluations({ expectationId: expectation.id }).some((candidate) => candidate.id === evaluation.id)) {
    throw new Error("Expected listExpectationEvaluations to include the stored evaluation.");
  }

  const backendExpectation = core.createExpectation({
    project_id: session.project_id,
    session_id: session.id,
    feature_name: "Backend invite write",
    intent_summary: "The backend should record the successful invite write.",
    source: "agent_declared",
    status: "active",
    triggers: [{ kind: "manual_session_start" }],
    expected_signals: [{ kind: "marker_seen", name: "invite.api.db_write_succeeded" }],
    failure_signals: []
  });
  const backendEvaluation = core
    .evaluateSessionExpectations(session.id)
    .find((candidate) => candidate.expectation_id === backendExpectation.id);
  if (backendEvaluation?.status !== "satisfied") {
    throw new Error(`Expected backend marker expectation to evaluate as satisfied. Found: ${JSON.stringify(backendEvaluation, null, 2)}`);
  }

  console.log(
    JSON.stringify(
      {
        session: core.store.requireSession(session.id),
        marker,
        backend_marker: backendPersistedMarker,
        expectation_perf_ms: Number(expectationPerfMs.toFixed(2)),
        expectation: attached,
        evaluation,
        backend_expectation: backendExpectation,
        backend_evaluation: backendEvaluation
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

function expectCreateExpectationRejected(input: unknown, expectedMessageParts: string[]): void {
  let message = "";
  try {
    core.createExpectation(input as CreateExpectationInput);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }

  if (!message) {
    throw new Error(`Expected createExpectation to reject invalid input: ${JSON.stringify(input)}`);
  }

  for (const expected of expectedMessageParts) {
    if (!message.includes(expected)) {
      throw new Error(`Expected error message to include ${JSON.stringify(expected)}. Found: ${message}`);
    }
  }
}
