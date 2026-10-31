const express = require('express');
const router = express.Router();
const { authenticateAndRateLimit } = require('../middleware/rateLimiter');
const { handleRequest } = require('../services/gatewayService');

// POST /api/v1/chat/completions
// Body: { prompt: string }
// Header: x-api-key: <raw key>
router.post('/chat/completions', authenticateAndRateLimit, async (req, res) => {
  const prompt = (req.body && req.body.prompt) || '';
  try {
    const result = await handleRequest({ keyRow: req.keyRow, promptLength: prompt.length });
    if (!result.allowed) {
      return res.status(402).json({ error: result.reason, requestId: result.requestId });
    }
    return res.status(200).json({
      requestId: result.requestId,
      mockCompletion: `[simulated response to ${prompt.length}-char prompt]`,
      tokensEstimated: result.tokensEstimated,
      tokensActual: result.tokensActual,
      cost: Number(result.cost.toFixed(6)),
    });
  } catch (err) {
    console.error('Gateway error:', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

module.exports = router;
