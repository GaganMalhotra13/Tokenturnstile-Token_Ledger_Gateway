const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  getPooledDatabaseUrl,
  getDirectDatabaseUrl,
  assertProductionDatabaseUrls,
} = require('../src/config/databaseUrls');

test('database URLs use direct and pooled Render variables when configured', () => {
  const env = {
    DATABASE_URL: 'postgres://direct.example/db',
    DATABASE_URL_POOLED: 'postgres://pool.example/db',
    DATABASE_URL_UNPOOLED: 'postgres://legacy-direct.example/db',
  };
  assert.equal(getDirectDatabaseUrl(env), env.DATABASE_URL);
  assert.equal(getPooledDatabaseUrl(env), env.DATABASE_URL_POOLED);
  assert.doesNotThrow(() => assertProductionDatabaseUrls({ ...env, NODE_ENV: 'production' }));
});

test('database URLs retain compatibility with the existing Neon CLI variable names', () => {
  const env = {
    DATABASE_URL: 'postgres://legacy-pool.example/db',
    DATABASE_URL_UNPOOLED: 'postgres://legacy-direct.example/db',
  };
  assert.equal(getDirectDatabaseUrl(env), env.DATABASE_URL_UNPOOLED);
  assert.equal(getPooledDatabaseUrl(env), env.DATABASE_URL);
});

test('production requires both explicit direct and pooled database URLs', () => {
  assert.throws(
    () => assertProductionDatabaseUrls({ NODE_ENV: 'production', DATABASE_URL: 'postgres://direct/db' }),
    /DATABASE_URL \(direct\) and DATABASE_URL_POOLED \(pooled\)/
  );
});
