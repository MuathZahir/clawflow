# Product Requirements Document

For the narrower local testable MVP, see `MVP.md`. This document intentionally describes the broader product target beyond the current MVP.

## Current Implementation Status

This document describes the full target product. The current repository already implements a working Phase 0/early Phase 1 slice:

* TypeScript application core in `src/core/flowfix-core.ts`
* managed Playwright browser runtime in `src/browser/browser-runtime.ts`
* file-backed local metadata store in `src/store/file-backed-store.ts`
* rule-based detector in `src/detection/issue-detector.ts`
* repro generator in `src/repro/repro-generator.ts`
* validation runner in `src/validation/validation-runner.ts`
* MCP stdio gateway in `src/mcp/server.ts`
* local HTTP Control API in `src/api/server.ts`
* Phase 0 smoke test in `src/cli/smoke-phase0.ts`
* marker and expectation store smoke test in `src/cli/smoke-markers.ts`
* expectation failure and expectation-aware repro smoke test in `src/cli/smoke-expectations.ts`
* strict `[clawflow:marker]` runtime marker capture with data redaction
* persistent `FeatureExpectation` and `ExpectationEvaluation` records in the local store
* expectation evaluator that creates `feature_expectation_failed` issues
* agent-facing issue bundle summaries with diagnosis, observed markers, missing signals, repro pointer, and next actions
* expectation-aware repro assertions for markers, marker sequences, visible text, URLs, and network success
* repro quality gates that run generated repros three times and compute `flake_score`
* repro minimization for removable pre-issue actions, with accepted removals preserving reliable failure
* fix attempt records with patch artifact capture, stored manual validation results, validation status, and rollback status

Current supported issue types:

* `uncaught_frontend_error`
* `failed_api_request`
* `feature_expectation_failed`
* `dead_click`
* `user_reported_subjective_issue`

Current storage is local JSON plus artifacts under `artifacts/`, not Postgres/Redis/S3 yet.

Current evidence artifact support includes Playwright traces plus screenshot, DOM HTML, and aria checkpoints stored under `artifacts/sessions/*`. Issue bundles include session artifact metadata, and safe text artifact content is available through MCP and the Control API.

Current verification commands:

```bash
npm run build
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:mvp
```

Remaining work to satisfy this PRD fully includes broader repro minimization, sandboxed fix attempts, automated fix orchestration, dashboard UI, production storage, auth, permissions, and deployment hardening.

---

## 🏷️ Working Name

**“FlowFix”** *(placeholder — we can refine later)*

---

# 🎯 1. PRODUCT OVERVIEW

## 1.1 Vision

Build an **agent-integrated runtime validation and repair system** that:

* lets coding agents declare what a generated feature is expected to do
* captures app-level runtime markers from expected success and failure paths
* observes real user interactions and browser-visible evidence during testing
* detects mismatches between agent intent, app execution, and browser reality
* generates reproducible failures
* enables AI agents to fix them iteratively

---

## 1.2 Problem Statement

Modern “vibe coders”:

* rely heavily on AI (e.g. Claude Code, Codex)
* lack debugging expertise
* struggle to reproduce and fix runtime issues
* do not want to translate broken UI behavior into detailed bug reports

Existing tools:

* Sentry → show errors but don’t fix
* LogRocket → replay sessions but no automation
* Playwright → powerful but dev-heavy
* Console logs → unstructured and disconnected from agent intent

👉 Missing layer:
**“Agent intent → Runtime markers → Browser evidence → Fix → Validate” loop**

---

## 1.3 Target Users

### Primary:

* Vibe coders (AI-first builders)
* Indie developers using AI tools

### Secondary:

* Small startup teams
* Engineers wanting faster debugging loops

---

# 🧩 2. CORE PRODUCT CAPABILITIES

## 2.0 Product Principle

Clawflow should minimize the burden on the user. The normal workflow is not that the user explains what should have happened. The agent that created the feature should declare expected behavior and instrument meaningful runtime paths. The user should be able to test naturally, then Clawflow should tell the agent where the implementation diverged.

## 2.1 Session-Based Debugging

User or agent starts a **validation session**

System captures:

* app-level Clawflow runtime markers
* DOM snapshots
* user actions (clicks, inputs, navigation)
* network requests/responses
* console logs/errors
* screenshots/video
* performance metrics

---

## 2.2 Runtime Markers

Agents should be able to insert structured markers around expected feature paths:

* handler started
* validation passed or failed
* API call started/succeeded/failed
* success branch reached
* expected UI state rendered
* known failure branch reached

