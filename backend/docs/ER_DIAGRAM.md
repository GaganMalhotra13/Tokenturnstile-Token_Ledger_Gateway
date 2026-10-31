# Entity-Relationship Diagram

Paste the block below into the [Mermaid Live Editor](https://mermaid.live) to
render it, or view it directly in any Markdown viewer that supports Mermaid
(GitHub, VS Code with the Mermaid extension, etc.) — export the rendered PNG/SVG
for the report's technical design chapter.

```mermaid
erDiagram
    DEPARTMENTS ||--o{ API_KEYS : "owns"
    DEPARTMENTS ||--o{ TOKEN_LEDGER : "billed to"
    DEPARTMENTS ||--o{ API_REQUEST_LOGS : "generates"
    API_KEYS ||--o{ TOKEN_LEDGER : "attributed to"
    API_KEYS ||--o{ API_REQUEST_LOGS : "generates"
    RATE_LIMIT_CONFIG ||--o{ API_KEYS : "governs tier of"

    DEPARTMENTS {
        int department_id PK
        text name
        bigint monthly_token_budget
        numeric monthly_cost_limit
        numeric current_spend
        bigint current_tokens_used
        date period_start
        timestamptz created_at
    }

    API_KEYS {
        int key_id PK
        int department_id FK
        text key_hash
        text label
        text tier FK
        timestamptz created_at
        boolean revoked
    }

    RATE_LIMIT_CONFIG {
        text tier PK
        int max_requests_per_window
        int window_seconds
    }

    TOKEN_LEDGER {
        bigint ledger_id PK
        int key_id FK
        int department_id FK
        uuid request_id
        bigint tokens_used
        numeric cost
        text entry_type
        timestamptz created_at
    }

    API_REQUEST_LOGS {
        bigint log_id PK
        int key_id FK
        int department_id FK
        text status
        bigint tokens_estimated
        bigint tokens_actual
        int latency_ms
        timestamptz created_at
    }
```

## Notes for the report

- `TOKEN_LEDGER` is **append-only** — enforced by `trg_ledger_no_update` /
  `trg_ledger_no_delete` in `db/schema.sql`, not just by application
  convention. This is worth a sentence in the report: the audit trail's
  integrity is a database-level guarantee, not an app-level promise.
- `API_REQUEST_LOGS` is **range-partitioned by `created_at`** (declarative
  partitioning, one child table per day). The ER diagram shows it as a
  single logical entity because partitioning is a physical storage
  decision, not a schema-level one — but the technical design chapter
  should show the partition child tables explicitly (see
  `db/partition_maintenance.sql`).
- `entry_type` on `TOKEN_LEDGER` distinguishes `reserve` (the FR-5/FR-6
  budget check point), `reconcile` (FR-7, estimate → actual correction),
  and `release` (reserved for a future refund/cancellation path,
  documented but not required by current FRs).

## PRD requirement → implementation map

| Requirement | File(s) |
|---|---|
| FR-1/FR-2 sliding window | `src/lib/slidingWindow.js`, `src/middleware/rateLimiter.js` |
| FR-4 department budgets | `db/schema.sql` (`departments` table) |
| FR-5 transaction + row lock | `src/services/gatewayService.js` (`SELECT ... FOR UPDATE`) |
| FR-6 BEFORE INSERT trigger | `db/schema.sql` (`enforce_budget_before_insert`) |
| FR-7 reconciliation | `src/services/gatewayService.js` (`entry_type = 'reconcile'`) |
| FR-8 partitioned logs | `db/schema.sql` (`api_request_logs` `PARTITION BY RANGE`) |
| FR-9 partition pruning evidence | `src/views/query-plans.ejs`, run against seeded data |
| FR-10 partition detach | `db/partition_maintenance.sql` |
| FR-11 append-only ledger | `db/schema.sql` (`trg_ledger_no_update/delete`) |
| FR-12/FR-13 reporting views | `db/schema.sql` (`v_department_burn`, `v_traffic_summary`, etc.), `src/views/overview.ejs` |
| Concurrency proof | `scripts/concurrencyTest.js` |
| Naive vs. sliding-window benchmark | `scripts/benchmarkRateCheck.js` |
