# AI API Token & Rate Governor

A real-time gateway that enforces per-key rate limits and per-department
budget limits **atomically, using PostgreSQL as the source of truth** —
built as a DBMS-centric B.Tech final-year project. See `docs/PRD.md` for
the full requirements this implements, and `docs/REPORT_OUTLINE.md` for
how to turn this codebase into your written report.

No real LLM calls are made anywhere in this project — token counts and
costs are simulated (`src/lib/costEstimator.js`), documented openly per
the PRD's stated Non-Goals.

## What's actually being demonstrated

| Technique | Where |
|---|---|
| Sliding-window rate limiter (in-memory) | `src/lib/slidingWindow.js` |
| Transaction + `SELECT ... FOR UPDATE` row locking | `src/services/gatewayService.js` |
| `BEFORE INSERT` trigger enforcing budget at the DB layer | `db/schema.sql` |
| Range partitioning by day + partition pruning | `db/schema.sql`, `db/partition_maintenance.sql` |
| Window functions for reporting | `db/schema.sql` (views), `/` and `/departments/:id` pages |
| Append-only audit ledger | `db/schema.sql` (`token_ledger` + no-update/no-delete triggers) |
| **Row-Level Security (multi-tenant isolation)** | `db/rls_policies.sql`, `src/routes/rlsDemo.js` |
| **Real-time push via `LISTEN`/`NOTIFY`** | `db/realtime_notify.sql`, `src/realtime/pgListener.js`, `src/routes/stream.js` |
| **JSON API for the React frontend** | `src/routes/api.js` (CORS-enabled, feeds `../frontend`) |

### Row-Level Security — department data isolation

A dedicated, deliberately unprivileged Postgres role (`gateway_app`) is
created during seeding. RLS policies on `departments`, `token_ledger`,
and `api_request_logs` restrict every query from that role to only the
department set in the session (`SET LOCAL app.current_department_id`).

This is enforced by Postgres itself, not application code — proven by
`GET /api/v1/rls-demo/:departmentId/leak-test?target=<otherDeptId>`,
which deliberately writes a query asking for a *different* department's
data than the session is scoped to. It returns zero rows every time,
because RLS ANDs its policy onto the query regardless of what the query
itself asks for.

### Real-time push — no polling anywhere

`db/realtime_notify.sql` adds an `AFTER INSERT` trigger on
`api_request_logs` that calls `pg_notify('gateway_events', ...)` on
every logged request. The backend holds one dedicated `LISTEN`
connection (`src/realtime/pgListener.js`) and re-broadcasts every
notification to connected frontend clients over Server-Sent Events
(`GET /api/v1/stream`). The push originates inside Postgres the instant
a transaction commits — there is no `setInterval` or polling loop
anywhere in this path.

### Real authentication, linked to a department

`db/auth.sql` creates a `users` table with a real bcrypt password hash
(generated via `pgcrypto`'s `crypt()`/`gen_salt('bf')` for the seeded
demo account, or via `bcryptjs` for anyone signing up through the API)
and a `department_id` foreign key.

- **The seeded demo account** (`demo@tokenturnstile.dev`) has
  `role = 'System Admin'` and `department_id = NULL` — it oversees every
  department and gets the full multi-tab console. Its password is supplied
  through `DEMO_ADMIN_PASSWORD` when the destructive seed is run.
- **Every new signup** (`POST /api/v1/auth/signup`) picks one
  department to join, validates the `COMPANY_CODE`, gets `role = 'member'`,
  and — this is the interactive part — the endpoint **auto-provisions a
  real API key** for that department in the same transaction and returns
  the raw key once. Admin signup validates the separate
  `ADMIN_INVITE_CODE`, gets global `System Admin` access, and does not
  receive a department API key. An employee code cannot grant admin access.
  Members land on a personal "My Console" page where
  they can fire an actual request through the real gateway
  (`POST /api/v1/chat/completions`) using their own key, and watch it
  get allowed or blocked live against their department's real budget
  and rate limit — not a canned demo response.

Sessions are JWTs (`JWT_SECRET` in `.env`), verified on reload via
`GET /api/v1/auth/me`.

### Admin console and policy settings

Admin signup uses the separate `ADMIN_INVITE_CODE`; successful admin login
opens the global dashboard. The admin console includes live overview metrics,
department budgets, API-key provisioning/revocation, audit logs, threshold
alerts, and a **Policy Settings** tab. There, admins can set each tier's
requests-per-window and window length, plus the budget warning percentage.
Policy edits are stored in PostgreSQL and the rate limiter applies them
immediately. Budget hard-blocking remains at 100% of the department's cost or
token budget.

Dashboard API routes require a valid JWT. Global data and policy changes
require the `System Admin` role; members can only read their department's
summary and provision keys for their own department.

