import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInstructionsRoutes } from './instructions-routes.mjs';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'instr-'));
  const file = join(dir, 'lib', 'instructions.md');
  const routes = createInstructionsRoutes(() => ({
    LIBRARY_DIR: join(dir, 'lib'),
    INSTRUCTIONS_FILE: file,
    MAIN_BRAIN: 'default text',
    parseBody: (text) => JSON.parse(text || '{}'),
    readAgentInstructions: async () => readFile(file, 'utf8').catch(() => 'none yet'),
  }));
  return {
    dir,
    file,
    call: (method, path, body) => routes.handle(method, path, JSON.stringify(body || {})),
    done: () => rm(dir, { recursive: true, force: true }),
  };
}

test('other paths are not handled', async () => {
  const t = await setup();
  assert.equal(await t.call('GET', '/runs'), null);
  assert.equal(await t.call('POST', '/agent-instructions'), null);
  await t.done();
});

test('saving writes the file whole and reading returns it with the defaults', async () => {
  const t = await setup();
  assert.deepEqual((await t.call('GET', '/agent-instructions')).data, {
    content: 'none yet',
    defaults: 'default text',
  });
  assert.deepEqual((await t.call('PUT', '/agent-instructions', { content: 'be brief' })).data, { saved: true });
  assert.equal((await t.call('GET', '/agent-instructions')).data.content, 'be brief');
  assert.deepEqual(await readdir(join(t.dir, 'lib')), ['instructions.md']);
  await t.done();
});

test('instructions must be text under 50 KB', async () => {
  const t = await setup();
  assert.equal((await t.call('PUT', '/agent-instructions', { content: 5 })).status, 400);
  assert.equal((await t.call('PUT', '/agent-instructions', { content: 'x'.repeat(50001) })).status, 400);
  await t.done();
});