Initial MVP transport can use strict console events:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.api_succeeded",
  phase: "checkpoint",
  data: { status: 200 }
}));
```

The runtime must only persist messages with the strict marker prefix and must redact or reject raw user input, secrets, cookies, tokens, and sensitive payloads.

---

## 2.3 Agent-Authored Expectations

After implementing a feature, the agent declares a lightweight expectation contract:

* feature name and intent summary
* optional routes or UI scope
* triggers that start evaluation, such as a click, route, or marker
* expected marker sequence
* optional browser-visible assertions, such as text, URL, or element presence
* failure markers and generic failure signals

Example:

```json
{
  "feature_name": "Invite teammates",
  "intent_summary": "A user can send a teammate invite and see confirmation.",
  "triggers": [
    { "kind": "click", "target": { "test_id": "invite-submit" } }
  ],
  "expected_signals": [
    { "kind": "marker_seen", "name": "invite.submit.started", "within_ms": 500 },
    { "kind": "marker_seen", "name": "invite.submit.api_succeeded", "within_ms": 3000 },
    { "kind": "marker_seen", "name": "invite.submit.success_visible", "within_ms": 3000 },
    { "kind": "visible_text", "text": "Invite sent", "within_ms": 3000 }
  ],
  "failure_signals": [
    { "kind": "marker_seen", "name": "invite.submit.failed" },
    { "kind": "failed_api_request", "url_includes": "/api/invites" },
    { "kind": "frontend_error" }
  ]
}
```

---

## 2.4 Issue Detection Engine

Primary detection:

* feature expectation failed
* expected marker missing after a trigger
* failure marker observed
* expected browser-visible success state missing
* app marker sequence contradicts browser evidence

### Objective detection:

* JS runtime errors
* failed API calls (4xx/5xx)
* broken navigation
* unresponsive UI elements
* missing expected state transitions

### Heuristic detection:

* long loading times
* repeated user retries (rage clicks)
* UI inconsistencies

---

## 2.5 Repro Generator

System converts session → **minimal deterministic repro**

Output:

* Playwright test (internal artifact)
* structured flow:

  * steps
  * expected marker sequence
  * expected browser-visible outcome
  * actual outcome
  * failure point

---

## 2.6 Agent Integration Layer (MCP)

Expose tools via MCP:

### Core tools:

Current implemented MCP tools:

* `session.list`
* `session.start`
* `session.get`
* `session.stop`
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
* `issue.list`
* `issue.get_bundle`
* `issue.add_note`
* `issue.generate_repro`
* `validation.run_repro`
* `artifact.list`
* `artifact.get_trace`
* `artifact.get_content`
* `artifact.get_console_excerpt`
* `artifact.get_network_excerpt`

Required future MCP tools:

* `validation.run_suite`
* `validation.get_status`
* `fix.promote_to_pr`
* `artifact.get_video`
* sandbox-backed fix-loop tools that actually apply patches and run isolated validation
* `spawn_subagent(task)` or equivalent client-specific orchestration

---

## 2.7 Agent Fix Loop

### Flow:

1. Agent implements feature
2. Agent inserts markers and registers expectations
3. User tests in the managed browser
4. Clawflow detects expectation mismatch
5. Agent receives issue
6. Agent analyzes:

   * repro
   * expectation contract
   * observed marker sequence
   * logs
   * screenshots/DOM/aria
   * codebase
7. Agent proposes fix
8. Agent applies patch
9. System reruns repro and expectation checks
10. Validate success

---

## 2.8 Human Feedback Layer

User can:

* correct the agent's inferred expectation
* add note: “this should redirect to billing, not dashboard”
* mark an issue as expected behavior
* approve/reject fix

Human feedback is a correction channel, not the primary source of expected outcomes.

---

## 2.9 Validation Engine

After fix:

* replay session
* verify issue resolved
* ensure no regressions (basic checks)

---

# 🏗️ 3. SYSTEM ARCHITECTURE

## 3.1 High-Level Components

### 1. MCP Server

* interface for agents (Claude Code, Codex)

### 2. Session Orchestrator

* manages browser sessions
* tracks state

### 3. Browser Runtime

* Playwright-based
* instrumented Chromium

### 4. Data Capture Layer

* structured runtime markers
* DOM snapshots
* logs
* network
* user actions

### 5. Expectation Evaluation Engine

* matches triggers against session events
* evaluates marker sequences and browser-visible signals
* creates expectation failure issues

### 6. Issue Detection Engine

* generic safety detectors for runtime errors, failed requests, dead clicks, loading stalls, and visual regressions
* supporting signals for expectation failures

### 7. Repro Generator

* converts session → test

### 8. Agent Execution Engine

* manages subagents
* runs fix loops

### 9. Validation Engine

* replays flows and expectation assertions
* verifies fixes

### 10. Storage

* sessions
* traces
* issues
* repros
* expectations
* marker events

---

## 3.2 Data Flow

```id="1"
Agent → start_session
        ↓
Agent → create_expectation + insert markers
        ↓
Browser session starts
        ↓
User interacts with app
        ↓
Data captured (markers + actions + logs + DOM + screenshots)
        ↓
Expectation evaluation + issue detection runs
        ↓
Expectation mismatch or generic issue generated
        ↓
Repro created
        ↓
Agent consumes issue
        ↓
Agent proposes fix
        ↓
Validation engine runs repro
        ↓
