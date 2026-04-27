# Clawflow MVP

This document defines the local, testable MVP. `REQUIREMENTS.md` describes the broader product target. `IMPLEMENTATION.md` describes a larger architecture and phase plan. This file is the narrower answer to: what can be tested now, what should agents do with it, and what near-term ideas should be considered next.

## MVP Goal

Clawflow should answer one question well:

> Did the feature the agent thought it built actually work when the user tried it?

The MVP is not a full QA platform, dashboard, CI system, sandbox runner, or autonomous repair platform. It is a local runtime validation loop for agent-built web features.

## Current MVP Loop

1. The agent instruments the feature with strict Clawflow runtime markers.
2. The agent checks that the app URL is reachable.
3. The agent creates a feature expectation that describes success.
4. The user or agent tests in a Clawflow-managed browser session.
5. Clawflow captures browser telemetry, markers, screenshots, DOM snapshots, aria snapshots, network responses, console errors, and page errors.
6. Clawflow evaluates the expectation against the captured timeline.
7. If the expectation fails, Clawflow creates a structured issue.
8. The agent fetches the issue bundle and reads `bundle.summary`.
9. Clawflow generates a Playwright repro and validates that it fails reliably.
10. The agent fixes the app manually.
11. The agent records a fix attempt and asks Clawflow to rerun the repro against the fixed app URL.
12. Clawflow stores the validation result and marks the issue validated when the repro passes.

## What Is Implemented

- Managed Playwright Chromium sessions.
- App URL reachability checks before opening managed sessions.
- Strict frontend marker capture from `[clawflow:marker]` console events.
- Backend marker ingest into the same session timeline with shared validation and redaction.
- Marker-triggered screenshot/DOM/aria checkpoints via `data.capture_evidence === true`.
- Feature expectations and expectation evaluations.
- `feature_expectation_failed` issues.
- Generic issue detection for frontend errors, failed API requests, repeated dead clicks, and user notes, with low-value static 404 noise filtering.
- Agent-facing issue bundle summaries, including likely fix area hints.
- Screenshot, DOM, aria, and trace artifacts.
- Repro generation with expectation-aware assertions.
- Repro minimization for removable setup and nonessential in-flow actions while protecting trigger-critical steps.
- Repro quality gate with 3 replay attempts and `flake_score`.
- Manual fix attempt records.
- Patch artifact recording.
- Fix attempt validation by rerunning the repro against a supplied `base_url`.
- MCP, Control API, and CLI access through the shared `FlowFixCore`.
- Repo-local agent skill at `skills/clawflow-mvp/SKILL.md`.
- Standalone invite demo app at `examples/invite-demo`.

## How To Try It

Run the complete local MVP proof:

```bash
npm run smoke:mvp
```

Run the standalone demo app:

```bash
npm run demo:invite
```

Then point Clawflow at the app URL, usually:

```text
http://127.0.0.1:3000
```

If another process uses port `3000`, set `PORT`:

```bash
PORT=3001 npm run demo:invite
```

The demo app intentionally has this bug:

- `/api/invites` returns HTTP 200.
- `invite.submit.started` is emitted.
- `invite.submit.api_succeeded` is emitted.
- `invite.submit.success_visible` is not emitted.
- `Invite sent` is not rendered.

The expectation for this demo is stored at:

```text
examples/invite-demo/expectation.json
```

## Agent Skill

Agents should use:

```text
skills/clawflow-mvp/SKILL.md
```

Use that skill when asking an agent to:

- instrument a feature with markers,
- check whether the app URL is reachable,
- create expectations,
- start or stop validation sessions,
- inspect issue bundles,
- generate repros,
- record fix attempts,
- validate fixes.

Example prompt:

```text
Use the Clawflow MVP skill at skills/clawflow-mvp/SKILL.md.
Test the app at http://127.0.0.1:3000 using examples/invite-demo/expectation.json.
Fetch the issue bundle, generate a repro, fix the app, and validate the fix attempt.
```

