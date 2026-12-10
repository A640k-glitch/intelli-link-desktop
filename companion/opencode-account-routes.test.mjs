import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenCodeAccountRoutes } from './opencode-account-routes.mjs';

function setup({ running = true, busy = false } = {}) {
  const calls = [];
  const accounts = new Proxy(
    {},
    {
      get:
        (_, name) =>
        async (...args) => {
          calls.push([name, ...args]);
          return name === 'list'
            ? [{ id: 'opencode:c1', label: 'A' }]
            : name === 'integrations'
              ? [{ id: 'groq' }]
              : { ok: 1 };
        },
    },
  );
  const routes = createOpenCodeAccountRoutes({
    accounts,
    parseBody: (text) => JSON.parse(text || '{}'),
    running: () => running,
    chatIsBusy: () => busy,
    setChatAccount: (thread, id) => calls.push(['chat', thread, id]),
  });
  return { routes, calls };
}
const post = (routes, path, body) => routes.handle('POST', path, JSON.stringify(body));

test("paths and account ids that are not OpenCode's are left to the caller", async () => {
  const { routes, calls } = setup();
  assert.equal(await post(routes, '/accounts/update', { id: 'abc-claude-id' }), null);
  assert.equal(await post(routes, '/accounts/openai-key', {}), null);
  assert.equal(await routes.handle('GET', '/accounts', ''), null);
  assert.equal(calls.length, 0);
});

test('without OpenCode running every OpenCode route says so', async () => {
  const { routes } = setup({ running: false });
  assert.equal(
    (await post(routes, '/accounts/opencode/key', { integrationID: 'groq', key: 'k'.repeat(10) })).status,
    503,
  );
  assert.equal((await post(routes, '/accounts/remove', { id: 'opencode:c1' })).status, 503);
});

test('connect, rename, remove and list reach the accounts module', async () => {
  const { routes, calls } = setup();
  assert.equal((await routes.handle('GET', '/accounts/opencode/integrations', '')).data.integrations[0].id, 'groq');
  await post(routes, '/accounts/opencode/key', { integrationID: 'groq', key: 'abcdefghij' });
  await post(routes, '/accounts/update', { id: 'opencode:c1', label: 'New' });
  await post(routes, '/accounts/remove', { id: 'opencode:c1' });
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['integrations', 'connectKey', 'update', 'remove'],
  );
});

test("activating from a chat records the chat's account unless it is mid-turn", async () => {
  const { routes, calls } = setup();
  const ok = await post(routes, '/accounts/activate', { id: 'opencode:c1', threadId: 't1' });
  assert.equal(ok.status, 200);
  assert.deepEqual(
    calls.filter((c) => c[0] === 'chat'),
    [['chat', 't1', 'opencode:c1']],
  );
  const busy = setup({ busy: true });
  assert.equal((await post(busy.routes, '/accounts/activate', { id: 'opencode:c1', threadId: 't1' })).status, 409);
  assert.equal(busy.calls.length, 0);
});

test('a module error becomes a 400 with its message', async () => {
  const routes = createOpenCodeAccountRoutes({
    accounts: {
      connectKey: async () => {
        throw Error('Paste the API key for this provider.');
      },
    },
    parseBody: JSON.parse,
    running: () => true,
    chatIsBusy: () => false,
    setChatAccount() {},
  });
  const result = await routes.handle('POST', '/accounts/opencode/key', '{}');
  assert.deepEqual([result.status, result.data.error], [400, 'Paste the API key for this provider.']);
});
