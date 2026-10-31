require('./loadEnv');
const { Pool } = require('pg');
const { getPooledDatabaseUrl, assertProductionDatabaseUrls } = require('./databaseUrls');

assertProductionDatabaseUrls();

const poolConfig = {
  max: 20,
  idleTimeoutMillis: 30000,
};

const pooledDatabaseUrl = getPooledDatabaseUrl();
if (pooledDatabaseUrl) {
  poolConfig.connectionString = pooledDatabaseUrl;
} else {
  if (!process.env.PGHOST) throw new Error('Set DATABASE_URL_POOLED or configure PGHOST for local PostgreSQL');
  poolConfig.host = process.env.PGHOST;
  poolConfig.port = process.env.PGPORT || 5432;
  poolConfig.database = process.env.PGDATABASE;
  poolConfig.user = process.env.PGUSER;
  poolConfig.password = process.env.PGPASSWORD;
}

const pool = new Pool(poolConfig);

pool.on('error', (err) => {
  console.error('Unexpected error on idle PostgreSQL client', err);
});

module.exports = pool;
