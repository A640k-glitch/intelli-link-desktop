import assert from 'node:assert/strict';
import test from 'node:test';
import { createThreadRoutes } from './thread-routes.mjs';

function setup(over = {}) {
  const log = [];
  const imported = [];
  const marked = [];
  const deps = {
    appendLog: (line) => log.push(line),
    handleRoute: async () => ({ status: 200, data: {} }),
    indexedCodexThreads: async () => [],
    listClaudeThreads: async () => [{ id: 'cl1', provider: 'claude' }],
    listCodexThreads: async () => ({ data: [{ id: 'cx1', provider: 'codex' }] }),
    listOpenCodeActiveSessionIds: async () => new Set(),
    listOpenCodeSessions: async () => [],
    mergeThreadHistory: (live) => live,
    opencodeServiceRunning: () => false,
    ownedChats: new Map(),
    publicChat: (chat) => ({ ...chat, public: true }),
    child: {},
    codexInitialized: true,
    eventSequence: 7,
    stateStore: {
      selectedChatId: () => 'a',
      list: () => [{ id: 'a', chat: { title: 'A' } }],
      getChat: (id) => (id === 'a' ? { messages: [1], title: 'A' } : null),
      saveImportedThreads: (threads) => imported.push(threads.map((thread) => thread.id)),
      markUnlistedImports: (provider, ids) => marked.push([provider, [...ids]]),
    },
    ...over,
  };
  const routes = createThreadRoutes(() => deps);
  return { call: (m, p) => routes.handle(m, p, new URLSearchParams()), log, imported, marked, deps };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
});

test('threads merges Codex and Claude lists and marks what the providers no longer list', async () => {
  const t = setup();
  const result = await t.call('GET', '/threads');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.data.map((thread) => thread.id).sort(), ['cl1', 'cx1']);
  assert.equal(t.imported.length, 1, 'one batched write per refresh');
  assert.deepEqual(t.imported[0].sort(), ['cl1', 'cx1']);
  assert.deepEqual(t.marked, [
    ['codex', ['cx1']],
    ['claude', ['cl1']],
  ]);
});

test('a Codex failure is logged and the other providers still list', async () => {
  const t = setup({
    listCodexThreads: async () => {
      throw new Error('down');
    },
  });
  const result = await t.call('GET', '/threads');
  assert.deepEqual(
    result.data.data.map((thread) => thread.id),
    ['cl1'],
  );
  assert.match(t.log[0], /Codex history refresh failed: down/);
  assert.deepEqual(t.marked, [['claude', ['cl1']]]);
});

test('an owned chat keeps its id and carries its team details', async () => {
  const t = setup({
    ownedChats: new Map([
      ['own', { threadId: 'own', provider: 'codex', messages: [], team: { members: ['x'] }, state: 'working' }],
      [
        'agy-1',
        {
          threadId: 'agy-1',
          provider: 'antigravity',
          model: 'antigravity/gemini-4-neon-low',
          cwd: 'C:\\repo\\desk',
          messages: [{ role: 'user', text: 'Audit sessions view' }],
          state: 'idle',
        },
      ],
    ]),
  });
  const rows = (await t.call('GET', '/threads')).data.data;
  const owned = rows.find((thread) => thread.id === 'own');
  assert.equal(owned.localObservedState, 'active');
  assert.deepEqual(owned.teamMembers, ['x']);
  assert.equal(owned.workType, 'team');

  const agy = rows.find((thread) => thread.id === 'agy-1');
  assert.equal(agy.provider, 'antigravity');
  assert.equal(agy.name, 'Audit sessions view');
  assert.equal(agy.messageCount, 1);
  assert.equal(agy.preview, 'Audit sessions view');
});

test('state reports the selected chat and survives a failed refresh', async () => {
  const t = setup({
    handleRoute: async () => {
      throw new Error('boom');
    },
  });
  const { data } = await t.call('GET', '/state');
  assert.equal(data.refreshError, 'boom');
  assert.equal(data.eventCursor, 7);
  assert.equal(data.selectedChatId, 'a');
  assert.deepEqual(data.chats[0].chat.messages, []);
  assert.equal(data.selectedChat.public, true);
  assert.deepEqual(data.selectedChat.messages, [1], 'the selected chat keeps its messages');
});

test('state prefers the selected chat held in memory, which has its messages', async () => {
  const live = { canonicalId: 'a', messages: [2], title: 'A' };
  const t = setup({ ownedChats: new Map([['thread-a', live]]) });
  const { data } = await t.call('GET', '/state');
  assert.deepEqual(data.selectedChat.messages, [2]);
});

test('state hydration preserves the starting event cursor so the client can replay intervening updates', async () => {
  const live = { canonicalId: 'a', threadId: 'thread-a', messages: [], title: 'A' };
  const t = setup({ ownedChats: new Map([['thread-a', live]]) });
  t.deps.refreshChatHistory = async (chat) => {
    t.deps.eventSequence += 1;
    chat.messages = [2];
  };
  const { data } = await t.call('GET', '/state');
  assert.equal(data.eventCursor, 7);
  assert.deepEqual(data.selectedChat.messages, [2]);
});

test('GET /threads fetches Codex, index, OpenCode and Claude providers in parallel', async () => {
  let concurrent = 0;
  let peak = 0;
  const slow = (fn) => async () => {
    concurrent += 1;
    if (concurrent > peak) peak = concurrent;
    await new Promise((r) => setTimeout(r, 25));
    concurrent -= 1;
    return fn();
  };
  const t = setup({
    opencodeServiceRunning: () => true,
    listCodexThreads: slow(() => ({ data: [{ id: 'cx1', provider: 'codex' }] })),
    indexedCodexThreads: slow(() => []),
    listOpenCodeSessions: slow(() => [{ id: 'ses_1', title: 'OC' }]),
    listClaudeThreads: slow(() => [{ id: 'cl1', provider: 'claude' }]),
  });
  const result = await t.call('GET', '/threads');
  assert.equal(result.status, 200);
  assert.ok(peak >= 4, `expected >= 4 concurrent provider fetches, got ${peak}`);
});
