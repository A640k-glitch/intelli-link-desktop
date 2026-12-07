import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CLAUDE_USAGE_URL, fetchClaudeUsage, parseClaudeUsage, readClaudeCliToken, currentClaudeUsage, mergeClaudeUsage } from './claude-usage.mjs';

test('usage windows belong only to the active Claude account', () => {
  const work = { accountId: 'work', at: '2026-12-07T02:00:00Z', five_hour: { usedPercent: 20 } };
  const personal = { accountId: 'personal', at: '2026-12-07T02:01:00Z', seven_day: { usedPercent: 40 } };
  assert.equal(currentClaudeUsage(work, 'personal'), null);
  assert.deepEqual(mergeClaudeUsage(work, personal), personal, 'switching accounts does not merge old windows');
  assert.equal(currentClaudeUsage(personal, 'personal'), personal);
  assert.equal(currentClaudeUsage(personal, null), null);
});

test('usage windows become the popout limit rows keyed like a rate_limit_event', () => {
  const limits = parseClaudeUsage({
    five_hour: { utilization: 12.4, resets_at: '2026-12-07T05:00:00Z' },
    seven_day: { utilization: 100, resets_at: '2026-12-10T00:00:00Z' },
    seven_day_opus: null,
  }, { accountId: 'acc-1', now: new Date('2026-12-07T02:00:00Z') });
  assert.deepEqual(limits.five_hour, { status: 'allowed', resetsAt: '2026-12-07T05:00:00.000Z', usedPercent: 12 });
  assert.deepEqual(limits.seven_day, { status: 'rejected', resetsAt: '2026-12-10T00:00:00.000Z', usedPercent: 100 });
  assert.equal('seven_day_opus' in limits, false);
  assert.equal(limits.accountId, 'acc-1');
  assert.equal(limits.source, 'usage');
});

test('a body without usage windows gives nothing to show', () => {
  assert.equal(parseClaudeUsage({ error: 'nope' }), null);
  assert.equal(parseClaudeUsage(null), null);
});

test('the usage call sends the OAuth token as a bearer with the oauth beta header', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ five_hour: { utilization: 3, resets_at: '2026-12-07T05:00:00Z' } }) }; };
  const limits = await fetchClaudeUsage('tok-123', { fetch, accountId: 'acc-2' });
  assert.equal(calls[0].url, CLAUDE_USAGE_URL);
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok-123');
  assert.equal(calls[0].init.headers['anthropic-beta'], 'oauth-2025-04-20');
  assert.equal(limits.five_hour.usedPercent, 3);
  assert.equal(limits.accountId, 'acc-2');
  await assert.rejects(fetchClaudeUsage('tok', { fetch: async () => ({ ok: false, status: 401 }) }), /401/);
  assert.equal(await fetchClaudeUsage('', { fetch }), null);
});

test('the Claude Code sign-in token is read only while it is unexpired', async t => {
  const home = await mkdtemp(join(tmpdir(), 'il-claude-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await readClaudeCliToken({ home }), null, 'no credentials file');
  await mkdir(join(home, '.claude'));
  const file = join(home, '.claude', '.credentials.json');
  await writeFile(file, JSON.stringify({ claudeAiOauth: { accessToken: 'live-token', expiresAt: 2000 } }));
  assert.equal(await readClaudeCliToken({ home, now: 1000 }), 'live-token');
  assert.equal(await readClaudeCliToken({ home, now: 3000 }), null, 'expired');
  await writeFile(file, '{');
  assert.equal(await readClaudeCliToken({ home }), null, 'unreadable file');
});
