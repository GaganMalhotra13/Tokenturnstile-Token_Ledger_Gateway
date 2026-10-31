// Seeds departments, api keys, daily partitions, and several days of
// simulated historical request logs -- enough volume that partition
// pruning is actually visible in EXPLAIN ANALYZE rather than trivial.
require('../src/config/loadEnv');
const crypto = require('crypto');
const pool = require('../src/config/db');

const DAYS_OF_HISTORY = 14;
const LOGS_PER_DAY = 4000;
const RECENT_LOG_COUNT = 480;

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

async function run() {
  const client = await pool.connect();
  try {
    if (!process.env.DEMO_ADMIN_PASSWORD) {
      throw new Error('DEMO_ADMIN_PASSWORD must be configured before running the destructive seed');
    }
    if (!process.env.RLS_APP_PASSWORD) {
      throw new Error('RLS_APP_PASSWORD must be configured before running the destructive seed');
    }

    console.log('Loading schema...');
    const fs = require('fs');
    const path = require('path');
    const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    const maintSql = fs.readFileSync(path.join(__dirname, 'partition_maintenance.sql'), 'utf8');
    const rlsSql = fs.readFileSync(path.join(__dirname, 'rls_policies.sql'), 'utf8');
    const notifySql = fs.readFileSync(path.join(__dirname, 'realtime_notify.sql'), 'utf8');
    const authSql = fs.readFileSync(path.join(__dirname, 'auth.sql'), 'utf8');
    await client.query(schemaSql);
    await client.query(maintSql);
    console.log('Applying Row-Level Security policies...');
    await client.query("SELECT set_config('app.rls_app_password', $1, false)", [process.env.RLS_APP_PASSWORD]);
    await client.query(rlsSql);
    console.log('Setting up LISTEN/NOTIFY real-time triggers...');
    await client.query(notifySql);
    console.log('Creating users table and demo admin...');
    await client.query("SELECT set_config('app.demo_admin_password', $1, false)", [process.env.DEMO_ADMIN_PASSWORD]);
    await client.query(authSql);

    console.log('Creating partitions...');
    await client.query('SELECT create_partitions_for_range($1, $2)', [DAYS_OF_HISTORY + 1, 3]);

    console.log('Inserting departments...');
    const departments = [
      { name: 'Research',   tokenBudget: 5_000_000, costLimit: 800.0 },
      { name: 'Growth',     tokenBudget: 2_000_000, costLimit: 300.0 },
      { name: 'Support Bot',tokenBudget: 8_000_000, costLimit: 1200.0 },
      { name: 'Data Science', tokenBudget: 1_000_000, costLimit: 150.0 },
    ];
    const deptIds = {};
    for (const d of departments) {
      const res = await client.query(
        `INSERT INTO departments (name, monthly_token_budget, monthly_cost_limit)
         VALUES ($1, $2, $3) RETURNING department_id`,
        [d.name, d.tokenBudget, d.costLimit]
      );
      deptIds[d.name] = res.rows[0].department_id;
    }

    console.log('Creating API keys...');
    const tiers = ['free', 'standard', 'enterprise'];
    const keyIds = {};
    const activeKeyIds = {};
    for (const d of departments) {
      keyIds[d.name] = [];
      for (let keyIndex = 0; keyIndex < 4; keyIndex++) {
        const rawKey = `sk-demo-${d.name.toLowerCase().replace(/\s/g, '')}-${crypto.randomBytes(12).toString('hex')}`;
        const tier = tiers[(keyIndex + departments.indexOf(d)) % tiers.length];
        const label = ['primary', 'batch worker', 'analytics', 'retired integration'][keyIndex];
        const revoked = keyIndex === 3;
        const res = await client.query(
          `INSERT INTO api_keys (department_id, key_hash, label, tier, revoked)
           VALUES ($1, $2, $3, $4, $5) RETURNING key_id`,
          [deptIds[d.name], hashKey(rawKey), `${d.name} ${label}`, tier, revoked]
        );
        keyIds[d.name].push(res.rows[0].key_id);
        console.log(`  ${d.name} ${label}: raw key = ${rawKey}  (tier: ${tier}${revoked ? ', revoked' : ''})`);
      }
      activeKeyIds[d.name] = keyIds[d.name].slice(0, -1);
    }

    console.log('Seeding ledger spend and budget alerts...');
    const spendRatios = [0.88, 0.92, 0.48, 0.84];
    const tokenRatios = [0.78, 0.82, 0.46, 0.79];
    for (let deptIndex = 0; deptIndex < departments.length; deptIndex++) {
      const d = departments[deptIndex];
      const rowCount = 40;
      const targetCost = d.costLimit * spendRatios[deptIndex];
      const targetTokens = Math.floor(d.tokenBudget * tokenRatios[deptIndex]);
      const baseCost = Math.floor((targetCost / rowCount) * 1_000_000) / 1_000_000;
      const baseTokens = Math.floor(targetTokens / rowCount);
      const rows = [];

      for (let i = 0; i < rowCount; i++) {
        const cost = i === rowCount - 1 ? targetCost - baseCost * (rowCount - 1) : baseCost;
        const tokens = i === rowCount - 1 ? targetTokens - baseTokens * (rowCount - 1) : baseTokens;
        const keyId = keyIds[d.name][i % (keyIds[d.name].length - 1)];
        const createdAt = new Date(Date.now() - Math.floor(Math.random() * 12 * 60 * 60 * 1000));
        rows.push(`($${rows.length * 6 + 1}, $${rows.length * 6 + 2}, $${rows.length * 6 + 3}, $${rows.length * 6 + 4}, $${rows.length * 6 + 5}, 'reserve', $${rows.length * 6 + 6})`);
        rows.params ||= [];
        rows.params.push(keyId, deptIds[d.name], crypto.randomUUID(), tokens, cost, createdAt);
      }

      await client.query(
        `INSERT INTO token_ledger (key_id, department_id, request_id, tokens_used, cost, entry_type, created_at)
         VALUES ${rows.join(',')}`,
        rows.params
      );
    }

    console.log(`Backfilling ${DAYS_OF_HISTORY} days of simulated traffic (~${LOGS_PER_DAY}/day)...`);
    for (let dayOffset = DAYS_OF_HISTORY; dayOffset >= 1; dayOffset--) {
      const rows = [];
      for (let i = 0; i < LOGS_PER_DAY; i++) {
        const dept = departments[Math.floor(Math.random() * departments.length)];
        const keyId = activeKeyIds[dept.name][Math.floor(Math.random() * activeKeyIds[dept.name].length)];
        const deptId = deptIds[dept.name];
        const roll = Math.random();
        const status = roll < 0.82 ? 'allowed' : roll < 0.90 ? 'blocked_rate' : roll < 0.98 ? 'blocked_budget' : 'error';
        const tokensEst = 200 + Math.floor(Math.random() * 3000);
        const tokensActual = status === 'allowed' ? tokensEst + Math.floor((Math.random() - 0.5) * 200) : null;
        const latency = 20 + Math.floor(Math.random() * 400);
        const secondsIntoDay = Math.floor(Math.random() * 86400);
        rows.push({ keyId, deptId, status, tokensEst, tokensActual, latency, secondsIntoDay });
      }

      const values = [];
      const params = [];
      let p = 1;
      for (const r of rows) {
        values.push(
          `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, (CURRENT_DATE - $${p++}::int) + ($${p++}::int || ' seconds')::interval)`
        );
        params.push(r.keyId, r.deptId, r.status, r.tokensEst, r.tokensActual, r.latency, dayOffset, r.secondsIntoDay);
      }
      await client.query(
        `INSERT INTO api_request_logs
           (key_id, department_id, status, tokens_estimated, tokens_actual, latency_ms, created_at)
         VALUES ${values.join(',')}`,
        params
      );
    }

    console.log(`Adding ${RECENT_LOG_COUNT} recent requests for live dashboard charts...`);
    const recentValues = [];
    const recentParams = [];
    let paramIndex = 1;
    for (let i = 0; i < RECENT_LOG_COUNT; i++) {
      const dept = departments[i % departments.length];
      const statusRoll = Math.random();
      const status = statusRoll < 0.82 ? 'allowed' : statusRoll < 0.90 ? 'blocked_rate' : statusRoll < 0.98 ? 'blocked_budget' : 'error';
      const tokensEst = 200 + Math.floor(Math.random() * 3000);
      const tokensActual = status === 'allowed' ? tokensEst + Math.floor((Math.random() - 0.5) * 200) : null;
      const secondsAgo = (i % 12) * 60 + Math.floor(Math.random() * 60);
      recentValues.push(`($${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, now() - ($${paramIndex++}::int * INTERVAL '1 second'))`);
      recentParams.push(
        activeKeyIds[dept.name][Math.floor(Math.random() * activeKeyIds[dept.name].length)],
        deptIds[dept.name],
        status,
        tokensEst,
        tokensActual,
        20 + Math.floor(Math.random() * 400),
        secondsAgo
      );
    }
    await client.query(
      `INSERT INTO api_request_logs
         (key_id, department_id, status, tokens_estimated, tokens_actual, latency_ms, created_at)
       VALUES ${recentValues.join(',')}`,
      recentParams
    );

    console.log('Seed complete.');
  } catch (err) {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
