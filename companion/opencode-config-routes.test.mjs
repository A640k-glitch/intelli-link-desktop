import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenCodeConfigRoutes, openCodePermissionMode } from './opencode-config-routes.mjs';

function setup(config = {}) {
  const state = { config };
  const routes = createOpenCodeConfigRoutes({
    parseBody: (text) => JSON.parse(text || '{}'),
    readConfig: async () => state.config,
    writeConfig: async (patch) => {
      state.config = { ...state.config, ...patch };
    },
  });
  return { state, call: (method, path, body) => routes.handle(method, path, body ? JSON.stringify(body) : '') };
}

test('defaults to ask, saves auto, and reads it back', async () => {
  const { state, call } = setup();
  assert.deepEqual(await call('GET', '/opencode/config'), { status: 200, data: { permissionMode: 'ask' } });
  assert.equal((await call('POST', '/opencode/config', { permissionMode: 'auto' })).status, 200);
  assert.equal(state.config.opencodePermissionMode, 'auto');
  assert.equal((await call('GET', '/opencode/config')).data.permissionMode, 'auto');
});

test('rejects unknown modes and ignores other paths', async () => {
  const { state, call } = setup();
  assert.equal((await call('POST', '/opencode/config', { permissionMode: 'full' })).status, 400);
  assert.equal(state.config.opencodePermissionMode, undefined);
  assert.equal(await call('GET', '/other'), null);
  assert.equal(openCodePermissionMode({ opencodePermissionMode: 'junk' }), 'ask');
});
