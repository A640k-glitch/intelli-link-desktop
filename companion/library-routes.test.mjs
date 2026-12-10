import assert from 'node:assert/strict';
import test from 'node:test';
import { createLibraryRoutes } from './library-routes.mjs';

function setup(over = {}) {
  const calls = [];
  const deps = {
    EXTRA_ROOT_LIMITS: {},
    activeRoots: async (cwd) => ({ cwd: cwd ?? null }),
    parseBody: (text) => JSON.parse(text || '{}'),
    safeDir: async (path) => path.includes('ok'),
    scanCapabilities: async (_fresh, cwd) => [
      { type: 'skill', name: `s-${cwd ?? 'none'}` },
      { type: 'plugin', name: 'p' },
    ],
    sourceSummary: async () => ({ summary: true }),
    syncSkillsRoots: async () => calls.push('sync'),
    unsafeExtraRoot: (path) => (path.includes('bad') ? 'That folder is not allowed.' : null),
    writeSources: async (extra) => extra,
    resetCapabilityCache: () => calls.push('reset'),
    ...over,
  };
  const routes = createLibraryRoutes(() => deps);
  return {
    call: (m, p, body, query = '') => routes.handle(m, p, new URLSearchParams(query), JSON.stringify(body || {})),
    calls,
  };
}

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
});

test('saving sources rejects relative, missing and unsafe folders', async () => {
  const t = setup();
  assert.equal((await t.call('POST', '/sources', { skills: 'relative' })).status, 400);
  assert.equal((await t.call('POST', '/sources', { skills: 'C:\\gone' })).status, 400);
  const unsafe = await t.call('POST', '/sources', { plugins: 'C:\\ok\\bad' });
  assert.equal(unsafe.status, 400);
  assert.equal(unsafe.data.error, 'That folder is not allowed.');
  assert.deepEqual(t.calls, []);
});

test('saving good sources clears the capability cache and resyncs the skill roots', async () => {
  const t = setup();
  const result = await t.call('POST', '/sources', { extra: { skills: 'C:\\ok\\skills' } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { saved: true, extra: { skills: 'C:\\ok\\skills' }, summary: true });
  assert.deepEqual(t.calls, ['reset', 'sync']);
});

test('skills lists only skills for the asked folder, capabilities lists everything', async () => {
  const t = setup();
  const skills = (await t.call('GET', '/skills', null, 'cwd=C%3A%5Cp')).data;
  assert.deepEqual(skills.skills, [{ type: 'skill', name: 's-C:\\p' }]);
  assert.deepEqual(skills.roots, { cwd: 'C:\\p' });
  assert.equal((await t.call('GET', '/capabilities')).data.data.length, 2);
  assert.equal((await t.call('GET', '/sources')).data.summary, true);
});
