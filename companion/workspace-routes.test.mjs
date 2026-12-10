import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceRoutes } from './workspace-routes.mjs';

async function setup(over = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ws-routes-'));
  const deps = {
    CODEX_HOME: home,
    parseBody: (text) => JSON.parse(text || '{}'),
    startTeamChat: async (input) => ({ started: input.name }),
    ...over,
  };
  const routes = createWorkspaceRoutes(() => deps);
  return {
    home,
    call: (method, path, body) => routes.handle(method, path, JSON.stringify(body || {})),
    done: () => rm(home, { recursive: true, force: true }),
  };
}

test('other paths are not handled', async () => {
  const t = await setup();
  assert.equal(await t.call('GET', '/runs'), null);
  await t.done();
});

test('folder/verify accepts only an existing absolute folder', async () => {
  const t = await setup();
  assert.equal((await t.call('POST', '/folder/verify', { path: 'relative' })).status, 400);
  assert.equal((await t.call('POST', '/folder/verify', { path: join(t.home, 'missing') })).status, 400);
  const file = join(t.home, 'a.txt');
  await writeFile(file, 'x');
  assert.equal((await t.call('POST', '/folder/verify', { path: file })).status, 400);
  const ok = await t.call('POST', '/folder/verify', { path: t.home });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.verified, true);
  await t.done();
});

test('activity returns the last records, or none when there is no log', async () => {
  const t = await setup();
  assert.deepEqual((await t.call('GET', '/activity')).data, { records: [] });
  await mkdir(join(t.home, 'intelli-link'));
  const lines = Array.from({ length: 60 }, (_, i) => JSON.stringify({ n: i }));
  await writeFile(join(t.home, 'intelli-link', 'activity.jsonl'), `${lines.join('\n')}\n`);
  const { records } = (await t.call('GET', '/activity')).data;
  assert.equal(records.length, 50);
  assert.equal(records.at(-1).n, 59);
  await t.done();
});

test('teams passes the body to startTeamChat', async () => {
  const t = await setup();
  assert.deepEqual((await t.call('POST', '/teams', { name: 'a' })).data, { started: 'a' });
  await t.done();
});
