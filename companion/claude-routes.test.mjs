import assert from 'node:assert/strict';
import test from 'node:test';
import { createClaudeRoutes } from './claude-routes.mjs';

function setup() {
  const log = [];
  const routes = createClaudeRoutes({
    parseBody: (text) => JSON.parse(text || '{}'),
    authStatus: async (refresh) => ({ refresh }),
    startLogin: async (mode) => ({ login: mode }),
    startSetupToken: async () => ({ setup: true }),
    saveToken: async (token, label) => ({ token: Boolean(token), label }),
    saveKey: async (key, label) => ({ key: Boolean(key), label }),
    clearAuth: async () => ({ cleared: true }),
    writeConfig: async (change) => log.push(['write', change]),
    resetStatus: () => log.push(['reset']),
  });
  const call = (method, path, body = {}) => routes.handle(method, path, new URLSearchParams(), JSON.stringify(body));
  return { routes, call, log };
}

test('status passes the refresh flag; unrelated paths are not handled', async () => {
  const { routes } = setup();
  const fresh = await routes.handle('GET', '/claude/status', new URLSearchParams('refresh=true'), '');
  assert.deepEqual(fresh, { status: 200, data: { refresh: true } });
  assert.equal(await routes.handle('GET', '/claude/other', new URLSearchParams(), ''), null);
  assert.equal(await routes.handle('GET', '/claude/login', new URLSearchParams(), ''), null);
});

test('login picks the console or Claude.ai flow; setup token, token, key and logout run their action', async () => {
  const { call } = setup();
  assert.deepEqual((await call('POST', '/claude/login', { mode: 'console' })).data, { login: 'console' });
  assert.deepEqual((await call('POST', '/claude/login', { mode: 'x' })).data, { login: 'claudeai' });
  assert.deepEqual((await call('POST', '/claude/setup-token')).data, { setup: true });
  assert.deepEqual((await call('POST', '/claude/token', { token: 't', label: 'L' })).data, { token: true, label: 'L' });
  assert.deepEqual((await call('POST', '/claude/key', { key: 'k' })).data, { key: true, label: undefined });
  assert.deepEqual((await call('POST', '/claude/logout')).data, { cleared: true });
});

test('config accepts only known permission modes, saves, and refreshes the status', async () => {
  const { call, log } = setup();
  assert.equal((await call('POST', '/claude/config', { permissionMode: 'rm -rf' })).status, 400);
  assert.deepEqual(log, []);
  const ok = await call('POST', '/claude/config', { permissionMode: 'plan' });
  assert.deepEqual(ok, { status: 200, data: { saved: true, permissionMode: 'plan' } });
  assert.deepEqual(log, [['write', { claudePermissionMode: 'plan' }], ['reset']]);
});
