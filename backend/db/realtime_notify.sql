-- =====================================================================
-- Real-time push via LISTEN/NOTIFY
-- =====================================================================
-- Every INSERT into api_request_logs fires pg_notify with a small JSON
-- payload. A dedicated backend connection issues LISTEN gateway_events
-- and re-broadcasts anything it hears to connected frontend clients
-- over Server-Sent Events (see src/realtime/pgListener.js and
-- src/routes/stream.js). This is what makes the dashboard update
-- without any polling — the push originates inside Postgres itself,
-- not from a setInterval in the frontend.
-- =====================================================================

CREATE OR REPLACE FUNCTION notify_gateway_event()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM pg_notify(
        'gateway_events',
        json_build_object(
            'type', 'request_log',
            'log_id', NEW.log_id,
            'department_id', NEW.department_id,
            'key_id', NEW.key_id,
            'status', NEW.status,
            'created_at', NEW.created_at
        )::text
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- AFTER ROW triggers defined directly on a partitioned (parent) table
-- are supported since PostgreSQL 11 and automatically apply to every
-- partition, including ones created later — no per-partition setup
-- needed when db/partition_maintenance.sql creates a new daily table.
DROP TRIGGER IF EXISTS trg_notify_gateway_event ON api_request_logs;
CREATE TRIGGER trg_notify_gateway_event
    AFTER INSERT ON api_request_logs
    FOR EACH ROW EXECUTE FUNCTION notify_gateway_event();
