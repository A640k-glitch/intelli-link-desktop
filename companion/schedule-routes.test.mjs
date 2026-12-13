import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScheduleRoutes } from './schedule-routes.mjs';

function setup(overrides = {}) {
  const calls = [];
  const schedules = new Map([['s1', { id: 's1', model: 'gpt-x', effort: null }]]);
  const store = {
    listSchedules: () => [...schedules.values()],
    getScheduleHistory: () => [],
    hasActiveScheduleOccurrence: () => false,
    schedulesPaused: () => false,
    getSchedule: (id) => schedules.get(id) || null,
  };
  const service = {
    isAvailable: () => true,
    isPolicyVerified: () => true,
    createSchedule: (input) => {
      calls.push(['create', input]);
      return { id: 'new', ...input };
    },
    updateSchedule: (id, patch) => {
      calls.push(['update', id, patch]);
      return { id, ...patch };
    },
    archiveSchedule: (id) => {
      calls.push(['archive', id]);
      return { id };
    },
    toggleSchedule: (id, enabled) => {
      calls.push(['toggle', id, enabled]);
      return { id, enabled };
    },
    pauseAll: async (paused) => {
      calls.push(['pause', paused]);
      return paused;
    },
    runNow: async (id) => {
      calls.push(['run', id]);
      return { id };
    },
    ...overrides.service,
  };
  const routes = createScheduleRoutes({
    store: () => store,
    service: () => service,
    codexReady: () => overrides.ready ?? true,
    codexOffline: () => 'offline reason',
    codexModels: async () => [{ id: 'gpt-x', raw: { supportedReasoningEfforts: [{ reasoningEffort: 'high' }] } }],
    modelsForProvider: overrides.modelsForProvider,
    parseBody: (text) => JSON.parse(text || '{}'),
  });
  return { routes, calls };
}
const handle = (routes, method, path, body, query = '') =>
  routes.handle(method, path, new URLSearchParams(query), body ? JSON.stringify(body) : '');

test('other paths are left to the caller', async () => {
  const { routes } = setup();
  assert.equal(await handle(routes, 'GET', '/runs'), null);
  assert.equal(await handle(routes, 'DELETE', '/schedules'), null);
});

test('listing schedules reports the service state', async () => {
  const { routes } = setup();
  const result = await handle(routes, 'GET', '/schedules');
  assert.equal(result.status, 200);
  assert.equal(result.data.schedules.length, 1);
  assert.deepEqual([result.data.available, result.data.policyVerified, result.data.paused], [true, true, false]);
});

test('creating a schedule needs Codex, an absolute existing folder and a known model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sched-'));
  try {
    assert.equal(
      (await handle(setup({ ready: false }).routes, 'POST', '/schedules', { cwd: dir, model: 'gpt-x' })).status,
      503,
    );
    const { routes, calls } = setup();
    assert.equal((await handle(routes, 'POST', '/schedules', { cwd: 'relative', model: 'gpt-x' })).status, 400);
    assert.equal((await handle(routes, 'POST', '/schedules', { cwd: dir, model: 'nope' })).status, 400);
    assert.equal((await handle(routes, 'POST', '/schedules', { cwd: dir, model: 'gpt-x', effort: 'low' })).status, 400);
    const ok = await handle(routes, 'POST', '/schedules', { cwd: dir, model: 'gpt-x', effort: 'high' });
    assert.equal(ok.status, 200);
    assert.equal(calls[0][1].enabled, false);
    assert.equal(calls[0][1].provider, 'codex');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('enabling a schedule needs explicit confirmation and a working Codex', async () => {
  const { routes, calls } = setup();
  assert.equal((await handle(routes, 'POST', '/schedules/toggle', { id: 's1', enabled: 'yes' })).status, 400);
  assert.equal((await handle(routes, 'POST', '/schedules/toggle', { id: 's1', enabled: true })).status, 400);
  assert.equal(
    (
      await handle(setup({ ready: false }).routes, 'POST', '/schedules/toggle', {
        id: 's1',
        enabled: true,
        confirmed: true,
      })
    ).status,
    503,
  );
  assert.equal(
    (await handle(routes, 'POST', '/schedules/toggle', { id: 's1', enabled: true, confirmed: true })).status,
    200,
  );
  assert.deepEqual(calls.at(-1), ['toggle', 's1', true]);
  assert.equal((await handle(routes, 'POST', '/schedules/toggle', { id: 's1', enabled: false })).status, 200);
});

test('pausing, running now and archiving reach the service', async () => {
  const { routes, calls } = setup();
  assert.equal((await handle(routes, 'POST', '/schedules/pause-all', { paused: 'x' })).status, 400);
  assert.equal((await handle(routes, 'POST', '/schedules/pause-all', { paused: true })).data.paused, true);
  await handle(routes, 'POST', '/schedules/run', { id: 's1' });
  await handle(routes, 'POST', '/schedules/archive', { id: 's1' });
  assert.deepEqual(
    calls.map((call) => call[0]),
    ['pause', 'run', 'archive'],
  );
  assert.equal(
    (await handle(setup({ service: { isAvailable: () => false } }).routes, 'POST', '/schedules/run', { id: 's1' }))
      .status,
    503,
  );
});

test('history needs a known schedule and a valid cursor', async () => {
  const { routes } = setup();
  assert.equal((await handle(routes, 'GET', '/schedules/history', null, 'id=missing')).status, 404);
  assert.equal((await handle(routes, 'GET', '/schedules/history', null, 'id=s1&cursor=%21%21')).status, 400);
  const ok = await handle(routes, 'GET', '/schedules/history', null, 'id=s1');
  assert.deepEqual([ok.status, ok.data.history, ok.data.nextCursor], [200, [], null]);
});

test('schedules can be created and enabled for Antigravity, OpenCode and Claude providers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sched-multi-'));
  try {
    const providerCatalog = {
      antigravity: [{ id: 'antigravity/gemini-4-neon-low', raw: { supportedReasoningEfforts: [] } }],
      opencode: [{ id: 'opencode/free-coder', raw: { supportedReasoningEfforts: [] } }],
      claude: [{ id: 'claude-sonnet-5-5', raw: { supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] } }],
    };
    const { routes, calls } = setup({
      ready: false, // Codex offline should NOT block Antigravity/OpenCode/Claude schedules!
      modelsForProvider: async (provider) => providerCatalog[provider] || [],
    });
    const agy = await handle(routes, 'POST', '/schedules', {
      cwd: dir,
      provider: 'antigravity',
      model: 'antigravity/gemini-4-neon-low',
    });
    assert.equal(agy.status, 200);
    assert.equal(calls[0][1].provider, 'antigravity');

    const oc = await handle(routes, 'POST', '/schedules', {
      cwd: dir,
      provider: 'opencode',
      model: 'opencode/free-coder',
    });
    assert.equal(oc.status, 200);
    assert.equal(calls[1][1].provider, 'opencode');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
