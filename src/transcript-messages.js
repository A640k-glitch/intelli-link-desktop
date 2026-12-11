// Chat transcript messages: turn a companion payload into display rows, and work out
// which agent's logo each row wears.

function textOf(message) {
  const content = message?.text ?? message?.content ?? message?.message ?? message?.output ?? '';
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || part?.content || ''))
      .join('\n')
      .trim();
  }
  if (content && typeof content === 'object') return content.text || content.value || '';
  return String(content || '').trim();
}

export function normalizeMessages(payload) {
  const arr = Array.isArray(payload) ? payload : payload?.messages || payload?.data?.messages || payload?.data || [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => {
      const text = textOf(item);
      const originalRole = String(item?.role || item?.author || item?.type || 'agent').toLowerCase();
      const instructionOutput =
        /^(system|developer|instruction)$/i.test(originalRole) ||
        /^(?:#{1,3}\s*)?(?:AGENTS\.md|CLAUDE\.md|GEMINI\.md|[^\n]{1,180}\.md)\s+instructions?(?:\s+for\b|\s*(?:\r?\n|$))/i.test(
          text.trim(),
        );
      const declaredOutputType = String(item?.outputType || item?.kind || '').toLowerCase();
      const toolOutput =
        /^(?:tool|tool_call|tool_output|function_call|command|activity|exec_command)$/.test(declaredOutputType) ||
        /^(?:tool|command|activity|function_call|exec_command)$/i.test(originalRole) ||
        /^(?:tool call|tool output|calling tool|running command)\s*:/i.test(text.trim());
      const outputType = instructionOutput ? 'instruction' : toolOutput ? 'tool' : declaredOutputType;
      return {
        id: item?.id || '',
        role: instructionOutput ? 'instruction' : toolOutput ? 'tool' : originalRole,
        outputType,
        text,
        reasoning: typeof item?.reasoning === 'string' ? item.reasoning : '',
        reasoningTotal: Number.isSafeInteger(item?.reasoningTotal) ? item.reasoningTotal : 0,
        at: item?.timestamp || item?.at || item?.time || null,
        attachments: Array.isArray(item?.attachments) ? item.attachments : [],
        skills: Array.isArray(item?.skills) ? item.skills : [],
        completedAt: item?.completedAt || null,
        outputOffset: Number.isSafeInteger(item?.outputOffset) ? item.outputOffset : null,
        provider: typeof item?.provider === 'string' ? item.provider.toLowerCase() : '',
        model: typeof item?.model === 'string' ? item.model : '',
        command: item?.command || '',
        output: item?.output || '',
        status: item?.status || '',
        exitCode: item?.exitCode,
      };
    })
    .filter((m) => m.text || m.reasoning || m.attachments.length);
}

// Only names a provider when the model id says so; an unknown model says nothing.
function providerOfModel(model) {
  const value = String(model || '').toLowerCase();
  if (value.startsWith('opencode')) return 'opencode';
  if (value.startsWith('claude') || value.startsWith('anthropic/')) return 'claude';
  if (value.startsWith('openai') || value.startsWith('gpt') || value.startsWith('codex')) return 'codex';
  return '';
}

function ownProvider(message) {
  return (
    String(message?.provider || message?.raw?.provider || '').toLowerCase() ||
    providerOfModel(message?.model || message?.raw?.model)
  );
}

const isPrompt = (message) => /user|human/.test(message?.role);

// The row's own provider or model; a prompt takes the reply that answered it; then the
// provider of the chat the transcript belongs to. '' when none is known.
export function messageProvider(message, index, messages, chatProvider = '') {
  const own = ownProvider(message);
  if (own) return own;
  if (isPrompt(message) && Array.isArray(messages) && index >= 0) {
    for (let i = index + 1; i < messages.length && !isPrompt(messages[i]); i++) {
      const next = ownProvider(messages[i]);
      if (next) return next;
    }
  }
  return String(chatProvider || '').toLowerCase();
}
