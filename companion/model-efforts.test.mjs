import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelSupportsEffort } from './model-efforts.mjs';

const model = { raw: { supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] } };

test('a model supports the reasoning efforts it lists, and nothing without a list', () => {
  assert.equal(modelSupportsEffort(model, 'high'), true);
  assert.equal(modelSupportsEffort(model, 'max'), false);
  assert.equal(modelSupportsEffort({ raw: {} }, 'low'), false);
  assert.equal(modelSupportsEffort(undefined, 'low'), false);
});
