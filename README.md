# Clawflow

Clawflow is an agent-connected live validation and repair system. Its product direction is to let coding agents validate the runtime behavior of the features they just built by combining agent-authored expectations, app-level runtime markers, browser evidence, generated repros, and repair validation.

The core idea is that an agent should not only write code. It should also declare what success looks like, leave structured markers around expected success and failure paths, watch the user test naturally in a managed browser, and receive a precise failure bundle when reality diverges from intent.

The local testable MVP is described in `MVP.md`. The broader product target is described in `REQUIREMENTS.md`. The architecture and phased implementation plan are in `IMPLEMENTATION.md`.

Codex MCP setup for this machine is documented in `CODEX_SETUP.md`.

## Current State

This repo currently implements the Phase 0/early Phase 1 browser-evidence core:

- Managed Playwright Chromium sessions.
- App URL reachability preflight via `session.check_app_url` or `POST /app/check_url`.
- Capture for user clicks, inputs without raw values, navigation, network requests/responses, failed requests, console errors/warnings, page errors, Playwright trace artifacts, and screenshot/DOM/aria evidence checkpoints.
- Strict app-level runtime marker capture from `[clawflow:marker]` console info/log/debug events, with schema validation and marker data redaction.
- Marker-triggered screenshot/DOM/aria checkpoints when a valid marker sets `data.capture_evidence === true`, with rate limits and `related_event_seq` linkage.
- Backend runtime marker ingest with the same validation/redaction rules, so frontend and backend checkpoints can share one session timeline.
- Persistent feature expectation contracts and expectation evaluation records in the local store, with a simple marker-sequence expectation format for the default path.
- Expectation evaluation for marker, network, URL, visible-text, element, frontend-error, and failed-API signals.
- `feature_expectation_failed` issue creation with expectation/evaluation context in issue bundles.
- Agent-facing issue bundle summaries with diagnosis, missing signals, observed markers, likely fix area hints, repro pointer, and next actions.
- Expectation-aware repro assertions for runtime markers, marker sequences, visible text, URLs, and successful network responses.
- Repro minimization for removable setup and nonessential in-flow action steps, with each accepted removal validated by the 3-run failure gate.
- Repro quality gates that rerun generated repros 3 times, compute `flake_score`, and reject repros that fail fewer than 2 of 3 attempts.
- Fix attempt records with patch artifact capture, manual repro validation results, validation status, and rollback status, without mutating the workspace.
- One-command CLI verification for real app URLs with marker expectation files, scripted flows, issue bundles, and repro generation.
- Rule-based issue detection for:
  - `uncaught_frontend_error`
  - `failed_api_request`
  - `dead_click`
  - `user_reported_subjective_issue`
- Static low-value noise filtering for favicon, robots, sourcemap, and static image/font/css misses so they do not become `failed_api_request` issues.
- Minimal Playwright repro generation from captured event slices.
- Repro validation runner that reruns generated steps and assertions.
- MCP stdio server for agent clients.
- Local HTTP Control API.
- File-backed metadata store at `artifacts/state.json`.
- Smoke harnesses that prove failed API detection, runtime marker capture, expectation failure detection, repro generation, minimization, fix validation, and the complete local MVP loop.
- CDP endpoint exposure for each managed browser session so `agent-browser` can drive the exact browser Clawflow is observing.

CLI-first usage is now the recommended agent surface. MCP remains available, but the Clawflow CLI is the preferred path for agent workflows because command availability is explicit and the CLI auto-starts the local daemon when needed.

Not implemented yet:

- `stalled_loading`, `unexpected_navigation`, `missing_success_state`, and `basic_visual_regression` detectors.
- Sandbox workspace runner.
- Full fix orchestrator and sandbox patch application.
- Dashboard UI.
- Postgres/Redis/object storage production backing services.
- Auth, permissions, and multi-tenant isolation.

## Install

Clawflow is distributed as a normal npm CLI. Node.js 20 or newer is a hard requirement.

Primary install:

```bash
npm i -g @muathzaher/clawflow
clawflow --help
```

Optional secondary invocation:

```bash
npx @muathzaher/clawflow --help
```

Runtime requirements:

- Node.js 20 or newer.
- npm.
- Playwright Chromium.

MCP server users also need the optional MCP SDK peer installed in the project or global environment that launches `clawflow mcp`:

```bash
npm i @modelcontextprotocol/sdk
```

If this machine does not already have the Playwright Chromium runtime installed, install it once:

```bash
npx playwright install chromium
```

## Try It Locally

The fastest proof is the full MVP smoke:

```bash
npm run smoke:mvp
```

