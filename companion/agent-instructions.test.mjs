import assert from 'node:assert/strict';
import test from 'node:test';
import { MAIN_BRAIN, resolveAgentInstructions } from './agent-instructions.mjs';

const legacyDefault = `# Main Brain

Use the installed Matt Pocock skills to guide engineering work. Match the user's task to the relevant skill and explain in one sentence why it fits. Wait for the user's acceptance before applying a suggested skill. Respect a denial and continue without the suggested skill. Skills marked user-invoked must be selected or requested explicitly.

For feature and bug work, propose tdd. For investigation, propose diagnosing-bugs. For module design, propose codebase-design. For terminology, propose domain-modeling. For a diff review, propose code-review. For research, propose research. Follow project instructions and verify changes through the user's normal workflow.`;

test('default instructions stay neutral and product agnostic', () => {
  assert.match(MAIN_BRAIN, /Follow the user's request/);
  assert.match(MAIN_BRAIN, /active project's instructions/);
  assert.doesNotMatch(MAIN_BRAIN, /Intelli-Link|Reliability and follow-through|lime|Matt Pocock|wait for the user's acceptance|propose tdd/i);
});

test('an empty instruction file resolves to the neutral default', () => {
  assert.equal(resolveAgentInstructions(''), MAIN_BRAIN);
  assert.equal(resolveAgentInstructions('   '), MAIN_BRAIN);
});

test('the previous generated default is replaced while custom suffix text is preserved', () => {
  const custom = 'Keep replies short when I ask for a short answer.';
  assert.equal(resolveAgentInstructions(legacyDefault), MAIN_BRAIN);
  assert.equal(resolveAgentInstructions(`${legacyDefault}\n\n${custom}`), `${MAIN_BRAIN}\n\n${custom}`);
});

test('custom user instructions pass through without app-added rules', () => {
  const custom = 'Write a limerick about a patient robot. Use four lines.';
  assert.equal(resolveAgentInstructions(custom), custom);
});