## Field Test Feedback

A Codex agent tested the invite demo through Clawflow and confirmed the core idea worked: Clawflow captured the manual test, correlated click events, runtime markers, network responses, DOM/aria/screenshot evidence, and produced the expected `feature_expectation_failed` issue.

The test also surfaced several MVP friction points:

1. **Expectation input schema is strict now.**
   The `expectation.create` MCP schema describes exact trigger and signal object variants, and `FlowFixCore.createExpectation` rejects invalid expectation shapes before storage. Agents must pass structured objects like `{ "kind": "marker_seen", "name": "invite.submit.started" }`, not strings such as `"invite.submit.started"`.

2. **App startup is outside Clawflow.**
   The agent still has to inspect `package.json` and start the demo app manually, but Clawflow now exposes a lightweight app-URL reachability check so agents can distinguish "the app is down" from "the feature failed."

3. **Managed browser semantics need to be clearer.**
   `session.start` returns `browser_endpoint: "managed-playwright"`, but not a CDP URL or a browser control handle. That is acceptable for human testing, but agents need explicit guidance: current Clawflow sessions are manual-test sessions unless the agent uses separate browser automation tools.

4. **Expectation ownership is confusing.**
   A session creates a generated project id. If an expectation is created before the session with a user-chosen project id, it may not match the session project and must be attached to the session. Prefer creating expectations with `session_id` after `session.start`, or call `expectation.attach_to_session`.

5. **Skill workflow needed stronger preflight rules.**
   The skill now says agents must verify MCP/API access before asking the user to test and must not claim to have observed a normal browser tab.

6. **Latency and reliability need observation.**
   One test reported a very slow `expectation.create` call. This needs reproduction and timing instrumentation before assuming it is a core performance issue.

7. **Incidental noise can surface.**
   Low-value browser noise such as favicon, robots, sourcemap, and static image/font/css misses is now filtered out of `failed_api_request` issue creation unless it looks like a real API path.

Immediate fixes from this feedback:

- Keep strict MCP schemas for expectation triggers/signals.
- Keep expectation validation in `FlowFixCore.createExpectation`.
- Keep the guided app-URL check and manual-session tool flow.
- Make session ownership/attachment explicit in skill and docs.
- Consider noise filtering for favicon and other common static asset misses.

## Information Flow

### Frontend Marker Flow

The app emits:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.api_succeeded",
  phase: "checkpoint",
  data: { status: 200 }
}));
```

The managed browser runtime:

1. listens for console events,
2. checks the exact `[clawflow:marker]` prefix,
3. parses and validates the marker JSON,
4. redacts unsafe marker data,
5. stores the marker as a `runtime_marker` session event.

The expectation evaluator reads session events, compares observed markers to expected signals, and creates an issue when required signals are missing.

The agent receives marker information through:

- `marker.list` for raw marker events,
- `issue.get_bundle` for evaluated marker meaning and diagnosis,
- `bundle.summary.observed_markers`,
- `bundle.summary.missing_signals`,
- `bundle.events` for the relevant event slice.

### Current Agent-Facing Bundle Shape

The issue bundle includes:

- `issue`
- `summary`
- `events`
- `artifacts`
- `expectation`
- `evaluation`
- `repro` when generated

The agent should start with `summary`:

```json
{
  "diagnosis": "Invite teammates did not satisfy its declared expectation.",
  "observed_markers": [
    "invite.submit.started",
    "invite.submit.api_succeeded"
  ],
  "missing_signals": [
    "marker_seen invite.submit.success_visible",
    "visible_text Invite sent"
  ],
  "next_actions": [
    "Inspect the generated repro and fix the code path that prevents the expected signals.",
    "After applying the fix locally, call fix.validate_attempt with the app base URL."
  ]
}
```

## New Idea: Marker-Triggered Evidence Capture

This is not implemented yet, but it is a small, high-value extension.

Some markers should be able to request evidence capture:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.success_visible",
  phase: "success",
  data: {
    capture_evidence: true
  }
}));
```