Result returned
```

---

# ⚙️ 4. FUNCTIONAL REQUIREMENTS

## 4.1 Session Management

* create session
* attach repo/environment
* record interactions
* terminate session

---

## 4.2 Browser Integration

* controlled Chromium instance
* headless + headed modes
* remote access via UI (optional)

---

## 4.3 Issue Detection

* detect feature expectation failures
* detect missing required markers
* detect failure markers
* correlate browser evidence with marker sequences
* detect runtime errors
* detect API failures
* detect UI failures

---

## 4.4 Runtime Marker Capture

* capture strict Clawflow marker events from browser console or future SDK transport
* reject arbitrary logs as marker events
* validate marker schema
* redact marker payloads
* preserve marker sequence in issue bundles

---

## 4.5 Expectation Management

* create expectation
* list expectations
* attach expectation to session/project
* evaluate expectation against session events and artifacts
* mark expectation satisfied, violated, inconclusive, or dismissed

---

## 4.6 Repro Generation

* convert session → minimal steps
* include expectation-derived assertions
* assert marker sequence where possible
* stable selectors
* deterministic execution

---

## 4.7 Agent APIs (MCP)

All tools must:

* be stateless where possible
* return structured JSON
* include confidence levels

---

## 4.8 Fix Validation

* run repro
* rerun expectation checks
* verify resolution
* detect regressions

---

# 🧪 5. NON-FUNCTIONAL REQUIREMENTS

## 5.1 Performance

* session startup < 3s
* issue detection < 5s after event
* repro generation < 10s

---

## 5.2 Scalability

* support concurrent sessions
* isolate environments per user

---

## 5.3 Reliability

* deterministic repros
* retry mechanisms
* marker events must be ordered and correlated with browser events
* expectation failures must distinguish "not yet tested" from "tested and failed"

---

## 5.4 Security

* sandboxed execution
* no arbitrary code execution without isolation
* secure repo access
* marker payload redaction by default
* no raw input values, secrets, auth tokens, cookies, or sensitive request payloads in marker events

---

## 5.5 Cost Efficiency

* optimize browser usage
* reuse sessions where possible
* limit agent loops

---

# ⚠️ 6. RISKS & MITIGATIONS

## Risk 1: Wrong issue detection

Mitigation:

* combine markers, browser telemetry, screenshots, DOM, aria, network, and console signals
* allow human feedback

---

## Risk 2: Bad or misleading markers

Mitigation:

* keep markers structured and schema-validated
* pair success markers with browser-visible evidence where possible
* allow users and agents to dismiss or correct expectations

---

## Risk 3: Agent “fixes” wrong thing

Mitigation:

* enforce validation
* require agent-authored expectation contracts for changed features

---

## Risk 4: Flaky repros

Mitigation:

* selector stabilization
* retries
* DOM diffing
* marker sequence assertions

---

## Risk 5: High cost

Mitigation:

* limit session duration
* prioritize critical flows

---

# 🚀 7. MVP SCOPE (VERY IMPORTANT)

## Must Have:

Implemented now:

* MCP server
* browser session (Playwright)
* capture logs + network + actions
* capture screenshot, DOM, aria, and trace artifacts
* detect basic issues: errors, failed requests, dead clicks, user notes
* generate simple repro
* allow agent/API to run repro
* local Control API
* file-backed metadata persistence
* runtime marker capture with strict `[clawflow:marker]` parsing
* expectation data model and persistence
* expectation MCP/API tools
* expectation-aware issue type: `feature_expectation_failed`
* agent-facing issue bundle summaries
* repro assertions generated from expected markers and browser-visible success signals
* repro quality gates with `flake_score`
* repro minimization for removable pre-issue actions
* fix attempt records with patch artifact capture, manual validation results, and rollback status

Still useful beyond the local testable MVP:

* broader repro minimization across non-essential in-flow steps
* usable session/issue/expectation viewer

---

## Nice to Have:

* stalled loading detector
* unexpected navigation detector
* basic visual regression detector
* subagents
* automatic fix loop
* UI dashboard

These remain unimplemented.

---

## Not in MVP:

* full self-healing system
* advanced UX feedback interpretation
* Chrome attachment (use managed browser first)

---

# 🧭 8. GO-TO-MARKET STRATEGY

## Positioning

NOT:

* testing tool
* QA platform

YES:

> “Your agent watches you test the feature it built, understands where its own implementation failed, and fixes it.”

---

## Early adopters:

* Cursor / Claude Code users
* indie hackers
* SaaS builders

---

# 🏁 9. SUCCESS METRICS

* Time to detect issue
* Time to reproduce bug
* Time to fix issue
* % of changed features with expectation contracts
* % of expectation failures diagnosed without user explanation
* % of issues resolved automatically
* user retention

---

# 🔥 FINAL TAKE

This is now:

👉 **Not a testing tool**
👉 **Not a Playwright wrapper**

It is:

> **An agent-authored runtime validation and repair layer for AI-built applications**
