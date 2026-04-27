Below is a buildable implementation plan for the product as an **agent-authored runtime validation and repair system**.

For the narrower local testable MVP, see `MVP.md`. This document intentionally includes architecture and roadmap details beyond the current MVP.

The current direction is marker and expectation driven. Browser telemetry is still essential, but it should be treated as evidence. The primary validation model should come from the agent that created the feature: the agent inserts structured runtime markers around expected success and failure paths, registers a feature expectation contract, asks the user to test naturally, and then Clawflow correlates app-level markers with browser evidence to identify where the implementation diverged.

## 0. Current repository state

The repository now contains a working Phase 0/early Phase 1 implementation. It is not yet the full production architecture described below.

### Implemented

* TypeScript project with Node 20+ target.
* Managed Playwright Chromium browser sessions.
* Browser telemetry capture:
  * clicks
  * input metadata without raw values
  * navigation
  * network requests/responses
  * failed requests
  * console warnings/errors
  * page errors
  * strict `[clawflow:marker]` runtime markers from console info/log/debug
  * Playwright trace artifact on session stop
  * screenshot, DOM HTML, and aria evidence checkpoints
* Rule-based issue detection for:
  * `uncaught_frontend_error`
  * `failed_api_request`
  * `dead_click`
  * `user_reported_subjective_issue`
* Minimal Playwright repro generation from captured event slices.
* Repro script artifact writing under `artifacts/repros`.
* Repro validation runner.
* File-backed local metadata persistence at `artifacts/state.json`.
* Persistent `FeatureExpectation` and `ExpectationEvaluation` records in the local store.
* Expectation evaluator that creates `feature_expectation_failed` issues for missing required signals or observed failure signals.
* MCP and Control API expectation/marker tools.
* Expectation-aware repro assertions for markers, marker sequences, visible text, URLs, and successful network responses.
* Repro minimization for removable pre-issue actions, with accepted removals validated by the same 3-run failure gate.
* Repro quality gates that run generated repros three times, compute `flake_score`, and reject non-reproducing/unstable repros.
* Fix attempt records with patch artifact capture and rollback status.
* MCP stdio server with tools:
  * `session.list`
  * `session.start`
  * `session.get`
  * `session.stop`
  * `issue.list`
  * `issue.get_bundle`
  * `issue.add_note`
  * `issue.generate_repro`
  * `validation.run_repro`
  * `artifact.list`
  * `artifact.get_content`
  * `artifact.get_trace`
  * `artifact.get_console_excerpt`
  * `artifact.get_network_excerpt`
  * `expectation.create`
  * `expectation.list`
  * `expectation.get`
  * `expectation.attach_to_session`
  * `expectation.evaluate_session`
  * `marker.list`
  * `fix.start`
  * `fix.get_attempt`
  * `fix.apply_patch`
  * `fix.validate_attempt`
  * `fix.rollback`
* Local HTTP Control API with routes for sessions, expectations, markers, issues, notes, repro generation, repro validation, fix attempts, fix attempt validation, artifact metadata, and safe text artifact content.
* `npm run smoke:phase0`, which proves the current loop and evidence artifacts end to end.
* `npm run smoke:markers`, which proves marker capture, marker redaction, and expectation/evaluation store persistence.
* `npm run smoke:expectations`, which proves expectation failure detection, expectation-aware repro validation, and pre-issue repro step minimization.
* `npm run smoke:mvp`, which proves the complete local MVP loop from expectation failure to repro-backed manual fix validation.

### Key files

* `src/core/flowfix-core.ts` - facade used by API, MCP, and CLI
* `src/browser/browser-runtime.ts` - managed browser runtime and instrumentation
* `src/detection/issue-detector.ts` - deterministic rules
* `src/expectation/expectation-evaluator.ts` - expectation contract evaluation and issue creation
* `src/repro/repro-generator.ts` - Playwright repro synthesis
* `src/validation/validation-runner.ts` - reruns generated repros
* `src/store/memory-store.ts` - in-memory data model
* `src/store/file-backed-store.ts` - local JSON persistence
* `src/mcp/server.ts` - MCP stdio tools
* `src/api/server.ts` - local Control API
* `src/cli/smoke-phase0.ts` - current end-to-end smoke
* `src/cli/smoke-markers.ts` - runtime marker and expectation store smoke
* `src/cli/smoke-expectations.ts` - expectation failure, repro assertion, and fix attempt smoke
* `src/cli/smoke-mvp.ts` - complete local MVP loop smoke

### Verification

```bash
npm run build
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:mvp
```

### Current gaps

The following are still required to reach the full target:

* Broader repro minimization across non-essential in-flow steps.
* Sandbox workspace runner.
* Full fix orchestration and sandbox patch application.
* Static checks and nearby smoke validation.
* Dashboard UI.
* Production storage: Postgres, Redis, and S3-compatible object storage.
* Auth, permissions, tenant isolation, and deployment packaging.

### Recommended next implementation slice

Validate the local MVP against real app flows, then broaden the fix-loop foundation before adding more generic detectors:

