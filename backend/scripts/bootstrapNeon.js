require('../src/config/loadEnv');
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');
const { getDirectDatabaseUrl, getPooledDatabaseUrl } = require('../src/config/databaseUrls');

const dbDir = path.resolve(__dirname, '../db');

function readSql(filename) {
  return fs.readFileSync(path.join(dbDir, filename), 'utf8');
}

function schemaWithoutResetStatements() {
  const schema = readSql('schema.sql');
  const drops = schema.match(/^DROP TABLE IF EXISTS [^;]+ CASCADE;\r?$/gm) || [];
  if (drops.length !== 6) {
    throw new Error(`Expected six known table reset statements, found ${drops.length}; refusing bootstrap`);
  }
  return schema.replace(/^DROP TABLE IF EXISTS [^;]+ CASCADE;\r?\n/gm, '');
}

function authSchemaWithoutDemoAccount() {
  const auth = readSql('auth.sql');
  const demoMarker = auth.indexOf('-- Demo account for testing:');
  if (demoMarker < 0 || !/^DROP TABLE IF EXISTS users CASCADE;\r?$/m.test(auth)) {
    throw new Error('Could not safely isolate the users table definition from auth.sql');
  }
  return auth.slice(0, demoMarker)
    .replace(/^DROP TABLE IF EXISTS users CASCADE;\r?\n/gm, '');
}

async function bootstrap() {
  if (!getPooledDatabaseUrl() || !getDirectDatabaseUrl()) {
    throw new Error('Direct and pooled database URLs must be configured before bootstrap');
  }
  if (!process.env.RLS_APP_PASSWORD) {
    throw new Error('RLS_APP_PASSWORD must be configured before bootstrap');
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    const { rows } = await client.query(`
      SELECT tablename
        FROM pg_catalog.pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename
    `);
    if (rows.length > 0) {
      throw new Error(
        `Public schema is not empty (${rows.map(row => row.tablename).join(', ')}); refusing to bootstrap`
      );
    }

    await client.query('BEGIN');
    transactionStarted = true;
    await client.query(schemaWithoutResetStatements());
    await client.query(readSql('partition_maintenance.sql'));
    await client.query("SELECT set_config('app.rls_app_password', $1, false)", [process.env.RLS_APP_PASSWORD]);
    await client.query(readSql('rls_policies.sql'));
    await client.query(readSql('realtime_notify.sql'));
    await client.query(authSchemaWithoutDemoAccount());
    await client.query('COMMIT');
    transactionStarted = false;
    console.log('Neon schema initialized. No demo user, departments, API keys, or sample traffic were inserted.');
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

bootstrap().catch(error => {
  console.error('Neon bootstrap failed:', error.message);
  process.exitCode = 1;
});
