import assert from 'node:assert/strict';
import test from 'node:test';
import { createControlRoutes } from './control-routes.mjs';

function setup(over = {}) {
  const killed = [];
  const calls = [];
  const deps = {
    approvals: new Map([[1, { id: 1, method: 'approve', params: { a: 1 } }]]),
    openForms: { list: () => [{ id: 'opencode:x' }], resolve: async (id) => `form:${id}` },
    openPermissions: { list: () => [{ id: 'opencode-permission:s:p' }], resolve: async (id) => `permission:${id}` },
    ownedChats: new Map(),
    parseBody: (text) => JSON.parse(text || '{}'),
    resolveApproval: (id, body) => {
      calls.push(['resolve', id, body.decision]);
      return 'done';
    },
    emitSelectedChat: () => {},
    interruptRun: async (id) => calls.push(['interrupt', id]),
    listRuns: () => [
      { id: 'r1', state: 'working', turnId: 't' },
      { id: 'r2', state: 'idle', turnId: 't' },
    ],
    rpc: async (method) => calls.push(['rpc', method]),
    chat: null,
    child: null,
    listener: { kill: () => killed.push('listener') },
    voiceCapture: null,
    claudeLoginProcess: { kill: () => killed.push('login') },
    ...over,
  };
  const routes = createControlRoutes(() => deps);
  return { call: (m, p, body) => routes.handle(m, p, JSON.stringify(body || {})), calls, killed, deps };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
});

test('stop with scope all stops working chats, working runs, voice and the sign-in', async () => {
  const chat = { state: 'working' };
  const t = setup({ chat });
  const result = await t.call('POST', '/stop', {});
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.stopped, { chats: 1, runs: 1, voice: true, approvals: 2, login: true });
  assert.equal(chat.state, 'idle');
  assert.deepEqual(t.killed, ['listener', 'login']);
});

test('stop with scope voice leaves chats, runs and the sign-in alone', async () => {
  const chat = { state: 'working' };
  const t = setup({ chat });
  const result = await t.call('POST', '/stop', { scope: 'voice' });
  assert.deepEqual(result.data.stopped, { chats: 0, runs: 0, voice: true, approvals: 0, login: false });
  assert.equal(chat.state, 'working');
  assert.deepEqual(t.killed, ['listener']);
});

test('approvals: resolve routes OpenCode forms apart, requires an id, and lists both kinds', async () => {
  const t = setup();
  assert.equal((await t.call('POST', '/approval', {})).status, 400);
  assert.equal((await t.call('POST', '/approval', { id: 'opencode:x' })).data.result, 'form:opencode:x');
  assert.equal(
    (await t.call('POST', '/approval', { id: 'opencode-permission:s:p' })).data.result,
    'permission:opencode-permission:s:p',
  );
  assert.equal((await t.call('POST', '/approval', { id: 1, decision: 'accept' })).data.result, 'done');
  assert.deepEqual(t.calls, [['resolve', 1, 'accept']]);
  const listed = await t.call('GET', '/approvals');
  assert.deepEqual(
    listed.data.data.map((entry) => entry.id),
    [1, 'opencode:x', 'opencode-permission:s:p'],
  );
});

test('stopping a process needs a running, persistent activity with a numeric id', async () => {
  const t = setup();
  assert.equal((await t.call('POST', '/process/stop', { threadId: 'nope', itemId: 'a' })).status, 409);
  t.deps.ownedChats.set('th', {
    messages: [{ id: 'activity:a', persistent: true, status: 'running', processId: 'x1' }],
  });
  const bad = await t.call('POST', '/process/stop', { threadId: 'th', itemId: 'a' });
  assert.equal(bad.status, 409);
  assert.match(bad.data.error, /process ID/);
});
