-- =====================================================================
-- Partition maintenance for api_request_logs (FR-8, FR-10)
-- =====================================================================
-- Two operations a real deployment would run on a schedule (e.g. via
-- pg_cron or an external job). Kept as plain SQL/PLpgSQL functions so
-- they can be called directly in a demo or from psql.
-- =====================================================================

-- Create a partition for a given day if it doesn't already exist.
CREATE OR REPLACE FUNCTION create_daily_partition(target_date DATE)
RETURNS void AS $$
DECLARE
    partition_name TEXT := 'api_request_logs_' || to_char(target_date, 'YYYY_MM_DD');
    start_ts TIMESTAMPTZ := target_date::TIMESTAMPTZ;
    end_ts   TIMESTAMPTZ := (target_date + INTERVAL '1 day')::TIMESTAMPTZ;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = partition_name) THEN
        RETURN;
    END IF;

    EXECUTE format(
        'CREATE TABLE %I PARTITION OF api_request_logs FOR VALUES FROM (%L) TO (%L)',
        partition_name, start_ts, end_ts
    );
END;
$$ LANGUAGE plpgsql;

-- Convenience: create partitions for a rolling window, e.g. 7 days back
-- to 3 days forward, so demo traffic never falls into the default
-- partition.
CREATE OR REPLACE FUNCTION create_partitions_for_range(days_back INT, days_forward INT)
RETURNS void AS $$
DECLARE
    d DATE;
BEGIN
    FOR d IN
        SELECT generate_series(
            CURRENT_DATE - days_back,
            CURRENT_DATE + days_forward,
            '1 day'
        )::DATE
    LOOP
        PERFORM create_daily_partition(d);
    END LOOP;
END;
$$ LANGUAGE plpgsql;

-- FR-10: detach an old partition without locking active writes.
-- DETACH CONCURRENTLY (PG 14+) avoids taking an ACCESS EXCLUSIVE lock
-- on the parent, so inserts into other (current-day) partitions are
-- not blocked while an old one is archived off.
--
-- Usage (run manually, not inside a transaction block):
--   ALTER TABLE api_request_logs DETACH PARTITION api_request_logs_2026_08_01 CONCURRENTLY;
--
-- After detaching, the partition is an ordinary standalone table that
-- can be dumped (pg_dump), moved to cold storage, or dropped.
--
-- Example archival flow for the report/demo:
--   1. ALTER TABLE api_request_logs DETACH PARTITION api_request_logs_2026_08_01 CONCURRENTLY;
--   2. \copy api_request_logs_2026_08_01 TO 'archive/2026_08_01.csv' CSV HEADER;
--   3. DROP TABLE api_request_logs_2026_08_01;
