import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isSkillSuggestion,
  skillSuggestApproval,
  skillSuggestCopy,
  skillSuggestDecision,
} from './skill-suggestion-approval.js';

test('a skill suggestion is a local approval for the shared card', () => {
  const approval = skillSuggestApproval({ name: 'tdd' }, 'Test-driven development.', 'write a test for x');
  assert.equal(isSkillSuggestion(approval), true);
  assert.equal(approval.local, true);
  assert.equal(approval.kind, 'command');
  assert.deepEqual(approval.params, {
    skill: 'tdd',
    description: 'Test-driven development.',
    prompt: 'write a test for x',
  });
  assert.equal(isSkillSuggestion({ method: 'claude/can_use_tool' }), false);
});

test('long prompts are trimmed for the card', () => {
  const approval = skillSuggestApproval({ name: 's' }, 'd', 'x'.repeat(400));
  assert.equal(approval.params.prompt.length, 258);
  assert.ok(approval.params.prompt.endsWith('…'));
});

test('the card words a skill match as a question about the message', () => {
  const approval = skillSuggestApproval({ name: 'tdd' }, 'Test-driven development.', 'write a test');
  const copy = skillSuggestCopy(approval);
  assert.equal(copy.title, 'Use the "tdd" skill?');
  assert.equal(copy.detail, 'Test-driven development.\n\nwrite a test');
  assert.deepEqual(
    { kind: copy.kind, accept: copy.accept, deny: copy.deny, stop: copy.stop },
    { kind: 'Skill match', accept: 'Accept', deny: 'Deny', stop: 'Cancel message' },
  );
  assert.equal(copy.hint, 'Deny sends your message without the skill.');
});

test('Accept uses the skill, Deny sends without it, anything else cancels the message', () => {
  assert.equal(skillSuggestDecision('accept'), true);
  assert.equal(skillSuggestDecision('deny'), false);
  assert.equal(skillSuggestDecision('cancel'), null);
  assert.equal(skillSuggestDecision('session'), null);
});
