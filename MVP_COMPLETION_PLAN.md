# Clawflow MVP Completion Plan

This document is intended to be a standalone handoff for another agent continuing work on Clawflow in:

```text
C:\Users\user\Projects\_Active_\clawflow
```

It covers the remaining MVP work from `MVP.md` plus the lightweight automated tester-agent path discussed after the strict expectation schema work.

The guiding constraint is to keep Clawflow as the observer, evaluator, evidence collector, issue bundler, repro generator, and fix validator. Browser driving can be human-driven or delegated to an external browser automation tool or tester agent.

## Read First

If starting cold, read these files in this order before changing code:

1. `README.md`
2. `MVP.md`
3. `CODEX_SETUP.md`
4. `skills/clawflow-mvp/SKILL.md`
5. `REQUIREMENTS.md`
6. `IMPLEMENTATION.md`
7. `package.json`
8. `src/types.ts`
9. `src/core/flowfix-core.ts`
10. `src/browser/browser-runtime.ts`
11. `src/mcp/server.ts`
12. `src/api/server.ts`
13. `src/expectation/expectation-evaluator.ts`
14. `src/repro/repro-generator.ts`
15. `src/validation/validation-runner.ts`
16. `examples/invite-demo/README.md`
17. `examples/invite-demo/expectation.json`

## Current State

Clawflow is an agent-authored runtime validation and repair system. The current local MVP supports:

Already implemented:

- Managed Playwright Chromium sessions.
- Strict frontend marker capture from `[clawflow:marker]`.
- Marker payload schema validation and redaction.
- Feature expectations and evaluations.
- Strict expectation input validation in `FlowFixCore.createExpectation`.
- Strict MCP schema for `expectation.create`.
- `feature_expectation_failed` issues.
- Agent-facing `IssueBundle.summary`.
- Screenshot, DOM, aria, and trace artifacts.
- Repro generation, minimization, and 3-run quality gate.
- Manual fix attempts and `fix.validate_attempt`.
- Invite demo and smoke coverage for the complete local loop.
- User-level Codex MCP config pointing to `scripts/clawflow-mcp.ps1`.
- Repo-local Clawflow skill at `skills/clawflow-mvp/SKILL.md`.
- User-level installed skill at `C:\Users\user\.codex\skills\clawflow-mvp\SKILL.md`.

Still intentionally out of scope for this MVP:

- Full sandbox workspace runner.
- Autonomous patch application.
- Dashboard UI.
- Production storage, auth, multi-tenancy, and deployment hardening.

## Recent Completed Slice

The most recent completed implementation tightened expectation creation.

Completed:

- Added shared runtime validation/linting for `CreateExpectationInput` in `FlowFixCore.createExpectation`.
- Rejected bare strings in `triggers`, `expected_signals`, and `failure_signals`.
- Rejected unknown `kind` values with clear error messages.
- Tightened MCP `expectation.create` JSON schema to describe exact trigger/signal variants.
- Added smoke coverage proving invalid string expectations are rejected and not persisted.
- Updated docs and skills to prefer `session.start` first, then `expectation.create` with the returned `session_id`.
- Updated the installed user-level skill as well as the repo-local skill.

Implication:

- Another agent should treat expectation object validation as done and build on top of it rather than reworking it.

## Important Workflow Rules

These are non-negotiable for current MVP usage:

- The user must test inside the managed browser window opened by `session.start` with `headless: false`.
- A normal browser tab is not observed by Clawflow.
- Agents must not claim Clawflow observed anything unless a Clawflow session was started and stopped.
- Current Clawflow MCP does not expose browser action tools like click or fill. It is a capture/evaluation MCP, not a browser-control MCP.
- If an agent needs automation today, it must use separate browser tools, but only if they can drive the same Clawflow-observed browser. A separate unrelated browser defeats capture.
- Expectations must use structured objects. Do not pass bare string marker names.

Correct:

```json
{ "kind": "marker_seen", "name": "invite.submit.started" }
```

Incorrect:

```json
"invite.submit.started"
```

- If an expectation is created before the session or with only `project_id`, it must be attached to the real session with `expectation.attach_to_session` before the test run.
- Prefer this flow:
  1. `session.start`
  2. `expectation.create` with the returned `session_id`
  3. test in the managed session
  4. `session.stop`
  5. issue inspection / repro / fix / validation

