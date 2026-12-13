const conflict = (message) => Object.assign(new Error(message), { status: 409 });

// A session object identifies a local owner. Process and API handles never enter persisted or public snapshots.
export function createTurnControl({ handles, rpc, opencodeFetch, finishOpenCodeTurn, changed = () => {} }) {
  return async (session) => {
    if (!['starting', 'working', 'running', 'responding'].includes(session.state))
      return { ok: true, alreadyFinished: true, interrupted: false };
    const { executionId, threadId, turnId, provider, sessionId } = session;
    if (session.pendingQueue?.length) {
      session.queuePaused = true;
      changed(session);
    }
    if (provider === 'claude' || provider === 'antigravity') {
      const name = provider === 'antigravity' ? 'Antigravity' : 'Claude';
      const cancel = handles.get(session);
      if (!cancel) throw conflict(`No local ${name} process is available. Stop it in its original runtime or refresh.`);
      if (!session.interruptRequested) {
        if (!cancel()) throw conflict(`${name} could not confirm the stop request. Refresh this turn.`);
        session.interruptRequested = true;
      }
    } else if (provider === 'opencode' && sessionId) {
      const response = await opencodeFetch('/api/session/' + encodeURIComponent(sessionId) + '/interrupt', {
        method: 'POST',
      });
      if (session.executionId !== executionId || session.sessionId !== sessionId)
        throw conflict('The turn changed. Refresh the chat.');
      if (response?.data?.interrupted !== true)
        throw conflict('OpenCode did not confirm the interruption. Refresh the chat to check its status.');
      if (session.state === 'working') finishOpenCodeTurn(session, 'interrupted');
      return { ok: true, interrupted: true };
    } else if (provider === 'codex' && threadId && turnId) {
      await interruptCodexTurn(session, rpc, () => session.executionId === executionId);
    } else throw conflict('No active turn is owned here. Refresh or stop it in the original runtime.');
    return { ok: true, requested: true, interrupted: false };
  };
}

// turn/start can return before Codex registers the active turn. Never redirect a retry to a successor.
export async function interruptCodexTurn(owner, rpc, stillOwned = () => true) {
  const { threadId, turnId } = owner;
  const sameTurn = () =>
    stillOwned() &&
    owner.threadId === threadId &&
    owner.turnId === turnId &&
    ['starting', 'working', 'running', 'responding'].includes(owner.state);
  const delays = [250, 500, 1000];
  for (let attempt = 0; ; attempt++) {
    try {
      await rpc('turn/interrupt', { threadId, turnId }, 15000);
      return;
    } catch (error) {
      if (attempt >= delays.length || !/no active turn to interrupt/i.test(error.message) || !sameTurn()) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      if (!sameTurn()) throw error;
    }
  }
}
