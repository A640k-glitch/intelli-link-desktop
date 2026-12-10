import assert from 'node:assert/strict';
import test from 'node:test';
import { composeAgentInstructions, MAIN_BRAIN, resolveAgentInstructions } from './agent-instructions.mjs';

const legacyDefault = `# Main Brain

Use the installed Matt Pocock skills to guide engineering work. Match the user's task to the relevant skill and explain in one sentence why it fits. Wait for the user's acceptance before applying a suggested skill. Respect a denial and continue without the suggested skill. Skills marked user-invoked must be selected or requested explicitly.

For feature and bug work, propose tdd. For investigation, propose diagnosing-bugs. For module design, propose codebase-design. For terminology, propose domain-modeling. For a diff review, propose code-review. For research, propose research. Follow project instructions and verify changes through the user's normal workflow.`;

test('default instructions stay neutral and product agnostic', () => {
  assert.match(MAIN_BRAIN, /Follow the user's request/);
  assert.match(MAIN_BRAIN, /active project's instructions/);
  assert.doesNotMatch(
    MAIN_BRAIN,
    /Intelli-Link|Reliability and follow-through|lime|Matt Pocock|wait for the user's acceptance|propose tdd/i,
  );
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

test('the default carries the working rules for teams, security and checks', () => {
  assert.match(MAIN_BRAIN, /run the project's own checks/);
  assert.match(MAIN_BRAIN, /untrusted/);
  assert.match(MAIN_BRAIN, /No two agents edit the same file/);
  assert.match(MAIN_BRAIN, /assume it is wrong until shown otherwise/);
  assert.equal(MAIN_BRAIN.length < 4000, true);
});

test('the earlier short default also upgrades, keeping any custom text after it', () => {
  const previous = `# Main Brain\n\nFollow the user's request and the active project's instructions. Keep personal preferences scoped to their owner's account or project.`;
  assert.equal(resolveAgentInstructions(previous), MAIN_BRAIN);
  assert.equal(resolveAgentInstructions(`${previous}\n\nBe brief.`), `${MAIN_BRAIN}\n\nBe brief.`);
});

test('skills are listed after the brain, one short line each, and opted-out skills are left out', () => {
  const out = composeAgentInstructions('BRAIN', [
    { name: 'tdd', description: 'Test first.\nAlways.', path: 'C:\\skills\\tdd\\SKILL.md', modelInvocable: true },
    { name: 'hidden', description: 'no', modelInvocable: false },
    { name: '', description: 'nameless' },
    { name: 'plain' },
  ]);
  assert.equal(out, 'BRAIN\n\n### Installed skills\n- tdd: Test first. Always. (C:\\skills\\tdd\\SKILL.md)\n- plain');
});

test('with no skills the brain is returned unchanged, and a long list is capped', () => {
  assert.equal(composeAgentInstructions('BRAIN', []), 'BRAIN');
  assert.equal(composeAgentInstructions('BRAIN', undefined), 'BRAIN');
  const many = Array.from({ length: 100 }, (_, i) => ({ name: `s${i}`, description: 'x'.repeat(500) }));
  const lines = composeAgentInstructions('B', many)
    .split('\n')
    .filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 40);
  assert.equal(lines[0].length <= 140 + 90, true);
});
