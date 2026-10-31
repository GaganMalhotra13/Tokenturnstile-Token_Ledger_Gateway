require('dotenv').config();
const { Pool } = require('pg');

// A deliberately unprivileged connection pool. Unlike src/config/db.js
// (which connects as the table-owning/superuser account so the gateway
// and dashboard are unaffected), this pool connects as gateway_app —
// a role with SELECT-only grants and no bypass-RLS privilege. Queries
// run through this pool are the ones that actually get restricted by
// the Row-Level Security policies in db/rls_policies.sql.
const scopedPool = new Pool({
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT || 5432,
  database: process.env.PGDATABASE || 'ai_governor',
  user: process.env.RLS_APP_USER || 'gateway_app',
  password: process.env.RLS_APP_PASSWORD || 'gateway_app_pw',
  max: 5,
  idleTimeoutMillis: 30000,
});

scopedPool.on('error', (err) => {
  console.error('Unexpected error on idle gateway_app client', err);
});

/**
 * Runs `queryFn` inside a transaction with the department context set
 * via SET LOCAL, so the session variable never leaks across pooled
 * connections between requests (SET LOCAL is scoped to the transaction).
 */
async function withDepartmentContext(departmentId, queryFn) {
  const idNum = Number(departmentId);
  if (!Number.isInteger(idNum)) {
    throw new Error(`withDepartmentContext: departmentId must be an integer, got ${departmentId}`);
  }
  const client = await scopedPool.connect();
  try {
    await client.query('BEGIN');
    // SET LOCAL cannot take a bound parameter, but idNum is guaranteed
    // integer by the check above, so string interpolation here is safe.
    await client.query(`SET LOCAL app.current_department_id = '${idNum}'`);
    const result = await queryFn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { scopedPool, withDepartmentContext };
