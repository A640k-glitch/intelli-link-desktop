import test from 'node:test';
import assert from 'node:assert/strict';
import { recordFeedback, feedbackItems } from './feedback-history.js';

const DAY = 86_400_000;

test('queued feedback is kept newest first and capped', () => {
  let list = [];
  for (let i = 0; i < 10; i++) list = recordFeedback(list, { text: `note ${i}`, threadId: 't', title: 'Fix', at: i }, 6);
  assert.equal(list.length, 6);
  assert.equal(list[0].text, 'note 9');
  assert.equal(list.at(-1).text, 'note 4');
});

test('a stored history that is not a list starts fresh', () => {
  assert.deepEqual(recordFeedback(null, { text: 'a', threadId: 't', at: 1 }).map(e => e.text), ['a']);
  assert.deepEqual(recordFeedback('junk', { text: 'b', threadId: 't', at: 1 }).map(e => e.text), ['b']);
});

test('empty notes are not recorded', () => {
  assert.deepEqual(recordFeedback([], { text: '   ', threadId: 't', at: 1 }), []);
});

test('each item shows the first line of the note, the session and when', () => {
  const now = 10 * DAY;
  const items = feedbackItems([
    { text: 'Keep the pane width\nper folder please', threadId: 'a', title: 'Split view', at: now - 3 * DAY, status: 'Queued' },
    { text: 'x'.repeat(120), threadId: 'b', title: '', at: now - 30_000 },
  ], now);
  assert.deepEqual(items[0], { title: 'Keep the pane width', meta: 'Split view · 3 days ago', status: 'Queued', threadId: 'a' });
  assert.equal(items[1].title.length, 80);
  assert.ok(items[1].title.endsWith('…'));
  assert.equal(items[1].meta, 'Untitled session · just now');
  assert.equal(items[1].status, 'Queued');
});

test('times read in plain words', () => {
  const now = 100 * DAY;
  const meta = at => feedbackItems([{ text: 'n', threadId: 't', title: 'S', at }], now)[0].meta;
  assert.equal(meta(now - 5 * 60_000), 'S · 5 min ago');
  assert.equal(meta(now - 60 * 60_000), 'S · 1 hour ago');
  assert.equal(meta(now - 5 * 3_600_000), 'S · 5 hours ago');
  assert.equal(meta(now - DAY), 'S · yesterday');
  assert.equal(meta(now - 8 * DAY), 'S · 1 week ago');
  assert.equal(meta(now - 15 * DAY), 'S · 2 weeks ago');
});
