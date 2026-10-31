// FR: "Concurrency test: fire simultaneous requests at a near-exhausted
// budget -> prove exactly the correct number are admitted."
//
// This talks to the database directly (bypassing HTTP + the sliding
// window) so it isolates exactly the property under test: does
// SELECT ... FOR UPDATE + the BEFORE INSERT trigger correctly admit
// only as many concurrent reservations as the remaining budget allows,
// with zero over-admits and zero lost/double-counted ledger rows.
//
// Usage: node scripts/concurrencyTest.js [concurrentRequests] [costPerRequest]
require('dotenv').config();
const crypto = require('crypto');
const pool = require('../src/config/db');

const CONCURRENT_REQUESTS = Number(process.argv[2]) || 30;
const COST_PER_REQUEST = Number(process.argv[3]) || 1.0;

async function reserve(departmentId, keyId, cost) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT * FROM departments WHERE department_id = $1 FOR UPDATE', [departmentId]);
    await client.query(
      `INSERT INTO token_ledger (key_id, department_id, request_id, tokens_used, cost, entry_type)
       VALUES ($1, $2, $3, $4, $5, 'reserve')`,
      [keyId, departmentId, crypto.randomUUID(), Math.round(cost * 1000), cost]
    );
    await client.query('COMMIT');
    return { admitted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === 'P0001' || err.code === 'P0002') {
      return { admitted: false, reason: 'budget_exceeded' };
    }
    return { admitted: false, reason: 'error', error: err.message };
  } finally {
    client.release();
  }
}

async function run() {
  console.log(`Concurrency test: ${CONCURRENT_REQUESTS} simultaneous requests @ cost ${COST_PER_REQUEST} each\n`);

  // Set up an isolated test department with a known, tight budget so
  // the expected admit count is computable in advance.
  const testClient = await pool.connect();
  const remainingBudget = COST_PER_REQUEST * Math.floor(CONCURRENT_REQUESTS / 2) + COST_PER_REQUEST * 0.5;
  const deptRes = await testClient.query(
    `INSERT INTO departments (name, monthly_token_budget, monthly_cost_limit, current_spend)
     VALUES ($1, $2, $3, 0) RETURNING department_id`,
    [`concurrency-test-${Date.now()}`, 1_000_000, remainingBudget]
  );
  const departmentId = deptRes.rows[0].department_id;
  const keyRes = await testClient.query(
    `INSERT INTO api_keys (department_id, key_hash, label, tier)
     VALUES ($1, $2, 'concurrency-test-key', 'enterprise') RETURNING key_id`,
    [departmentId, crypto.randomBytes(16).toString('hex')]
  );
  const keyId = keyRes.rows[0].key_id;
  testClient.release();

  const expectedAdmits = Math.floor(remainingBudget / COST_PER_REQUEST);
  console.log(`Department budget: ${remainingBudget.toFixed(4)}  =>  expected admits: ${expectedAdmits}\n`);

  const promises = [];
  for (let i = 0; i < CONCURRENT_REQUESTS; i++) {
    promises.push(reserve(departmentId, keyId, COST_PER_REQUEST));
  }

  const results = await Promise.all(promises);
  const admitted = results.filter((r) => r.admitted).length;
  const blocked = results.filter((r) => !r.admitted && r.reason === 'budget_exceeded').length;
  const errored = results.filter((r) => !r.admitted && r.reason === 'error').length;

  const verifyClient = await pool.connect();
  const finalDept = await verifyClient.query('SELECT current_spend FROM departments WHERE department_id = $1', [
    departmentId,
  ]);
  const ledgerCount = await verifyClient.query(
    `SELECT COUNT(*) FROM token_ledger WHERE department_id = $1 AND entry_type = 'reserve'`,
    [departmentId]
  );
  verifyClient.release();

  console.log('--- Results ---');
  console.log(`Admitted:  ${admitted}`);
  console.log(`Blocked:   ${blocked}  (budget_exceeded)`);
  console.log(`Errored:   ${errored}`);
  console.log(`Expected admits: ${expectedAdmits}`);
  console.log(`Ledger 'reserve' rows written: ${ledgerCount.rows[0].count}`);
  console.log(`Final current_spend: ${finalDept.rows[0].current_spend}`);
  console.log(
    `\n${admitted === expectedAdmits && Number(ledgerCount.rows[0].count) === admitted ? 'PASS' : 'FAIL'}: ` +
      `admitted count matches expected, and ledger row count matches admitted count (no lost/duplicate writes).`
  );

  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
