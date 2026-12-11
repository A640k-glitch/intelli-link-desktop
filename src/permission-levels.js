// The permission levels each provider offers, shown as a chip beside the model
// picker so the level is always one click away. Values are what each provider's
// companion route stores.

const LEVELS = {
  claude: [
    { value: 'manual', label: 'Ask', hint: 'Ask before every edit and command' },
    { value: 'acceptEdits', label: 'Accept edits', hint: 'Edit files freely, ask before commands' },
    { value: 'auto', label: 'Auto', hint: 'Approve routine actions for me' },
    { value: 'bypassPermissions', label: 'Full', hint: 'Run everything without asking' },
    { value: 'plan', label: 'Plan', hint: 'Read only, make no changes' },
  ],
  codex: [
    { value: 'ask', label: 'Ask', hint: 'Ask before actions outside the project' },
    { value: 'auto', label: 'Auto', hint: 'Approve routine requests for me' },
    { value: 'full', label: 'Full', hint: 'No sandbox, run everything' },
  ],
  opencode: [
    { value: 'ask', label: 'Ask', hint: 'Ask before each tool runs' },
    { value: 'auto', label: 'Auto', hint: 'Run tools without asking' },
  ],
};

const DEFAULTS = { claude: 'acceptEdits', codex: 'ask', opencode: 'ask' };

export const permissionLevels = (provider) => LEVELS[provider] || [];

export function currentLevel(provider, value) {
  const levels = permissionLevels(provider);
  const found = levels.find((level) => level.value === value);
  if (found) return found;
  // A value the menu does not list (set outside the app) is shown as it is, never as the default.
  if (value && value !== 'default' && levels.length)
    return { value: String(value), label: String(value), hint: 'Set outside the app' };
  return levels.find((level) => level.value === DEFAULTS[provider]) || null;
}

export function permissionMenuMarkup(provider, value, esc) {
  const current = currentLevel(provider, value)?.value;
  return permissionLevels(provider)
    .map(
      (level) =>
        `<button type="button" class="permission-option" role="menuitemradio" data-level="${esc(level.value)}" aria-checked="${level.value === current}" title="${esc(level.hint)}">${esc(level.label)}</button>`,
    )
    .join('');
}
