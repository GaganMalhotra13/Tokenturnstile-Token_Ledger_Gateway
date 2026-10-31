const express = require('express');
const router = express.Router();
const { emitter } = require('../realtime/pgListener');

/**
 * GET /api/v1/stream
 * Opens a Server-Sent Events connection. Every request logged anywhere
 * in the system (allowed or blocked) is pushed here the instant its
 * INSERT commits in Postgres — via trg_notify_gateway_event ->
 * pg_notify -> the dedicated LISTEN connection -> this emitter.
 * No polling interval exists anywhere in this path.
 */
router.get('/stream', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  const onEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  emitter.on('event', onEvent);

  // Keep-alive ping so proxies/browsers don't time out an idle SSE connection.
  const keepAlive = setInterval(() => {
    res.write(':keep-alive\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    emitter.off('event', onEvent);
  });
});

module.exports = router;
