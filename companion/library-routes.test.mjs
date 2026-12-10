import assert from 'node:assert/strict';
import { link, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { startTestCompanion } from './test-harness.mjs';

test('a skill can be created, opened and saved through the real companion, and linked or outside files are refused', {
  timeout: 90_000,
}, async (t) => {
  const { request, base } = await startTestCompanion(t);
  const created = await request('/capability', { type: 'skill', name: 'Route Demo' });
  assert.equal(created.status, 201);
  const path = created.body.capability.path;
  const opened = await request(`/capability?path=${encodeURIComponent(path)}`);
  assert.equal(opened.status, 200);
  const saved = await request(
    '/capability',
    { path, content: `${opened.body.content}\nmore`, original: opened.body.content },
    'PUT',
  );
  assert.equal(saved.status, 200);
  assert.match((await request(`/capability?path=${encodeURIComponent(path)}`)).body.content, /more$/);

  await link(path, join(base, 'alias.md'));
  assert.equal((await request(`/capability?path=${encodeURIComponent(path)}`)).status, 403);

  const outside = join(base, 'notes.txt');
  await writeFile(outside, 'x');
  assert.equal((await request(`/capability?path=${encodeURIComponent(outside)}`)).status, 403);
});
