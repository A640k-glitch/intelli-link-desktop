// Redesign v2 shell (Figma "Redesign v2", page 3): moves existing controls to
// where the design puts them and adds the few the design has that the page
// did not. Controls are moved, never copied, so app.js keeps wiring them.
//
// - Sidebar: a "New chat  Ctrl N" button on top; the footer profile shows the
//   service state and session count (the status bar is gone).
// - Chat header: the context meter (usage widget) sits with the header actions.
// - Composer: folder chip and model picker live in the composer's foot.
// - Chat history: a "Chats" heading with a new-chat button.

const $ = (selector) => document.querySelector(selector);

function svg(name) {
  return `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function startNewChat() {
  // app.js owns the new-chat flow; its header button is the entry point.
  $('#chat-new-btn')?.click();
}

function sidebarNewChat() {
  const scroll = $('#sidebar .side-scroll');
  if (!scroll || $('#side-new-chat')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'side-new-chat';
  button.className = 'side-new-chat';
  button.title = 'New chat (Ctrl N)';
  button.innerHTML = `${svg('edit')}<span>New chat</span><kbd>Ctrl N</kbd>`;
  button.addEventListener('click', startNewChat);
  // New chat heads the sidebar; the workspace menu lives on the titlebar brand.
  const workspace = $('#workspace-btn');
  if (workspace && scroll.contains(workspace)) workspace.after(button);
  else scroll.prepend(button);
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.code !== 'KeyN') return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    startNewChat();
  });
}

// "Online · 282 sessions" under the profile name, from the values app.js
// writes into the (hidden) status bar.
function profileStatus() {
  const chip = $('#sidebar .profile-chip .pc-copy');
  const conn = $('#sb-conn');
  const sessions = $('#sb-sessions');
  if (!chip || !conn || $('#pc-status')) return;
  const line = document.createElement('small');
  line.id = 'pc-status';
  line.className = 'pc-status';
  chip.append(line);
  const sync = () => {
    const text = conn.textContent || '';
    const state = /online/i.test(text) ? 'online' : /start|connect/i.test(text) ? 'connecting' : 'offline';
    const label = state === 'online' ? 'Online' : state === 'connecting' ? 'Connecting…' : 'Offline';
    line.dataset.state = state;
    // Home shows its "Local service offline" link only when it matters.
    document.documentElement.classList.toggle('v2-offline', state === 'offline');
    line.textContent = sessions?.textContent ? `${label} · ${sessions.textContent}` : label;
    line.title = text;
  };
  const observer = new MutationObserver(sync);
  for (const node of [conn, sessions])
    if (node) observer.observe(node, { childList: true, characterData: true, subtree: true });
  sync();
}

function chatHeader() {
  const right = $('#view-chat .chat-head-right');
  const usage = $('#usage-widget');
  if (!right || !usage || right.contains(usage)) return;
  right.prepend(usage);
}

function composerFoot() {
  const foot = $('#chat-form .compose-foot');
  if (!foot) return;
  const actions = foot.querySelector('.chat-submit-actions');
  const plus = foot.querySelector('.compose-plus-wrap');
  const cwd = $('#chat-cwd-badge');
  const model = $('#chat-form .chat-model-control');
  if (cwd && !foot.contains(cwd)) plus ? plus.after(cwd) : foot.prepend(cwd);
  if (model && !foot.contains(model)) {
    const spacer = document.createElement('span');
    spacer.className = 'compose-foot-grow';
    actions ? actions.before(spacer, model) : foot.append(spacer, model);
  }
}

function historyHead() {
  const pane = $('#chat-history-pane');
  if (!pane || $('#chat-history-head')) return;
  const head = document.createElement('div');
  head.id = 'chat-history-head';
  head.className = 'chat-history-head';
  head.innerHTML = `<strong>Chats</strong><button type="button" class="icon-btn" title="New chat (Ctrl N)" aria-label="New chat">${svg('edit')}</button>`;
  head.querySelector('button').addEventListener('click', startNewChat);
  const collapse = pane.querySelector('#chat-history-collapse');
  if (collapse) head.append(collapse);
  pane.prepend(head);
}

export function applyV2Shell() {
  sidebarNewChat();
  profileStatus();
  chatHeader();
  composerFoot();
  historyHead();
  document.documentElement.classList.add('v2-shell');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyV2Shell, { once: true });
else applyV2Shell();