## Architecture Constraints

These should be preserved while implementing remaining slices:

- Preserve `FlowFixCore` as the shared facade for MCP, API, and CLI.
- Keep raw input values out of persisted events.
- Treat `artifacts/` as sensitive runtime output.
- Do not commit artifacts.
- Keep changes practical and MVP-focused.
- Prefer existing local patterns over new abstractions.
- Update smoke tests and docs for any behavior change.

## Current Scripts

Important scripts:

- `npm run build`
- `npm run demo:invite`
- `npm run dev:mcp`
- `npm run dev:api`
- `npm run smoke:phase0`
- `npm run smoke:markers`
- `npm run smoke:expectations`
- `npm run smoke:mvp`

What they prove:

- `build`: typechecks the TypeScript codebase.
- `smoke:phase0`: failed API issue detection, artifacts, repro generation, repro failure.
- `smoke:markers`: strict marker capture, marker redaction, expectation persistence, invalid expectation input rejection.
- `smoke:expectations`: expectation failure issue, expectation-aware repro assertions, repro minimization, patch artifact recording.
- `smoke:mvp`: complete loop from expectation failure to repro-backed manual fix validation.

## Current Verification Status

At the time of this handoff, the following were rerun and passed after the latest code changes:

- `npm run build`
- `npm run smoke:phase0`
- `npm run smoke:markers`
- `npm run smoke:expectations`
- `npm run smoke:mvp`

## Known Gaps Remaining

The remaining unfinished items from `MVP.md` and subsequent planning are:

- Automated tester-agent integration workflow and/or bridge.
- Marker-triggered evidence capture.
- Backend marker ingest.
- Better issue summaries with likely fix area hints.
- Static noise filtering such as favicon 404s.
- Guided app URL health check.
- `expectation.create` latency instrumentation and reproduction.
- Broader repro minimization.
- Real-app field validation pass.

## Suggested First Slice For The Next Agent

If continuing implementation, the recommended first code slice is still:

1. Static noise filtering.
2. Marker-triggered evidence capture.
3. Guided app URL health check.

Reason:

- These are practical MVP usability improvements.
- They do not require major data model expansion.
- They reduce noise and improve evidence quality before adding backend marker context.

If continuing planning/docs only, the first slice is:

1. Document tester-agent workflow clearly.
2. Clarify the managed-browser constraint.
3. Clarify that current Clawflow does not yet expose a browser-control bridge.

## 1. Automated Tester-Agent Integration

This should be added as a workflow first, not as a Clawflow-native auto-test engine.

### Goal

Allow a builder agent to hand off runtime exercise of a feature to another agent or tool using existing browser automation capabilities, while Clawflow captures and evaluates the run.

Useful drivers may include:

- Codex/browser tools.
- Claude Code browser/dev-browser-style skills.
- Playwright MCP.
- The existing `expect` browser tool in this environment.
- A human in the managed browser window.

### Why This Does Not Defeat Clawflow

The purpose of Clawflow is not "human-only testing." The purpose is:

> agent intent -> runtime markers -> observed browser evidence -> evaluated issue bundle -> repro -> validated fix.

The browser actions can come from a human or from another automation agent. Clawflow should remain the system of record for what was observed.

### Required Bridge

Current Clawflow returns:

```json
{ "browser_endpoint": "managed-playwright" }
```

That is enough for human testing, but not enough for an external browser driver to control the observed page. If the tester agent opens a separate browser, Clawflow will not observe it.

Near-term options:

1. Keep manual testing as the default.
2. Document the tester-agent pattern clearly.
3. Expose a browser-control bridge so an external tester can drive the Clawflow-observed page.

The bridge can be one of:

- `session.run_steps` inside Clawflow.
- A CDP/browser endpoint that compatible tools can attach to.
- A small set of Clawflow browser action tools such as click, fill, wait, and navigate.
- A future Playwright MCP-compatible attach mode.

### Recommended MVP Slice

Implement documentation and a constrained bridge, not broad app exploration.

Suggested first tool:

```text
session.run_steps
```

Input:

```json
{
  "session_id": "ses_xxx",
  "steps": [
    { "action": "fill", "target": { "test_id": "invite-email" }, "value": "test@example.com" },
    { "action": "click", "target": { "test_id": "invite-submit" } }
  ]
}
```