1. Test one real app flow and tighten bundle summaries based on agent usability.
2. Add sandbox workspace execution for install/build/dev/repro validation if manual validation proves useful.
3. Broaden generated repro minimization while preserving issue-trigger semantics and reliable failure.

Only after this should the project expand generic detectors and move into the sandbox workspace runner and automated fix loop.

## 1. Product shape to implement

The first shippable version should be:

**an MCP-first backend + managed browser runtime + runtime marker capture + expectation evaluator + repro generator + validation loop**

Not a full IDE, and not a generic testing platform.

Why this shape is practical now:

* MCP is the current standard way to connect external tools to agent clients. ([modelcontextprotocol.io][1])
* Claude Code supports custom subagents, hooks, and skills/plugins, which is enough to wire your service into a coding workflow. ([Claude API Docs][2])
* Codex supports explicit subagent workflows and custom agents, which fits your “spawn repair workers” concept. ([OpenAI Developers][3])
* Playwright already has an official MCP server and supports connecting multiple clients to the same bound browser session, which is exactly the primitive you want for “agent + platform + human share one runtime.” ([playwright.dev][4])

---

## 2. Recommended technical architecture

### 2.1 Core services

Build these as separate deployable services:

### A. Control API

Purpose:

* auth
* project/session CRUD
* repo/environment registration
* UI/API for dashboard

Recommended stack:

* **TypeScript + NestJS**
* PostgreSQL for metadata
* Redis for ephemeral coordination
* S3-compatible object storage for traces/videos/artifacts

Current implementation note:

* The repo currently has a minimal Node HTTP Control API in `src/api/server.ts`.
* Metadata is persisted through `FileBackedStore` to `artifacts/state.json`.
* This is intentionally a local development bridge before NestJS/Postgres/Redis/S3.

Why:

* your orchestration and MCP surface benefit from strong JSON typing and straightforward service composition
* Nest is good for tool APIs and internal event routing

### B. MCP Gateway

Purpose:

* expose tools to Claude Code / Codex / other MCP clients
* enforce permissions
* translate MCP tool calls into internal jobs

Recommended stack:

* **TypeScript**
* stateless service
* Redis pub/sub or job queue integration

It should expose tools like:

Currently implemented:

* `session.list`
* `session.start`
* `session.get`
* `session.stop`
* `issue.list`
* `issue.get_bundle`
* `issue.generate_repro`
* `issue.add_note`
* `validation.run_repro`
* `expectation.create`
* `expectation.list`
* `expectation.get`
* `expectation.attach_to_session`
* `expectation.evaluate_session`
* `marker.list`
* `fix.start`
* `fix.get_attempt`
* `fix.apply_patch`
* `fix.validate_attempt`
* `fix.rollback`

Still planned:

* `session.open_managed_browser`
* `session.attach_to_bound_browser`
* `issue.start_fix_loop`
* `validation.run_suite`
* `validation.get_status`
* artifact retrieval tools
* sandbox-backed fix loop tools

MCP is explicitly intended for standardized tool/data integration between LLM applications and external systems, so a dedicated gateway is the right boundary. ([modelcontextprotocol.io][1])

### C. Browser Runtime Service

Purpose:

* launch and manage isolated Playwright browser sessions
* capture actions, traces, video, DOM/accessibility snapshots
* capture strict Clawflow runtime markers from the app
* stream runtime events

Recommended stack:

* **Node.js 20+**
* Playwright
* containerized workers
* optional headed mode through remote browser UI

Relevant Playwright facts:

* Playwright MCP works with common MCP clients and requires Node 18+. ([playwright.dev][4])
* Playwright can bind a launched browser and allow multiple clients to connect to that same session. ([playwright.dev][5])
* Playwright tracing/Trace Viewer captures DOM snapshots, screenshots, network, console, timing, and errors. ([playwright.dev][6])

### D. Expectation Evaluation Service

Purpose:

* consume session telemetry, runtime markers, and browser evidence
* evaluate agent-authored feature expectations
* identify missing expected markers or browser-visible success states
* create `feature_expectation_failed` issues
* produce a concise repair brief for agents

Recommended stack:

* **TypeScript initially**, colocated with the current core
* can become a worker service once sessions and expectations are durable

Why:

* expectation evaluation is the central product loop
* marker and event ordering need to stay close to the session model
* the MVP should prove this loop before adding heavier classifier infrastructure

### E. Issue Detection Service

Purpose:

* consume session telemetry
* classify generic safety failures
* create structured issues
* score confidence/severity
* provide supporting signals for expectation failures

Recommended stack:

* **Python**
* async workers
* rule engine first, model-assisted classification second

Why Python here:

* easier to add classifiers, ranking logic, and future ML
* keeps the orchestration layer separate from inference logic

### F. Repro Generator

Purpose:

* turn observed session slice into deterministic Playwright repro
* minimize steps
* choose resilient locators
* synthesize assertions

Recommended stack:

* **TypeScript generator service**
* optionally Python helper for semantic summarization

Relevant Playwright facts:

