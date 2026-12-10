// Two small jobs for the Terminal pane. First, the one-time hint that points
// at Split view the first two times an agent starts a command, so people find
// the pane that lists everything agents ran in a chat. Second, turning a
// chat's tool messages into read-only rows for that pane.

const STARTED = /^(started|running|in.?progress|background process started)$/i;
export const HINT_LIMIT = 2;

export function isStartedCommand(message) {
  if (!message || message.role !== 'tool') return false;
  return Boolean(message.command || message.persistent) && STARTED.test(message.status || '');
}

// count()/save(): how many hints were shown so far, kept across restarts.
// isDocked(): is the Terminal pane already open. show(): draw the hint.
export function createTerminalHint({ count, save, isDocked, show }) {
  const seen = new Set();
  return {
    note(message) {
      if (!isStartedCommand(message)) return;
      const id = String(message.id ?? message.command);
      if (seen.has(id)) return;
      seen.add(id);
      const shown = count();
      if (shown >= HINT_LIMIT || isDocked()) return;
      save(shown + 1);
      show();
    },
  };
}

const rowStatus = (message) => {
  if (STARTED.test(message.status || '')) return 'running';
  if (
    /fail|error|declin|denied/i.test(message.status || '') ||
    (Number.isInteger(message.exitCode) && message.exitCode !== 0)
  )
    return 'failed';
  return 'done';
};

export function agentCommandRows(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role === 'tool' && message.command)
    .map((message) => ({
      id: `agent-${message.id ?? message.command}`,
      command: String(message.command).split(/\r?\n/, 1)[0].trim(),
      status: rowStatus(message),
      exitCode: Number.isInteger(message.exitCode) ? message.exitCode : null,
      cwd: message.cwd || '',
      output: typeof message.output === 'string' ? message.output : '',
    }));
}
