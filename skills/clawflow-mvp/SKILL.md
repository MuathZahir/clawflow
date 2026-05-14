---
name: clawflow-mvp
description: Use when implementing, modifying, or validating a web app feature in a Clawflow-enabled repo, including adding runtime markers and expectations, starting managed browser sessions for user or agent-browser testing, diagnosing Clawflow issues, generating repros, or validating manual fixes through the Clawflow CLI.
---

# Clawflow MVP

## Purpose

Use Clawflow as a local runtime validation loop for agent-built web features. The goal is to prove whether the feature behavior matches the agent-authored expectation, then produce a concise issue bundle and reliable repro for fixing.

## Default Surface

Prefer the Clawflow CLI, not MCP.

Why:

- every coding agent can run shell commands
- CLI command availability is explicit
- the CLI auto-starts the local Clawflow daemon when needed
- the workflow is less fragile than relying on MCP tool surfacing

Use MCP only if the user explicitly asks for it or if the environment already depends on it.

## Install And Invocation

Treat `clawflow` as the interface, not `npm run clawflow --`.

For distributed use, assume the user is not in the Clawflow repo.

The normal requirement is an installed CLI on PATH:

```bash
clawflow --help
```

If that works, use `clawflow ...` for the rest of the workflow.

If `clawflow` is not on PATH, install it:

```bash
npm i -g @muathzaher/clawflow
clawflow --help
```

Optional secondary invocation after publish:

```bash
npx @muathzaher/clawflow --help
```

Developer-only fallback:

- If you are explicitly working on the Clawflow source repo itself, you may use the repo-local CLI.
- That is a maintainer workflow, not the distributed end-user path.

Developer fallback commands:

```bash
npm run build
node dist/cli/clawflow.js --help
```

Only use repo-local fallbacks after the installed CLI path has failed or when the task is explicitly about the Clawflow source repo itself.

Resolve commands in this order:

1. Installed binary on PATH:

```bash
clawflow session check-app-url --base-url http://127.0.0.1:3100
```

2. Install the published CLI if it is missing:

```bash
npm i -g @muathzaher/clawflow
clawflow session check-app-url --base-url http://127.0.0.1:3100
```

3. Repo-local built CLI when you are inside the Clawflow repo:

```bash
node dist/cli/clawflow.js session check-app-url --base-url http://127.0.0.1:3100
```

4. Package script fallback only if the current repo actually defines it:

```bash
npm run clawflow -- session check-app-url --base-url http://127.0.0.1:3100
```

Do not assume unrelated app repos expose a `clawflow` package script, and do not assume the user has the Clawflow repo checked out locally.

If you are working inside the Clawflow repo itself and the built CLI is missing, build once:

```bash
npm run build
```

## Required Preflight

Before asking the user to test:

1. Verify the app URL is reachable.
2. Resolve a working Clawflow CLI invocation.
3. If using autonomous browser testing, verify `agent-browser` is installed and can run.

Resolve the Clawflow command in this order:

```bash
clawflow --help
```

```bash
npm i -g @muathzaher/clawflow
```

```bash
clawflow --help
```

Maintainer-only repo fallback:

```bash
node dist/cli/clawflow.js --help
```

```bash
npm run clawflow -- help
```

Once one works, use that same form consistently for the rest of the run.

Preferred health check after command resolution:

```bash
clawflow session check-app-url --base-url http://127.0.0.1:3100
```

If the CLI cannot be run, stop and say Clawflow is not available in this environment.

Agent-browser check:

```bash
agent-browser --version
agent-browser skills get core
```

If `agent-browser` is missing and the user wants autonomous browser testing, install it:

```bash
npm i -g agent-browser
agent-browser install
```

If `agent-browser` starts but reports daemon/socket/version problems, run:

```bash
agent-browser doctor --offline --quick
```

Only run `agent-browser doctor --fix` after explaining that it can perform repair actions such as reinstalling Chrome or purging stale local state.

The user must test inside the managed Clawflow browser session created by `session start`. A normal browser tab is not observed by Clawflow.

For autonomous browser testing, drive the same Clawflow browser with `agent-browser` by connecting to the CDP port returned by `session start`. Do not let `agent-browser` create an unrelated browser session.

## Default Workflow