* Playwright’s generator already prioritizes resilient locators based on role, text, and test ids. ([playwright.dev][7])
* Locators are central to Playwright’s retryability and auto-waiting. ([playwright.dev][8])
* Aria snapshots provide a structured YAML representation of the accessibility tree that can be stored and compared. ([playwright.dev][9])

### F. Fix Orchestrator

Purpose:

* hand issues to coding agents
* coordinate subagents
* validate proposed fixes
* gate merges / PRs

Recommended stack:

* **TypeScript orchestration service**
* talks to MCP clients, internal jobs, and repo sandboxes

### G. Sandbox / Workspace Runner

Purpose:

* clone repo
* run install/build/dev server/tests
* let agents inspect and patch code safely
* run validation in isolated environments

Recommended stack:

* containerized runner
* ephemeral filesystem
* CPU/memory/time quotas

OpenAI’s current Agents SDK direction explicitly emphasizes controlled workspaces and sandbox execution for long-horizon agent tasks, which matches this design. ([OpenAI][10])

---

## 3. High-level runtime flow

### 3.1 Happy-path implementation flow

1. Agent implements a feature.
2. Agent inserts app-level Clawflow markers around expected success and failure paths.
3. Agent calls `expectation.create`.
4. Agent calls `session.start`.
5. Platform creates:

   * session record
   * browser worker
   * optional sandbox workspace link
6. Agent or user opens the managed browser.
7. User exercises the app.
8. Browser worker emits:

   * runtime marker stream
   * action stream
   * console logs
   * network events
   * screenshots/video
   * DOM/accessibility snapshots
   * trace artifact
9. Expectation evaluator correlates markers, actions, and browser evidence.
10. Detection service adds generic safety issue candidates.
11. Repro generator turns an issue into a failing Playwright repro.
12. Agent calls `issue.start_fix_loop`.
13. Fix orchestrator:

   * assigns subagents
   * applies patch in sandbox
   * reruns repro
   * reruns expectation checks
   * runs nearby checks
14. Platform returns:

* root-cause summary
* patch
* evidence bundle
* validation status

---

## 4. Data model

Use PostgreSQL for relational metadata and object storage for large artifacts.

### 4.1 Tables

### `projects`

* `id`
* `owner_id`
* `name`
* `repo_url`
* `default_branch`
* `framework_hint` (`nextjs`, `react-spa`, `vite`, `unknown`)
* `created_at`

### `environments`

* `id`
* `project_id`
* `kind` (`local_tunnel`, `preview_url`, `sandbox_devserver`)
* `base_url`
* `auth_strategy` (`none`, `cookie_seed`, `credential_vault`, `scripted_login`)
* `created_at`

### `sessions`

* `id`
* `project_id`
* `environment_id`
* `started_by` (`agent`, `user`, `system`)
* `browser_endpoint`
* `status`
* `started_at`
* `ended_at`

### `session_events`

Partition by session and time.

* `id`
* `session_id`
* `ts`
* `event_type`
* `payload_json`
* `seq`

Event types:

* `runtime_marker`
* `nav`
* `click`
* `input`
* `console_error`
* `network_request`
* `network_response`
* `uncaught_exception`
* `dom_snapshot_ref`
* `aria_snapshot_ref`
* `screenshot_ref`
* `user_note`
* `rage_click_signal`
* `layout_shift_signal`

### `feature_expectations`

* `id`
* `project_id`
* `session_id` nullable
* `feature_name`
* `intent_summary`
* `source` (`agent_declared`, `user_declared`, `inferred`)
* `status` (`active`, `satisfied`, `violated`, `dismissed`)
* `scope_json`
* `triggers_json`
* `expected_signals_json`
* `failure_signals_json`
* `created_at`

Expected signal examples:

* `marker_seen`
* `marker_sequence`
* `visible_text`
* `url_contains`
* `network_success`
* `element_present`
* `no_frontend_error`
* `no_failed_api_request`

### `expectation_evaluations`

* `id`
* `expectation_id`
* `session_id`
* `status` (`pending`, `satisfied`, `violated`, `inconclusive`)
* `matched_trigger_seq`
* `satisfied_signals_json`
* `missing_signals_json`
* `failure_signals_json`
* `issue_id`
* `created_at`

### `issues`

* `id`
* `session_id`
* `type`
* `severity`
* `confidence`
* `title`
* `actual_outcome`
* `expected_outcome`
* `first_event_seq`
* `last_event_seq`
* `status`

### `repros`

* `id`
* `issue_id`
* `language` (`ts`)
* `playwright_version`
* `script_text`
* `assertion_strategy`
* `flake_score`
* `created_at`

### `fix_attempts`

* `id`
* `issue_id`
* `attempt_no`
* `status` (`started`, `patch_recorded`, `validated`, `rolled_back`)
* `patch_artifact_id`
* `validation`
* `summary`
* `created_at`
* `updated_at`

Current local implementation stores these fields in `artifacts/state.json` through `MemoryStore`/`FileBackedStore`. It records patch artifacts under `artifacts/fixes/*/patch.diff`, but it does not apply patches or run sandbox validation yet.