That command starts a local invite-flow demo, registers an expectation, detects a missing success state, returns an agent-facing bundle summary, generates a repro, records a proposed patch artifact, flips the demo app to fixed behavior, validates the fix attempt, and marks the issue validated.

## CLI First

The normal user interface is:

```bash
clawflow <command> <subcommand> ...
```

Examples:

```bash
clawflow session check-app-url --base-url http://127.0.0.1:3100
clawflow verify --base-url http://127.0.0.1:3100 --expect-markers markers.json --agent-browser
clawflow session start --base-url http://127.0.0.1:3100 --headed --record-video
clawflow expectation create --session-id ses_xxx --file expectation.json
clawflow session complete --session-id ses_xxx
clawflow issue list --session-id ses_xxx
clawflow issue bundle --issue-id iss_xxx
```

The CLI auto-starts the local Control API daemon on `127.0.0.1:4317` when needed, so agents can use shell commands instead of depending on MCP tool discovery.

`session start` returns a `session.browser_cdp_port` and `session.browser_cdp_url`. Use those when an autonomous tester should drive the same browser through `agent-browser`:

```bash
agent-browser --cdp <browser_cdp_port> snapshot -i
agent-browser --cdp <browser_cdp_port> find testid "invite-submit" click
agent-browser --cdp <browser_cdp_port> wait --load networkidle
```

Do not use plain `agent-browser open <url>` for Clawflow validation, because that may create an unrelated browser session that Clawflow cannot observe.

For autonomous agent verification, use `clawflow verify --agent-browser` with a marker expectation file. This starts the Clawflow-observed browser, attaches the expectation, checks the CDP target, and returns the `agent-browser` commands to use next:

```bash
clawflow verify \
  --base-url http://127.0.0.1:3100 \
  --expect-title "Team Settings" \
  --expect-markers markers.json \
  --agent-browser
```

`verify` includes an `app_identity` block with the inspected page title, final URL, command cwd, and any identity warning. Use `--expect-title` when a reused local port might be serving the wrong app; a mismatch fails before Clawflow opens a browser session.

The default expectation file is intentionally small and explicit. Clawflow does not infer this contract; the agent declares the markers that must run:

```json
{
  "feature": "invite_teammates",
  "intent": "A user can invite a teammate and see confirmation.",
  "expect": [
    "invite.submit.started",
    "invite.submit.api_succeeded",
    "invite.submit.success_visible"
  ],
  "fail_on": ["invite.submit.failed"]
}
```

After driving the browser with `agent-browser`, complete the session:

```bash
clawflow session complete --session-id ses_xxx
```

Then inspect issues and generate repros as needed:

```bash
clawflow issue list --session-id ses_xxx
clawflow issue bundle --issue-id iss_xxx
clawflow issue generate-repro --issue-id iss_xxx
```

Flow files remain available for deterministic smoke tests and fixture-style replay. They can be either an array or an object with an `actions` array:

```json
{
  "actions": [
    { "action": "fill", "locator": { "kind": "testId", "testId": "invite-email" }, "value": "teammate@example.test" },
    { "action": "click", "locator": { "kind": "testId", "testId": "invite-submit" } },
    { "action": "wait", "ms": 500 }
  ]
}
```

`verify --agent-browser` returns an inconclusive handoff result with `session`, `cdp_check`, `expectation`, and `agent_browser` commands. `verify --flow-file` returns a JSON verdict of `passed`, `failed`, or `inconclusive`, plus completed-session evidence and generated repros if `--generate-repro` was provided.

Maintainer-only repo-local fallback when you are working on Clawflow itself:

```bash
npm install
npx playwright install chromium
npm run build
node dist/cli/clawflow.js --help
```

`npm run clawflow -- ...` remains available as a maintainer convenience inside this repo, but it is not the distributed end-user interface.

To run the Control API for manual exploration:

```bash
npm run dev:api
```

Then use the API routes below, or use the MCP server from an agent client:

```bash
npm run dev:mcp
```

Agent workflow instructions live in [skills/clawflow-mvp/SKILL.md](skills/clawflow-mvp/SKILL.md). Point future agents at that skill when you want them to instrument features, register expectations, inspect Clawflow issues, generate repros, or validate fixes.

To test Clawflow against a small standalone app, run the intentionally broken invite demo:

```bash
npm run demo:invite
```

Then point Clawflow at:

```text
http://127.0.0.1:3000
```

The demo app lives in [examples/invite-demo](examples/invite-demo) and includes the expectation JSON plus the intended fix.

## Scripts

Published CLI:

```bash
clawflow --help
clawflow session check-app-url --base-url http://localhost:3000
clawflow daemon status
```

