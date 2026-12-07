export const MAIN_BRAIN = `# Main Brain

Follow the user's request and the active project's instructions. Keep personal preferences scoped to their owner's account or project.`;

const LEGACY_MAIN_BRAIN = `# Main Brain

Use the installed Matt Pocock skills to guide engineering work. Match the user's task to the relevant skill and explain in one sentence why it fits. Wait for the user's acceptance before applying a suggested skill. Respect a denial and continue without the suggested skill. Skills marked user-invoked must be selected or requested explicitly.

For feature and bug work, propose tdd. For investigation, propose diagnosing-bugs. For module design, propose codebase-design. For terminology, propose domain-modeling. For a diff review, propose code-review. For research, propose research. Follow project instructions and verify changes through the user's normal workflow.`;

export function resolveAgentInstructions(content) {
  const stored = String(content ?? '').trim();
  if (!stored) return MAIN_BRAIN;

  if (stored.startsWith(LEGACY_MAIN_BRAIN)) {
    const custom = stored.slice(LEGACY_MAIN_BRAIN.length).trim();
    return custom ? `${MAIN_BRAIN}\n\n${custom}` : MAIN_BRAIN;
  }

  return stored;
}