### `artifacts`

* `id`
* `owner_type`
* `owner_id`
* `artifact_type`
* `storage_url`
* `sha256`
* `size_bytes`

---

## 5. Browser/session implementation

### 5.1 Session modes

Ship in this order:

### Mode 1: managed browser

The platform launches Chromium in an isolated worker and gives the user a URL/window.

This should be the MVP because it is the easiest mode to instrument and control.

### Mode 2: shared bound browser

Use Playwright’s browser binding so:

* your service launches the session
* an MCP-connected agent can attach
* an internal diagnostic client can also attach

This is supported by Playwright’s bind/connect model and multi-client support. ([playwright.dev][5])

### Mode 3: external browser attachment

Later, support Chrome attachment / extension-assisted capture.

Do not start here.

### 5.2 Browser worker details

Each worker container should have:

* Node 20+
* Playwright installed
* Chromium
* ffmpeg or equivalent for video handling
* outbound network policy controls
* short-lived credentials

Recommended worker sizing for MVP:

* **2 vCPU**
* **4–6 GB RAM**
* **10–15 GB ephemeral disk**
* idle timeout: **10 min**
* hard max session: **45 min**

That is a recommendation, not a standard.

### 5.3 Capture strategy

Capture all of the following:

#### Mandatory

* strict `[clawflow:marker]` runtime markers
* Playwright trace
* screenshots on significant transitions
* console logs
* failed requests and status codes
* page errors / uncaught exceptions
* URL/history transitions
* action stream

#### Strongly recommended

* video or screencast
* aria snapshots at checkpoints
* DOM HTML snapshot references
* performance timing markers

Relevant Playwright support:

* traces can include DOM snapshots, network, console, screenshots, timing, and errors. ([playwright.dev][6])
* screenshots and screencast-related APIs are available in Playwright. ([playwright.dev][11])
* accessibility snapshots are supported through aria snapshots. ([playwright.dev][9])

### 5.4 Runtime marker transport

