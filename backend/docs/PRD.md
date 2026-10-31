# Project Requirements Document
## AI API Token & Rate Governor (DBMS-Centric Build)

**Version:** 2.0 (Descoped for B.Tech Final Year DBMS Internship Report)
**Course:** DBMS — B.Tech Final Year
**Stack:** PostgreSQL, Node.js/Express (single backend, no separate dashboard framework required)

---

## 1. Problem Statement

Organizations using LLM APIs (OpenAI, Anthropic, etc.) face two risks a database can directly help solve:

1. **Velocity abuse** — a client sends requests faster than an allowed rate, risking service degradation or provider throttling.
2. **Budget overrun** — a department exhausts its monthly token/cost allowance with no real-time enforcement, discovered only after the bill arrives.

This project builds a single gateway that checks **both constraints atomically, in real time, using the database as the source of truth** — before a request is allowed to proceed to the LLM provider.

---

## 2. Goals

| Goal | Success Metric |
|---|---|
| Block excessive request velocity per API key | Request rejected once the key exceeds its allowed requests/window |
| Prevent department budget overrun | Zero requests processed once `current_spend + estimated_cost > monthly_limit` |
| Maintain financial correctness under concurrency | Zero double-charged or lost ledger entries under simulated simultaneous requests |
| Demonstrate DBMS depth | Working trigger, transaction with row locking, window functions, and range partitioning — each backed by an `EXPLAIN ANALYZE` plan in the report |
| Provide basic operational visibility | A simple query/report layer showing traffic and budget burn per department |

### Non-Goals (explicitly out of scope — stated up front, not discovered late)
- No real LLM calls — cost/token values are simulated with a mock function, documented as such.
- No production-grade horizontal scaling, Redis, or multi-instance deployment.
- No full frontend framework required — a lightweight dashboard (plain HTML/Express views, or a couple of SQL reporting queries screenshotted) is enough to demonstrate the data; a Next.js UI is a stated future extension, not a submission requirement.
- No distributed rate limiting — single Postgres instance is in scope.

Keeping these explicit protects you in viva: examiners respect a clearly bounded scope far more than an unfinished ambitious one.

---

## 3. Users & Roles

| Role | Description | Key Actions |
|---|---|---|
| API Consumer | Sends requests via an API key tied to a department | Fires requests, sees own quota/usage |
| Department Admin | Manages a department's budget | Sets monthly budget, views burn rate |
| System Admin | Oversees the gateway | Views global traffic, adjusts rate-limit tiers |

---

## 4. Core Functional Requirements

