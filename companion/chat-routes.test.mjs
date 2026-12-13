import assert from 'node:assert/strict';
import test from 'node:test';
import { forkContextFrom } from './chat-fork.mjs';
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
    emitSelectedChat: () => {},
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
    forkContextFrom,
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

test('a chat restored without stored messages re-reads them from its provider when read', async () => {
  const claude = { provider: 'claude', threadId: 'cl1', sessionId: 's1', state: 'idle', messages: [] };
  const opencode = { provider: 'opencode', threadId: 'oc1', sessionId: 'ses_1', state: 'idle', messages: [] };
  const synced = [];
  const t = setup({
    ownedChats: new Map([
      ['cl1', claude],
      ['oc1', opencode],
    ]),
    readClaudeTranscript: async ({ sessionId }) => ({ messages: [{ role: 'user', text: `from ${sessionId}` }] }),
    syncOpenCodeSession: async (session, options) => {
      synced.push([session.threadId, options]);
      session.messages = [{ role: 'user', text: 'from OpenCode' }];
    },
    syncOpenCodeInbox: async () => {},
  });
  const first = await t.call('GET', '/chat', null, 'threadId=cl1');
  assert.deepEqual(first.data.messages, [{ role: 'user', text: 'from s1' }]);
  const second = await t.call('GET', '/chat', null, 'threadId=oc1');
  assert.deepEqual(second.data.messages, [{ role: 'user', text: 'from OpenCode' }]);
  assert.deepEqual(synced, [['oc1', { quick: true }]]);
});

test('a working chat with messages in memory is not re-read', async () => {
  const opencode = {
    provider: 'opencode',
    threadId: 'oc1',
    sessionId: 'ses_1',
    state: 'working',
    messages: [{ role: 'user', text: 'live' }],
  };
  let synced = 0;
  const t = setup({
    ownedChats: new Map([['oc1', opencode]]),
    syncOpenCodeSession: async () => {
      synced += 1;
    },
    syncOpenCodeInbox: async () => {},
  });
  const result = await t.call('GET', '/chat', null, 'threadId=oc1');
  assert.deepEqual(result.data.messages, [{ role: 'user', text: 'live' }]);
  assert.equal(synced, 0);
});

test('a Codex rollout that was active can report completion on the next read', async () => {
  const session = { provider: 'codex', threadId: 'cx', messages: [], state: 'idle' };
  const states = ['active', 'idle'];
  const t = setup({
    ownedChats: new Map([['cx', session]]),
    recentConversation: async () => ({
      observedState: states.shift(),
      messages: [{ role: 'assistant', text: 'Provider reply' }],
    }),
  });
  assert.equal((await t.call('GET', '/chat', null, 'threadId=cx')).data.state, 'working');
  assert.equal((await t.call('GET', '/chat', null, 'threadId=cx')).data.state, 'idle');
});

test('a missing provider transcript can be read from the migration backup', async () => {
  const session = { provider: 'codex', threadId: 'cx', messages: [], state: 'idle' };
  const messages = [{ role: 'assistant', text: 'Recovered reply' }];
  const t = setup({
    ownedChats: new Map([['cx', session]]),
    recentConversation: async () => null,
    stateStore: { getChatFromBackup: (id) => (id === 'codex:cx' ? { messages } : null) },
  });
  assert.deepEqual((await t.call('GET', '/chat', null, 'threadId=cx')).data.messages, messages);
});

test('Stop targets the owned turn and never dispatches Claude through Codex', async () => {
  const session = { threadId: UUID, provider: 'claude', state: 'working', executionId: 'new' };
  const hits = [];
  const t = setup({
    ownedChats: new Map([[UUID, session]]),
    interruptOwnedChat: async (target) => {
      hits.push(target);
      return { ok: true, requested: true };
    },
    rpc: async () => {
      throw Error('wrong provider');
    },
  });
  const stop = (executionId) => t.call('POST', '/chat/interrupt', { threadId: UUID, executionId });
  assert.equal((await stop('old')).status, 409);
  assert.deepEqual(hits, []);
  assert.equal((await stop('new')).data.requested, true);
  assert.deepEqual(hits, [session]);
  assert.equal((await t.call('POST', '/chat/interrupt', { threadId: 'missing' })).status, 409);
});

