import assert from 'node:assert/strict';
import test from 'node:test';
import { forkContextFrom, withForkContext } from './chat-fork.mjs';

const messages = [
  { role: 'user', text: 'Build a login page' },
  { role: 'assistant', text: 'Created src/login.html with a form.' },
  { role: 'tool', text: 'npm test', command: 'npm test' },
  { role: 'user', text: 'Add validation' },
  { role: 'assistant', text: 'Added email validation in src/login.js.' },
];

test('a fork carries the recent conversation, newest last, without tool noise', () => {
  const context = forkContextFrom(messages, { providerLabel: 'Claude', cwd: 'C:\repo' });
  assert.match(context, /^## The user forked this session/);
  assert.match(context, /Claude/);
  assert.ok(context.indexOf('Build a login page') < context.indexOf('Added email validation'));
  assert.doesNotMatch(context, /npm test/);
  assert.match(context, /C:\repo/);
});

test('a long conversation keeps its newest messages within the limit', () => {
  const long = Array.from({ length: 400 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `message ${i} ` + 'x'.repeat(200) }));
  const context = forkContextFrom(long, { providerLabel: 'Codex', limit: 6000 });
  assert.ok(context.length < 7000);
  assert.match(context, /message 399/);
  assert.doesNotMatch(context, /message 0 /);
  assert.match(context, /earlier messages were left out/);
});

test('an empty conversation gives no context', () => {
  assert.equal(forkContextFrom([], { providerLabel: 'Codex' }), '');
});

test('the first message of the fork is sent after the context', () => {
  const sent = withForkContext('## The user forked this session\nUser: hi', 'Continue please');
  assert.match(sent, /User: hi[\s\S]*## Next message\nContinue please$/);
  assert.equal(withForkContext('', 'Plain'), 'Plain');
});

test('a fork shows only what the user typed in its first message', async () => {
  const { forkedMessageText } = await import('./chat-fork.mjs');
  assert.equal(forkedMessageText(withForkContext('## The user forked this session\nUser: hi', 'Continue please')), 'Continue please');
  assert.equal(forkedMessageText('Normal message'), 'Normal message');
  assert.equal(forkedMessageText('## The user forked this session from the CLI'), '');
});