## Requirements

- Node.js 18+
- PostgreSQL 14+ (needed for `DETACH PARTITION ... CONCURRENTLY`)

## Setup

```bash
npm install
cp .env.example .env        # edit with your local Postgres credentials
# Set required database/auth values in .env; use a DEMO_ADMIN_PASSWORD for seed.
createdb ai_governor         # or your platform's equivalent

npm run seed                 # loads schema.sql + partition_maintenance.sql,
                              # creates demo departments/keys, backfills
                              # 14 days of simulated traffic
npm test                     # integration-tests signup against the seeded database
```

`npm run seed` drops and recreates the project tables. Run it only against a
disposable development/test database. `npm test` requires that database to be
seeded and starts a temporary backend process to verify health checks, employee
and admin signup, invite-code rejection, and API-key provisioning.
For an existing database, apply `db/governance_settings.sql` instead of reseeding;
it adds the policy setting without dropping project data.

The seed script prints raw demo API keys to the console — copy one for
testing the gateway endpoint.

### Neon setup without demo data

The Neon production branch is configured for Postgres only. From this
directory, pull its connection variables into the ignored `.env.local` file,
then initialize the schema:

```bash
neon env pull --service postgres
npm run bootstrap:neon
npm run test:neon
```

`bootstrap:neon` is restricted to a configured Neon connection and refuses
to run if the `public` schema already contains tables. It creates the
application schema, RLS policies, and notification triggers in one
transaction, but does **not** create demo users, API keys, departments, or
sample traffic. Do not run `npm run seed` against a database with data; that
script drops and recreates application tables.

Set distinct `COMPANY_CODE` and `ADMIN_INVITE_CODE` values in your backend
environment before enabling employee or admin signup. For Render, configure:

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Set to `production` to enforce production database configuration |
| `DATABASE_URL` | Direct PostgreSQL connection; required by the dedicated `LISTEN`/`NOTIFY` client |
| `DATABASE_URL_POOLED` | Pooled PostgreSQL connection for normal API/database queries |
| `JWT_SECRET` | Secret used to sign and verify login tokens; provide a long, random value |
| `RLS_APP_PASSWORD` | Password for the least-privileged `gateway_app` role used by the RLS demo |
| `COMPANY_CODE` | Private employee signup code |
| `ADMIN_INVITE_CODE` | Private admin signup code, distinct from the employee code |

Render supplies `PORT`. Production startup requires both database URLs and
`JWT_SECRET`; there are no production fallbacks to local PostgreSQL or a
demo JWT key. The existing Neon CLI environment names
(`DATABASE_URL` pooled and `DATABASE_URL_UNPOOLED` direct) remain supported
for local development. The Neon integration test verifies pooled queries,
`gateway_app` RLS scoping, direct `LISTEN`/`NOTIFY`, starts the API, signs up
a temporary admin, checks the overview endpoint, and removes that test
account.

## Running

```bash
npm start
```

- Dashboard (server-rendered EJS, live data): http://localhost:3000
- Gateway endpoint: `POST http://localhost:3000/api/v1/chat/completions`
  ```bash
  curl -X POST http://localhost:3000/api/v1/chat/completions \
    -H "Content-Type: application/json" \
    -H "x-api-key: <raw key from seed output>" \
    -d '{"prompt": "hello world"}'
  ```

### JSON API (feeds the React frontend in `../frontend`)

| Route | Purpose |
|---|---|
| `GET /api/v1/overview` | Traffic summary + department burn + requests/min |
| `GET /api/v1/departments` | Full department rows + attached API keys |
| `POST /api/v1/departments` | Create a department (admin) |
| `PATCH /api/v1/departments/:id` | Edit a department's budget limits (admin) |
| `POST /api/v1/departments/:id/keys` | Provision a new key for a department; raw key returned once |
| `PATCH /api/v1/keys/:keyId/revoke` | Actually revokes a key in Postgres |
| `GET /api/v1/logs?search=&status=` | Filtered recent request logs |
| `GET /api/v1/alerts` | Departments over the 80% threshold |
| `GET /api/v1/stream` | Server-Sent Events — real-time push, see below |
| `GET /api/v1/rls-demo/:deptId/logs` | RLS demo: no filter in the SQL, only that department's rows come back |
| `GET /api/v1/rls-demo/:deptId/leak-test?target=<id>` | RLS demo: query explicitly asks for another department's data — proves it's blocked anyway |
| `POST /api/v1/auth/signup` | Real signup — picks a department, gets a bcrypt-hashed account **and an auto-provisioned API key** |
| `POST /api/v1/auth/login` | Real login — bcrypt-checked, returns a JWT |
| `GET /api/v1/auth/me` | Verifies a stored JWT, used to restore a session on reload |

