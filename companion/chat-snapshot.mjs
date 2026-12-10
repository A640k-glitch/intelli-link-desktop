// What a chat snapshot sends to the app. Reasoning traces were most of a long chat's bytes (about 500 KB of 600 KB
// in one real session) and are only read when someone opens "Thought process", so old, long ones are cut to a
// preview here and the full text is fetched on demand (GET /chat/reasoning).
export const REASONING_PREVIEW = 1500;
export const REASONING_KEEP_FULL = 2;

export function trimReasoning(messages, { keepFull = REASONING_KEEP_FULL, max = REASONING_PREVIEW } = {}) {
  const cutoff = messages.length - keepFull;
  return messages.map((message, index) => {
    const text = message?.reasoning;
    if (index >= cutoff || typeof text !== 'string' || text.length <= max) return message;
    return { ...message, reasoning: text.slice(0, max), reasoningTotal: text.length };
  });
}

export function reasoningOf(messages, id) {
  if (!Array.isArray(messages) || !id) return '';
  const found = messages.find((message) => message?.id === id);
  return typeof found?.reasoning === 'string' ? found.reasoning : '';
}