The MVP marker transport should use a strict console prefix so it works in any frontend without an SDK:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.success_visible",
  phase: "success",
  expectation_id: "exp_123",
  data: {}
}));
```

Rules:

* only persist console events with the exact `[clawflow:marker]` prefix
* parse and validate JSON payloads
* reject or truncate large payloads
* reject keys likely to contain secrets or raw user input
* store valid markers as `runtime_marker` session events
* keep ordinary `console.info` output out of persistence

Later, this can become a tiny `@clawflow/runtime` SDK, but the console transport is the fastest way to prove the product loop.

### 5.5 Event envelope

Use one normalized event schema everywhere:

```json
{
  "session_id": "ses_123",
  "seq": 418,
  "ts": "2026-04-19T15:22:31.114Z",
  "type": "network_response",
  "page_id": "page_main",
  "frame_id": "frame_root",
  "severity": "info",
  "payload": {
    "url": "https://api.example.com/checkout",
    "method": "POST",
    "status": 500,
    "request_id": "req_abc",
    "duration_ms": 812
  }
}
```

Marker event example:

```json
{
  "session_id": "ses_123",
  "seq": 419,
  "ts": "2026-04-19T15:22:31.140Z",
  "type": "runtime_marker",
  "page_id": "page_main",
  "frame_id": "frame_root",
  "severity": "info",
  "payload": {
    "feature": "invite_teammates",
    "name": "invite.submit.api_succeeded",
    "phase": "checkpoint",
    "expectation_id": "exp_123",
    "data": {
      "status": 200
    }
  }
}
```

---

## 6. Expectation evaluation and issue detection

The main MVP path should be expectation-driven, not generic detector-driven. Generic detectors remain useful as safety signals, but the compelling loop is:

1. agent builds feature
2. agent inserts markers
3. agent registers expectation
4. user tests naturally
5. Clawflow detects whether observed markers and browser evidence satisfy the expectation

### 6.1 Expectation model

Initial expectation fields:

* `feature_name`
* `intent_summary`
* `scope`
* `triggers`
* `expected_signals`
* `failure_signals`
* `source`
* `status`

Initial trigger kinds:

* `click`
* `navigation`
* `marker_seen`
* `manual_session_start`

Initial expected signal kinds:

* `marker_seen`
* `marker_sequence`
* `visible_text`
* `url_contains`
* `network_success`
* `element_present`
* `no_frontend_error`
* `no_failed_api_request`

Initial failure signal kinds:

* `marker_seen`
* `failed_api_request`
* `frontend_error`
* `unexpected_navigation`

### 6.2 Expectation evaluation pipeline

1. **trigger matching**

   * find active expectations for the session/project
   * detect whether a click, navigation, or marker starts an evaluation window

2. **signal collection**

   * collect runtime markers after the trigger
   * collect network, console, page error, nav, screenshot, DOM, and aria evidence

3. **signal evaluation**

   * mark expected signals as satisfied or missing
   * mark failure signals as observed
   * distinguish "pending/not yet tested" from "tested and failed"

4. **issue creation**

   * create `feature_expectation_failed` when required signals are missing or failure signals occur
   * include expectation, marker sequence, event slice, artifacts, and repro metadata in the issue bundle

5. **repair brief**

   * summarize expected marker sequence
   * summarize observed marker sequence
   * list missing markers and mismatched browser evidence

### 6.3 First expectation smoke

Use a local feature page:

* button: `data-testid="invite-submit"`
* click emits `invite.submit.started`
* API returns 200 and emits `invite.submit.api_succeeded`
* bug: success UI does not render and `invite.submit.success_visible` is never emitted

Expectation requires:

* `invite.submit.started`
* `invite.submit.api_succeeded`
* `invite.submit.success_visible`
* visible text `Invite sent`

Expected result:

* Clawflow creates `feature_expectation_failed`
* issue bundle contains marker sequence, missing marker, DOM/aria/screenshot evidence, and network excerpt
* generated repro fails because the expected success marker/text is absent

### 6.4 Generic issue detection engine

Start with **rules + scoring**, not an LLM-first detector.

### 6.5 Generic issue classes

Support only these first:

1. **uncaught_frontend_error**
2. **failed_api_request**
3. **stalled_loading**
4. **dead_click**
5. **unexpected_navigation**
6. **missing_success_state**
7. **basic_visual_regression**
8. **user_reported_subjective_issue**

### 6.6 Detection rules

#### uncaught_frontend_error

Trigger when:

* `pageerror`
* unhandled rejection
* repeated console `error` from same stack

Confidence:

* 0.95+

#### failed_api_request

Trigger when:

* XHR/fetch status 5xx
* critical endpoint 4xx after user action
* GraphQL errors in response body pattern

Confidence:

* 0.8–0.95

#### dead_click

Trigger when:

* click occurs
* no DOM mutation / navigation / request / success marker within N ms
* user retries same click 2+ times

Confidence:

* 0.6–0.85

#### missing_success_state

Trigger when:

* feature expectation exists
* request succeeds but success UI not observed
* or submit action never reaches expected postcondition
* or required success marker is missing

Confidence:

* 0.6–0.8

### 6.7 Generic detection pipeline

Use this pipeline:

1. **session segmentation**

   * split session into flows by route transition, form submit, modal open, etc.

2. **signal extraction**

   * errors
   * network anomalies
   * latency
   * rage clicks
   * DOM non-response
   * layout shifts

3. **rule evaluation**

   * deterministic rules first

4. **semantic enrichment**

   * optional model call to rewrite into:

     * title
     * expectation summary
     * actual outcome
     * probable root cause

5. **deduplication**

   * cluster issues by stack trace + endpoint + route + DOM target

### 6.8 Scoring formula

Use a simple weighted score initially:

`score = 0.35*runtime_signal + 0.25*network_signal + 0.20*interaction_anomaly + 0.10*repeatability + 0.10*user_note_bonus`

Create issue if `score >= 0.65`.

---

## 7. Repro generation

This is one of your most important components.

### 7.1 Inputs

* session event slice
* feature expectation
* observed marker sequence
* missing expected markers/signals
* trace metadata
* relevant screenshots
* route history
* expected browser-visible outcome
* auth/session seed

### 7.2 Output

A Playwright test file plus metadata:

```ts
test('repro: checkout button does not complete purchase', async ({ page }) => {
  await page.goto(process.env.BASE_URL + '/cart');
  await page.getByRole('button', { name: 'Checkout' }).click();
  await expect(page.getByText('Order confirmed')).toBeVisible();
});
```

Expectation-aware repros should assert both semantic and browser-visible success when possible:

* required marker sequence observed
* visible success marker or text observed
* URL changed to expected page
* request returns expected status
* known error element absent
* aria snapshot contains expected structure

### 7.3 Repro generation steps

#### Step 1: flow slicing

Take only the minimal contiguous set of events required to reproduce.

#### Step 2: locator synthesis

Prefer in this order:

1. `getByRole`
2. `getByLabel`
3. `getByText`
4. `getByTestId`
5. CSS/XPath only as fallback

This aligns with Playwright’s emphasis on resilient locators generated from roles, text, and test ids. ([playwright.dev][7])

#### Step 3: auth/bootstrap

Use one of:

* seeded cookie/localStorage state
* scripted login helper
* pre-auth preview URL

#### Step 4: assertion synthesis

Generate one primary assertion and at most two secondary checks.

Primary assertion types:

* expected runtime marker sequence observed
* visible success marker or text
* URL changed to expected page
* request returns expected status
* known error element absent
* aria snapshot contains expected structure

#### Step 5: minimization

Iteratively remove steps while preserving failure. The current local implementation starts with removable pre-issue action steps and validates each accepted removal with three replay attempts before rewriting the repro artifact.

### 7.4 Repro quality gates

Current implementation before accepting a generated repro:

* run 3 times
* require failure in at least 2/3 runs
* compute flake score
* reject repros that do not reproduce the issue or have `flake_score > 0.35`

Still planned:

* median runtime > 60s
* depends on unseeded third-party auth/captcha
* broader in-flow step minimization while preserving issue-trigger semantics

---

## 8. MCP surface design

### 8.1 Recommended tools

Expose these first:

### Session tools

* `session.start`
* `session.get`
* `session.stop`
* `session.open_managed_browser`
* `session.attach_to_bound_browser`

### Issue tools

* `issue.list`
* `issue.get`
* `issue.get_bundle`
* `issue.generate_repro`

### Expectation tools

* `expectation.create`
* `expectation.list`
* `expectation.get`
* `expectation.attach_to_session`
* `expectation.evaluate_session`

### Marker tools

* `marker.list`

### Validation tools

* `validation.run_repro`
* `validation.run_suite`
* `validation.get_status`

### Fix loop tools

* `fix.start`
* `fix.get_attempt`
* `fix.apply_patch`
* `fix.validate_attempt`
* `fix.rollback`
* `fix.promote_to_pr`

### Evidence tools

* `artifact.get_trace`
* `artifact.get_video`
* `artifact.get_console_excerpt`
* `artifact.get_network_excerpt`

### 8.2 Example MCP tool contract

```json
{
  "name": "issue.generate_repro",
  "description": "Generate a minimal Playwright repro for an issue from a captured validation session.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "issue_id": { "type": "string" },
      "language": { "type": "string", "enum": ["ts"] },
      "max_steps": { "type": "integer", "minimum": 1, "maximum": 50 }
    },
    "required": ["issue_id"]
  }
}
```

Expectation creation example. The implemented MCP schema now describes exact trigger and signal object variants; these arrays must not contain bare marker-name strings:

```json
{
  "name": "expectation.create",
  "description": "Register an agent-authored feature expectation with marker and browser-visible success signals.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "feature_name": { "type": "string" },
      "intent_summary": { "type": "string" },
      "session_id": { "type": "string" },
      "triggers": {
        "type": "array",
        "items": {
          "oneOf": [
            { "type": "object", "properties": { "kind": { "const": "click" }, "target": { "type": "object" } }, "required": ["kind"] },
            { "type": "object", "properties": { "kind": { "const": "marker_seen" }, "name": { "type": "string" } }, "required": ["kind", "name"] }
          ]
        }
      },
      "expected_signals": {
        "type": "array",
        "items": {
          "oneOf": [
            { "type": "object", "properties": { "kind": { "const": "marker_seen" }, "name": { "type": "string" } }, "required": ["kind", "name"] },
            { "type": "object", "properties": { "kind": { "const": "visible_text" }, "text": { "type": "string" } }, "required": ["kind", "text"] }
          ]
        }
      },
      "failure_signals": {
        "type": "array",
        "items": {
          "oneOf": [
            { "type": "object", "properties": { "kind": { "const": "marker_seen" }, "name": { "type": "string" } }, "required": ["kind", "name"] },
            { "type": "object", "properties": { "kind": { "const": "failed_api_request" }, "url_includes": { "type": "string" } }, "required": ["kind"] }
          ]
        }
      }
    },
    "required": ["feature_name", "intent_summary", "triggers", "expected_signals"]
  }
}
```

### 8.3 Permissions

Support these scopes:

* `session:read`
* `session:write`
* `issue:read`
* `issue:write`
* `expectation:read`
* `expectation:write`
* `marker:read`
* `validation:run`
* `fix:write`
* `artifact:read`

---

## 9. Agent orchestration plan

### 9.1 Agent roles

Use a parent orchestrator plus subagents.

This matches current Claude Code and Codex capabilities around explicit subagents and specialized instructions. ([Claude API Docs][2])

### Parent orchestrator

Responsibilities:

* register expectations after implementing features
* decide whether issue is worth fixing automatically
* launch subagents
* merge findings
* request validation
* summarize result

### Subagent A: issue triager

Input:

* issue bundle
* expectation contract
* observed marker sequence
* trace excerpts
* logs

Output:

* issue type
* confidence
* suspected subsystem

### Subagent B: code investigator

Input:

* repo
* suspected files/routes
* failure signature

Output:

* candidate root cause
* target files
* patch plan

### Subagent C: patcher

Input:

* target files
* patch plan
* constraints

Output:

* code diff

### Subagent D: validator

Input:

* repro
* patch
* nearby smoke checks

Output:

* pass/fail
* regression evidence

### 9.2 Claude Code integration

Use hooks for deterministic moments like:

* after edit
* after task end
* before commit
* when awaiting user input

Claude Code hooks are designed for deterministic shell-command execution at lifecycle points. ([Claude API Docs][12])

Good usage:

* after code edit → suggest validation session
* before finishing task → run relevant repros
* after fix applied → fetch issue status

### 9.3 Codex integration

Use skills for reusable workflows and subagents for parallel repair work.

OpenAI documents skills as reusable bundles anchored by `SKILL.md`, and Codex subagents as explicit parallel specialized workers. ([OpenAI Developers][13])

---

## 10. Sandbox/workspace plan

### 10.1 Workspace lifecycle

For each fix attempt:

1. create ephemeral workspace
2. clone repo
3. restore dependency cache
4. install dependencies
5. boot app
6. expose preview URL internally
7. run repro + smoke checks
8. save patch/artifacts
9. destroy workspace

### 10.2 Workspace quotas

Recommended initial limits:

* CPU: 4 vCPU
* RAM: 8 GB
* disk: 20 GB
* max wall time: 20 min
* network egress: restricted allowlist if possible

### 10.3 Supported app frameworks in MVP

Support only a narrow set first:

* Next.js
* React + Vite
* simple Node backend
* Supabase/Firebase-backed frontends where local emulation is optional

Do not begin with:

* mobile apps
* Electron
* heavy microservice stacks
* complex SSO-only enterprise apps

---

## 11. Validation strategy

### 11.1 Levels of validation

#### Level 1: issue repro rerun

Did the exact repro go green?

#### Level 2: neighboring smoke tests

Run 3–10 basic route/flow checks around the touched area.

#### Level 3: static guards

* lint
* typecheck
* unit tests if present

### 11.2 Validation decision policy

Promote patch only if:

* repro passes 2/2 reruns
* no critical smoke regression
* typecheck/lint pass if configured

### 11.3 Smoke generation

Use route map + touched file heuristics:

* if checkout files changed, run cart → checkout → confirmation smoke
* if auth files changed, run login → account smoke

---

## 12. Storage and observability

### 12.1 Storage design

Use:

* **PostgreSQL** for metadata
* **S3/R2/MinIO** for traces, videos, screenshots, patches
* **Redis** for locks/session coordination
* **ClickHouse** later for large-scale event analytics

For MVP, Postgres + object store + Redis is enough.

### 12.2 Retention

Suggested default:

* traces/videos: 7 days
* screenshots: 14 days
* issues/repros/patches: 90 days
* redacted structured summaries: longer-term

### 12.3 Internal telemetry

Track:

* session startup latency
* marker capture latency
* expectation evaluation latency
* issue detection latency
* % of changed features with expectation contracts
* % of expectation failures diagnosed without user-authored bug descriptions
* repro generation success rate
* repro flake rate
* fix attempt success rate
* average tokens and compute per successful fix
* average time from issue detected to validated patch

---

## 13. Security and privacy

### 13.1 Session isolation

Every browser and workspace should be isolated per customer/project.

### 13.2 Secrets

Use:

* scoped environment variables
* encrypted credential vault
* temporary signed tokens
* never store raw secrets in traces

### 13.3 Data redaction

Before persisting artifacts, redact:

* password inputs
* auth headers
* cookies
* PII patterns in network payloads
* card fields
* marker payload keys likely to contain raw inputs, secrets, tokens, cookies, emails, or request/response bodies

### 13.4 Safe auto-fix policy

Do not default to silent production mutation.
Default policy should be:

* propose patch
* validate in sandbox
* return diff / PR

---

## 14. Recommended phase plan

## Phase 0 — technical spike (1–2 weeks)

Goal:
prove the core loop.

Build:

* launch managed Playwright browser
* capture trace + console + network
* capture screenshot/DOM/aria evidence artifacts
* create one issue from a failed API call
* generate one basic repro
* rerun repro in sandbox

Exit criteria:

* reproducible issue bundle from a demo app
* agent can consume and understand it

Current status:

* Complete for the browser-evidence spike.
* `npm run smoke:phase0` proves a reproducible issue bundle from an intentionally broken demo app.
* `npm run smoke:markers` proves strict runtime marker capture, marker payload redaction, and expectation/evaluation store persistence.
* `npm run smoke:expectations` proves `feature_expectation_failed` creation, expectation-aware repro assertions, and removal of a pre-trigger repro step.
* `npm run smoke:mvp` proves issue bundle summaries and repro-backed manual fix validation.
* MCP and Control API can expose the bundle, repro, and validation result.
* Screenshot/DOM/aria artifacts are captured and exposed as metadata, with safe text retrieval for DOM/aria content.
* Remaining Phase 0 hardening: test the local MVP against real app flows and broaden repro minimization.

## Phase 1 — MVP foundation (3–5 weeks)

Build:

* Control API
* MCP Gateway
* Browser Runtime Service
* runtime marker capture
* expectation model and evaluator
* Postgres + object storage
* expectation-aware issue detector
* basic repro generator
* dashboard with sessions/issues/expectations/artifacts

Support:

* managed browser only
* one framework family first, ideally Next/Vite React

Exit criteria:

* user/agent can start session
* agent can register a feature expectation
* app can emit structured markers
* expectation failure creates an issue without the user explaining expected behavior
* reproducible Playwright test generated for 60%+ of expectation failures and objective issues

Current status:

* Partially complete.
* User/agent can start sessions.
* Four issue types have initial detectors.
* Runtime marker capture and expectation data persistence are implemented.
* Expectation evaluation and expectation-aware repro assertions are implemented.
* Repro generation exists with 3-run validation, flake scoring, and pre-issue action minimization.
* Fix attempt records can store patch artifacts, rollback status, and manual repro validation results, but do not apply patches or run sandbox validation yet.
* Dashboard, Postgres/object storage, and production Control API are not implemented.

## Phase 2 — fix loop (3–4 weeks)

Build:

* expectation-aware validation reruns
* sandbox workspace runner
* fix orchestrator
* subagent workflow templates
* validation runner
* PR/diff artifact output

Exit criteria:

* agent can take an issue bundle, patch code, and verify fix in sandbox

## Phase 3 — hardening (4+ weeks)

Build:

* issue clustering
* auth state seeding
* repro minimization and quality-gate hardening
* generic stalled loading/unexpected navigation/basic visual regression detectors
* smoke test generation
* browser binding / shared client attachment

This phase is where you use Playwright’s multi-client browser connectivity more deeply. ([playwright.dev][5])

---

## 15. Concrete build choices I would make

### Backend

* NestJS
* Postgres
* Redis
* BullMQ or equivalent
* S3-compatible object store

### Browser worker

* Node 20
* Playwright
* Chromium
* container per session
* headed + headless support

### Runtime validation

* TypeScript expectation evaluator first
* strict marker schema and redaction
* rules as supporting safety detectors
* later add Python/model-assisted summarization/classification

### Dashboard

* Next.js
* session replay-like timeline
* issue cards
* artifact viewer
* repro code view
* patch diff view

### Auth

* simple project-scoped tokens first
* GitHub OAuth later
* repo access via app/install flow later

---

## 16. Critical engineering constraints

These are the ones that will decide whether the product feels magical or useless.

### Constraint 1: session startup must feel fast

Target:

* browser ready in **under 5 seconds**

### Constraint 2: issue detection must happen during use, not long after

Target:

* expectation failure surfaced in **under 2 seconds** after timeout/failure signal
* objective issue surfaced in **under 2 seconds** after signal

### Constraint 3: repro quality must beat raw recording

Target:

* generated repros should be **short, readable, and rerunnable**
* repro assertions should include expected markers or expectation-derived browser checks when available
* not just raw click dumps

### Constraint 4: fix loop must be bounded

Target:

* maximum 3 automated fix attempts per issue before escalation to human review

### Constraint 5: cost must be controlled

Introduce budgets:

* browser minutes per project/day
* token budget per fix attempt
* sandbox runtime quota
* cap on parallel subagents

Codex subagents consume more tokens than single-agent runs, so budgeting matters from the start. ([OpenAI Developers][3])

---

## 17. What not to build yet

Do not build these in the first implementation:

* Chrome extension capture as the primary path
* mobile app/device testing
* full visual AI review
* broad detector catalog before marker/expectation loop
* generalized CI platform
* enterprise multi-tenant RBAC complexity
* “fix anything in any stack”

Those are expansion paths, not MVP needs.

---

## 18. Definition of done for v1

You have a real v1 when all of this works:

1. Agent can start a validation session through MCP.
2. Agent can register a feature expectation and instrument runtime markers.
3. User can use the app in a managed browser without manually describing expected behavior.
4. Platform captures telemetry, markers, and evidence artifacts.
5. Platform detects expectation failures and supporting generic issues, including at least:

   * missing expected marker
   * failure marker observed
   * frontend exception
   * failed API request
   * dead click
   * missing success state
6. Platform can generate a minimal Playwright repro for common expectation failures and objective failures.
7. Agent can run a bounded fix loop in sandbox.
8. Platform returns:

   * issue summary
   * expectation contract
   * observed marker sequence
   * repro
   * patch/diff
   * validation results
   * trace/video links

[1]: https://modelcontextprotocol.io/specification/2025-11-25 "Specification - Model Context Protocol"
[2]: https://docs.anthropic.com/en/docs/claude-code/sub-agents "Create custom subagents - Claude Code Docs"
[3]: https://developers.openai.com/codex/subagents "Subagents – Codex | OpenAI Developers"
[4]: https://playwright.dev/docs/getting-started-mcp "Playwright MCP | Playwright"
[5]: https://playwright.dev/docs/release-notes "Release notes | Playwright"
[6]: https://playwright.dev/docs/trace-viewer-intro?utm_source=chatgpt.com "Trace viewer"
[7]: https://playwright.dev/docs/best-practices?utm_source=chatgpt.com "Best Practices"
[8]: https://playwright.dev/python/docs/locators?utm_source=chatgpt.com "Locators | Playwright Python"
[9]: https://playwright.dev/docs/aria-snapshots?utm_source=chatgpt.com "Snapshot testing"
[10]: https://openai.com/index/the-next-evolution-of-the-agents-sdk/ "The next evolution of the Agents SDK | OpenAI"
[11]: https://playwright.dev/docs/screenshots?utm_source=chatgpt.com "Screenshots"
[12]: https://docs.anthropic.com/en/docs/claude-code/hooks-guide "Automate workflows with hooks - Claude Code Docs"
[13]: https://developers.openai.com/cookbook/examples/skills_in_api "Skills in OpenAI API"