1. Add app markers around the feature path:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.api_succeeded",
  phase: "checkpoint",
  data: { status: 200 }
}));
```

Use `data.capture_evidence: true` on markers when you need a semantic screenshot/DOM/aria checkpoint at that exact UI state:

```ts
console.info("[clawflow:marker]", JSON.stringify({
  feature: "invite_teammates",
  name: "invite.submit.success_visible",
  phase: "success",
  data: { capture_evidence: true }
}));
```

2. Create a small marker expectation file. This is the default expectation surface; do not generate or infer it from diffs:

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

3. Prefer agent-browser verification for autonomous testing. Start the Clawflow-observed browser and request a CDP handoff:

```bash
clawflow verify --base-url http://127.0.0.1:3100 --expect-title "Team Settings" --expect-markers markers.json --agent-browser
```

The `verify --agent-browser` output includes `session`, `cdp_check`, `app_identity`, `expectation`, and suggested `agent_browser` commands. If `cdp_check.status` is not `matched`, treat the run as inconclusive and do not drive that browser with `agent-browser`.

Use `--expect-title` when a reused local port might be serving the wrong app. A title mismatch fails before Clawflow opens a browser session.

Drive the browser with the returned CDP port:

```bash
agent-browser --cdp <browser_cdp_port> snapshot -i
agent-browser --cdp <browser_cdp_port> find testid "invite-submit" click
agent-browser --cdp <browser_cdp_port> wait --load networkidle
```

Then complete and inspect:

```bash
clawflow session complete --session-id ses_xxx
clawflow issue list --session-id ses_xxx
```

Use one-command scripted verification only for deterministic fixtures and smoke tests:

```bash
clawflow verify --base-url http://127.0.0.1:3100 --expect-markers markers.json --flow-file flow.json --generate-repro
```

The flow file can use test ids, labels, text, roles, or CSS selectors:

```json
{
  "actions": [
    { "action": "fill", "locator": { "kind": "testId", "testId": "invite-email" }, "value": "teammate@example.test" },
    { "action": "click", "locator": { "kind": "testId", "testId": "invite-submit" } },
    { "action": "wait", "ms": 500 }
  ]
}
```

4. Use the lower-level session flow only when the feature cannot be scripted or a human/tester agent must explore it. First check the app URL:

```bash
clawflow session check-app-url --base-url http://127.0.0.1:3100
```

5. Start a managed browser session against the app URL. Use `--headed` when a human is expected to test:

```bash
clawflow session start --base-url http://127.0.0.1:3100 --headed --record-video
```

The JSON response includes `session.browser_cdp_port` and `session.browser_cdp_url`. Preserve those values for `agent-browser` if an agent will exercise the app.

If `session start` returns only `browser_endpoint: "managed-playwright"` and no `browser_cdp_port`, the local Clawflow daemon is stale. Stop the old daemon and rerun the command after rebuilding or reinstalling the current Clawflow CLI so the CDP-enabled daemon starts. On Windows, identify the listener with:

```powershell
netstat -ano | Select-String ':4317'
```

Then stop only that Clawflow daemon PID:

```powershell
Stop-Process -Id <pid> -Force
```

6. Create a rich feature expectation with the returned `session_id` only when the simple marker expectation is not enough.

Rich expectation JSON remains available for visible text, URL, network, and element checks:

```json
{
  "feature_name": "Invite teammates",
  "intent_summary": "A user can invite a teammate and see confirmation.",
  "triggers": [{ "kind": "click", "target": { "test_id": "invite-submit" } }],
  "expected_signals": [
    { "kind": "marker_seen", "name": "invite.submit.started" },
    { "kind": "marker_seen", "name": "invite.submit.api_succeeded" },
    { "kind": "marker_seen", "name": "invite.submit.success_visible" },
    { "kind": "visible_text", "text": "Invite sent" }
  ],
  "failure_signals": [
    { "kind": "marker_seen", "name": "invite.submit.failed" },
    { "kind": "failed_api_request", "url_includes": "/api/invites" },
    { "kind": "frontend_error" }
  ]
}
```

Create it with:

```bash
clawflow expectation create --session-id ses_xxx --file expectation.json
```

Never pass marker names as bare strings in `triggers`, `expected_signals`, or `failure_signals`; Clawflow rejects those inputs before storage.

7. Exercise the feature in the Clawflow-observed browser.

For a human tester, tell the user to test in the managed browser window that Clawflow opened and wait for them to say they are done.

For an autonomous tester, use `agent-browser` against the returned CDP port:

```bash
agent-browser --cdp <browser_cdp_port> snapshot -i
agent-browser --cdp <browser_cdp_port> fill @e1 "test@example.com"
agent-browser --cdp <browser_cdp_port> click @e2
agent-browser --cdp <browser_cdp_port> wait --load networkidle
agent-browser --cdp <browser_cdp_port> snapshot -i
```

If refs are unstable, re-run `snapshot -i` and use fresh refs. Semantic locators are also acceptable:

```bash
agent-browser --cdp <browser_cdp_port> find label "Teammate email" fill "test@example.com"
agent-browser --cdp <browser_cdp_port> find testid "invite-submit" click
```

If `agent-browser` commands fail with local daemon/socket permission errors in a sandboxed agent environment, rerun the exact `agent-browser` command with the required local permissions. Do not switch to a separate browser as a workaround.

8. Finalize the run:

```bash
clawflow session complete --session-id ses_xxx
```

9. Then inspect issues:

```bash
clawflow issue list --session-id ses_xxx
```

10. For each issue, fetch the issue bundle first. Prefer `bundle.summary` for triage:

- `diagnosis`
- `observed_markers`
- `missing_signals`
- `failure_signals`
- `repro_id`
- `next_actions`
- `artifact_counts`

11. Generate a repro if needed:

```bash
clawflow issue generate-repro --issue-id iss_xxx
```

12. Fix the app code manually in the workspace.

13. Start and validate a fix attempt:

```bash
clawflow fix start --issue-id iss_xxx
clawflow fix validate --attempt-id fix_xxx --base-url http://127.0.0.1:3100
```

Treat the fix as accepted only when the fix attempt stores `validation.status: "passed"` and the issue is marked `validated`.

## Agent-Browser Workflow

Clawflow is the observer and evaluator. `agent-browser` can be the browser-driving system when it attaches to the same Chromium instance through the CDP port returned by Clawflow.

Use this division of labor:

1. Builder agent adds markers and starts the Clawflow session.
2. Builder agent creates the expectation with the real `session_id`.
3. Human or tester agent exercises the feature in the Clawflow-observed browser session.
4. Builder agent completes the session and diagnoses from Clawflow evidence, not from screenshots or chat descriptions alone.

Required same-browser rule:

- If using `agent-browser`, read `session.browser_cdp_port` from the same Clawflow command form you resolved earlier.
- Every `agent-browser` command must include `--cdp <browser_cdp_port>`.
- Do not use plain `agent-browser open <url>` for Clawflow validation, because that can create an unrelated browser that Clawflow does not observe.
- Do not use `agent-browser --session`, `--profile`, or `--auto-connect` for Clawflow validation unless it still connects to the exact CDP port returned by Clawflow.

Recommended autonomous flow:

1. Prefer `clawflow verify --expect-markers ... --agent-browser` for autonomous validation.
2. Parse `session.id`, `session.browser_cdp_port`, and `cdp_check` from the handoff response.
3. Verify the CDP target points at the app URL before using `agent-browser`; if it does not, discard the run and start a fresh Clawflow session.
4. Use `agent-browser --cdp <browser_cdp_port> snapshot -i` to discover refs.
5. Use `agent-browser --cdp <browser_cdp_port>` for all fill/click/wait/assertion steps.
6. Run `clawflow session complete --session-id <session.id>`.
7. Fetch issues and bundles through Clawflow, not from `agent-browser` output alone.
8. Use `--flow-file` only for deterministic fixtures and smoke tests.

## Important Rules

- `issue list` does not replace the explicit completion step after a manual test.
- Do not treat an empty `issue list` result as a pass verdict unless you first called `session complete`, `session stop`, or `expectation evaluate-session`.
- Prefer `session complete` because it makes the finalize-and-evaluate step explicit in one call.
- Use `marker ingest` when backend code can emit semantic checkpoints into the same session timeline.
- Never include raw request bodies, response bodies, tokens, cookies, emails, secrets, or other sensitive values in backend marker data.

## Useful Commands

```bash
clawflow daemon status
clawflow daemon start
clawflow verify --base-url http://127.0.0.1:3100 --expect-title "Team Settings" --expect-markers markers.json --agent-browser
clawflow verify --base-url http://127.0.0.1:3100 --expect-markers markers.json --flow-file flow.json --generate-repro
clawflow session check-app-url --base-url http://127.0.0.1:3100
clawflow session start --base-url http://127.0.0.1:3100 --headed --record-video
clawflow session complete --session-id ses_xxx
clawflow expectation create --session-id ses_xxx --file expectation.json
clawflow expectation evaluate-session --session-id ses_xxx
clawflow marker list --session-id ses_xxx
clawflow marker ingest --session-id ses_xxx --feature invite_teammates --name invite.api.db_write_succeeded --phase checkpoint --data-json "{\"status\":200}"
clawflow issue list --session-id ses_xxx
clawflow issue bundle --issue-id iss_xxx
clawflow issue generate-repro --issue-id iss_xxx
clawflow fix start --issue-id iss_xxx
clawflow fix apply-patch --attempt-id fix_xxx --patch-file patch.diff
clawflow fix validate --attempt-id fix_xxx --base-url http://127.0.0.1:3100
clawflow validation run-repro --repro-id rep_xxx --base-url http://127.0.0.1:3100
agent-browser --version
agent-browser skills get core
agent-browser --cdp <browser_cdp_port> snapshot -i
agent-browser --cdp <browser_cdp_port> find testid "invite-submit" click
```

## Local Smoke Commands

Run these from the Clawflow repo when validating the system itself:

```bash
npm run build
npm run smoke:phase0
npm run smoke:markers
npm run smoke:expectations
npm run smoke:mvp
```

Use `npm run smoke:mvp` as the quickest proof of the full local MVP loop.

## Guardrails

- Never persist raw input values in markers or expectations.
- Only use exact `[clawflow:marker]` console messages for runtime markers.
- Do not put secrets, cookies, tokens, request bodies, raw user input, emails, card data, or SSNs in marker data.
- Backend markers must follow the same rule. Primitive-only data, dangerous keys redacted, nested objects dropped.
- Treat `artifacts/` as sensitive runtime output.
- Keep feature expectations focused on user-visible success and meaningful runtime checkpoints.
- Do not build sandbox or production infrastructure until the local MVP proves useful on real app flows.
