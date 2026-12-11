import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_CHATS, nextBeat } from './agent-preview-script.js';

test('each agent has three exchanges: a question, then its answer', () => {
  for (const chat of AGENT_CHATS) {
    assert.equal(chat.messages.length, 6, chat.id);
    chat.messages.forEach((message, n) => {
      assert.equal(message.from, n % 2 ? 'agent' : 'me');
    });
  }
});

test('the preview reveals one message per beat, then moves on to the next agent and loops', () => {
  assert.deepEqual(nextBeat({ agent: 0, shown: 1 }), { agent: 0, shown: 2 });
  assert.deepEqual(nextBeat({ agent: 0, shown: 6 }), { agent: 1, shown: 1 });
  assert.deepEqual(nextBeat({ agent: AGENT_CHATS.length - 1, shown: 6 }), { agent: 0, shown: 1 });
});
