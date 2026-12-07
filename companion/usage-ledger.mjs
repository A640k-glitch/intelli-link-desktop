// Totals token use for the last 7 and 30 days. Cost is an API-price estimate
// for the entries with a known price; `priced` says whether that was all of them.
const DAY = 86_400_000;

function tokensIn(usage = {}) {
  return ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
    .reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);
}

export function summarizeUsage(entries, now = Date.now(), price = () => null) {
  const windows = { week: now - 7 * DAY, month: now - 30 * DAY };
  const result = {};
  for (const [name, since] of Object.entries(windows)) {
    let tokens = 0, cost = 0, priced = true, any = false, anyPriced = false;
    for (const entry of entries) {
      if (!(entry.at >= since && entry.at <= now)) continue;
      any = true;
      tokens += tokensIn(entry.usage);
      const value = price(entry.model, entry.usage, entry);
      if (value == null) priced = false; else { cost += value; anyPriced = true; }
    }
    result[name] = { tokens, costUsd: anyPriced ? Math.round(cost * 100) / 100 : null, priced: any && priced };
  }
  return result;
}
