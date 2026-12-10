import assert from 'node:assert/strict';
import test from 'node:test';
import { reasoningOf, trimReasoning } from './chat-snapshot.mjs';

const long = 'r'.repeat(5000);
const message = (id, reasoning) => ({ id, role: 'assistant', text: 't', reasoning });

test('trimReasoning shortens old long reasoning and records how long it was', () => {
  const [first] = trimReasoning([message('a', long), message('b', 'x'), message('c', 'y')], { keepFull: 2, max: 1500 });
  assert.equal(first.reasoning.length, 1500);
  assert.equal(first.reasoningTotal, 5000);
});

test('trimReasoning keeps the newest messages whole so a live turn streams its full thinking', () => {
  const out = trimReasoning([message('a', long), message('b', long), message('c', long)], { keepFull: 2, max: 1500 });
  assert.equal(out[1].reasoning.length, 5000);
  assert.equal(out[2].reasoning.length, 5000);
  assert.equal(out[1].reasoningTotal, undefined);
});

test('trimReasoning counts only messages that have reasoning, so tool rows do not push a live turn out', () => {
  const tool = (id) => ({ id, role: 'tool', command: 'x' });
  const out = trimReasoning([message('a', long), message('b', long), tool('t1'), tool('t2'), tool('t3')], {
    keepFull: 2,
    max: 1500,
  });
  assert.equal(out[0].reasoning.length, 5000);
  assert.equal(out[1].reasoning.length, 5000);
});

test('trimReasoning leaves short reasoning, messages without it, and other fields alone', () => {
  const input = [message('a', 'short'), { id: 'u', role: 'user', text: 'hi' }, message('b', 'x')];
  assert.deepEqual(trimReasoning(input, { keepFull: 0, max: 1500 }), input);
});

test('reasoningOf returns the full text of one message by id, or an empty string', () => {
  const messages = [message('a', long), message('b', 'x')];
  assert.equal(reasoningOf(messages, 'a'), long);
  assert.equal(reasoningOf(messages, 'nope'), '');
  assert.equal(reasoningOf(undefined, 'a'), '');
});
