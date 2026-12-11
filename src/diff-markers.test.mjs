import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeMarkers, markerLabel } from './diff-markers.js';

const patch = [
  'diff --git a/x b/x',
  '--- a/x',
  '+++ b/x',
  '@@ -1,4 +1,4 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '@@ -10,2 +10,3 @@',
  ' ten',
  '+eleven',
  ' twelve',
].join('\n');

test('patch view marks each run of added or removed lines by its row in the patch', () => {
  assert.deepEqual(changeMarkers(patch, { lines: 12 }), [
    { kind: 'remove', line: 6, count: 1, at: 5 / 12 },
    { kind: 'add', line: 7, count: 1, at: 6 / 12 },
    { kind: 'add', line: 11, count: 1, at: 10 / 12 },
  ]);
});

test('merged view counts new-file lines plus the deleted lines shown above them', () => {
  // New file has 13 lines; one deleted line is shown inline, so 14 rows.
  assert.deepEqual(changeMarkers(patch, { lines: 13, merged: true }), [
    { kind: 'remove', line: 2, count: 1, at: 1 / 14 },
    { kind: 'add', line: 2, count: 1, at: 2 / 14 },
    { kind: 'add', line: 11, count: 1, at: 11 / 14 },
  ]);
});

test('no diff gives no markers', () => {
  assert.deepEqual(changeMarkers('', { lines: 5 }), []);
});

test('runs of lines are counted, and the hover label names their lines', () => {
  const [marker] = changeMarkers('@@ -1,0 +1,3 @@\n+a\n+b\n+c', { lines: 4 });
  assert.equal(marker.count, 3);
  assert.equal(markerLabel({ kind: 'add', line: 628, count: 8 }), '+8 \u00b7 lines 628\u2013635');
  assert.equal(markerLabel({ kind: 'add', line: 9, count: 1 }), '+1 \u00b7 line 9');
  assert.equal(markerLabel({ kind: 'remove', line: 40, count: 2 }, { merged: true }), '\u22122 \u00b7 above line 40');
});

test('no-newline notices do not shift subsequent marker line numbers', () => {
  const diff = [
    '@@ -1,2 +1,2 @@',
    ' first',
    '-old',
    '\\ No newline at end of file',
    '+new',
    '\\ No newline at end of file',
  ].join('\n');
  const markers = changeMarkers(diff, { lines: 2, merged: true });
  assert.deepEqual(
    markers.map(({ kind, line, count }) => ({ kind, line, count })),
    [
      { kind: 'remove', line: 2, count: 1 },
      { kind: 'add', line: 2, count: 1 },
    ],
  );
});

test('a fully deleted file clamps marker line and position within bounds', () => {
  const diff = ['@@ -1,3 +0,0 @@', '-one', '-two', '-three'].join('\n');
  const [marker] = changeMarkers(diff, { lines: 1, merged: true });
  assert.equal(marker.kind, 'remove');
  assert.equal(marker.line, 1);
  assert.equal(marker.count, 3);
  assert.ok(marker.at >= 0 && marker.at <= 1);
});