test('reading an interrupted session never sends pending work, retry targets only the named thread', async () => {
  const session = {
    threadId: UUID,
    provider: 'claude',
    state: 'interrupted',
    messages: [{ role: 'user' }],
    pendingQueue: [{ id: 'queued' }],
  };
  const t = setup({ ownedChats: new Map([[UUID, session]]), emitSelectedChat: () => {} });
  await t.call('GET', '/chat', {}, 'threadId=' + UUID);
  assert.deepEqual(t.events, []);
  await t.call('POST', '/chat/queue/retry', { threadId: UUID });
  assert.deepEqual(t.events, [['queue', UUID]]);
});
test('explicit queue never steers, is idempotent, and can be edited or cancelled for each provider', async () => {
  for (const provider of ['claude', 'codex', 'opencode']) {
    const session = { threadId: UUID, provider, sessionId: UUID, state: 'working', model: 'm', messages: [] };
    const t = setup({
      ownedChats: new Map([[UUID, session]]),
      attachmentError: async () => null,
      emitSelectedChat: () => {},
      usageBlocked: () => null,
    });
    const send = { threadId: UUID, messageId: UUID, delivery: 'queue', message: 'later' };
    for (const path of ['/feedback', '/chat']) {
      const result = await t.call('POST', path, send);
      assert.equal(result.data.status, 'queued');
      assert.equal(result.data.messageId, UUID);
    }
    assert.equal(session.pendingQueue.length, 1);
    assert.equal((await t.call('POST', '/chat/queue/edit', { ...send, message: 'edited' })).status, 200);
    assert.equal(session.pendingQueue[0].message, 'edited');
    await t.call('POST', '/chat/queue/cancel', send);
    assert.equal(session.pendingQueue.length, 0);
  }
});

test('opening an external thread refreshes stale messages, model, effort and observed permissions', async () => {
  const session = {
    provider: 'codex',
    threadId: UUID,
    providerHistory: true,
    messages: [{ role: 'user', text: 'previous' }],
    model: 'old',
    state: 'idle',
  };
  const history = {
    messages: [{ role: 'user', text: 'now' }],
    model: 'new',
    reasoningEffort: 'high',
    observedPermission: 'full',
    observedState: 'active',
  };
  const t = setup({ loadChatThread: async () => ({ selected: session }), recentConversation: async () => history });
  const result = await t.call('POST', '/chat/select', { threadId: UUID });
  assert.equal(result.data.messages[0].text, 'now');
  assert.equal(result.data.model, 'new');
  assert.equal(result.data.reasoningEffort, 'high');
  assert.equal(result.data.observedPermission, 'full');
  assert.equal(result.data.state, 'working');
});
test('an unreadable history does not silently replace an existing transcript', async () => {
  const session = {
    provider: 'codex',
    threadId: UUID,
    providerHistory: true,
    messages: [{ role: 'user', text: 'last visible' }],
    state: 'idle',
  };
  const t = setup({ ownedChats: new Map([[UUID, session]]), recentConversation: async () => ({ messages: [] }) });
  const result = await t.call('GET', '/chat', {}, 'threadId=' + UUID);
  assert.equal(result.data.messages[0].text, 'last visible');
  assert.ok(result.data.historyUnavailable);
});

test('an observed Codex chat recovers from old restart errors and follows compaction without resending', async () => {
  const session = {
    provider: 'codex',
    threadId: UUID,
    providerHistory: true,
    state: 'interrupted',
    error: 'restart',
    messages: [],
  };
  const history = {
    observedState: 'active',
    compaction: { count: 2, endedAt: 123 },
    messages: [{ role: 'assistant', text: 'continued' }],
  };
  const t = setup({ ownedChats: new Map([[UUID, session]]), recentConversation: async () => history });
  const response = await t.call('GET', '/chat', {}, 'threadId=' + UUID);
  assert.equal(response.data.state, 'working');
  assert.equal(response.data.error, null);
  assert.equal(response.data.compaction.count, 2);
  history.observedState = 'idle';
  assert.equal((await t.call('GET', '/chat', {}, 'threadId=' + UUID)).data.state, 'idle');
});

test('a normal send never becomes steering if another turn started first', async () => {
  for (const provider of ['codex', 'opencode', 'claude']) {
    const session = { provider, threadId: UUID, sessionId: UUID, executionId: 'live', state: 'working', messages: [] };
    const t = setup({
      ownedChats: new Map([[UUID, session]]),
      attachmentError: async () => null,
      usageBlocked: () => null,
    });
    const body = { threadId: UUID, message: 'next' };
    for (const path of ['/chat', '/feedback']) assert.equal((await t.call('POST', path, body)).status, 409);
    assert.equal((await t.call('POST', '/chat', { ...body, delivery: 'steer', executionId: 'old' })).status, 409);
    assert.equal((await t.call('POST', '/chat', { ...body, delivery: 'steer' })).status, 409);
    assert.deepEqual(session.messages, []);
  }
});

test('forking carries the conversation into a new chat in the same folder and never touches the source', async () => {
  const route = setup();
  const source = {
    threadId: UUID,
    provider: 'codex',
    model: 'gpt-x',
    state: 'idle',
    cwd: 'C:\\real\\project',
    messages: [
      { role: 'user', text: 'Fix the date bug' },
      { role: 'assistant', text: 'Fixed in at.js' },
    ],
  };
  route.state.chat = source;
  const result = await route.call('POST', '/chat/fork', { threadId: UUID, model: 'claude-x' });
  assert.equal(result.status, 200);
  const fork = route.state.chat;
  assert.notEqual(fork, source);
  assert.equal(fork.provider, 'claude');
  assert.equal(fork.model, 'claude-x');
  assert.equal(fork.cwd, 'C:\\real\\project');
  assert.equal(fork.threadId, null);
  assert.match(fork.forkContext, /User: Fix the date bug/);
  assert.match(fork.forkContext, /Assistant: Fixed in at\.js/);
  assert.deepEqual(fork.forkedFrom, { threadId: UUID, provider: 'codex', model: 'gpt-x' });
  assert.equal(source.messages.length, 2);
  assert.equal(route.saved.at(-1), fork);
});

