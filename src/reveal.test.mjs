import assert from 'node:assert/strict';
import test from 'node:test';
import { revealTarget, tidyOutput } from './reveal.js';

const view = { viewTop: 100, viewHeight: 400, pad: 8 };

test('revealTarget leaves the scroll alone when the whole row is already in view', () => {
  assert.equal(revealTarget({ top: 150, height: 120, ...view }), 100);
});

test('revealTarget scrolls just enough to show a row that grew below the view', () => {
  assert.equal(revealTarget({ top: 380, height: 200, ...view }), 380 + 200 + 8 - 400);
});

test('revealTarget shows the start of a row taller than the view', () => {
  assert.equal(revealTarget({ top: 300, height: 700, ...view }), 292);
});

test('revealTarget brings back a row whose top is above the view, and never goes below zero', () => {
  assert.equal(revealTarget({ top: 40, height: 60, ...view }), 32);
  assert.equal(revealTarget({ top: 3, height: 60, viewTop: 50, viewHeight: 400, pad: 8 }), 0);
});

test('tidyOutput drops leading blank lines and trailing whitespace but keeps the indentation', () => {
  assert.equal(
    tidyOutput('\r\n\n   \n    Directory: C:\\x\n\nMode   Name\n\n\n'),
    '    Directory: C:\\x\n\nMode   Name',
  );
  assert.equal(tidyOutput(''), '');
  assert.equal(tidyOutput(undefined), '');
});
