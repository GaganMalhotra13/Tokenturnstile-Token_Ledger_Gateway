-- Non-destructive migration for existing installations.
CREATE TABLE IF NOT EXISTS governance_settings (
    setting_id SMALLINT PRIMARY KEY CHECK (setting_id = 1),
    warning_threshold_pct NUMERIC(5,2) NOT NULL
        CHECK (warning_threshold_pct > 0 AND warning_threshold_pct < 100)
);

INSERT INTO governance_settings (setting_id, warning_threshold_pct)
VALUES (1, 80)
ON CONFLICT (setting_id) DO NOTHING;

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
