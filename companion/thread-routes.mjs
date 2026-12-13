// Thread routes: /state (the UI's snapshot) and /threads (the merged Codex, OpenCode and Claude chat list).
// Kept apart from handleRoute so they can be tested with fakes.

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createThreadRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams) {
    const d = deps();
    const {
      appendLog,
      handleRoute,
      indexedCodexThreads,
      listClaudeThreads,
      listCodexThreads,
      listOpenCodeActiveSessionIds,
      listOpenCodeSessions,
      mergeThreadHistory,
      opencodeServiceRunning,
      ownedChats,
      publicChat,
    } = d;
    if (method === 'GET' && pathname === '/state') {
      let refreshError = null;
      try {
        await handleRoute('GET', '/threads', searchParams, '');
      } catch (error) {
        refreshError = error.message || 'Provider thread refresh failed.';
      }
      const eventCursor = d.eventSequence;
      const selectedChatId = d.stateStore?.selectedChatId() || null;
      const chats = d.stateStore?.list() || [];
      // The list leaves out message bodies. The selected chat comes from memory, where it has its
      // messages, or else whole from the store (which keeps messages only for chats no provider keeps).
      const liveChat = selectedChatId
        ? [...ownedChats.values()].find((item) => item.canonicalId === selectedChatId)
        : null;
      const selectedChat = liveChat || (selectedChatId ? d.stateStore?.getChat(selectedChatId) || null : null);
      if (selectedChat?.threadId && !selectedChat.messages?.length) await d.refreshChatHistory(selectedChat);
      return {
        status: 200,
        data: {
          schemaVersion: 1,
          eventCursor,
          snapshotAt: new Date().toISOString(),
          refreshError,
          selectedChatId,
          chats: chats.map((item) => ({ ...item, chat: { ...item.chat, messages: [] } })),
          selectedChat: selectedChat ? publicChat(selectedChat) : null,
        },
      };
    }

    if (method === 'GET' && pathname === '/threads') {
      // Live provider lists are the freshest view, but they can be partial: a
      // provider may only return recent threads, a service may be down, or the
      // app-server may not be running. Fetch all four sources in parallel and
      // merge over the durable SQLite cache so no provider blocks another.
      const [codexFetch, indexedRows, openCodeFetch, claudeFetch] = await Promise.all([
        d.child && d.codexInitialized
          ? listCodexThreads()
              .then((result) => ({ ok: true, result }))
              .catch((error) => {
                appendLog(`[threads] Codex history refresh failed: ${error.message}`);
                return { ok: false, result: { data: [] } };
              })
          : Promise.resolve({ ok: false, result: { data: [] } }),
        indexedCodexThreads().catch(() => []),
        opencodeServiceRunning()
          ? Promise.all([
              listOpenCodeSessions().catch(() => null),
              listOpenCodeActiveSessionIds().catch(() => null),
            ]).catch(() => [null, null])
          : Promise.resolve([null, null]),
        listClaudeThreads()
          .then((threads) => ({ ok: true, threads }))
          .catch((error) => {
            appendLog(`[threads] Claude history refresh failed: ${error.message}`);
            return { ok: false, threads: [] };
          }),
      ]);

      const live = [];
      const codexResult = codexFetch.result || { data: [] };
      const codexRefreshSucceeded = codexFetch.ok;
      if (codexRefreshSucceeded && Array.isArray(codexResult?.data)) {
        live.push(...codexResult.data);
      }
      live.push(...indexedRows);

      let openCodePresentIds = null;
      const [ocSessions, activeIds] = openCodeFetch;
      if (Array.isArray(ocSessions)) {
        openCodePresentIds = new Set(ocSessions.filter((s) => s?.id).map((s) => String(s.id)));
        for (const s of ocSessions) {
          if (!s?.id) continue;
          live.push({
            id: s.id,
            sessionId: s.id,
            provider: 'opencode',
            model: s.model?.id ? `opencode/${s.model.id}` : s.agent ? `opencode-agent/${s.agent}` : 'opencode',
            cwd: s.directory || s.location?.directory || s.cwd || s.project?.directory || s.workspace?.directory || '',
            name: s.title || (s.agent ? `OpenCode ${s.agent}` : 'OpenCode Session'),
            updatedAt: s.time?.updated ? new Date(s.time.updated).toISOString() : new Date().toISOString(),
            lastActivityAt:
              s.time?.idle || s.time?.updated ? new Date(s.time.idle || s.time.updated).toISOString() : null,
            createdAt: s.time?.created ? new Date(s.time.created).toISOString() : new Date().toISOString(),
            localObservedState: activeIds
              ? activeIds.has(String(s.id))
                ? 'active'
                : 'idle'
              : s.time?.busy && (!s.time.idle || s.time.busy > s.time.idle)
                ? 'active'
                : 'idle',
          });
        }
      }

      const claudePresentIds = claudeFetch.ok ? new Set(claudeFetch.threads.map((thread) => String(thread.id))) : null;
      if (claudeFetch.ok) live.push(...claudeFetch.threads);
      // Owned chats are the ones this app created or resumed. Include Codex too:
      // they must stay visible even when the Codex app-server is not running.
      for (const session of ownedChats.values()) {
        const firstUser = (session.messages || [])
          .find((item) => item.role === 'user' && item.text)
          ?.text.replace(/\s+/g, ' ')
          .trim();
        live.push({
          id: session.threadId,
          sessionId: session.sessionId,
          provider: session.provider,
          model: session.model,
          cwd: session.cwd,
          name: session.title || firstUser?.slice(0, 90) || session.provider,
          preview: firstUser?.slice(0, 140) || undefined,
          messageCount:
            Array.isArray(session.messages) && session.messages.length ? session.messages.length : undefined,
          updatedAt: session.updatedAt,
          createdAt: session.createdAt,
          workType: session.workType || (session.team ? 'team' : undefined),
          teamMembers: session.team?.members || session.teamMembers || [],
          agentNickname: session.agentNickname || '',
          agentRole: session.agentRole || '',
          localObservedState: session.state === 'working' ? 'active' : 'idle',
        });
      }
      const ownersBySession = new Map();
      for (const session of ownedChats.values()) {
        if (session.sessionId) ownersBySession.set(`${session.provider}:${session.sessionId}`, session);
      }
      for (const thread of live) {
        const owner = ownersBySession.get(`${thread.provider}:${thread.id}`);
        if (owner && owner.threadId !== thread.id) {
          thread.sessionId = thread.id;
          thread.id = owner.threadId;
        }
      }
      const data = mergeThreadHistory(live, d.stateStore?.list() || []);
      const imports = [];
      for (const thread of data) {
        const provider = String(thread?.provider || 'codex').toLowerCase();
        const owner = thread?.id ? ownedChats.get(thread.id) : null;
        if (owner && String(owner.provider || 'codex').toLowerCase() === provider) {
          thread.workType = owner.workType || (owner.team ? 'team' : undefined);
          thread.teamMembers = owner.team?.members || owner.teamMembers || [];
          thread.agentNickname = owner.agentNickname || '';
          thread.agentRole = owner.agentRole || '';
        }
        if (thread?.id && !thread.cached && (!owner || String(owner.provider || 'codex').toLowerCase() !== provider)) {
          imports.push(thread);
        }
      }
      if (imports.length) d.stateStore?.saveImportedThreads(imports);
      if (codexRefreshSucceeded) {
        const codexIds = new Set(
          live
            .filter((thread) => String(thread.provider || 'codex').toLowerCase() === 'codex')
            .map((thread) => String(thread.id)),
        );
        d.stateStore?.markUnlistedImports('codex', codexIds);
      }
      if (openCodePresentIds) d.stateStore?.markUnlistedImports('opencode', openCodePresentIds);
      if (claudePresentIds) d.stateStore?.markUnlistedImports('claude', claudePresentIds);
      return { status: 200, data: { ...codexResult, data } };
    }

    return null;
  }

  return { handle };
}