### 4.1 Rate Limiting (kept, simplified to one clean mechanism)
- **FR-1:** Each API key is limited to N requests per rolling M-second window (e.g., 10 req/60s).
- **FR-2:** Implemented as a **sliding-window log** — an in-memory list of recent timestamps per key, evicted on each check. This is the one hand-built DSA piece worth keeping: it's small, you can explain it fully in 60 seconds, and it directly motivates *why* a pure-SQL `COUNT(*)` approach doesn't scale (you'll show this comparison in the report).
- **FR-3 (optional, only if time allows):** Token bucket as a *second*, contrasting algorithm — burst allowance with refill rate. Keep this only if you can implement and explain both; otherwise, drop it and mention it as a documented extension. Don't build something you can't defend.
- **Dropped:** the standalone priority queue for near-capacity queuing. It added DSA complexity without adding DBMS content, and is the first thing to sound like padding under questioning. Mention it in one line as "future work" only.

### 4.2 Budget Enforcement (the DBMS heart of the project — kept fully, this is your strongest section)
- **FR-4:** Every department has a `monthly_token_budget` and `monthly_cost_limit`.
- **FR-5:** Before a (simulated) request is processed, the system estimates cost and checks `current_spend + estimated_cost <= monthly_limit` inside a single transaction, using `SELECT ... FOR UPDATE` on the department row to prevent race conditions under concurrent requests.
- **FR-6:** A `BEFORE INSERT` trigger on the ledger table enforces this check at the database level as well, so the constraint holds even if application logic is bypassed. This is the single most report-worthy and viva-defensible piece — spend real effort here.
- **FR-7:** On completion, actual usage reconciles against the estimate and the ledger updates atomically; on failure, the transaction rolls back — no charged-but-failed requests.

### 4.3 Logging, Partitioning & Audit (kept — strong, syllabus-aligned content)
- **FR-8:** All requests (allowed and blocked) are logged to `api_request_logs`, **range-partitioned by day** on `created_at`.
- **FR-9:** Demonstrate partition pruning with `EXPLAIN ANALYZE` on a date-scoped query — this single screenshot is worth several pages of filler text.
- **FR-10:** Show (script, not necessarily run live) how an old partition can be detached without locking active writes.
- **FR-11:** Budget-affecting transactions are logged to an append-only `token_ledger` table (no updates/deletes) for audit purposes.

### 4.4 Visibility Layer (descoped from "dashboard" to "reporting queries")
- **FR-12:** A handful of SQL queries/views showing: requests/sec by key, per-department budget burn %, and blocked-vs-allowed ratio — presented either as a simple Express+HTML page or as annotated query output in the report. Building a full Next.js dashboard is optional polish, not core scope.
- **FR-13:** A simple threshold flag (e.g., a view or query that highlights departments >80% of budget) — no need for real-time alerting infrastructure.

---

## 5. Non-Functional Requirements

| Requirement | Target |
|---|---|
| Rate + budget check overhead | Noticeably faster than a naive full-table scan approach — demonstrate with a simple before/after timing comparison, not a formal load-test suite |
| Correctness under concurrency | No race condition allows a request through when it should be blocked — verify with a small script firing ~20-50 concurrent requests at a near-exhausted budget |
| Data durability | No lost ledger entry on a simulated mid-transaction failure |

---

## 6. High-Level Architecture

```
Client (script simulating API consumers)
        │
        ▼
Node.js/Express Gateway
        │
   ┌────┴─────┐
   ▼          ▼
In-memory          PostgreSQL
sliding window      ├── departments
(per key)           ├── api_keys
   │                ├── token_ledger (append-only)
   │                ├── api_request_logs (partitioned by day)
   │                └── rate_limit_config
   ▼
Mock LLM cost estimator (no real API calls)
```

**Request flow:**
1. Request arrives with API key.
2. Gateway checks in-memory sliding window for that key.
3. If velocity check passes → Postgres transaction: lock department row (`FOR UPDATE`) → check budget (trigger also enforces this) → estimate cost → reserve budget.
4. If both checks pass → simulate LLM call → reconcile actual vs. estimated cost → commit.
5. Log request (allowed/blocked/reason) to partitioned log table.
6. Reporting queries reflect updated state on demand.

---

## 7. Database Schema (Entity Overview)

```
departments (department_id, name, monthly_token_budget, monthly_cost_limit, current_spend)
api_keys (key_id, department_id, key_hash, tier, created_at, revoked)
token_ledger (ledger_id, key_id, department_id, tokens_used, cost, request_id, created_at)  -- append-only
api_request_logs (log_id, key_id, department_id, status [allowed/blocked_rate/blocked_budget],
                   tokens_estimated, tokens_actual, created_at) -- range partitioned by created_at
rate_limit_config (tier, max_requests_per_window, window_seconds)
```

Full DDL, trigger definition, and partition setup go in the technical design chapter of your report — this is where you show actual SQL, not just the entity list.

---

## 8. Key Techniques — What You're Actually Demonstrating

| Technique | Where it lives | Report angle |
|---|---|---|
| Sliding Window Log | Application layer (Node) | Why in-memory beats a `COUNT(*)` query for a hot-path check — include a timing comparison |
| Row-level locking (`FOR UPDATE`) | Postgres transaction | How it prevents two concurrent requests from both reading a stale `current_spend` and double-approving |
| BEFORE INSERT trigger | Postgres | Defense-in-depth: DB enforces the rule even if app code has a bug |
| Range partitioning by day | Postgres | Partition pruning proof via `EXPLAIN ANALYZE`; archival strategy |
| Window functions | Postgres (reporting queries) | Running spend totals, rank-by-usage per department |

This table alone is a good structure for your "Methodology" chapter — one technique, one mechanism, one piece of evidence each.

---

## 9. Revised Milestones (Realistic for Report Timeline)

| Phase | Deliverable |
|---|---|
| 1 | Schema design + ER diagram + partition strategy |
| 2 | Sliding window rate check implemented and tested standalone |
| 3 | Budget trigger + transaction with row locking implemented |
| 4 | Gateway integration: full request flow with mock LLM cost |
| 5 | Partitioning set up; `EXPLAIN ANALYZE` evidence collected |
| 6 | Simple reporting queries/views + minimal HTML output |
| 7 | Concurrency test script (20-50 simultaneous requests) + fix any race found |
| 8 | Report writing, query-plan screenshots, benchmark table, polish |

Eight phases instead of ten — compresses cleanly into your available time without cutting the DBMS-heavy chapters.

---

## 10. Risks & Honest Limitations (state these directly in the report — it reads as maturity, not weakness)

- In-memory sliding-window state resets on process restart — acceptable for a student project; note persisting to the DB or Redis as future work.
- Token/cost values are simulated, not from a real LLM billing API — stated openly, not hidden.
- No horizontal scaling or multi-region support — single-instance scope, stated as a deliberate boundary.

---

## 11. Success Criteria for Submission

- [ ] Live/recorded demo: burst of requests from one key → rate-limit block shown with sliding-window state
- [ ] Live/recorded demo: department nearing budget → trigger-enforced block on the next request
- [ ] Concurrency test: fire simultaneous requests at a near-exhausted budget → prove exactly the correct number are admitted
- [ ] Report: `EXPLAIN ANALYZE` output showing partition pruning
- [ ] Report: small benchmark table — naive full-table-scan rate check vs. in-memory sliding window

---

## 12. Resume Line (kept — the underlying claim survives the descope)

*"Built a real-time API gateway enforcing rate and budget constraints, with a hand-built sliding-window rate limiter, trigger-enforced atomic budget control in PostgreSQL, and daily table partitioning — verified correct under concurrent load."*

---

### Note on report-writing strategy
Every section you *cut* here (priority queue, token bucket as a second algorithm, full Next.js dashboard) should either be omitted entirely from the report or mentioned in one sentence under "Future Scope" — never described as if it were built. The DBMS-heavy core (schema, trigger, transaction, partitioning, query plans) is dense enough to carry the required page count on its own once you add proper ER diagrams, schema diagrams, and annotated SQL/query-plan screenshots — you don't need padding, you need depth on fewer things.
