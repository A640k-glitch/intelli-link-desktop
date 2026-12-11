import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHistoryFolds, MIN_MESSAGES_WIDTH } from './chat-history-fold.js';

test('a narrow chat view folds the Chats list', () => {
  assert.equal(chatHistoryFolds(580, { panelView: false, listWidth: 240 }), true);
  assert.equal(chatHistoryFolds(900, { panelView: false, listWidth: 240 }), false);
});

test('in panel view the list stays open while the messages keep their room', () => {
  assert.equal(chatHistoryFolds(560, { panelView: true, listWidth: 218 }), false);
});

test('in panel view the list folds once the messages would be squeezed', () => {
  assert.equal(chatHistoryFolds(218 + MIN_MESSAGES_WIDTH - 1, { panelView: true, listWidth: 218 }), true);
  assert.equal(chatHistoryFolds(420, { panelView: true, listWidth: 230 }), true);
});
