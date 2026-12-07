import test from 'node:test';
import assert from 'node:assert/strict';
import { homeRecentCards, greeting } from './home-recent.js';

const t = (id, more = {}) => ({ id, title: `Chat ${id}`, cwd: 'C:\\work\\shop', lastActivity: 1000 - Number(id), ...more });

test('the three most recent top-level chats become cards, newest first, with folder and state', () => {
  const threads = [t('3'), t('1'), t('2'), t('4', { parentThreadId: '1' }), t('5')];
  const cards = homeRecentCards(threads, {
    isActive: thread => thread.id === '1',
    needsAttention: thread => thread.id === '2',
    isSubagent: thread => Boolean(thread.parentThreadId),
    title: thread => thread.title,
    age: thread => `${thread.id}m`,
  });
  assert.deepEqual(cards.map(card => [card.id, card.state, card.label, card.folder, card.age]), [
    ['1', 'working', 'Working', 'shop', '1m'],
    ['2', 'attention', 'Needs input', 'shop', '2m'],
    ['3', 'finished', 'Finished', 'shop', '3m'],
  ]);
});

test('a chat with no folder says so, and an empty list gives no cards', () => {
  const [card] = homeRecentCards([t('1', { cwd: '' })], { title: x => x.title, age: () => 'now' });
  assert.equal(card.folder, 'No folder');
  assert.deepEqual(homeRecentCards([], {}), []);
});

test('the greeting follows the local hour', () => {
  assert.equal(greeting(new Date(2026, 0, 1, 6)), 'Good morning');
  assert.equal(greeting(new Date(2026, 0, 1, 13)), 'Good afternoon');
  assert.equal(greeting(new Date(2026, 0, 1, 19)), 'Good evening');
  assert.equal(greeting(new Date(2026, 0, 1, 2)), 'Good evening');
});
