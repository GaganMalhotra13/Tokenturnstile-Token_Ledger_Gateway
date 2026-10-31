const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const { requireAuth, requireAdmin } = require('../middleware/sessionAuth');
const { updateTierLimiters } = require('../middleware/rateLimiter');

/**
 * GET /api/v1/overview
 * The JSON equivalent of the EJS overview page — same views, same
 * live data, just returned as JSON for the React frontend to consume.
 */
router.get('/overview', requireAuth, async (req, res) => {
  try {
    const isAdmin = req.authUser.role === 'System Admin';
    const departmentId = req.authUser.departmentId;
    if (!isAdmin && !departmentId) return res.status(403).json({ error: 'department_required' });

    const departmentQuery = isAdmin
      ? pool.query('SELECT * FROM v_department_burn ORDER BY burn_rank')
      : pool.query('SELECT * FROM v_department_burn WHERE department_id = $1', [departmentId]);
    const trafficQuery = isAdmin
      ? pool.query('SELECT * FROM v_traffic_summary ORDER BY total DESC')
      : pool.query(`
          SELECT status, COUNT(*) AS total,
                 ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 2) AS pct_of_total
            FROM api_request_logs
           WHERE department_id = $1
           GROUP BY status
           ORDER BY total DESC
        `, [departmentId]);
    const settingsQuery = pool.query('SELECT warning_threshold_pct FROM governance_settings WHERE setting_id = 1');
    const [departments, traffic, requestsPerMinute, settings] = await Promise.all([
      departmentQuery,
      trafficQuery,
      pool.query(`
        SELECT date_trunc('minute', created_at) AS minute_bucket,
               COUNT(*) AS request_count,
               COUNT(*) FILTER (WHERE status = 'allowed') AS allowed_count,
               COUNT(*) FILTER (WHERE status LIKE 'blocked%') AS blocked_count
          FROM api_request_logs
         WHERE created_at > now() - INTERVAL '24 hours'
           AND ($1::int IS NULL OR department_id = $1)
         GROUP BY minute_bucket
         ORDER BY minute_bucket DESC
         LIMIT 12
      `, [isAdmin ? null : departmentId]),
      settingsQuery,
    ]);

    res.json({
      departments: departments.rows,
      traffic: traffic.rows,
      requestsPerMinute: requestsPerMinute.rows,
      warningThresholdPct: Number(settings.rows[0].warning_threshold_pct),
    });
  } catch (err) {
    console.error('GET /overview failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * GET /api/v1/departments
 * Full department rows (including token budget fields, which
 * v_department_burn doesn't expose) plus each department's keys —
 * everything the Ledger and Keys tabs need in one call.
 */
router.get('/departments', requireAuth, async (req, res) => {
  const isAdmin = req.authUser.role === 'System Admin';
  const departmentId = req.authUser.departmentId;
  if (!isAdmin && !departmentId) return res.status(403).json({ error: 'department_required' });
  try {
    const { rows: departments } = await pool.query(`
      SELECT department_id, name, monthly_token_budget, monthly_cost_limit,
             current_spend, current_tokens_used, period_start,
             ROUND(100.0 * current_spend / NULLIF(monthly_cost_limit, 0), 2) AS burn_pct
        FROM departments
       WHERE ($1::int IS NULL OR department_id = $1)
       ORDER BY name
    `, [isAdmin ? null : departmentId]);
    const { rows: keys } = isAdmin
      ? await pool.query(
        'SELECT key_id, department_id, key_hash, label, tier, revoked, created_at FROM api_keys'
      )
      : { rows: [] };
    const withKeys = departments.map(d => ({
      ...d,
      keys: keys.filter(k => k.department_id === d.department_id),
    }));
    res.json({ departments: withKeys });
  } catch (err) {
    console.error('GET /departments failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * POST /api/v1/departments
 * Creates a new department. Previously only possible by editing
 * db/seed.js and reseeding -- now a real write path through the API.
 */
router.post('/departments', requireAuth, requireAdmin, async (req, res) => {
  const { name, monthlyTokenBudget, monthlyCostLimit } = req.body || {};
  const tokens = Number(monthlyTokenBudget);
  const cost = Number(monthlyCostLimit);
  if (!name || !name.trim() || !(tokens > 0) || !(cost > 0)) {
    return res.status(400).json({ error: 'name, a positive monthlyTokenBudget, and a positive monthlyCostLimit are required' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO departments (name, monthly_token_budget, monthly_cost_limit)
       VALUES ($1, $2, $3)
       RETURNING department_id, name, monthly_token_budget, monthly_cost_limit, current_spend, current_tokens_used`,
      [name.trim(), tokens, cost]
    );
    res.status(201).json({ department: rows[0] });
  } catch (err) {
    if (err.code === '23505') { // unique_violation on departments.name
      return res.status(409).json({ error: 'A department with that name already exists' });
    }
    console.error('POST /departments failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * PATCH /api/v1/departments/:id
 * Edits a department's budget limits. A plain admin update, separate
 * from trigger-enforced spend tracking, which only moves through
 * token_ledger inserts.
 */
router.patch('/departments/:id', requireAuth, requireAdmin, async (req, res) => {
  const tokens = req.body && req.body.monthlyTokenBudget != null ? Number(req.body.monthlyTokenBudget) : null;
  const cost = req.body && req.body.monthlyCostLimit != null ? Number(req.body.monthlyCostLimit) : null;
  if ((tokens === null && cost === null) || (tokens !== null && !(tokens > 0)) || (cost !== null && !(cost > 0))) {
    return res.status(400).json({ error: 'Provide a positive monthlyTokenBudget and/or monthlyCostLimit' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE departments
          SET monthly_token_budget = COALESCE($1, monthly_token_budget),
              monthly_cost_limit   = COALESCE($2, monthly_cost_limit)
        WHERE department_id = $3
        RETURNING department_id, name, monthly_token_budget, monthly_cost_limit, current_spend, current_tokens_used`,
      [tokens, cost, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'department_not_found' });
    res.json({ department: rows[0] });
  } catch (err) {
    console.error('PATCH /departments/:id failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * POST /api/v1/departments/:id/keys
 * Provisions a new API key. The raw key is returned ONCE in this
 * response and never stored -- only its SHA-256 hash lives in api_keys,
 * same as every key seeded by db/seed.js.
 */
router.post('/departments/:id/keys', requireAuth, async (req, res) => {
  const crypto = require('crypto');
  const { label, tier } = req.body || {};
  const departmentId = Number(req.params.id);
  if (!Number.isInteger(departmentId) || departmentId < 1) {
    return res.status(400).json({ error: 'departmentId must be a positive integer' });
  }
  if (req.authUser.role !== 'System Admin' && Number(req.authUser.departmentId) !== departmentId) {
    return res.status(403).json({ error: 'department_access_denied' });
  }
  const validTiers = ['free', 'standard', 'enterprise'];
  if (!tier || !validTiers.includes(tier)) {
    return res.status(400).json({ error: `tier must be one of: ${validTiers.join(', ')}` });
  }
  try {
    const deptCheck = await pool.query('SELECT name FROM departments WHERE department_id = $1', [departmentId]);
    if (deptCheck.rows.length === 0) return res.status(404).json({ error: 'department_not_found' });

    const rawKey = `sk-live-${crypto.randomBytes(20).toString('hex')}`;
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');

    const { rows } = await pool.query(
      `INSERT INTO api_keys (department_id, key_hash, label, tier)
       VALUES ($1, $2, $3, $4)
       RETURNING key_id, department_id, label, tier, revoked, created_at`,
      [departmentId, keyHash, label || `${deptCheck.rows[0].name} key`, tier]
    );
    res.status(201).json({ key: rows[0], rawKey });
  } catch (err) {
    console.error('POST /departments/:id/keys failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * PATCH /api/v1/keys/:keyId/revoke
 * Real revoke action — actually flips the row in Postgres, not a
 * front-end-only state change.
 */
router.patch('/keys/:keyId/revoke', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'UPDATE api_keys SET revoked = true WHERE key_id = $1 RETURNING key_id, revoked',
      [req.params.keyId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'key_not_found' });
    res.json(rows[0]);
  } catch (err) {
    console.error('PATCH /keys/:keyId/revoke failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * GET /api/v1/logs?search=&status=
 * Recent request logs, filterable — backs the Audit Logs tab.
 */
router.get('/logs', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { search = '', status = '' } = req.query;
    const conditions = [];
    const params = [];

    if (status) {
      params.push(status);
      conditions.push(`l.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      conditions.push(`(LOWER(d.name) LIKE $${params.length} OR LOWER(k.key_hash) LIKE $${params.length})`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows } = await pool.query(
      `SELECT l.log_id, l.status, l.tokens_estimated, l.tokens_actual, l.latency_ms, l.created_at,
              d.name AS department_name, k.key_hash
         FROM api_request_logs l
         JOIN departments d ON d.department_id = l.department_id
         JOIN api_keys k ON k.key_id = l.key_id
         ${whereClause}
        ORDER BY l.created_at DESC
        LIMIT 50`,
      params
    );
    res.json({ logs: rows });
  } catch (err) {
    console.error('GET /logs failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * GET /api/v1/alerts
 * Departments over the configured budget warning threshold.
 */
router.get('/alerts', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows: settings } = await pool.query(
      'SELECT warning_threshold_pct FROM governance_settings WHERE setting_id = 1'
    );
    const threshold = Number(settings[0].warning_threshold_pct);
    const { rows } = await pool.query(
      `SELECT * FROM v_department_burn WHERE burn_pct > $1 ORDER BY burn_pct DESC`,
      [threshold]
    );
    res.json({ alerts: rows });
  } catch (err) {
    console.error('GET /alerts failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

router.get('/settings', requireAuth, requireAdmin, async (req, res) => {
  try {
    const [settings, rateLimits] = await Promise.all([
      pool.query('SELECT warning_threshold_pct FROM governance_settings WHERE setting_id = 1'),
      pool.query('SELECT tier, max_requests_per_window, window_seconds FROM rate_limit_config ORDER BY tier'),
    ]);
    res.json({
      warningThresholdPct: Number(settings.rows[0].warning_threshold_pct),
      rateLimits: rateLimits.rows.map(row => ({
        tier: row.tier,
        maxRequestsPerWindow: Number(row.max_requests_per_window),
        windowSeconds: Number(row.window_seconds),
      })),
    });
  } catch (err) {
    console.error('GET /settings failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

router.patch('/settings', requireAuth, requireAdmin, async (req, res) => {
  const warningThresholdPct = Number(req.body && req.body.warningThresholdPct);
  const rateLimits = req.body && req.body.rateLimits;
  const validTiers = ['free', 'standard', 'enterprise'];
  if (!Number.isFinite(warningThresholdPct) || warningThresholdPct <= 0 || warningThresholdPct >= 100) {
    return res.status(400).json({ error: 'warningThresholdPct must be greater than 0 and less than 100' });
  }
  if (!Array.isArray(rateLimits) || rateLimits.length !== validTiers.length) {
    return res.status(400).json({ error: 'rateLimits must include free, standard, and enterprise tiers' });
  }
  const submittedTiers = new Set();
  for (const limit of rateLimits) {
    if (!limit || !validTiers.includes(limit.tier) || submittedTiers.has(limit.tier) ||
        !Number.isInteger(limit.maxRequestsPerWindow) || limit.maxRequestsPerWindow < 1 ||
        !Number.isInteger(limit.windowSeconds) || limit.windowSeconds < 1) {
      return res.status(400).json({ error: 'Each rate limit needs a unique valid tier and positive integer limits' });
    }
    submittedTiers.add(limit.tier);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'UPDATE governance_settings SET warning_threshold_pct = $1 WHERE setting_id = 1',
      [warningThresholdPct]
    );
    for (const limit of rateLimits) {
      await client.query(
        `UPDATE rate_limit_config
            SET max_requests_per_window = $1, window_seconds = $2
          WHERE tier = $3`,
        [limit.maxRequestsPerWindow, limit.windowSeconds, limit.tier]
      );
    }
    const { rows } = await client.query(
      'SELECT tier, max_requests_per_window, window_seconds FROM rate_limit_config ORDER BY tier'
    );
    await client.query('COMMIT');
    updateTierLimiters(rows);
    res.json({
      warningThresholdPct,
      rateLimits: rows.map(row => ({
        tier: row.tier,
        maxRequestsPerWindow: Number(row.max_requests_per_window),
        windowSeconds: Number(row.window_seconds),
      })),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('PATCH /settings failed:', err);
    res.status(500).json({ error: 'internal_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
