import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitCommandFlags } from './command-flags.js';

const join = (parts) => parts.map((part) => part.text).join('');

test('a flag after a space is its own piece so a line never ends on its dash', () => {
  const parts = splitCommandFlags('Set-Content -Path "$env:TEMP\\a.txt" -Value ok');
  assert.deepEqual(
    parts.filter((part) => part.flag).map((part) => part.text),
    ['-Path', '-Value'],
  );
  assert.equal(join(parts), 'Set-Content -Path "$env:TEMP\\a.txt" -Value ok');
});

test('long flags, flags at the start and numbers are handled', () => {
  assert.deepEqual(
    splitCommandFlags('--verbose x')
      .filter((p) => p.flag)
      .map((p) => p.text),
    ['--verbose'],
  );
  assert.deepEqual(
    splitCommandFlags('ls -la')
      .filter((p) => p.flag)
      .map((p) => p.text),
    ['-la'],
  );
  assert.equal(
    splitCommandFlags('a - b 5-3 -1').some((p) => p.flag),
    false,
  );
});

test('hyphens inside words, such as Set-Content, are left alone', () => {
  assert.equal(
    splitCommandFlags('Set-Content well-known').some((p) => p.flag),
    false,
  );
});

test('text without flags comes back as one plain piece, and the text is never changed', () => {
  assert.deepEqual(splitCommandFlags('hello world'), [{ text: 'hello world', flag: false }]);
  assert.deepEqual(splitCommandFlags(''), []);
  const sample = 'git log --oneline -n 5\n  -x';
  assert.equal(join(splitCommandFlags(sample)), sample);
});
