export function mattSkill(item) {
  return (
    item?.type === 'skill' &&
    (item.source === 'Matt Pocock skills' ||
      /(?:intelli-link-desktop[\\/]\.agents[\\/]skills|runtime[\\/]matt-skills)[\\/]/i.test(item.path || ''))
  );
}

export function normalizeCapabilities(payload) {
  const arr = Array.isArray(payload) ? payload : payload?.data || payload?.capabilities || payload?.tools || [];
  if (!Array.isArray(arr)) return [];
  return arr.map((c, i) => {
    const type = String(c?.type || c?.kind || 'tool').toLowerCase();
    return {
      id: String(c?.id || c?.name || `live-${i}`),
      name: c?.name || c?.title || c?.id || 'Unnamed capability',
      type: type.includes('plugin') ? 'plugin' : type.includes('skill') ? 'skill' : 'tool',
      description: c?.description || c?.summary || 'Discovered from the local companion.',
      source: mattSkill(c) ? 'Matt Pocock skills' : c?.source || c?.origin || 'Companion',
      version: c?.version || '',
      path: c?.path || '',
      modelInvocable: c?.modelInvocable !== false,
      active:
        typeof c?.active === 'boolean'
          ? c.active
          : c?.status
            ? ['active', 'connected', 'ready', 'enabled'].includes(String(c.status).toLowerCase())
            : c?.enabled !== false,
      builtin: false,
      raw: c,
    };
  });
}
