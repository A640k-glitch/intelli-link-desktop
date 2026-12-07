import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createAccountStore } from './accounts.mjs';

async function store(t) {
  const dir = await mkdtemp(join(tmpdir(), 'il-accounts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, accounts: createAccountStore(dir) };
}

test('accounts are labelled from their email, tagged with distinct colours, and the first one is active', async t => {
  const { accounts } = await store(t);
  const work = await accounts.add({ provider: 'claude', kind: 'subscription', secret: 'sk-ant-oat01-' + 'a'.repeat(40), email: 'ada@work.example' });
  const personal = await accounts.add({ provider: 'claude', kind: 'api_key', secret: 'sk-ant-api03-' + 'b'.repeat(40) });
  assert.equal(work.label, 'ada@work.example');
  assert.match(personal.label, /API key ····bbbb/);
  assert.notEqual(work.color, personal.color);
  assert.equal((await accounts.active('claude')).id, work.id);
  assert.equal('secret' in work, false, 'listings never carry the secret');
});

test('a label and colour can be edited, and switching the active account keeps both accounts', async t => {
  const { accounts } = await store(t);
  const a = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{}}', email: 'a@example.com' });
  const b = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{}}', email: 'b@example.com' });
  await accounts.update(b.id, { label: 'Client work', color: '#f0c37a' });
  await accounts.setActive('codex', b.id);
  const listed = await accounts.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.find(x => x.id === b.id).label, 'Client work');
  assert.equal(listed.find(x => x.id === b.id).color, '#f0c37a');
  assert.equal((await accounts.active('codex')).id, b.id);
  assert.equal(await accounts.secret(a.id), '{"tokens":{}}');
});

test('secrets are not stored in the account list and removing the active account falls back to another', async t => {
  const { dir, accounts } = await store(t);
  const secret = 'sk-ant-api03-' + 'c'.repeat(40);
  const a = await accounts.add({ provider: 'claude', kind: 'api_key', secret });
  const b = await accounts.add({ provider: 'claude', kind: 'api_key', secret: 'sk-ant-api03-' + 'd'.repeat(40) });
  assert.ok(!(await readFile(join(dir, 'accounts.json'), 'utf8')).includes(secret));
  await accounts.remove(a.id);
  assert.equal((await accounts.active('claude')).id, b.id);
  await assert.rejects(accounts.update('missing', { label: 'x' }), /no longer exists/);
  await assert.rejects(accounts.update(b.id, { color: 'red; background:url(x)' }), /colour/);
});

test('adding the same key again refreshes the existing account instead of duplicating it', async t => {
  const { accounts } = await store(t);
  const first = await accounts.add({ provider: 'codex', kind: 'api_key', secret: '{"OPENAI_API_KEY":"sk-1"}', fingerprint: 'fp-1' });
  const again = await accounts.add({ provider: 'codex', kind: 'api_key', secret: '{"OPENAI_API_KEY":"sk-1"}', fingerprint: 'fp-1' });
  assert.equal(again.id, first.id);
  assert.equal((await accounts.list('codex')).length, 1);
});
