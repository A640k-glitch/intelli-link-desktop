// The Terminal pane: a shell in the chat's folder, docked beside the chat.
//
// The companion runs the commands (companion/terminal.mjs); this module draws
// them and polls for output while a command runs. Polls send the last version
// seen and get only what changed, which mergeTerminalRead folds in.

import { commandElapsed } from './elapsed.js';
import { glideScroll, revealTarget, tidyOutput } from './reveal.js';

export const MAX_SHOWN_OUTPUT = 256 * 1024;
// Output arrives through terminal.updated events; this is only a safety re-read.
const SAFETY_READ_MS = 60_000;

export function mergeTerminalRead(shown, read) {
  const base = read?.reset ? [] : shown.map(entry => ({ ...entry }));
  const byId = new Map(base.map(entry => [entry.id, entry]));
  for (const incoming of read?.entries || []) {
    const known = byId.get(incoming.id);
    if (!known) {
      const fresh = { ...incoming };
      base.push(fresh);
      byId.set(fresh.id, fresh);
      continue;
    }
    const output = known.output + (incoming.output || '');
    Object.assign(known, incoming, { output, truncated: Boolean(known.truncated || incoming.truncated) });
  }
  for (const entry of base) {
    if (entry.output.length > MAX_SHOWN_OUTPUT) {
      entry.output = entry.output.slice(-MAX_SHOWN_OUTPUT);
      entry.truncated = true;
    }
  }
  return base;
}

// index runs from 0 to history.length; history.length is the empty new line.
export function stepHistory(history, index, direction) {
  if (!history.length) return { index: 0, value: '' };
  const next = Math.max(0, Math.min(history.length, index + direction));
  return { index: next, value: next === history.length ? '' : history[next] };
}

export function folderLabel(cwd) {
  if (!cwd) return '~';
  if (/^[A-Za-z]:[\\/]?$/.test(cwd)) return `${cwd.slice(0, 2)}\\`;
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || cwd;
}

const STATUS_TEXT = { done: '', failed: 'Failed', stopped: 'Stopped', running: '' };

