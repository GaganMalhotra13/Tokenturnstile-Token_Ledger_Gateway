const crypto = require('crypto');
const pool = require('../config/db');
const { estimateCost, simulateActualUsage } = require('../lib/costEstimator');

/**
 * Handles one incoming request end to end:
 *   1. (caller has already run the sliding-window check)
 *   2. Open a transaction, lock the department row (FOR UPDATE)
 *   3. Estimate cost, INSERT a 'reserve' ledger row
 *      -> trg_enforce_budget fires here: if the reservation would
 *         exceed the budget, the INSERT raises and we catch it below.
 *   4. Simulate the LLM call
 *   5. Insert a 'reconcile' ledger row correcting estimate -> actual
 *   6. Commit. Log the outcome to api_request_logs (allowed/blocked_*).
 *
 * FR-7 note on reconciliation: if actual usage comes in higher than the
 * estimate and that would itself breach the limit, we do NOT roll back
 * a request that has already been "sent" to the (mocked) provider --
 * that cost is real and sunk. Instead the reconcile entry is flagged
 * and the department's next request will find current_spend already
 * over the line and be blocked by trg_enforce_budget. This is a
 * deliberate policy choice, documented for the report: block ahead,
 * never retroactively "unspend" what was already used.
 */
async function handleRequest({ keyRow, promptLength }) {
  const requestId = crypto.randomUUID();
  const { estimatedTokens, estimatedCost } = estimateCost(promptLength);
  const startedAt = Date.now();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Take the department's row lock up front: concurrent requests for the
    // same department queue here until we commit or roll back.
    //
    // Measured, not assumed (40 simultaneous requests, budget for 20; run
    // `npm run lock-experiment`): the BEFORE INSERT trigger takes this same
    // lock itself, so correctness does NOT depend on this line -- removing
    // it alone still admitted exactly 20. Removing BOTH locks admitted ~38.
    // It is kept as an explicit statement of intent, and so this transaction
    // does not rely on a trigger's internals to be race-free.
    await client.query('SELECT * FROM departments WHERE department_id = $1 FOR UPDATE', [
      keyRow.department_id,
    ]);

    let reserveOutcome;
    try {
      await client.query(
        `INSERT INTO token_ledger (key_id, department_id, request_id, tokens_used, cost, entry_type)
         VALUES ($1, $2, $3, $4, $5, 'reserve')`,
        [keyRow.key_id, keyRow.department_id, requestId, estimatedTokens, estimatedCost]
      );
      reserveOutcome = 'ok';
    } catch (err) {
      // trg_enforce_budget raised -- budget would be exceeded.
      if (err.code === 'P0001' || err.code === 'P0002') {
        reserveOutcome = 'blocked_budget';
      } else {
        throw err;
      }
    }

    if (reserveOutcome === 'blocked_budget') {
      await client.query('ROLLBACK');
      await logRequest({
        keyId: keyRow.key_id,
        departmentId: keyRow.department_id,
        status: 'blocked_budget',
        tokensEstimated: estimatedTokens,
        tokensActual: null,
        latencyMs: Date.now() - startedAt,
      });
      return { allowed: false, reason: 'budget_exceeded', requestId };
    }

    // --- simulate the LLM call (no real network call is made) ---
    const { actualTokens, actualCost } = simulateActualUsage(estimatedTokens);
    const tokenDelta = actualTokens - estimatedTokens;
    const costDelta = actualCost - estimatedCost;

    // Reconciliation entry. Uses entry_type 'reconcile' so the trigger
    // does not re-run the budget check against the delta (see FR-7
    // note above and schema.sql's trigger definition).
    await client.query(
      `INSERT INTO token_ledger (key_id, department_id, request_id, tokens_used, cost, entry_type)
       VALUES ($1, $2, $3, $4, $5, 'reconcile')`,
      [keyRow.key_id, keyRow.department_id, requestId, tokenDelta, costDelta]
    );

    // Fold the reconciliation delta into the running totals too, so
    // current_spend reflects actual, not just estimated, usage.
    await client.query(
      `UPDATE departments
          SET current_spend = current_spend + $1,
              current_tokens_used = current_tokens_used + $2
        WHERE department_id = $3`,
      [costDelta, tokenDelta, keyRow.department_id]
    );

    await client.query('COMMIT');

    await logRequest({
      keyId: keyRow.key_id,
      departmentId: keyRow.department_id,
      status: 'allowed',
      tokensEstimated: estimatedTokens,
      tokensActual: actualTokens,
      latencyMs: Date.now() - startedAt,
    });

    return {
      allowed: true,
      requestId,
      tokensEstimated: estimatedTokens,
      tokensActual: actualTokens,
      cost: estimatedCost + costDelta,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    await logRequest({
      keyId: keyRow.key_id,
      departmentId: keyRow.department_id,
      status: 'error',
      tokensEstimated: estimatedTokens,
      tokensActual: null,
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  } finally {
    client.release();
  }
}

async function logRequest({ keyId, departmentId, status, tokensEstimated, tokensActual, latencyMs }) {
  await pool.query(
    `INSERT INTO api_request_logs (key_id, department_id, status, tokens_estimated, tokens_actual, latency_ms)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [keyId, departmentId, status, tokensEstimated, tokensActual, latencyMs]
  );
}

module.exports = { handleRequest, logRequest };
