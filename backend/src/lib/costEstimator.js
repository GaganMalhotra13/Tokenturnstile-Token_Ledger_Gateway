// Mock LLM cost estimator. No real API calls are made anywhere in this
// project (see PRD Section 2, Non-Goals) -- token counts and costs are
// simulated so the DBMS enforcement logic can be exercised and tested
// deterministically without depending on a live provider or incurring
// real cost.

const PRICE_PER_1K_TOKENS = 0.002; // flat mock rate, documented as simulated

function estimateCost(promptLength) {
  // Rough token estimate: ~4 chars per token, plus a fixed overhead for
  // system/response tokens -- intentionally simple, this is not meant
  // to model any real provider's tokenizer.
  const estimatedTokens = Math.ceil(promptLength / 4) + 50;
  const estimatedCost = (estimatedTokens / 1000) * PRICE_PER_1K_TOKENS;
  return { estimatedTokens, estimatedCost };
}

function simulateActualUsage(estimatedTokens) {
  // Actual usage varies +/-15% from the estimate, mimicking real-world
  // variance between an estimate and the provider's final token count.
  const variance = 1 + (Math.random() - 0.5) * 0.3;
  const actualTokens = Math.max(1, Math.round(estimatedTokens * variance));
  const actualCost = (actualTokens / 1000) * PRICE_PER_1K_TOKENS;
  return { actualTokens, actualCost };
}

module.exports = { estimateCost, simulateActualUsage, PRICE_PER_1K_TOKENS };
