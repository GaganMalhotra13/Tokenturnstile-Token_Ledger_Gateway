# TokenTurnstile — Frontend

React console (Vite + React 18) for the TokenTurnstile project.
Landing page → Login/Signup → Welcome → full admin console (Overview,
Department Ledger, API Keys, Audit Logs, Threshold Alerts).

**This frontend now fetches live data from the real backend** (`GET
/api/v1/overview`, `/departments`, `/logs`) and subscribes to its
Server-Sent Events stream for real-time updates — no polling. If the
backend isn't reachable, it falls back to static demo data and shows a
"Demo data" indicator instead of breaking.

## Requirements

- Node.js 18+
- The backend running (`cd ../backend && npm run seed && npm start`)
  for live data — the frontend still works standalone on demo data
  without it.

## Local development

```bash
npm install
npm run dev
```

Opens on http://localhost:5173 with hot reload. Point `VITE_API_BASE_URL`
at a different backend URL if it's not on `localhost:3000`:

```bash
VITE_API_BASE_URL=http://localhost:4000 npm run dev
```

## Production build

```bash
npm run build      # outputs to dist/
npm run preview    # serves the production build locally on :4173
```

Verified to compile and serve cleanly.

## Deploying

`dist/` is a fully static site — deploy it anywhere that serves static
files:

- **Vercel / Netlify**: point either at this `frontend/` directory.
  Build command: `npm run build`. Output directory: `dist`. Set
  `VITE_API_BASE_URL` as an environment variable to your deployed
  backend's URL.
- **Any static host / nginx / S3+CloudFront**: run `npm run build` and
  upload the contents of `dist/`.

## Responsive behavior

- **Desktop / tablet (>640px)**: top navigation bar with all five
  console tabs visible.
- **Phone (≤640px)**: the top nav is replaced by a fixed bottom tab bar
  (icon + label per tab). Tables scroll horizontally within their panel
  instead of overflowing the page. Forms, KPI rows, and card grids
  collapse to a single column.

## Two ways to sign in

- **Demo admin** — `demo@tokenturnstile.dev` / `demo1234` lands you in the
  full multi-tab console (Overview, Department Ledger, API Keys, Audit
  Logs, Alerts) covering every department.
- **Sign up** — choose Employee or Admin and enter the matching company
  invite code. Employees pick a department and receive a real API key;
  admins need the separate admin invite code and land in the global
  console. Employees land on **My Console** instead: their department's live budget, and a form
  that fires an actual request through the real gateway using your own
  key. Type a prompt, hit send, and watch it get allowed or blocked
  live — this isn't a canned response, it's the same `POST
  /api/v1/chat/completions` endpoint any real client would call,
  checked against your department's real rate limit and budget.
- Your key is stored in this browser's `localStorage` after signup (the
  raw key is only ever shown once, same as any real API key). If it's
  missing on a later visit, My Console offers a "Generate my API key"
  button that provisions a fresh one the same way.

## How the live connection works

- `src/api.js` holds every fetch call plus `subscribeToLiveEvents()`,
  which opens an `EventSource` against `/api/v1/stream`.
- `App.jsx` fetches once on entering the console (`loadOverview`,
  `loadLogs`), then re-fetches automatically whenever the SSE stream
  reports a new `request_log` event — which the backend only sends
  after Postgres has actually committed that row via `LISTEN`/`NOTIFY`.
- Revoking a key (`handleRevokeKey`) updates the UI immediately, then
  calls `PATCH /api/v1/keys/:id/revoke` to persist it for real — if
  that fails, it reloads from the backend to resync rather than leaving
  the UI in a state that doesn't match the database.
- The green/amber **Live / Demo data** indicator in the console header
  reflects `dataSource` state — it's not decorative, it tells you
  whether what you're looking at is real.

## What's still front-end only

Role separation (admin console vs. My Console) is enforced by which
view the frontend renders, not by the backend rejecting the wrong
role's requests — a member's JWT could technically still call an admin
route directly. Stated in `backend/README.md`'s limitations section
too, not hidden.
