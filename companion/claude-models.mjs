// Claude model catalog, API model ids, pricing, context windows and usage totals (pure functions).
// Moved out of companion.mjs; formatting differs and two tiny lint-driven rewrites (see commit history).

// Each model carries its reasoning levels and context window in the same shape
// Codex reports, so the composer shows them the same way for every provider.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Preserve provider IDs, including future model families. CLI aliases are resolved by Claude.
function claudeModelArg(model) {
  const id = String(model || '')
    .trim()
    .toLowerCase()
    .replace(/^anthropic\//, '');
  if (!/^(?:claude-[a-z0-9][a-z0-9.-]{0,72}|opus|sonnet|haiku|fable)(?:\[1m\])?$/.test(id))
    throw Error('Choose a Claude model from the list.');
  return id;
}

function claudeApiModel(model) {
  const id = claudeModelArg(model);
  if (!/^claude-[a-z0-9][a-z0-9.-]*$/.test(id)) throw Error('Choose a Claude model with a full API ID.');
  return id;
}

// USD per million tokens. Source: platform.claude.com pricing (Nov 2026).
// cacheWrite is the 5-minute cache rate; cacheRead is a cache hit/refresh.
const CLAUDE_PRICING = [
  { match: 'claude-opus-5-5', input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  { match: 'claude-opus-5', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-8', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-7', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-6', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-5', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-1', input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  { match: 'claude-opus-4', input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  { match: 'claude-sonnet-5-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  { match: 'claude-sonnet-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  { match: 'claude-sonnet-4-6', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  { match: 'claude-sonnet-4-5', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  { match: 'claude-sonnet-4', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  {
    match: 'claude-haiku-5-5',
    input: 0.1,
    output: 0.5,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    longInput: 0.5,
    longOutput: 2.5,
    longCacheWrite: 0.625,
    longCacheRead: 0.05,
  },
  { match: 'claude-haiku-4-5', input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  { match: 'claude-fable-5-2', input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2 },
  { match: 'claude-mythos-5-2', input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2 },
  { match: 'claude-fable-5-1', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  { match: 'claude-mythos-5-1', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  { match: 'claude-fable-5', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 },
  { match: 'claude-mythos-5', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 },
];

function claudePricing(model) {
  const id = String(model || '').toLowerCase();
  return CLAUDE_PRICING.find((entry) => id === entry.match || id.startsWith(entry.match + '-'));
}

function claudeContextWindow(model) {
  const id = String(model || '').toLowerCase();
  if (id.startsWith('claude-opus-5-5') || id.startsWith('claude-sonnet-5-5') || id.startsWith('claude-haiku-5-5'))
    return 1_000_000;
  if (id.startsWith('claude-fable') || id.startsWith('claude-mythos')) return 1_000_000;
  if (
    id.startsWith('claude-opus-5') ||
    id.startsWith('claude-opus-4-8') ||
    id.startsWith('claude-opus-4-7') ||
    id.startsWith('claude-opus-4-6')
  )
    return 1_000_000;
  if (id.startsWith('claude-sonnet-5') || id.startsWith('claude-sonnet-4-6')) return 1_000_000;
  return 200_000;
}

function anthropicCostUsd(model, usage = {}) {
  const pricing = claudePricing(model);
  if (!pricing) return null;
  const input = Number(usage.input_tokens || 0);
  const output = Number(usage.output_tokens || 0);
  const cacheWrite = Number(usage.cache_creation_input_tokens || 0);
  const cacheRead = Number(usage.cache_read_input_tokens || 0);
  const promptTokens = input + cacheWrite + cacheRead;
  const long = pricing.longInput && promptTokens > 100_000;
  const inputRate = long ? pricing.longInput : pricing.input;
  const outputRate = long ? pricing.longOutput : pricing.output;
  const writeRate = long ? pricing.longCacheWrite : pricing.cacheWrite;
  const readRate = long ? pricing.longCacheRead : pricing.cacheRead;
  return (input * inputRate + output * outputRate + cacheWrite * writeRate + cacheRead * readRate) / 1_000_000;
}

function claudeUsageTotals(previous, turn, turnCost) {
  const base = previous?.totals
    ? previous.totals
    : {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        cost_usd: 0,
        turns: 0,
      };
  return {
    input_tokens: base.input_tokens + Number(turn.input_tokens || 0),
    output_tokens: base.output_tokens + Number(turn.output_tokens || 0),
    cache_creation_input_tokens: base.cache_creation_input_tokens + Number(turn.cache_creation_input_tokens || 0),
    cache_read_input_tokens: base.cache_read_input_tokens + Number(turn.cache_read_input_tokens || 0),
    cost_usd: base.cost_usd + Number(turnCost || 0),
    turns: base.turns + 1,
  };
}

function claudeUsageSnapshot(model, turn, previous, options = {}) {
  const modelId = model || 'claude-sonnet-5-5';
  const turnCost = options.turnCost ?? anthropicCostUsd(modelId, turn);
  const totals = claudeUsageTotals(previous, turn, turnCost);
  return {
    provider: 'claude',
    model: modelId,
    context_window: claudeContextWindow(modelId),
    last: { ...turn },
    totals,
    cost_usd: turnCost == null ? null : totals.cost_usd,
    last_cost_usd: turnCost,
    cost_kind: options.costKind || 'api',
  };
}

function isClaudeModel(model) {
  const id = String(model || '').toLowerCase();
  return id.startsWith('claude') || id.startsWith('anthropic/') || ['opus', 'sonnet', 'haiku'].includes(id);
}

export {
  anthropicCostUsd,
  CLAUDE_EFFORTS,
  claudeApiModel,
  claudeContextWindow,
  claudeModelArg,
  claudeUsageSnapshot,
  isClaudeModel,
};