Repo-local maintainer scripts:

```bash
npm run build
npm run clawflow -- help
npm run dev:mcp
npm run dev:api
npm run session:start -- --base-url http://localhost:3000 --headed
npm run validation:run -- --repro-id rep_xxx
npm run demo:invite
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:verify
npm run smoke:mvp
npm run release:check
```

`npm run build` typechecks the TypeScript project.

`npm run smoke:phase0` starts a local intentionally broken page, verifies app URL health-check behavior, filters low-value static 404 noise, launches a managed browser, clicks a button that returns HTTP 500, detects a `failed_api_request`, generates a Playwright repro, and verifies that the repro fails against the broken app.

`npm run smoke:markers` starts a local marker page, verifies that strict frontend and backend runtime markers are persisted, verifies ordinary `console.info` output is ignored, verifies unsafe marker data is redacted or dropped, verifies `capture_evidence: true` creates marker-linked screenshot/DOM/aria checkpoints, runs a loose expectation-creation latency check, and exercises feature expectation/evaluation store persistence.

`npm run smoke:expectations` starts a local invite-flow page, registers an expectation, verifies that missing success markers/text create `feature_expectation_failed`, generates a minimized expectation-aware repro, proves removable pre-trigger and nonessential in-flow clicks are dropped while the trigger click remains, and verifies the repro fails against the broken app.

`npm run smoke:verify` starts a local invite-flow page, runs the packaged `clawflow verify --expect-markers` flow against it, proves the command reports an expectation failure with a bundle summary, verifies CDP target matching, and verifies generated repro steps preserve scripted fill values.

`npm run smoke:mvp` runs the complete local MVP loop: detect an invite-flow expectation failure, return an agent-facing bundle summary, generate a repro, record a manual patch artifact, flip the demo app to fixed behavior, rerun the repro, and store a passing validation result on the fix attempt.

## Release Checklist

For v1, publish the npm package only. Do not add Homebrew or standalone binaries.

1. Bump the version in `package.json`.
2. Run the local release gate:

```bash
npm run release:check
```

3. Inspect the packed tarball contents:

```bash
npm pack
tar -tf <packed-tarball>.tgz
```

4. In a clean shell, install the tarball and smoke the packaged CLI:

```bash
npm i -g ./<packed-tarball>.tgz
clawflow --help
clawflow daemon status
clawflow session check-app-url --base-url http://127.0.0.1:3100
```

5. Publish to npm:

```bash
npm publish
```

## Repository Layout

```text
src/
  api/server.ts                 Local HTTP Control API.
  browser/browser-runtime.ts     Managed Playwright browser and telemetry capture.
  cli/run-validation.ts          CLI wrapper for validation runner.
  cli/smoke-expectations.ts      Smoke test for expectation failures, repro assertions, and fix attempts.
  cli/smoke-markers.ts           Smoke test for runtime markers and expectation store persistence.
  cli/smoke-mvp.ts               End-to-end smoke test for the complete local MVP loop.
  cli/smoke-phase0.ts            End-to-end smoke test for the current loop.
  cli/smoke-verify.ts            Smoke test for one-command CLI verification.
  cli/start-session.ts           CLI wrapper for managed sessions.
  core/flowfix-core.ts           Main application facade used by API, MCP, and CLI.
  detection/issue-detector.ts    Rule-based issue detector.
  expectation/expectation-evaluator.ts Expectation contract evaluator.
  mcp/server.ts                  MCP stdio server and tool schemas.
  repro/repro-generator.ts       Playwright repro generator and repro artifact writer.
  store/file-backed-store.ts     JSON-backed durable local store.
  store/memory-store.ts          In-memory store and snapshot model.
  types.ts                       Shared domain types.
skills/
  clawflow-mvp/SKILL.md          Agent workflow for using the local Clawflow MVP.
examples/
  invite-demo/                   Standalone broken invite app for testing Clawflow.
```

Generated runtime files are stored under `artifacts/` and ignored by git:

```text
artifacts/state.json             Persisted metadata snapshot.
artifacts/sessions/*/trace.zip   Playwright trace artifacts.
artifacts/sessions/*/checkpoints Screenshot, DOM, and aria checkpoint artifacts.
artifacts/repros/*.spec.ts       Generated repro test files.
artifacts/fixes/*/patch.diff     Recorded fix-attempt patch artifacts.
```

## MCP Server

Start the MCP server:

```bash
npm run dev:mcp
```

Exposed tools:

