// How much of the context window a chat fills: what its newest model call was sent. Codex reports the
// call as input_tokens, except right after a compaction when it reports input 0 and the compacted size
// as total_tokens. The sum over the whole chat is never a context size.
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export function lastCallContext(last) {
  const input = num(last?.input_tokens ?? last?.inputTokens ?? last?.tokens_in ?? last?.input);
  return input > 0 ? input : num(last?.total_tokens ?? last?.totalTokens);
}

// Claude's usage has `last` (the newest call) and `totals`; Codex and OpenCode have last_token_usage and
// total_token_usage. Both carry a "last", so the shape of the whole object says which it is.
export function isClaudeUsage(raw) {
  return (
    Boolean(raw) &&
    (raw.provider === 'claude' || (Boolean(raw.totals) && !raw.total_token_usage && !raw.totalTokenUsage))
  );
}
