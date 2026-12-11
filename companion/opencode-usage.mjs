// What an OpenCode chat's usage and context meter show. OpenCode reports tokens per assistant reply; the
// context a chat fills is what its latest reply was sent (input plus cache reads and writes), not the sum
// over every reply. The totals add the replies up, so they cover only the messages that were read.

const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Tokens of one reply, however OpenCode nests them.
export function replyTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  const input = count(tokens.input);
  const output = count(tokens.output);
  const reasoning = count(tokens.reasoning);
  const cacheRead = count(tokens.cache?.read);
  const cacheWrite = count(tokens.cache?.write);
  if (!(input || output || reasoning || cacheRead || cacheWrite)) return null;
  return { input, output, reasoning, cacheRead, cacheWrite, summary: tokens.summary === true };
}

// `replies` is oldest first. With `complete` false only the newest messages were read, so the totals of
// `previous` are kept and just the context is refreshed. Returns null when there is nothing to report.
export function openCodeUsage(replies, contextWindow, { complete = true, previous = null } = {}) {
  const list = replies.map(replyTokens).filter(Boolean);
  const last = list.at(-1);
  if (!last) return previous;
  // A compaction's summary reply is sent the whole old context; it says nothing about the new one.
  const contextUsed = last.summary ? 0 : last.input + last.cacheRead + last.cacheWrite;
  let totals = previous?.total_token_usage;
  if (complete || !totals) {
    const sum = (key) => list.reduce((all, reply) => all + reply[key], 0);
    totals = {
      input_tokens: sum('input'),
      output_tokens: sum('output'),
      reasoning_output_tokens: sum('reasoning'),
      cached_input_tokens: sum('cacheRead'),
    };
    totals.total_tokens = totals.input_tokens + totals.output_tokens + totals.cached_input_tokens;
  }
  return {
    total_token_usage: totals,
    last_token_usage: { input_tokens: contextUsed, output_tokens: last.output },
    context_window: contextWindow,
    model_context_window: contextWindow,
  };
}
