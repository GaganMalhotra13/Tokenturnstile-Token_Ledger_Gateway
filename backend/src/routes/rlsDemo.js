const express = require('express');
const router = express.Router();
const { withDepartmentContext } = require('../config/scopedDb');

/**
 * GET /api/v1/rls-demo/:departmentId/logs
 * Queries api_request_logs through the unprivileged gateway_app role
 * with NO department_id filter written in the SQL at all. If RLS is
 * working, only that department's rows come back anyway — the
 * database is doing the filtering, not this code.
 */
router.get('/rls-demo/:departmentId/logs', async (req, res) => {
  try {
    const rows = await withDepartmentContext(req.params.departmentId, async (client) => {
      const result = await client.query(
        `SELECT log_id, department_id, status, created_at FROM api_request_logs ORDER BY created_at DESC LIMIT 20`
      );
      return result.rows;
    });
    res.json({
      departmentContext: Number(req.params.departmentId),
      rowCount: rows.length,
      distinctDepartmentIdsReturned: [...new Set(rows.map(r => r.department_id))],
      rows,
    });
  } catch (err) {
    console.error('RLS demo /logs failed:', err);
    res.status(500).json({ error: 'internal_error', detail: err.message });
  }
});

/**
 * GET /api/v1/rls-demo/:departmentId/leak-test?target=<otherDepartmentId>
 * The actual proof: the session context is set to :departmentId, but
 * the query explicitly asks WHERE department_id = :target — simulating
 * a buggy or malicious query trying to read another department's data.
 * RLS ANDs its own USING clause onto every query regardless of what the
 * query asks for, so this should return zero rows whenever target !=
 * departmentId, no matter what the SQL says.
 */
router.get('/rls-demo/:departmentId/leak-test', async (req, res) => {
  const target = Number(req.query.target);
  if (!Number.isInteger(target)) {
    return res.status(400).json({ error: 'target_query_param_required', example: '?target=2' });
  }
  try {
    const rows = await withDepartmentContext(req.params.departmentId, async (client) => {
      // Note: this WHERE clause explicitly requests a DIFFERENT
      // department's data than the session context. This is the attack
      // being simulated — RLS should neutralize it regardless.
      const result = await client.query(
        `SELECT log_id, department_id, status, created_at FROM api_request_logs WHERE department_id = $1 LIMIT 20`,
        [target]
      );
      return result.rows;
    });
    res.json({
      sessionDepartmentContext: Number(req.params.departmentId),
      queryAskedForDepartment: target,
      rowsReturned: rows.length,
      verdict: rows.length === 0
        ? 'BLOCKED — RLS prevented cross-department read even though the query explicitly asked for it'
        : 'LEAK — this should not happen if RLS is configured correctly',
      rows,
    });
  } catch (err) {
    console.error('RLS demo /leak-test failed:', err);
    res.status(500).json({ error: 'internal_error', detail: err.message });
  }
});

module.exports = router;
