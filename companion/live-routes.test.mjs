import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveRoutes } from './live-routes.mjs';

const UUID = '123e4567-e89b-12d3-a456-426614174000';
const MESSAGE = '123e4567-e89b-12d3-a456-426614174111';

function setup(over = {}) {
  const deps = {
    ownedChats: new Map(),
    recentConversation: async () => ({ messages: [], observedState: 'active' }),
    readRecordedEntry: async () => null,
    recordedProcessText: (payload) => payload.output,
    OPEN_CODE_IMAGE_MIME: new Map([['.png', 'image/png']]),
    chat: { threadId: null },
    stateStore: null,
    ...over,
  };
  const routes = createLiveRoutes(() => deps);
  const get = (path, query = '') => routes.handle('GET', path, new URLSearchParams(query));
  return { get, deps };
}

test('only GET /live routes are handled', async () => {
  const { get } = setup();
  assert.equal(await get('/runs'), null);
  assert.equal(await setup().get('/live/other'), null);
});

test('/live rejects a bad id, serves an owned chat, and marks recorded work as recorded', async () => {
  const { get, deps } = setup();
  assert.equal((await get('/live', 'id=../x')).status, 400);
  deps.ownedChats.set(UUID, { messages: [{ text: 'hi' }], state: 'working', usage: { total: 1 } });
  const owned = await get('/live', `id=${UUID}`);
  assert.equal(owned.data.observedState, 'active');
  assert.equal(owned.data.source, 'companion events');
  assert.deepEqual(owned.data.messages, [{ text: 'hi' }]);
  const other = await get('/live', 'id=123e4567-e89b-12d3-a456-426614174999');
  assert.equal(other.data.observedState, 'recorded');
});

test('/live/process validates the reference, needs a process entry and trims long output', async () => {
  assert.equal((await setup().get('/live/process', 'id=x&offset=1')).status, 400);
  assert.equal((await setup().get('/live/process', `id=${UUID}&offset=1`)).status, 404);
  const entry = { payload: { type: 'exec_command_end', output: 'a'.repeat(40000) } };
  const { get } = setup({ readRecordedEntry: async () => entry });
  const result = await get('/live/process', `id=${UUID}&offset=5`);
  assert.equal(result.status, 200);
  assert.match(result.data.output, /^… Output trimmed to the last 32,000 characters\./);
  assert.equal(result.data.output.endsWith('a'.repeat(32000)), true);
});

test('/live/image checks a local image reference and never serves a path it was not given', async () => {
  const { get, deps } = setup();
  assert.equal((await get('/live/image', 'provider=local&id=bad&messageId=bad&index=0')).status, 400);
  deps.ownedChats.set(UUID, { messages: [{ id: MESSAGE, role: 'user', attachments: [] }] });
  assert.equal((await get('/live/image', `provider=local&id=${UUID}&messageId=${MESSAGE}&index=0`)).status, 404);
  deps.ownedChats.set(UUID, {
    messages: [
      {
        id: MESSAGE,
        role: 'user',
        attachments: [{ provider: 'local', messageId: MESSAGE, index: 0, localPath: 'relative.png' }],
      },
    ],
  });
  assert.equal((await get('/live/image', `provider=local&id=${UUID}&messageId=${MESSAGE}&index=0`)).status, 404);
});
