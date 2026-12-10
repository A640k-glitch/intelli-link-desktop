import assert from 'node:assert/strict';
import test from 'node:test';

import { approvalKeyAction, approvalPlacement } from './approval-card.js';

test('the card sits in the chat that owns the request, and floats everywhere else', () => {
  assert.equal(approvalPlacement({ view: 'chat', selected: 't1', threadId: 't1' }), 'chat');
  assert.equal(approvalPlacement({ view: 'chat', selected: 't1', threadId: 't2' }), 'floating');
  assert.equal(approvalPlacement({ view: 'home', selected: 't1', threadId: 't1' }), 'floating');
  assert.equal(
    approvalPlacement({ view: 'chat', selected: 't1' }),
    'chat',
    'a request with no thread stays in the open chat',
  );
  assert.equal(approvalPlacement({ view: 'sessions', selected: 't1', threadId: 't1' }), 'floating');
});

test('Ctrl+Enter submits a question; Escape dismisses a question but never a command approval', () => {
  const ctrl = { key: 'Enter', ctrlKey: true };
  assert.equal(approvalKeyAction(ctrl, { isQuestion: true }), 'submit');
  assert.equal(approvalKeyAction({ key: 'Enter', metaKey: true }, { isQuestion: true }), 'submit');
  assert.equal(approvalKeyAction(ctrl, { isQuestion: false }), null);
  assert.equal(approvalKeyAction({ key: 'Enter' }, { isQuestion: true }), null);
  assert.equal(approvalKeyAction({ key: 'Escape' }, { isQuestion: true }), 'dismiss');
  assert.equal(approvalKeyAction({ key: 'Escape' }, { isQuestion: false }), 'hint');
});
