const express = require('express');
const router = express.Router();
const pool = require('../config/db');

// Sidebar department list (with burn %) is needed on every page.
router.use(async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT department_id, name, burn_pct FROM v_department_burn ORDER BY name');
    res.locals.sidebarDepartments = rows;
  } catch (err) {
    res.locals.sidebarDepartments = [];
  }
  next();
});

router.get('/', async (req, res) => {
  const [departments, traffic, requestsPerMinute] = await Promise.all([
    pool.query('SELECT * FROM v_department_burn ORDER BY burn_rank'),
    pool.query('SELECT * FROM v_traffic_summary ORDER BY total DESC'),
    pool.query(`
      SELECT date_trunc('minute', created_at) AS minute_bucket,
             COUNT(*) AS request_count,
             COUNT(*) FILTER (WHERE status = 'allowed') AS allowed_count,
             COUNT(*) FILTER (WHERE status LIKE 'blocked%') AS blocked_count
        FROM api_request_logs
       WHERE created_at > now() - INTERVAL '24 hours'
       GROUP BY minute_bucket
       ORDER BY minute_bucket DESC
       LIMIT 20
    `),
  ]);

  res.render('overview', {
    title: 'Overview',
    departments: departments.rows,
    traffic: traffic.rows,
    requestsPerMinute: requestsPerMinute.rows,
  });
});

router.get('/departments/:id', async (req, res) => {
  const departmentId = req.params.id;
  const [deptRes, ledgerRes, logsRes, keysRes] = await Promise.all([
    pool.query('SELECT * FROM departments WHERE department_id = $1', [departmentId]),
    pool.query(
      `SELECT * FROM v_department_running_spend WHERE department_id = $1 ORDER BY created_at DESC LIMIT 25`,
      [departmentId]
    ),
    pool.query(
      `SELECT log_id, key_id, status, tokens_estimated, tokens_actual, latency_ms, created_at
         FROM api_request_logs WHERE department_id = $1
        ORDER BY created_at DESC LIMIT 25`,
      [departmentId]
    ),
    pool.query('SELECT key_id, label, tier, revoked, created_at FROM api_keys WHERE department_id = $1', [
      departmentId,
    ]),
  ]);

  if (deptRes.rows.length === 0) {
    return res.status(404).render('not-found', { title: 'Not found' });
  }

  res.render('department', {
    title: deptRes.rows[0].name,
    department: deptRes.rows[0],
    ledgerEntries: ledgerRes.rows,
    logs: logsRes.rows,
    keys: keysRes.rows,
  });
});

router.get('/query-plans', async (req, res) => {
  res.render('query-plans', { title: 'Query Plans' });
});

module.exports = router;
