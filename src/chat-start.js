// New chat start (Figma "Chat · empty"): one card per ready agent, each with
// the model a new chat would use, so picking an agent is one click.

const NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' };
const ORDER = ['claude', 'codex', 'opencode', 'antigravity'];

const cleanLabel = (model) => String(model.displayName || model.id).replace(/^\[[^\]]+\]\s*/, '');

// blocked(provider, model) says a model is out of usage: a card never
// defaults to one while another model of that agent can still run.
export function chatStartAgents({
  providers = [],
  models = [],
  selectedModel = '',
  providerOf,
  lastModel = {},
  blocked = () => false,
}) {
  const usable = models.filter((model) => !model.isAgent && !model.addon);
  const ready = providers.filter((provider) => provider.installed && provider.chatReady);
  return ready
    .map((provider) => {
      const own = usable.filter((model) => (model.provider || providerOf(model.id)) === provider.id);
      if (!own.length) return null;
      const open = own.filter((model) => !blocked(provider.id, model.id));
      const choices = open.length ? open : own;
      const pick =
        choices.find((model) => model.id === selectedModel) ||
        choices.find((model) => model.id === lastModel[provider.id]) ||
        choices[0];
      return {
        id: provider.id,
        name: NAMES[provider.id] || provider.name || provider.id,
        model: pick.id,
        label: cleanLabel(pick),
        selected: pick.id === selectedModel,
        blocked: !open.length,
      };
    })
    .filter(Boolean)
    .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}

// The folder a chat sends in: its own, or for a new chat the last folder
// chosen, which is also what the composer shows. An existing chat never
// borrows another folder. With no last folder, a new chat takes the obvious
// default (Home's folder or the most recent project) rather than asking.
export function chatFolder({ chat, chatCwd = '', defaultFolder = '' }) {
  if (chat?.cwd) return chat.cwd;
  if (chat?.threadId) return '';
  return chatCwd || defaultFolder || '';
}

// A chat with no thread yet is sent as a new chat. The companion may still
// have another chat selected (a side pane can switch it), so relying on its
// selection would put the message in that chat. A pending fork is the one
// exception: its context waits on the companion's selected chat.
export function needsFreshChat({ chat }) {
  return !chat?.threadId && !chat?.forkPending;
}

// Keep the selected chat while it is listed, or while it is the open chat:
// a chat that was just started is not in the session list until its next
// refresh, and falling back then would pull another conversation into Chat.
export function keepsSelection({ selected, threads = [], chat }) {
  if (!selected) return false;
  return chat?.threadId === selected || threads.some((thread) => thread.id === selected);
}

// Strip Windows extended-length prefixes (\\?\C:\... or \\?\UNC\server\share)
// so the same folder never appears twice in pickers or fails equality checks.
export function cleanFolderPath(path) {
  const value = String(path || '').trim();
  if (/^\\\\\?\\UNC\\/i.test(value)) return `\\\\${value.slice(8)}`;
  if (/^\\\\\?\\[a-z]:/i.test(value)) return value.slice(4);
  return value;
}

export function folderKey(path) {
  return cleanFolderPath(path)
    .replace(/[\\/]+$/, '')
    .replaceAll('/', '\\')
    .toLowerCase();
}
