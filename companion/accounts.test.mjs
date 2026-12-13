import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { codexAuthIdentity, createAccountStore } from './accounts.mjs';

async function store(t) {
  const dir = await mkdtemp(join(tmpdir(), 'il-accounts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, accounts: createAccountStore(dir) };
}

test('accounts are labelled from their email, tagged with distinct colours, and the first one is active', async (t) => {
  const { accounts } = await store(t);
  const work = await accounts.add({
    provider: 'claude',
    kind: 'subscription',
    secret: 'sk-ant-oat01-' + 'a'.repeat(40),
    email: 'ada@work.example',
  });
  const personal = await accounts.add({
    provider: 'claude',
    kind: 'api_key',
    secret: 'sk-ant-api03-' + 'b'.repeat(40),
  });
  assert.equal(work.label, 'ada@work.example');
  assert.match(personal.label, /API key ····bbbb/);
  assert.notEqual(work.color, personal.color);
  assert.equal((await accounts.active('claude')).id, work.id);
  assert.equal('secret' in work, false, 'listings never carry the secret');
});

test('a label and colour can be edited, and switching the active account keeps both accounts', async (t) => {
  const { accounts } = await store(t);
  const a = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{}}', email: 'a@example.com' });
  const b = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{}}', email: 'b@example.com' });
  await accounts.update(b.id, { label: 'Client work', color: '#f0c37a' });
  await accounts.setActive('codex', b.id);
  const listed = await accounts.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.find((x) => x.id === b.id).label, 'Client work');
  assert.equal(listed.find((x) => x.id === b.id).color, '#f0c37a');
  assert.equal((await accounts.active('codex')).id, b.id);
  assert.equal(await accounts.secret(a.id), '{"tokens":{}}');
});

test('secrets are not stored in the account list and removing the active account falls back to another', async (t) => {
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

test('adding the same key again refreshes the existing account instead of duplicating it', async (t) => {
  const { accounts } = await store(t);
  const first = await accounts.add({
    provider: 'codex',
    kind: 'api_key',
    secret: '{"OPENAI_API_KEY":"sk-1"}',
    fingerprint: 'fp-1',
  });
  const again = await accounts.add({
    provider: 'codex',
    kind: 'api_key',
    secret: '{"OPENAI_API_KEY":"sk-1"}',
    fingerprint: 'fp-1',
  });
  assert.equal(again.id, first.id);
  assert.equal((await accounts.list('codex')).length, 1);
});

test('ensure creates an editable Antigravity subscription account and preserves label and colour across reloads', async (t) => {
  const { dir, accounts } = await store(t);
  const created = await accounts.ensure({ provider: 'antigravity', kind: 'google' });
  assert.equal(created.provider, 'antigravity');
  assert.equal(created.kind, 'google');
  assert.equal(created.label, 'Antigravity subscription');
  assert.equal(created.active, true);
  assert.match(created.color, /^#[0-9a-f]{6}$/i);

  await accounts.update(created.id, { label: 'Work Antigravity', color: '#60a5fa' });
  const reloaded = createAccountStore(dir);
  const [againA, againB] = await Promise.all([
    reloaded.ensure({ provider: 'antigravity', kind: 'google' }),
    reloaded.ensure({ provider: 'antigravity', kind: 'google' }),
  ]);
  assert.equal(againA.id, created.id);
  assert.equal(againB.id, created.id);
  assert.equal(againA.label, 'Work Antigravity');
  assert.equal(againA.color, '#60a5fa');
  assert.equal((await reloaded.list('antigravity')).length, 1);
});

test('codexAuthIdentity extracts email and stable fingerprint from JWT tokens and RPC account', () => {
  const payload = Buffer.from(
    JSON.stringify({
      email: 'User@Example.com',
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_ABC123' },
    }),
  ).toString('base64url');
  const fakeJwt = `hdr.${payload}.sig`;
  const fromJwt = codexAuthIdentity({ tokens: { id_token: fakeJwt } });
  assert.equal(fromJwt.email, 'User@Example.com');
  assert.equal(fromJwt.fingerprint, 'chatgpt:acct_abc123');

  const fromRpc = codexAuthIdentity({ tokens: { access_token: 'opaque' } }, { accountId: 'acct_XYZ' });
  assert.equal(fromRpc.email, null);
  assert.equal(fromRpc.fingerprint, 'chatgpt:acct_xyz');
});

test('re-snapshotting ChatGPT auth without email updates the existing account instead of spawning duplicates', async (t) => {
  const { accounts } = await store(t);
  const first = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{"a":1}}' });
  await accounts.update(first.id, { label: 'deezy', color: '#b9a6ff' });
  const second = await accounts.add({ provider: 'codex', kind: 'chatgpt', secret: '{"tokens":{"a":2}}' });
  const third = await accounts.add({
    provider: 'codex',
    kind: 'chatgpt',
    secret: '{"tokens":{"a":3}}',
    email: 'deezy@example.com',
    fingerprint: 'chatgpt:acct-1',
  });
  assert.equal(second.id, first.id);
  assert.equal(third.id, first.id);
  assert.equal(third.label, 'deezy');
  assert.equal(third.color, '#b9a6ff');
  assert.equal(third.email, 'deezy@example.com');
  assert.equal(third.fingerprint, 'chatgpt:acct-1');
  assert.equal((await accounts.list('codex')).length, 1);
});

test('loading accounts.json deduplicates unnamed ChatGPT account rows while keeping renamed and active entries', async (t) => {
  const { dir, accounts } = await store(t);
  await writeFile(
    join(dir, 'accounts.json'),
    JSON.stringify({
      accounts: [
        {
          id: 'codex-1',
          provider: 'codex',
          kind: 'chatgpt',
          email: null,
          fingerprint: null,
          label: 'deezy',
          color: '#c6f47c',
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'codex-2',
          provider: 'codex',
          kind: 'chatgpt',
          email: null,
          fingerprint: null,
          label: 'ChatGPT account',
          color: '#7dd3c0',
          createdAt: '2026-01-02T00:00:00Z',
        },
        {
          id: 'codex-3',
          provider: 'codex',
          kind: 'chatgpt',
          email: null,
          fingerprint: null,
          label: 'ChatGPT account',
          color: '#b9a6ff',
          createdAt: '2026-01-03T00:00:00Z',
        },
      ],
      active: { codex: 'codex-3' },
      colours: {},
    }),
    'utf8',
  );
  const listed = await accounts.list('codex');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'codex-1');
  assert.equal(listed[0].label, 'deezy');
  assert.equal(listed[0].active, true);
  // Persisted back to disk so future loads stay clean
  const persisted = JSON.parse(await readFile(join(dir, 'accounts.json'), 'utf8'));
  assert.equal(persisted.accounts.length, 1);
  assert.equal(persisted.active.codex, 'codex-1');
});
