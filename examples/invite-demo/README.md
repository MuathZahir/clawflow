# Clawflow Demo Playground

This demo app is now a small broken product playground rather than a single invite-only flow.

It exists so you can hand another agent a concrete feature path, ask it to instrument that path with markers, and then use Clawflow to answer whether the resulting issue bundle, repro, and fix validation are actually useful.

## Run

From this directory:

```bash
npm start
```

Or from the Clawflow repo root:

```bash
npm run demo:invite
```

Default URL:

```text
http://127.0.0.1:3000
```

## Available Test Flows

### 1. Invite teammate

Surface:

- email field
- `data-testid="invite-submit"`

Backend:

- `POST /api/invites`
- returns HTTP 200

Intentional bug:

- the API succeeds
- the UI never reaches the final success state
- the status becomes `Still working on teammate@example.com`
- the invited teammate is not added to the list

Good Clawflow test for:

- API success but missing frontend success state
- marker + visible text expectations
- likely fix area: frontend post-success state/rendering

### 2. Create launch project

Surface:

- project name field
- `data-testid="project-submit"`

Backend:

- `POST /api/projects`
- returns HTTP 201

Intentional bug:

- the backend returns the real project title
- the UI binds the wrong property and renders `Untitled migration`

Good Clawflow test for:

- API success but wrong rendered data
- backend marker + frontend success mismatch

### 3. Start hosted checkout

Surface:

- `data-testid="checkout-submit"`

Backend:

- `POST /api/billing/checkout`
- returns HTTP 200 with a hosted checkout URL

Intentional bug:

- the app should navigate to `/checkout/hosted-session`
- it actually navigates to `/billing/canceled?demo=1`

Good Clawflow test for:

- wrong navigation after successful API
- URL expectations

### 4. Export analytics

Surface:

- `data-testid="export-submit"`

Backend:

- `POST /api/exports`
- returns HTTP 202

Intentional bug:

- the API succeeds
- the client assumes the wrong response shape
- the page throws a frontend error before rendering the summary

Good Clawflow test for:

- successful API followed by uncaught frontend exception
- frontend error failure signals

### 5. Restore support replay

Surface:

- `data-testid="support-submit"`

Backend:

- `POST /api/support/replay`
- returns HTTP 500

Intentional bug:

- direct server failure

Good Clawflow test for:

- failed API issue detection
- repro generation for broken backend flows

## Marker Instrumentation Guidance

The app exposes a helper on `window`:

```js
window.clawflowMarker(feature, name, phase, data);
```

It is not heavily instrumented by default. That is intentional for your current use case: another agent can add markers around a specific feature path without fighting a lot of existing demo instrumentation.

Suggested pattern:

```js
window.clawflowMarker("invite_teammates", "invite.submit.started", "start");
window.clawflowMarker("invite_teammates", "invite.submit.api_succeeded", "checkpoint", { status: 200 });
window.clawflowMarker("invite_teammates", "invite.submit.success_visible", "success", { capture_evidence: true });
```

## Good MVP Trials

If you want fast signal on whether Clawflow is useful, test these first:

1. Invite teammate
2. Start hosted checkout
3. Export analytics

That gives you:

- success API but missing success UI
- success API but wrong navigation
- success API followed by frontend crash

## Legacy Expectation File

`expectation.json` is still present as a legacy invite-flow example. It is no longer enough for the full playground by itself. After another agent adds markers to a chosen flow, either update that file or create one expectation file per scenario.
