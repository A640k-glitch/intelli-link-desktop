import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('a voice transcript never disposes the user terminals', () => {
  const source = readFileSync(new URL('./companion.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('terminals.disposeAll()'), false);
});