// host: the pane body. actions: the pane head's action row. deps.api is the
// app's companion caller; deps.cwd() names the folder to start in.
export function createTerminalPane(host, actions, deps) {
  const { api, cwd: startFolder, chatId, esc, icon, onTitle, toast, agentCommands } = deps;
  let terminal = null;
  let version = 0;
  let entries = [];
  let running = false;
  let timer = 0;
  let disposed = false;
  let opening = null;
  let activeChatId = chatId?.() || '';
  let generation = 0;
  const history = [];
  let historyIndex = 0;
  const rows = new Map();
  const agentRows = new Map();

  host.classList.add('terminal-pane');
  host.innerHTML = `<div class="term-scroll" tabindex="-1"><details class="term-agent" hidden><summary class="term-agent-head"><span>Run by agents in this chat</span><b class="term-agent-count"></b></summary><div class="term-agent-log"></div></details><div class="term-log" role="log" aria-live="polite"></div>
      <p class="term-empty">Commands run in this folder with ${esc(navigator.platform?.startsWith('Win') ? 'PowerShell' : 'the shell')}. <kbd>Ctrl C</kbd> stops a command, <kbd>Ctrl L</kbd> clears.</p></div>
    <form class="term-input" autocomplete="off">
      <span class="term-prompt"></span>
      <input type="text" spellcheck="false" aria-label="Command" placeholder="Type a command" />
      <button type="submit" class="icon-btn term-run" title="Run (Enter)" aria-label="Run">${icon('arrow-up')}</button>
    </form>`;
  const scroller = host.querySelector('.term-scroll');
  const log = host.querySelector('.term-log');
  const empty = host.querySelector('.term-empty');
  const form = host.querySelector('.term-input');
  const input = form.querySelector('input');
  const prompt = form.querySelector('.term-prompt');
  const runButton = form.querySelector('.term-run');

  actions.insertAdjacentHTML('afterbegin', `
    <button type="button" class="icon-btn" data-term-stop hidden title="Stop the command (Ctrl C)" aria-label="Stop the command">${icon('stop')}</button>
    <button type="button" class="icon-btn" data-term-clear title="Clear (Ctrl L)" aria-label="Clear the terminal">${icon('trash')}</button>`);
  const stopButton = actions.querySelector('[data-term-stop]');
  const clearButton = actions.querySelector('[data-term-clear]');

  function setFolder(cwd) {
    if (!terminal) return;
    terminal.cwd = cwd;
    prompt.textContent = `${folderLabel(cwd)} ›`;
    prompt.title = cwd;
    onTitle?.(cwd);
  }

  function setRunning(next) {
    running = next;
    stopButton.hidden = !running;
    runButton.disabled = running;
    input.placeholder = running ? 'Running… Ctrl C stops it' : 'Type a command';
    host.classList.toggle('is-running', running);
  }

  // A row that opens or closes glides into view, so its output is never left half off-screen.
  scroller.addEventListener('toggle', event => {
    const row = event.target;
    if (!row.classList?.contains('term-entry')) return;
    requestAnimationFrame(() => {
      const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
      const body = row.querySelector('.term-entry-body');
      const height = row.querySelector('summary').offsetHeight + (row.open ? body.scrollHeight : 0);
      glideScroll(scroller, revealTarget({ top: row.getBoundingClientRect().top - base, height, viewTop: scroller.scrollTop, viewHeight: scroller.clientHeight }));
    });
  }, true);

  function nearBottom() { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40; }

  function drawEntry(entry, map = rows, into = log) {
    let row = map.get(entry.id);
    if (!row) {
      row = document.createElement('details');
      row.className = 'term-entry';
      // Keep new commands compact, including while they run. The status spinner
      // stays in the header and the user can expand any command at any time.
      row.open = false;
      row.innerHTML = `<summary class="term-line"><span class="term-entry-folder"></span><code class="term-command"></code><span class="term-state"></span><span class="term-time"></span></summary>
        <div class="term-entry-body"><p class="term-cut" hidden>Earlier output was cut to keep the newest part.</p><pre class="term-output"></pre></div>`;
      map.set(entry.id, row);
      into.append(row);
    }
    row.dataset.state = entry.status;
    row.querySelector('.term-entry-folder').textContent = `${folderLabel(entry.cwd)} ›`;
    row.querySelector('.term-entry-folder').title = entry.cwd || '';
    row.querySelector('.term-command').textContent = entry.command;
    const label = entry.status === 'failed' && Number.isInteger(entry.exitCode) ? `Exit code ${entry.exitCode}` : STATUS_TEXT[entry.status] || '';
    row.querySelector('.term-state').textContent = label;
    row.querySelector('.term-time').textContent = commandElapsed(entry);
    row.querySelector('.term-cut').hidden = !entry.truncated;
    const pre = row.querySelector('.term-output');
    const shown = tidyOutput(entry.output);
    if (pre.textContent !== shown) pre.textContent = shown;
    pre.hidden = !shown;
  }

  // Commands the agents ran in this chat, read-only and collapsed, so the pane
  // lists everything that ran here, not only what was typed into it.
  function syncAgentCommands() {
    const list = agentCommands?.() || [];
    const group = host.querySelector('.term-agent');
    const into = group.querySelector('.term-agent-log');
    const ids = new Set(list.map(entry => entry.id));
    for (const [id, row] of agentRows) if (!ids.has(id)) { row.remove(); agentRows.delete(id); }
    for (const entry of list) drawEntry(entry, agentRows, into);
    group.hidden = !list.length;
    group.querySelector('.term-agent-count').textContent = list.length ? String(list.length) : '';
  }

  // A running command's time counts up once a second, so it is clear what is still going and what is done.
  let clock = null;
  function tickClock() {
    for (const entry of entries) if (entry.status === 'running') rows.get(entry.id)?.querySelector('.term-time')?.replaceChildren(commandElapsed(entry));
  }

  function render() {
    const stick = nearBottom();
    const ids = new Set(entries.map(entry => entry.id));
    for (const [id, row] of rows) if (!ids.has(id)) { row.remove(); rows.delete(id); }
    for (const entry of entries) drawEntry(entry);
    empty.hidden = entries.length > 0;
    const anyRunning = entries.some(entry => entry.status === 'running');
    if (anyRunning && !clock) clock = setInterval(tickClock, 1000);
    else if (!anyRunning && clock) { clearInterval(clock); clock = null; }
    if (stick) scroller.scrollTop = scroller.scrollHeight;
  }

  function apply(read) {
    version = read.version;
    entries = mergeTerminalRead(entries, read);
    // A chat's terminal comes back after a restart with its saved commands:
    // Up and Down walk them too, not only commands typed since.
    if (!history.length) {
      for (const entry of entries) if (!String(entry.id).startsWith('note-') && entry.command && history.at(-1) !== entry.command) history.push(entry.command);
      historyIndex = history.length;
    }
    setFolder(read.cwd);
    setRunning(read.running);
    render();
  }

  async function open(note = '') {
    if (opening) return opening;
    const requestedGeneration = generation;
    const task = (async () => {
      const folder = terminal?.cwd || startFolder?.() || '';
      const data = await api('/terminal/open', { method: 'POST', body: { cwd: folder, chatId: activeChatId } });
      if (disposed || requestedGeneration !== generation) return;
      terminal = { id: data.id, cwd: data.cwd };
      version = 0;
      entries = [];
      rows.clear();
      log.replaceChildren();
      setFolder(data.cwd);
      if (note) {
        entries = [...entries, { id: `note-${Date.now()}`, command: note, status: 'stopped', exitCode: null, cwd: data.cwd, output: '' }];
        render();
      }
    })();
    opening = task;
    try { await task; } finally { if (opening === task) opening = null; }
  }

  function syncChat() {
    const next = chatId?.() || '';
    if (next === activeChatId || disposed) return;
    generation += 1;
    activeChatId = next;
    terminal = null;
    opening = null;
    version = 0;
    entries = [];
    history.length = 0;
    historyIndex = 0;
    rows.clear();
    log.replaceChildren();
    empty.hidden = false;
    agentRows.clear();
    host.querySelector('.term-agent-log').replaceChildren();
    syncAgentCommands();
    setRunning(false);
    prompt.textContent = `${folderLabel(startFolder?.() || '')} ›`;
    open().then(poll).catch(error => toast?.(error?.message || 'Could not restore this chat’s terminal.', 'err'));
  }

  async function poll() {
    clearTimeout(timer);
    if (disposed || !terminal) return;
    try {
      const read = await api(`/terminal?id=${encodeURIComponent(terminal.id)}&since=${version}`);
      if (disposed) return;
      apply(read);
    } catch (error) {
      if (disposed) return;
      if (error?.status === 404) {
        setRunning(false);
        await open().catch(() => {});
        return;
      }
      // Offline for a moment: keep trying while a command runs.
    }
    if (running && !disposed) timer = setTimeout(poll, SAFETY_READ_MS);
  }

  async function run(command) {
    if (!command.trim()) return;
    if (running) { toast?.('A command is still running. Stop it first (Ctrl C).', 'info'); return; }
    if (history.at(-1) !== command) history.push(command);
    historyIndex = history.length;
    input.value = '';
    try {
      if (!terminal) await open();
      setRunning(true);
      try {
        await api('/terminal/run', { method: 'POST', body: { id: terminal.id, command } });
      } catch (error) {
        if (error?.status !== 404) throw error;
        await open();
        await api('/terminal/run', { method: 'POST', body: { id: terminal.id, command } });
      }
      await poll();
    } catch (error) {
      setRunning(false);
      toast?.(error?.message || 'The command could not run.', 'err');
    }
  }

  async function stop() {
    if (!terminal || !running) return;
    try { await api('/terminal/stop', { method: 'POST', body: { id: terminal.id } }); } catch (error) { toast?.(error?.message || 'Could not stop the command.', 'err'); }
    poll();
  }

  async function clear() {
    entries = entries.filter(entry => entry.status === 'running');
    render();
    if (!terminal) return;
    try {
      await api('/terminal/clear', { method: 'POST', body: { id: terminal.id } });
      await poll();
    } catch { /* the next poll catches up */ }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    run(input.value);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const step = stepHistory(history, historyIndex, event.key === 'ArrowUp' ? -1 : 1);
      historyIndex = step.index;
      input.value = step.value;
      requestAnimationFrame(() => input.setSelectionRange(input.value.length, input.value.length));
    } else if (event.ctrlKey && event.key.toLowerCase() === 'c' && input.selectionStart === input.selectionEnd && running) {
      event.preventDefault();
      stop();
    } else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      clear();
    }
  });
  // Empty space focuses the input; command summaries remain independent toggles.
  scroller.addEventListener('click', event => {
    if (!event.target.closest('.term-entry') && !String(window.getSelection?.() || '')) input.focus();
  });
  stopButton.addEventListener('click', stop);
  clearButton.addEventListener('click', clear);

  syncAgentCommands();
  open().then(poll).catch(error => toast?.(error?.message || 'The terminal could not start. Is the local service running?', 'err'));

  return {
    focus() { input.focus(); },
    get cwd() { return terminal?.cwd || ''; },
    // The companion came back: a terminal from before it restarted is gone.
    reconnect() { if (terminal) poll(); else open().then(poll).catch(() => {}); },
    syncChat,
    syncAgentCommands,
    // The companion announced a change to these terminals.
    updated(ids) { if (terminal && ids?.includes(terminal.id)) poll(); },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      if (clock) clearInterval(clock);
    },
  };
}
