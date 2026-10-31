require('./loadEnv');
const { Pool } = require('pg');
const { getPooledDatabaseUrl, assertProductionDatabaseUrls } = require('./databaseUrls');

assertProductionDatabaseUrls();

// A deliberately unprivileged connection pool. Unlike src/config/db.js
// (which connects as the table-owning/superuser account so the gateway
// and dashboard are unaffected), this pool connects as gateway_app —
// a role with SELECT-only grants and no bypass-RLS privilege. Queries
// run through this pool are the ones that actually get restricted by
// the Row-Level Security policies in db/rls_policies.sql.
const scopedPoolConfig = {
  max: 5,
  idleTimeoutMillis: 30000,
};

const pooledDatabaseUrl = getPooledDatabaseUrl();
if (pooledDatabaseUrl) {
  if (!process.env.RLS_APP_PASSWORD) {
    throw new Error('RLS_APP_PASSWORD is required for the gateway_app database connection');
  }
  const connectionUrl = new URL(pooledDatabaseUrl);
  connectionUrl.username = process.env.RLS_APP_USER || 'gateway_app';
  connectionUrl.password = process.env.RLS_APP_PASSWORD;
  scopedPoolConfig.connectionString = connectionUrl.toString();
} else {
  if (!process.env.PGHOST) throw new Error('Set DATABASE_URL_POOLED or configure PGHOST for local PostgreSQL');
  if (!process.env.RLS_APP_PASSWORD) throw new Error('RLS_APP_PASSWORD is required for the gateway_app database connection');
  scopedPoolConfig.host = process.env.PGHOST;
  scopedPoolConfig.port = process.env.PGPORT || 5432;
  scopedPoolConfig.database = process.env.PGDATABASE;
  scopedPoolConfig.user = process.env.RLS_APP_USER || 'gateway_app';
  scopedPoolConfig.password = process.env.RLS_APP_PASSWORD;
}

const scopedPool = new Pool(scopedPoolConfig);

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
