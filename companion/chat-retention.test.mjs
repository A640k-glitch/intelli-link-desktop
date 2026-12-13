import assert from 'node:assert/strict';
import test from 'node:test';

import { forStorage, providerKeepsHistory } from './chat-retention.mjs';

const said = [
  { role: 'user', text: 'hi' },
  { role: 'assistant', text: 'hello' },
];

test('Codex, Claude Code and OpenCode chats are kept by their own providers', () => {
  assert.equal(providerKeepsHistory({ provider: 'codex', threadId: '019a-thread', messages: said }), true);
  assert.equal(providerKeepsHistory({ provider: 'claude', threadId: 't', sessionId: 'c0ffee', messages: said }), true);
  assert.equal(
    providerKeepsHistory({ provider: 'opencode', threadId: 't', sessionId: 'ses_abc', messages: said }),
    true,
  );
});

test('chats only the app holds keep their messages', () => {
  const apiReply = { role: 'assistant', text: 'x', providerContent: [{ type: 'text', text: 'x' }] };
  assert.equal(
    providerKeepsHistory({ provider: 'claude', threadId: 't', sessionId: 's', messages: [apiReply] }),
    false,
  );
  assert.equal(providerKeepsHistory({ provider: 'claude', threadId: 't', messages: said }), false);
  assert.equal(providerKeepsHistory({ provider: 'opencode', threadId: 't', sessionId: 'not-a-session' }), false);
  assert.equal(providerKeepsHistory({ provider: 'codex', messages: said }), false);
  assert.equal(
    providerKeepsHistory({ provider: 'antigravity', threadId: 't', sessionId: 'conv-1', messages: said }),
    false,
  );
  assert.equal(providerKeepsHistory({ provider: 'local', threadId: 't', messages: said }), false);
  assert.equal(providerKeepsHistory(null), false);
});

test('Antigravity chats keep all messages in storage because the app owns their transcript', () => {
  const chat = {
    provider: 'antigravity',
    threadId: 't-agy',
    sessionId: 'conv-1',
    state: 'idle',
    title: 'Reply with OK',
    messages: said,
  };
  assert.equal(forStorage(chat), chat);
  assert.deepEqual(forStorage(chat).messages, said);
});

test('the stored copy of a provider-kept chat has no messages, and the live chat is untouched', () => {
  const chat = { provider: 'codex', threadId: 't1', title: 'Fix login', usage: { total: 3 }, messages: said };
  const stored = forStorage(chat);
  assert.deepEqual(stored.messages, []);
  assert.equal(stored.title, 'Fix login');
  assert.deepEqual(stored.usage, { total: 3 });
  assert.equal(chat.messages, said);
});

test('the stored copy of an app-held chat is the chat itself', () => {
  const chat = { provider: 'claude', threadId: 't1', messages: said };
  assert.equal(forStorage(chat), chat);
});

test('a turn that can still fail or be interrupted keeps its recovery messages', () => {
  for (const state of ['working', 'starting', 'failed', 'interrupted']) {
    const chat = { provider: 'codex', threadId: 't1', state, messages: said };
    assert.equal(forStorage(chat).messages, said);
  }
});

test('a completed chat keeps a title after its messages are removed', () => {
  const chat = { provider: 'codex', threadId: 't1', state: 'completed', messages: said };
  assert.equal(forStorage(chat).title, 'hi');
  assert.equal(chat.title, undefined);
});