Supported step types:

- `goto`
- `click`
- `fill`
- `wait_for_text`
- `wait_for_marker`

Guardrails:

- Do not persist raw fill values in session events.
- Prefer test ids and accessible selectors.
- Keep this deterministic.
- Do not add autonomous crawling.
- Do not infer arbitrary credentials or sensitive inputs.

Alternative no-code first step:

- Add docs only.
- Tell agents to use a human or an external browser tool only when it can drive the Clawflow-observed browser.
- Explicitly warn that a separate browser tab is not captured.

### Agent Workflow

Builder-agent flow:

1. Add feature markers.
2. Start Clawflow session.
3. Create expectation with returned `session_id`.
4. Ask tester agent to exercise the feature in the Clawflow-observed page.
5. Stop session.
6. Fetch issues and bundles.
7. Generate repro.
8. Fix code.
9. Validate fix attempt.

Tester-agent role:

- Drive only the requested feature flow.
- Do not diagnose from screenshots alone.
- Report that the run is complete.
- Let Clawflow evidence determine pass/fail.

## 2. Marker-Triggered Evidence Capture

### Goal

Let semantic app markers request immediate evidence capture:

```json
{
  "feature": "invite_teammates",
  "name": "invite.submit.success_visible",
  "phase": "success",
  "data": {
    "capture_evidence": true
  }
}
```

### Implementation

File:

- `src/browser/browser-runtime.ts`

Change:

- In `captureConsole`, after storing a valid `runtime_marker`, check `marker.data?.capture_evidence === true`.
- Call the existing checkpoint capture path.
- Use a label such as `marker_invite_submit_success_visible`.
- Link artifacts through `related_event_seq: event.seq`.

### Guardrails

- Only valid Clawflow markers can trigger capture.
- Add debounce or rate limiting.
- Suggested initial limits:
  - max one marker-triggered checkpoint per session per 500ms
  - max 20 marker-triggered checkpoints per session
- Screenshot binary content remains unavailable through text APIs.

### Tests

Extend `npm run smoke:markers`:

- Emit a marker with `capture_evidence: true`.
- Assert screenshot, DOM, and aria artifacts exist.
- Assert checkpoint events include `related_event_seq` equal to the marker seq.

## 3. Backend Marker Ingest

### Goal

Let backend code report semantic runtime markers into the same session timeline.

Example:

```json
{
  "session_id": "ses_xxx",
  "source": "backend",
  "trace_id": "trc_123",
  "feature": "invite_teammates",
  "name": "invite.api.db_write_succeeded",
  "phase": "checkpoint",
  "data": {
    "status": 200
  }
}
```

### Implementation

Files:

- `src/types.ts`
- `src/browser/browser-runtime.ts`
- `src/api/server.ts`
- optional new file: `src/markers/runtime-marker.ts`

Changes:

- Extend `RuntimeMarker` with:
  - `source?: "frontend" | "backend"`
  - `trace_id?: string`
- Extract marker validation/redaction into a shared helper.
- Add:

```http
POST /ingest/marker
```

- Require `session_id`.
- Validate the session exists.
- Sanitize marker data with the same privacy rules.
- Store a `runtime_marker` event with `payload.source = "backend"`.

Optional correlation:

- Inject same-origin headers from the browser runtime:
  - `x-clawflow-session-id`
  - `x-clawflow-trace-id`

### Tests

Add backend marker smoke coverage:

- Start a session.
- POST backend marker to `/ingest/marker`.
- Assert `marker.list` returns it.
- Assert unsafe fields are redacted.
- Assert expectations can match backend marker names.

## 4. Better Issue Summaries

### Goal

Make `IssueBundle.summary` more directly useful for repair agents.

### Implementation

File:

- `src/core/flowfix-core.ts`

Add optional summary field:

```ts
likely_fix_area?: string;
```

Initial deterministic rules:

- Backend success marker + frontend API success marker + missing frontend success marker/text:
  - `frontend post-success state/rendering`
- Failed API signal:
  - `backend/API request path`
- Frontend error:
  - `frontend runtime error path`
- Missing all expected markers after click:
  - `event handler or marker instrumentation path`

### Tests

Extend `smoke:mvp`:

