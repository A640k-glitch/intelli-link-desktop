// A chat shown in a side pane, next to the chat in the main view.
//
// A side chat loads itself without changing the main selection. Companion
// chat.updated events invalidate the shown thread as its turn progresses.

const TAIL = 80;

import { isChatWorking as isWorking } from './work-state.js';

export { isWorking };

export function canSteer(chat) {
  return (
    !chat?.providerHistory && ['codex', 'opencode'].includes(chat?.provider) && !!(chat.executionId || chat.turnId)
  );
}

// A turn's own settings: only the ones that are set go to the companion.
function turnOptions({ model, effort, attachments } = {}) {
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(attachments?.length ? { attachments } : {}),
  };
}

export function createSideChat({
  api,
  threadId,
  provider,
  cwd = () => '',
  onChange,
  onThread = () => {},
  onError = () => {},
}) {
  let chat = null;
  let refreshing = null;
  let refreshAgain = false;
  let disposed = false;

  function report(next) {
    if (disposed || !next) return;
    chat = next;
    onChange(chat);
  }

  async function refresh() {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        report(await api(`/chat?threadId=${encodeURIComponent(threadId)}&tail=${TAIL}`));
      } while (refreshAgain && !disposed);
    })();
    try {
      await refreshing;
    } finally {
      refreshing = null;
    }
  }

  return {
    get chat() {
      return chat;
    },
    get threadId() {
      return threadId;
    },

    async open() {
      if (!threadId) {
        report({ threadId: '', cwd: cwd(), state: 'idle', messages: [], title: 'New chat' });
        return;
      }
      // provider may be a function: the chat list can load after the pane does.
      const known = typeof provider === 'function' ? provider() : provider;
      report(await api('/chat/open', { method: 'POST', body: { threadId, provider: known, tail: TAIL } }));
    },

    // options: { model, effort, attachments } for this turn only.
    async send(message, options) {
      if (!threadId) return this.startNew(message, options);
      const active = isWorking(chat);
      if (active && !canSteer(chat)) throw Error('Queue this message for after the current turn.');
      const target = active ? { delivery: 'steer', executionId: chat.executionId, turnId: chat.turnId } : {};
      await api('/chat', { method: 'POST', body: { threadId, message, ...target, ...turnOptions(options) } });
      await refresh();
    },

    // A conversation keeps its model, so another model means a new chat in the
    // same folder. The companion starts it without selecting it in the main
    // view, and this side chat follows the new thread from then on.
    async startNew(message, options) {
      const started = await api('/chat', {
        method: 'POST',
        body: { newChat: true, cwd: chat?.cwd, message, ...turnOptions(options) },
      });
      if (!started?.threadId) throw Error('The new chat did not start.');
      threadId = started.threadId;
      chat = null;
      onThread(threadId);
      await refresh();
    },

    async queue(message, messageId) {
      const result = await api('/chat', { method: 'POST', body: { threadId, message, messageId, delivery: 'queue' } });
      if (!result?.accepted) throw Error('Queue request unconfirmed.');
      await refresh().catch(onError);
      return result;
    },

    async interrupt() {
      await api('/chat/interrupt', {
        method: 'POST',
        body: {
          threadId,
          ...(chat?.executionId && { executionId: chat.executionId }),
          ...(chat?.turnId && { turnId: chat.turnId }),
        },
      });
      await refresh();
    },

    // Another part of the app saw this thread start or stop working.
    activity(_working) {
      refresh().catch(onError);
    },

    updated() {
      return refresh();
    },

    refresh,

    dispose() {
      disposed = true;
    },
  };
}
