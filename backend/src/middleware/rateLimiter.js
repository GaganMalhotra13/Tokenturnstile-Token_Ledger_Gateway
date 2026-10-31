const crypto = require('crypto');
const pool = require('../config/db');
const SlidingWindowLimiter = require('../lib/slidingWindow');

// One limiter instance per tier, since window/max requests differ by
// tier (FR-1). Config is loaded at boot and updated in place by the
// admin policy API.
const limitersByTier = new Map();

function updateTierLimiters(rows) {
  const configuredTiers = new Set();
  for (const row of rows) {
    configuredTiers.add(row.tier);
    const limiter = limitersByTier.get(row.tier);
    if (limiter) {
      limiter.maxRequests = Number(row.max_requests_per_window);
      limiter.windowMs = Number(row.window_seconds) * 1000;
    } else {
      limitersByTier.set(row.tier, new SlidingWindowLimiter(
        Number(row.max_requests_per_window),
        Number(row.window_seconds)
      ));
    }
  }
  for (const tier of limitersByTier.keys()) {
    if (!configuredTiers.has(tier)) limitersByTier.delete(tier);
  }
}

async function loadTierLimiters() {
  const { rows } = await pool.query('SELECT tier, max_requests_per_window, window_seconds FROM rate_limit_config');
  updateTierLimiters(rows);
  console.log(`Loaded rate limit tiers: ${[...limitersByTier.keys()].join(', ')}`);
}

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

/**
 * Express middleware: resolves the API key from the `x-api-key` header,
 * looks up its department/tier, and runs the FR-1/FR-2 sliding window
 * check before allowing the request through to the transactional
 * budget check in gatewayService.
 */
async function authenticateAndRateLimit(req, res, next) {
  const rawKey = req.header('x-api-key');
  if (!rawKey) {
    return res.status(401).json({ error: 'missing_api_key' });
  }

  const keyHash = hashKey(rawKey);
  const { rows } = await pool.query(
    `SELECT k.key_id, k.department_id, k.tier, k.revoked, d.name AS department_name
       FROM api_keys k JOIN departments d ON d.department_id = k.department_id
      WHERE k.key_hash = $1`,
    [keyHash]
  );

  if (rows.length === 0 || rows[0].revoked) {
    return res.status(401).json({ error: 'invalid_or_revoked_key' });
  }

  const keyRow = rows[0];
  const limiter = limitersByTier.get(keyRow.tier);
  const result = limiter.check(keyRow.key_id);

  if (!result.allowed) {
    const { handleRequest, logRequest } = require('../services/gatewayService');
    await logRequest({
      keyId: keyRow.key_id,
      departmentId: keyRow.department_id,
      status: 'blocked_rate',
      tokensEstimated: null,
      tokensActual: null,
      latencyMs: 0,
    });
    res.set('Retry-After', Math.ceil(result.retryAfterMs / 1000).toString());
    return res.status(429).json({ error: 'rate_limit_exceeded', retryAfterMs: result.retryAfterMs });
  }

  req.keyRow = keyRow;
  next();
}

module.exports = { authenticateAndRateLimit, loadTierLimiters, updateTierLimiters, hashKey };
