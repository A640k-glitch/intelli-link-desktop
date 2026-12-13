// The permission levels each provider offers, shown as a chip beside the model
// picker so the level is always one click away. Values are what each provider's
// companion route stores.

const LEVELS = {
  claude: [
    { value: 'manual', label: 'Ask', hint: 'Ask before most edits and commands' },
    { value: 'acceptEdits', label: 'Accept edits', hint: 'Allow edits, ask before most commands' },
    { value: 'auto', label: 'Auto', hint: 'Approve routine actions for me' },
    { value: 'bypassPermissions', label: 'Full', hint: 'Run everything without asking' },
    { value: 'dontAsk', label: 'Deny prompts', hint: 'Deny actions that would require approval' },
    { value: 'plan', label: 'Plan', hint: 'Explore and plan without editing' },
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
  antigravity: [
    { value: 'ask', label: 'Ask', hint: 'Ask before edits and commands' },
    { value: 'auto', label: 'Accept edits', hint: 'Allow edits, ask before risky commands' },
    { value: 'full', label: 'Full', hint: 'Run everything without asking' },
  ],
};

const DEFAULTS = { claude: 'acceptEdits', codex: 'ask', opencode: 'ask', antigravity: 'ask' };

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

// The observed setting is read-only. The menu always edits the next turn.
export function permissionDisplay(provider, level, chat) {
  const observed =
    chat?.provider === provider && chat.observedPermission
      ? currentLevel(provider, chat.observedPermission)?.label
      : '';
  const live = chat?.state === 'working' && observed;
  return {
    label: live ? observed + ' · live' : level.label,
    title: [
      observed && (live ? 'Current turn · ' : 'Last turn · ') + observed,
      'Next turn · ' + level.label,
      level.hint,
    ]
      .filter(Boolean)
      .join(' — '),
  };
}

export function permissionMenuMarkup(provider, value, esc, chat) {
  const current = currentLevel(provider, value)?.value;
  const observed = chat?.provider === provider && chat.observedPermission;
  const live = observed && chat.state === 'working';
  const line = observed ? (live ? 'Current' : 'Last') + ' · ' + currentLevel(provider, observed).label : '';
  return (
    (line ? '<small class="permission-observed">' + esc(line) + '</small>' : '') +
    '<small class="permission-next">Next turn · ' +
    esc(
      provider === 'codex'
        ? 'Codex'
        : provider === 'claude'
          ? 'Claude'
          : provider === 'antigravity'
            ? 'Antigravity'
            : 'OpenCode',
    ) +
    '</small>' +
    permissionLevels(provider)
      .map(
        (level) =>
          `<button type="button" class="permission-option" role="menuitemradio" data-level="${esc(level.value)}" aria-checked="${level.value === current}" title="${esc(level.hint)}">${esc(level.label)}</button>`,
      )
      .join('') +
    '<button type="button" class="permission-settings">Permission settings</button>'
  );
}