CORS is open (`app.use(cors())`) so the frontend, on a different port, can call these directly.

## Proving the two hardest requirements

**Concurrency correctness** — fires N simultaneous budget reservations
against a fixed, computed-in-advance remaining budget and confirms
exactly the expected number are admitted, with zero lost or duplicate
ledger rows:

```bash
npm run concurrency-test -- 40 1.0
```

**Sliding window vs. naive `COUNT(*)`** — the timing comparison the
report's Non-Functional Requirements ask for:

```bash
npm run benchmark
```

**Row-Level Security** — proves the database blocks a cross-department
read even when the application query explicitly asks for it:

```bash
curl "http://localhost:3000/api/v1/rls-demo/1/leak-test?target=2"
# → { "rowsReturned": 0, "verdict": "BLOCKED — RLS prevented cross-department read..." }
```

**Real-time push** — proves updates reach a client with no polling:

```bash
curl -N http://localhost:3000/api/v1/stream &
# then, in another terminal, fire any gateway request — the stream
# prints a "request_log" event within ~1-2 seconds, pushed from
# Postgres via LISTEN/NOTIFY, not fetched on an interval.
```

All four scripts/commands print output formatted to paste directly
into the report (see `docs/REPORT_OUTLINE.md`).

## Project structure

```
db/
  schema.sql                 core DDL, trigger, partitioned table, views
  partition_maintenance.sql  create/detach daily partitions
  rls_policies.sql           gateway_app role + Row-Level Security policies
  realtime_notify.sql        AFTER INSERT trigger -> pg_notify
  auth.sql                   users table (bcrypt hash, department_id) + demo account
  seed.js                    demo data generator (loads all of the above)
src/
  config/db.js               pg Pool (superuser/owner — used by the gateway & dashboard)
  config/scopedDb.js         second pg Pool as gateway_app — this is what RLS actually restricts
  realtime/pgListener.js     dedicated LISTEN connection + EventEmitter
  lib/slidingWindow.js       FR-1/FR-2 rate limiter
  lib/costEstimator.js       mock LLM cost simulation
  services/gatewayService.js FR-5/FR-6/FR-7 transaction + trigger flow
  middleware/rateLimiter.js  API key auth + sliding window middleware
  routes/gateway.js          POST /api/v1/chat/completions
  routes/api.js              JSON API for the React frontend
  routes/rlsDemo.js          RLS proof endpoints
  routes/stream.js           SSE endpoint (LISTEN/NOTIFY -> browser)
  routes/auth.js             Signup (+ auto key provisioning), login, session verify
  routes/reports.js          server-rendered dashboard pages
  views/                     EJS templates (dashboard UI)
public/css/style.css         design system
scripts/
  concurrencyTest.js         PRD success-criteria concurrency proof
  benchmarkRateCheck.js      naive vs. in-memory timing comparison
docs/
  PRD.md                     original requirements document
  ER_DIAGRAM.md              mermaid ER diagram + FR-to-file map
  REPORT_OUTLINE.md          section-by-section report writing guide
```

## UI notes

The dashboard is intentionally not a generic SaaS card grid: warm
charcoal background, flat bordered panels (no drop shadows), IBM Plex
Sans for UI chrome and IBM Plex Mono for every number, ledger row, and
query-derived figure — the split mirrors the app's own split between
human-facing summary and raw database evidence. It's built as static
server-rendered EJS with no client-side framework, matching the PRD's
explicit descope of the dashboard to a "reporting queries" layer rather
than a product-grade frontend. (The React frontend in `../frontend` is
the product-grade layer, and now calls this backend's JSON API live.)

## Known limitations (stated openly, not hidden — see PRD §10)

- Sliding-window state is in-memory and per-process; it resets on
  restart and does not survive multi-instance deployment.
- Token/cost values are simulated, not from a real provider billing API.
- Single Postgres instance only — no horizontal scaling, no Redis, no
  distributed rate limiting.
- RLS is demonstrated via dedicated proof endpoints (`/rls-demo/...`);
  the main gateway and dashboard still use the superuser/owner
  connection, which bypasses RLS by design (Postgres always lets table
  owners and superusers through unless you revoke that explicitly) —
  RLS here proves the mechanism works, it isn't yet the connection the
  whole app runs on.
- The admin CRUD routes (`POST /api/v1/departments`, key management,
  etc.) don't check the caller's JWT role — they're reachable by anyone
  who knows the URL, not just a `System Admin` session. Role separation
  is currently enforced in the frontend UI only.
- The SSE stream (`/api/v1/stream`) has no reconnection backoff beyond
  what the browser's native `EventSource` does automatically.
