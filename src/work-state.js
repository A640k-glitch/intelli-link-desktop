// What counts as "working" for the sidebar, list rows and docked pane titles.
// A run is live while it starts or works; a docked pane works while anything
// it shows does: any live run (runs), any active chat (sessions) or its own
// chat (a docked chat).
const WORKING_CHAT_STATES = new Set(['working', 'responding', 'running', 'starting']);

// A chat is working while its turn starts, runs or responds.
export const isChatWorking = (chat) => WORKING_CHAT_STATES.has(String(chat?.state || '').toLowerCase());

export const isLiveRun = (run) =>
  ['starting', 'working', 'responding', 'running', 'inprogress', 'in_progress'].includes(
    String(run?.state || '').toLowerCase(),
  );

export function paneIsWorking(kind, { liveRuns = 0, activeThreadIds = new Set() } = {}) {
  if (kind === 'runs') return liveRuns > 0;
  if (kind === 'sessions') return activeThreadIds.size > 0;
  if (kind.startsWith('chat:')) return activeThreadIds.has(kind.slice(5));
  return false;
}
