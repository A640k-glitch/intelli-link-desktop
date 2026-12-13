// OpenCode asks before running tools (permission.asked). Surface each request
// for a chat attached to this companion as the shared approval, and post the
// answer to the session that issued it.
const METHOD = 'opencode/permission';
const REPLY = { accept: 'once', session: 'always' };

// mode() is 'auto' when the user chose to approve OpenCode requests automatically. That only applies to a session
// this app sent a message to (driven(id)): a session merely opened, or run from another OpenCode client, still asks.
export function openCodePermissions(request, attached, emit, mode = () => 'ask', driven = () => true) {
  const pending = new Map();
  let revision = 0;
  const key = (session, id) => `opencode-permission:${session}:${id}`;

  function add(permission) {
    if (!permission?.id || !attached(permission.sessionID)) return;
    const id = key(permission.sessionID, permission.id);
    if (pending.has(id)) return;
    const approval = {
      id,
      method: METHOD,
      kind: 'command',
      params: {
        provider: 'opencode',
        threadId: permission.sessionID,
        tool: String(permission.action || 'tool'),
        command: Array.isArray(permission.resources) ? permission.resources.map(String).join('\n') : '',
        description: String(permission.message || ''),
      },
    };
    const entry = { permission, approval };
    pending.set(id, entry);
    if (mode(permission.sessionID) === 'auto' && driven(permission.sessionID)) {
      entry.auto = true;
      void autoApprove(id, entry);
      return;
    }
    emit('approval', approval);
  }

  // Answer once on the user's behalf. If OpenCode can't be reached, show the card instead.
  async function autoApprove(id, entry) {
    const { permission } = entry;
    try {
      await request(
        `/api/session/${encodeURIComponent(permission.sessionID)}/permission/${encodeURIComponent(permission.id)}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({ decision: 'once' }),
        },
      );
      revision++; // a recover() that listed this request before the reply must not add it back
      pending.delete(id);
    } catch {
      entry.auto = false;
      if (pending.get(id) === entry) emit('approval', entry.approval);
    }
  }

  function close(id) {
    if (pending.delete(id)) emit('approval-closed', { id });
  }

  function event({ type, data }) {
    if (type === 'permission.asked') {
      revision++;
      add(data);
    }
    if (type === 'permission.replied') {
      revision++;
      close(key(data?.sessionID, data?.requestID));
    }
  }

  async function recover(session) {
    const before = revision;
    const result = await request('/api/permission/request');
    if (!Array.isArray(result?.data) || before !== revision) return;
    const listed = new Set(result.data.map((p) => key(p.sessionID, p.id)));
    for (const [id, entry] of pending) {
      if ((!session || entry.permission.sessionID === session) && !listed.has(id)) close(id);
    }
    for (const permission of result.data) add(permission);
  }

  async function resolve(id, input = {}) {
    const entry = pending.get(id);
    if (!entry || entry.sending) throw Error('This permission request is already being answered or has closed.');
    const { permission } = entry;
    const decision = REPLY[String(input.decision || '').toLowerCase()] || 'reject';
    entry.sending = true;
    try {
      await request(
        `/api/session/${encodeURIComponent(permission.sessionID)}/permission/${encodeURIComponent(permission.id)}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        },
      );
      revision++;
      close(id);
    } catch (error) {
      await recover(permission.sessionID).catch(() => {});
      if (pending.has(id)) throw error;
    } finally {
      entry.sending = false;
    }
  }

  return {
    list: () => [...pending.values()].filter((entry) => !entry.auto).map((entry) => entry.approval),
    event,
    recover,
    resolve,
  };
}