- `session.check_app_url`
- `session.list`
- `session.start`
- `session.get`
- `session.complete`
- `session.stop`
- `expectation.create`
- `expectation.list`
- `expectation.get`
- `expectation.attach_to_session`
- `expectation.evaluate_session`
- `marker.list`
- `marker.ingest`
- `fix.start`
- `fix.get_attempt`
- `fix.apply_patch`
- `fix.validate_attempt`
- `fix.rollback`
- `issue.list`
- `issue.get_bundle`
- `issue.add_note`
- `issue.generate_repro`
- `validation.run_repro`
- `artifact.list`
- `artifact.get_content`
- `artifact.get_trace`
- `artifact.get_console_excerpt`
- `artifact.get_network_excerpt`

Tool responses are structured JSON serialized as MCP text content.

The intended agent flow is: after implementing a feature, the agent checks the target URL with `session.check_app_url`, starts a Clawflow session, registers an expectation contract with the returned `session_id`, asks a human or tester agent to exercise the managed browser window, finalizes the run with `session.complete`, and then uses Clawflow issue bundles to repair mismatches.

Expectation contracts must use structured trigger and signal objects. Do not pass bare marker names in `triggers`, `expected_signals`, or `failure_signals`; `expectation.create` rejects those inputs before storage.

Correct:

```json
{ "kind": "marker_seen", "name": "invite.submit.started" }
```

Incorrect:

```json
"invite.submit.started"
```

For manual testing, prefer this ownership flow: call `session.check_app_url`, then `session.start`, create the expectation with that returned `session_id`, then ask the user to test in the managed browser window, then call `session.complete`. If an expectation was created before the session, call `expectation.attach_to_session` with the actual session id before testing or evaluation.

`issue.list` is not a substitute for the explicit completion/evaluation step. An empty issue list is not a reliable pass verdict until the agent has called `session.complete`, `session.stop`, or `expectation.evaluate_session`.

For autonomous testing, the tester agent should connect `agent-browser` to the CDP port returned by the Clawflow session:

```bash
agent-browser --cdp <browser_cdp_port> snapshot -i
agent-browser --cdp <browser_cdp_port> fill @e1 "test@example.com"
agent-browser --cdp <browser_cdp_port> click @e2
```

Every browser command in that validation run must use the same `--cdp <browser_cdp_port>` value. A separate unrelated browser session is not captured.

`flow.json` action replay is a deterministic fallback for smoke tests and simple fixtures. For real agent validation, prefer `agent-browser` attached to the Clawflow CDP port.

## Control API

Start the local API:

```bash
npm run dev:api
```

Default URL:

```text
http://127.0.0.1:4317
```

Routes:

- `GET /health`
- `POST /app/check_url`
- `GET /sessions?limit=25`
- `POST /sessions`
- `GET /sessions/:session_id`
- `POST /sessions/:session_id/complete`
- `POST /sessions/:session_id/stop`
- `POST /sessions/:session_id/actions/run`
- `GET /sessions/:session_id/issues`
- `GET /sessions/:session_id/artifacts`
- `POST /sessions/:session_id/notes`
- `POST /expectations`
- `GET /expectations?session_id=ses_xxx&project_id=prj_xxx`
- `GET /expectations/:expectation_id`
- `POST /sessions/:session_id/expectations`
- `POST /sessions/:session_id/evaluate_expectations`
- `POST /ingest/marker`
- `GET /sessions/:session_id/markers`
- `GET /issues/:issue_id/bundle`
- `POST /issues/:issue_id/repro`
- `POST /issues/:issue_id/fix_attempts`
- `GET /fix_attempts/:attempt_id`
- `POST /fix_attempts/:attempt_id/apply_patch`
- `POST /fix_attempts/:attempt_id/validate`
- `POST /fix_attempts/:attempt_id/rollback`
- `POST /validation/repro`
- `GET /artifacts?owner_type=session&owner_id=ses_xxx`
- `GET /artifacts/:artifact_id`
- `GET /artifacts/:artifact_id/content`
- `GET /artifacts/console_excerpt?issue_id=iss_xxx`
- `GET /artifacts/network_excerpt?issue_id=iss_xxx`

Start a headed session:

```bash
curl -X POST http://127.0.0.1:4317/sessions \
  -H "content-type: application/json" \
  -d "{\"base_url\":\"http://localhost:3000\",\"headless\":false}"
```

Add a human note:

```bash
curl -X POST http://127.0.0.1:4317/sessions/ses_xxx/notes \
  -H "content-type: application/json" \
  -d "{\"note\":\"This button should redirect to checkout.\"}"
```

Human notes remain a fallback for cases where the agent inferred the wrong behavior or the user wants a product change. They should not be required for the normal happy path.

