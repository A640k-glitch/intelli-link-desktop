import assert from 'node:assert/strict';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCapabilityRoutes } from './capability-routes.mjs';

async function withRoutes(run, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cap-routes-'));
  const changes = [];
  const routes = createCapabilityRoutes({
    allowedPath: async (path) => (typeof path === 'string' && path.startsWith(dir) ? path : null),
    createCapability: async (input) => ({ made: input.name }),
    parseBody: (text) => JSON.parse(text || '{}'),
    configFile: join(dir, 'config.toml'),
    maxEdit: 1000,
    onChanged: () => changes.push(1),
    ...overrides,
  });
  const query = (path) => new URLSearchParams({ path });
  try {
    await run({ dir, routes, changes, query });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('other paths and methods are not handled here', async () => {
  await withRoutes(async ({ routes, query }) => {
    assert.equal(await routes.handle('GET', '/state', query('x'), ''), null);
    assert.equal(await routes.handle('DELETE', '/capability', query('x'), ''), null);
  });
});

test('GET opens a file inside the library and refuses one outside', async () => {
  await withRoutes(async ({ dir, routes, query }) => {
    const file = join(dir, 'a.md');
    await writeFile(file, 'hello');
    const ok = await routes.handle('GET', '/capability', query(file), '');
    assert.equal(ok.status, 200);
    assert.equal(ok.data.content, 'hello');
    assert.equal(ok.data.format, 'markdown');
    assert.equal((await routes.handle('GET', '/capability', query('C:\\elsewhere\\x'), '')).status, 403);
  });
});

test('GET refuses a folder, a big file, and a file with other hard links', async () => {
  await withRoutes(async ({ dir, routes, query }) => {
    assert.equal((await routes.handle('GET', '/capability', query(dir), '')).status, 400);
    const big = join(dir, 'big.txt');
    await writeFile(big, 'x'.repeat(2000));
    assert.equal((await routes.handle('GET', '/capability', query(big), '')).status, 413);
    const original = join(dir, 'o.txt');
    await writeFile(original, 'x');
    await link(original, join(dir, 'l.txt'));
    assert.equal((await routes.handle('GET', '/capability', query(original), '')).status, 403);
  });
});

test('PUT saves through the resolved path, reports a change, and refuses stale or invalid saves', async () => {
  await withRoutes(async ({ dir, routes, changes }) => {
    const file = join(dir, 'a.json');
    await writeFile(file, '{}');
    const save = (body) => routes.handle('PUT', '/capability', new URLSearchParams(), JSON.stringify(body));
    const saved = await save({ path: file, content: '{"a":1}', original: '{}' });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.backup, null);
    assert.equal(await readFile(file, 'utf8'), '{"a":1}');
    assert.equal(changes.length, 1);
    assert.equal((await save({ path: file, content: 'x', original: 'stale' })).status, 409);
    assert.equal((await save({ path: file, content: 5 })).status, 400);
    assert.equal((await save({ path: file, content: 'x'.repeat(2000) })).status, 413);
    assert.equal((await save({ path: 'C:\\elsewhere\\x', content: 'x' })).status, 403);
  });
});

test('saving the config file keeps a backup beside it', async () => {
  await withRoutes(async ({ dir, routes }) => {
    const config = join(dir, 'config.toml');
    await writeFile(config, 'old = 1');
    const result = await routes.handle(
      'PUT',
      '/capability',
      new URLSearchParams(),
      JSON.stringify({ path: config, content: 'new = 2' }),
    );
    assert.equal(result.data.backup, `${config}.intelli-link.bak`);
    assert.equal(await readFile(`${config}.intelli-link.bak`, 'utf8'), 'old = 1');
  });
});

test('POST creates a capability', async () => {
  await withRoutes(async ({ routes }) => {
    const result = await routes.handle('POST', '/capability', new URLSearchParams(), JSON.stringify({ name: 'demo' }));
    assert.deepEqual(result, { status: 201, data: { created: true, capability: { made: 'demo' } } });
  });
});
