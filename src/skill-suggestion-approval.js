// A skill match asks the same question as a tool request — go ahead or not —
// so it shows in the shared approval card above the composer instead of a
// pop-out. The card is local: it never reaches the companion.
const METHOD = 'intelli-link/skill-suggest';
const PROMPT_LIMIT = 260;

export const isSkillSuggestion = (approval) => approval?.method === METHOD;

export function skillSuggestApproval(skill, description, text) {
  const prompt = text.length > PROMPT_LIMIT ? `${text.slice(0, PROMPT_LIMIT - 3).trimEnd()}…` : text;
  return {
    id: 'local:skill-suggest',
    method: METHOD,
    kind: 'command',
    local: true,
    params: { skill: skill.name, description, prompt },
  };
}

export function skillSuggestCopy(approval) {
  const { skill, description, prompt } = approval.params;
  return {
    title: `Use the "${skill}" skill?`,
    detail: [description, prompt].filter(Boolean).join('\n\n'),
    kind: 'Skill match',
    accept: 'Accept',
    deny: 'Deny',
    stop: 'Cancel message',
    hint: 'Deny sends your message without the skill.',
  };
}

// true: send with the skill, false: send without it, null: do not send.
export function skillSuggestDecision(decision) {
  if (decision === 'accept') return true;
  if (decision === 'deny') return false;
  return null;
}
