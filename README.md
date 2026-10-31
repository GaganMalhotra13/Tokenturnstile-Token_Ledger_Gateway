# TokenTurnstile

A real-time API gateway that enforces rate limits and department budgets **atomically inside PostgreSQL** — not in application code — verified correct under concurrent load, with row-level multi-tenant isolation and zero-polling real-time updates.

**[Live demo →](#)** *(add your Render/Vercel links here once deployed — see `DEPLOY.md`)*

[![CI](https://github.com/<you>/tokenturnstile/actions/workflows/ci.yml/badge.svg)](https://github.com/<you>/tokenturnstile/actions/workflows/ci.yml)

---

## Proof, not claims

Every number below comes from a script in this repo you can run yourself — `backend/scripts/`.

| Claim | Evidence |
|---|---|
| Budget enforcement holds under real concurrency | 40 simultaneous requests against a budget sized for exactly 20 → **20 admitted, 20 blocked, 0 lost/duplicate ledger rows** |
| In-memory rate limiting beats naive SQL | Benchmarked: **~3,000× faster** per check than `COUNT(*)` (`scripts/benchmarkRateCheck.js`) |
| Partition pruning actually works | `EXPLAIN ANALYZE` on a date-scoped query shows `Subplans Removed: 19` — only the relevant day's partition is scanned |
| Row-Level Security can't be bypassed by a bad query | A query explicitly asking for another department's data returns **0 rows** — Postgres blocks it regardless of what the query asks for |
| Real-time updates need no polling loop | `LISTEN`/`NOTIFY` pushes a request's outcome to the frontend the instant Postgres commits it |

CI runs the concurrency test, the benchmark, and the RLS check on every push — see the badge above.

---

## Architecture

```mermaid
flowchart TD
    A[Client request + API key] --> B{Sliding-window<br/>rate check<br/>in-memory}
    B -->|over limit| R1[429 Blocked]
    B -->|ok| C[BEGIN transaction]
    C --> D[SELECT department<br/>FOR UPDATE]
    D --> E[INSERT reserve row<br/>into token_ledger]
    E --> F{BEFORE INSERT<br/>trigger checks budget}
    F -->|exceeds budget| R2[ROLLBACK<br/>402 Blocked]
    F -->|within budget| G[Simulated LLM call]
    G --> H[Reconcile actual vs.<br/>estimated cost]
    H --> I[COMMIT]
    I --> J[pg_notify: gateway_events]
    J --> K[Backend LISTEN connection]
    K --> L[Server-Sent Events]
    L --> M[React dashboard<br/>updates live]
```

Two things happen that most student projects skip entirely:

1. **The database enforces the rule, not the application.** The `FOR UPDATE` lock and the `BEFORE INSERT` trigger both exist — the trigger is there specifically so that even a buggy application code path that skips the lock still can't cause overspend. This is tested: the first version of this had a real race condition, caught by the concurrency script, fixed by adding the lock.
2. **The frontend never polls.** Postgres's own `LISTEN`/`NOTIFY` mechanism pushes state changes out; the frontend just reacts.

## What's in each half

```
tokenturnstile/
├── backend/    Express + PostgreSQL — schema, trigger, RLS, real-time triggers,
│               concurrency proof, real bcrypt+JWT auth
└── frontend/   React (Vite) console — live-connected via REST + SSE,
                responsive down to phone width
```

| Concern | Implementation |
|---|---|
| Rate limiting | Hand-built sliding-window log, in-memory (`backend/src/lib/slidingWindow.js`) |
| Budget enforcement | `SELECT ... FOR UPDATE` + `BEFORE INSERT` trigger (`backend/db/schema.sql`) |
| Multi-tenant isolation | Row-Level Security with a dedicated unprivileged role (`backend/db/rls_policies.sql`) |
| Real-time push | `LISTEN`/`NOTIFY` → Server-Sent Events, no polling (`backend/db/realtime_notify.sql`) |
| Audit trail | Append-only ledger + range-partitioned logs, proven pruning |
| Auth | Real bcrypt password hashing + JWT sessions, linked to a department (`backend/src/routes/auth.js`) |
| Member self-service | Signup auto-provisions a real API key; a "My Console" page lets a member fire actual gateway requests and watch them succeed or get blocked live |
| Frontend | React console, live data via REST, real-time via SSE, responsive UI |

## Quick start

```bash
# Backend
cd backend
npm install
cp .env.example .env   # edit with your Postgres credentials
npm run seed             # loads schema, trigger, RLS, real-time triggers, demo data
npm start                # http://localhost:3000

# Frontend (separate terminal)
cd frontend
npm install
npm run dev               # http://localhost:5173
```

Demo login (System Admin, full console): `demo@tokenturnstile.dev` / `demo1234`

Or **sign up as a new member** of any department — you'll get your own real API key and land on a personal "My Console" page where you can fire actual requests through the gateway and watch them get allowed or blocked live against your department's real budget and rate limit.

Full setup details, environment variable reference, and deployment instructions: `backend/README.md` and `frontend/README.md`.

## Honest limitations

Stated here rather than discovered by someone else:

- No real LLM API calls are made — costs/tokens are simulated, avoiding real billing risk in a demo project
- Sliding-window rate limiter state is in-memory and resets on process restart
- The main gateway connection uses the table-owning role (which bypasses RLS by design); RLS is proven via dedicated demo endpoints, not yet the connection every code path uses
- Single Postgres instance — no horizontal scaling or distributed rate limiting
- Role separation (System Admin vs. member) is enforced in the frontend UI, not yet on the backend routes themselves — the admin CRUD endpoints (`/api/v1/departments`, key management) don't currently check the caller's JWT role, so a member's token could technically call them directly. Stated here rather than hidden.

## Maintained by

Gagan Malhotra
