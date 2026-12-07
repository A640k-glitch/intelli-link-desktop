import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSecret, writeSecret } from './secret-file.mjs';

const secret = 'sk-ant-api03-' + 'x'.repeat(40);

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'il-secret-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a saved secret reads back but is not stored as plain text', async t => {
  const file = join(await folder(t), 'anthropic.key');
  await writeSecret(file, secret);
  assert.equal(await readSecret(file), secret);
  assert.ok(!(await readFile(file, 'utf8')).includes(secret));
});

test('a legacy plain-text secret still reads and is protected afterwards', async t => {
  const file = join(await folder(t), 'claude.token');
  await writeFile(file, `${secret}\n`, 'utf8');
  assert.equal(await readSecret(file), secret);
  assert.ok(!(await readFile(file, 'utf8')).includes(secret));
  assert.equal(await readSecret(file), secret);
});

test('a missing secret reads as null', async t => {
  assert.equal(await readSecret(join(await folder(t), 'absent.key')), null);
});
