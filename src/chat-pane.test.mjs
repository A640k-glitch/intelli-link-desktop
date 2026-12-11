import assert from 'node:assert/strict';
import test from 'node:test';
import { sendButtonState, transcriptProvider } from './chat-pane.js';

test('a docked chat sends while idle', () => {
  const state = sendButtonState({ connected: true, threadId: 't1', working: false, hasDraft: true });
  assert.equal(state.stopping, false);
  assert.equal(state.type, 'submit');
  assert.equal(state.icon, '#i-arrow-up');
  assert.equal(state.label, 'Send');
});

test('while its turn runs, the button stops it unless a message is typed', () => {
  const idleDraft = sendButtonState({ connected: true, threadId: 't1', working: true, hasDraft: false });
  assert.equal(idleDraft.stopping, true);
  assert.equal(idleDraft.type, 'button');
  assert.equal(idleDraft.icon, '#i-stop');
  const typed = sendButtonState({ connected: true, threadId: 't1', working: true, hasDraft: true });
  assert.equal(typed.stopping, false);
  assert.equal(typed.label, 'Send message');
});

test('the button is off while offline or while a stop is on its way', () => {
  assert.equal(sendButtonState({ connected: false, threadId: 't1', working: false, hasDraft: true }).disabled, true);
  assert.equal(
    sendButtonState({ connected: true, threadId: 't1', working: true, hasDraft: false, stopPending: true }).disabled,
    true,
  );
});

test('a docked transcript wears its own chat provider, then the thread list provider', () => {
  assert.equal(transcriptProvider({ provider: 'claude' }, { provider: 'codex' }), 'claude');
  assert.equal(transcriptProvider({}, { provider: 'opencode' }), 'opencode');
  assert.equal(transcriptProvider(null, {}), '');
});
