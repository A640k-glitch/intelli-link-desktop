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

// A recorded level is evidence, not a grant to send unsupported parameters.
export function effortSelection(choices, saved, recorded) {
  const override = choices.findIndex((option) => option.value === saved);
  const observed = choices.findIndex((option) => option.value === recorded);
  const index = Math.max(0, override >= 0 ? override : observed);
  const label =
    override < 0 && observed < 0 && recorded && recorded !== 'default'
      ? effortName(recorded) + ' · recorded'
      : choices[index].label;
  return { index, label };
}

const contextLabel = (size) =>
  size >= 1_000_000 ? `${Math.round(size / 1_000_000)}M` : size ? `${Math.round(size / 1000)}K` : '';

// Free models and agents first, then ones that need no API key, then by name.
export function byAccess(a, b) {
  const free = Number(Boolean(b.isFree || b.isAgent)) - Number(Boolean(a.isFree || a.isAgent));
  if (free) return free;
  const key = Number(Boolean(a.needsApiKey)) - Number(Boolean(b.needsApiKey));
  if (key) return key;
  return (a.displayName || a.id).localeCompare(b.displayName || b.id);
}

export function modelBadgeMarkup(model) {
  if (model?.isAgent) return '<span class="model-pill-agent">Agent</span>';
  if (model?.isFree) return '<span class="model-pill-free">Free</span>';
  if (model?.needsApiKey) {
    return '<svg class="ic model-key-icon" title="Requires API key" aria-label="Requires API key"><use href="#i-key"/></svg>';
  }
  return '';
}

// Rows are buttons with data-pick="<model id>". ready(provider) says whether a
// provider can chat now; logo(provider) and tag(model) give a section's head.
export function modelMenuMarkup(
  models,
  {
    selectedId,
    activeProvider,
    ready,
    logo,
    tag,
    esc,
    recentIds = [],
    groupOf = (model) => (model.isAgent ? 'opencode-agent' : model.provider),
  },
) {
  const byId = new Map(models.map((model) => [model.id, model]));
  const recent = recentIds
    .map((id) => byId.get(id))
    .filter((model) => model && ready(model.isAgent ? 'opencode' : model.provider))
    .slice(0, 4);

  const groups = new Map();
  if (selectedId && activeProvider && !models.some((model) => model.id === selectedId)) {
    const recorded = { id: selectedId, provider: activeProvider, unlisted: true };
    groups.set(groupOf(recorded), [recorded]);
  }
  for (const model of models) {
    const key = groupOf(model);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(model);
  }
  const renderRow = (model, isReady, showLogo = false) => {
    if (model.unlisted) {
      return `<button type="button" data-pick="${esc(model.id)}" aria-pressed="true" disabled><span>${esc(model.id)}<small class="model-facts">Current chat · Not listed</small></span></button>`;
    }
    const active = model.id === selectedId;
    const status = isReady
      ? active
        ? '<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg>'
        : ''
      : '<small>Unavailable</small>';
    const badge = modelBadgeMarkup(model);
    const context = contextLabel(model.contextWindow);
    const facts = [
      context && `${context} context`,
      model.reasoning.length ? `${model.reasoning.length} reasoning levels` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const mark = showLogo ? logo(model.isAgent ? 'opencode' : model.provider) : '';
    return `<button type="button" data-pick="${esc(model.id)}" aria-pressed="${active}" ${isReady ? '' : 'disabled'} title="${esc([model.description, facts].filter(Boolean).join(' — '))}">${mark}<span>${esc(model.displayName)}${facts ? `<small class="model-facts">${esc(facts)}</small>` : ''}</span>${badge}${status}</button>`;
  };

  const recentMarkup = recent.length
    ? `<section class="model-recent"><h3>Recent</h3>${recent.map((model) => renderRow(model, true, true)).join('')}</section>`
    : '';

  const entriesList = Array.from(groups);
  const openKey =
    entriesList.find(([, entries]) => entries.some((m) => m.id === selectedId))?.[0] ||
    entriesList.find(([key]) => ready(key === 'opencode-agent' ? 'opencode' : key))?.[0] ||
    entriesList[0]?.[0];

  const groupMarkup = entriesList
    .map(([key, entries]) => {
      const providerKey = key === 'opencode-agent' ? 'opencode' : key;
      const isReady = ready(providerKey);
      const sorted = [...entries].sort((a, b) => Number(!!b.unlisted) - Number(!!a.unlisted) || byAccess(a, b));
      const open = key === openKey ? ' open' : '';
      return (
        `<details class="model-group"${open}><summary class="model-group-head">` +
        logo(providerKey) +
        `<span class="model-group-title">${esc(tag(sorted[0]).label)}</span>` +
        `<small class="model-group-count">${sorted.length}</small>` +
        '<svg class="ic chev" aria-hidden="true"><use href="#i-chev"/></svg>' +
        '</summary><div class="model-group-body">' +
        sorted.map((model) => renderRow(model, isReady, false)).join('') +
        '</div></details>'
      );
    })
    .join('');

  return recentMarkup + groupMarkup;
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