When Clawflow captures this marker, it should:

1. store the marker event,
2. see `data.capture_evidence === true`,
3. capture screenshot, DOM, and aria checkpoints,
4. link those artifacts to the marker event using `related_event_seq`,
5. include the artifacts in issue bundles.

Use cases:

- capture the rendered success state,
- capture a failure state,
- capture a modal after it opens,
- capture checkout confirmation,
- capture the exact UI state tied to a semantic app checkpoint.

Guardrails:

- Only valid Clawflow markers can trigger evidence capture.
- Add debounce or rate limits to prevent artifact floods.
- Keep screenshot binary content out of text APIs.
- Continue exposing DOM and aria content only through explicit safe artifact calls.
- Treat `artifacts/` as sensitive.

Suggested implementation location:

- `src/browser/browser-runtime.ts`
- after storing a valid `runtime_marker` in `captureConsole`
- call the existing checkpoint capture path with a label like `marker_invite_submit_success_visible`

## New Idea: Backend Markers

This is not implemented yet. Backend markers would let Clawflow understand what the server believed happened, not just what the browser saw.

The long-term target is one shared marker timeline with marker source:

```json
{
  "type": "runtime_marker",
  "payload": {
    "source": "backend",
    "feature": "invite_teammates",
    "name": "invite.api.db_write_succeeded",
    "phase": "checkpoint",
    "trace_id": "trc_456",
    "data": {
      "status": 200
    }
  }
}
```

### Proposed Backend Flow

1. Browser session starts.
2. Clawflow injects correlation headers into same-origin requests:

```text
x-clawflow-session-id: ses_123
x-clawflow-trace-id: trc_456
```

3. App backend reads those headers.
4. Backend emits markers through HTTP ingest or a tiny SDK.
5. Clawflow validates, redacts, and stores them as `runtime_marker` events with `source: "backend"`.
6. Expectations can require backend markers just like frontend markers.
7. Issue bundles show frontend and backend markers in one timeline.

### Proposed HTTP Ingest

```http
POST http://127.0.0.1:4317/ingest/marker
```

```json
{
  "session_id": "ses_123",
  "trace_id": "trc_456",
  "source": "backend",
  "feature": "invite_teammates",
  "name": "invite.api.db_write_succeeded",
  "phase": "checkpoint",
  "data": {
    "status": 200
  }
}
```

### Why Backend Markers Matter

They make issue bundles more precise.

Example observed timeline:

```text
frontend: invite.submit.started
backend: invite.api.request_received
backend: invite.api.db_write_succeeded
backend: invite.api.response_sent
frontend: invite.submit.api_succeeded
```

Missing:

```text
frontend: invite.submit.success_visible
visible_text Invite sent
```

Diagnosis:

```text
Backend succeeded. API succeeded. Frontend did not render the success state.
Likely fix area: frontend post-success state or rendering.
```

### Backend Marker Privacy Rules

Backend marker data is higher risk than frontend marker data. It must follow the same sanitizer rules, and probably stricter ones:

- no request bodies,
- no response bodies,
- no cookies,
- no auth headers,
- no tokens,
- no raw emails,
- no secrets,
- no SQL query text with user data,
- no raw user input,
- primitive values only,
- nested objects dropped,
- dangerous keys redacted,
- payload size limited.

## Out Of Scope For The Local MVP

These are intentionally deferred:

- dashboard UI,
- Postgres/Redis/S3 storage,
- auth and multi-tenancy,
- sandbox workspace runner,
- automatic patch application,
- PR creation,
- full autonomous repair orchestration,
- visual regression detector,
- broad generic detector catalog,
- production artifact retention policies.

## Next Best Slices

If the local MVP proves useful on a real app flow, the next practical slices are:

1. Marker-triggered evidence capture.
2. Backend marker ingest with correlation IDs.
3. Better issue bundle formatting for agents.
4. Broader repro minimization.
5. Minimal sandbox planning only after manual fix validation feels valuable.
