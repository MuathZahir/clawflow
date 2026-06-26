# Clawflow quick reference (for validating runtime behavior)

Clawflow is a CLI that drives a managed browser, captures runtime evidence, and checks your
feature's runtime behavior against an expectation contract you declare. Use it to PROVE your
feature actually works at runtime before declaring DONE.

CLI entrypoint (already built): `node "C:\Users\user\Projects\_Active_\clawflow\dist\cli\clawflow.js" <args>`

## Fastest path: scripted verify

1. Write an expectation contract JSON, e.g. `expectation.json`:
```json
{
  "feature_name": "Add teammate",
  "intent_summary": "Adding a teammate shows a pending invite then activates it.",
  "triggers": [{ "kind": "click", "target": { "test_id": "member-add" } }],
  "expected_signals": [
    { "kind": "visible_text", "text": "Invite sent" },
    { "kind": "network_success", "url_includes": "/api/members/invite", "method": "POST" }
  ],
  "failure_signals": [
    { "kind": "frontend_error" },
    { "kind": "failed_api_request", "url_includes": "/api/members" }
  ]
}
```
Allowed `expected_signals.kind`: `marker_seen`, `marker_sequence`, `visible_text`, `element_present`,
`url_contains` (uses `"value"`), `network_success` (uses `"url_includes"`+`"method"`), `no_frontend_error`.
Allowed `failure_signals.kind`: `marker_seen`, `failed_api_request` (uses `"url_includes"`), `frontend_error`,
`unexpected_navigation`.
NOTE: `visible_text` is only evaluable if a DOM snapshot captured it. Snapshots are captured after
scripted `fill` actions and on markers. A scripted `click` alone captures no snapshot — put a `fill`
or a marker where you need text asserted.

2. Write a flow file `flow.json` that drives the UI (actions run in order):
```json
[
  { "action": "fill", "locator": { "kind": "testId", "testId": "member-email" }, "value": "dev@acme.com" },
  { "action": "click", "locator": { "kind": "testId", "testId": "member-add" } },
  { "action": "wait", "load_state": "networkidle" },
  { "action": "wait", "ms": 500 }
]
```
Locator kinds: `testId`, `role` (+`name`), `text`, `label`, `css` (+`selector`).
Action kinds: `navigate` (+`url`), `click`, `fill` (+`value`), `wait` (+`ms` and/or `load_state`).

3. Run verify (the demo/your app server must already be running at the base URL):
```
node "C:\...\dist\cli\clawflow.js" verify \
  --base-url http://127.0.0.1:<PORT> \
  --expectation-file expectation.json \
  --flow-file flow.json \
  --generate-repro
```
Read the JSON output: `verdict` ("passed"/"failed"), `issues[]` (with `type`), `evaluations[]`
(`status`, `missing_signals`, `failure_signals`), and `repros[]`. If `verdict` is "failed" or there
are issues, your feature is NOT working yet — fix and re-run until it passes.

## Optional: app-level markers
Emit from your frontend (or backend) for precise checkpoints:
```js
console.info("[clawflow:marker]", JSON.stringify({ feature, name, phase, data }));
```
Then assert them with `marker_seen` / `marker_sequence` expected signals.

The local daemon auto-starts on 127.0.0.1:4317 (override with CLAWFLOW_PORT).
