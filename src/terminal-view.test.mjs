import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeTerminalRead, stepHistory, folderLabel, MAX_SHOWN_OUTPUT } from './terminal-view.js';

const entry = (id, output, more = {}) => ({ id, command: `cmd ${id}`, status: 'running', exitCode: null, output, ...more });

test('a poll adds new commands and appends new output to commands already shown', () => {
  let shown = mergeTerminalRead([], { reset: true, entries: [entry('a', 'one\n')] });
  shown = mergeTerminalRead(shown, { reset: false, entries: [entry('a', 'two\n', { status: 'done', exitCode: 0 }), entry('b', 'x')] });
  assert.deepEqual(shown.map(e => [e.id, e.output, e.status]), [['a', 'one\ntwo\n', 'done'], ['b', 'x', 'running']]);
});

test('a reset replaces everything shown, so a clear on another reader is not undone', () => {
  const shown = [entry('a', 'old')];
  assert.deepEqual(mergeTerminalRead(shown, { reset: true, entries: [entry('c', 'new')] }).map(e => e.id), ['c']);
  assert.deepEqual(mergeTerminalRead(shown, { reset: true, entries: [] }), []);
});

test('the shown output of one command is capped from the front, like the companion does', () => {
  const big = 'x'.repeat(MAX_SHOWN_OUTPUT);
  const shown = mergeTerminalRead([entry('a', big)], { entries: [entry('a', 'END')] });
  assert.equal(shown[0].output.length, MAX_SHOWN_OUTPUT);
  assert.ok(shown[0].output.endsWith('END'));
  assert.equal(shown[0].truncated, true);
});

test('Up and Down walk the command history, and Down past the newest returns to an empty line', () => {
  const history = ['ls', 'npm test', 'git status'];
  assert.deepEqual(stepHistory(history, history.length, -1), { index: 2, value: 'git status' });
  assert.deepEqual(stepHistory(history, 0, -1), { index: 0, value: 'ls' });
  assert.deepEqual(stepHistory(history, 2, 1), { index: 3, value: '' });
  assert.deepEqual(stepHistory([], 0, -1), { index: 0, value: '' });
});

test('the prompt shows the last folder name, and a drive root as the drive', () => {
  assert.equal(folderLabel('C:\\Users\\me\\intelli-link-desktop'), 'intelli-link-desktop');
  assert.equal(folderLabel('/home/me/app/'), 'app');
  assert.equal(folderLabel('C:\\'), 'C:\\');
  assert.equal(folderLabel(''), '~');
});
