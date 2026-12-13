import assert from 'node:assert/strict';
import test from 'node:test';
import { createSideChat } from './side-chat.js';

// A fake companion: answers each request from a script and records it.
function companion(responses) {
  const calls = [];
  const api = async (path, options = {}) => {
    calls.push([options.method || 'GET', path, options.body]);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { api, calls };
}

const noWait = async () => {};

test('opening a side chat loads it without selecting it in the main view', async () => {
  const { api, calls } = companion([{ threadId: 't-side', state: 'idle', messages: [{ role: 'user', text: 'hi' }] }]);
  const seen = [];
  const side = createSideChat({
    api,
    threadId: 't-side',
    provider: 'codex',
    onChange: (chat) => seen.push(chat),
    wait: noWait,
  });
  await side.open();
  assert.deepEqual(calls, [['POST', '/chat/open', { threadId: 't-side', provider: 'codex', tail: 80 }]]);
  assert.equal(seen.at(-1).messages.length, 1);
});

test('a side chat that could not load names its provider when it is opened again', async () => {
  const { api, calls } = companion([
    new Error('Cannot reach the companion'),
    { threadId: 't-side', state: 'idle', messages: [] },
  ]);
  let provider;
  const side = createSideChat({ api, threadId: 't-side', provider: () => provider, onChange: () => {}, wait: noWait });
  await assert.rejects(side.open());
  assert.equal(side.chat, null);
  provider = 'claude';
  await side.open();
  assert.deepEqual(calls.at(-1), ['POST', '/chat/open', { threadId: 't-side', provider: 'claude', tail: 80 }]);
});

test('a message sent from the side pane updates when its companion event arrives', async () => {
  const { api, calls } = companion([
    { threadId: 't-side', state: 'idle', messages: [] },
    { accepted: true },
    { threadId: 't-side', state: 'working', messages: [{ role: 'user', text: 'Run the tests' }] },
    {
      threadId: 't-side',
      state: 'idle',
      messages: [
        { role: 'user', text: 'Run the tests' },
        { role: 'assistant', text: 'All pass.' },
      ],
    },
  ]);
  const seen = [];
  const side = createSideChat({
    api,
    threadId: 't-side',
    provider: 'codex',
    onChange: (chat) => seen.push(chat),
    wait: noWait,
  });
  await side.open();
  await side.send('Run the tests');
  assert.equal(seen.at(-1).state, 'working');
  await side.updated();
  assert.deepEqual(calls.slice(1), [
    ['POST', '/chat', { threadId: 't-side', message: 'Run the tests' }],
    ['GET', '/chat?threadId=t-side&tail=80', undefined],
    ['GET', '/chat?threadId=t-side&tail=80', undefined],
  ]);
  assert.equal(seen.at(-1).messages.at(-1).text, 'All pass.');
  assert.equal(seen.at(-1).state, 'idle');
});

test('a side chat sends with its own model, effort and attachments', async () => {
  const { api, calls } = companion([
    { threadId: 't-side', state: 'idle', messages: [] },
    { accepted: true },
    { threadId: 't-side', state: 'idle', messages: [] },
  ]);
  const side = createSideChat({ api, threadId: 't-side', provider: 'codex', onChange: () => {}, wait: noWait });
  await side.open();
  await side.send('Use the faster model', { model: 'gpt-5.5-mini', effort: 'low', attachments: ['C:/shot.png'] });
  assert.deepEqual(calls[1], [
    'POST',
    '/chat',
    {
      threadId: 't-side',
      message: 'Use the faster model',
      model: 'gpt-5.5-mini',
      effort: 'low',
      attachments: ['C:/shot.png'],
    },
  ]);
});

test('a side chat can start a new chat with another model and then follows that chat', async () => {
  const { api, calls } = companion([
    { threadId: 't-old', state: 'idle', cwd: 'C:/repo', messages: [] },
    { accepted: true, threadId: 't-new' },
    { threadId: 't-new', state: 'idle', messages: [{ role: 'user', text: 'Hello' }] },
  ]);
  const moved = [];
  const side = createSideChat({
    api,
    threadId: 't-old',
    provider: 'codex',
    onChange: () => {},
    onThread: (id) => moved.push(id),
    wait: noWait,
  });
  await side.open();
  await side.startNew('Hello', { model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(calls[1], [
    'POST',
    '/chat',
    { newChat: true, cwd: 'C:/repo', message: 'Hello', model: 'claude-opus-5-5', effort: 'high' },
  ]);
  assert.deepEqual(calls[2], ['GET', '/chat?threadId=t-new&tail=80', undefined]);
  assert.equal(side.threadId, 't-new');
  assert.deepEqual(moved, ['t-new']);
});

test('a side pane keeps steering bound to its own turn and queues separately', async () => {
  const working = { threadId: 'side', state: 'working', provider: 'codex', turnId: 'turn', executionId: 'exec' };
  const { api, calls } = companion([working, {}, working, { accepted: true }, working]);
  const pane = createSideChat({ api, threadId: 'side', onChange: () => {} });
  await pane.open();
  await pane.send('correction');
  assert.equal(calls[1][2].delivery, 'steer');
  assert.equal(calls[1][2].turnId, 'turn');
  assert.equal(calls[1][2].executionId, 'exec');
  await pane.queue('later', 'key');
  assert.deepEqual(calls[3][2], { threadId: 'side', message: 'later', messageId: 'key', delivery: 'queue' });
});