- Invite demo should report likely area as frontend post-success rendering/state.

## 5. Static Noise Filtering

### Goal

Prevent low-value browser/static failures from becoming high-signal issues.

Examples:

- `/favicon.ico` 404
- `/robots.txt` 404
- sourcemap 404s
- static image/font/css misses unless part of an expectation

### Implementation

File:

- `src/detection/issue-detector.ts`

Add helper:

```ts
isLowValueStaticNoise(event: SessionEvent): boolean
```

Behavior:

- Do not create `failed_api_request` issues for low-value static misses.
- Keep raw network events available in excerpts.
- Do not filter actual API failures.

### Tests

Add smoke coverage:

- Page causes `/favicon.ico` 404.
- Assert no `failed_api_request` issue for favicon.
- Assert `/api/fail` still creates a failed API issue.

## 6. Guided App URL Health Check

### Goal

Give agents a lightweight way to check whether the app URL is reachable before starting a session.

This is not a sandbox runner.

### Implementation

Files:

- `src/types.ts`
- `src/core/flowfix-core.ts`
- `src/mcp/server.ts`
- `src/api/server.ts`

Tool/API:

```text
app.check_url
```

or:

```text
session.check_app_url
```

Input:

```json
{
  "base_url": "http://127.0.0.1:3000",
  "timeout_ms": 3000
}
```

Output:

```json
{
  "reachable": true,
  "status": 200,
  "final_url": "http://127.0.0.1:3000/"
}
```

### Tests

- Reachable local server returns `reachable: true`.
- Closed local port returns `reachable: false` with an error message.

### Docs

Update the Clawflow skill preflight:

1. Check app URL.
2. Start session.
3. Create expectation with `session_id`.
4. Ask human or tester agent to exercise the managed session.

## 7. expectation.create Latency Instrumentation

### Goal

Investigate the reported slow `expectation.create` call before optimizing.

### Implementation

Add lightweight timing around:

- input validation
- session lookup
- store persistence

Possible locations:

- `FlowFixCore.createExpectation`
- MCP handler around `core.createExpectation`

Do not add noisy logs by default. Prefer:

- debug-only stderr timing, or
- optional `timing_ms` in API/MCP response if a debug flag is set

### Tests

Add a loose smoke/perf check:

- Create 50 valid expectations.
- Assert total time is under a conservative local threshold.
- Keep threshold loose enough to avoid flaky CI/local failures.

## 8. Broader Repro Minimization

### Goal

Minimize more than pre-issue setup actions while preserving issue-trigger semantics.

### Implementation

File:

- `src/core/flowfix-core.ts`

Update `canTryRemoveStep` rules:

Never remove:

- first `goto`
- matched trigger step
- steps directly tied to the issue trigger/failure window

Try removing:

- non-trigger intermediate clicks
- nonessential fills with safe synthetic values
- redundant repeated actions

Each accepted removal must still pass the existing 3-run failure gate.

### Tests

Extend `smoke:expectations`:

- Add an extra nonessential in-flow action.
- Assert minimization removes it.
- Assert trigger action remains.

## 9. Real-App Field Validation Pass

### Goal

Test Clawflow against one real app flow and tune only what the evidence shows is confusing.

### Process

1. Pick one real local/preview app URL.
2. Add markers around a single feature path.
3. Check URL health.
4. Start Clawflow session.
5. Create expectation with `session_id`.
6. Have a human or tester agent exercise the feature in the Clawflow-observed session.
7. Stop session.
8. Fetch bundle.
9. Generate repro.
10. Fix manually.
11. Validate fix attempt.

### Output

Create a short field-test note with:

- expectation used
- observed markers
- missing/failure signals
- confusing bundle fields
- artifact usefulness
- noise encountered
- repro quality
- one or two targeted follow-up patches, if needed

## Recommended Order

1. Document tester-agent workflow and managed-browser constraint.
2. Static noise filtering.
3. Marker-triggered evidence capture.
4. Guided app URL health check.
5. Backend marker ingest.
6. Better issue summaries.
7. `expectation.create` latency instrumentation.
8. Broader repro minimization.
9. Real-app field validation pass.

## Verification Standard

For any code-changing slice, run:

```bash
npm run build
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:mvp
```

For docs-only slices, run at minimum:

```bash
npm run build
```
