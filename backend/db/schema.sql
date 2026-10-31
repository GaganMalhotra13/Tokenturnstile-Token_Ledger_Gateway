-- =====================================================================
-- AI API Token & Rate Governor -- Core Schema
-- PostgreSQL 14+
-- =====================================================================
-- Run as: psql -U <user> -d ai_governor -f db/schema.sql
-- =====================================================================

DROP TABLE IF EXISTS api_request_logs CASCADE;
DROP TABLE IF EXISTS token_ledger CASCADE;
DROP TABLE IF EXISTS api_keys CASCADE;
DROP TABLE IF EXISTS governance_settings CASCADE;
DROP TABLE IF EXISTS rate_limit_config CASCADE;
DROP TABLE IF EXISTS departments CASCADE;

-- ---------------------------------------------------------------------
-- 1. departments -- budget source of truth
-- ---------------------------------------------------------------------
CREATE TABLE departments (
    department_id       SERIAL PRIMARY KEY,
    name                 TEXT NOT NULL UNIQUE,
    monthly_token_budget BIGINT NOT NULL CHECK (monthly_token_budget >= 0),
    monthly_cost_limit   NUMERIC(12,4) NOT NULL CHECK (monthly_cost_limit >= 0),
    current_spend        NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (current_spend >= 0),
    current_tokens_used  BIGINT NOT NULL DEFAULT 0 CHECK (current_tokens_used >= 0),
    period_start         DATE NOT NULL DEFAULT date_trunc('month', now()),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 2. rate_limit_config -- tiers referenced by api_keys
-- ---------------------------------------------------------------------
CREATE TABLE rate_limit_config (
    tier                    TEXT PRIMARY KEY,
    max_requests_per_window INT NOT NULL CHECK (max_requests_per_window > 0),
    window_seconds          INT NOT NULL CHECK (window_seconds > 0)
);

INSERT INTO rate_limit_config (tier, max_requests_per_window, window_seconds) VALUES
    ('free',       10,  60),
    ('standard',   60,  60),
    ('enterprise', 300, 60);

CREATE TABLE governance_settings (
    setting_id SMALLINT PRIMARY KEY CHECK (setting_id = 1),
    warning_threshold_pct NUMERIC(5,2) NOT NULL
        CHECK (warning_threshold_pct > 0 AND warning_threshold_pct < 100)
);

INSERT INTO governance_settings (setting_id, warning_threshold_pct) VALUES (1, 80);

-- ---------------------------------------------------------------------
-- 3. api_keys
-- ---------------------------------------------------------------------
CREATE TABLE api_keys (
    key_id        SERIAL PRIMARY KEY,
    department_id INT NOT NULL REFERENCES departments(department_id),
    key_hash      TEXT NOT NULL UNIQUE,     -- sha256 of the raw key; raw key is never stored
    label         TEXT,
    tier          TEXT NOT NULL REFERENCES rate_limit_config(tier) DEFAULT 'standard',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked       BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX idx_api_keys_department ON api_keys(department_id);

-- ---------------------------------------------------------------------
-- 4. token_ledger -- append-only financial record. No UPDATE/DELETE.
-- ---------------------------------------------------------------------
-- NOTE on sign: 'reserve' entries are always non-negative (they are the
-- FR-5/FR-6 budget check point, and negative reservations make no
-- sense). 'reconcile' entries store the SIGNED DELTA between actual and
-- estimated usage (FR-7) and are legitimately negative when the actual
-- LLM call used fewer tokens than estimated -- so tokens_used/cost
-- cannot carry a blanket >= 0 check across all entry_types. The
-- table-level constraint below enforces non-negativity only where it
-- actually applies (reserve), while still leaving both columns NOT NULL.
CREATE TABLE token_ledger (
    ledger_id     BIGSERIAL PRIMARY KEY,
    key_id        INT NOT NULL REFERENCES api_keys(key_id),
    department_id INT NOT NULL REFERENCES departments(department_id),
    request_id    UUID NOT NULL,
    tokens_used   BIGINT NOT NULL,
    cost          NUMERIC(12,6) NOT NULL,
    entry_type    TEXT NOT NULL CHECK (entry_type IN ('reserve', 'reconcile', 'release')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_reserve_nonnegative CHECK (
        entry_type <> 'reserve' OR (tokens_used >= 0 AND cost >= 0)
    )
);

CREATE INDEX idx_ledger_department_created ON token_ledger(department_id, created_at);
CREATE INDEX idx_ledger_key ON token_ledger(key_id);

-- Append-only enforcement: block UPDATE and DELETE at the DB level.
CREATE OR REPLACE FUNCTION forbid_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'token_ledger is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_no_update
    BEFORE UPDATE ON token_ledger
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE TRIGGER trg_ledger_no_delete
    BEFORE DELETE ON token_ledger
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

-- ---------------------------------------------------------------------
-- 5. FR-6: BEFORE INSERT trigger enforcing budget at the DB layer.
--    This is the defense-in-depth check: even if application logic
--    forgets the FOR UPDATE guard, no ledger row can push a department
--    over its monthly_cost_limit or monthly_token_budget.
--    Only 'reserve' entries are checked -- 'reconcile'/'release' entries
--    true up an already-reserved amount and must not be double-checked.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_budget_before_insert()
RETURNS TRIGGER AS $$
DECLARE
    v_current_spend  NUMERIC(12,4);
    v_current_tokens BIGINT;
    v_cost_limit     NUMERIC(12,4);
    v_token_budget   BIGINT;
BEGIN
    IF NEW.entry_type <> 'reserve' THEN
        RETURN NEW;
    END IF;

    -- This row lock is what makes the check race-free: concurrent
    -- reservations for one department queue on this row, so each one sees
    -- the spend left behind by the previous one (READ COMMITTED re-reads
    -- the row after the lock is granted). Measured: with the gateway's own
    -- lock removed, 40 concurrent requests against a budget for 20 still
    -- admitted exactly 20; with THIS lock removed as well, ~38 got in.
    -- The gateway also locks the row (src/services/gatewayService.js); that
    -- is redundant for correctness. Reproduce: `npm run lock-experiment`.
    SELECT current_spend, current_tokens_used, monthly_cost_limit, monthly_token_budget
      INTO v_current_spend, v_current_tokens, v_cost_limit, v_token_budget
      FROM departments
     WHERE department_id = NEW.department_id
     FOR UPDATE;

    IF v_current_spend + NEW.cost > v_cost_limit THEN
        RAISE EXCEPTION 'budget_exceeded: department % would reach % of % cost limit',
            NEW.department_id, (v_current_spend + NEW.cost), v_cost_limit
            USING ERRCODE = 'P0001';
    END IF;

    IF v_current_tokens + NEW.tokens_used > v_token_budget THEN
        RAISE EXCEPTION 'token_budget_exceeded: department % would reach % of % token budget',
            NEW.department_id, (v_current_tokens + NEW.tokens_used), v_token_budget
            USING ERRCODE = 'P0002';
    END IF;

    -- Reservation succeeds: fold it into the running totals now, in the
    -- same transaction, so the next concurrent insert sees the update.
    UPDATE departments
       SET current_spend       = current_spend + NEW.cost,
           current_tokens_used = current_tokens_used + NEW.tokens_used
     WHERE department_id = NEW.department_id;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_enforce_budget
    BEFORE INSERT ON token_ledger
    FOR EACH ROW EXECUTE FUNCTION enforce_budget_before_insert();

-- ---------------------------------------------------------------------
-- 6. api_request_logs -- FR-8/FR-9/FR-10: range-partitioned by day.
--    Parent is declarative-partitioned; daily partitions are created by
--    db/partition_maintenance.sql (or the seed script for demo data).
-- ---------------------------------------------------------------------
CREATE TABLE api_request_logs (
    log_id           BIGSERIAL,
    key_id           INT NOT NULL,
    department_id    INT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('allowed', 'blocked_rate', 'blocked_budget', 'error')),
    tokens_estimated BIGINT,
    tokens_actual    BIGINT,
    latency_ms       INT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (log_id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_logs_department_created ON api_request_logs(department_id, created_at);
CREATE INDEX idx_logs_key_created ON api_request_logs(key_id, created_at);
CREATE INDEX idx_logs_status ON api_request_logs(status);

-- Default partition catches anything outside explicitly created ranges
-- so inserts never fail while a day's partition hasn't been made yet.
CREATE TABLE api_request_logs_default PARTITION OF api_request_logs DEFAULT;

-- ---------------------------------------------------------------------
-- 7. Reporting views (FR-12/FR-13) -- window functions doing the work
-- ---------------------------------------------------------------------

-- Per-department budget burn, ranked by how close each is to its limit.
CREATE OR REPLACE VIEW v_department_burn AS
SELECT
    d.department_id,
    d.name,
    d.monthly_cost_limit,
    d.current_spend,
    ROUND(100.0 * d.current_spend / NULLIF(d.monthly_cost_limit, 0), 2) AS burn_pct,
    RANK() OVER (ORDER BY d.current_spend / NULLIF(d.monthly_cost_limit, 0) DESC) AS burn_rank,
    (d.current_spend / NULLIF(d.monthly_cost_limit, 0)) >= (gs.warning_threshold_pct / 100.0) AS over_threshold
FROM departments d
CROSS JOIN governance_settings gs
WHERE gs.setting_id = 1;

-- Running (cumulative) spend per department over time, using a window
-- function instead of a self-join or app-side loop.
CREATE OR REPLACE VIEW v_department_running_spend AS
SELECT
    l.department_id,
    d.name,
    l.created_at,
    l.cost,
    SUM(l.cost) OVER (
        PARTITION BY l.department_id
        ORDER BY l.created_at
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS running_spend
FROM token_ledger l
JOIN departments d ON d.department_id = l.department_id
WHERE l.entry_type = 'reserve';

-- Requests/sec by key over the last hour, bucketed per minute.
CREATE OR REPLACE VIEW v_requests_per_minute_by_key AS
SELECT
    key_id,
    date_trunc('minute', created_at) AS minute_bucket,
    COUNT(*) AS request_count,
    COUNT(*) FILTER (WHERE status = 'allowed') AS allowed_count,
    COUNT(*) FILTER (WHERE status LIKE 'blocked%') AS blocked_count
FROM api_request_logs
WHERE created_at > now() - INTERVAL '1 hour'
GROUP BY key_id, date_trunc('minute', created_at)
ORDER BY minute_bucket DESC;

-- Global blocked-vs-allowed ratio.
CREATE OR REPLACE VIEW v_traffic_summary AS
SELECT
    status,
    COUNT(*) AS total,
    ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 2) AS pct_of_total
FROM api_request_logs
GROUP BY status;
