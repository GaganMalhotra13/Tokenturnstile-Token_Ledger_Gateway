// Which of the two row locks actually protects the budget?
//   gateway lock  = SELECT ... FOR UPDATE in the application transaction
//   trigger lock  = the SELECT ... FOR UPDATE inside enforce_budget_before_insert()
// For each of four configurations this fires 40 simultaneous reservations
// at a department whose budget fits exactly 20, several times over, and
// reports how many were admitted. Correct = 20 every time.
//
// It TEMPORARILY REPLACES the trigger function to remove its lock, and
// puts the original back in a `finally` block. It also creates a few
// throwaway departments. Don't point it at data you care about.
require('dotenv').config();
const crypto = require('crypto');
const pool = require('../src/config/db');

const CONCURRENCY = 40;
const COST = 1.0;
const TRIALS = 5;
const EXPECTED = Math.floor((COST * Math.floor(CONCURRENCY / 2) + COST * 0.5) / COST); // 20

if (!process.argv.includes('--yes')) {
  console.error('This temporarily replaces the budget trigger function and creates test departments.');
  console.error('Re-run with --yes to proceed (or use: npm run lock-experiment).');
  process.exit(1);
}

async function reserve(departmentId, keyId, withGatewayLock) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (withGatewayLock) {
      await client.query('SELECT * FROM departments WHERE department_id = $1 FOR UPDATE', [departmentId]);
    }
    await client.query(
      `INSERT INTO token_ledger (key_id, department_id, request_id, tokens_used, cost, entry_type)
       VALUES ($1, $2, $3, $4, $5, 'reserve')`,
      [keyId, departmentId, crypto.randomUUID(), Math.round(COST * 1000), COST]
    );
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === 'P0001' || err.code === 'P0002') return false; // trigger refused: over budget
    throw err;
  } finally {
    client.release();
  }
}

async function oneTrial(withGatewayLock) {
  const budget = COST * Math.floor(CONCURRENCY / 2) + COST * 0.5;
  const dept = await pool.query(
    `INSERT INTO departments (name, monthly_token_budget, monthly_cost_limit, current_spend)
     VALUES ($1, 1000000, $2, 0) RETURNING department_id`,
    [`lock-exp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, budget]
  );
  const departmentId = dept.rows[0].department_id;
  const key = await pool.query(
    `INSERT INTO api_keys (department_id, key_hash, label, tier) VALUES ($1, $2, 'lock-exp', 'enterprise') RETURNING key_id`,
    [departmentId, crypto.randomBytes(16).toString('hex')]
  );
  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, () => reserve(departmentId, key.rows[0].key_id, withGatewayLock))
  );
  return results.filter(Boolean).length;
}

async function main() {
  const { rows } = await pool.query("SELECT pg_get_functiondef('enforce_budget_before_insert'::regproc) AS def");
  const originalDef = rows[0].def;
  const noLockDef = originalDef.replace(/FOR UPDATE;/, ';');
  if (noLockDef === originalDef) throw new Error("Could not find the trigger's FOR UPDATE; nothing to remove.");

  const configs = [
    { name: 'A. gateway lock + trigger lock (what ships)', trigger: originalDef, gateway: true },
    { name: 'B. trigger lock only',                          trigger: originalDef, gateway: false },
    { name: 'C. gateway lock only',                          trigger: noLockDef,   gateway: true },
    { name: 'D. neither lock',                               trigger: noLockDef,   gateway: false },
  ];

  console.log(`${CONCURRENCY} simultaneous reservations, budget fits ${EXPECTED}, ${TRIALS} trials each\n`);
  try {
    for (const c of configs) {
      await pool.query(c.trigger);
      const admitted = [];
      for (let i = 0; i < TRIALS; i++) admitted.push(await oneTrial(c.gateway));
      const correct = admitted.every((n) => n === EXPECTED);
      console.log(`${c.name.padEnd(46)} admitted: ${admitted.join(' ')}   ${correct ? 'correct' : 'OVERSPENT'}`);
    }
  } finally {
    await pool.query(originalDef); // always put the real trigger back
    console.log('\nOriginal trigger restored.');
  }
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());
