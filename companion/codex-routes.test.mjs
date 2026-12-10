import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexRoutes } from './codex-routes.mjs';

function setup(over = {}) {
  const log = [];
  const state = { child: {}, codexExit: null, config: {} };
  const logins = new Map();
  const deps = {
    parseBody: (text) => JSON.parse(text || '{}'),
    claudePath: 'claude.exe',
    codexAccount: async () => ({ account: { type: 'chatgpt', planType: 'plus', email: 'a@b.c' } }),
    codexModels: async () => [{ id: 'gpt' }],
    claudeAuthStatus: async () => ({
      signedIn: true,
      authMethod: 'cli',
      detail: 'ok',
      models: [{ id: 'gpt' }, { id: 'claude-x' }],
    }),
    codexPermissionMode: (config) => config.codexPermissionMode || 'ask',
    readLibraryConfig: async () => state.config,
    writeLibraryConfig: async (change) => Object.assign(state.config, change),
    rpc: async (method) => {
      log.push(['rpc', method]);
      if (method === 'account/login/start') return state.loginResult;
      return { rate: 1 };
    },
    snapshotCodexAccount: async () => log.push(['snapshot']),
    codexLogins: logins,
    recordCodexLogin: (id, status, message) => logins.set(id, { loginId: id, status, message }),
    resetAccountCache: () => log.push(['resetAccount']),
    resetModelsCache: () => log.push(['resetModels']),
    loginResult: null,
    ...over,
    get child() {
      return state.child;
    },
    get codexExit() {
      return state.codexExit;
    },
  };
  const routes = createCodexRoutes(() => deps);
  const call = (method, path, body, query = '') =>
    routes.handle(method, path, new URLSearchParams(query), JSON.stringify(body || {}));
  return { call, log, state, logins };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/threads'), null);
});

test('the account route merges Claude models without duplicates and reports the Claude sign-in', async () => {
  const { data } = await setup().call('GET', '/codex-account');
  assert.deepEqual(data.models, [{ id: 'gpt' }, { id: 'claude-x' }]);
  assert.deepEqual([data.type, data.plan, data.email], ['chatgpt', 'plus', 'a@b.c']);
  assert.deepEqual(data.claude, { installed: true, signedIn: true, authMethod: 'cli', detail: 'ok' });
});

test('rate limits are null while Codex is offline', async () => {
  const { call, state } = setup();
  assert.deepEqual((await call('GET', '/rate-limits')).data, { rate: 1 });
  state.child = null;
  assert.deepEqual(await call('GET', '/rate-limits'), { status: 200, data: null });
});

test('login: offline 503, a bad reply 502, a good reply records a pending sign-in', async () => {
  const offline = setup();
  offline.state.child = null;
  offline.state.codexExit = 'gone';
  assert.deepEqual(await offline.call('POST', '/codex-login'), { status: 503, data: { error: 'gone' } });
  const bad = setup({ rpc: async () => ({ loginId: 'l1' }) });
  assert.equal((await bad.call('POST', '/codex-login')).status, 502);
  const good = setup({
    rpc: async () => ({ loginId: 'l1', verificationUrl: 'https://x/y', userCode: 'AB-CD' }),
  });
  const result = await good.call('POST', '/codex-login');
  assert.deepEqual(result.data, { loginId: 'l1', verificationUrl: 'https://x/y', userCode: 'AB-CD' });
  assert.equal(good.logins.get('l1').status, 'pending');
  assert.ok(good.log.some((entry) => entry[0] === 'resetAccount'));
});

test('login status and cancel', async () => {
  const { call, logins, log } = setup();
  assert.deepEqual((await call('GET', '/codex-login/status', null, 'id=zz')).data, {
    loginId: 'zz',
    status: 'unknown',
  });
  logins.set('l1', { loginId: 'l1', status: 'pending' });
  await call('POST', '/codex-login/cancel', { loginId: 'l1' });
  assert.equal(logins.get('l1').status, 'failed');
  assert.ok(log.some((entry) => entry[1] === 'account/login/cancel'));
});

test('logout clears both caches; the permission mode is validated and saved', async () => {
  const { call, log, state } = setup();
  assert.equal((await call('POST', '/codex-logout')).status, 200);
  assert.deepEqual(
    log.filter((entry) => entry[0].startsWith('reset')).map((entry) => entry[0]),
    ['resetAccount', 'resetModels'],
  );
  assert.equal((await call('POST', '/codex/config', { permissionMode: 'root' })).status, 400);
  assert.deepEqual((await call('POST', '/codex/config', { permissionMode: 'full' })).data, {
    saved: true,
    permissionMode: 'full',
  });
  assert.equal((await call('GET', '/codex/config')).data.permissionMode, 'full');
  assert.equal(state.config.codexPermissionMode, 'full');
});
