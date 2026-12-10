import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderRoutes } from './provider-routes.mjs';

function setup(over = {}) {
  const log = [];
  const deps = {
    parseBody: (text) => JSON.parse(text || '{}'),
    providerSummary: async (force) => ({ providers: [], force }),
    usageGate: { list: () => ['blocked'] },
    opencodeServiceRunning: () => true,
    ensureOpenCodeService: async () => ({ ok: true }),
    startOpenCodeEvents: async () => log.push('events'),
    usageSummary: async () => ({ total: 1 }),
    saveAnthropicKey: async (key) => log.push(['key', Boolean(key)]),
    ...over,
  };
  const routes = createProviderRoutes(() => deps);
  const call = (method, path, body, query = '') =>
    routes.handle(method, path, new URLSearchParams(query), JSON.stringify(body || {}));
  return { call, log };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
});

test('providers passes the refresh flag and lists usage blocks; usage summary and OpenCode status', async () => {
  const { call } = setup();
  assert.deepEqual((await call('GET', '/providers', null, 'refresh=true')).data, {
    providers: [],
    force: true,
    usageBlocks: ['blocked'],
  });
  assert.deepEqual((await call('GET', '/usage/summary')).data, { total: 1 });
  assert.deepEqual((await call('GET', '/opencode/status')).data, { running: true });
});

test('starting OpenCode follows the event stream on success and reports a failure as 500', async () => {
  const ok = setup();
  assert.equal((await ok.call('POST', '/opencode/start')).status, 200);
  assert.deepEqual(ok.log, ['events']);
  const failed = setup({ ensureOpenCodeService: async () => ({ ok: false, error: 'no' }) });
  assert.equal((await failed.call('POST', '/opencode/start')).status, 500);
  const thrown = setup({
    ensureOpenCodeService: async () => {
      throw Error('boom');
    },
  });
  assert.deepEqual((await thrown.call('POST', '/opencode/start')).data, { error: 'boom' });
});

test('set-key saves only an Anthropic key', async () => {
  const { call, log } = setup();
  assert.equal((await call('POST', '/set-key', { provider: 'openai', key: 'k' })).status, 400);
  assert.equal((await call('POST', '/set-key', { provider: 'anthropic' })).status, 400);
  assert.equal((await call('POST', '/set-key', { provider: 'anthropic', key: 'k' })).status, 200);
  assert.deepEqual(log, [['key', true]]);
});
