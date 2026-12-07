import test from 'node:test';
import assert from 'node:assert/strict';
import { homeSendPlan, modelMenuGroups, folderChipLabel } from './home-composer.js';

test('an empty message only focuses the composer', () => {
  assert.equal(homeSendPlan({ text: '  ', folder: 'C:\\work', connected: true }).action, 'focus');
});

test('a targeted session gets the message as a follow-up', () => {
  assert.deepEqual(homeSendPlan({ text: 'go on', targetId: 't1', folder: 'C:\\work', connected: true }),
    { action: 'continue', threadId: 't1', text: 'go on' });
  assert.equal(homeSendPlan({ text: 'go on', targetId: 't1', connected: false }).action, 'connect');
});

test('with no session targeted the message starts a new chat in the chosen folder', () => {
  assert.deepEqual(homeSendPlan({ text: 'fix it', folder: 'C:\\work\\app', connected: true }),
    { action: 'new-chat', folder: 'C:\\work\\app', text: 'fix it' });
  assert.deepEqual(homeSendPlan({ text: 'fix it', folder: '', connected: true }),
    { action: 'choose-folder', text: 'fix it' });
});

test('models are grouped by provider in catalog order and the chosen one is marked', () => {
  const models = [
    { id: 'a', displayName: 'GPT A', provider: 'codex' },
    { id: 'b', displayName: 'Opus', provider: 'claude' },
    { id: 'c', displayName: 'GPT C', provider: 'codex' },
  ];
  const groups = modelMenuGroups(models, 'b', model => model.provider === 'claude' ? 'Claude' : 'ChatGPT / Codex');
  assert.deepEqual(groups, [
    { label: 'ChatGPT / Codex', items: [{ id: 'a', name: 'GPT A', selected: false }, { id: 'c', name: 'GPT C', selected: false }] },
    { label: 'Claude', items: [{ id: 'b', name: 'Opus', selected: true }] },
  ]);
  assert.deepEqual(modelMenuGroups([], 'x', () => 'X'), []);
});

test('the folder chip names the last folder, or asks for one', () => {
  assert.equal(folderChipLabel('C:\\Users\\me\\intelli-link-desktop'), 'intelli-link-desktop');
  assert.equal(folderChipLabel('C:\\'), 'C:\\');
  assert.equal(folderChipLabel(''), 'Choose folder');
});
