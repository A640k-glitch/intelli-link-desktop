import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatRoutes } from './chat-routes.mjs';

const UUID = '123e4567-e89b-12d3-a456-426614174000';

function setup(over = {}) {
  const events = [];
  const saved = [];
  const state = { chat: { threadId: 'current', state: 'idle', pendingQueue: [{ id: 'm1' }] }, revision: 0 };
  const stateStore = {
    save: (chat) => {
      saved.push(chat);
      return `id-${saved.length}`;
    },
    setSelectedChatId: (id) => events.push(['selected', id]),
  };
  const deps = {
    parseBody: (text) => JSON.parse(text || '{}'),
    safeDir: async (path) => path.includes('real'),
    providerForModel: (model) => (String(model).startsWith('claude') ? 'claude' : 'codex'),
    canonicalId: (chat) => `canon-${chat.threadId}`,
    publicChat: (chat, limit) => ({ ...chat, limit }),
    emit: (type) => events.push([type]),
    loadChatThread: async (input) => ({ selected: { threadId: input.threadId, state: 'idle', messages: [] } }),
    processPendingQueue: (chat) => events.push(['queue', chat.threadId]),
    ownedChats: new Map(),
    setChat: (value) => {
      state.chat = value;
    },
    bumpChatSelection: () => ++state.revision,
    get chat() {
      return state.chat;
    },
    get chatSelectionRevision() {
      return state.revision;
    },
    stateStore,
    child: {},
    codexExit: null,
    ...over,
  };
  const routes = createChatRoutes(() => deps);
  const call = (method, path, body, query = '') =>
    routes.handle(method, path, new URLSearchParams(query), JSON.stringify(body || {}));
  return { call, events, saved, state, deps };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
  assert.equal(await setup().call('POST', '/chat/other'), null);
});

test('a new chat needs an existing absolute folder, then becomes the selected chat', async () => {
  const bad = setup();
  assert.equal((await bad.call('POST', '/chat/new', { cwd: 'relative' })).status, 400);
  const good = setup();
  const result = await good.call('POST', '/chat/new', { cwd: 'C:\\real\\folder', model: 'claude-x' });
  assert.equal(result.status, 200);
  assert.equal(result.data.provider, 'claude');
  assert.equal(good.state.chat.model, 'claude-x');
  assert.deepEqual(good.events.at(0), ['selected', 'canon-null']);
  assert.deepEqual(good.events.at(-1), ['chat']);
});

test('selecting a chat checks the id and ignores an answer that a newer selection overtook', async () => {
  assert.equal((await setup().call('POST', '/chat/select', { threadId: 'nope' })).status, 400);
  const first = setup();
  const picked = await first.call('POST', '/chat/select', { threadId: UUID, tail: 50 });
  assert.equal(picked.status, 200);
  assert.equal(picked.data.limit, 50);
  assert.equal(first.state.chat.threadId, UUID);
  const racing = setup();
  racing.deps.loadChatThread = async (input) => {
    racing.deps.bumpChatSelection();
    return { selected: { threadId: input.threadId, state: 'idle', messages: [] } };
  };
  await racing.call('POST', '/chat/select', { threadId: UUID });
  assert.equal(racing.state.chat.threadId, 'current');
});

test('retrying the queue waits while the chat is working', async () => {
  const busy = setup();
  busy.state.chat.state = 'working';
  assert.equal((await busy.call('POST', '/chat/queue/retry')).status, 409);
  const idle = setup();
  assert.deepEqual((await idle.call('POST', '/chat/queue/retry')).data, { accepted: true, queued: 1 });
  const empty = setup();
  empty.state.chat.pendingQueue = [];
  assert.deepEqual((await empty.call('POST', '/chat/queue/retry')).data, { accepted: true, queued: 0 });
  assert.deepEqual(idle.events, [['queue', 'current']]);
});
