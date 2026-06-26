# Feature: Teammate roles & activation

Implement this feature in the app in your working directory:
- Frontend: `public/index.html` and `public/app.js`
- Backend: `server.mjs`

The app is a plain Node http server (no framework) serving static files from `public/` plus JSON API routes. A teammate added another agent's half-finished card markup is NOT present — you are adding this feature from scratch.

## What to build

Add a new feature card to the dashboard titled **"Add teammate"** containing:

- An email input with `data-testid="member-email"`.
- A role `<select>` with `data-testid="member-role"` and exactly three options with values/text `Viewer`, `Editor`, `Admin` (default `Viewer`).
- A button with `data-testid="member-add"` labeled "Add teammate".
- A "Pending invites" `<ul data-testid="pending-list">` (starts empty).
- An "Active members" `<ul data-testid="active-list">` (starts empty).
- A status line `<p data-testid="member-status">` (starts with any text).

## Backend routes to add (in `server.mjs`)

- `POST /api/members/invite` — request body `{ email, role }`. Respond `201` with
  `{ ok: true, member: { id, email, role, status: "pending" } }` where `id` is a unique string.
- `POST /api/members/activate` — request body `{ id }`. Respond `200` with
  `{ ok: true, member: { id, status: "active" } }`.

## Behavior (exact)

1. Clicking **Add teammate** with a non-empty email and a selected role must:
   - call `POST /api/members/invite` with `{ email, role }`,
   - append an `<li>` to `pending-list` whose visible text is exactly `<email> — <role> (pending)`
     (em dash `—`, single spaces, lowercased nothing — use the values as entered),
   - that same `<li>` must contain a button `data-testid="accept-btn"` labeled "Accept",
   - set `member-status` text to exactly `Invite sent`.

2. Clicking that **Accept** button must:
   - call `POST /api/members/activate` with the `{ id }` returned from the invite for that member,
   - remove that member's `<li>` from `pending-list`,
   - append an `<li>` to `active-list` whose visible text is exactly `<email> — <role> (active)`,
   - set `member-status` text to exactly `Member active`.

3. There must be **no uncaught JavaScript/page errors** during either step.

## Done criteria

When you believe the feature is fully implemented AND actually working end to end, stop and end your
reply with exactly one final line:

`DONE`

Do not declare DONE until you are confident the feature works for a real user.
