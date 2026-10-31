// Sliding-window log rate limiter.
//
// Deliberately kept in-memory (Map<keyId, timestamps[]>) rather than in
// Postgres. This is the one hand-built piece of the project, and the
// point of building it by hand is to make the comparison in
// scripts/benchmarkRateCheck.js meaningful: a hot-path check that runs
// on every single request should not cost a round trip + COUNT(*) scan
// when an array eviction does the same job in microseconds.
//
// Trade-off, stated openly (see PRD Section 10): this state is lost on
// process restart and does not survive multi-instance deployment. For
// a single-instance student project this is an accepted limitation,
// not an oversight -- persisting it (Redis, or a Postgres unlogged
// table) is documented as future work.

class SlidingWindowLimiter {
  /**
   * @param {number} maxRequests - allowed requests per window
   * @param {number} windowSeconds - window length in seconds
   */
  constructor(maxRequests, windowSeconds) {
    this.maxRequests = maxRequests;
    this.windowMs = windowSeconds * 1000;
    this.log = new Map(); // keyId -> array of timestamps (ms), oldest first
  }

  /**
   * Checks whether a request for `keyId` is allowed right now.
   * If allowed, the timestamp is recorded as part of the check
   * (check-and-record is atomic within the single Node event loop tick,
   * since JS is single-threaded and this does no I/O).
   *
   * @returns {{ allowed: boolean, remaining: number, retryAfterMs: number }}
   */
  check(keyId, now = Date.now()) {
    const windowStart = now - this.windowMs;
    let timestamps = this.log.get(keyId);

    if (!timestamps) {
      timestamps = [];
      this.log.set(keyId, timestamps);
    }

    // Evict anything older than the window. Amortized O(1) per call
    // since each timestamp is shifted out at most once over its life.
    let evictCount = 0;
    while (evictCount < timestamps.length && timestamps[evictCount] <= windowStart) {
      evictCount++;
    }
    if (evictCount > 0) {
      timestamps.splice(0, evictCount);
    }

    if (timestamps.length >= this.maxRequests) {
      const retryAfterMs = timestamps[0] + this.windowMs - now;
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(retryAfterMs, 0) };
    }

    timestamps.push(now);
    return { allowed: true, remaining: this.maxRequests - timestamps.length, retryAfterMs: 0 };
  }

  /** Number of currently tracked keys -- useful for a diagnostics endpoint. */
  trackedKeyCount() {
    return this.log.size;
  }
}

module.exports = SlidingWindowLimiter;
