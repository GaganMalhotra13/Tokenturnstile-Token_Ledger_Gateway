require('../src/config/loadEnv');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');
const { Client, Pool } = require('pg');
const appPool = require('../src/config/db');
const { scopedPool } = require('../src/config/scopedDb');
const { getPooledDatabaseUrl, getDirectDatabaseUrl } = require('../src/config/databaseUrls');

const pooledDatabaseUrl = getPooledDatabaseUrl();
const directDatabaseUrl = getDirectDatabaseUrl();
const neonConfigured = Boolean(pooledDatabaseUrl && directDatabaseUrl);

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

test('Neon pooled queries and direct LISTEN/NOTIFY connection work', {
  skip: !neonConfigured && 'Pooled and direct database URLs are not configured',
}, async () => {
  const pooledPool = new Pool({ connectionString: pooledDatabaseUrl, max: 1 });
  const directClient = new Client({ connectionString: directDatabaseUrl });
  let directConnected = false;

  try {
    const pooledResult = await pooledPool.query('SELECT 1 AS connected');
    assert.equal(pooledResult.rows[0].connected, 1);

    const scopedResult = await scopedPool.query(
      'SELECT count(*)::int AS visible FROM departments'
    );
    assert.equal(scopedResult.rows[0].visible, 0, 'gateway_app must see no departments without a department context');

    await directClient.connect();
    directConnected = true;
    const directHost = new URL(directDatabaseUrl).hostname;
    assert.equal(directHost.includes('-pooler'), false, 'LISTEN/NOTIFY must use the direct endpoint');

    const channel = 'tlg_neon_connection_test';
    const payload = crypto.randomUUID();
    await directClient.query(`LISTEN ${channel}`);
    const notification = once(directClient, 'notification');
    await pooledPool.query('SELECT pg_notify($1, $2)', [channel, payload]);
    let timeout;
    let message;
    try {
      [message] = await Promise.race([
        notification,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('LISTEN/NOTIFY timed out')), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }

    assert.equal(message.channel, channel);
    assert.equal(message.payload, payload);
  } finally {
    await pooledPool.end();
    await scopedPool.end();
    if (directConnected) await directClient.end();
  }
});

test('Neon-backed Express server starts, signs up an admin, and serves the dashboard API', {
  skip: !neonConfigured && 'Pooled and direct database URLs are not configured',
}, async () => {
  const backendDir = path.resolve(__dirname, '..');
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const email = `neon-smoke-${process.pid}-${crypto.randomUUID()}@example.test`;
  const inviteCode = `test-${crypto.randomUUID()}`;
  let output = '';
  const server = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: String(port),
      ADMIN_INVITE_CODE: inviteCode,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverExit = once(server, 'exit');
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });

  try {
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      if (server.exitCode !== null) throw new Error(`Backend exited before readiness:\n${output}`);
      try {
        const response = await fetch(`${baseUrl}/healthz`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    assert.equal(ready, true, `Backend did not become ready:\n${output}`);

    const signupResponse = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Temporary Neon Admin',
        email,
        password: 'temporary-neon-smoke-password',
        role: 'admin',
        companyCode: inviteCode,
      }),
    });
    const signup = await signupResponse.json();
    assert.equal(signupResponse.status, 201, JSON.stringify(signup));

    const overviewResponse = await fetch(`${baseUrl}/api/v1/overview`, {
      headers: { Authorization: `Bearer ${signup.token}` },
    });
    const overview = await overviewResponse.json();
    assert.equal(overviewResponse.status, 200, JSON.stringify(overview));
    assert.equal(typeof overview.warningThresholdPct, 'number');
    assert.ok(Array.isArray(overview.departments));
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await serverExit;
    }
    try {
      const { rows } = await appPool.query(
        "SELECT to_regclass('public.users') AS users_table"
      );
      if (rows[0].users_table) await appPool.query('DELETE FROM users WHERE email = $1', [email]);
    } finally {
      await appPool.end();
    }
  }
});
