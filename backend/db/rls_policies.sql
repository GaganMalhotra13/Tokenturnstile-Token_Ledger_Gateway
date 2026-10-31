-- =====================================================================
-- Row-Level Security (RLS) — department data isolation
-- =====================================================================
-- Demonstrates DB-enforced multi-tenancy: a department's own connection
-- can only ever see its own rows, even if the application query itself
-- forgets to filter by department_id. This mirrors the same
-- defense-in-depth philosophy as the BEFORE INSERT budget trigger:
-- the database enforces the rule independently of the application.
--
-- IMPORTANT: RLS is bypassed by table owners and superusers by default.
-- The main app (gatewayService, reports) intentionally keeps using the
-- existing superuser/owner connection so none of the existing dashboard
-- or gateway logic is affected. A separate, deliberately unprivileged
-- role (gateway_app) is created here specifically to demonstrate and
-- exercise the RLS policies from src/routes/rlsDemo.js.
-- =====================================================================

DO $$
DECLARE
   app_password TEXT := current_setting('app.rls_app_password', true);
BEGIN
   IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'gateway_app') THEN
      IF app_password IS NULL OR app_password = '' THEN
         RAISE EXCEPTION 'Set app.rls_app_password before creating gateway_app';
      END IF;
      EXECUTE format('CREATE ROLE gateway_app LOGIN PASSWORD %L', app_password);
   END IF;
END
$$;

DO $$
BEGIN
   EXECUTE format('GRANT CONNECT ON DATABASE %I TO gateway_app', current_database());
END
$$;
GRANT USAGE ON SCHEMA public TO gateway_app;

-- SELECT only — this role demonstrates read isolation, it never writes.
-- Granting on the partitioned parent automatically covers all existing
-- and future partitions (PostgreSQL 11+ behavior).
GRANT SELECT ON departments, api_keys, token_ledger, api_request_logs TO gateway_app;

-- ---------------------------------------------------------------------
-- api_request_logs: a department can only see its own log rows
-- ---------------------------------------------------------------------
ALTER TABLE api_request_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_request_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dept_isolation_logs ON api_request_logs;
CREATE POLICY dept_isolation_logs ON api_request_logs
    FOR SELECT
    TO gateway_app
    USING (department_id = current_setting('app.current_department_id', true)::int);

-- ---------------------------------------------------------------------
-- token_ledger: same isolation on the financial ledger
-- ---------------------------------------------------------------------
ALTER TABLE token_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE token_ledger FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dept_isolation_ledger ON token_ledger;
CREATE POLICY dept_isolation_ledger ON token_ledger
    FOR SELECT
    TO gateway_app
    USING (department_id = current_setting('app.current_department_id', true)::int);

-- ---------------------------------------------------------------------
-- departments: a department can only see its own row, not the whole table
-- ---------------------------------------------------------------------
ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dept_isolation_self ON departments;
CREATE POLICY dept_isolation_self ON departments
    FOR SELECT
    TO gateway_app
    USING (department_id = current_setting('app.current_department_id', true)::int);

-- Note on FORCE ROW LEVEL SECURITY: without it, RLS only applies to
-- roles other than the table owner. Since gateway_app is never the
-- owner here it isn't strictly required, but FORCE is included so this
-- holds even if ownership is ever changed later.