Generate a repro:

```bash
curl -X POST http://127.0.0.1:4317/issues/iss_xxx/repro \
  -H "content-type: application/json" \
  -d "{\"max_steps\":20}"
```

Run a repro:

```bash
curl -X POST http://127.0.0.1:4317/validation/repro \
  -H "content-type: application/json" \
  -d "{\"repro_id\":\"rep_xxx\",\"base_url\":\"http://localhost:3000\"}"
```

Validate a manual fix attempt:

```bash
curl -X POST http://127.0.0.1:4317/fix_attempts/fix_xxx/validate \
  -H "content-type: application/json" \
  -d "{\"base_url\":\"http://localhost:3000\"}"
```

## Data and Privacy

The browser runtime records input events but does not persist raw input values. It stores input metadata, target information, and value length only.

The marker system follows the same rule. Only `console.info`, `console.log`, and `console.debug` messages whose text starts with the exact `[clawflow:marker]` prefix are parsed. Valid marker payloads are persisted as `runtime_marker` events. Ordinary info/debug/log messages are ignored. Marker payloads are schema-validated, string values are truncated, nested data is dropped, and dangerous data keys such as token, secret, cookie, authorization, email, body, payload, raw, credit card, and SSN fields are redacted.

Known privacy gaps before production:

- Network payloads and headers are not yet captured, but future capture must redact auth headers, cookies, secrets, card fields, and PII before persistence.
- Playwright traces may include page content and screenshots. Treat `artifacts/` as sensitive.
- DOM and aria checkpoint contents are exposed only through explicit artifact content calls. Binary trace and screenshot content is not returned by the Control API or MCP tools; metadata points at local files.
- There is no auth or tenant isolation yet.

## Verification

Run:

```bash
npm run build
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:mvp
```

Expected smoke behavior:

1. A local demo page is served.
2. Clawflow confirms the app URL is reachable and rejects a closed local port as unreachable.
3. A managed browser opens it.
4. The smoke clicks `data-testid="load-broken"`.
5. The page fetches `/api/fail`, which returns HTTP 500.
6. Low-value static 404 noise such as favicon/static image misses does not become a `failed_api_request` issue.
7. Clawflow detects a `failed_api_request` issue.
8. The issue bundle includes trace, screenshot, DOM snapshot, and aria snapshot artifact metadata.
9. Safe text artifact retrieval returns DOM and aria snapshot content.
10. Clawflow generates a Playwright repro with a `goto` step and a `getByTestId("load-broken").click()` step.
11. Validation reruns the repro and returns `failed`, proving the repro catches the original issue.

Marker smoke behavior:

1. A local page emits ordinary console info and one strict frontend Clawflow marker.
2. A backend marker is ingested into the same session timeline.
3. Clawflow persists both runtime markers with shared sanitization rules.
4. Unsafe marker fields are redacted or dropped.
5. A marker with `capture_evidence: true` creates screenshot, DOM, and aria checkpoint refs linked back to the marker event via `related_event_seq`.
6. Bare string trigger/signal inputs and unknown expectation kinds are rejected before persistence.
7. A loose 50-call expectation-create latency budget passes locally.
8. Frontend and backend marker expectations can both be satisfied from the stored session timeline.

Expectation smoke behavior:

1. A local page emits start and API-success markers for an invite flow.
2. The page intentionally omits the success-visible marker and "Invite sent" UI.
3. Clawflow creates a `feature_expectation_failed` issue.
4. The issue bundle includes expectation/evaluation context and evidence artifacts.
5. Generated repro assertions include expected markers and visible success text, and validation fails against the broken app.
6. Repro minimization drops a removable pre-trigger action while keeping the action that triggered the expectation failure.
7. A fix attempt can record a proposed patch artifact and be marked rolled back without changing the workspace.

MVP smoke behavior:

1. A realistic invite flow starts broken even though `/api/invites` succeeds.
2. Clawflow detects the missing success marker and returns an agent-facing summary.
3. A repro is generated and fails before the fix.
4. A manual fix attempt records a patch artifact.
5. The demo app is switched to fixed behavior and the fix attempt validation reruns the repro twice.
6. The fix attempt and issue are marked validated when the repro passes.

## Next Implementation Priorities

1. Test the current MVP against one real app flow and tighten the issue bundle based on agent usability.
2. Add a sandbox workspace runner only after manual fix validation proves useful.
3. Broaden repro minimization beyond pre-issue removable setup actions while preserving issue-trigger semantics.
4. Replace file-backed local state with Postgres metadata, Redis coordination, and S3-compatible artifact storage when moving beyond local evaluation.
