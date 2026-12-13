import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunsRoutes } from './runs-routes.mjs';

function setup(over = {}) {
  const log = [];
  const state = { child: {}, codexExit: null };
  const deps = {
    FULL_ACCESS_UNCONFIRMED: 'Confirm full access.',
    parseBody: (text) => JSON.parse(text || '{}'),
    listRuns: () => [
      { id: 'a', startedAt: '2026-01-01T00:00:00Z', threadId: 'th1' },
      { id: 'b', startedAt: '2026-01-03T00:00:00Z' },
    ],
    providerRuns: new Map([['p', { id: 'p', startedAt: '2026-01-02T00:00:00Z' }]]),
    providerRunSnapshot: (run) => run,
    providerForModel: (model) => (String(model).startsWith('claude') ? 'claude' : 'codex'),
    codexPermissionMode: () => 'ask',
    readLibraryConfig: async () => ({}),
    readClaudePermissionMode: async () => 'acceptEdits',
    modelsForProvider: async () => [{ id: 'claude-x' }],
    usageGate: { check: () => null },
    usageBlocked: () => null,
    launchProviderRun: async (input, provider) => ({ launched: provider, model: input.model }),
    refreshCodexUsage: async () => {},
    codexModels: async () => [{ id: 'gpt', raw: { supportedReasoningEfforts: [{ reasoningEffort: 'low' }] } }],
    agentInstructionsFor: async () => 'brain',
    launchRun: async (input) => ({ codexRun: input.model, mode: input.permissionMode }),
    rpc: async (...args) => log.push(['rpc', args[0]]),
    persistRuns: () => log.push(['persist']),
    clearFinishedRuns: () => ({ cleared: 2 }),
    loadedCodexThreads: new Set(['th1']),
    removeRunWorktree: async (id) => ({ removed: id }),
    interruptProviderRun: async () => null,
    interruptRun: async (id) => ({ interrupted: id }),
    ...over,
    get child() {
      return state.child;
    },
    get codexExit() {
      return state.codexExit;
    },
  };
  const routes = createRunsRoutes(() => deps);
  const call = (method, path, body) => routes.handle(method, path, new URLSearchParams(), JSON.stringify(body || {}));
  return { call, log, state, deps };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs/other'), null);
  assert.equal(await setup().call('GET', '/threads'), null);
});

test('the list merges Codex and provider runs, newest first', async () => {
  const { data } = await setup().call('GET', '/runs');
  assert.deepEqual(
    data.runs.map((run) => run.id),
    ['b', 'p', 'a'],
  );
});

test('a full-access run needs confirmation; a Claude run goes to the provider launcher', async () => {
  const full = setup({ codexPermissionMode: () => 'full' });
  const refused = await full.call('POST', '/runs', { provider: 'codex', model: 'gpt' });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'full-access-confirmation');
  const claude = await setup().call('POST', '/runs', { model: 'claude-x' });
  assert.deepEqual(claude, { status: 200, data: { launched: 'claude', model: 'claude-x' } });
});

test('a provider over its usage limit stops the run before it launches', async () => {
  const blocked = { status: 429, data: { error: 'limit' } };
  const { call } = setup({ usageBlocked: () => blocked });
  assert.equal(await call('POST', '/runs', { provider: 'claude', model: 'claude-x' }), blocked);
});

test('a Codex run: offline 503, unknown model or effort 400, otherwise launched with the saved permission mode', async () => {
  const offline = setup();
  offline.state.child = null;
  offline.state.codexExit = 'exited';
  assert.deepEqual(await offline.call('POST', '/runs', { provider: 'codex' }), {
    status: 503,
    data: { error: 'exited' },
  });
  const ok = setup();
  assert.equal((await ok.call('POST', '/runs', { provider: 'codex', model: 'nope' })).status, 400);
  assert.equal((await ok.call('POST', '/runs', { provider: 'codex', model: 'gpt', effort: 'high' })).status, 400);
  const run = await ok.call('POST', '/runs', { provider: 'codex', model: 'gpt', effort: 'low' });
  assert.deepEqual(run, { status: 200, data: { codexRun: 'gpt', mode: 'ask' } });
  assert.ok(ok.log.some((entry) => entry[0] === 'persist'));
});

test('clear, remove-worktree and interrupt', async () => {
  let removed = null;
  const { call, log } = setup({
    removeRunWorktree: async (id) => {
      removed = id;
      return { removed: id };
    },
  });
  assert.deepEqual((await call('POST', '/runs/clear')).data, { cleared: 2 });
  assert.deepEqual((await call('POST', '/runs/remove-worktree', { id: 'a' })).data, { removed: 'a' });
  assert.equal(removed, 'a', 'the route delegates removal to the companion helper');
  assert.ok(!log.some((entry) => entry[0] === 'rpc'), 'the route does not talk to Codex itself');
  assert.deepEqual((await call('POST', '/runs/interrupt', { id: 'a' })).data, { interrupted: 'a' });
  const provider = setup({ interruptProviderRun: async () => ({ provider: true }) });
  assert.deepEqual((await provider.call('POST', '/runs/interrupt', { id: 'p' })).data, { provider: true });
});

test('pending requests follow the live thread and turn without persisting prompt details', async () => {
  const run = { id: 'a', state: 'working', threadId: 't', turnId: 'current' };
  const pending = [{ params: { threadId: 't', turnId: 'current', command: 'private' } }];
  const { call } = setup({ listRuns: () => [run], providerRuns: new Map(), pendingRequests: () => pending });
  const read = async () => (await call('GET', '/runs')).data.runs[0];
  assert.deepEqual(await read(), { ...run, pendingApproval: true });
  assert.equal(run.pendingApproval, undefined);
  pending[0].params.turnId = 'old';
  assert.deepEqual(await read(), run);
  pending[0].params = { threadId: 'other' };
  assert.deepEqual(await read(), run);
  pending.length = 0;
  assert.deepEqual(await read(), run);
});
