// What a Claude chat's context meter and usage show, from the lines Claude Code writes (its stream-json output
// and its session transcript share one shape). The context a chat fills is what its newest model call was
// sent: the input plus the cache it read and wrote. A turn's own total adds every call of the turn together,
// so it is only good for the usage totals. After a compaction the context is the compacted size.

import { anthropicCostUsd, claudeContextWindow } from './claude-models.mjs';

const KEYS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const usageOf = (raw) => Object.fromEntries(KEYS.map((key) => [key, count(raw?.[key])]));

export function createClaudeContext() {
  const calls = new Map(); // message id -> { model, usage }: streamed lines of one message share an id
  let last = null;
  let model = null;
  let anonymous = 0;

  function add(entry) {
    if (!entry || typeof entry !== 'object') return;
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      const meta = entry.compactMetadata || entry.compact_metadata || {};
      const post = meta.postTokens ?? meta.post_tokens;
      last = Number.isFinite(Number(post)) && post !== null ? { ...usageOf({}), input_tokens: Number(post) } : null; // unknown until the next call: better than the size from before the compaction
      return;
    }
    if (entry.type !== 'assistant' || entry.isSidechain || entry.parent_tool_use_id) return;
    const message = entry.message;
    if (!message?.usage || message.model === '<synthetic>') return;
    const usage = usageOf(message.usage);
    calls.set(message.id || entry.uuid || `call-${anonymous++}`, { model: message.model || model, usage });
    last = usage;
    model = message.model || model;
  }

  function snapshot() {
    if (!calls.size && !last) return null;
    const totals = {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cost_usd: 0,
      turns: calls.size,
    };
    for (const call of calls.values()) {
      for (const key of KEYS) totals[key] += call.usage[key];
      totals.cost_usd += anthropicCostUsd(call.model, call.usage);
    }
    const used = last ? last.input_tokens + last.cache_creation_input_tokens + last.cache_read_input_tokens : 0;
    let window = claudeContextWindow(model);
    // The model name does not say whether the 1M window is on; a chat past 200K must have it.
    if (used > window) window = Math.max(window, 1_000_000);
    return {
      provider: 'claude',
      model,
      context_window: window,
      last: last ? { ...last } : null,
      totals,
      cost_usd: totals.cost_usd,
      last_cost_usd: 0,
      cost_kind: 'estimate',
    };
  }

  return { add, snapshot };
}
