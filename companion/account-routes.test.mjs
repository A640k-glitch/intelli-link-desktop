import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountRoutes } from './account-routes.mjs';

function setup({ accounts = {}, busy = false, chat = null, openCodeRunning = false, openCode = {} } = {}) {
  const log = [];
  const removed = new Set();
  const store = {
    get: async (id) => accounts[id] || null,
    update: async (id, change) => {
      log.push(['update', id, change]);
      return { id, ...change };
    },
    remove: async (id) => {
      removed.add(id);
      log.push(['remove', id]);
    },
    setActive: async (provider, id) => log.push(['setActive', provider, id]),
    active: async (provider) =>
      Object.values(accounts).find((a) => a.provider === provider && !removed.has(a.id)) || null,
    add: async (input) => {
      log.push(['add', input.provider, input.kind, input.fingerprint]);
      return { id: 'new' };
    },
  };
  const routes = createAccountRoutes({
    accountStore: store,
    parseBody: (text) => JSON.parse(text || '{}'),
    claudeLogout: async () => log.push(['claudeLogout']),
    forgetSecret: (id) => log.push(['forget', id]),
    resetClaudeStatus: () => log.push(['resetStatus']),
    clearClaudeUsage: () => log.push(['clearUsage']),
    codexBusy: () => busy,
    switchCodexAccount: async (id) => {
      log.push(['switchCodex', id]);
      return { id };
    },
    codexSignOut: async () => log.push(['codexSignOut']),
    getChat: (id) => (chat && id === 't1' ? chat : null),
    setChatAccount: (_chat, id) => log.push(['chatAccount', id]),
    claudeAuthStatus: async () => log.push(['claudeAuthStatus']),
    refreshClaudeUsage: async () => log.push(['refreshUsage']),
    openCodeAccounts: openCode,
    opencodeServiceRunning: () => openCodeRunning,
    currentClaudeUsage: (id) => ({ forAccount: id }),
  });
  const post = (path, body) => routes.handle('POST', path, JSON.stringify(body));
  return { routes, post, log, store };
}

test('only POST account routes are handled', async () => {
  const { routes } = setup();
  assert.equal(await routes.handle('GET', '/accounts/update', ''), null);
  assert.equal(await routes.handle('POST', '/accounts/other', '{}'), null);
});

test('update saves the name and colour and refreshes the Claude status', async () => {
  const { post, log } = setup();
  const result = await post('/accounts/update', { id: 'a', label: 'Work', color: '#111111' });
  assert.deepEqual(result, { status: 200, data: { id: 'a', label: 'Work', color: '#111111' } });
  assert.deepEqual(log.at(-1), ['resetStatus']);
});

test('remove signs a Claude Code login out, forgets the secret and drops the usage', async () => {
  const { post, log } = setup({ accounts: { c: { id: 'c', provider: 'claude', kind: 'cli' } } });
  assert.deepEqual((await post('/accounts/remove', { id: 'c' })).data, { removed: true });
  assert.deepEqual(
    log.map((entry) => entry[0]),
    ['claudeLogout', 'remove', 'forget', 'resetStatus', 'clearUsage'],
  );
});

test('removing the active Codex account moves to the next one, or signs out', async () => {
  const active = { id: 'x', provider: 'codex', kind: 'chatgpt', active: true };
  const next = setup({ accounts: { x: active, y: { id: 'y', provider: 'codex' } } });
  await next.post('/accounts/remove', { id: 'x' });
  assert.ok(next.log.some((entry) => entry[0] === 'switchCodex' && entry[1] === 'y'));
  const alone = setup({ accounts: { x: active } });
  await alone.post('/accounts/remove', { id: 'x' });
  assert.ok(alone.log.some((entry) => entry[0] === 'codexSignOut'));
});

test('removing the active Codex account is refused mid-turn', async () => {
  const { post, log } = setup({ accounts: { x: { id: 'x', provider: 'codex', active: true } }, busy: true });
  assert.equal((await post('/accounts/remove', { id: 'x' })).status, 409);
  assert.equal(
    log.some((entry) => entry[0] === 'remove'),
    false,
  );
});

test('activate: unknown account 404, working chat 409, Claude and Codex switch, the chat follows', async () => {
  const accounts = { c: { id: 'c', provider: 'claude' }, x: { id: 'x', provider: 'codex' } };
  assert.equal((await setup({ accounts }).post('/accounts/activate', { id: 'nope' })).status, 404);
  assert.equal(
    (await setup({ accounts, chat: { state: 'working' } }).post('/accounts/activate', { id: 'c', threadId: 't1' }))
      .status,
    409,
  );
  const claude = setup({ accounts, chat: { state: 'idle' } });
  assert.equal((await claude.post('/accounts/activate', { id: 'c', threadId: 't1' })).status, 200);
  assert.deepEqual(claude.log.slice(0, 3), [['setActive', 'claude', 'c'], ['clearUsage'], ['chatAccount', 'c']]);
  const codex = setup({ accounts });
  await codex.post('/accounts/activate', { id: 'x' });
  assert.deepEqual(codex.log[0], ['switchCodex', 'x']);
});

test('an OpenAI key must look like one, waits for a running turn and is never echoed', async () => {
  const bad = setup();
  assert.equal((await bad.post('/accounts/openai-key', { key: 'nope' })).status, 400);
  const key = `sk-${'a'.repeat(30)}`;
  assert.equal((await setup({ busy: true }).post('/accounts/openai-key', { key })).status, 409);
  const ok = setup();
  const result = await ok.post('/accounts/openai-key', { key, label: 'Mine' });
  assert.equal(result.status, 200);
  assert.equal(JSON.stringify(result).includes(key), false);
  assert.equal(ok.log[0][0], 'add');
  assert.match(ok.log[0][3], /^[0-9a-f]{16}$/);
});

test('GET /accounts lists ours, adds the OpenCode ones while it runs, and reports the active Claude usage', async () => {
  const claude = { id: 'c1', provider: 'claude', active: true };
  const off = setup({ accounts: { c1: claude } });
  off.store.list = async () => [claude];
  off.store.palette = ['red'];
  const offResult = await off.routes.handle('GET', '/accounts', '');
  assert.deepEqual(offResult.data.accounts, [claude]);
  assert.deepEqual(offResult.data.claudeLimits, { forAccount: 'c1' });
  assert.equal(offResult.data.openCodeAvailable, false);

  const on = setup({
    openCodeRunning: true,
    openCode: { list: async () => [{ id: 'opencode:local' }], limits: async () => ({ ok: 1 }) },
  });
  on.store.list = async () => [];
  const onResult = await on.routes.handle('GET', '/accounts', '');
  assert.deepEqual(onResult.data.accounts, [{ id: 'opencode:local' }]);
  assert.deepEqual(onResult.data.openCodeLimits, { ok: 1 });
  assert.equal(onResult.data.openCodeAvailable, true);
});

test('a failing OpenCode lookup shows no OpenCode accounts instead of failing the list', async () => {
  const t = setup({
    openCodeRunning: true,
    openCode: {
      list: async () => {
        throw new Error('down');
      },
      limits: async () => {
        throw new Error('down');
      },
    },
  });
  t.store.list = async () => [];
  const result = await t.routes.handle('GET', '/accounts', '');
  assert.deepEqual(result.data.accounts, []);
  assert.equal(result.data.openCodeLimits, null);
});
