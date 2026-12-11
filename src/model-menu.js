// The model menu shared by the main chat and every docked chat: the list of
// models grouped by provider, and the reasoning effort choices of a model.

const EFFORT_NAMES = { xhigh: 'Extra high' };
const effortName = (value) => EFFORT_NAMES[value] || value.charAt(0).toUpperCase() + value.slice(1);

// options: [{ reasoningEffort }] the model supports. The first choice ('')
// leaves the level to the model or provider.
export function effortChoices(options, defaultReasoning) {
  const known = options.find((option) => option.reasoningEffort === defaultReasoning);
  const defaultText = known ? effortName(known.reasoningEffort) : 'Default';
  return [
    { value: '', label: defaultText, accessibleLabel: known ? `${defaultText} (model default)` : 'Provider default' },
    ...options.map(({ reasoningEffort }) => ({ value: reasoningEffort, label: effortName(reasoningEffort) })),
  ];
}

const contextLabel = (size) =>
  size >= 1_000_000 ? `${Math.round(size / 1_000_000)}M` : size ? `${Math.round(size / 1000)}K` : '';

// Free models and agents first, then ones that need no API key, then by name.
function byAccess(a, b) {
  const free = Number(Boolean(b.isFree || b.isAgent)) - Number(Boolean(a.isFree || a.isAgent));
  if (free) return free;
  const key = Number(Boolean(a.needsApiKey)) - Number(Boolean(b.needsApiKey));
  if (key) return key;
  return (a.displayName || a.id).localeCompare(b.displayName || b.id);
}

// Rows are buttons with data-pick="<model id>". ready(provider) says whether a
// provider can chat now; logo(provider) and tag(model) give a section's head.
export function modelMenuMarkup(
  models,
  { selectedId, ready, logo, tag, esc, groupOf = (model) => (model.isAgent ? 'opencode-agent' : model.provider) },
) {
  const groups = new Map();
  for (const model of models) {
    const key = groupOf(model);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(model);
  }
  return Array.from(groups, ([key, entries]) => {
    const providerKey = key === 'opencode-agent' ? 'opencode' : key;
    const isReady = ready(providerKey);
    const sorted = [...entries].sort(byAccess);
    return (
      '<section><h3>' +
      logo(providerKey) +
      esc(tag(sorted[0]).label) +
      '</h3>' +
      sorted
        .map((model) => {
          const active = model.id === selectedId;
          const status = isReady
            ? active
              ? '<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg>'
              : ''
            : '<small>Unavailable</small>';
          const badge = model.isAgent
            ? '<span class="model-pill-agent">Agent</span>'
            : model.isFree
              ? '<span class="model-pill-free">Free</span>'
              : model.needsApiKey
                ? '<svg class="ic model-key-icon" title="Requires API key" aria-label="Requires API key"><use href="#i-key"/></svg>'
                : '';
          const context = contextLabel(model.contextWindow);
          const facts = [
            context && `${context} context`,
            model.reasoning.length ? `${model.reasoning.length} reasoning levels` : '',
          ]
            .filter(Boolean)
            .join(' · ');
          return `<button type="button" data-pick="${esc(model.id)}" aria-pressed="${active}" ${isReady ? '' : 'disabled'} title="${esc([model.description, facts].filter(Boolean).join(' — '))}"><span>${esc(model.displayName)}${facts ? `<small class="model-facts">${esc(facts)}</small>` : ''}</span>${badge}${status}</button>`;
        })
        .join('') +
      '</section>'
    );
  }).join('');
}

// Writes the menu rows only when they changed, so an open menu is not redrawn for nothing.
export function setModelRows(host, rows) {
  if (host.dataset.rows === rows) return;
  host.innerHTML = rows;
  host.dataset.rows = rows;
}

// A conversation keeps the model it started with (the companion refuses a
// switch), so picking another one means starting a new chat.
export function needsNewChat(chatModel, pickedModel) {
  return Boolean(chatModel && pickedModel && chatModel.toLowerCase() !== pickedModel.toLowerCase());
}
