// Benchmark supporting the report's "small before/after timing
// comparison" requirement: a naive per-request COUNT(*) rate check
// against api_request_logs, vs. the in-memory sliding window.
//
// This is intentionally simple (no formal load-test harness) -- the
// point is to produce one honest table for the report, not a
// publishable benchmark suite.
require('dotenv').config();
const pool = require('../src/config/db');
const SlidingWindowLimiter = require('../src/lib/slidingWindow');

const ITERATIONS = 2000;

async function naiveCountCheck(keyId, windowSeconds, maxRequests) {
  const { rows } = await pool.query(
    `SELECT COUNT(*) FROM api_request_logs
      WHERE key_id = $1 AND created_at > now() - ($2 || ' seconds')::interval`,
    [keyId, windowSeconds]
  );
  return Number(rows[0].count) < maxRequests;
}

async function run() {
  const { rows } = await pool.query('SELECT key_id FROM api_keys LIMIT 1');
  if (rows.length === 0) {
    console.error('No api_keys found -- run `npm run seed` first.');
    process.exit(1);
  }
  const keyId = rows[0].key_id;

  console.log(`Benchmarking ${ITERATIONS} rate-check calls for key_id=${keyId}\n`);

  // --- naive approach: one query per check ---
  const naiveStart = process.hrtime.bigint();
  for (let i = 0; i < ITERATIONS; i++) {
    await naiveCountCheck(keyId, 60, 60);
  }
  const naiveEnd = process.hrtime.bigint();
  const naiveTotalMs = Number(naiveEnd - naiveStart) / 1e6;

  // --- in-memory sliding window ---
  const limiter = new SlidingWindowLimiter(60, 60);
  const memStart = process.hrtime.bigint();
  for (let i = 0; i < ITERATIONS; i++) {
    limiter.check(keyId);
  }
  const memEnd = process.hrtime.bigint();
  const memTotalMs = Number(memEnd - memStart) / 1e6;

  console.log('--- Results ---');
  console.log(`Naive COUNT(*) per check:   total ${naiveTotalMs.toFixed(2)} ms  |  avg ${(naiveTotalMs / ITERATIONS).toFixed(4)} ms/check`);
  console.log(`In-memory sliding window:   total ${memTotalMs.toFixed(2)} ms  |  avg ${(memTotalMs / ITERATIONS).toFixed(4)} ms/check`);
  console.log(`\nSpeedup: ~${(naiveTotalMs / memTotalMs).toFixed(0)}x`);
  console.log('\nCopy this table into the report\'s "Methodology / Sliding Window" section.');

  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
