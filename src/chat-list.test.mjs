import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanChatTitle, groupByRecency, historyWindow, readableToolOutput, sessionStateLabel } from './chat-list.js';

test('a plain prompt is its own title', () => {
  assert.equal(cleanChatTitle('Fix the login bug'), 'Fix the login bug');
});

test('an empty title falls back', () => {
  assert.equal(cleanChatTitle('  ', 'Untitled chat'), 'Untitled chat');
});

test('the user request is pulled out of an attached-files prompt', () => {
  assert.equal(
    cleanChatTitle('# Files mentioned by the user:\n## a.png: C:\\a.png\n## My request: tidy this up'),
    'tidy this up',
  );
});

test('a quoted file mention shows as the file name', () => {
  assert.equal(
    cleanChatTitle('@"C:\\Users\\me\\Documents\\clips\\volunteers cleaned.mp3" cut the silence'),
    'volunteers cleaned.mp3 cut the silence',
  );
});

test('a folder mention shows as the folder name', () => {
  assert.equal(
    cleanChatTitle('@"C:\\Users\\me\\exports\\fresh-cuts/" i need u to study these'),
    'fresh-cuts i need u to study these',
  );
});

test('a file mention cut off by truncation is dropped', () => {
  assert.equal(cleanChatTitle('@"C:\\a\\one.mp3" @"C:\\Users\\USER\\D'), 'one.mp3');
});

test('pasted-content wrappers are removed and their text kept', () => {
  assert.equal(cleanChatTitle('<pasted_content id="4d62"> Use the Paper MCP to draw'), 'Use the Paper MCP to draw');
});

test('a markdown link shows as its text', () => {
  assert.equal(cleanChatTitle('[@GitHub](plugin://github@openai-curated-remote) Inspect PRs'), '@GitHub Inspect PRs');
});

test('a web address shows as its site name', () => {
  assert.equal(
    cleanChatTitle('https://www.figma.com/design/HHK/Site?node-id=1 recreate this'),
    'figma.com recreate this',
  );
});

test('long titles are cut with an ellipsis', () => {
  const title = cleanChatTitle('word '.repeat(40));
  assert.ok(title.length <= 96);
  assert.ok(title.endsWith('…'));
});

const NOW = new Date('2026-12-06T15:00:00');
const at = (iso) => ({ when: new Date(iso) });

test('older history stays out of the default list except for work the user still needs', () => {
  const recent = at('2026-11-20T10:00:00');
  const old = at('2026-08-01T10:00:00');
  const active = { ...old, pinned: true };
  const unknown = { when: null };
  const items = [recent, old, active, unknown];
  const options = { keep: (item) => item.pinned, now: NOW };
  assert.deepEqual(
    historyWindow(items, (item) => item.when, options),
    {
      items: [recent, active],
      hasOlder: true,
    },
  );
  assert.deepEqual(
    historyWindow(items, (item) => item.when, { ...options, showOlder: true }),
    {
      items,
      hasOlder: true,
    },
  );
});

test('chats are grouped by how recently they were used, newest group first', () => {
  const groups = groupByRecency(
    [
      at('2026-12-06T09:00:00'),
      at('2026-12-05T22:00:00'),
      at('2026-12-02T10:00:00'),
      at('2026-11-20T10:00:00'),
      at('2026-08-01T10:00:00'),
    ],
    (item) => item.when,
    NOW,
  );
  assert.deepEqual(
    groups.map((group) => [group.label, group.items.length]),
    [
      ['Today', 1],
      ['Yesterday', 1],
      ['Previous 7 days', 1],
      ['Previous 30 days', 1],
      ['Older', 1],
    ],
  );
});

test('empty groups are left out and order within a group is kept', () => {
  const first = at('2026-12-06T14:00:00');
  const second = at('2026-12-06T08:00:00');
  const groups = groupByRecency([first, second], (item) => item.when, NOW);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].items, [first, second]);
});

test('a chat with no usable time goes to Older', () => {
  const groups = groupByRecency([{ when: null }], (item) => item.when, NOW);
  assert.deepEqual(
    groups.map((group) => group.label),
    ['Older'],
  );
});

test('a session that is not working or waiting reads as finished', () => {
  assert.equal(sessionStateLabel({ working: true, attention: false }), 'Working');
  assert.equal(sessionStateLabel({ working: false, attention: true }), 'Needs attention');
  assert.equal(sessionStateLabel({ working: false, attention: false }), 'Finished');
});

test('a plain chat that is not working reads as idle, not finished', () => {
  assert.equal(sessionStateLabel({ working: false, attention: false, tracked: false }), 'Idle');
});

test('a subagent result shows only its reply, without the wrapper tag', () => {
  assert.equal(readableToolOutput('<subagent sessionID="ses_dc2e" state="completed"> ALPHA </subagent>'), 'ALPHA');
});

test('other tool output is left as it is', () => {
  assert.equal(readableToolOutput('$ npm test\nok'), '$ npm test\nok');
});
