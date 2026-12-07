// New chat start (Figma "Chat · empty"): one card per ready agent, each with
// the model a new chat would use, so picking an agent is one click.

const NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
const ORDER = ['claude', 'codex', 'opencode'];

const cleanLabel = model => String(model.displayName || model.id).replace(/^\[[^\]]+\]\s*/, '');

export function chatStartAgents({ providers = [], models = [], selectedModel = '', providerOf, lastModel = {} }) {
  const usable = models.filter(model => !model.isAgent && !model.addon);
  const ready = providers.filter(provider => provider.installed && provider.chatReady);
  return ready
    .map(provider => {
      const own = usable.filter(model => (model.provider || providerOf(model.id)) === provider.id);
      if (!own.length) return null;
      const pick = own.find(model => model.id === selectedModel)
        || own.find(model => model.id === lastModel[provider.id])
        || own[0];
      return {
        id: provider.id,
        name: NAMES[provider.id] || provider.name || provider.id,
        model: pick.id,
        label: cleanLabel(pick),
        selected: pick.id === selectedModel,
      };
    })
    .filter(Boolean)
    .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}
