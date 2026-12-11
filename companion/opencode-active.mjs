// GET /api/session/active answers { data: { <sessionID>: state } }. Older
// servers listed rows instead; accept both so a busy chat is never read as idle.
export function activeSessionIds(result) {
  const data = Array.isArray(result) ? result : result?.data;
  if (Array.isArray(data)) {
    return new Set(data.map((row) => String(row?.id || row?.sessionID || row?.sessionId || '')).filter(Boolean));
  }
  return new Set(data && typeof data === 'object' ? Object.keys(data) : []);
}
