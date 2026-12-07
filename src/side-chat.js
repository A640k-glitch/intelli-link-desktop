// A chat shown in a side pane, next to the chat in the main view.
//
// The companion streams live updates only for the main view's chat, so a side
// chat loads itself with /chat/open (which leaves the main selection alone),
// sends to its own thread, and follows a running turn by asking for the
// thread until the turn ends.

const TAIL = 80;
const FOLLOW_INTERVAL = 1200;
const WORKING = new Set(['working', 'responding', 'running', 'starting']);

export function isWorking(chat) {
  return WORKING.has(String(chat?.state || '').toLowerCase());
}

// A turn's own settings: only the ones that are set go to the companion.
function turnOptions({ model, effort, attachments } = {}) {
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(attachments?.length ? { attachments } : {}),
  };
}

export function createSideChat({ api, threadId, provider, cwd = () => '', onChange, onThread = () => {}, onError = () => {}, wait = ms => new Promise(r => setTimeout(r, ms)) }) {
  let chat = null;
  let following = false;
  let disposed = false;

  function report(next) {
    if (disposed || !next) return;
    chat = next;
    onChange(chat);
  }

  async function refresh() {
    report(await api(`/chat?threadId=${encodeURIComponent(threadId)}&tail=${TAIL}`));
  }

  async function follow() {
    if (following) return;
    following = true;
    try {
      do {
        await refresh();
        if (!isWorking(chat)) break;
        await wait(FOLLOW_INTERVAL);
      } while (!disposed);
    } catch (error) {
      onError(error);
    } finally {
      following = false;
    }
  }

  return {
    get chat() { return chat; },
    get threadId() { return threadId; },

    async open() {
      if (!threadId) { report({ threadId: '', cwd: cwd(), state: 'idle', messages: [], title: 'New chat' }); return; }
      // provider may be a function: the chat list can load after the pane does.
      const known = typeof provider === 'function' ? provider() : provider;
      report(await api('/chat/open', { method: 'POST', body: { threadId, provider: known, tail: TAIL } }));
      if (isWorking(chat)) follow();
    },

    // options: { model, effort, attachments } for this turn only.
    async send(message, options) {
      if (!threadId) return this.startNew(message, options);
      await api('/chat', { method: 'POST', body: { threadId, message, ...turnOptions(options) } });
      await follow();
    },

    // A conversation keeps its model, so another model means a new chat in the
    // same folder. The companion starts it without selecting it in the main
    // view, and this side chat follows the new thread from then on.
    async startNew(message, options) {
      const started = await api('/chat', { method: 'POST', body: { newChat: true, cwd: chat?.cwd, message, ...turnOptions(options) } });
      if (!started?.threadId) throw Error('The new chat did not start.');
      threadId = started.threadId;
      chat = null;
      onThread(threadId);
      await follow();
    },

    async interrupt() {
      await api('/chat/interrupt', { method: 'POST', body: { threadId } });
      await follow();
    },

    // Another part of the app saw this thread start or stop working.
    activity(working) {
      if (working) follow();
      else refresh().catch(onError);
    },

    refresh,

    dispose() { disposed = true; },
  };
}
