import assert from 'node:assert/strict';
import test from 'node:test';
import { messageProvider, normalizeMessages } from './transcript-messages.js';

test('a reply keeps the provider and model it was sent with', () => {
  const [reply] = normalizeMessages({
    messages: [{ id: 'a1', role: 'assistant', text: 'Done.', provider: 'Claude', model: 'claude-sonnet-4-6' }],
  });
  assert.equal(reply.provider, 'claude');
  assert.equal(reply.model, 'claude-sonnet-4-6');
});

test('a reply with no provider or model recorded keeps them empty', () => {
  const [reply] = normalizeMessages([{ role: 'assistant', text: 'Done.' }]);
  assert.equal(reply.provider, '');
  assert.equal(reply.model, '');
});

test('a reply wears its own provider, then its model, then the chat it belongs to', () => {
  assert.equal(messageProvider({ role: 'assistant', provider: 'opencode' }, 0, [], 'claude'), 'opencode');
  assert.equal(messageProvider({ role: 'assistant', model: 'claude-opus-4' }, 0, [], 'codex'), 'claude');
  assert.equal(messageProvider({ role: 'assistant', model: 'gpt-5' }, 0, [], 'claude'), 'codex');
  assert.equal(messageProvider({ role: 'assistant', model: 'opencode-agent/plan' }, 0, [], 'codex'), 'opencode');
  assert.equal(messageProvider({ role: 'assistant' }, 0, [], 'claude'), 'claude');
});

test('an unknown model does not override the chat provider', () => {
  assert.equal(messageProvider({ role: 'assistant', model: 'llama-3' }, 0, [], 'opencode'), 'opencode');
});

test('a prompt takes the provider of the reply that answered it', () => {
  const messages = [
    { role: 'user', text: 'hi' },
    { role: 'tool', text: 'ran' },
    { role: 'assistant', provider: 'claude' },
  ];
  assert.equal(messageProvider(messages[0], 0, messages, 'codex'), 'claude');
});

test('a prompt never borrows a reply from after the next prompt', () => {
  const messages = [
    { role: 'user', text: 'one' },
    { role: 'user', text: 'two' },
    { role: 'assistant', provider: 'claude' },
  ];
  assert.equal(messageProvider(messages[0], 0, messages, 'opencode'), 'opencode');
});

test('with nothing known it returns empty, so the caller picks the fallback', () => {
  assert.equal(messageProvider({ role: 'assistant' }, 0, []), '');
  assert.equal(messageProvider(null, -1, null), '');
});
