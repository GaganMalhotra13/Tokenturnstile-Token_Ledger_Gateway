# Internship / Project Report — Outline

Structured to mirror PRD Section 8 ("one technique, one mechanism, one
piece of evidence each") and Section 11 (Success Criteria). Fill in the
bracketed placeholders with your own screenshots/output — everything
they reference is already runnable in this project.

---

## 1. Introduction
- Problem statement (PRD §1) — velocity abuse and budget overrun as two
  distinct, database-solvable risks.
- Explicitly state Non-Goals (PRD §2) up front. This is a maturity
  signal, not a weakness — repeat it here in your own words.

## 2. System Architecture
- Reproduce the architecture diagram (PRD §6 / `docs/ER_DIAGRAM.md`).
- Walk through the request flow, six numbered steps, matching
  `src/services/gatewayService.js`.

## 3. Database Design
- ER diagram (render `docs/ER_DIAGRAM.md` via mermaid.live, insert PNG).
- Full DDL walkthrough: `db/schema.sql`, explained table by table.
- Why `token_ledger` is append-only and how that's enforced
  (`trg_ledger_no_update`, `trg_ledger_no_delete`) — not just a
  convention, a database-level guarantee.

## 4. Methodology — One Technique per Section (PRD §8 table)

### 4.1 Sliding Window Log
- Explain the algorithm (`src/lib/slidingWindow.js`) in your own words.
- **[Insert]** Output of `npm run benchmark` — naive `COUNT(*)` vs.
  in-memory check timing table.
- State the trade-off honestly: in-memory state is lost on restart
  (PRD §10). This is a Non-Goal, not an oversight.

### 4.2 Row-Level Locking (`FOR UPDATE`)
- Explain how `SELECT ... FOR UPDATE` in
  `src/services/gatewayService.js` prevents two concurrent requests
  from reading the same stale `current_spend`.
- **[Insert]** The two-session blocking demo from
  `src/views/query-plans.ejs` section 3 — screenshot both psql
  sessions, one blocked on the other.

### 4.3 BEFORE INSERT Trigger (your strongest section — spend the most pages here)
- Full walkthrough of `enforce_budget_before_insert()` in
  `db/schema.sql`.
- Explain defense-in-depth: why the check exists at both the
  application layer (§4.2) and the database layer, and what class of
  bug the trigger alone catches (an app code path that skips the
  `FOR UPDATE` lock, or a raw `INSERT` run outside the gateway).
- **[Insert]** A deliberately-triggered `budget_exceeded` /
  `token_budget_exceeded` exception, captured from logs or psql.

### 4.4 Range Partitioning by Day
- Explain declarative `PARTITION BY RANGE (created_at)` and the daily
  child-table strategy (`db/partition_maintenance.sql`).
- **[Insert]** `EXPLAIN ANALYZE` output from
  `src/views/query-plans.ejs` section 1, showing partition pruning
  (only the relevant day's partition is scanned).
- **[Insert]** The detach-without-locking command (section 4 of the
  same page) with a note on why `CONCURRENTLY` matters operationally.

### 4.5 Window Functions
- Explain `v_department_burn` (RANK) and
  `v_department_running_spend` (running SUM) from `db/schema.sql`.
- **[Insert]** Output of `SELECT * FROM v_department_burn ORDER BY
  burn_rank;` — screenshot from `/query-plans` page or psql.

## 5. Correctness Under Concurrency
- Describe the test design in `scripts/concurrencyTest.js`: fixed
  budget, computed expected-admit-count, N simultaneous reservations.
- **[Insert]** Full console output of `npm run concurrency-test -- 40
  1.0` (or your chosen parameters) showing PASS and the exact admitted
  count matching the expected count, with zero lost/duplicate ledger
  rows.

## 6. Reporting / Visibility Layer
- Screenshot the `/` overview page (burn bars, traffic summary) and
  a `/departments/:id` detail page.
- Note per PRD §4.4 that this is intentionally a reporting layer, not
  a full dashboard product — the SQL views are the actual deliverable.

## 7. Results & Discussion
- Benchmark table (from §4.1).
- Concurrency test result (from §5).
- Partition pruning plan (from §4.4).

## 8. Limitations & Future Work (PRD §10 — state directly, do not hide)
- In-memory sliding window state is per-process and non-persistent.
- Costs/tokens are simulated, not from a real provider billing API.
- Single-instance scope: no horizontal scaling, no distributed rate
  limiting, no Redis.
- Explicitly list what was cut and never built: standalone priority
  queue, token bucket as a second algorithm, full Next.js dashboard.
  Mention each in one sentence only — never imply they were built.

## 9. Conclusion
- Restate the resume line (PRD §12) and tie it back to the evidence
  gathered in §4–§5 above.

## Appendix
- Full `db/schema.sql` listing.
- Full `db/partition_maintenance.sql` listing.