test('forking explains why it cannot proceed', async () => {
  const base = {
    threadId: UUID,
    provider: 'codex',
    state: 'idle',
    cwd: 'C:\\real\\project',
    messages: [{ role: 'user', text: 'hi' }],
  };
  const attempt = async (chat, body = { threadId: UUID, model: 'claude-x' }) => {
    const route = setup();
    route.state.chat = chat;
    const result = await route.call('POST', '/chat/fork', body);
    assert.equal(route.state.chat, chat, 'a refused fork keeps the current chat');
    return result;
  };
  assert.equal((await attempt(base, { threadId: UUID })).status, 400);
  assert.equal((await attempt(base, { threadId: 'other', model: 'claude-x' })).status, 404);
  assert.equal((await attempt({ ...base, state: 'working' })).status, 409);
  assert.equal((await attempt({ ...base, cwd: 'C:\\gone' })).status, 400);
  assert.equal((await attempt({ ...base, messages: [{ role: 'tool', text: 'ls', command: true }] })).status, 400);
});

test('forking refuses a provider or model that is out of usage', async () => {
  const source = {
    threadId: UUID,
    provider: 'claude',
    model: 'claude-x',
    state: 'idle',
    cwd: 'C:\\real\\project',
    messages: [{ role: 'user', text: 'hi' }],
  };
  const route = setup({
    usageBlocked: (provider) =>
      provider === 'codex' ? { error: 'You’ve used your Codex usage limit. Try again at 6:00 PM.' } : null,
  });
  route.state.chat = source;
  const blocked = await route.call('POST', '/chat/fork', { threadId: UUID, model: 'gpt-6.3-astra' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /usage limit/i);
  assert.equal(route.state.chat, source);
});

test('Antigravity chat preserves messages across open, select and GET /chat without falling through to Codex', async () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'Reply with only OK' },
    { id: 'a1', role: 'assistant', text: 'OK' },
  ];
  const session = {
    provider: 'antigravity',
    threadId: UUID,
    sessionId: 'conv-agy-1',
    model: 'antigravity/gemini-4-neon-low',
    title: 'Reply with only OK',
    state: 'idle',
    cwd: 'C:\\real\\project',
    messages,
    usage: { provider: 'antigravity', context_window: 1_000_000, last_token_usage: { input_tokens: 100 } },
  };
  let codexHistoryCalls = 0;
  const t = setup({
    ownedChats: new Map([[UUID, session]]),
    loadChatThread: async () => ({ selected: session }),
    recentConversation: async () => {
      codexHistoryCalls += 1;
      return { messages: [] };
    },
  });

  const opened = await t.call('POST', '/chat/open', { threadId: UUID, provider: 'antigravity' });
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.data.messages, messages);
  assert.equal(opened.data.title, 'Reply with only OK');

  const selected = await t.call('POST', '/chat/select', { threadId: UUID, provider: 'antigravity' });
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.data.messages, messages);

  const fetched = await t.call('GET', '/chat', null, `threadId=${UUID}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.data.messages, messages);
  assert.equal(codexHistoryCalls, 0);
});

test('POST /feedback adopts an Antigravity thread instead of sending it to Codex', async () => {
  const adopted = [];
  const sent = [];
  const session = {
    provider: 'antigravity',
    threadId: UUID,
    sessionId: 'conv-agy-2',
    model: 'antigravity/gemini-4-neon-low',
    cwd: 'C:\\real\\project',
    state: 'idle',
    messages: [{ role: 'user', text: 'hi' }],
  };
  const ownedChats = new Map();
  const t = setup({
    ownedChats,
    attachmentError: async () => null,
    stateStore: {
      findThread: () => session,
      save: () => 'id-1',
      setSelectedChatId: () => {},
    },
    handleRoute: async (_method, path, _sp, body) => {
      adopted.push([path, body]);
      ownedChats.set(UUID, session);
      return { status: 200, data: session };
    },
    sendChat: async (message, _v, _cwd, model, _files, _effort, target) => {
      sent.push({ message, model, provider: target.provider });
      return target;
    },
    rpc: async () => {
      throw Error('Codex rpc must not be called for Antigravity');
    },
  });

  const res = await t.call('POST', '/feedback', { threadId: UUID, provider: 'antigravity', message: 'follow up' });
  assert.equal(res.status, 200);
  assert.equal(adopted.length, 1);
  assert.deepEqual(sent, [{ message: 'follow up', model: 'antigravity/gemini-4-neon-low', provider: 'antigravity' }]);
});
