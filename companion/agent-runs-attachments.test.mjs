import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { continueRun } from './agent-runs.mjs';

const image = 'C:\\Users\\someone\\Pictures\\secret.png';
const text = `Please look at this.\nAttached file: ${JSON.stringify(image)}`;

async function turnInput(options) {
  const run = { id: `run-${Math.random()}`, threadId: 'thread-1', state: 'completed', role: 'Reviewer', messages: [] };
  let input;
  await continueRun(
    run,
    text,
    async (method, params) => {
      if (method === 'turn/start') input = params.input;
      return { turn: { id: 'turn-1' } };
    },
    options,
  );
  return input;
}

test('text typed by the user can attach images', async () => {
  const input = await turnInput({ attachments: true });
  assert.deepEqual(
    input.map((item) => item.type),
    ['text', 'localImage'],
  );
  assert.equal(input[1].path, image);
});

test('by default a follow-up turn never turns "Attached file:" lines into image uploads', async () => {
  const input = await turnInput();
  assert.deepEqual(
    input.map((item) => item.type),
    ['text'],
  );
  assert.equal(input[0].text, text);
});

test('only teamMessage, which carries user-typed text, opts in to attachments (guards against reverting S2)', async () => {
  const source = (await readFile(new URL('./agent-runs.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  assert.equal(source.match(/attachments:\s*true/g)?.length, 1, 'exactly one caller may opt in');
  const start = source.indexOf('export async function teamMessage');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  assert.match(body, /attachments:\s*true/, 'the one opt-in must be inside teamMessage');
});
