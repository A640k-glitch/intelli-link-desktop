// The two shapes of chat id the companion accepts from requests: Codex and
// Claude use UUIDs, OpenCode uses ses_ ids. Anything else is rejected before it
// reaches a file path, a process argument or a provider URL.
export const isUuid = (id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id);

export const isOpenCodeSessionId = (id) => typeof id === 'string' && /^ses_[a-zA-Z0-9_-]+$/.test(id);
