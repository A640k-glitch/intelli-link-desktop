// Merges live provider listings with the local SQLite cache so a provider
// refresh that returns a partial list never removes chats from the sidebar.
// The cache is the durable record; the provider list is the freshest view.

function providerOf(thread) {
  return String(thread?.provider || 'codex').toLowerCase();
}

function idsOf(thread) {
  return [thread?.id, thread?.threadId, thread?.sessionId]
    .filter(Boolean)
    .map(value => String(value));
}

function keyFor(provider, id) {
  return `${provider}:${id}`;
}

export function mergeThreadHistory(providerThreads, cachedRows) {
  const merged = [];
  const seen = new Set();

  const add = (thread, cached = false) => {
    if (!thread) return;
    const provider = providerOf(thread);
    const ids = idsOf(thread);
    if (!ids.length) return;
    if (ids.some(id => seen.has(keyFor(provider, id)))) return;
    for (const id of ids) seen.add(keyFor(provider, id));
    merged.push(cached ? { ...thread, cached: true } : thread);
  };

  for (const thread of Array.isArray(providerThreads) ? providerThreads : []) add(thread);

  for (const row of Array.isArray(cachedRows) ? cachedRows : []) {
    if (!row?.threadId || String(row.id || '').startsWith('draft:')) continue;
    const provider = providerOf(row);
    const chat = row.chat || {};
    add({
      id: row.threadId,
      sessionId: row.sessionId || (provider === 'claude' ? row.threadId : null),
      provider,
      name: row.name || chat.title || chat.name || `${provider} chat`,
      cwd: chat.cwd || '',
      model: chat.model || '',
      createdAt: row.createdAt || chat.createdAt || null,
      updatedAt: row.updatedAt || chat.updatedAt || null,
      workType: chat.workType || (chat.team ? 'team' : undefined),
      teamMembers: chat.team?.members || chat.teamMembers || [],
      agentNickname: chat.agentNickname || '',
      agentRole: chat.agentRole || '',
      localObservedState: row.state === 'working' ? 'active' : 'idle',
    }, true);
  }

  return merged;
}
export function displayUserText(text) {
  const trimmed = text.trim();
  if (/^# AGENTS\.md instructions(?: for [^\n]+)?\s+<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>\s*(?:<environment_context>[\s\S]*?<\/environment_context>)?$/i.test(trimmed)) return '';
  if (/^<(environment_context|environment_details|subagent_notification)>[\s\S]*<\/\1>$/.test(trimmed)) return '';
  // Intelli-Link's own team prompts read back from the provider's history:
  // show the short line the chat showed when they were sent.
  if (/^(?:You are the lead of an agent team\.|You are responsible for planning the team\.|Run this as an agent team inside this one parent conversation\.)/.test(trimmed)) {
    const goal = /^Shared goal: (.+)$/m.exec(trimmed)?.[1]?.trim();
    return goal ? `Agent team: ${goal}` : 'Agent team';
  }
  const reports = /^## Subagent reports, round (\d+) of \d+/.exec(trimmed);
  if (reports) return `Subagent reports, round ${reports[1]}`;
  if (/^# (?:Files mentioned by the user|Context from my IDE setup):/m.test(trimmed)) {
    const marker = /^## My request:\s*$/m.exec(trimmed);
    if (marker) return trimmed.slice(marker.index + marker[0].length).trim();
  }
  return trimmed;
}

export function openCodeUserText(row) {
  const info = row?.info || row?.message || row || {};
  if ((row?.type || info.type || info.role) !== 'user' || row.synthetic || info.synthetic) return null;
  const parts = row.parts || info.parts || row.content || info.content;
  if (Array.isArray(parts) && parts.some(part => part?.type === 'text' || typeof part === 'string')) {
    const text = parts.filter(part => typeof part === 'string' || (part?.type === 'text' && !part.synthetic && !part.ignored))
      .map(part => typeof part === 'string' ? part : part.text).join('\n').trim();
    if (!text && !parts.some(part => part?.type === 'file' && !part.synthetic)) return null;
    return text;
  }
  return String(row.text || row.payload?.text || info.text || info.payload?.text || '').trim();
}
