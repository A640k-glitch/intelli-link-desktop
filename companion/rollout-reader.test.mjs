import assert from 'node:assert/strict';
import test from 'node:test';
import { readRolloutTail } from './rollout-reader.mjs';

test('polls read only appended records, retaining byte offsets across Unicode, rewrites and incomplete writes', async () => {
  let read;
  function poll(source, cached) {
    const bytes = Buffer.from(source);
    const handle = {
      read: (target, offset, length, start) => {
        read = length;
        return { bytesRead: bytes.copy(target, offset, start, start + length) };
      },
    };
    return readRolloutTail(handle, { size: bytes.length, ino: 1, birthtimeMs: 1 }, cached);
  }
  const original = 'Ω'.repeat(5000) + '\n';
  const first = await poll(original);
  const next = await poll(original + 'next\n', first.checkpoint);
  assert.ok(read < 300);
  assert.equal(next.offset, Buffer.byteLength(original));
  assert.equal(next.lines[0], 'next');
  assert.equal((await poll(original + 'other\n', next.checkpoint)).append, false);
  const partial = await poll(original + 'incomplete', first.checkpoint);
  assert.equal((await poll(original + 'incomplete line\n', partial.checkpoint)).append, false);
});
