const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { after, before, test } = require('node:test');
const pool = require('../src/config/db');

const backendDir = path.resolve(__dirname, '..');
const companyCode = 'test-company-code';
const adminInviteCode = 'test-admin-invite-code';
const emailPrefix = `signup-test-${process.pid}-${Date.now()}`;
let server;
let baseUrl;
let departmentId;
const emails = [];

async function getAvailablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((err) => err ? reject(err) : resolve()));
  return port;
}

async function signup(body) {
  const response = await fetch(`${baseUrl}/api/v1/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function request(pathname, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function waitForServer() {
  let output = '';
  server.stdout.on('data', (chunk) => { output += chunk; });
  server.stderr.on('data', (chunk) => { output += chunk; });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Backend exited before becoming ready:\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Backend did not become ready:\n${output}`);
}

before(async () => {
  const port = await getAvailablePort();
  baseUrl = `http://127.0.0.1:${port}`;

  const department = await pool.query(
    `INSERT INTO departments (name, monthly_token_budget, monthly_cost_limit)
     VALUES ($1, 1000, 100) RETURNING department_id`,
    [`${emailPrefix}-department`]
  );
  departmentId = department.rows[0].department_id;

  server = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: String(port),
      COMPANY_CODE: companyCode,
      ADMIN_INVITE_CODE: adminInviteCode,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer();
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  if (emails.length > 0) {
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [emails]);
  }
  if (departmentId) {
    await pool.query('DELETE FROM api_keys WHERE department_id = $1', [departmentId]);
    await pool.query('DELETE FROM departments WHERE department_id = $1', [departmentId]);
  }
  await pool.end();
});

test('signup enforces invite codes and creates employee/admin accounts correctly', async () => {
  const healthResponse = await fetch(`${baseUrl}/healthz`);
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(await healthResponse.json(), { ok: true });

  const employeeEmail = `${emailPrefix}-employee@example.com`;
  emails.push(employeeEmail);
  const employee = await signup({
    name: 'Test Employee',
    email: employeeEmail,
    password: 'secret12',
    role: 'employee',
    companyCode,
    departmentId,
  });
  assert.equal(employee.status, 201);
  assert.equal(employee.body.user.role, 'member');
  assert.equal(employee.body.user.departmentId, departmentId);
  assert.match(employee.body.rawKey, /^sk-live-[a-f0-9]{40}$/);
  const employeeToken = employee.body.token;

  const keyHash = crypto.createHash('sha256').update(employee.body.rawKey).digest('hex');
  const key = await pool.query(
    'SELECT key_id FROM api_keys WHERE department_id = $1 AND key_hash = $2',
    [departmentId, keyHash]
  );
  assert.equal(key.rowCount, 1);

  const memberOverview = await request('/api/v1/overview', { token: employeeToken });
  assert.equal(memberOverview.status, 200);
  assert.deepEqual(memberOverview.body.departments.map(row => row.department_id), [departmentId]);
  const memberDepartments = await request('/api/v1/departments', { token: employeeToken });
  assert.equal(memberDepartments.status, 200);
  assert.deepEqual(memberDepartments.body.departments.map(row => row.department_id), [departmentId]);
  assert.deepEqual(memberDepartments.body.departments[0].keys, []);

  const defaultRoleEmail = `${emailPrefix}-default-role@example.com`;
  emails.push(defaultRoleEmail);
  const defaultRole = await signup({
    name: 'Default Role',
    email: defaultRoleEmail,
    password: 'secret12',
    companyCode,
    departmentId,
  });
  assert.equal(defaultRole.status, 201);
  assert.equal(defaultRole.body.user.role, 'member');

  const adminEmail = `${emailPrefix}-admin@example.com`;
  emails.push(adminEmail);
  const admin = await signup({
    name: 'Test Admin',
    email: adminEmail,
    password: 'secret12',
    role: 'admin',
    companyCode: adminInviteCode,
  });
  assert.equal(admin.status, 201);
  assert.equal(admin.body.user.role, 'System Admin');
  assert.equal(admin.body.user.departmentId, null);
  assert.equal(admin.body.rawKey, null);
  assert.equal(admin.body.departmentName, null);
  const adminToken = admin.body.token;

  assert.equal((await request('/api/v1/settings')).status, 401);
  assert.equal((await request('/api/v1/settings', { token: employeeToken })).status, 403);
  assert.equal((await request('/api/v1/departments', {
    token: employeeToken,
    method: 'POST',
    body: { name: `${emailPrefix}-unauthorized`, monthlyTokenBudget: 10, monthlyCostLimit: 10 },
  })).status, 403);
  const memberKey = await request(`/api/v1/departments/${departmentId}/keys`, {
    token: employeeToken,
    method: 'POST',
    body: { tier: 'standard', label: 'Self-service test key' },
  });
  assert.equal(memberKey.status, 201);
  assert.match(memberKey.body.rawKey, /^sk-live-[a-f0-9]{40}$/);

  const savedSettings = await request('/api/v1/settings', { token: adminToken });
  assert.equal(savedSettings.status, 200);
  assert.equal(savedSettings.body.warningThresholdPct, 80);
  const changedSettings = {
    warningThresholdPct: 90,
    rateLimits: savedSettings.body.rateLimits.map(limit => ({
      ...limit,
      maxRequestsPerWindow: limit.maxRequestsPerWindow + 1,
    })),
  };
  const updateSettings = await request('/api/v1/settings', {
    token: adminToken,
    method: 'PATCH',
    body: changedSettings,
  });
  assert.equal(updateSettings.status, 200);
  assert.equal(updateSettings.body.warningThresholdPct, 90);
  assert.equal((await request('/api/v1/settings', { token: adminToken })).body.warningThresholdPct, 90);
  assert.equal((await request('/api/v1/alerts', { token: adminToken })).body.alerts.length, 1);
  const updatedOverview = await request('/api/v1/overview', { token: adminToken });
  assert.equal(updatedOverview.body.warningThresholdPct, 90);
  assert.equal(updatedOverview.body.departments.filter(row => row.over_threshold).length, 1);
  const restoreSettings = await request('/api/v1/settings', {
    token: adminToken,
    method: 'PATCH',
    body: savedSettings.body,
  });
  assert.equal(restoreSettings.status, 200);

  const invalidCodeEmail = `${emailPrefix}-invalid@example.com`;
  const invalidCode = await signup({
    name: 'Invalid Code',
    email: invalidCodeEmail,
    password: 'secret12',
    role: 'employee',
    companyCode: 'wrong-code',
    departmentId,
  });
  assert.equal(invalidCode.status, 403);
  const invalidUser = await pool.query('SELECT 1 FROM users WHERE email = $1', [invalidCodeEmail]);
  assert.equal(invalidUser.rowCount, 0);

  const invalidRole = await signup({
    name: 'Invalid Role',
    email: `${emailPrefix}-invalid-role@example.com`,
    password: 'secret12',
    role: 'System Admin',
    companyCode: adminInviteCode,
  });
  assert.equal(invalidRole.status, 400);
});
