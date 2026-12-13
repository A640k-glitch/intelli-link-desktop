import { wireRuns } from './agent-runs.js';
import { chatHistoryFolds as foldsAt } from './chat-history-fold.js';
import { approvalKeyAction, approvalPlacement, placeApprovalCard } from './approval-card.js';
import { hideCallout, showCallout } from './hint-callout.js';
import { keepFlagsTogether } from './command-flags.js';
import { isClaudeUsage, lastCallContext } from './context-used.js';
import { currentLevel, permissionDisplay, permissionMenuMarkup, permissionLevels } from './permission-levels.js';
import { isSkillSuggestion, skillSuggestApproval, skillSuggestCopy, skillSuggestDecision } from './skill-suggestion-approval.js';
import { isToolApproval, toolApprovalDetail, toolApprovalTitle } from './tool-approval-text.js';
import { DEFAULT_MAIN_BRAIN } from './main-brain.js';
import { openOpenCodeConnect } from './opencode-connect.js';
import { updateInbox } from './chat-inbox.js';
import { activityMarkup, runningSummary, teamMembersMarkup } from './team-activity.js';
import { agentCommandRows, createTerminalHint } from './terminal-hint.js';
import { runNotices } from './runs-board.js';
import { isChatWorking, isLiveRun, paneIsWorking } from './work-state.js';
import { cleanChatTitle, groupByRecency, historyWindow, readableToolOutput, sessionStateLabel } from './chat-list.js';
import {
  filterAndPartitionSessions,
  formatModelBadge,
  groupSessionsByProject,
  hasRealSessionTitle,
  isInternalRunSession,
  sessionDisplayTitle,
  sessionFolderName,
} from './sessions-view.js';
import { isInPageLink } from './answer-links.js';
import { createSharedGets } from './shared-get.js';
import { syncChatUserMessageDisclosure, syncChatUserMessageDisclosures } from './chat-message-disclosure.js';
import { byAccess, effortChoices, effortSelection, modelBadgeMarkup, modelMenuMarkup, setModelRows } from './model-menu.js';
import { MIN_MAIN_WIDTH, MIN_PANE_WIDTH } from './pane-layout.js';
import { fitUiScale } from './ui-scale.js';
import { marked } from './vendor/marked.esm.js';
import DOMPurify from './vendor/purify.es.js';
import { mountAllOrbs } from './orb3d.js';
import { readableError } from './error-text.js';
import { wireAccounts } from './accounts.js';
import { createBrowserViews } from './browser-views.js';
import { splitMemoryCitations } from './message-text.js';
import { messageProvider, normalizeMessages } from './transcript-messages.js';
import { activitySummary, formatElapsed, groupTranscriptItems } from './turn-activity.js';
import { isDocReaderOpen, isReadableDocPath, openDocReader } from './doc-reader.js';
import { runsOf } from './runs-payload.js';
import { wirePaneDock, flashPanel } from './pane-dock.js';
import { createTerminalPane } from './terminal-view.js';
import { createWorkspacePane } from './workspace-pane.js';
import { homeRecentCards, greeting } from './home-recent.js';
import { homeSendPlan, modelMenuGroups, folderChipLabel } from './home-composer.js';
import { guideSteps } from './guide-steps.js';
import { agentCard, cleanVersion, formatCompactQuota } from './agent-cards.js';
import { recordFeedback, feedbackItems } from './feedback-history.js';
import { capabilityFile, definitionText, mattSkill, normalizeCapabilities } from './capabilities.js';
import { chatStartAgents, chatFolder, needsFreshChat, keepsSelection, cleanFolderPath, folderKey } from './chat-start.js';
import { createProviderAlerts, providerBlocked } from './provider-alerts.js';
import { layoutConnectionBus, syncConnectionMaps } from './connection-map.js';
import { settingsSection, SETTINGS_SECTIONS, systemTheme, textSizeChoice } from './settings-sections.js';
import { streamCompanionEvents } from './companion-events.js';
import { codexLoginRecheckDelay } from './codex-login.js';
let refreshRuns;
// Side panes (pane-dock.js) and the main view's chat opener they hand back to.
let paneDock = null;
let workspaceRun = null;
let workspaceFolder = '';
let restoredWorkspaceFolder = '';
// The workspace target opened last, so a fresh window shows that run or folder
// straight away instead of waiting for the chat to load.
const WORKSPACE_OPEN_KEY = 'il-workspace-open-v1';
// Runs whose first edit has already asked for the Workspace pane.
const workspaceEditProbes = { opened: new Set(), pending: new Set(), reading: false, at: 0 };
// The main composer's file actions, shared with docked chats (pick, screen, stage).
let composerFiles = null;
let openChatInMain = null;
let accountsController = null;
let openTeamLaunch;
window.__intelliLinkLoaded = true;
// The composer and context meter as the page ships them, before anything is
// drawn into them: docked chats are made from these (chat-pane.js).
const PRISTINE_MARKUP = {
  composer: document.getElementById('chat-form')?.outerHTML || '',
  usage: document.getElementById('usage-widget')?.outerHTML || '',
};
mountAllOrbs();

/* ---------------- Universal Reliable Clipboard Copy ---------------- */
async function copyToClipboard(text) {
  if (!text) return false;
  let copied = false;
  // 1. Try modern Async Clipboard API
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (e) {
    console.warn('[Clipboard] navigator.clipboard failed, trying fallback', e);
  }
  // 2. Fallback using invisible textarea + execCommand('copy')
  if (!copied) {
    const focused = document.activeElement;
    const selection = window.getSelection();
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
    const ta = document.createElement('textarea');
    try {
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '0';
      ta.style.width = '2em';
      ta.style.height = '2em';
      ta.style.padding = '0';
      ta.style.border = 'none';
      ta.style.outline = 'none';
      ta.style.boxShadow = 'none';
      ta.style.background = 'transparent';
      ta.style.opacity = '0.01';
      ta.setAttribute('readonly', '');
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = document.execCommand('copy');
    } catch (err) {
      console.error('[Clipboard] Fallback execCommand failed', err);
    } finally {
      ta.remove();
      if (focused?.isConnected) focused.focus({ preventScroll: true });
      if (selection && ranges.length) {
        selection.removeAllRanges();
        for (const range of ranges) if (range.commonAncestorContainer.isConnected) selection.addRange(range);
      }
    }
  }
  return copied;
}


/* ---------------- Zoom-safe positioning helpers ---------------- */
function getZoomFactor() {
  const z = parseFloat(document.body.style.zoom);
  return (z && !isNaN(z)) ? z : 1;
}

function getZoomedRect(el) {
  const r = el.getBoundingClientRect();
  const z = getZoomFactor();
  return {
    top: r.top / z,
    bottom: r.bottom / z,
    left: r.left / z,
    right: r.right / z,
    width: r.width / z,
    height: r.height / z
  };
}

function getZoomedViewport() {
  const z = getZoomFactor();
  return {
    width: window.innerWidth / z,
    height: window.innerHeight / z
  };
}

// Every floating layer (select menus, popovers, tooltips, flyouts) anchors to
// an element. When the app zoom changes those anchors move, so each layer
// registers a reposition callback here instead of keeping stale coordinates.
const floatingRepositioners = new Set();
function registerFloatingReposition(callback) {
  floatingRepositioners.add(callback);
  return () => floatingRepositioners.delete(callback);
}
function repositionFloatingLayers() {
  for (const callback of floatingRepositioners) {
    try { callback(); } catch { /* one stale layer must not block the rest */ }
  }
}
window.addEventListener('resize', repositionFloatingLayers);
// Capturing scroll events also catches nested pane/dialog scrollers. Keep
// fixed-position menus beside their trigger while a user scrolls the host.
document.addEventListener('scroll', repositionFloatingLayers, true);

/* ---------------- custom session target popout ---------------- */
// Lists sessions to send the Home message to. Opened from the Home + menu
// ("Continue a session…") or from the session chip once one is chosen.
let openTargetPopout = () => {};

// Places a fixed menu under its anchor, or above it when there is more room
// there, and keeps it inside the window.
function placeFloatingMenu(menu, anchor, { gap = 6, maxHeight = 420 } = {}) {
  const r = getZoomedRect(anchor);
  const viewport = getZoomedViewport();
  menu.style.position = 'fixed';
  menu.style.margin = '0';
  menu.style.maxWidth = (viewport.width - 16) + 'px';
  const below = viewport.height - r.bottom - gap - 8;
  const above = r.top - gap - 8;
  const openBelow = below >= Math.min(maxHeight, 240) || below >= above;
  menu.style.maxHeight = Math.max(120, Math.min(maxHeight, openBelow ? below : above)) + 'px';
  const height = menu.offsetHeight;
  menu.style.top = (openBelow ? r.bottom + gap : Math.max(8, r.top - gap - height)) + 'px';
  menu.style.bottom = 'auto';
  menu.style.right = 'auto';
  const width = menu.offsetWidth;
  menu.style.left = Math.max(8, Math.min(r.left, viewport.width - width - 8)) + 'px';
}

function initTargetPopout() {
  const btn = $('#target-select-btn');
  const popout = $('#target-popout');
  const search = $('#tp-search-input');
  if (!btn || !popout) return;
  let anchor = btn;

  function renderList(query = '') {
    const list = $('#tp-list');
    if (!list) return;
    const q = query.toLowerCase();
    const items = state.threads.filter(t => !q || (t.title && t.title.toLowerCase().includes(q)));
    setText('#tp-count', `${items.length} ${items.length === 1 ? 'session' : 'sessions'}`);
    if (!items.length) {
      list.innerHTML = '<p class="tp-empty">No matching sessions</p>';
      return;
    }
    const currentId = $('#quick-target')?.value;
    list.innerHTML = items.map(t => {
      const isAct = t.id === currentId;
      const updated = t.updated || t.updatedAt || t.createdAt;
      const subTime = updated ? timeAgo(updated) : '';
      return `
        <button type="button" class="tp-item${isAct ? ' active' : ''}" data-thread-id="${esc(t.id)}" role="option" aria-selected="${isAct}" title="${esc(t.title || 'Untitled session')}">
          <span class="tp-label">${esc(t.title || 'Untitled session')}</span>
          ${subTime && subTime !== '—' ? `<span class="tp-time">${esc(subTime)}</span>` : ''}
        </button>
      `;
    }).join('');
  }

  const position = () => placeFloatingMenu(popout, anchor, { maxHeight: 440 });
  registerFloatingReposition(() => {
    if (!popout.hidden) position();
  });
  const close = () => {
    popout.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  openTargetPopout = (from = btn) => {
    anchor = from && from.isConnected && from.offsetParent ? from : btn;
    renderList();
    popout.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    position();
    if (search) { search.value = ''; setTimeout(() => search.focus(), 30); }
  };
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (!popout.hidden) close();
    else openTargetPopout(btn);
  });

  search?.addEventListener('input', () => { renderList(search.value); position(); });
  search?.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); anchor?.focus?.(); }
    if (e.key === 'Enter') { e.preventDefault(); $('#tp-list .tp-item')?.click(); }
  });

  $('#tp-list')?.addEventListener('click', e => {
    const item = e.target.closest('[data-thread-id]');
    if (!item) return;
    const sel = $('#quick-target');
    if (sel) { sel.value = item.dataset.threadId; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    close();
    $('#quick-input')?.focus();
  });

  document.addEventListener('click', e => {
    if (!popout.hidden && !popout.contains(e.target) && !btn.contains(e.target)) close();
  });
}

/* ---------------- Home composer: folder, model, mic ---------------- */
// Native folder picker for the default folder (Home chip, Guide step).
let pickHomeFolder = async () => {};

function homeFolder() {
  const saved = store.get('il-home-folder', '');
  return saved;
}

function renderHomeComposer() {
  const target = threadById($('#quick-target')?.value);
  const targetControl = $('#view-home .target-control');
  if (targetControl) targetControl.hidden = !target;
  const folderChip = $('#home-folder');
  if (folderChip) {
    folderChip.hidden = Boolean(target);
    const folder = homeFolder();
    setText('#home-folder-label', folderChipLabel(folder));
    folderChip.title = folder || 'Choose a folder for the new chat';
  }
  setText('#target-select-label', target ? target.title : 'No session selected');
  $('#target-select-btn')?.setAttribute('title', target ? `Sends to “${target.title}”` : 'Session that gets this message');
  const model = ensureSelectedModel();
  const modelButton = $('#home-model');
  if (modelButton) {
    modelButton.hidden = Boolean(target);
    setText('#home-model-label', model ? agentName(model.provider) + ' · ' + model.displayName : state.selectedModel ? 'Choose model' : 'Connect account');
    modelButton.title = model ? `${model.displayName} · Model for new chats` : 'Connect a provider to choose a model';
  }
  renderPermissionChips();
  accountsController?.renderChip?.();
  const input = $('#quick-input');
  if (input) input.placeholder = target ? `Message “${target.title}”…` : 'Message your agent…';
}

function wireHomeComposer() {
  const menus = ['#home-plus-menu', '#home-folder-menu', '#home-model-menu'].map(selector => $(selector)).filter(Boolean);
  // The composer card is a containing block for fixed children (it clips and
  // offsets them), so the menus live at the window root, like the other popmenus.
  const root = $('#window');
  if (root) for (const menu of menus) if (menu.parentElement !== root) root.append(menu);
  const owners = new Map([['home-plus-menu', '#home-plus'], ['home-folder-menu', '#home-folder'], ['home-model-menu', '#home-model']]);
  const closeMenus = except => {
    for (const menu of menus) {
      if (menu === except || menu.hidden) continue;
      menu.hidden = true;
      $(owners.get(menu.id))?.setAttribute('aria-expanded', 'false');
    }
  };
  const toggleMenu = (menu, anchor, build) => {
    if (!menu || !anchor) return;
    if (!menu.hidden) { closeMenus(); return; }
    closeMenus(menu);
    closeOtherUsagePopovers(null);
    build?.();
    menu.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    placeFloatingMenu(menu, anchor, { maxHeight: 360 });
  };
  registerFloatingReposition(() => {
    for (const menu of menus) if (!menu.hidden) placeFloatingMenu(menu, $(owners.get(menu.id)), { maxHeight: 360 });
  });
  document.addEventListener('click', event => {
    if (event.target.closest('.home-menu, #home-plus, #home-folder, #home-model')) return;
    closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menus.every(menu => menu.hidden)) return;
    closeMenus();
  });

  const setHomeFolder = path => {
    store.set('il-home-folder', path);
    renderHomeComposer();
    renderGuideSteps();
  };
  async function browseHomeFolder() {
    try {
      const picked = isTauri
        ? await invoke('pick_folder', { title: 'Select working folder on your PC', start: null })
        : (await api('/pick-folder', { method: 'POST', body: { title: 'Select working folder on your PC' } }))?.path;
      if (!picked) return;
      const verified = await api('/folder/verify', { method: 'POST', body: { path: picked } });
      if (!verified?.verified || !verified.path) throw Error('The local service could not verify this folder. Choose it again.');
      setHomeFolder(verified.path);
    } catch (error) {
      toast(errorMessage(error, 'Could not open the folder picker.'), 'err');
    }
  }

  pickHomeFolder = browseHomeFolder;
  $('#home-plus')?.addEventListener('click', event => toggleMenu($('#home-plus-menu'), event.currentTarget));
  $('#home-plus-menu')?.addEventListener('click', event => {
    const item = event.target.closest('.popmenu-item');
    if (!item) return;
    event.stopPropagation();
    closeMenus();
    if (item.hasAttribute('data-home-continue')) openTargetPopout($('#home-plus'));
    if (item.hasAttribute('data-home-browse')) void browseHomeFolder();
  });

  $('#home-folder')?.addEventListener('click', event => toggleMenu($('#home-folder-menu'), event.currentTarget, () => {
    const current = homeFolder().toLowerCase();
    const rows = recentFolderChoices(6).map(path => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'popmenu-item';
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(path.toLowerCase() === current));
      button.title = path;
      button.dataset.folder = path;
      button.innerHTML = `${icon('folder')}<span>${esc(basename(path) || path)}</span>`;
      return button;
    });
    const browse = document.createElement('button');
    browse.type = 'button';
    browse.className = 'popmenu-item';
    browse.setAttribute('role', 'menuitem');
    browse.dataset.homeBrowse = '';
    browse.innerHTML = `${icon('plus')}<span>Choose another folder…</span>`;
    $('#home-folder-menu').replaceChildren(...rows, browse);
  }));
  $('#home-folder-menu')?.addEventListener('click', event => {
    const item = event.target.closest('.popmenu-item');
    if (!item) return;
    closeMenus();
    if (item.dataset.folder) setHomeFolder(item.dataset.folder);
    else void browseHomeFolder();
  });

  $('#home-model')?.addEventListener('click', event => {
    const models = allModels().filter(model => !model.addon);
    if (!models.length) { navigate('settings/providers'); return; }
    toggleMenu($('#home-model-menu'), event.currentTarget, () => {
      const byId = new Map(models.map(model => [model.id, model]));
      const blockCtx = { providers: state.providers || [], usageBlocks: state.usageBlocks || [] };
      const recent = recentModels().map(id => byId.get(id)).filter(Boolean).slice(0, 4);
      const groups = modelMenuGroups(models, state.selectedModel, model => modelTag(model).label);
      const openGroup = groups.find(g => g.items.some(i => i.selected))?.label || groups[0]?.label;
      const renderItem = (item, showMark = true) => {
        const model = byId.get(item.id) || item;
        const badge = modelBadgeMarkup(model);
        const blocked = providerBlocked(blockCtx, model.provider, model.id);
        const note = blocked ? `<small class="home-model-blocked">${esc(blocked.split(' · ')[0])}</small>` : '';
        return `<button type="button" class="popmenu-item" role="menuitemradio" aria-checked="${model.id === state.selectedModel}" data-model="${esc(model.id)}">${showMark ? `<span class="home-model-mark">${providerLogoMarkup(model.provider)}</span>` : ''}<span class="home-model-name">${esc(item.name || model.displayName.replace(/^\[[^\]]+\]\s*/, ''))}</span>${badge}${note}</button>`;
      };
      const recentHtml = recent.length
        ? `<div class="model-recent"><div class="popmenu-caption">Recent</div>${recent.map(m => renderItem({ id: m.id, name: m.displayName.replace(/^\[[^\]]+\]\s*/, '') }, true)).join('')}</div>`
        : '';
      const groupsHtml = groups.map(group => {
        const sortedItems = [...group.items].sort((a, b) => byAccess(byId.get(a.id) || a, byId.get(b.id) || b));
        const firstModel = byId.get(sortedItems[0]?.id);
        const open = group.label === openGroup ? ' open' : '';
        return `<details class="model-group"${open}><summary class="model-group-head">${providerLogoMarkup(firstModel?.provider)}<span class="model-group-title">${esc(group.label)}</span><small class="model-group-count">${sortedItems.length}</small><svg class="ic chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="model-group-body">${sortedItems.map(item => renderItem(item, false)).join('')}</div></details>`;
      }).join('');
      $('#home-model-menu').innerHTML = recentHtml + groupsHtml;
    });
  });
  $('#home-model-menu')?.addEventListener('click', event => {
    const item = event.target.closest('[data-model]');
    if (!item) return;
    closeMenus();
    selectModel(item.dataset.model);
  });

  $('#target-clear')?.addEventListener('click', () => {
    const select = $('#quick-target');
    if (select) { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); }
    $('#quick-input')?.focus();
  });
  wireDictation($('#home-mic'), $('#quick-input'), null);
  renderHomeComposer();
}

let editingCapability = null;
let editingVersion = 0;
async function openCapabilityEditor(cap) {
  const version = ++editingVersion;
  editingCapability = null;
  const file = capabilityFile(cap);
  const path = file.path;
  const field = $('#editor-content');
  const save = $('#editor-save');
  setText('#editor-title', cap.name);
  // Windows long-path prefixes (\?\) are an implementation detail, not part of the path.
  setText('#editor-path', path.replace(/^\\\\\?\\/, '') || (cap.builtin ? 'Workspace preferences' : 'No definition file'));
  setText('#editor-badge', cap.type);
  setText('#editor-format', cap.builtin ? 'JSON' : file.format);
  setText('#editor-banner-text', cap.builtin ? 'Edit the display name and description of this built-in.' : 'Save changes to this definition in your library folder.');
  setText('#editor-status', 'Loading…');
  field.value = ''; field.disabled = true; save.disabled = true;
  if (!$('#editor-dialog').open) $('#editor-dialog').showModal();
  try {
    if (!cap.builtin && file.error) throw new Error(file.error);
    const source = cap.builtin ? JSON.stringify({name:cap.name,description:cap.description},null,2) :
      definitionText(await api('/capability?path='+encodeURIComponent(path)));
    if (version !== editingVersion) return;
    // Text areas turn CRLF into LF, so compare without line endings and write
    // the file back with the endings it had.
    const crlf = source.includes('\r\n');
    const shown = source.replace(/\r\n/g, '\n');
    editingCapability = {cap,path,source,crlf};
    field.value = shown; field.disabled = false; save.disabled = false;
    field.oninput = () => {
      updateEditorGutter(field,$('#editor-gutter'));
      setText('#editor-chars', field.value.length + ' characters');
      const dirty = field.value !== shown;
      setText('#editor-status', dirty ? 'Unsaved changes' : 'No changes');
      save.disabled = !dirty;
    };
    field.oninput();
    // Start in the text, not on the copy-path button.
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, 0);
  } catch(error) {
    if (version === editingVersion) setText('#editor-status', errorMessage(error));
  }
}

/* ============================================================
   Intelli-Link — desktop frontend
   Local-first agent workspace · companion bridge · adaptive UI
   ============================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const isTauri = Boolean(window.__TAURI__?.core?.invoke);
const invoke = isTauri ? window.__TAURI__.core.invoke : null;
if (isTauri) document.documentElement.classList.add('tauri');

const DEFAULT_BASE = document.querySelector('meta[name="intellilink-companion"]')?.content || 'http://127.0.0.1:4174';
const isolatedPreview = document.querySelector('meta[name="intellilink-preview-mode"]')?.content === 'isolated';
const MIN_SPLASH = 1250;

const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; }
    catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, String(value)); } catch { } },
  del(key) { try { localStorage.removeItem(key); } catch { } },
};

const PAGE_MEMORY_KEY = 'il-page-memory-v1';
// Disclosure choices belong to this window only.
const pageDisclosures = new Map();
function pageMemoryMap() {
  try {
    const value = JSON.parse(store.get(PAGE_MEMORY_KEY, '{}'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function pageMemoryId(view = state.currentView, section = null) {
  if (view === 'settings') return 'settings:' + (section || $('#settings-section')?.value || 'providers');
  if (view === 'chat') return 'chat:' + (state.selected || state.chat?.threadId || 'new');
  if (view === 'sessions') return 'sessions';
  return view;
}

// Themes persist through il-theme and are applied at boot. Replaying them
// through page memory would click the control again and re-announce the theme.
// Controls that change a saved preference (theme, density, text size,
// contrast, every Settings page control). Page memory never records or
// replays them: replaying an old snapshot would undo what the person chose.
function isPreferenceControl(element) {
  return Boolean(element?.closest('[data-theme-val],[data-theme-choice],.theme-switch-group,[data-density-val],#view-settings .settings-layout > .page'));
}

let pageMemorySaveTimer;
function savePageMemory(view = state.currentView, section = null, id = null) {
  const root = document.getElementById('view-' + view);
  if (!root) return;
  const memory = pageMemoryMap();
  const key = id || pageMemoryId(view, section);
  const scroll = {};
  for (const element of root.querySelectorAll('[id]')) {
    if (element.scrollHeight > element.clientHeight + 8 && element.clientHeight > 0) scroll[element.id] = Math.round(element.scrollTop);
  }
  const searches = {};
  for (const element of root.querySelectorAll('input[type="search"],input[aria-label*="Search"],input[placeholder*="Search"]')) {
    if (element.id) searches[element.id] = element.value;
  }
  const disclosures = {};
  for (const element of root.querySelectorAll('details')) {
    const disclosureId = element.dataset.sessionDisclosure || element.id || element.dataset.key;
    if (disclosureId) disclosures[disclosureId] = element.open;
  }
  const selected = {};
  for (const host of root.querySelectorAll('[id]')) {
    const active = [...host.querySelectorAll('[aria-selected="true"],[aria-pressed="true"],.seg-btn.active')]
      .find(candidate => candidate.parentElement?.closest('[id]') === host || candidate.closest('[id]') === host);
    if (active && !isPreferenceControl(active)) selected[host.id] = active.dataset.filter || active.dataset.chatFilter || active.dataset.paletteFilter || active.dataset.tab || active.textContent.trim();
  }
  const focus = root.contains(document.activeElement) && document.activeElement.id
    ? document.activeElement.id : '';
  pageDisclosures.set(key, disclosures);
  const chatScroller = view === 'chat' ? $('#chat-messages') : null;
  const followBottom = chatScroller ? chatScroller.dataset.userScrolledUp !== 'true' : undefined;
  memory[key] = {scroll, searches, selected, focus, followBottom, savedAt:Date.now()};
  const entries = Object.entries(memory).sort((a,b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)).slice(0, 36);
  store.set(PAGE_MEMORY_KEY, JSON.stringify(Object.fromEntries(entries)));
  store.set('il-last-page', view === 'settings' ? 'settings/' + (section || $('#settings-section')?.value || 'providers') : view);
}

function restorePageMemory(view = state.currentView, section = null, id = null) {
  const key = id || pageMemoryId(view, section);
  const saved = pageMemoryMap()[key];
  if (!saved) return false;
  const root = document.getElementById('view-' + view);
  if (!root) return false;
  if (view === 'chat') {
    const scroller = $('#chat-messages');
    if (scroller) {
      if (saved.followBottom === false) scroller.dataset.userScrolledUp = 'true';
      else delete scroller.dataset.userScrolledUp;
    }
  }
  for (const [elementId, value] of Object.entries(saved.searches || {})) {
    const element = document.getElementById(elementId);
    if (element && root.contains(element) && element.value !== value) {
      element.value = value;
      element.dispatchEvent(new Event('input', {bubbles:true}));
    }
  }
  for (const [disclosureId, open] of Object.entries(pageDisclosures.get(key) || {})) {
    const element = [...root.querySelectorAll('details')].find(candidate =>
      candidate.dataset.sessionDisclosure === disclosureId || candidate.id === disclosureId || candidate.dataset.key === disclosureId);
    if (element) element.open = Boolean(open);
  }
  for (const [hostId, value] of Object.entries(saved.selected || {})) {
    const host = document.getElementById(hostId);
    if (!host || !root.contains(host)) continue;
    const buttons = host.querySelectorAll('[data-filter],[data-chat-filter],[data-palette-filter],[data-tab],.seg-btn');
    const target = [...buttons].find(button => [button.dataset.filter,button.dataset.chatFilter,button.dataset.paletteFilter,button.dataset.tab,button.textContent.trim()].includes(value));
    if (target && !isPreferenceControl(target) && !target.matches('.active,[aria-pressed="true"],[aria-selected="true"]')) target.click();
  }
  let pendingScroll = false;
  for (const [elementId, value] of Object.entries(saved.scroll || {})) {
    const element = document.getElementById(elementId);
    if (!element || !root.contains(element)) continue;
    if (element.scrollHeight > element.clientHeight + 8) element.scrollTop = Number(value) || 0;
    else if (Number(value) > 0) pendingScroll = true;
  }
  const focus = saved.focus ? document.getElementById(saved.focus) : null;
  if (focus && root.contains(focus) && !focus.disabled) focus.focus({preventScroll:true});
  state.pageMemoryPending = pendingScroll ? key : '';
  return true;
}

function restorePendingPageMemory(view = state.currentView) {
  const key = state.pageMemoryPending;
  if (!key || key !== pageMemoryId(view)) return;
  const root = document.getElementById('view-' + view);
  const saved = pageMemoryMap()[key];
  if (!root || !saved) { state.pageMemoryPending = ''; return; }
  let stillPending = false;
  for (const [elementId, value] of Object.entries(saved.scroll || {})) {
    const element = document.getElementById(elementId);
    if (!element || !root.contains(element)) continue;
    if (element.scrollHeight > element.clientHeight + 8) element.scrollTop = Number(value) || 0;
    else if (Number(value) > 0) stillPending = true;
  }
  state.pageMemoryPending = stillPending ? key : '';
}

const state = {
  token: sessionStorage.getItem('factory-token') || '',
  base: store.get('il-base', DEFAULT_BASE) || DEFAULT_BASE,
  runtime: { running: false, starting: false, error: null, folder: '', node: null, log: [] },
  env: null,
  providers: [],
  providerError: '',
  codexAccount: null,
  codexAccountCheckedAt: 0,
  codexLogin: null,
  rateLimits: null,
  claude: null,
  claudeLogin: null,
  approvals: [],
  activeApprovalId: '',
  selectedModel: store.get('il-selected-model', '') || '',
  chatRenderQueued: false,
  chatCwd: store.get('il-chat-cwd', ''),
  quickTargetId: '',
  name: (() => {
    const saved = store.get('il-name', '');
    const generic = !saved || saved === 'AK' ? 'User' : saved;
    if (generic !== saved) store.set('il-name', generic);
    return generic;
  })(),
  role: store.get('il-role', 'Personal workspace') || 'Personal workspace',
  connected: false,
  status: 'offline',
  threads: [],
  selected: store.get('il-session', '') || '',
  sessionFocusExplicit: false,
  sessionStates: {},
  workingThreadIds: new Set(),
  activeThreadIds: new Set(),
  liveRuns: 0,
  capabilities: [],
  activity: null,
  activityKey: '',
  chat: null,
  chatKey: '',
  chatDraft: false,
  voice: null,
  listening: false,
  voiceEnabled: store.get('il-voice-enabled', 'false') === 'true',
  voiceName: store.get('il-voice', '') || '',
  autoreconnect: store.get('il-autoreconnect', 'true') !== 'false',
  refresh: 15,
  collapsed: store.get('il-sidebar', '') === 'collapsed',
  startView: store.get('il-start', 'home') || 'home',
  currentView: 'home',
  pageMemoryPending: '',
  // Sessions (Figma v2): every session on this machine, filtered by provider.
  filter: 'sessions',
  sessionProvider: 'all',
  sessionGroupBy: 'time',
  showInternalSessions: false,
  query: '',
  toolFilter: 'all',
  toolQuery: '',
  lastSync: 0,
  startedAt: Date.now(),
  booted: false,
  polling: false,
  reconnectTimer: null,
  reconnectAttempts: 0,
  chatBusy: false,
  palette: { items: [], index: -1, filter: 'all' },
  slashMenu: { items: [], index: 0, dismissed: false },
  pendingSkills: [],
  skillSuggestion: null,
  skillResults: [],
  dismissedSkills: new Set(),
  timers: {},
};

let builtinDetails = {};
try { builtinDetails = JSON.parse(store.get('il-builtin-details','{}')) || {}; } catch {}
const BUILTINS = [
  { id: 'core-chat', name: 'Codex Chat', type: 'tool', description: 'Start and continue conversations with Codex.', source: 'Core', builtin: true },
  { id: 'core-feedback', name: 'Feedback Queue', type: 'tool', description: 'Queue steering instructions into a running session.', source: 'Core', builtin: true },
  { id: 'core-wake', name: 'Wake Word', type: 'skill', description: 'Hands-free microphone control with spoken replies.', source: 'Core', builtin: true },
  { id: 'core-palette', name: 'Command Palette', type: 'tool', description: 'Keyboard-first navigation across every view and session.', source: 'Core', builtin: true },
  { id: 'core-bridge', name: 'Local Bridge', type: 'plugin', description: 'Connects the workspace to local agent tools.', source: 'Core', builtin: true },
];

/* ---------------- tiny helpers ---------------- */

const esc = (value = '') => String(value).replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

// The chat icon is the pixel logo: a still white mark at rest, the green
// animated one while a chat works (updateSidebarWork drops data-pixel-still).
const chatGlyph = (cls = 'ic') => `<img class="${cls} pixel-chat" src="mascot-pixel.png" alt="" aria-hidden="true" data-pixel-still>`;
const icon = (name, cls = 'ic') => name === 'chat' ? chatGlyph(cls) : `<svg class="${cls}"><use href="#i-${name}"/></svg>`;

// Working indicator: a 2x2 pixel glyph whose cells light in turn, like the
// pixel logo thinking. Not a spinner.
const activityMark = '<span class="work-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

function writeActivityLabel(element, active, label) {
  if (!element || (element.classList.contains('is-working') === active && element.textContent === label)) return;
  element.classList.toggle('is-working', active);
  element.innerHTML = (active ? activityMark : '') + esc(label);
}

function setChip(el, label, tone = '', working = false) {
  if (!el) return;
  const className = `chip${tone ? ` ${tone}` : ''}${working ? ' is-working' : ''}`;
  if (el.className === className && el.textContent === label) return;
  el.className = className;
  el.innerHTML = (working ? activityMark : el.id === 'chat-chip' ? '' : '<i></i>') + esc(label);
}

let appAudioCtx = null;
function getAppAudioContext() {
  if (!appAudioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) appAudioCtx = new AudioCtx();
  }
  if (appAudioCtx && appAudioCtx.state === 'suspended') {
    appAudioCtx.resume().catch(() => {});
  }
  return appAudioCtx;
}

function playAssistanceSound() {
  try {
    const ctx = getAppAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    const gain2 = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(523.25, now);
    gain1.gain.setValueAtTime(0.15, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(659.25, now + 0.12);
    gain2.gain.setValueAtTime(0.001, now);
    gain2.gain.setValueAtTime(0.15, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 0.35);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.55);
  } catch {}
}

function playFinishedSound() {
  try {
    const ctx = getAppAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [
      { f: 440, delay: 0, dur: 0.3 },
      { f: 554.37, delay: 0.1, dur: 0.35 },
      { f: 659.25, delay: 0.2, dur: 0.6 }
    ].forEach(({ f, delay, dur }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + delay);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.setValueAtTime(0.12, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur);
    });
  } catch {}
}

function basename(path = '') {
  const parts = String(path).replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'U';
  if (parts.length === 1) return parts[0][0].toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value < 1e12 ? value * 1000 : value);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const clockTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function timeAgo(value) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.max(0, Date.now() - d.getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return shortDate.format(d);
}

function clock(value) {
  const d = toDate(value);
  return d ? clockTime.format(d) : '—';
}

function messageTimestamp(message) {
  const date = toDate(message.completedAt || message.at);
  return Number.isFinite(date?.getTime()) ? date : null;
}

function processDuration(message) {
  const start = toDate(message.at);
  const end = toDate(message.completedAt);
  const elapsed = end?.getTime() - start?.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return '';
  if (elapsed < 1000) return elapsed + ' ms';
  const seconds = Math.floor(elapsed / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? minutes + 'm ' + seconds % 60 + 's' : seconds + 's';
}

function setText(sel, text) {
  const el = $(sel);
  // Error and notice lines never show a provider's raw JSON body.
  if (el) el.textContent = /error|notice|status|state/i.test(sel) && typeof text === 'string' ? readableError(text) : text;
}

function autoSize(input, min = 4, max = 34) {
  if (!input) return;
  input.size = Math.min(max, Math.max(min, String(input.value || '').length + 1));
}

function autosizeTextarea(el) {
  if (!el || !el.offsetParent) return;
  const value = el.value || '';
  // Fast path: short single-line input already sized to its minimum height
  // skips style writes and forced layouts on every keystroke.
  if (el.dataset.autosizeMin && !value.includes('\n') && value.length <= 40) {
    const min = Number(el.dataset.autosizeMin);
    if (el.style.height === `${min}px` && el.scrollHeight <= min + 1) return;
  }
  const styles = getComputedStyle(el);
  const max = parseFloat(styles.maxHeight);
  const min = parseFloat(styles.minHeight) || 0;
  if (min > 0) el.dataset.autosizeMin = String(min);
  // Measure without a scrollbar so wrapping cannot oscillate between keystrokes.
  el.style.overflowY = 'hidden';
  el.style.height = 'auto';
  const content = Math.ceil(el.scrollHeight);
  const height = Math.max(min, Number.isFinite(max) ? Math.min(content, max) : content);
  const nextHeight = `${height}px`;
  const nextOverflow = content > height + 1 ? 'auto' : 'hidden';
  if (el.style.height !== nextHeight) el.style.height = nextHeight;
  if (el.style.overflowY !== nextOverflow) el.style.overflowY = nextOverflow;
}

let lastToastMsg = '';
let lastToastTime = 0;

function toast(message, tone = 'ok') {
  const host = $('#toasts');
  if (!host || !message) return;
  message = readableError(message);
  const now = Date.now();
  if (message === lastToastMsg && now - lastToastTime < 1500) return;
  lastToastMsg = message;
  lastToastTime = now;

  while (host.children.length >= 3) {
    host.firstElementChild.remove();
  }

  const el = document.createElement('div');
  el.className = `toast${tone === 'err' ? ' err' : tone === 'info' ? ' info' : ''}`;
  el.setAttribute('role', tone === 'err' ? 'alert' : 'status');
  el.setAttribute('aria-live', tone === 'err' ? 'assertive' : 'polite');
  el.setAttribute('aria-atomic', 'true');
  // SVG needs its own namespace; an HTML "svg" element never draws the icon.
  const ic = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ic.setAttribute('class', 'ic');
  const icon = tone === 'err' ? 'alert' : tone === 'info' ? 'info' : 'check';
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${icon}`);
  ic.append(use);
  const text = document.createElement('span');
  text.textContent = message;
  el.append(ic, text);
  host.append(el);
  // Re-open the popover so it stacks above any dialog opened since.
  if (host.showPopover) {
    try { if (host.matches(':popover-open')) host.hidePopover(); host.showPopover(); } catch { }
  }
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 280);
  }, 3400);
}

/* ---------------- companion API ---------------- */

class ApiError extends Error {
  constructor(message, status = 0, data = null) { super(message); this.name = 'ApiError'; this.status = status; this.data = data; }
}

function normalizeBase(base) {
  let value = String(base || '').trim().replace(/\/+$/, '');
  if (!value) value = DEFAULT_BASE;
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value;
}

const canUseCompanion = () => isTauri || Boolean(state.token);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const isLoopback = host => ['127.0.0.1', 'localhost', '[::1]'].includes(host);

function usesLocalPreview() {
  if (isTauri || location.protocol !== 'http:' || !isLoopback(location.hostname)) return false;
  try {
    const base = new URL(normalizeBase(state.base));
    return base.protocol === 'http:' && isLoopback(base.hostname);
  } catch { return false; }
}

function errorMessage(error, fallback = 'This action could not be completed. Try again, and check the local service if it continues.') {
  if (!error) return fallback;
  if (typeof error === 'string') return readableError(error);
  return readableError(error.message) || fallback;
}

const SHARED_GET_TTLS = {
  '/threads': 4000,
  '/providers': 4000,
  '/accounts': 4000,
  '/runs': 2500,
  '/schedules': 4000,
  '/voice/status': 4000,
  '/projects': 8000,
  '/capabilities': 15000,
  '/codex/config': 15000,
  '/opencode/config': 15000,
  '/antigravity/config': 15000,
  '/health': 15000,
  '/agent-instructions': 15000,
  '/usage/summary': 15000,
};
const sharedGets = createSharedGets(Object.keys(SHARED_GET_TTLS), path => apiRequest(path), { ttlByPath: SHARED_GET_TTLS });
function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    sharedGets.invalidate();
    return apiRequest(path, options);
  }
  if (/[?&]refresh=(?:1|true)\b/i.test(path)) {
    sharedGets.invalidate(path.split('?')[0]);
    return apiRequest(path, options);
  }
  if (options.base !== undefined || options.token !== undefined) return apiRequest(path, options);
  return sharedGets.get(`${state.base}|${state.token || ''}`, path);
}

async function apiRequest(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const payload = options.body !== undefined && options.body !== null
    ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
    : null;

  if (isTauri) {
    let result;
    try {
      result = await invoke('companion_call', { path, method, body: payload });
    } catch (error) {
      throw new ApiError(errorMessage(error), 0);
    }
    let data = result?.body;
    if (typeof data === 'string') {
      try { data = data ? JSON.parse(data) : {}; } catch { /* keep the text */ }
    }
    const status = Number(result?.status || 0);
    if (status < 200 || status >= 300) {
      throw new ApiError(data?.error || data?.message || `Runtime returned ${status}`, status, data);
    }
    return data ?? {};
  }

  const base = normalizeBase(options.base || state.base);
  const token = options.token !== undefined ? options.token : state.token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ['/teams', '/workspace/review'].includes(path) ? 180000 : 30000);
  let status = 0;
  let text = '';
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { 'X-Factory-Token': token } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload || undefined,
      signal: controller.signal,
    });
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw new ApiError(err?.name === 'AbortError' ? 'Runtime timed out' : 'Cannot reach the companion', 0);
  } finally {
    clearTimeout(timer);
  }

  if (status === 401) throw new ApiError('Access token rejected', status);
  if (status < 200 || status >= 300) {
    let data = null;
    try { data = JSON.parse(text); } catch { }
    throw new ApiError(data?.error || data?.message || `Runtime returned ${status}`, status, data);
  }
  if (!text) return {};
  try { return JSON.parse(text); } catch { return text; }
}

/* ---------------- connection state ---------------- */

function setConnection(kind) {
  const wasConnected = state.connected;
  const previousStatus = state.status;
  state.status = kind;
  state.connected = kind === 'online';
  renderGuideProviders();
  if (wasConnected !== state.connected && state.currentView === 'feedback' && !$('#product-feedback-form')?.hidden) refreshProductFeedbackStatus();
  const online = state.connected;
  const connecting = kind === 'connecting';
  const label = online ? 'Connected' : connecting ? 'Connecting' : 'Offline';

  const tb = $('#tb-status');
  if (tb) {
    tb.classList.toggle('online', online);
    tb.classList.toggle('connecting', connecting);
  }
  setText('#tb-status-text', online ? (isolatedPreview ? 'Test preview' : 'Service online') : connecting ? 'Connecting…' : 'Offline');
  if (tb) {
    tb.title = isolatedPreview ? 'Test preview stores app settings separately. Provider sessions are live.' : 'Local service status. Provider connections are listed in Agent connections.';
  }
  setText('#wm-state', online ? 'Service online' : connecting ? 'Starting local service…' : 'Service offline');
  setText('#stat-conn', label);
  setChip($('#stat-conn-chip'), online ? 'Online' : connecting ? 'Connecting' : 'Offline', online ? 'online' : connecting ? 'connecting' : 'offline');
  setChip($('#set-conn-chip'), online ? 'Online' : connecting ? 'Connecting' : 'Offline', online ? 'online' : connecting ? 'connecting' : 'offline');
  setChip($('#p-chip'), online ? 'Online' : connecting ? 'Connecting' : 'Offline', online ? 'online' : connecting ? 'connecting' : 'offline');
  setChip($('#guide-chip'), online ? 'Online' : connecting ? 'Connecting' : 'Offline', online ? 'online' : connecting ? 'connecting' : 'offline');
  setText('#set-conn-detail', online
    ? (state.runtime.pid ? `Private process · PID ${state.runtime.pid}` : 'Private process on this PC')
    : (state.runtime.error || 'Not connected'));
  setText('#settings-runtime-detail', online
    ? 'Connected and responding on this PC'
    : connecting ? 'Connecting to the local service' : 'Local service is not responding');
  setText('#p-conn', label);
  setText('#p-conn-sub', online ? 'Local agent service on this PC' : 'Local service offline');
  setText('#workbench-runtime', online ? 'Local service online' : connecting ? 'Connecting to this computer' : 'Local service offline');

  const sbDot = $('#sb-dot');
  if (sbDot) sbDot.className = `dot${online ? ' online' : connecting ? ' connecting' : ''}`;
  setText('#sb-conn', online ? 'Local service online' : connecting ? 'Starting local service' : 'Local service offline');

  // Remove "Connect companion" CTAs once companion is connected so it is not confusing
  const heroConnect = $('#hero-connect');
  if (heroConnect) heroConnect.style.display = online ? 'none' : '';
  const toolsConnect = $('#tools-connect');
  const toolsNote = toolsConnect?.closest('.note.card');
  if (toolsNote) toolsNote.style.display = online ? 'none' : '';
  const profileConnect = $('#profile-connect');
  if (profileConnect) profileConnect.style.display = online ? 'none' : '';
  const wmConnect = $('#wm-connect');
  const wmDisconnect = $('#wm-disconnect');
  if (wmConnect) wmConnect.hidden = online;
  if (wmDisconnect) wmDisconnect.hidden = !online;

  updateStopControls();
  renderConnectionLabels();
  if (online && !wasConnected && !$('#pane-instructions').hidden) loadAgentInstructions();
  if (online && !wasConnected) paneDock?.reconnect();
  if ((state.currentView === 'runs' || state.dockedViews?.has('runs')) && (wasConnected !== online || previousStatus !== kind)) refreshRuns?.();
  if (!isTauri) {
    if (online) connectBrowserEvents();
    else stopBrowserEvents();
  }
}
function renderConnectionLabels() {
  const online = state.connected;
  const chatChip = $('#chat-chip');
  if (chatChip) {
    if (online) chatChip.hidden = true;
    else {
      chatChip.hidden = false;
      setChip(chatChip, 'Offline', 'offline');
    }
  }
  if (!online) {
    setText('#quick-hint', 'Start the local service to send tasks.');
  }
}

function scheduleReconnect() {
  if (!state.autoreconnect || !canUseCompanion() || state.reconnectTimer) return;
  const wait = Math.min(30000, 2000 * Math.pow(2, Math.min(state.reconnectAttempts, 4)));
  state.reconnectAttempts += 1;
  state.reconnectTimer = setTimeout(async () => {
    state.reconnectTimer = null;
    if (!canUseCompanion() || !state.autoreconnect) return;
    try {
      const payload = await api('/threads');
      state.threads = normalizeThreads(payload);
      reconcileSelection();
      await loadCapabilities(true);
      state.lastSync = Date.now();
      state.reconnectAttempts = 0;
      setConnection('online');
      renderAll();
      if (state.selected) await loadActivity(state.selected, true);
    } catch {
      scheduleReconnect();
    }
  }, wait);
}

function cancelReconnect() {
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  state.reconnectAttempts = 0;
}

/* ---------------- normalization ---------------- */

const CHAT_VISIBLE_LIMIT = 160;

function normalizeThreads(payload) {
  if (Array.isArray(payload?.workingThreadIds)) {
    state.workingThreadIds = new Set(payload.workingThreadIds);
  }
  const arr = Array.isArray(payload) ? payload : payload?.data || payload?.threads || payload?.sessions || [];
  if (!Array.isArray(arr)) return [];
  return arr.map(raw => {
    const provider = String(raw?.provider || 'codex').toLowerCase();
    const lastActivity = raw?.lastActivityAt || raw?.last_activity_at ||
      (provider === 'opencode' ? null : raw?.updatedAt || raw?.updated_at || null);
    return {
      id: String(raw?.id ?? raw?.threadId ?? raw?.thread_id ?? ''),
      title: raw?.name || raw?.title || raw?.preview || raw?.summary || 'Untitled session',
      cwd: raw?.cwd || raw?.workingDirectory || raw?.working_directory || raw?.directory || '',
      provider,
      created: raw?.createdAt || raw?.created_at || null,
      updated: raw?.updatedAt || raw?.updated_at || raw?.createdAt || raw?.created_at || null,
      lastActivity,
      parentThreadId: raw?.parentThreadId || raw?.parent_thread_id || raw?.attachedToThreadId || raw?.attached_thread_parent_id || '',
      agentNickname: raw?.agentNickname || raw?.agent_nickname || '',
      agentRole: raw?.agentRole || raw?.agent_role || '',
      workType: raw?.workType || raw?.work_type || '',
      teamMembers: Array.isArray(raw?.teamMembers) ? raw.teamMembers : Array.isArray(raw?.team?.members) ? raw.team.members : [],
      source: raw?.source || '',
      status: String(raw?.status?.type || raw?.status || raw?.state ||
        (['claude', 'opencode'].includes(provider) ? raw.localObservedState : '') || '').toLowerCase(),
      raw,
    };
  }).filter(t => t.id).sort((a, b) => {
    const da = toDate(a.lastActivity || a.created)?.getTime() || 0;
    const db = toDate(b.lastActivity || b.created)?.getTime() || 0;
    return db - da;
  });
}

function threadAgeLabel(thread) {
  if (thread?.lastActivity) return timeAgo(thread.lastActivity);
  if (thread?.created) return timeAgo(thread.created);
  return 'Time unavailable';
}

function hasWorkingFolder(thread) {
  return Boolean(String(thread?.cwd || thread?.workingDirectory || thread?.directory || '').trim());
}

function isSubagentThread(thread) {
  const source = String(thread?.source || thread?.raw?.threadSource || thread?.raw?.thread_source || '').toLowerCase();
  return Boolean(thread?.parentThreadId || thread?.agentNickname || thread?.agentRole || source.includes('subagent') ||
    /^you are a subagent spawned by\b/i.test(thread?.title || ''));
}

function normalizeVoice(payload) {
  const data = payload || {};
  return {
    listening: Boolean(data.listening),
    transcript: String(data.transcript || data.text || ''),
    conversationActive: Boolean(data.conversationActive || data.active),
    engine: data.engine || 'windows',
    error: data.error || '',
    raw: data,
  };
}

function allCapabilities() {
  const live = state.capabilities || [];
  return [
    ...BUILTINS.map(c => ({ ...c, ...builtinDetails[c.id], active: true, status: 'ready' })),
    ...live,
  ];
}

function threadById(id) {
  return state.threads.find(t => t.id === id) || null;
}

function reconcileSelection() {
  if (keepsSelection({ selected: state.selected, threads: state.threads, chat: state.chat })) return;
  // A new chat has no thread yet. Keep the session selection empty so the
  // inventory poll does not pull the previous conversation back into Chat.
  if (state.chatDraft && state.currentView === 'chat' && !state.chat?.threadId) {
    state.selected = '';
    return;
  }
  state.selected = state.threads[0]?.id || '';
  state.chatDraft = false;
  if (state.selected) store.set('il-session', state.selected);
  else store.del('il-session');
  state.activity = null;
  state.activityKey = '';
}

function isActive(thread) {
  if (!thread) return false;
  if (state.connected && state.workingThreadIds.has(thread.id)) return true;
  if (state.chat?.threadId === thread.id && chatIsWorking()) return true;
  if (['claude','opencode'].includes(thread.raw?.provider)) return thread.status === 'active';
  const observed = state.sessionStates[thread.id];
  return thread.status === 'active' && observed !== 'idle';
}

function needsAttention(thread) {
  if (!thread) return false;
  const status = String(thread.status || state.sessionStates[thread.id] || '').toLowerCase();
  return /attention|approval|failed|error|waiting|input|required|review|stalled/.test(status);
}

function needsSessionWork(thread) {
  return isActive(thread) || needsAttention(thread);
}

function chatIsWorking() {
  return state.connected && (state.chatBusy || isChatWorking(state.chat));
}

// Chat icons animate while a chat works: the sidebar's Chat item while any
// chat does, a docked chat's entry while its own chat does; others stay still.
function syncChatGlyphs() {
  for (const glyph of document.querySelectorAll('img.pixel-chat')) {
    const nav = glyph.closest('a[data-view="chat"]');
    const scope = glyph.closest('[data-split-focus^="chat:"]');
    const on = nav ? nav.classList.contains('is-working') : scope ? state.activeThreadIds.has(scope.dataset.splitFocus.slice(5)) : false;
    glyph.toggleAttribute('data-pixel-still', !on);
  }
}

function updateSidebarWork() {
  const working = state.connected && (chatIsWorking() || state.workingThreadIds.size > 0 || state.threads.some(isActive));
  const badge = $('#nav-chat-work');
  writeActivityLabel(badge, working, working ? 'Working' : '');
  badge.hidden = !working;
  badge.closest('a').setAttribute('aria-label', working ? 'Chat, Working' : 'Chat');
  badge.closest('a').classList.toggle('is-working', working);
  const activeThreadIds = state.connected ? new Set([...state.workingThreadIds, ...state.threads.filter(isActive).map(thread => thread.id)]) : new Set();
  if (state.connected && chatIsWorking() && state.chat?.threadId) activeThreadIds.add(state.chat.threadId);
  state.activeThreadIds = activeThreadIds;
  syncChatGlyphs();
  const liveRuns = state.connected ? state.liveRuns || 0 : 0;
  const runLabel = state.connected && (state.runAttention ? 'Needs input' : state.runUnread ? state.runUnread + ' new' : liveRuns ? 'Working' : '');
  for (const [id, status, label] of [['#nav-runs-work', runLabel, 'Agent runs'], ['#nav-sessions-work', activeThreadIds.size ? 'Working' : '', 'Sessions']]) {
    const on = Boolean(status);
    const mark = $(id);
    if (!mark) continue;
    writeActivityLabel(mark, status === 'Working', status || '');
    mark.hidden = !on;
    mark.closest('a')?.classList.toggle('is-working', on);
    mark.closest('a')?.setAttribute('aria-label', on ? `${label}, ${status}` : label);
  }
  for (const { kind } of paneDock?.openPanes() || []) paneDock.setWorking?.(kind, paneIsWorking(kind, { liveRuns, activeThreadIds }));
  // With the sidebar hidden, its toggle carries the glyph and says how many
  // agents are working, so the state is never out of sight.
  const count = state.connected ? new Set([...state.workingThreadIds, ...state.threads.filter(isActive).map(thread => thread.id)]).size || (chatIsWorking() ? 1 : 0) : 0;
  for (const toggle of [$('#sidebar-toggle'), $('#mobile-menu')].filter(Boolean)) {
    let mark = toggle.querySelector(':scope > .work-mark');
    if (working && !mark) { toggle.insertAdjacentHTML('beforeend', activityMark); mark = toggle.lastElementChild; }
    if (!working && mark) mark.remove();
    toggle.classList.toggle('has-work', working);
    toggle.dataset.workLabel = working ? `${count} agent${count === 1 ? '' : 's'} working` : '';
    if (toggle.id === 'sidebar-toggle') toggle.title = working ? `Toggle sidebar (Ctrl B) · ${toggle.dataset.workLabel}` : 'Toggle sidebar (Ctrl B)';
  }
  // The home orb speeds up while any agent is working.
  $('.workbench-orb')?.orb?.setBusy(working || (state.connected && state.threads.some(needsAttention)));
}
/* ---------------- profile / sidebar / statusbar ---------------- */

function applyProfile() {
  const name = state.name || 'User';
  const role = state.role || 'Personal workspace';
  const round = initials(name);

  $$('.avatar, .profile-avatar, .msg-avatar.me, .chat-avatar.me').forEach(el => {
    if (el.classList.contains('profile-avatar')) el.textContent = round;
    else if (el.classList.contains('avatar')) el.textContent = round;
  });
  setText('#side-name', name);
  setText('#side-role', role);
  setText('#home-name', name);
  const nameInput = $('#profile-name-input');
  const roleInput = $('#profile-role-input');
  if (nameInput && document.activeElement !== nameInput) { nameInput.value = name; autoSize(nameInput, 4, 28); }
  if (roleInput && document.activeElement !== roleInput) { roleInput.value = role; autoSize(roleInput, 6, 40); }
}

function setSidebar(collapsed, save = true) {
  state.collapsed = collapsed;
  if (save) store.set('il-sidebar', collapsed ? 'collapsed' : 'expanded');
  // Collapsed hides the whole sidebar; it peeks over the page from the left
  // edge on hover (side-hover-open) until the toggle docks it again.
  const shell = $('#window');
  if (shell) {
    shell.classList.remove('side-collapsed', 'side-hover-open');
    shell.classList.toggle('side-hidden', collapsed && !shell.classList.contains('side-narrow'));
  }
  const btn = $('#sidebar-toggle');
  if (btn) {
    btn.title = `${collapsed ? 'Show' : 'Hide'} sidebar (Ctrl B)`;
    btn.setAttribute('aria-label', `${collapsed ? 'Show' : 'Hide'} sidebar`);
  }
}

const scrollingTimers = new WeakMap();
document.addEventListener('scroll', event => {
  const pane = event.target;
  if (!(pane instanceof HTMLElement) || !pane.closest('#window')) return;
  if (pane.scrollHeight <= pane.clientHeight && pane.scrollWidth <= pane.clientWidth) return;
  pane.classList.add('is-scrolling');
  clearTimeout(scrollingTimers.get(pane));
  scrollingTimers.set(pane, setTimeout(() => pane.classList.remove('is-scrolling'), 650));
}, true);

function navigate(route, options = {}) {
  if (state.currentView) savePageMemory(state.currentView);
  const [rawView, rawSection] = String(route).split('/');
  const requested = rawView === 'runtime' ? 'agents' : rawView;
  const view = document.getElementById(`view-${requested}`) ? requested : 'home';
  if (paneDock?.isDocked(view)) { paneDock.focus(view); return; }
  // Older links (#settings/providers…) open the section that holds that pane.
  // Settings opened without a section returns to the one last left open.
  const settingsTarget = settingsSection(rawSection || (view === 'settings' ? store.get('il-settings-last', '') : ''));
  const settingsInfo = SETTINGS_SECTIONS.find(item => item.id === settingsTarget.id);
  const settingsLinks = $$('#settings-tabs [data-tab]');
  const currentLink = settingsLinks.find(link => link.dataset.tab === settingsTarget.id) || settingsLinks[0];
  const tab = currentLink.dataset.tab;
  const destination = view === 'settings' ? `settings/${tab}` : view;
  store.set('il-last-page', destination);
  if (view === 'settings') store.set('il-settings-last', tab);
  if (view !== 'settings') state.lastWorkspaceView = view;
  if (view === 'settings' && $('#onboard-dialog').open) closeOnboard();
  setMobileMenu(false);
  state.currentView = view;
  if (view === 'chat') mountComposer();
  placeActiveApproval();
  const bgView = view === 'settings' ? (state.lastWorkspaceView || 'home') : view;
  $$('.view').forEach(el => {
    if (el.closest('#pane-dock')) return;
    el.hidden = view === 'settings'
      ? (el.id !== 'view-settings' && el.id !== `view-${bgView}`)
      : (el.id !== `view-${view}`);
  });
  $$('.nav-item[data-view]').forEach(el => {
    const active = el.dataset.view === view;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  if (view === 'settings') {
    const label = currentLink.textContent.trim();
    setText('#settings-heading', label);
    setText('#settings-sub', settingsInfo?.sub || '');
    setText('#settings-location-name', label);
    $('#settings-section').value = tab;
    settingsLinks.forEach(el => {
      el.classList.toggle('active', el.dataset.tab === tab);
      if (el.dataset.tab === tab) el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    });
    const panes = settingsInfo?.panes || [];
    $$('.settings-pane').forEach(el => {
      el.hidden = !panes.includes(el.id.replace(/^pane-/, ''));
      el.classList.toggle('active', !el.hidden);
    });
  }
  if (location.hash !== `#${destination}`) {
    history[options.replace ? 'replaceState' : 'pushState'](null, '', `#${destination}`);
  }
  document.title = `${view === 'settings' ? currentLink.textContent.trim() + ' settings' : view === 'agents' ? 'Agent connections' : view[0].toUpperCase() + view.slice(1)} · Intelli-Link`;

  if (!options.keepScroll) {
    const page = document.querySelector('#view-' + view + ' .page');
    if (page && !pageMemoryMap()[pageMemoryId(view, tab)]) page.scrollTop = 0;
  }
  if (!restorePageMemory(view, tab)) state.pageMemoryPending = '';
  // A link to a pane that is not first in its section scrolls to that pane.
  if (view === 'settings' && settingsTarget.pane !== settingsInfo?.panes[0]) {
    requestAnimationFrame(() => $(`#pane-${settingsTarget.pane}`)?.scrollIntoView({ block: 'start' }));
  }

  if (view === 'home') { renderHome(); renderTargets(); }
  if (view === 'sessions') {
    renderSessions();
    requestAnimationFrame(() => { if (state.currentView === 'sessions') restorePendingPageMemory('sessions'); });
    if (state.selected) {
      renderSessionDetail();
      const selectedId = state.selected;
      if (state.connected) loadActivity(selectedId, true);
    }
  }
  if (view === 'runs') refreshRuns?.();
  if (view === 'tools') renderCapabilities();
  if (view === 'chat') {
    renderChat();
    requestAnimationFrame(syncChatHistoryLayout);
    const hasChatMemory = Boolean(pageMemoryMap()[pageMemoryId('chat')]);
    if (hasChatMemory) requestAnimationFrame(() => { if (state.currentView === 'chat') restorePendingPageMemory('chat'); });
    else scrollTranscriptToLatest($('#chat-messages'));
    if (state.connected) loadChat(true)?.then(() => {
      if (state.currentView !== 'chat') return;
      if (pageMemoryMap()[pageMemoryId('chat')]) restorePendingPageMemory('chat');
      else scrollTranscriptToLatest($('#chat-messages'));
    });
  }
  if (view === 'voice') { renderVoice(); if (state.connected) refreshVoice(true); }
  if (view === 'feedback') { renderTargets(); if (!$('#product-feedback-form')?.hidden) refreshProductFeedbackStatus(); }
  if (view === 'settings') { renderSettings(); if (tab === 'agents') loadAgentInstructions(); }
  if (view === 'profile') renderProfile();
  if (view !== 'sessions') renderSidebarSessions();
  if (view === 'guide' || view === 'agents' || (view === 'settings' && ['connection','providers'].includes(tab))) checkEnvironment();
}

/* ---------------- context & usage ---------------- */

const USAGE_SUBSCRIPTIONS = {
  free: { label: 'Free', monthly: 0 },
  plus: { label: 'Plus', monthly: 20 },
  pro: { label: 'Pro', monthly: 200 },
  business: { label: 'Business', monthly: 25, note: 'per seat (est.)' },
  team: { label: 'Team', monthly: 25, note: 'per seat (est.)' },
  enterprise: { label: 'Enterprise', monthly: null, note: 'custom pricing' },
};

const usageNumber = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

function formatTokens(value) {
  const n = usageNumber(value);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.0+$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return n.toLocaleString();
}

function formatExactTokens(value) {
  return usageNumber(value).toLocaleString();
}

function formatMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function usageDate(value) {
  const d = toDate(value);
  if (!d) return '—';
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function claudeContextWindowFor(model) {
  return allModels().find(item => item.provider === 'claude' && item.id === model)?.contextWindow || null;
}

function antigravityContextWindowFor(model) {
  const catalog = model ? allModels().find(item => item.id === model)?.contextWindow : null;
  if (catalog) return catalog;
  const id = String(model || '').toLowerCase();
  if (id.includes('claude')) return 200_000;
  return 1_000_000;
}

function normalizeUsage(raw, provider, model) {
  if (!raw || typeof raw !== 'object') return null;
  const totalObj = raw.total_token_usage || raw.totalTokenUsage || (raw.total && typeof raw.total === 'object' ? raw.total : null);
  const totalNum = [raw.total_tokens, raw.totalTokens, raw.total, raw.tokens].find(v => typeof v === 'number' && Number.isFinite(v)) ?? null;
  const last = raw.last_token_usage || raw.lastTokenUsage || (raw.last && typeof raw.last === 'object' ? raw.last : null);
  const hasDirectTokens = provider === 'antigravity' || raw.input != null || raw.output != null || raw.cached != null || raw.reasoning != null;

  if (!isClaudeUsage(raw) && (totalObj || totalNum != null || last || hasDirectTokens || raw.model_context_window != null || raw.context_window != null || raw.contextWindow != null)) {
    const t = totalObj || raw;
    const l = last || t;
    const input = usageNumber(t.input_tokens ?? t.inputTokens ?? t.tokens_in ?? t.input);
    const output = usageNumber(t.output_tokens ?? t.outputTokens ?? t.tokens_out ?? t.output);
    const reasoning = usageNumber(t.reasoning_output_tokens ?? t.reasoningOutputTokens ?? t.reasoning_tokens ?? t.thinking_tokens ?? t.reasoning);
    const cacheRead = usageNumber(t.cached_input_tokens ?? t.cachedInputTokens ?? t.cache_read_input_tokens ?? t.cache_read_tokens ?? t.cached);
    const cacheWrite = usageNumber(t.cache_write_input_tokens ?? t.cacheWriteInputTokens ?? t.cache_creation_input_tokens);
    const totalTokens = usageNumber(t.total_tokens ?? t.totalTokens ?? t.tokens ?? totalNum) || input + output;
    const lastInput = last ? lastCallContext(l) : (input || cacheRead);
    const rawModelId = raw.model || raw.modelId || raw.model_id || '';
    const modelCatalogWindow = model ? allModels().find(m => m.id === model)?.contextWindow : null;
    const rawContextWindow = usageNumber(raw.model_context_window ?? raw.modelContextWindow ?? raw.context_window ?? raw.contextWindow);
    const contextWindow = (rawModelId && model && rawModelId !== model && modelCatalogWindow)
      ? modelCatalogWindow
      : (rawContextWindow || modelCatalogWindow || (provider === 'claude' ? claudeContextWindowFor(model) : provider === 'antigravity' ? antigravityContextWindowFor(model) : null));
    return {
      kind: provider === 'opencode' ? 'opencode' : provider === 'antigravity' ? 'antigravity' : 'codex',
      input,
      output,
      reasoning,
      cacheRead,
      cacheWrite,
      totalTokens,
      contextUsed: lastInput,
      contextWindow,
      costUsd: null,
      lastCostUsd: null,
      actualCost: false,
      turns: usageNumber(t.turns) || null,
    };
  }

  if (raw.totals || raw.last) {
    const t = raw.totals || {};
    const l = raw.last || {};
    const input = usageNumber(t.input_tokens ?? t.inputTokens);
    const output = usageNumber(t.output_tokens ?? t.outputTokens);
    const cacheRead = usageNumber(t.cache_read_input_tokens ?? t.cacheReadInputTokens);
    const cacheWrite = usageNumber(t.cache_creation_input_tokens ?? t.cacheCreationInputTokens);
    return {
      kind: 'claude',
      input,
      output,
      reasoning: usageNumber(t.reasoning_output_tokens ?? t.reasoningOutputTokens),
      cacheRead,
      cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
      contextUsed: usageNumber(l.input_tokens) + usageNumber(l.cache_creation_input_tokens) + usageNumber(l.cache_read_input_tokens),
      contextWindow: usageNumber(raw.context_window ?? raw.contextWindow) || claudeContextWindowFor(raw.model || model),
      costUsd: usageNumber(raw.cost_usd ?? t.cost_usd),
      lastCostUsd: usageNumber(raw.last_cost_usd),
      actualCost: raw.cost_kind === 'api',
      turns: usageNumber(t.turns) || null,
      providerTotalCostUsd: raw.provider_total_cost_usd != null ? usageNumber(raw.provider_total_cost_usd) : null,
    };
  }

  const input = usageNumber(raw.input_tokens);
  const output = usageNumber(raw.output_tokens);
  const cacheRead = usageNumber(raw.cache_read_input_tokens);
  const cacheWrite = usageNumber(raw.cache_creation_input_tokens);
  return {
    kind: 'claude',
    input,
    output,
    reasoning: usageNumber(raw.reasoning_output_tokens ?? raw.reasoning_tokens),
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    contextUsed: input + cacheRead + cacheWrite,
    contextWindow: usageNumber(raw.context_window ?? raw.contextWindow) || claudeContextWindowFor(model),
    costUsd: usageNumber(raw.cost_usd ?? raw.total_cost_usd),
    lastCostUsd: usageNumber(raw.cost_usd ?? raw.total_cost_usd),
    actualCost: false,
    turns: 1,
  };
}

function usageSnapshot() {
  const chat = state.chat;
  const activity = state.activity;
  const thread = threadById(state.selected);
  const chatHasMessages = Array.isArray(chat?.messages) && chat.messages.length > 0;
  const activityHasMessages = Array.isArray(activity?.messages) && activity.messages.length > 0;
  const preferChat = state.currentView === 'chat' || (state.currentView !== 'sessions' && chatHasMessages);
  const chatMatchesSelection = !state.selected || chat?.threadId === state.selected;
  const useLiveChat = preferChat && chatMatchesSelection;
  const source = useLiveChat ? chat : activityHasMessages ? activity : preferChat ? null : chat;
  let rawUsage = useLiveChat ? chat?.usage : (state.currentView === 'sessions' ? activity?.usage : activity?.usage || chat?.usage);
  const chatIsBound = Boolean(useLiveChat && chat?.threadId);
  const threadModel = thread?.raw?.model || thread?.raw?.modelId || '';
  const liveModel = chatIsBound ? chat?.model || '' : '';
  const model = [liveModel, threadModel].find(value => value && modelProviderFromId(value) === (thread ? threadProvider(thread) : chat?.provider))
    || (!chatIsBound ? state.selectedModel : '')
    || '';
  const provider = thread ? threadProvider(thread) : chatIsBound ? chat.provider || modelProviderFromId(model) : model ? modelProviderFromId(model) : 'codex';
  const messages = preferChat
    ? (useLiveChat ? chat?.messages || [] : [])
    : (activity?.messages || chat?.messages || []);
  const createdAt = useLiveChat
    ? chat?.createdAt
    : (thread?.created || thread?.updated || chat?.createdAt);
  const updatedAt = useLiveChat
    ? (chat?.updatedAt || chat?.createdAt)
    : (activity?.observedAt || thread?.updated || chat?.updatedAt);
  return usageSnapshotFrom({
    provider, model, rawUsage, messages, createdAt, updatedAt, source,
    sourceLabel: useLiveChat ? 'Live chat' : activityHasMessages ? 'Selected session' : 'Workspace',
  });
}

// The usage of one chat, whichever view it is in: a docked chat's own meter.
function chatUsageSnapshot(chat, thread = threadById(chat?.threadId)) {
  const provider = chat?.provider || (thread ? threadProvider(thread) : '') || modelProviderFromId(chat?.model);
  const model = [chat?.model, thread?.raw?.model, thread?.raw?.modelId].find(value => value && modelProviderFromId(value) === provider) || chat?.model || '';
  return usageSnapshotFrom({
    provider, model, rawUsage: chat?.usage, messages: chat?.messages || [], source: chat,
    createdAt: chat?.createdAt || thread?.created, updatedAt: chat?.updatedAt || chat?.createdAt || thread?.updated,
    sourceLabel: 'This chat',
  });
}

function usageSnapshotFrom({ provider, model, rawUsage, messages, createdAt, updatedAt, sourceLabel, source }) {
  const rawModel = rawUsage?.model || rawUsage?.modelId || rawUsage?.model_id || '';
  const rawProvider = rawUsage?.provider || (rawModel ? modelProviderFromId(rawModel) : null);
  const usageShapeProvider = rawUsage && (rawUsage.totals || rawUsage.last) ? 'claude' : null;
  if ((rawProvider && rawProvider !== provider) || (usageShapeProvider && usageShapeProvider !== provider)) rawUsage = null;
  let usage = normalizeUsage(rawUsage, provider, model);
  const contextPct = usage && usage.contextWindow > 0
    ? Math.max(0, Math.min(1.5, usage.contextUsed / usage.contextWindow))
    : null;
  const claude = claudeState() || {};
  const authMethod = String(claude.authMethod || '');
  const apiKey = provider === 'claude' && authMethod.includes('api');
  const plan = String(state.codexAccount?.plan || providerById('codex')?.plan || '').toLowerCase();

  return {
    provider,
    model,
    usage,
    contextPct,
    messages: {
      user: messages.filter(item => /user|human/.test(String(item.role || ''))).length,
      assistant: messages.filter(item => /assistant|agent/.test(String(item.role || ''))).length,
      total: messages.length,
    },
    apiKey,
    authMethod,
    plan,
    createdAt,
    updatedAt,
    hasUsage: Boolean(usage && (usage.totalTokens > 0 || usage.contextUsed > 0)),
    sourceLabel,
    source,
  };
}

function usageProviderLabel(snapshot) {
  if (snapshot.provider === 'claude') return snapshot.apiKey ? 'Anthropic API' : 'Claude';
  if (snapshot.provider === 'codex') return 'ChatGPT / Codex';
  if (snapshot.provider === 'opencode') return 'OpenCode';
  if (snapshot.provider === 'antigravity') return 'Antigravity';
  return 'No provider';
}

function usageModelLabel(snapshot) {
  if (!snapshot.model) return '—';
  const match = allModels().find(entry => entry.id === snapshot.model);
  if (match?.displayName) return match.displayName;
  if (snapshot.provider === 'antigravity') return String(snapshot.model).replace(/^antigravity\//i, '');
  return snapshot.model;
}

function usageSubscription(snapshot) {
  if (snapshot.provider === 'antigravity') {
    return {
      label: 'Antigravity subscription',
      monthly: null,
      note: 'included with your Google Antigravity account',
    };
  }
  if (snapshot.provider === 'opencode') {
    return {
      label: 'OpenCode Local / Cloud',
      monthly: null,
      note: 'free local models or configured provider keys',
    };
  }
  if (snapshot.provider === 'codex') {
    const info = USAGE_SUBSCRIPTIONS[snapshot.plan] || {
      label: snapshot.plan ? snapshot.plan.replace(/\b\w/g, ch => ch.toUpperCase()) : 'ChatGPT',
      monthly: null,
      note: 'price varies by plan',
    };
    return {
      label: `ChatGPT ${info.label}`,
      monthly: info.monthly,
      note: info.note || 'estimated monthly subscription',
    };
  }
  if (snapshot.provider === 'claude') {
    if (snapshot.apiKey) {
      return { label: 'Anthropic API · pay as you go', monthly: null, note: 'charged per token; no subscription' };
    }
    return { label: 'Claude subscription', monthly: 20, note: 'from $20/mo (Pro); Max plans cost more' };
  }
  return null;
}

function usageCost(snapshot) {
  if (snapshot.provider === 'antigravity') {
    return {
      label: 'Plan',
      value: 'Subscription',
      note: 'Included with your Google Antigravity subscription.',
    };
  }
  if (snapshot.provider === 'opencode') {
    return {
      label: 'OpenCode',
      value: 'Free / BYO Key',
      note: 'Local or custom OpenCode provider without extra subscriptions.',
    };
  }
  const usage = snapshot.usage;
  if (usage?.kind === 'claude') {
    return {
      label: snapshot.apiKey ? 'API cost' : 'API equiv.',
      title: snapshot.apiKey ? 'Actual Anthropic API cost' : 'API-equivalent cost',
      value: formatMoney(usage.costUsd),
      note: snapshot.apiKey
        ? 'Actual Anthropic charges for this session.'
        : 'Value of tokens used; your subscription is billed separately.',
    };
  }
  const sub = usageSubscription(snapshot);
  return {
    label: 'Plan cost',
    value: sub?.monthly == null ? '—' : `$${sub.monthly}/mo`,
    note: sub ? `${sub.label} · ${sub.note}` : 'No subscription detected.',
  };
}

function usageAdvice(pct) {
  if (pct == null) return { tone: 'quiet', text: 'Send a message to start tracking context and cost.' };
  if (pct >= 0.75) return { tone: 'danger', text: 'Context is above 75%. Start a new chat now — long contexts slow replies and reduce answer quality.' };
  if (pct >= 0.65) return { tone: 'warn', text: 'Context is in the 65–75% zone. Plan a new chat soon to keep responses efficient and sharp.' };
  return { tone: 'ok', text: 'Context is healthy. Plenty of room left for this task.' };
}

function usageLimitRows(snapshot) {
  if (snapshot.provider === 'claude') {
    // Claude's 5-hour and weekly windows, from the signed-in account.
    const limits = accountsController?.getClaudeLimits?.() ?? accountsController?.claudeLimits?.();
    if (!limits) return [];
    return [['five_hour', '5-hour usage'], ['seven_day', 'Weekly usage'], ['seven_day_opus', 'Weekly Opus usage'], ['seven_day_sonnet', 'Weekly Sonnet usage']].flatMap(([key, label]) => {
      const item = limits[key];
      if (!item) return [];
      // Claude reports a percentage only near a limit; a rejected window is full.
      const limited = item.status === 'rejected';
      const percent = item.usedPercent == null ? NaN : Number(item.usedPercent);
      const used = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : limited ? 100 : null;
      const resetDate = item.resetsAt ? new Date(item.resetsAt) : null;
      // A window whose reset has passed no longer says anything about usage.
      if (resetDate && resetDate <= new Date()) return [];
      const reset = Number.isFinite(resetDate?.getTime()) ? resetDate : null;
      const resetLabel = reset && reset.toDateString() === new Date().toDateString()
        ? reset.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : reset?.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      if (used == null && !reset) return [];
      return [{ label, used, left: used == null ? null : 100 - used, limited, reset, resetLabel }];
    });
  }
  if (snapshot.provider !== 'codex') return [];
  const limits = state.rateLimits?.rateLimits || state.rateLimits;
  if (!limits) return [];
  const rows = [];
  for (const key of ['primary', 'secondary']) {
    const item = limits[key];
    if (!item || (item.usedPercent ?? item.used_percent) == null) continue;
    const used = Math.max(0, Math.min(100, Number(item.usedPercent ?? item.used_percent)));
    const minutes = Number(item.windowDurationMins ?? item.window_minutes ?? 0);
    const label = minutes >= 10_000
      ? 'Weekly usage'
      : minutes === 300
        ? '5-hour usage'
        : minutes >= 1_000
          ? `${Math.round(minutes / 60)}h usage`
          : minutes > 0 ? `${Math.round(minutes)}m usage` : 'Rate limit';
    const resetAt = item.resetsAt ?? item.resets_at;
    const resetDate = resetAt ? new Date(Number(resetAt) * 1000) : null;
    const reset = Number.isFinite(resetDate?.getTime()) ? resetDate : null;
    const resetLabel = reset && reset.toLocaleDateString() === new Date().toLocaleDateString()
      ? reset.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : reset?.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    rows.push({ label, used, left: Math.max(0, 100 - used), reset, resetLabel });
  }
  return rows;
}


function renderUsage() {
  const snapshot = usageSnapshot();
  const pct = snapshot.contextPct;
  // Docked chats fill their own rings.
  for (const ring of $$('.context-indicator')) if (!ring.closest('.dock-pane')) fillContextRing(ring, pct);
  fillUsagePanel(document, snapshot);
}

function fillContextRing(ring, pct) {
  const pctText = pct == null ? '—' : `${Math.round(pct * 100)}%`;
  ring.querySelector('.context-arc').style.strokeDasharray = Math.min(100,(pct || 0)*100) + ' 100';
  ring.lastElementChild.textContent = 'Context ' + pctText;
  ring.dataset.tone = pct == null ? '' : pct >= 0.75 ? 'danger' : pct >= 0.65 ? 'warn' : 'ok';
  ring.title = pct == null ? 'Context usage unavailable' : `Context ${Math.round(pct * 100)}% used`;
}

// Fills a context meter and its popover: the status bar's (ids, root is the
// document) or a docked chat's copy (scoped-markup.js, found by data-ref).
function fillUsagePanel(root, snapshot) {
  const portal = root && root !== document ? root._usagePop : null;
  const ref = name => (root === document
    ? document.getElementById(name)
    : (root.querySelector(`[data-ref="${name}"]`) || portal?.querySelector(`[data-ref="${name}"]`) || (portal?.dataset?.ref === name ? portal : null)));
  const put = (name, text) => {
    const element = ref(name);
    if (element) element.textContent = /error|notice|status|state/i.test(name) && typeof text === 'string' ? readableError(text) : text;
  };
  const usage = snapshot.usage;
  const pct = snapshot.contextPct;
  const pctText = pct == null ? '—' : `${Math.round(pct * 100)}%`;
  const tone = pct == null ? '' : pct >= 0.75 ? 'danger' : pct >= 0.65 ? 'warn' : '';

  put('sb-context', 'Context');
  const usageButton = ref('usage-btn');
  if (usageButton) {
    usageButton.setAttribute('aria-label', 'Context and usage · ' + pctText);
    usageButton.title = pct == null ? 'Context usage unavailable' : `Context ${Math.round(pct * 100)}% used`;
  }
  put('sb-tokens', usage ? `${formatTokens(usage.totalTokens)} tokens` : '');
  const meter = ref('usage-meter-fill');
  if (meter) {
    meter.style.width = `${Math.min(100, (pct || 0) * 100)}%`;
    meter.dataset.tone = tone;
  }
  const bar = ref('usage-bar-fill');
  if (bar) {
    bar.style.width = `${Math.min(100, (pct || 0) * 100)}%`;
    bar.dataset.tone = tone;
  }

  put('usage-context-pct', pctText);
  put('usage-context-tokens', usage && usage.contextWindow
    ? `${formatTokens(usage.contextUsed)} / ${formatTokens(usage.contextWindow)}`
    : '— / —');
  put('usage-context-left', usage && usage.contextWindow
    ? `${formatTokens(Math.max(0, usage.contextWindow - usage.contextUsed))} left`
    : '— left');

  put('usage-in', usage ? formatTokens(usage.input) : '—');
  put('usage-out', usage ? formatTokens(usage.output) : '—');
  put('usage-reasoning', usage ? formatTokens(usage.reasoning) : '—');

  const cost = usageCost(snapshot);
  put('usage-cost-label', cost.label);
  const costLabelEl = ref('usage-cost-label');
  if (costLabelEl) {
    if (cost.title) costLabelEl.title = cost.title;
    else costLabelEl.removeAttribute('title');
  }
  put('usage-cost', cost.value);

  const advice = ref('usage-advice');
  if (advice) {
    const hint = usageAdvice(pct);
    advice.textContent = hint.text;
    advice.dataset.tone = hint.tone;
  }

  const sub = usageSubscription(snapshot);
  put('usage-pop-sub', `${snapshot.sourceLabel} · ${snapshot.messages.total} message${snapshot.messages.total === 1 ? '' : 's'}`);
  put('usage-pop-state', snapshot.provider === 'codex'
    ? (snapshot.plan ? snapshot.plan.toUpperCase() : 'CHATGPT')
    : snapshot.provider === 'claude'
      ? (snapshot.apiKey ? 'API KEY' : 'SUBSCRIPTION')
      : snapshot.provider === 'opencode'
        ? 'OPENCODE'
        : snapshot.provider === 'antigravity'
          ? 'SUBSCRIPTION'
          : 'NO SESSION');

  const providerEl = ref('usage-provider');
  if (providerEl) providerEl.innerHTML = providerLogoMarkup(snapshot.provider) + ' ' + esc(usageProviderLabel(snapshot));
  // Compact header: provider logo and colour, model as the title.
  const usagePop = ref('usage-pop') || portal;
  if (usagePop) usagePop.dataset.provider = snapshot.provider || 'none';
  const usageLogo = ref('usage-pop-logo');
  if (usageLogo) usageLogo.innerHTML = snapshot.provider ? providerLogoMarkup(snapshot.provider) : '';
  put('usage-pop-title', snapshot.provider ? usageModelLabel(snapshot) : 'Context & usage');
  const compact = snapshot.source?.compaction;
  const stamp = ref('usage-compaction');
  if (stamp) {
    const ended = toDate(compact?.endedAt);
    stamp.hidden = !ended || !!compact.error || !!compact.active;
    if (!stamp.hidden) stamp.textContent = 'Last compacted · ' + ended.toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  }
  const total = snapshot.source?.messageCount ?? snapshot.messages.total;
  put('usage-pop-sub', [snapshot.provider ? usageProviderLabel(snapshot) : '', total + ' entries'].filter(Boolean).join(' · '));
  put('usage-model', usageModelLabel(snapshot));
  put('usage-limit', usage?.contextWindow ? formatExactTokens(usage.contextWindow) : '—');
  put('usage-total', usage ? formatExactTokens(usage.totalTokens) : '—');
  put('usage-cache-read', usage ? formatExactTokens(usage.cacheRead) : '—');
  put('usage-cache-write', usage ? formatExactTokens(usage.cacheWrite) : '—');
  put('usage-user-msgs', String(snapshot.messages.user));
  put('usage-assistant-msgs', String(snapshot.messages.assistant));
  put('usage-created', usageDate(snapshot.createdAt));
  put('usage-updated', snapshot.updatedAt ? timeAgo(snapshot.updatedAt) : '—');

  const subscriptionText = sub
    ? `${sub.label}${sub.monthly == null ? '' : ` · $${sub.monthly}/mo`} · ${sub.note}`
    : 'No subscription detected.';
  put('usage-subscription', subscriptionText);

  const limitsHost = ref('usage-limits');
  if (limitsHost) {
    const rows = usageLimitRows(snapshot);
    limitsHost.innerHTML = rows.map(row => `
      <div class="usage-limit">
        <div class="usage-limit-head">
          <span>${esc(row.label)}</span>
          <span>${row.limited ? 'Limit reached' : row.left == null ? 'Within limit' : `${Math.round(row.left)}% left`}</span>
        </div>
        ${row.used == null ? '' : `<div class="usage-limit-bar"><i style="width:${Math.min(100, row.used)}%"></i></div>`}
        ${row.reset ? `<div class="usage-limit-reset">Resets <time datetime="${row.reset.toISOString()}">${esc(row.resetLabel)}</time></div>` : ''}
      </div>`).join('');
  }

}

function renderStatusbar() {
  // Counts what the chat list shows: a team's subagents are part of the team.
  const count = state.threads.filter(thread => !isSubagentThread(thread)).length;
  setText('#sb-sessions', `${count} ${count === 1 ? 'session' : 'sessions'}`);
  const queueCount = state.connected ? state.threads.filter(needsSessionWork).length : 0;
  setText('#nav-sessions', String(queueCount));
  $('#nav-sessions').hidden = queueCount === 0;
  updateSidebarWork();
  renderUsage();
}

function wireUsage() {
  const widget = $('#usage-widget');
  const button = $('#usage-btn');
  const pop = $('#usage-pop');
  if (!widget || !button || !pop) return;
  const { close } = wireUsagePopover(widget, button, pop);
  $('#usage-new-chat')?.addEventListener('click', () => {
    close();
    newChat();
  });
  renderUsage();
}

// Tracks every wired context popover so opening one closes all others across
// 1, 2, 3, or 4 side-by-side/stacked chat panes.
const usagePopoverClosers = new Set();

function closeOtherUsagePopovers(except) {
  for (const closeFn of usagePopoverClosers) {
    if (closeFn !== except) closeFn();
  }
}

// A context meter's popover: opens on hover or keyboard focus, pins on click,
// closes on Escape or a click elsewhere. Used by the status bar meter and by
// each docked chat's meter; signal removes the page-wide listeners.
function wireUsagePopover(widget, button, pop, { signal } = {}) {
  // Portal the popover to #window so split panes, container-type, and
  // overflow:hidden can never offset or clip it, with zero forced reflow.
  widget._usagePop = pop;
  const win = $('#window');
  if (win && pop && pop.parentElement !== win) win.append(pop);
  if (signal && pop) signal.addEventListener('abort', () => pop.remove(), { once: true });

  // The usage details start folded on every visit, even after the user
  // opened them last time. The usage popover stops clicks from reaching the
  // document, so the toggle listens on the button itself.
  const detailsToggle = pop.querySelector('#usage-more-toggle, [data-ref="usage-more-toggle"]');
  const showDetails = open => {
    if (!detailsToggle) return;
    detailsToggle.setAttribute('aria-expanded', String(open));
    detailsToggle.textContent = open ? 'Hide details' : 'Details';
    pop.classList.toggle('show-details', open);
    if (pop.classList.contains('is-open')) requestAnimationFrame(positionPopup);
  };
  showDetails(false);
  detailsToggle?.addEventListener('click', event => {
    const open = event.currentTarget.getAttribute('aria-expanded') !== 'true';
    showDetails(open);
  });

  let trigger = button;
  let hoverTimer = 0;
  let keyboardOpen = false;
  const hoverTriggers = [button];
  const syncOpen = () => {
    const open = widget.classList.contains('hovered') || widget.classList.contains('pinned');
    pop.classList.toggle('is-open', open);
  };
  const closeNow = () => {
    window.clearTimeout(hoverTimer);
    keyboardOpen = false;
    widget.classList.remove('hovered', 'pinned');
    button.setAttribute('aria-expanded', 'false');
    syncOpen();
  };
  usagePopoverClosers.add(closeNow);
  if (signal) signal.addEventListener('abort', () => usagePopoverClosers.delete(closeNow), { once: true });

  const dockedNewChat = pop.querySelector('[data-ref="usage-new-chat"]');
  dockedNewChat?.addEventListener('click', () => {
    closeNow();
    newChat();
  });

  const positionPopup = () => {
    const anchor = trigger || button;
    if (!anchor || !pop || !anchor.isConnected || !anchor.getClientRects().length) return;
    const rect = getZoomedRect(anchor);
    const viewport = getZoomedViewport();
    const z = getZoomFactor();
    pop.style.position = 'fixed';
    pop.style.right = 'auto';
    pop.style.bottom = 'auto';
    const above = rect.top - 16;
    const below = viewport.height - rect.bottom - 16;
    const openUp = above >= Math.min(pop.scrollHeight, 360) || above >= below;
    const room = Math.max(160, Math.floor(openUp ? above : below));
    if (pop.style.maxHeight !== `${room}px`) pop.style.maxHeight = `${room}px`;
    const popRect = pop.getBoundingClientRect();
    const width = (popRect.width > 0 ? popRect.width / z : 0) || pop.offsetWidth || Math.min(286, viewport.width - 24);
    const measuredH = (popRect.height > 0 ? popRect.height / z : 0) || pop.offsetHeight || 260;
    const height = Math.min(measuredH, room);
    const preferredLeft = rect.right - width;
    const alignedLeft = preferredLeft >= 8 ? preferredLeft : Math.min(rect.left, viewport.width - width - 8);
    const targetLeft = Math.max(8, Math.min(alignedLeft, viewport.width - width - 8));
    const targetTop = Math.max(8, Math.min(openUp ? rect.top - height - 8 : rect.bottom + 8, viewport.height - height - 8));
    pop.style.left = `${Math.round(targetLeft)}px`;
    pop.style.top = `${Math.round(targetTop)}px`;
  };
  // Opening the details (or new usage data) changes the height: re-place it.
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => {
      if (pop.classList.contains('is-open')) positionPopup();
    });
    ro.observe(pop);
    if (signal) signal.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  window.addEventListener('resize', () => {
    if (pop.classList.contains('is-open')) positionPopup();
  }, { signal });
  const unregisterZoom = registerFloatingReposition(() => {
    if (pop.classList.contains('is-open')) positionPopup();
  });
  if (signal && typeof unregisterZoom === 'function') signal.addEventListener('abort', unregisterZoom, { once: true });
  const showHoverPopup = (anchor, fromKeyboard = false) => {
    window.clearTimeout(hoverTimer);
    closeOtherUsagePopovers(closeNow);
    if (pop.id === 'usage-pop') renderUsage();
    if (!widget.matches('.hovered, .pinned')) showDetails(false);
    keyboardOpen = fromKeyboard;
    trigger = anchor;
    positionPopup();
    widget.classList.add('hovered');
    syncOpen();
  };
  const hideHoverPopupSoon = () => {
    window.clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      const stillHovered = pop.matches(':hover') || hoverTriggers.some(element => element.matches(':hover'));
      if (!stillHovered && !keyboardOpen) {
        widget.classList.remove('hovered');
        setPinned(false);
        syncOpen();
      }
    }, 160);
  };
  const setPinned = pinned => {
    if (pinned) closeOtherUsagePopovers(closeNow);
    if (pinned && !widget.matches('.hovered, .pinned')) showDetails(false);
    widget.classList.toggle('pinned', pinned);
    button.setAttribute('aria-expanded', String(pinned));
    syncOpen();
  };

  function toggleUsage(event) {
    event.stopPropagation();
    keyboardOpen = false;
    trigger = event.currentTarget;
    const nextPinned = !widget.classList.contains('pinned');
    if (nextPinned && pop.id === 'usage-pop') renderUsage();
    setPinned(nextPinned);
    if (nextPinned) {
      positionPopup();
      pop.focus({ preventScroll: true });
    }
  }
  button.addEventListener('click', toggleUsage);
  hoverTriggers.forEach(anchor => {
    anchor.addEventListener('mouseenter', () => showHoverPopup(anchor));
    anchor.addEventListener('mouseleave', hideHoverPopupSoon);
    // Keyboard focus opens it; focus left behind by a mouse click does not.
    anchor.addEventListener('focus', () => { if (anchor.matches(':focus-visible')) showHoverPopup(anchor, true); });
    anchor.addEventListener('blur', hideHoverPopupSoon);
  });
  pop.addEventListener('mouseenter', () => window.clearTimeout(hoverTimer));
  pop.addEventListener('mouseleave', hideHoverPopupSoon);
  pop.addEventListener('focusout', event => {
    if (!pop.contains(event.relatedTarget) && !button.contains(event.relatedTarget)) {
      keyboardOpen = false;
      hideHoverPopupSoon();
    }
  });
  pop.addEventListener('click', event => event.stopPropagation());
  document.addEventListener('click', () => {
    if (widget.classList.contains('pinned')) setPinned(false);
  }, { signal });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!widget.classList.contains('pinned')) return;
    setPinned(false);
    trigger.focus();
  }, { signal });
  return { close: closeNow };
}

function updateClockLabels() {
  const sync = state.lastSync ? timeAgo(state.lastSync) : 'Never';
  setText('#p-sync', sync === 'now' ? 'Just now' : sync);
  const uptime = Date.now() - state.startedAt;
  const mins = Math.floor(uptime / 60000);
  const label = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  setText('#p-uptime', label);
}

/* ---------------- splash / window chrome ---------------- */

function splashStatus(text) {
  setText('#splash-status', text);
}

function hideSplash() {
  const splash = $('#splash');
  const win = $('#window');
  if (win) win.hidden = false;
  if (!splash) return;
  splash.classList.add('done');
  setTimeout(() => splash.remove(), 520);
}

function setMaximized(max) {
  $('#window')?.classList.toggle('maximized', Boolean(max));
  const btn = $('#win-max');
  if (btn) {
    btn.title = max ? 'Restore' : 'Maximize';
    btn.setAttribute('aria-label', btn.title);
  }
}

async function toggleMaximize() {
  if (!isTauri) { toast('Window controls are available in the desktop build.'); return; }
  try { setMaximized(await invoke('win_toggle_maximize')); }
  catch (error) { toast('Could not resize the window. ' + errorMessage(error), 'err'); }
}

function wireWindowControls() {
  $('#win-min')?.addEventListener('click', () => {
    if (!isTauri) return toast('Window controls are available in the desktop build.');
    invoke('win_minimize').catch(() => { });
  });
  $('#win-close')?.addEventListener('click', () => {
    if (!isTauri) return toast('Window controls are available in the desktop build.');
    invoke('win_close').catch(() => { });
  });
  $('#win-max')?.addEventListener('click', toggleMaximize);

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(async () => {
      if (!isTauri) return;
      try { setMaximized(await invoke('win_is_maximized')); } catch { }
    }, 180);
  });
}

/* ---------------- sessions ---------------- */

const PROVIDER_ORDER = ['codex', 'claude', 'opencode', 'antigravity'];
const PROVIDER_LABELS = {
  codex: 'ChatGPT / Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
};

// Which provider owns a chat. Codex threads come back from the Codex
// app-server without a provider field, so they fall back to the model id.
function threadProvider(thread) {
  const direct = String(thread?.provider || thread?.raw?.provider || '').toLowerCase();
  if (direct) return direct;
  const model = String(thread?.raw?.model || thread?.raw?.modelId || thread?.model || '').toLowerCase();
  if (model.startsWith('antigravity/')) return 'antigravity';
  if (model.startsWith('opencode')) return 'opencode';
  if (model.startsWith('claude') || model.startsWith('anthropic/')) return 'claude';
  return 'codex';
}

// The agent names the Figma Sessions table and filter use.
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' };
const agentName = provider => AGENT_NAMES[String(provider || '').toLowerCase()] || providerLabel(provider);

function providerLabel(provider) {
  const key = String(provider || '').toLowerCase();
  return PROVIDER_LABELS[key] || (key ? key[0].toUpperCase() + key.slice(1) : 'ChatGPT / Codex');
}

function providerIcon(provider) {
  const p = String(provider || '').toLowerCase();
  if (p === 'antigravity') return 'brand-antigravity';
  if (p === 'opencode') return 'brand-opencode-dark';
  if (p === 'claude') return 'brand-claude';
  return 'brand-codex';
}

function providerLogoMarkup(provider) {
  const p = String(provider || '').toLowerCase();
  if (p === 'antigravity') {
    return `<span class="provider-badge antigravity" aria-hidden="true"><svg class="ic prov-ic" aria-hidden="true"><use href="#i-brand-antigravity"/></svg></span>`;
  }
  if (p === 'opencode') {
    return `<span class="provider-badge opencode" aria-hidden="true"><svg class="ic prov-ic opencode-dark" aria-hidden="true"><use href="#i-brand-opencode-dark"/></svg><svg class="ic prov-ic opencode-light" aria-hidden="true"><use href="#i-brand-opencode-light"/></svg></span>`;
  }
  if (p === 'claude') {
    return `<span class="provider-badge claude" aria-hidden="true"><svg class="ic prov-ic" aria-hidden="true"><use href="#i-brand-claude"/></svg></span>`;
  }
  return `<span class="provider-badge codex" aria-hidden="true"><svg class="ic prov-ic" aria-hidden="true"><use href="#i-brand-codex"/></svg></span>`;
}

function providerSort(a, b) {
  const ia = PROVIDER_ORDER.indexOf(a);
  const ib = PROVIDER_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
}

function isTrackedWork(thread) {
  const workType = String(thread?.workType || thread?.raw?.workType || thread?.raw?.work_type || '').toLowerCase();
  return ['agent', 'team'].includes(workType) || thread?.teamMembers?.length > 0 ||
    /^agent team\s*:/i.test(thread?.title || '');
}

// Project dropdowns in the sidebar reopen as the user left them; team
// dropdowns start closed on every launch.
const OPEN_PROJECTS_KEY = 'il-open-projects';
const expandedRecentProjects = new Set((() => {
  try { const saved = JSON.parse(store.get(OPEN_PROJECTS_KEY, '[]')); return Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : []; }
  catch { return []; }
})());
const expandedTeams = new Set();
document.addEventListener('click', event => {
  const toggle = event.target.closest?.('[data-toggle-agents]');
  if (!toggle) return;
  const id = toggle.dataset.toggleAgents;
  if (expandedTeams.has(id)) expandedTeams.delete(id); else expandedTeams.add(id);
  renderSessions();
});

// "All sessions" lists every session on this PC, newest first.
function allSessionThreads() {
  const q = state.query.trim().toLowerCase();
  const provider = state.sessionProvider || 'all';
  return state.threads.filter(thread => (provider === 'all' || threadProvider(thread) === provider)
    && (!q || `${thread.title} ${thread.cwd} ${thread.id} ${threadProvider(thread)} ${thread.agentNickname}`.toLowerCase().includes(q)))
    .sort((a, b) => (toDate(b.lastActivity || b.updated || b.created)?.getTime() || 0) - (toDate(a.lastActivity || a.updated || a.created)?.getTime() || 0));
}

// Team leads start from a long planning prompt; show the goal instead.
const TEAM_HARNESS = /^(You are the lead of an agent team|You are responsible for planning the team|Run this as an agent team)/i;
// The shared goal inside a team lead's planning prompt, without the
// instructions the app adds around it.
function teamGoal(text) {
  const source = String(text || '');
  if (!TEAM_HARNESS.test(source.trim())) return null;
  return source.match(/Shared goal:\s*([\s\S]*?)(?:\s+Project folder:|\s+You will create the assignments|$)/i)?.[1]?.trim() || '';
}
function teamDisplayTitle(thread) {
  const goal = teamGoal(thread.raw?.preview || thread.title);
  if (goal == null) return null;
  return goal ? `Team · ${goal}` : 'Agent team';
}
// The detail pane names stopped work the same way as its row in the list.
function stoppedWorkLabel(thread) {
  if (!isTrackedWork(thread) && !isSubagentThread(thread)) return '';
  return sessionStateLabel({ working: false, attention: needsAttention(thread) });
}

function sessionTitle(thread) {
  return sessionDisplayTitle(thread, {
    cleanTitle: value => cleanPaletteTitle(value, ''),
    teamTitle: teamDisplayTitle,
  });
}
// Long text shows its first lines with a Show more control.
function clampedText(text, limit = 240) {
  const value = String(text || '');
  if (value.length <= limit) return `<p>${esc(value)}</p>`;
  return `<p class="clamp-text is-clamped">${esc(value)}</p><button type="button" class="clamp-toggle" data-clamp-toggle aria-expanded="false">Show more</button>`;
}
// Agent replies are Markdown; show them formatted, clamped the same way.
function clampedMarkdown(text, limit = 240) {
  const value = splitMemoryCitations(text).body;
  const html = DOMPurify.sanitize(marked.parse(value, { breaks: true }), {
    ALLOWED_TAGS: ['p','br','strong','em','del','code','pre','blockquote','ul','ol','li','h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','th','td','hr'],
    ALLOWED_ATTR: ['start'],
  });
  if (value.length <= limit) return `<div class="session-markdown">${html}</div>`;
  return `<div class="session-markdown clamp-text is-clamped">${html}</div><button type="button" class="clamp-toggle" data-clamp-toggle aria-expanded="false">Show more</button>`;
}
document.addEventListener('click', event => {
  const toggle = event.target.closest?.('[data-clamp-toggle]');
  if (!toggle) return;
  const text = toggle.previousElementSibling;
  const open = text.classList.toggle('is-clamped') === false;
  toggle.textContent = open ? 'Show less' : 'Show more';
  toggle.setAttribute('aria-expanded', String(open));
});

function monitorThreads(applyViewFilter = true) {
  if (applyViewFilter && state.filter === 'sessions') return allSessionThreads();
  const live = state.threads.filter(thread => isActive(thread) || needsAttention(thread));
  const trackedRecent = state.threads.filter(thread => isTrackedWork(thread) && !isActive(thread) && !needsAttention(thread))
    .sort((a, b) => (toDate(b.lastActivity || b.created)?.getTime() || 0) - (toDate(a.lastActivity || a.created)?.getTime() || 0))
    .slice(0, 10);
  const parentIds = new Set([...live, ...trackedRecent].filter(isTrackedWork).map(thread => thread.id));
  const relatedAgents = state.threads.filter(thread => thread.parentThreadId && parentIds.has(thread.parentThreadId));
  const unique = new Map([...live, ...trackedRecent, ...relatedAgents].map(thread => [thread.id, thread]));
  const q = state.query.trim().toLowerCase();
  return [...unique.values()].filter(thread => {
    const active = isActive(thread);
    const attention = !active && needsAttention(thread);
    const recent = isTrackedWork(thread) && !active && !attention;
    if (applyViewFilter && state.filter === 'active' && !active) return false;
    if (applyViewFilter && state.filter === 'attention' && !attention) return false;
    if (applyViewFilter && state.filter === 'recent' && !recent) return false;
    if (applyViewFilter && q) {
      const roster = thread.teamMembers.map(member => `${member.name} ${member.task} ${member.state}`).join(' ');
      const haystack = `${thread.title} ${thread.raw?.preview || ''} ${thread.agentNickname} ${thread.agentRole} ${thread.cwd} ${thread.id} ${threadProvider(thread)} ${roster}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    const liveOrder = Number(isActive(b) || needsAttention(b)) - Number(isActive(a) || needsAttention(a));
    if (liveOrder) return liveOrder;
    return (toDate(b.lastActivity || b.created)?.getTime() || 0) - (toDate(a.lastActivity || a.created)?.getTime() || 0);
  });
}

function visibleThreads() {
  return monitorThreads();
}

// Narrow Sessions: the selected task's detail opens right under its row (and
// its subagents) instead of in a column far below the list. Wide: it keeps its
// own column. The detail is parked back before the list is rebuilt.
const SESSIONS_INLINE_MAX = 980; // matches the Sessions @container (max-width: 980px) in v2.css
let showOlderSessions = false;
let showOlderChats = false;
const historyDate = thread => toDate(thread.lastActivity || thread.updated || thread.created);

function renderHistoryToggle(id, hasOlder, expanded) {
  const button = $(id);
  if (!button) return;
  button.hidden = !hasOlder;
  button.textContent = expanded ? 'Hide older' : 'Show older';
  button.setAttribute('aria-expanded', String(expanded));
}

function parkSessionFocus() {
  const dock = $('#session-focus-dock');
  const workspace = $('#view-sessions .sessions-workspace');
  if (!dock || !workspace) return;
  dock.classList.remove('is-inline');
  if (dock.parentElement !== workspace) workspace.append(dock);
}
function placeSessionFocus() {
  const dock = $('#session-focus-dock');
  const workspace = $('#view-sessions .sessions-workspace');
  if (!dock || !workspace) return;
  const row = !$('#session-focus')?.hidden && sessionsId() ? $(`#session-list [data-session="${CSS.escape(sessionsId())}"]`) : null;
  // A parent task opens under its whole group (row and subagents); a subagent under its own row.
  const anchor = row?.closest('.session-monitor-agents') ? row.closest('.session-task-entry') : row?.closest('.session-monitor-group') || row?.closest('.session-task-entry');
  // Same measure as the CSS that stacks Sessions into one column: the width
  // of the content pane (the v2-content-pane container), not the workspace.
  const pane = workspace.closest('.view-stack') || workspace;
  if (!anchor || pane.clientWidth > SESSIONS_INLINE_MAX) { parkSessionFocus(); return; }
  dock.classList.add('is-inline');
  if (anchor.nextElementSibling !== dock) anchor.after(dock);
}

let lastSessionsListHtml = '';
function renderSessions() {
  if (state.currentView !== 'sessions' && !paneDock?.isDocked('sessions')) return;
  const list = $('#session-list');
  if (!list) return;
  // Subagent runs of a team (relay teams on another provider) show under
  // their team, not as cards of their own.
  const teamMemberThreads = new Set(state.threads.flatMap(thread => (thread.teamMembers || []).map(member => member.agentThreadId).filter(Boolean)));
  const topLevelAll = state.threads.filter(thread => !thread.parentThreadId && !teamMemberThreads.has(thread.id));
  const partitioned = filterAndPartitionSessions(topLevelAll, {
    provider: state.sessionProvider || 'all',
    query: state.query || '',
    showInternalRuns: Boolean(state.showInternalSessions),
    providerOf: threadProvider,
  });
  const shown = partitioned.shown
    .slice()
    .sort((a, b) => (toDate(b.lastActivity || b.updated || b.created)?.getTime() || 0) - (toDate(a.lastActivity || a.updated || a.created)?.getTime() || 0));
  const focusedId = state.sessionFocusExplicit ? sessionsId() : null;
  const searching = Boolean(state.query.trim());
  const keep = thread => thread.id === focusedId || isActive(thread) || needsAttention(thread);
  const windowOptions = { keep, showOlder: showOlderSessions || searching };
  const { items: recent, hasOlder } = historyWindow(shown, historyDate, windowOptions);
  const recentIds = new Set(recent.map(thread => thread.id));
  const childrenByParent = new Map();
  for (const child of state.threads) {
    if (!child.parentThreadId) continue;
    const siblings = childrenByParent.get(child.parentThreadId) || [];
    siblings.push(child);
    childrenByParent.set(child.parentThreadId, siblings);
  }
  const childrenFor = thread => childrenByParent.get(thread.id) || [];
  const groupActive = thread => isActive(thread) || childrenFor(thread).some(isActive);
  const parentThreads = shown.filter(thread => recentIds.has(thread.id) || childrenByParent.has(thread.id));
  renderHistoryToggle('#sessions-show-older', hasOlder && !searching, showOlderSessions);

  const internalBtn = $('#sessions-toggle-internal');
  if (internalBtn) {
    const n = partitioned.internalCount;
    internalBtn.hidden = n === 0;
    internalBtn.setAttribute('aria-pressed', String(Boolean(state.showInternalSessions)));
    internalBtn.classList.toggle('active', Boolean(state.showInternalSessions));
    internalBtn.textContent = state.showInternalSessions ? `Hide agent runs (${n})` : `Show agent runs (${n})`;
  }
  // Header counts are tasks and teams, as listed below; a team's subagents
  // are part of the team, not tasks of their own.
  const monitored = monitorThreads(false).filter(thread => !thread.parentThreadId && !teamMemberThreads.has(thread.id));
  const active = monitored.filter(groupActive).length;

  $$('#session-filter .seg-btn').forEach(btn => {
    const on = btn.dataset.sessionProvider === (state.sessionProvider || 'all');
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  $$('#session-group-by .seg-btn').forEach(btn => {
    const on = btn.dataset.sessionGroup === (state.sessionGroupBy || 'time');
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const totalInteractive = topLevelAll.filter(thread => !isInternalRunSession(thread)).length;
  const displayCount = state.showInternalSessions ? topLevelAll.length : totalInteractive;
  setText('#sessions-sub', state.connected
    ? `${displayCount} session${displayCount === 1 ? '' : 's'} from Claude Code, Codex, OpenCode and Antigravity on this machine.`
    : 'Connect the local companion to see sessions on this machine.');

  let nextSessionsHtml = '';
  if (!topLevelAll.length) {
    const emptyCopy = state.connected
      ? '<p>Start a chat, task or team to see its sessions here.</p>'
      : '<p>Connect the local companion to see work from your providers.</p><button class="btn tiny" data-action="connect">Connect companion</button>';
    nextSessionsHtml = `
      <div class="empty">
        <span class="icon-tile">${icon('sessions')}</span>
        <strong>No sessions yet</strong>
        ${emptyCopy}
      </div>`;
  } else if (!parentThreads.length) {
    nextSessionsHtml = `
      <div class="empty mini">
        ${icon('search')}
        <strong>${hasOlder ? 'No sessions in the last 30 days' : 'No sessions match this filter'}</strong>
        <p>${hasOlder ? 'Show older sessions to see more.' : partitioned.internalCount && !state.showInternalSessions ? `${partitioned.internalCount} internal agent run${partitioned.internalCount === 1 ? '' : 's'} hidden — click Show agent runs to inspect.` : 'Try another search or provider filter.'}</p>
      </div>`;
  } else {
    const modelsById = new Map(allModels().map(m => [m.id, m]));
    const groupedByProject = state.sessionGroupBy === 'project';
    const renderRow = (thread, child = false) => {
      const activeThread = isActive(thread);
      const provider = threadProvider(thread);
      const agent = child || isSubagentThread(thread) || isInternalRunSession(thread);
      const genericSubagentTitle = /^you are a subagent spawned by\b/i.test(thread.title || '');
      const titled = genericSubagentTitle
        ? Boolean(thread.agentNickname || thread.agentRole)
        : hasRealSessionTitle(thread, { cleanTitle: value => cleanPaletteTitle(value, ''), teamTitle: teamDisplayTitle });
      const taskTitle = genericSubagentTitle
        ? (thread.agentNickname || thread.agentRole || 'Subagent task')
        : sessionTitle(thread);
      const stateLabel = sessionStateLabel({ working: activeThread, attention: needsAttention(thread), tracked: isTrackedWork(thread) || agent });
      const focusOpen = thread.id === sessionsId() && state.sessionFocusExplicit;
      const folder = sessionFolderName(thread.cwd) || '';
      const rawModel = thread.model || thread.raw?.model || thread.raw?.modelId || '';
      const catalogModel = rawModel ? modelsById.get(rawModel) : null;
      const modelLabel = formatModelBadge(rawModel, { displayName: catalogModel?.displayName || '' });
      const messages = Number.isFinite(thread.raw?.messageCount) ? String(thread.raw.messageCount) : '';
      const attention = !activeThread && needsAttention(thread);
      const metaParts = [];
      if (folder && !groupedByProject) {
        metaParts.push(`<span class="sess-meta-folder" title="${esc(thread.cwd || folder)}"><svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span>${esc(folder)}</span></span>`);
      }
      if (modelLabel) {
        metaParts.push(`<span class="sess-meta-model" title="${esc(rawModel || modelLabel)}">${esc(modelLabel)}</span>`);
      }
      if (agent && !child) {
        metaParts.push('<span class="sess-meta-run">Agent run</span>');
      }
      const metaHtml = metaParts.join('<span class="sess-meta-dot" aria-hidden="true">·</span>');
      const quickActions = child ? '' : `<span class="sess-row-actions">
        <button type="button" class="sess-quick-btn" data-session-split="${esc(thread.id)}" title="Open in split pane" aria-label="Open ${esc(taskTitle)} in split pane"><svg class="ic" aria-hidden="true"><use href="#i-split"/></svg><span>Split</span></button>
        <button type="button" class="sess-quick-btn" data-session-fork="${esc(thread.id)}" title="Fork into a new chat" aria-label="Fork ${esc(taskTitle)}"><svg class="ic" aria-hidden="true"><use href="#i-fork"/></svg><span>Fork</span></button>
      </span>`;
      return `<div class="session-task-entry${child ? ' is-child-agent' : ''}"><div class="sess-row-shell"><button type="button" class="sess-row sess-table-row provider-${esc(provider)}${activeThread ? ' is-working' : ''}${agent ? ' is-subagent' : ''}${child ? ' is-child-agent' : ''}${focusOpen ? ' active' : ''}" data-session="${esc(thread.id)}" data-provider="${esc(provider)}" aria-expanded="${focusOpen}" aria-label="${esc(taskTitle)} · ${esc(agent ? thread.agentRole || 'Agent run' : providerLabel(provider))} · ${esc(folder || 'No folder')} · ${activeThread ? 'Working' : esc(stateLabel)}">
        <span class="sess-mark">${providerLogoMarkup(provider)}${activeThread || attention ? `<i class="status-dot${activeThread ? ' active' : ' attention'}"></i>` : ''}</span>
        <span class="sess-title"><strong class="${titled ? '' : 'is-untitled'}" title="${esc(taskTitle)}">${esc(taskTitle)}</strong>${metaHtml ? `<span class="sess-meta-line">${metaHtml}</span>` : ''}</span>
        <span class="sess-folder" aria-hidden="true"></span>
        <span class="sess-count">${messages}</span>
        <span class="session-age${activeThread ? ' is-working' : attention ? ' is-attention' : ''}" data-session-activity>${activeThread ? `${activityMark}Working` : attention ? 'Needs you' : esc(threadAgeLabel(thread))}</span>
      </button>${quickActions}</div></div>`;
    };
    const renderMember = (parent, member, index) => {
      const child = member.agentThreadId ? threadById(member.agentThreadId) : null;
      const provider = child ? threadProvider(child) : member.provider || threadProvider(parent);
      const status = String(member.state || (groupActive(parent) ? 'working' : parent.status || 'ready')).toLowerCase();
      const statusLabel = !/not.?started/i.test(status) && /work|start|run|progress/i.test(status) ? 'Working'
        : /fail|error|attention/i.test(status) ? 'Needs attention'
          : /complete|done/i.test(status) ? 'Finished'
            : /report/i.test(status) ? 'Reported' : /idle|unknown/i.test(status) ? 'Status unknown' : 'Not started';
      const name = member.name || `Teammate ${index + 1}`;
      const color = /^#[\da-f]{6}$/i.test(member.color || '') ? member.color : '#7f8b90';
      const report = String(member.report || '').trim();
      const summary = report ? report.slice(0, 120) + (report.length > 120 ? '…' : '') : (member.task || 'Working on the team goal');
      const memberOpen = state.memberFocus?.parentId === parent.id && state.memberFocus.index === index && state.sessionFocusExplicit;
      return `<div class="session-team-member" style="--member-color:${color}"><button type="button" class="sess-row session-member-row${statusLabel === 'Working' ? ' is-working' : ''}${memberOpen ? ' active' : ''}" data-team-member="${esc(parent.id)}" data-member-index="${index}" data-provider="${esc(provider)}" aria-expanded="${memberOpen}" aria-label="${esc(name)} · ${esc(statusLabel)}">
        <span class="session-member-color" aria-hidden="true"></span><span class="sess-copy"><strong>${esc(name)}</strong><small>${esc(summary)}</small></span>
        <span class="session-state${statusLabel === 'Working' ? ' is-working' : ''}">${statusLabel}</span></button></div>`;
    };
    const renderGroup = thread => {
      const children = childrenFor(thread);
      const roster = thread.teamMembers || [];
      const rosterRows = roster.length ? roster.map((member, index) => renderMember(thread, member, index)).join('') : '';
      const childList = children.filter(child => !roster.some(member => member.agentThreadId === child.id));
      const childRows = childList.map(child => renderRow(child, true)).join('');
      const count = roster.length + childList.length;
      if (!count) return `<div class="session-monitor-group">${renderRow(thread)}</div>`;
      // Teams fold their subagents away until opened.
      const collapsed = !expandedTeams.has(thread.id);
      return `<div class="session-monitor-group${collapsed ? ' is-collapsed' : ''}">${renderRow(thread)}<button type="button" class="session-agents-toggle" data-toggle-agents="${esc(thread.id)}" aria-expanded="${!collapsed}">${collapsed ? `Show ${count} subagent${count === 1 ? '' : 's'}${runningSummary(roster)}` : 'Hide subagents'}</button><div class="session-monitor-agents" aria-label="Team assignments"${collapsed ? ' hidden' : ''}>${rosterRows}${childRows}</div></div>`;
    };
    const when = historyDate;
    const hasCounts = parentThreads.some(thread => Number.isFinite(thread.raw?.messageCount));
    list.classList.toggle('has-counts', hasCounts);
    const groups = state.sessionGroupBy === 'project'
      ? groupSessionsByProject(parentThreads, { when })
      : groupByRecency(parentThreads, when);
    const head = `<div class="sess-table-head" aria-hidden="true"><span></span><span>Session</span><span></span><span>${hasCounts ? 'Messages' : ''}</span><span>Updated</span></div>`;
    nextSessionsHtml = head + groups.map(group =>
      `<section class="session-monitor-section sess-day" aria-label="${esc(group.label)}"><h3><span>${esc(group.label)}</span><small class="sess-group-count">${group.items.length}</small></h3><div class="session-monitor-grid">${group.items.map(renderGroup).join('')}</div></section>`).join('');
  }
  if (nextSessionsHtml !== lastSessionsListHtml) {
    parkSessionFocus();
    lastSessionsListHtml = nextSessionsHtml;
    list.innerHTML = nextSessionsHtml;
  }

  updateSidebarWork();
  const foot = $('#session-foot');
  if (foot) {
    const label = `${parentThreads.length} ${parentThreads.length === 1 ? 'session' : 'sessions'}`;
    foot.innerHTML = `<span>${esc(label)}</span><span aria-hidden="true">·</span><span>${state.lastSync ? `synced ${clock(state.lastSync)}` : 'not synced'}</span>`;
  }

  renderSidebarSessions(active);
  renderTargets();
  renderSessionDetail();
}

// Home's "Pick up where you left off" (Figma v2 Home): the three newest chats.
let lastHomeRecentHtml = '';
function renderHomeRecent() {
  const section = $('#home-recent');
  const host = $('#home-recent-cards');
  setText('#home-greeting', greeting());
  if (!section || !host) return;
  const cards = homeRecentCards(state.threads, {
    isActive, needsAttention, isSubagent: isSubagentThread,
    title: thread => cleanPaletteTitle(thread.title, 'Untitled chat'),
    age: threadAgeLabel,
  });
  section.hidden = cards.length === 0;
  const nextHtml = cards.map(card => {
    const thread = threadById(card.id);
    return `<button type="button" class="home-recent-card" data-recent-chat="${esc(card.id)}" title="${esc(card.title)}">
      <span class="home-recent-top"><span class="home-recent-mark">${providerLogoMarkup(threadProvider(thread))}</span>
        <span class="home-recent-state" data-state="${card.state}">${esc(card.label)}</span></span>
      <strong>${esc(card.title)}</strong>
      <small title="${esc(card.cwd)}">${esc(card.folder)} · ${esc(card.age)}</small></button>`;
  }).join('');
  if (nextHtml !== lastHomeRecentHtml) {
    lastHomeRecentHtml = nextHtml;
    host.innerHTML = nextHtml;
  }
}

let lastSidebarSessionsHtml = '';
function renderSidebarSessions() {
  renderHomeRecent();
  const host = $('#side-sessions');
  if (!host) return;
  const navigableThreads = state.threads.filter(thread => !isSubagentThread(thread));
  if (!navigableThreads.length) {
    const emptyHtml = state.connected
      ? '<div class="recent-empty">No chats found.</div>'
      : '<div class="recent-empty">No chats found.<br>Connect the companion to load chats.</div>';
    if (emptyHtml !== lastSidebarSessionsHtml) {
      lastSidebarSessionsHtml = emptyHtml;
      host.innerHTML = emptyHtml;
    }
    return;
  }
  // Recent chats grouped by project folder: the five most recent projects,
  // newest first, each folding away on its header.
  // An agent run's own folder ("<repo>-agent-<id>") belongs to its repo.
  const projectFolder = cwd => String(cwd || '').replace(/[\\/]+$/, '').replace(/-agent-[0-9a-f]{8}$/i, '');
  const folderKey = cwd => projectFolder(cwd).replaceAll('/', '\\').toLowerCase();
  const groups = new Map();
  for (const thread of navigableThreads) {
    const key = folderKey(thread.cwd) || '~';
    if (!groups.has(key)) {
      if (groups.size >= 5) continue;
      groups.set(key, { cwd: projectFolder(thread.cwd), threads: [] });
    }
    const group = groups.get(key);
    group.total = (group.total || 0) + 1;
    if (group.threads.length < 5) group.threads.push(thread);
  }
  const collapsedProjects = { has: key => !expandedRecentProjects.has(key) };
  // Real projects first (as in Figma v2); chats without a folder close the list.
  const ordered = [...groups].sort(([a], [b]) => (a === '~') - (b === '~'));
  const nextHtml = ordered.map(([key, group]) => {
    const name = group.cwd ? String(group.cwd).split(/[\\/]/).filter(Boolean).at(-1) : 'No folder';
    const collapsed = collapsedProjects.has(key);
    return `<div class="recent-project${collapsed ? ' is-collapsed' : ''}">
      <button type="button" class="recent-project-head" data-recent-project="${esc(key)}" aria-expanded="${!collapsed}" title="${esc(group.cwd || 'Chats without a folder')}">${group.cwd ? '<svg class="ic recent-project-ic" aria-hidden="true"><use href="#i-folder"/></svg>' : chatGlyph('ic recent-project-ic')}<span>${esc(name)}</span><svg class="recent-project-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="recent-project-chats"${collapsed ? ' hidden' : ''}>${group.threads.map(renderRecentChat).join('')}${group.total > group.threads.length && group.cwd ? `<button type="button" class="recent-project-more" data-recent-project-all="${esc(group.cwd)}">See all ${group.total} chats</button>` : ''}</div></div>`;
  }).join('');
  if (nextHtml !== lastSidebarSessionsHtml) {
    lastSidebarSessionsHtml = nextHtml;
    host.innerHTML = nextHtml;
  }
}

function renderRecentChat(thread) {
  {
    const provider = threadProvider(thread);
    const isSelected = thread.id === state.selected && (state.currentView === 'chat' || state.currentView === 'sessions');
    const cleanTitle = cleanPaletteTitle(thread.title, 'Untitled chat');
    return `
      <button type="button" class="recent-item provider-${esc(provider)}${isSelected ? ' active' : ''}" data-session="${esc(thread.id)}" data-recent-chat="${esc(thread.id)}" data-provider="${esc(provider)}"${isSelected ? ' aria-current="page"' : ''} aria-label="${esc(cleanTitle)} · ${esc(providerLabel(provider))}">
        <span class="recent-provider-mark">${providerLogoMarkup(provider)}</span>
        <span class="recent-title">${esc(cleanTitle)}</span>
        <time class="${isActive(thread) ? 'is-working' : ''}" data-session-activity>${isActive(thread) ? activityMark + 'Working' : esc(threadAgeLabel(thread))}</time>
      </button>`;
  }
}

// "See all" opens Chat with its history filtered to that project's folder.
document.addEventListener('click', event => {
  const more = event.target.closest?.('[data-recent-project-all]');
  if (!more) return;
  const search = $('#chat-history-search');
  if (search) search.value = more.dataset.recentProjectAll;
  navigate('chat');
  setChatHistoryOpen(true);
  renderChatHistory();
});

document.addEventListener('click', event => {
  const head = event.target.closest?.('[data-recent-project]');
  if (!head) return;
  const key = head.dataset.recentProject;
  if (expandedRecentProjects.has(key)) expandedRecentProjects.delete(key); else expandedRecentProjects.add(key);
  const open = expandedRecentProjects.has(key);
  store.set(OPEN_PROJECTS_KEY, JSON.stringify([...expandedRecentProjects]));
  head.setAttribute('aria-expanded', String(open));
  head.parentElement.classList.toggle('is-collapsed', !open);
  head.nextElementSibling.hidden = !open;
});

// The main chat follows state.selected. When the Sessions page is docked
// beside the chat, it keeps its own selection, so a click there opens the
// session's details in the Sessions pane instead of switching the chat.
function sessionsBesideChat() {
  return state.currentView === 'chat' && Boolean(paneDock?.openPanes().some(pane => pane.kind === 'sessions'));
}
function sessionsId() {
  return sessionsBesideChat() ? (state.dockSessionId || '') : state.selected;
}

function selectSession(id) {
  const selectedThread = threadById(id);
  if (!selectedThread) return;
  state.sessionFocusExplicit = true;
  state.memberFocus = null;
  if (sessionsBesideChat()) {
    if (state.dockSessionId !== id) { state.activity = null; state.activityKey = ''; activityFailure = null; }
    state.dockSessionId = id;
    renderSessions();
    if (state.connected) loadActivity(id); else renderSessionDetail();
    return;
  }
  if (!visibleThreads().some(thread => thread.id === id)) {
    state.filter = 'sessions';
    state.sessionProvider = 'all';
    state.query = '';
    $('#session-search').value = '';
  }
  if (state.selected !== id) {
    state.activity = null;
    state.activityKey = '';
    activityFailure = null;
  }
  state.selected = id;
  state.chatDraft = false;
  if (selectedThread.cwd) rememberWorkingFolder(selectedThread.cwd);
  store.set('il-session', id);
  renderSessions();
  requestAnimationFrame(() => {
    const list = $('#session-list');
    const row = list?.querySelector(`[data-session="${CSS.escape(id)}"]`);
    scrollItemIntoComfortView(list, row);
  });
  renderStatusbar();
  renderProfile();
  if (state.connected) loadActivity(id);
  else renderSessionDetail();
}

function scrollItemIntoComfortView(list, item) {
  if (!list || !item || list.clientHeight <= 0) return;
  const listBox = list.getBoundingClientRect();
  const itemBox = item.getBoundingClientRect();
  const itemTop = list.scrollTop + itemBox.top - listBox.top;
  const preferredTop = Math.max(12, Math.min(list.clientHeight * .27, list.clientHeight - itemBox.height - 12));
  const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
  const nextTop = Math.max(0, Math.min(maxTop, itemTop - preferredTop));
  if (Math.abs(nextTop - list.scrollTop) > 2) list.scrollTo({ top: nextTop, behavior: 'smooth' });
}

function renderSessionDetail() {
  const selectedThread = threadById(sessionsId());
  // The selected chat is shared with Chat navigation and can outlive the
  // monitor's filtered work list. Never let that stale chat populate the
  // monitor detail pane unless it is actually part of the monitored set.
  const thread = state.currentView === 'sessions' && selectedThread &&
    !visibleThreads().some(item => item.id === selectedThread.id)
    ? null
    : selectedThread;
  const focus = $('#session-focus');
  const shouldShow = Boolean(thread && state.sessionFocusExplicit);
  if (focus) focus.hidden = !shouldShow;
  placeSessionFocus();
  if (!shouldShow) return;
  const dot = $('#detail-dot');
  const title = $('#detail-title');
    const sub = $('#detail-sub');

  if (!thread) {
    if (dot) dot.className = 'status-dot';
    if (title) title.textContent = 'Select a task';
    if (sub) sub.textContent = 'Choose a task to see its progress and recent actions.';
    writeActivityLabel($('#detail-state'), false, 'No activity');
    const metaDot = $('#meta-dot');
    if (metaDot) metaDot.className = 'status-dot sm';
    const host = $('#activity-text');
    if (host) host.innerHTML = `
      <div class="empty">
        <span class="icon-tile">${icon('activity')}</span>
    <strong>Choose a task to monitor</strong>
        <p>See its latest update, recent actions, and project folder here.</p>
      </div>`;
    return;
  }

  const member = state.memberFocus?.parentId === thread.id ? thread.teamMembers?.[state.memberFocus.index] : null;
  if (member) { renderMemberDetail(thread, member); return; }
  const on = isActive(thread);
  if (dot) dot.className = `status-dot${on ? ' active' : ''}`;
  if (title) title.textContent = sessionTitle(thread);
  // The folder's name reads at a glance; the full path is in the tooltip.
  if (sub) {
    const folderName = String(thread.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1);
    sub.textContent = [folderName || 'Project folder unavailable', providerLabel(threadProvider(thread))].join(' · ');
    sub.title = thread.cwd || '';
  }
  writeActivityLabel($('#detail-state'), on, on ? 'Working' : stoppedWorkLabel(thread) || (state.sessionStates[thread.id] === 'idle' ? 'Idle' : 'Awaiting activity'));
  const metaDot = $('#meta-dot');
  if (metaDot) metaDot.className = `status-dot sm${on ? ' active' : ''}`;

  if (state.activity?.id === thread.id) {
    renderActivity();
  } else if (state.connected) {
    if (activityFailure?.id === thread.id) renderActivityError(activityFailure.message);
    else if (!$('#activity-text .sk')) renderActivityLoading();
  } else {
    const host = $('#activity-text');
    if (host) host.innerHTML = `
      <div class="empty">
        <span class="icon-tile">${icon('link')}</span>
        <strong>Companion offline</strong>
        <p>Connect to read live activity for this session.</p>
        <button class="btn tiny" data-action="connect">Connect companion</button>
      </div>`;
  }
}

// One subagent of a team: its assignment, model, report and its own work,
// read from the subagent's thread when the provider recorded one.
const memberActivity = new Map();
function memberStatusLabel(member) {
  const status = String(member.state || '').toLowerCase();
  return !/not.?started/.test(status) && /work|start|run|progress/.test(status) ? 'Working' : /fail|error|attention/.test(status) ? 'Needs attention'
    : /complete|done/.test(status) ? 'Finished' : /report/.test(status) ? 'Reported' : 'Not started';
}
function renderMemberDetail(thread, member) {
  const status = memberStatusLabel(member);
  const working = status === 'Working';
  const dot = $('#detail-dot');
  if (dot) dot.className = `status-dot${working ? ' active' : ''}`;
  setText('#detail-title', member.name || 'Subagent');
  const model = member.actualModel || member.model;
  const effort = member.actualEffort || member.effort;
  setText('#detail-sub', [model ? compactModelLabel(model) : 'Model chosen by the lead', effort ? `${effort[0].toUpperCase()}${effort.slice(1)} reasoning` : '', `Team · ${teamGoal(thread.raw?.preview || thread.title) || cleanPaletteTitle(thread.title, 'Agent team')}`].filter(Boolean).join(' · '));
  writeActivityLabel($('#detail-state'), working, status);
  const host = $('#activity-text');
  if (!host) return;
  const id = member.agentThreadId;
  const cached = id ? memberActivity.get(id) : null;
  if (id && state.connected && (!cached || (working && Date.now() - cached.at > 4000)) && !cached?.loading) {
    memberActivity.set(id, { ...(cached || {}), loading: true, at: cached?.at || 0 });
    api(`/live?id=${encodeURIComponent(id)}`)
      .then(payload => memberActivity.set(id, { messages: normalizeMessages(payload), at: Date.now() }))
      .catch(error => memberActivity.set(id, { error: errorMessage(error, 'This subagent\'s activity could not be read.'), at: Date.now() }))
      .finally(() => { if (state.memberFocus?.parentId === thread.id) renderSessionDetail(); });
  }
  const messages = cached?.messages || [];
  const said = messages.filter(m => /^(assistant|agent|codex|claude)$/.test(m.role || '') && String(m.text || '').trim() && !m.command);
  const actions = messages.filter(m => m.command || m.role === 'tool' || /^(tool|tool_call|command|exec_command)$/i.test(m.outputType || ''));
  const blocks = [
    `<button type="button" class="clamp-toggle member-back" data-member-back="${esc(thread.id)}">← Back to team</button>`,
    `<section class="session-overview-block"><h3>Assignment</h3>${clampedText(member.task || 'No assignment was recorded.')}</section>`,
    `<section class="session-overview-block session-latest-update"><h3>Report</h3>${clampedText(String(member.report || '').trim() || (said.at(-1)?.text) || (working ? 'Working. The report appears here when this subagent sends one.' : 'No report was recorded.'), 360)}</section>`,
  ];
  if (!id) blocks.push('<p class="session-actions-empty">This subagent has not started its own thread yet, so there is no separate work log.</p>');
  else if (cached?.error) blocks.push(`<p class="session-actions-empty">${esc(cached.error)}</p>`);
  else if (!cached?.messages) blocks.push('<div class="activity-loading" role="status"><span class="status-dot active"></span><span>Loading this subagent\'s work…</span></div>');
  else {
    if (said.length > 1) blocks.push(`<h3 class="session-actions-heading">Updates <small>${said.length}</small></h3>` + said.slice(-6).map(m => `<div class="member-update">${clampedText(m.text, 200)}</div>`).join(''));
    blocks.push(actions.length
      ? `<h3 class="session-actions-heading">Work activity <small>${actions.length}</small></h3>` + actions.slice(-40).map(m => {
        const summary = m.command?.split(/\r?\n/, 1)[0].slice(0, 160) || String(m.text || 'Tool operation').slice(0, 160);
        const status = m.exitCode != null && Number(m.exitCode) !== 0 ? 'Failed' : m.status || 'Recorded';
        return `<details class="session-process" data-kind="${m.command ? 'terminal' : 'tools'}"><summary>${icon(m.command ? 'terminal' : 'tools')}<strong>${esc(summary)}</strong><span>${esc(status)}</span></summary><pre tabindex="0">${esc([m.command && '$ ' + m.command, m.output || (m.command ? '' : m.text), m.exitCode != null && 'Exit code ' + m.exitCode].filter(Boolean).join('\n') || 'No output was recorded for this event.')}</pre></details>`;
      }).join('')
      : '<p class="session-actions-empty">No tool or terminal activity was recorded for this subagent.</p>');
  }
  const markup = blocks.join('');
  if (host.dataset.memberKey !== markup) { host.innerHTML = markup; host.dataset.memberKey = markup; }
  state.activityKey = '';
}

function renderActivityLoading() {
  const host = $('#activity-text');
  if (host?.querySelector('.activity-loading')) return;
  if (host) host.innerHTML = '<div class="activity-loading" role="status"><span class="status-dot active"></span><span>Loading session activity…</span></div>';
}

const activityRequests = new Map();
let activityFailure = null;

function renderActivityError(message) {
  $('#activity-text').innerHTML = `<div class="empty">
    <span class="icon-tile amber">${icon('info')}</span>
    <strong>Activity unavailable</strong><p>${esc(message)}</p>
    <button class="btn tiny" data-action="refresh-activity">Try again</button>
  </div>`;
}

function updateSessionDots() {
  $$(':is(#session-list,#side-sessions) [data-session]').forEach(row => {
    const thread = threadById(row.dataset.session);
    if (!thread) return;
    const active = isActive(thread);
    const dot = row.querySelector('.status-dot');
    dot?.classList.toggle('active', active);
    writeActivityLabel(row.querySelector('[data-session-activity]'), active, active ? 'Working' : threadAgeLabel(thread));
  });
  updateSidebarWork();
}

// The Sessions view shows the selected thread's activity; companion chat
// events invalidate it. A change during a load reloads once more after it.
const activityReloads = new Set();
function activityChanged(threadId) {
  if (!threadId || state.currentView !== 'sessions' || state.selected !== threadId || document.hidden) return;
  const pending = activityRequests.get(threadId);
  if (!pending) { void loadActivity(threadId, true); return; }
  if (activityReloads.has(threadId)) return;
  activityReloads.add(threadId);
  Promise.resolve(pending).catch(() => {}).finally(() => {
    activityReloads.delete(threadId);
    void loadActivity(threadId, true);
  });
}

async function loadActivity(id, silent = false) {
  if (!state.connected || !id) return;
  if (activityRequests.has(id)) return activityRequests.get(id);
  if (!silent && sessionsId() === id && state.activity?.id !== id) {
    activityFailure = null;
    renderActivityLoading();
  }
  const request = refreshActivity(id).finally(() => activityRequests.delete(id));
  activityRequests.set(id, request);
  return request;
}

async function refreshActivity(id) {
  let timeout;
  try {
    const payload = await Promise.race([
      api(`/live?id=${encodeURIComponent(id)}`),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('Session history took too long to load.')), 8000); }),
    ]);
    if (sessionsId() !== id) return;
    activityFailure = null;

    const messages = normalizeMessages(payload);
    const observed = String(payload?.observedState || payload?.state || '').toLowerCase();
    const usage = payload?.usage || {};
    state.activity = {
      id,
      messages,
      usage,
      observedState: observed,
      observedAt: payload?.observedAt || payload?.updatedAt || null,
    };
    if (observed === 'idle' || payload?.source === 'companion events') state.sessionStates[id] = observed;
    state.lastSync = Date.now();
    const thread = threadById(id);
    updateSessionDots();
    renderActivity();
    updateStopControls();
    renderStatusbar();
    renderProfile();
    if (thread && !isActive(thread)) renderSessionDetail();
  } catch (err) {
    if (sessionsId() !== id) return;
    if (err.status === 401) { handleAuthError(); return; }
    if (state.activity?.id !== id) {
      activityFailure = { id, message: errorMessage(err, 'The session log could not be read.') };
      renderActivityError(activityFailure.message);
    }
  } finally { clearTimeout(timeout); }
}

function renderActivity() {
  const host = $('#activity-text');
  const thread = threadById(sessionsId());
  if (!host) return;
  if (!thread || !state.activity || state.activity.id !== thread.id) return;
  // A selected subagent shows its own work instead of the team lead's.
  if (state.memberFocus?.parentId === thread.id) return;
  delete host.dataset.memberKey;

  const messages = state.activity.messages.slice(-120);
  const shouldFollow = !state.activityKey.startsWith(thread.id)
    || host.scrollHeight - host.scrollTop - host.clientHeight <= 24;
  const sending = sessionDrafts.get(thread.id)?.pendingMessage;
  if (sending && !messages.some(message => message.id === sending.id)) messages.push(sending);
  const working = isActive(thread);
  const key = thread.id + working + JSON.stringify(messages);
  const selection = window.getSelection();
  if (state.activityKey.startsWith(thread.id) && selection && !selection.isCollapsed && host.contains(selection.anchorNode)) return;
  if (key !== state.activityKey) {
    const expanded = new Set([...host.querySelectorAll('details[open][data-process]')].map(el => el.dataset.process));
    const transcripts = new Map([...host.querySelectorAll('details[data-process][data-loaded="done"]')].map(el => [el.dataset.process, el.dataset.transcript]));

    const isUserMessage = message => /user|human/.test(message.role || '');
    const isOperationalMessage = message => {
      const role = message.role || '';
      const legacy = /^(?:command\s*execution|terminal command)\s+(started|completed|failed)$/i.test(message.text.trim());
      return role === 'instruction' || role === 'tool' || (role === 'system' && legacy)
        || Boolean(message.command || message.outputOffset != null)
        || /^(tool|tool_call|tool_output|function_call|command|activity|exec_command)$/i.test(message.outputType || '');
    };
    const firstTask = messages.find(isUserMessage)?.text || thread.title;
    const task = teamGoal(firstTask) ?? firstTask;
    const latestUpdate = messages.findLast(message => !isUserMessage(message) && !isOperationalMessage(message)
      && /^(assistant|agent|codex|claude)$/.test(message.role || '') && message.text.trim())?.text || '';
    const operations = messages.filter(isOperationalMessage);
    const taskBlock = `<section class="session-overview-block"><h3>${teamGoal(firstTask) != null ? 'Team goal' : 'Your task'}</h3>${clampedText(task || 'No task description was saved.')}</section>`;
    const updateBlock = `<section class="session-overview-block session-latest-update"><h3>Latest progress</h3>${latestUpdate ? clampedMarkdown(latestUpdate, 360) : clampedText(isActive(thread) ? 'The agent is working. Its next update will appear here.' : 'No progress update was saved for this task.')}</section>`;
    const actionsHeading = operations.length ? `<h3 class="session-actions-heading">Work activity <small>${operations.length}</small></h3>` : '';
    const actionsEmpty = operations.length ? '' : '<p class="session-actions-empty">No tool or terminal activity has been recorded for this task.</p>';
    if (!messages.length) {
      host.innerHTML = taskBlock + updateBlock + actionsHeading + actionsEmpty;
    } else {
      host.innerHTML = taskBlock + updateBlock + actionsHeading + actionsEmpty + operations.map(message => {
        const role = message.role || 'agent';
        const legacy = /^(?:command\s*execution|terminal command)\s+(started|completed|failed)$/i.exec(message.text.trim());
        const instruction = role === 'instruction';
        const terminal = Boolean(message.command || legacy || /terminal command/i.test(message.text));
        let status = instruction ? 'Loaded' : message.exitCode != null && Number(message.exitCode) !== 0 ? 'Failed' : message.status || legacy?.[1] || 'Recorded';
        if (!working && /^(started|running|in.?progress)$/i.test(status)) status = 'No completion recorded';
        const id = message.id || [role,message.at,message.text,messages.indexOf(message)].join(':');
        const output = readableToolOutput(message.output || (message.command ? '' : message.text)) || 'No output was recorded for this event.';
        const duration = processDuration(message);
        const summary = instruction ? 'Project instructions' : message.command?.split(/\r?\n/, 1)[0].slice(0, 180) || message.text || 'Tool operation';
        return `<details class="session-process${instruction ? ' session-instruction-output' : ''}" data-kind="${instruction ? 'instructions' : terminal ? 'terminal' : 'tools'}" data-process="${esc(id)}" data-status="${esc(status)}" ${expanded.has(id) ? 'open' : ''}><summary>${icon(instruction ? 'info' : terminal ? 'terminal' : 'tools')}<strong>${esc(summary)}</strong><span>${esc(status)}</span>${duration ? `<time class="process-duration">${esc(duration)}</time>` : ''}</summary><pre tabindex="0">${esc(instruction ? message.text : [message.command && '$ ' + message.command, message.outputOffset != null ? 'Loading recorded output…' : output,message.exitCode != null && 'Exit code ' + message.exitCode].filter(Boolean).join('\n'))}</pre></details>`;
      }).join('');
    }
    watchRecordedImages(host);
    for (const row of host.querySelectorAll('details[data-process]')) {
      const message = messages.find(item => item.id && item.id === row.dataset.process);
      if (message && !message.output) {
        row.dataset.source = thread.id + ':' + message.id;
        if (transcripts.has(message.id)) {
          row.dataset.loaded = 'done';
          row.dataset.transcript = transcripts.get(message.id);
          paintCode(row.querySelector('pre'), row.dataset.transcript);
        }
        row.ontoggle = () => loadRecordedOutput(row, thread.id, message);
        if (row.open) loadRecordedOutput(row, thread.id, message);
      }
      row.addEventListener('toggle', () => {
        if (row.open) paintCode(row.querySelector('pre'), row.querySelector('pre').textContent);
      });
      if (row.open) paintCode(row.querySelector('pre'), row.querySelector('pre').textContent);
    }
    state.activityKey = key;

    if (shouldFollow && transcriptCanScroll(host.parentElement)) {
      host.parentElement.scrollTop = host.parentElement.scrollHeight;
    }
  }

  const observed = state.activity.observedState;
  const on = isActive(thread);
  writeActivityLabel($('#detail-state'), on, on ? 'Working' : stoppedWorkLabel(thread) || (observed === 'idle' || thread.status === 'idle' ? 'Idle' : 'Recorded session'));
  const dot = $('#detail-dot');
  if (dot) dot.className = `status-dot${on ? ' active' : ''}`;
  const metaDot = $('#meta-dot');
  if (metaDot) metaDot.className = `status-dot sm${on ? ' active' : ''}`;
  if (state.currentView === 'sessions') restorePendingPageMemory('sessions');
}

async function sendFeedback(threadId, message, options = {}) {
  if (!state.connected) throw new ApiError('Companion offline', 0);
  if (!threadId) throw new ApiError('Choose a session first', 0);
  if (!message.trim() && !options.attachments?.length) throw new ApiError('Write some feedback first', 0);
  const provider = threadById(threadId)?.provider;
  const result = await api('/feedback', { method: 'POST', body: { threadId, message: message.trim(), ...(provider ? { provider } : {}), ...options } });
  state.lastSync = Date.now();
  return result;
}

async function submitSessionFeedback() {
  const input = $('#chat-input');
  const threadId = state.selected;
  const draft = mountedDraft;
  let text = input.value.trim();
  const files = [...attachedPaths];
  if (!threadId || !state.connected || draft.pending || (!text && !files.length)) return;
  const command = text.match(/^\/([a-z][a-z-]*)$/i);
  if (command) {
    const name = command[1].toLowerCase();
    if (name === 'skills' || name === 'skill') {
      input.value = '';
      autosizeTextarea(input);
      openSkills();
      return;
    }
    if (name === 'stop') {
      input.value = '';
      autosizeTextarea(input);
      await stopChat();
      return;
    }
  }

  text = extractLeadingSkillCommands(text, draftSkills(draft));
  if (text !== input.value.trim()) {
    input.value = text;
    autosizeTextarea(input);
    renderSkillChip();
  }
  if (!text && !files.length) { input.value = ''; autosizeTextarea(input); return; }

  const liveThread = threadById(threadId);
  const effort = chatEfforts[$('#chat-reasoning').valueAsNumber]?.value || undefined;
  const currentModel = composerModelId();
  const model = draft.model || (effort ? currentModel : undefined);
  const threadModel = liveThread?.raw?.model || liveThread?.raw?.modelId ||
    (state.chat?.threadId === threadId ? state.chat.model : '') || '';
  const providerChanged = Boolean(model && modelProviderFromId(model) !== threadProvider(liveThread));
  const modelChanged = Boolean(model && (threadModel
    ? threadModel.toLowerCase() !== model.toLowerCase()
    : draft.model));
  if (model && (providerChanged || modelChanged)) {
    const provider = modelProviderFromId(model);
    const accepted = await askProviderSwitch(modelChanged ? model : providerLabel(provider), liveThread?.title || 'this session');
    if (!accepted) return;
    const cwd = liveThread?.cwd || '';
    const filesToCarry = [...files];
    state.selectedModel = model;
    store.set('il-selected-model', model);
    directDraft.text = text;
    for (const path of filesToCarry) if (!directDraft.files.includes(path)) directDraft.files.push(path);
    if (!cwd) {
      openNewChatDialog({ cwd: '', requireFolder: true, draft: text, preserveFiles: true, model });
      return;
    }
    try {
      const intent = ++chatSelectionIntent;
      await api('/chat/new', { method: 'POST', body: { cwd, model } });
      if (intent !== chatSelectionIntent) return;
      chatRevision++;
      state.chat = { messages: [], threadId: null, cwd, model, provider, state: 'idle' };
      state.chatCwd = cwd;
      state.selected = '';
      state.chatDraft = true;
      store.set('il-chat-cwd', cwd);
      navigate('chat');
      renderChat();
      $('#chat-input')?.focus();
    } catch (error) {
      toast(errorMessage(error, 'Could not start a new chat'), 'err');
    }
    return;
  }

  // A running session still accepts messages; just send it.
  if (isActive(liveThread)) {
    if (files.length) { toast('Attachments can only go with the next message.', 'err'); return; }
    const activeSkills = draftSkills(draft);
    const skillPrefix = activeSkills.map(skill => `/${skill.name}`).join(' ');
    const activeText = skillPrefix ? `${skillPrefix}\n${text}` : text;
    draft.pending = true;
    input.value = '';
    autosizeTextarea(input);
    try {
      const turn = state.chat?.threadId === threadId ? state.chat : liveThread?.raw;
      await api('/chat',{method:'POST',body:{threadId,message:activeText,delivery:'steer',executionId:turn?.executionId,turnId:turn?.turnId}});
      recordSentMessage(activeText);
      activeSkills.splice(0, activeSkills.length);
      renderSkillChip();
      if (state.selected === threadId) await loadActivity(threadId, true);
    } catch (err) {
      input.value = [text, input.value].filter(Boolean).join('\n');
      autosizeTextarea(input);
      toast(err.message || 'Message was not sent', 'err');
    } finally {
      draft.pending = false;
      if (state.currentView === 'sessions') {
        mountComposer();
        if (state.selected === threadId) renderActivity();
      }
    }
    return;
  }
  const selectedSkills = draftSkills(draft);
  if (!selectedSkills.length) {
    const suggested = suggestSkill(text);
    if (suggested) {
      const accepted = await askSkillSuggestion(suggested, text);
      if (accepted == null || mountedDraft !== draft || input.value.trim() !== text || draft.pending) return;
      if (accepted) selectedSkills.push(suggested);
      else state.dismissedSkills.add(suggested.name);
    }
  }
  const selectedSkillSnapshot = selectedSkills.slice();
  const skills = selectedSkillSnapshot.map(skill => ({ name: skill.name, path: skill.path || null }));
  const skillCommands = skills.map(skill => `/${skill.name}`).join(' ');
  const sentText = skillCommands ? `${skillCommands}\n${text}` : text;
  draft.pending = true;
  const pendingMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    text: [sentText, ...files.map(path => basename(path))].filter(Boolean).join('\n'),
    attachments: [],
    skills,
    at: new Date().toISOString(),
  };
  draft.pendingMessage = pendingMessage;
  setText('#chat-error', '');
  input.value = '';
  autosizeTextarea(input);
  try {
    mountComposer();
    renderActivity();
    const result = await sendFeedback(threadId, sentText, { attachments: files, model, effort, skills, skill: skills[0], messageId: pendingMessage.id });
    recordSentMessage(sentText);
    if (selectedSkills === draftSkills(draft)) selectedSkills.splice(0, selectedSkills.length);
    if (mountedDraft === draft) renderSkillChip();
    for (const path of files) {
      const index = draft.files.indexOf(path);
      if (index >= 0) draft.files.splice(index, 1);
      attachmentFiles.delete(path);
      URL.revokeObjectURL(attachmentObjectUrls.get(path) || '');
      attachmentObjectUrls.delete(path);
    }
    if (mountedDraft === draft) renderAttachments();
    if (state.selected === threadId && state.currentView === 'sessions') await loadActivity(threadId, true);
  } catch (err) {
    const limited = recordUsageLimit(err, model || currentModel);
    if (mountedDraft === draft) {
      input.value = [text, input.value].filter(Boolean).join('\n');
      autosizeTextarea(input);
    } else draft.text = [text, draft.text].filter(Boolean).join('\n');
    if (err.status === 401) handleAuthError();
    else if (!limited && mountedDraft === draft) {
      setText('#chat-error', err.message || 'Message could not be sent');
      $('#chat-error').classList.add('error');
    }
  } finally {
    draft.pending = false;
    draft.pendingMessage = null;
    if (state.currentView === 'sessions') {
      mountComposer();
      if (state.selected === threadId) renderActivity();
    }
  }
}

function renderTargets() {
  const quick = $('#quick-target');
  const feedback = $('#feedback-target');
  const pairs = [
    [quick, 'No session selected', state.currentView === 'home' || Boolean(paneDock?.isDocked('home'))],
    [feedback, 'Choose a session', state.currentView === 'feedback' || Boolean(paneDock?.isDocked('feedback'))],
  ];
  for (const [select, placeholder, visible] of pairs) {
    if (!select || !visible) continue;
    const current = select.value;
    select.replaceChildren(new Option(placeholder, ''));
    for (const thread of state.threads) select.add(new Option(sessionTitle(thread), thread.id));
    if (current && state.threads.some(t => t.id === current)) select.value = current;
    // Home starts a new chat unless a session was chosen for it; the
    // feedback form follows the open session.
    else if (select === feedback && state.selected && state.threads.some(t => t.id === state.selected)) select.value = state.selected;
  }
  renderHomeComposer();
  upgradeSelects();
  for (const [select] of pairs) select?._syncCselect?.();
  renderFeedbackPage();
}

let openNewChatDialog = () => {};

function recentWorkingFolders() {
  try {
    const paths = JSON.parse(store.get('il-recent-working-folders', '[]'));
    return Array.isArray(paths) ? paths.filter(path => typeof path === 'string').map(cleanFolderPath) : [];
  } catch { return []; }
}

function rememberWorkingFolder(path) {
  const normalized = cleanFolderPath(path);
  if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(normalized) || isCompanionWorkingFolder(normalized)) return;
  const key = folderKey(normalized);
  const paths = [normalized, ...recentWorkingFolders().filter(item => folderKey(item) !== key)].slice(0, 6);
  store.set('il-recent-working-folders', JSON.stringify(paths));
}

// Recent project folders, newest first: remembered folders, then chats.
try { ['il-usage-details', 'il-collapsed-teams', 'il-recent-collapsed', 'il-chat-history-compact-open', 'il-browser-open'].forEach(key => localStorage.removeItem(key)); } catch {}

function recentFolderChoices(limit = 6) {
  const seen = new Set();
  const out = [];
  for (const path of [
    ...recentWorkingFolders(),
    state.chat?.cwd,
    state.chatCwd,
    ...state.threads.map(thread => thread.cwd || thread.raw?.workingDirectory || thread.raw?.working_directory || thread.raw?.directory),
  ]) {
    const value = typeof path === 'string' ? cleanFolderPath(path) : '';
    if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(value) || isCompanionWorkingFolder(value)) continue;
    const key = folderKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= limit) break;
  }
  return out;
}
let startChatInFolder = async () => {};
// Home composer: start a chat in a folder with this first message; true when
// the chat opened with the message in its composer.
let startChatWithDraft = async () => false;

function isCompanionWorkingFolder(path) {
  const companion = state.runtime.folder;
  if (!path || !companion) return false;
  return folderKey(path) === folderKey(companion);
}

/* Wire the workspace interactions once. This used to live inside
   renderTargets(), which re-registered every listener on each render. */
function wireTargets() {
  // --- New Chat Dialog & Working Directory Prompt ---
  const newChatDlg = $('#new-chat-dialog');
  const newChatInput = $('#new-chat-cwd-input');

  let composerDraft = '';
  let preserveComposerDraft = false;
  const normalizeFolderPath = value => String(value || '').replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase();
  async function chooseAndVerifyNewChatFolder(path) {
    if (!newChatInput || !path) return false;
    newChatInput.value = '';
    newChatInput.dataset.verified = 'false';
    $('#new-chat-error').hidden = false;
    setText('#new-chat-error', 'Checking the selected folder…');
    try {
      const result = await api('/folder/verify', {method:'POST',body:{path}});
      if (!result?.verified || !result.path) throw Error('The local service could not verify this folder. Choose it again.');
      newChatInput.value = result.path;
      newChatInput.dataset.verified = 'true';
      $('#new-chat-error').hidden = true;
      setText('#new-chat-error', '');
      return true;
    } catch (error) {
      newChatInput.value = '';
      newChatInput.dataset.verified = 'false';
      $('#new-chat-error').hidden = false;
      setText('#new-chat-error', errorMessage(error, 'Could not verify the selected folder.'));
      return false;
    }
  }
  const renderRecentFolders = () => {
    const host = $('#recent-working-folders');
    if (!host) return;
    const seen = new Set();
    const paths = [
      ...recentWorkingFolders(),
      state.chat?.cwd,
      state.chatCwd,
      ...state.threads.map(thread => thread.cwd || thread.raw?.workingDirectory || thread.raw?.working_directory || thread.raw?.directory),
    ].filter(path => {
      const value = typeof path === 'string' ? path.trim() : '';
      if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(value) || isCompanionWorkingFolder(value)) return false;
      const key = value.replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 6);
    host.replaceChildren(...paths.map(path => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dir-recent-pill';
      button.title = path;
      button.textContent = basename(path) || path;
      button.addEventListener('click', () => { void chooseAndVerifyNewChatFolder(path); });
      return button;
    }));
    host.hidden = !paths.length;
  };
  // New chat: an empty chat with the recent projects and a folder picker
  // in the middle; choosing one starts the chat there.
  openNewChatDialog = function(event) {
    const draft = event?.draft ?? (event?.type === 'compose-task' ? $('#quick-input').value.trim() : '');
    chatRevision++;
    state.chat = { messages: [], cwd: null, model: event?.model || state.selectedModel || null, state: 'idle' };
    state.selected = '';
    state.chatDraft = true;
    setText('#chat-active-cwd', 'Choose a working folder');
    navigate('chat');
    renderChat();
    if (draft) {
      $('#chat-input').value = draft;
      autosizeTextarea($('#chat-input'));
      if ($('#quick-input').value.trim() === draft) $('#quick-input').value = '';
    }
    $('#chat-input')?.focus();
  };
  startChatInFolder = async path => {
    composerDraft = $('#chat-input')?.value.trim() || '';
    preserveComposerDraft = Boolean(composerDraft);
    await executeNewChat(path, true);
  };
  startChatWithDraft = async (path, draft) => {
    composerDraft = draft;
    preserveComposerDraft = false;
    await executeNewChat(path, true);
    composerDraft = '';
    return state.currentView === 'chat' && state.chatDraft
      && normalizeFolderPath(state.chat?.cwd) === normalizeFolderPath(path)
      && $('#chat-input')?.value.trim() === draft;
  };
  const openFolderDialog = function(event) {
    composerDraft = event?.draft ?? (event?.type === 'compose-task' ? $('#quick-input').value.trim() : '');
    preserveComposerDraft = Boolean(event?.preserveFiles || event?.draft);
    if (newChatInput) {
      newChatInput.value = '';
      newChatInput.dataset.verified = 'false';
    }
    $('#new-chat-error').hidden = true;
    setText('#new-chat-error', '');
    renderRecentFolders();
    if (newChatDlg && !newChatDlg.open) {
      newChatDlg.showModal();
      setTimeout(() => newChatInput?.focus(), 40);
    }
  };

  
  $('#chat-change-cwd-btn')?.addEventListener('click', openNewChatDialog);
  $('#quick-input').addEventListener('compose-task', openNewChatDialog);
  $('#recent-new')?.addEventListener('click', openNewChatDialog);

  $('#new-chat-close')?.addEventListener('click', () => newChatDlg?.close());
  $('#new-chat-cancel')?.addEventListener('click', () => newChatDlg?.close());

  async function executeNewChat(cwd, explicitFolderContext = false) {
    const intent = ++chatSelectionIntent;
    let targetCwd = cwd || newChatInput?.value.trim() || '';
    const confirm = $('#new-chat-confirm');
    if (confirm.disabled || state.chatBusy) return;
    if (!targetCwd) {
      $('#new-chat-error').hidden = false;
      setText('#new-chat-error', 'Choose a working folder to start this chat.');
      newChatInput?.focus();
      return;
    }
    confirm.disabled = true;
    try {
      if (!explicitFolderContext && newChatInput?.dataset.verified !== 'true') throw Error('Select a folder with the folder picker before opening this chat.');
      if (!canUseCompanion()) throw Error('Connect the local service so it can verify this folder before opening the chat.');
      const verified = await api('/folder/verify', {method:'POST',body:{path:targetCwd}});
      if (intent !== chatSelectionIntent) return;
      if (!verified?.verified || !verified.path) throw Error('The selected folder could not be verified. Choose it again.');
      if (!explicitFolderContext && normalizeFolderPath(verified.path) !== normalizeFolderPath(targetCwd)) {
        newChatInput.value = '';
        newChatInput.dataset.verified = 'false';
        throw Error('The selected folder resolved to a different path. Choose the exact folder again.');
      }
      targetCwd = verified.path;
      await api('/chat/new', { method: 'POST', body: { cwd: targetCwd, model: state.selectedModel || null } });
      if (intent !== chatSelectionIntent) return;
    } catch (error) {
      if (newChatDlg?.open) {
        $('#new-chat-error').hidden = false;
        setText('#new-chat-error', errorMessage(error, 'Could not start the chat.'));
      } else toast(errorMessage(error, 'Could not start the chat.'), 'err');
      return;
    } finally {
      confirm.disabled = false;
    }
    chatRevision++;
    state.chat = { messages: [], cwd: targetCwd, model: state.selectedModel || null, state: 'idle' };
    state.chatCwd = targetCwd;
    state.selected = '';
    state.chatDraft = true;
    store.set('il-chat-cwd',targetCwd);
    rememberWorkingFolder(targetCwd);
    renderRecentFolders();
    if (!preserveComposerDraft) {
      directDraft.text = '';
      for (const path of directDraft.files) attachmentFiles.delete(path);
      directDraft.files.length = 0;
    }
    if (mountedDraft === directDraft) {
      $('#chat-input').value = '';
      autosizeTextarea($('#chat-input'));
      renderAttachments();
    }
    setText('#chat-active-cwd', targetCwd);
    if (newChatDlg.open) newChatDlg.close();
    navigate('chat');
    renderChat();
    if (composerDraft) {
      $('#chat-input').value = composerDraft;
      autosizeTextarea($('#chat-input'));
      if ($('#quick-input').value.trim() === composerDraft) $('#quick-input').value = '';
      composerDraft = '';
    }
    preserveComposerDraft = false;
    $('#chat-input')?.focus();
  }

  const sessionsWorkspace = $('#view-sessions .sessions-workspace');
  if (sessionsWorkspace && window.ResizeObserver) new ResizeObserver(() => placeSessionFocus()).observe(sessionsWorkspace);
  $('#session-list').addEventListener('click', event => {
    const button = event.target.closest('[data-folder-new-chat]');
    if (!button) return;
    composerDraft = '';
    preserveComposerDraft = false;
    void executeNewChat(button.dataset.folderNewChat, true);
  });
  $('#sessions-show-older')?.addEventListener('click', () => {
    showOlderSessions = !showOlderSessions;
    renderSessions();
  });

  $('#chat-new-btn')?.addEventListener('click', () => {
    openNewChatDialog();
  });
  $('#chat-service-pill')?.addEventListener('click', () => { void startRuntime(false); });
  $('#new-chat-confirm')?.addEventListener('click', () => {
    executeNewChat(newChatInput?.value.trim());
  });

  newChatInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      executeNewChat(newChatInput.value.trim());
    }
  });

  // Browse folders via companion or webkitdirectory
  // Browse folders natively via Tauri pick_folder (no browser upload prompt)
  const browseBtn = $('#new-chat-browse-btn');

  browseBtn?.addEventListener('click', async () => {
    try {
      browseBtn.disabled = true;
      browseBtn.textContent = 'Selecting…';
      if (isTauri) {
        const folder = await invoke('pick_folder', {
          title: 'Select working folder on your PC',
          start: null,
        });
        if (folder) await chooseAndVerifyNewChatFolder(folder);
      } else {
        const selected = await api('/pick-folder', { method: 'POST', body: {title:'Select working folder on your PC'} });
        if (selected?.path) await chooseAndVerifyNewChatFolder(selected.path);
      }
    } catch (err) {
      if (newChatInput) { newChatInput.value = ''; newChatInput.dataset.verified = 'false'; }
      $('#new-chat-error').hidden = false;
      setText('#new-chat-error', errorMessage(err, 'Could not open the folder picker. Choose a folder again.'));
    } finally {
      if (browseBtn) {
        browseBtn.disabled = false;
        browseBtn.innerHTML = `<svg class="ic"><use href="#i-folder"/></svg>Select folder…`;
      }
    }
  });

  // Source library directories folder pickers
  $$('[data-browse]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const type = btn.getAttribute('data-browse');
      const input = $(`#dir-input-${type}`);
      if (!input) return;
      try {
        btn.disabled = true;
        if (isTauri) {
          const folder = await invoke('pick_folder', {
            title: `Select local ${type} directory on PC`,
            start: input.value?.trim() || undefined,
          });
          if (folder) {
            input.value = folder;
            flashSuccess(btn, 'Folder chosen');
          }
        } else {
          const manual = prompt(`Enter ${type} folder path on PC:`, input.value || '');
          if (manual) input.value = manual.trim();
        }
      } catch (err) {
        toast('Folder selection error: ' + err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    });
  });

  $('#editor-copy-path')?.addEventListener('click', () => {
    const p = editingCapability?.path.replace(/^\\\\\?\\/, '');
    if (p) {
      navigator.clipboard?.writeText(p);
      flashSuccess($('#editor-copy-path'), 'Copied file path to clipboard');
    }
  });


  // One-click token generation & copy (browser preview only)
  $('#guide-generate-token-btn')?.addEventListener('click', e => {
    generateAndCopyToken(e.currentTarget);
  });
  $('#connect-auto-token-btn')?.addEventListener('click', e => {
    generateAndCopyToken(e.currentTarget);
  });
}

async function sendQuickTask() {
  const input = $('#quick-input');
  const button = $('#quick-send');
  const plan = homeSendPlan({ text: input?.value, targetId: $('#quick-target')?.value, folder: homeFolder(), connected: state.connected });
  if (plan.action === 'focus') { input?.focus(); return; }
  if (plan.action === 'connect') { toast('Starting the local service…', 'info'); startRuntime(false); return; }
  if (plan.action === 'choose-folder') { openNewChatDialog({ draft: plan.text }); return; }
  if (button?.getAttribute('aria-busy') === 'true') return;
  // The send button is an icon: busy shows as disabled plus aria-busy.
  if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  try {
    if (plan.action === 'new-chat') {
      if (await startChatWithDraft(plan.folder, plan.text)) {
        input.value = '';
        input.style.height = '';
        $('#chat-send')?.click();
      }
      return;
    }
    await sendFeedback(plan.threadId, plan.text);
    input.value = '';
    input.style.height = '';
    if (state.currentView === 'sessions' && state.selected === plan.threadId) await loadActivity(plan.threadId, true);
  } catch (err) {
    if (err.status === 401) handleAuthError();
    else toast(err.message || 'Could not send the task', 'err');
  } finally {
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

const FEEDBACK_HISTORY_KEY = 'il-feedback-history';
function feedbackHistory() {
  try { return JSON.parse(store.get(FEEDBACK_HISTORY_KEY, '[]')); }
  catch { return []; }
}

// Feedback page: the chosen session's live state and this device's recent notes.
function renderFeedbackPage() {
  const meta = $('#feedback-target-meta');
  if (meta) {
    const thread = threadById($('#feedback-target')?.value || '');
    let line = 'Choose the session that should get your note.';
    let dot = 'status-dot sm';
    if (!state.connected) line = 'The local service is offline. Queueing starts it.';
    else if (thread) {
      const working = isActive(thread);
      const folder = basename(thread.cwd || '');
      const age = thread.lastActivity || thread.created ? ` · last active ${threadAgeLabel(thread)}` : '';
      line = [working ? 'Working now' : `Idle${age}`, providerLabel(threadProvider(thread)), folder].filter(Boolean).join(' · ');
      if (working) dot += ' active';
    }
    const markup = `<span class="${dot}"></span><span>${esc(line)}</span>`;
    if (meta.innerHTML !== markup) meta.innerHTML = markup;
  }
  const list = $('#feedback-recent');
  if (!list) return;
  const items = feedbackItems(feedbackHistory());
  const markup = items.map(item => `<li><div><strong title="${esc(item.title)}">${esc(item.title)}</strong><small>${esc(item.meta)}</small></div><span class="feedback-recent-status"><i></i>${esc(item.status)}</span></li>`).join('');
  if (list.innerHTML !== markup) list.innerHTML = markup;
  const empty = $('#feedback-recent-empty');
  if (empty) empty.hidden = items.length > 0;
}

async function sendFeedbackForm() {
  const select = $('#feedback-target');
  const input = $('#feedback-message');
  const button = $('#feedback-send');
  const threadId = select?.value || state.selected;
  const text = input?.value.trim() || '';
  if (!threadId) { toast('Choose a session first', 'err'); return; }
  if (!text && !attachedPaths.length) { input?.focus(); return; }
  if (!state.connected) { toast('Starting the local service…', 'info'); startRuntime(false); return; }
  if (button) { button.disabled = true; button.textContent = 'Sending…'; }
  try {
    const result = await sendFeedback(threadId, text, { delivery: 'queue', messageId: crypto.randomUUID() });
    setText('#feedback-state', result?.detail || 'Sent.');
    store.set('il-feedback-sent', '1');
    const thread = threadById(threadId);
    store.set(FEEDBACK_HISTORY_KEY, JSON.stringify(recordFeedback(feedbackHistory(), { text, threadId, messageId: result.messageId, status: result.status === 'queued' ? 'Queued' : result.status || 'Unconfirmed', title: thread ? sessionTitle(thread) : '', at: Date.now() })));
    renderGuideSteps();
    input.value = '';
    renderFeedbackPage();
  } catch (err) {
    if (err.status === 401) handleAuthError();
    else setText('#feedback-state', err.message || 'The queue request could not be confirmed.');
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = `${icon('send')}Queue feedback`;
    }
  }
}

// Feedback has two flows (Figma v2 "Feedback"): a note to the Intelli-Link
// team, sent through the companion's feedback form, and a next step queued to
// one of your sessions.
const FEEDBACK_TYPES = { bug: 'Bug', idea: 'Idea', praise: 'Praise', other: 'Other' };
const productFeedback = { type: 'idea', draft: { files: [] }, configured: null, sending: false };

function setFeedbackMode(mode, focus = false) {
  const team = mode !== 'session';
  $('#product-feedback-form').hidden = !team;
  $('#feedback-form').hidden = team;
  $$('[data-feedback-mode]').forEach(button => {
    const on = (button.dataset.feedbackMode === 'team') === team;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  });
  setText('#feedback-sub', team ? 'Tell us what is working and what is not. We read every note.' : 'Queue a clear next step to a running session. The agent picks it up at its next turn.');
  store.set('il-feedback-mode', team ? 'team' : 'session');
  if (team) refreshProductFeedbackStatus();
  if (focus) (team ? $('#product-feedback-title') : $('#feedback-target'))?.focus();
}

function setProductFeedbackType(type, focus = false) {
  if (!FEEDBACK_TYPES[type]) return;
  productFeedback.type = type;
  $$('[data-feedback-type]').forEach(button => {
    const on = button.dataset.feedbackType === type;
    button.classList.toggle('active', on);
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
    if (on && focus) button.focus();
  });
}

function renderProductFeedbackFiles() {
  const box = $('#product-feedback-files');
  if (!box) return;
  box.querySelectorAll('.feedback-file').forEach(chip => chip.remove());
  const attach = $('#product-feedback-attach');
  for (const path of productFeedback.draft.files) {
    const name = basename(path);
    const chip = document.createElement('span');
    chip.className = 'feedback-file';
    chip.innerHTML = `${icon('file')}<span title="${esc(path)}">${esc(name)}</span><button type="button" class="feedback-file-remove" data-remove-file="${esc(path)}" aria-label="Remove ${esc(name)}">${icon('close')}</button>`;
    box.insertBefore(chip, attach);
  }
}

function updateProductFeedbackSend() {
  const button = $('#product-feedback-send');
  if (!button) return;
  const blocked = productFeedback.sending || productFeedback.configured === false;
  button.disabled = blocked;
  button.setAttribute('aria-disabled', String(blocked));
}

async function refreshProductFeedbackStatus() {
  if (!state.connected) {
    productFeedback.configured = null;
    setText('#product-feedback-state', 'The local service is offline. Sending starts it.');
    updateProductFeedbackSend();
    return;
  }
  try {
    const { configured } = await api('/product-feedback');
    productFeedback.configured = Boolean(configured);
    if (!productFeedback.sending) setText('#product-feedback-state', configured ? '' : 'Sending feedback is not set up in this build yet.');
  } catch (err) {
    productFeedback.configured = null;
    setText('#product-feedback-state', err.message || 'Could not check the feedback service.');
  }
  updateProductFeedbackSend();
}

function resetProductFeedback() {
  $('#product-feedback-title').value = '';
  $('#product-feedback-details').value = '';
  productFeedback.draft.files.splice(0);
  renderProductFeedbackFiles();
  setProductFeedbackType('idea');
}

async function sendProductFeedbackForm() {
  const title = $('#product-feedback-title');
  const details = $('#product-feedback-details');
  if (!title.value.trim()) { setText('#product-feedback-state', 'Add a title first.'); title.focus(); return; }
  if (!details.value.trim()) { setText('#product-feedback-state', 'Add some details first.'); details.focus(); return; }
  if (!state.connected) { toast('Starting the local service…', 'info'); startRuntime(false); return; }
  const button = $('#product-feedback-send');
  productFeedback.sending = true;
  updateProductFeedbackSend();
  button.innerHTML = `${icon('send')}Sending…`;
  setText('#product-feedback-state', '');
  try {
    await api('/product-feedback', { method: 'POST', body: {
      type: productFeedback.type,
      title: title.value.trim(),
      details: details.value.trim(),
      diagnostics: $('#product-feedback-diag')?.getAttribute('aria-checked') === 'true',
      attachments: [...productFeedback.draft.files],
    } });
    store.set('il-feedback-sent', '1');
    store.set(FEEDBACK_HISTORY_KEY, JSON.stringify(recordFeedback(feedbackHistory(), { text: title.value.trim(), title: FEEDBACK_TYPES[productFeedback.type], at: Date.now(), status: 'Sent' })));
    resetProductFeedback();
    setText('#product-feedback-state', 'Sent. Thank you.');
    renderGuideSteps();
    renderFeedbackPage();
  } catch (err) {
    if (err.status === 401) handleAuthError();
    else setText('#product-feedback-state', err.message || 'Your note could not be sent.');
  } finally {
    productFeedback.sending = false;
    button.innerHTML = `${icon('send')}Send feedback`;
    updateProductFeedbackSend();
  }
}

function wireProductFeedback() {
  $('#feedback-mode')?.addEventListener('click', event => {
    const button = event.target.closest('[data-feedback-mode]');
    if (button) setFeedbackMode(button.dataset.feedbackMode, true);
  });
  const types = $('#product-feedback-type');
  types?.addEventListener('click', event => {
    const button = event.target.closest('[data-feedback-type]');
    if (button) setProductFeedbackType(button.dataset.feedbackType);
  });
  // Radio group keys: arrows move and choose, as with native radios.
  types?.addEventListener('keydown', event => {
    const keys = Object.keys(FEEDBACK_TYPES);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    setProductFeedbackType(keys[(keys.indexOf(productFeedback.type) + step + keys.length) % keys.length], true);
  });
  $('#product-feedback-attach')?.addEventListener('click', () => composerFiles?.pick(productFeedback.draft, renderProductFeedbackFiles));
  $('#product-feedback-files')?.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-file]');
    if (!remove) return;
    const index = productFeedback.draft.files.indexOf(remove.dataset.removeFile);
    if (index >= 0) productFeedback.draft.files.splice(index, 1);
    renderProductFeedbackFiles();
    $('#product-feedback-attach')?.focus();
  });
  $('#product-feedback-diag')?.addEventListener('click', event => {
    const toggle = event.currentTarget;
    toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true'));
  });
  $('#product-feedback-cancel')?.addEventListener('click', () => { resetProductFeedback(); setText('#product-feedback-state', ''); });
  $('#product-feedback-form')?.addEventListener('submit', event => {
    event.preventDefault();
    sendProductFeedbackForm();
  });
  setFeedbackMode(store.get('il-feedback-mode', 'team'));
}

function handleAuthError() {
  const token = state.token;
  state.token = '';
  sessionStorage.removeItem('factory-token');
  state.threads = [];
  state.capabilities = [];
  state.activity = null;
  state.activityKey = '';
  state.selected = '';
  state.chat = null;
  state.chatKey = '';
  setConnection('offline');
  if (!isTauri) cancelReconnect();
  renderAll();
  if (isTauri) {
    toast('The private runtime restarted. Reconnecting…', 'err');
    scheduleReconnect();
  } else if (token) {
    if (usesLocalPreview() && state.autoreconnect) void startRuntime();
    else toast('Session token rejected. Reconnect from Settings.', 'err');
  }
}

/* ---------------- home ---------------- */

const CAP_META = {
  tool: { icon: 'tools', tone: 'teal', label: 'Tool' },
  plugin: { icon: 'link', tone: 'violet', label: 'Plugin' },
  skill: { icon: 'spark', tone: 'lime', label: 'Skill' },
};

function providerById(id) {
  return (state.providers || []).find(provider => provider.id === id) || null;
}

function codexAccountKnown() {
  const provider = providerById('codex');
  return state.connected && !state.providerError && Boolean(provider) && provider.accountKnown !== false;
}

function codexAccountStatusText() {
  return state.providerError || providerById('codex')?.accountKnown === false
    ? 'Account status unavailable' : 'Checking account…';
}

function claudeState() {
  return state.claude || providerById('claude') || state.codexAccount?.claude || null;
}

function modelProviderFromId(id) {
  const value = String(id || '').toLowerCase();
  if (value.startsWith('antigravity/')) return 'antigravity';
  if (value.startsWith('claude') || value.startsWith('anthropic/')) return 'claude';
  if (value.startsWith('opencode')) return 'opencode';
  return 'codex';
}

function allModels() {
  const map = new Map();
  const add = (model, fallbackProvider) => {
    if (!model?.id) return;
    const id = String(model.id);
    if (map.has(id)) return;
    map.set(id, {
      id,
      displayName: model.displayName || model.name || id,
      provider: model.provider || fallbackProvider || modelProviderFromId(id),
      addon: model.addon || null,
      isAgent: Boolean(model.isAgent || id.startsWith('opencode-agent/')),
      isFree: Boolean(model.isFree),
      needsApiKey: Boolean(model.needsApiKey),
      description: model.description || '',
      raw: model.raw || null,
      reasoning: (model.supportedReasoningEfforts || model.raw?.supportedReasoningEfforts || [])
        .map(option => typeof option === 'string' ? { reasoningEffort: option } : option)
        .filter(option => typeof option?.reasoningEffort === 'string' && option.reasoningEffort),
      defaultReasoning: model.defaultReasoningEffort || model.raw?.defaultReasoningEffort || '',
      contextWindow: model.contextWindow || model.raw?.context_window || model.raw?.contextWindow || 0,
    });
  };
  for (const model of state.codexAccount?.models || []) add(model);
  for (const provider of state.providers || []) {
    const fallback = provider.id === 'codex' ? 'codex' : provider.id;
    for (const model of provider.models || []) add(model, fallback);
  }
  return [...map.values()];
}

function reasoningMetadataForModel(model) {
  return { options: model?.reasoning || [], defaultReasoning: model?.defaultReasoning || '' };
}

function modelTag(model) {
  if (model?.provider === 'antigravity' || modelProviderFromId(model?.id) === 'antigravity') return { label: 'Antigravity', cls: 'tag-antigravity' };
  if (model?.isAgent || String(model?.id || '').startsWith('opencode-agent/')) return { label: 'OpenCode Agents', cls: 'tag-opencode-agent' };
  if (model?.provider === 'claude' || modelProviderFromId(model?.id) === 'claude') return { label: 'Claude', cls: 'tag-claude' };
  if (modelProviderFromId(model?.id) === 'opencode') return { label: 'OpenCode Models', cls: 'tag-opencode' };
  return { label: 'ChatGPT / Codex', cls: 'tag-chatgpt' };
}

function recentModels() {
  try {
    const raw = JSON.parse(store.get('il-recent-models', '[]'));
    return Array.isArray(raw) ? raw.filter(id => typeof id === 'string' && id) : [];
  } catch { return []; }
}

function rememberModel(id) {
  if (!id) return;
  const list = [id, ...recentModels().filter(item => item !== id)].slice(0, 6);
  store.set('il-recent-models', JSON.stringify(list));
}

function ensureSelectedModel() {
  const models = allModels().filter(model => !model.addon);
  if (!models.length) return null;
  if (!state.selectedModel) {
    const first = models.find(model => modelProviderFromId(model.id) === 'codex') || models[0];
    state.selectedModel = first.id;
    store.set('il-selected-model', state.selectedModel);
  }
  return models.find(model => model.id === state.selectedModel) || null;
}

// A model the companion says is out of usage right now (Codex: every model;
// Claude: per model, such as one that needs usage credits).
function modelOutOfUsage(provider, model) {
  return (state.usageBlocks || []).some(block => block.resetAt > Date.now() && block.provider === provider && (!block.model || block.key === provider || block.model === model));
}

function selectModel(id) {
  if (!id) return;
  state.selectedModel = id;
  store.set('il-selected-model', id);
  store.set(`il-model-${modelProviderFromId(id)}`, id);
  rememberModel(id);
  renderHome();
  renderHomeComposer();
  renderChatModelSelect();
  renderUsage();
  if (state.currentView === 'chat') renderChat();
}

function renderHome() {
  setText('#home-name', state.name);
  const date = new Date();
  setText('#home-date', date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase());

  const caps = allCapabilities();
  setText('#stat-sessions', String(state.threads.length));
  setText('#stat-tools', String(caps.length));
  setText('#stat-tools-sub', state.capabilities.length ? `${state.capabilities.length} discovered live` : `${caps.length} available`);
  setText('#stat-sync', state.lastSync ? clock(state.lastSync) : '—');
  setText('#p-sessions', String(state.threads.length));
  setText('#p-tools', String(caps.length));

  ensureSelectedModel();
  renderAgentCards();
  const loginCodeRow = $('#home-login-code-row');
  if (loginCodeRow) {
    const code = state.codexLogin?.userCode || '';
    loginCodeRow.hidden = !code;
    setText('#home-login-code', code);
  }
  const modelHost = $('#home-models');
  if (modelHost) {
    const models = allModels();
    $('#model-catalog').hidden = !models.length;
    setText('#model-catalog-title', `Browse all ${models.length} models`);
    const blockCtx = { providers: state.providers || [], usageBlocks: state.usageBlocks || [] };
    const rows = models.map(model => {
      const provider = providerById(model.provider);
      const connected = state.connected && Boolean(provider?.chatReady || provider?.connected ||
        (model.provider === 'codex' && state.codexAccount?.type));
      const blocked = connected ? providerBlocked(blockCtx, model.provider, model.id) : '';
      const selectable = connected && !model.addon && !blocked;
      const current = connected && !model.addon && model.id === state.selectedModel;
      const status = model.addon ? 'Add-on' : blocked || (current ? 'Selected' : connected ? 'Available' : 'Unavailable');
      const name = provider?.name || modelTag(model).label;
      return `<div class="model-row"><strong>${esc(model.displayName)}${modelBadgeMarkup(model)}</strong><span>${esc(name)}</span><span>${esc(status)}</span>${selectable ? `<button type="button" class="btn tiny" data-model-id="${esc(model.id)}" ${current ? 'disabled' : ''}>Use model</button>` : ''}</div>`;
    }).join('');
    if (modelHost.dataset.rows !== rows) {
      modelHost.innerHTML = rows;
      modelHost.dataset.rows = rows;
    }
  }
}

const busyProviderActions = new Map();

function providerQuotaWindows(providerId) {
  const formatReset = ms => {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime()) || d.getTime() <= Date.now()) return '';
    const sameDay = d.toDateString() === new Date().toDateString();
    const when = sameDay
      ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const left = limitCountdown(ms);
    return left ? `Resets ${when} · in ${left}` : `Resets ${when}`;
  };
  const out = [];
  if (providerId === 'codex') {
    const limits = state.rateLimits?.rateLimits || state.rateLimits;
    for (const key of ['primary', 'secondary']) {
      const item = limits?.[key];
      if (!item || (item.usedPercent ?? item.used_percent) == null) continue;
      const used = Math.max(0, Math.min(100, Math.round(Number(item.usedPercent ?? item.used_percent ?? 0))));
      const left = 100 - used;
      const mins = Number(item.windowDurationMins ?? item.window_minutes ?? 0);
      const label = mins >= 10_000 ? 'Weekly usage' : mins >= 60 ? `${Math.round(mins / 60)}-hour usage` : key === 'primary' ? '5-hour usage' : 'Weekly usage';
      const rawReset = Number(item.resetsAt ?? item.resets_at ?? 0);
      const resetsAt = rawReset > 1e12 ? rawReset : rawReset > 0 ? rawReset * 1000 : 0;
      const tone = used >= 100 ? 'err' : used >= 80 ? 'warn' : 'ok';
      out.push({ label, usedPercent: used, leftPercent: left, resetText: formatReset(resetsAt), tone });
    }
  } else if (providerId === 'claude') {
    const limits = accountsController?.getClaudeLimits?.() ?? accountsController?.claudeLimits?.();
    if (limits) {
      for (const [key, label] of [
        ['five_hour', '5-hour usage'],
        ['seven_day', 'Weekly usage'],
        ['seven_day_opus', 'Weekly Opus usage'],
        ['seven_day_sonnet', 'Weekly Sonnet usage'],
      ]) {
        const item = limits[key];
        if (!item) continue;
        const resetMs = item.resetsAt ? new Date(item.resetsAt).getTime() : 0;
        if (resetMs > 0 && resetMs <= Date.now()) continue;
        const limited = item.status === 'rejected';
        const percent = item.usedPercent == null ? NaN : Number(item.usedPercent);
        if (!Number.isFinite(percent) && !limited && !(resetMs > Date.now())) continue;
        const used = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : (limited ? 100 : 0);
        const left = 100 - used;
        const tone = used >= 100 || limited ? 'err' : used >= 80 ? 'warn' : 'ok';
        out.push({
          label,
          usedPercent: used,
          leftPercent: left,
          leftText: Number.isFinite(percent) || limited ? `${left}% left` : 'Within limit',
          resetText: formatReset(resetMs),
          tone,
        });
      }
    }
  }
  if (!out.length) {
    const block = (state.usageBlocks || []).find(b => b.provider === providerId && b.resetAt > Date.now() && (!b.model || b.key === providerId));
    if (block) {
      out.push({ label: 'Usage window', usedPercent: 100, leftPercent: 0, resetText: formatReset(block.resetAt), tone: 'err' });
    }
  }
  return out;
}

// Agent connections (Figma 25:1886): one card per coding agent.
function renderAgentCards() {
  const host = $('#agent-cards');
  if (!host) return;
  const empty = $('#agents-empty');
  const offline = !state.connected;
  const waiting = !offline && !state.providers.length;
  if (empty) {
    empty.hidden = !(offline || waiting || state.providerError);
    setText('#agents-empty-text', offline
      ? 'Start the local service to check which agents are installed.'
      : state.providerError ? `Agent status is unavailable: ${state.providerError}` : 'Checking installed agents…');
    const start = $('#agents-start');
    if (start) start.hidden = !offline;
  }
  if (offline || !state.providers.length) {
    host.replaceChildren();
    delete host.dataset.cards;
    return;
  }
  const selected = allModels().find(model => model.id === state.selectedModel);
  const accounts = accountsController?.accounts() || [];
  const order = ['codex', 'claude', 'opencode', 'antigravity'];
  const providers = [...state.providers].sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const exhaustedIds = new Set(
    providers
      .filter(p => providerQuotaWindows(p.id).some(q => q.usedPercent >= 100))
      .map(p => p.id),
  );
  syncConnectionMaps(providers, { exhaustedIds });
  const markup = providers.map(provider => {
    const activeAccount = accounts.find(account => account.provider === provider.id && account.active);
    const limits = providerQuotaWindows(provider.id);
    const card = agentCard(provider, {
      defaultModel: selected?.provider === provider.id ? selected.displayName : '',
      accountLabel: (provider.id === 'claude' || provider.id === 'antigravity') ? activeAccount?.label || '' : '',
      usage: usageSummary?.[provider.id]?.week || null,
      limits,
    });
    const quotas = card.limits?.length
      ? `<div class="agent-card-quotas">${card.limits.map(raw => {
        const q = formatCompactQuota(raw);
        return `<div class="agent-quota" data-tone="${q.tone}"><div class="agent-quota-head"><span class="agent-quota-label">${esc(q.shortLabel)}</span><span class="agent-quota-sep" aria-hidden="true">·</span><b>${esc(q.valueText)}</b>${q.resetText ? `<small class="agent-quota-reset" title="${esc(q.resetText)}">${esc(q.resetText)}</small>` : ''}</div><div class="agent-quota-bar"><i style="width:${q.usedPercent}%"></i></div></div>`;
      }).join('')}</div>`
      : '';
    const rows = card.rows.map(row => {
      if (row.label === 'Install') {
        return `<div class="agent-row-install"><dt>${esc(row.label)}</dt><dd><div class="inline-install-cmd"><code title="${esc(row.value)}">${esc(row.value)}</code><button type="button" class="inline-copy-btn" data-copy-inline="${esc(row.value)}" aria-label="Copy install command" title="Copy"><svg class="ic ic-copy" aria-hidden="true"><use href="#i-copy"/></svg><svg class="ic ic-check" aria-hidden="true"><use href="#i-check"/></svg></button></div></dd></div>`;
      }
      return `<div><dt>${esc(row.label)}</dt><dd title="${esc(row.value)}">${esc(row.value)}</dd></div>`;
    }).join('');
    // The first action is the card's button (primary when it is the next
    // step); the rest are quiet text buttons, as in the design.
    const actions = card.actions.map((action, index) => {
      const tone = index === 0 ? (action.primary ? ' primary' : '') : ' quiet';
      const busyLabel = !action.href ? busyProviderActions.get(action.action) : null;
      const busyAttrs = busyLabel ? ' disabled aria-busy="true"' : '';
      const busyClass = busyLabel ? ' is-loading' : '';
      const labelMarkup = busyLabel
        ? `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(busyLabel)}</span>`
        : esc(action.label);
      return action.href
        ? `<a class="btn${tone}" href="${esc(action.href)}" target="_blank" rel="noopener noreferrer">${esc(action.label)}</a>`
        : `<button type="button" class="btn${tone}${busyClass}" data-provider-action="${esc(action.action)}"${action.value ? ` data-value="${esc(action.value)}"` : ''}${busyAttrs}>${labelMarkup}</button>`;
    }).join('');
    return `<article class="agent-card" data-provider="${esc(card.id)}">
      <header class="agent-card-head">
        <span class="agent-card-logo">${providerLogoMarkup(card.id)}</span>
        <div class="agent-card-name"><strong>${esc(card.name)}</strong>${card.version ? `<small>${esc(card.version)}</small>` : ''}</div>
        <span class="agent-card-status" data-tone="${card.status.tone}"><i aria-hidden="true"></i>${esc(card.status.label)}</span>
      </header>
      <p class="agent-card-desc" title="${esc(card.description)}">${esc(card.description)}</p>
      ${quotas}
      ${rows ? `<dl class="agent-card-rows">${rows}</dl>` : ''}
      <div class="agent-card-actions">${actions}</div>
    </article>`;
  }).join('');
  if (host.dataset.cards !== markup) {
    host.innerHTML = markup;
    host.dataset.cards = markup;
  }
  if (!host.dataset.linked) {
    host.dataset.linked = '1';
    const map = $('#view-agents .ob-linkmap');
    const setHighlight = id => {
      if (!map) return;
      if (id) map.dataset.highlight = id;
      else delete map.dataset.highlight;
      for (const el of map.querySelectorAll('[data-rail], [data-agent-node]')) {
        const key = el.dataset.rail || el.dataset.agentNode;
        el.classList.toggle('is-highlighted', Boolean(id && key === id));
      }
      layoutConnectionBus(map);
    };
    host.addEventListener('pointerover', event => {
      const card = event.target.closest('.agent-card[data-provider]');
      if (card) setHighlight(card.dataset.provider);
    });
    host.addEventListener('pointerleave', () => setHighlight(''));
    map?.addEventListener('click', event => {
      const node = event.target.closest('[data-agent-node]');
      if (!node) return;
      const target = host.querySelector(`.agent-card[data-provider="${node.dataset.agentNode}"]`);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      target.classList.remove('is-spotlight');
      void target.offsetWidth;
      target.classList.add('is-spotlight');
      setTimeout(() => target.classList.remove('is-spotlight'), 1200);
    });
  }
}

/* ---------------- capabilities ---------------- */

function filteredCapabilities() {
  const q = state.toolQuery.trim().toLowerCase();
  return allCapabilities().filter(cap => {
    if (state.toolFilter !== 'all' && cap.type !== state.toolFilter) return false;
    if (q && !`${cap.name} ${cap.description} ${cap.source}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderCapabilities() {
  const all = allCapabilities();
  const shown = filteredCapabilities();
  const mattCount = all.filter(mattSkill).length;
  setText('#tool-matt', mattCount ? `Matt Pocock skills (${mattCount})` : 'Matt Pocock skills');
  $('#tool-matt').setAttribute('aria-pressed', String(state.toolQuery.trim().toLowerCase() === 'matt pocock'));
  setText('#tool-count', `${shown.length} ${shown.length === 1 ? 'item' : 'items'}`);
  setText('#stat-tools', String(all.length));
  setText('#p-tools', String(all.length));
  const toolGrid = $('#tool-grid');
  if (toolGrid && !toolGrid._wired) {
    toolGrid._wired = true;
    toolGrid.addEventListener('click', event => {
      const card = event.target.closest('[data-edit-cap]');
      if (!card) return;
      const id = card.dataset.editCap;
      const cap = allCapabilities().find(c => c.id === id);
      if (cap) openCapabilityEditor(cap);
    });
  }
  $$('#tool-filter .seg-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.filter === state.toolFilter));

  const grid = $('#tool-grid');
  if (grid) {
    if (!shown.length) {
      grid.innerHTML = `
        <div class="empty tool-empty">
          <span class="icon-tile">${icon('search')}</span>
          <strong>Nothing matches that filter</strong>
          <p>Try a different word or switch back to all capabilities.</p>
          <button class="btn tiny" data-action="clear-tools">Clear filters</button>
        </div>`;
    } else {
      grid.innerHTML = shown.map(cap => {
        const meta = CAP_META[cap.type] || CAP_META.tool;
        const live = !cap.builtin;
        const where = [meta.label, live ? cap.source : 'Built-in', cap.active ? '' : 'Idle'].filter(Boolean).join(' · ');
        return `
          <article class="tool-card${cap.active ? '' : ' off'}">
            <span class="tool-ic" aria-hidden="true">${icon(meta.icon)}</span>
            <div class="tool-copy"><div class="tool-name"><strong>${esc(cap.name)}</strong><small>${esc(where)}</small></div><p class="tool-desc" title="${esc(cap.description)}">${esc(cap.description)}</p></div>
            <button class="tool-edit" type="button" data-edit-cap="${esc(cap.id)}" aria-label="Edit ${esc(cap.name)}">Edit</button>
          </article>`;
      }).join('');
    }
  }
  if (typeof renderSettings === 'function') renderSettings();
}

/* ---------------- aggregate render ---------------- */

function renderAll() {
  renderSessions();
  renderHome();
  renderCapabilities();
  renderTargets();
  renderSettings();
  renderProfile();
  renderStatusbar();
  renderVoice();
  renderSkillChip();
  updateStopControls();
  updateClockLabels();
}

/* ---------------- chat ---------------- */

function chatMessages() {
  return normalizeMessages(state.chat);
}

function messagePresentation(message, isUser) {
  const explicitSkills = Array.isArray(message.skills) ? message.skills : [];
  const match = isUser && !explicitSkills.length
    ? /^((?:\/[\w.-]+(?:\s+|$))+)[\r\n]+([\s\S]*)$/.exec(message.text || '')
    : null;
  if (match) {
    const names = match[1].match(/\/([\w.-]+)/g) || [];
    const skills = names.map(token => skillByName(token.slice(1))).filter(Boolean);
    if (skills.length === names.length) return { text: match[2], skills };
  }
  return { text: message.text || '', skills: explicitSkills };
}

let chatFetchPending = false;
let chatRevision = 0;
let chatSelectionIntent = 0;
let attachedPaths = [];
const attachmentFiles = new Map();
let attachmentPreviewUrl;
let previewRevision = 0;
const attachmentObjectUrls = new Map();
const recordedImages = new Map();
const imageObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const button = entry.target;
    imageObserver.unobserve(button);
    recordedImage(button.dataset.recordedImage).then(source => {
      if (!button.isConnected) return;
      const scroller = button.closest('#chat-messages,#activity');
      const pinned = scroller && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 4;
      const image = document.createElement('img');
      image.src = source;
      image.alt = button.getAttribute('aria-label')?.replace(/^Preview\s+/i, '') || 'Attached image';
      image.width = 72;
      image.height = 54;
      image.loading = 'lazy';
      button.prepend(image);
      if (pinned) followTranscript(scroller);
    }).catch(() => {
      if (!button.isConnected) return;
      button.textContent = 'Image unavailable';
      button.classList.add('is-unavailable');
    });
  }
});

function recordedImage(reference) {
  if (!recordedImages.has(reference)) {
    const pending = api('/live/image?' + reference).then(({ image }) => {
      if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(image)) throw Error('Image unavailable.');
      return image;
    }).catch(error => { recordedImages.delete(reference); throw error; });
    recordedImages.set(reference, pending);
    if (recordedImages.size > 12) recordedImages.delete(recordedImages.keys().next().value);
  }
  return recordedImages.get(reference);
}

function watchRecordedImages(host) {
  host.querySelectorAll('[data-recorded-image]:not([data-watched])').forEach(button => {
    button.dataset.watched = 'true';
    imageObserver.observe(button);
  });
}

function recordedAttachmentMarkup(attachments, threadId = '') {
  if (!attachments.length) return '';
  return '<div class="message-attachments">' + attachments.map((attachment, index) => {
    const ref = ['opencode', 'local', 'claude'].includes(attachment.provider)
      ? new URLSearchParams({ provider: attachment.provider, id: attachment.threadId || threadId, messageId: attachment.messageId, index: attachment.index })
      : new URLSearchParams({ id: attachment.threadId || threadId, offset: attachment.offset, index: attachment.index });
    const label = attachment?.name || attachment?.filename || `Attached image ${index + 1}`;
    return `<button type="button" class="recorded-image" data-recorded-image="${esc(ref.toString())}" aria-label="Preview ${esc(label)}"></button>`;
  }).join('') + '</div>';
}

async function showAttachmentPreview(name, source, file = null) {
  const dialog = $('#attachment-preview');
  const revision = ++previewRevision;
  const image = $('#attachment-preview img');
  const text = $('#attachment-preview-text');
  const pdf = $('#attachment-preview-pdf');
  image.hidden = text.hidden = pdf.hidden = true;
  setText('#attachment-preview-title', name);
  if (!dialog.open) dialog.showModal();
  if (/\.(txt|md|csv)$/i.test(name) && file) {
    const content = await file.slice(0, 150_000).text();
    if (revision !== previewRevision) return;
    text.textContent = content + (file.size > 150_000 ? '\n…' : '');
    text.hidden = false;
  } else if (/\.pdf$/i.test(name) && file) {
    attachmentPreviewUrl = URL.createObjectURL(new Blob([file], { type: 'application/pdf' }));
    pdf.src = attachmentPreviewUrl;
    pdf.hidden = false;
  } else {
    attachmentPreviewUrl = file ? URL.createObjectURL(file) : null;
    image.src = attachmentPreviewUrl || source;
    image.hidden = false;
  }
}
let chatEfforts = [];
const directDraft = { text: '', files: attachedPaths };
const sessionDrafts = new Map();
let mountedDraft = directDraft;

function draftSkills(draft = mountedDraft) {
  if (draft === directDraft) return state.pendingSkills;
  draft.skills ||= [];
  return draft.skills;
}

function composerModelId() {
  if (mountedDraft === directDraft) {
    const live = state.chat;
    // Existing conversations use their own recorded model. The global picker
    // is only a preference for the next chat and must not relabel this one.
    if (live?.threadId) {
      const thread = threadById(live.threadId);
      const provider = live.provider || threadProvider(thread);
      const candidates = [live.model, thread?.raw?.model, thread?.raw?.modelId].filter(value => typeof value === 'string' && value);
      const models = allModels();
      return candidates.find(value => !provider
        || models.some(model => model.id === value && model.provider === provider)
        || modelProviderFromId(value) === provider) || '';
    }
    return state.selectedModel || live?.model || '';
  }
  const thread = threadById(state.selected);
  if (mountedDraft.model) return mountedDraft.model;
  if (state.chat?.threadId === state.selected) return state.chat.model || '';
  return thread?.raw?.model || thread?.raw?.modelId || '';
}

function chatEffortPreferenceKey(modelId = composerModelId()) {
  const threadId = mountedDraft === directDraft
    ? state.chat?.threadId
    : mountedDraft?.threadId || state.selected;
  return threadId
    ? 'il-effort-chat-' + encodeURIComponent(threadId)
    : 'il-effort-new-' + encodeURIComponent(modelId || 'default');
}

const LIMIT_WINDOW_MS = { five: 5 * 60 * 60 * 1000, weekly: 7 * 24 * 60 * 60 * 1000 };

function codexAccountIdentity() {
  const account = state.codexAccount || {};
  const provider = providerById('codex') || {};
  const identity = account.accountId || account.account_id || provider.accountId || account.email || provider.email;
  return typeof identity === 'string' ? identity.trim().toLowerCase() : '';
}

function limitKey(model) {
  const identity = codexAccountIdentity();
  return identity ? `il-limit-${encodeURIComponent(identity)}-${model || 'default'}` : '';
}

function limitDismissKey(model) {
  const identity = codexAccountIdentity();
  return identity ? `il-limit-dismissed-${encodeURIComponent(identity)}-${model || 'default'}` : '';
}

function parseLimitRecord(model) {
  const key = limitKey(model);
  if (!key) return null;
  const raw = store.get(key, '');
  if (!raw) return null;
  const provider = modelProviderFromId(model);
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.message) {
      if (provider !== 'codex') {
        parsed.resetAt = null;
        parsed.window = 'provider';
      }
      return parsed;
    }
  } catch { }
  return { message: String(raw), at: Date.now(), resetAt: null, window: 'unknown' };
}

// The rate-limit snapshot tells us which window is actually exhausted and when
// it resets. Prefer it over guessing from the error text.
function exhaustedRateWindow() {
  const limits = state.rateLimits?.rateLimits || state.rateLimits;
  if (!limits) return null;
  for (const key of ['primary', 'secondary']) {
    const item = limits[key];
    if (!item) continue;
    const used = Number(item.usedPercent ?? item.used_percent ?? 0);
    if (!(used >= 100)) continue;
    const minutes = Number(item.windowDurationMins ?? item.window_minutes ?? 0);
    const resetsAt = Number(item.resetsAt ?? item.resets_at) * 1000;
    return {
      window: minutes >= 10_000 ? 'weekly' : 'five',
      resetAt: Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt : null,
    };
  }
  return null;
}

function hasAvailableCodexUsage() {
  const limits = state.rateLimits?.rateLimits || state.rateLimits;
  if (!limits) return false;
  const known = ['primary', 'secondary']
    .map(key => limits[key])
    .filter(item => item && Number.isFinite(Number(item.usedPercent ?? item.used_percent)));
  return known.length > 0 && known.every(item => Number(item.usedPercent ?? item.used_percent) < 100);
}

function limitWindowFromMessage(message) {
  if (/weekly|this week|7[- ]day/i.test(message)) return 'weekly';
  if (/5[- ]?hour|5h\b|hourly/i.test(message)) return 'five';
  return 'unknown';
}

function limitCountdown(resetAt) {
  const ms = Number(resetAt) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const totalMinutes = Math.ceil(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function resolveModelNotice(model, providerOverride, { allowDismiss = false } = {}) {
  const provider = modelProviderFromId(model) || providerOverride || 'codex';
  const entry = allModels().find(item => item.id === model);
  const modelLabel = entry?.displayName?.replace(/^\[[^\]]+\]\s*/, '') || (model === 'default' ? `${providerLabel(provider)} model` : model);
  const isCodex = provider === 'codex';
  const accountActive = Boolean(state.codexAccount?.type || providerById('codex')?.connected);
  let record = isCodex && !accountActive ? null : parseLimitRecord(model);
  const detected = isCodex && accountActive ? exhaustedRateWindow() : null;
  // A cached 429 belongs to the account/model that produced it. Once the
  // current account reports available capacity, discard the stale notice.
  if (isCodex && hasAvailableCodexUsage()) {
    store.del(limitKey(model));
    record = null;
  }
  // The companion's own block (from a refused run or Codex's rate limits) is
  // the freshest source; it arrives through provider snapshot events.
  const serverBlock = (state.usageBlocks || []).find(block => block.resetAt > Date.now() && block.provider === provider && (!block.model || block.key === provider || block.model === model));
  if (!record && serverBlock) {
    record = { message: serverBlock.error, at: Date.now(), resetAt: serverBlock.resetAt, window: isCodex ? 'five' : 'provider', provider };
  }
  if (!record && detected) {
    record = {
      message: detected.window === 'weekly'
        ? 'Your weekly Codex allowance is used up.'
        : 'Your 5-hour Codex allowance is used up.',
      at: Date.now(),
      resetAt: detected.resetAt,
      window: detected.window,
      provider: 'codex',
    };
    store.set(limitKey(model), JSON.stringify(record));
  }
  const expired = Boolean(record?.resetAt && record.resetAt <= Date.now());
  if (expired) store.del(limitKey(model));
  const dismissKey = allowDismiss ? limitDismissKey(model) : '';
  const active = expired || (dismissKey && store.get(dismissKey, '') === 'true') ? null : record;
  if (active) {
    const isCodexRecord = active?.provider === 'codex' || (!active?.provider && isCodex);
    const countdown = isCodexRecord && active?.resetAt ? limitCountdown(active.resetAt) : '';
    const resetTime = countdown ? new Date(active.resetAt).toLocaleString([], {
      weekday: 'short', hour: 'numeric', minute: '2-digit',
    }) : '';
    const resetMessage = resetTime ? `Resets ${resetTime} (in ${countdown}).` : '';
    const shortReason = /credits/i.test(active?.message || '') ? 'needs usage credits' : 'usage limit reached';
    const resetShort = active?.resetAt && active.resetAt > Date.now()
      ? `resets ${new Date(active.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
    return {
      title: /credits/i.test(active?.message || '') ? 'Needs credits' : 'Out of usage',
      message: [`${modelLabel} ${shortReason}`, resetShort].filter(Boolean).join(' · '),
      tooltip: [active.message, resetMessage].filter(Boolean).join(' '),
    };
  }
  if (state.connected && state.providers?.length && model !== 'default') {
    const reason = providerBlocked({ providers: state.providers, usageBlocks: state.usageBlocks || [] }, provider, model);
    if (reason) {
      const info = providerById(provider);
      return {
        title: 'Unavailable',
        message: `${modelLabel} is ${reason}. Switch models to continue.`,
        tooltip: info?.detail || '',
      };
    }
  }
  return null;
}

function renderLimitNotice() {
  const chatBound = state.currentView === 'chat' && Boolean(state.chat?.threadId);
  const selectedChatModel = composerModelId();
  const chatModel = selectedChatModel || (!chatBound ? state.selectedModel : '') || 'default';
  const chatState = resolveModelNotice(chatModel, chatBound ? state.chat?.provider : null, { allowDismiss: true });

  const notice = $('#chat-limit-notice');
  if (notice) notice.hidden = !chatState;
  setText('#chat-limit-notice-title', chatState?.title || 'Out of usage');
  setText('#chat-limit-message', chatState?.message || '');
  const limitMessage = $('#chat-limit-message');
  if (limitMessage) limitMessage.title = chatState?.tooltip || '';

  const homeModel = state.selectedModel || 'default';
  const homeState = homeModel !== 'default' ? resolveModelNotice(homeModel, null, { allowDismiss: false }) : null;
  const homeNotice = $('#home-limit-notice');
  if (homeNotice) homeNotice.hidden = !homeState;
  setText('#home-limit-title', homeState?.title || 'Out of usage');
  setText('#home-limit-message', homeState?.message || '');
  const homeMessage = $('#home-limit-message');
  if (homeMessage) homeMessage.title = homeState?.tooltip || '';

  /* Banner removed — usage info is already in the composer notice */
  const banner = $('#chat-limit-banner');
  if (banner) banner.hidden = true;
}

function recordUsageLimit(error, model) {
  const message = typeof error === 'string' ? error : error?.message;
  if (!message || !(error?.status === 429 || /(?:rate|usage)[ _-]*limit|quota|too many requests|out of.*(?:messages|tokens|credits)|requires (?:usage )?credits/i.test(message))) return false;
  const key = limitKey(model);
  const dismissKey = limitDismissKey(model);
  if (!key) return false;
  if (dismissKey) store.del(dismissKey);
  const provider = modelProviderFromId(model);
  const isCodex = provider === 'codex';
  const previous = parseLimitRecord(model);
  const detected = isCodex ? exhaustedRateWindow() : null;
  const window = detected?.window || (isCodex ? limitWindowFromMessage(message) : null) || previous?.window || 'provider';
  const fallback = isCodex ? (LIMIT_WINDOW_MS[window] || LIMIT_WINDOW_MS.five) : null;
  const keepPrevious = previous?.resetAt && previous.resetAt > Date.now() && previous.window === window;
  const resetAt = detected?.resetAt || (keepPrevious ? previous.resetAt : null) || (fallback ? Date.now() + fallback : null);
  store.set(key, JSON.stringify({ message, at: Date.now(), resetAt: isCodex ? resetAt : null, window, provider }));
  renderLimitNotice();
  const blockReset = (isCodex ? resetAt : null) || (Date.now() + 30 * 60 * 1000);
  const nextBlock = {
    key: provider === 'claude' && /credits/i.test(message) ? `claude:${model || 'default'}` : provider,
    provider,
    model: provider === 'claude' && /credits/i.test(message) ? model || null : null,
    resetAt: blockReset,
    error: message,
  };
  state.usageBlocks = [...(state.usageBlocks || []).filter(item => item.key !== nextBlock.key), nextBlock];
  announceProviderAlerts();
  return true;
}

function mountComposer() {
  if (state.currentView !== 'chat') return;
  const draft = directDraft;
  const form = $('#chat-form');
  const input = $('#chat-input');
  const slot = $('#direct-composer-slot');
  const moved = form.parentElement !== slot;
  if (moved || mountedDraft !== draft) closeSlashMenu();
  // Mount first: measuring a textarea that still lives in the hidden view
  // collapses its width and makes the height jump when it lands in the slot.
  if (moved) slot.append(form);
  if (mountedDraft !== draft) {
    mountedDraft.text = input.value;
    mountedDraft = draft;
    attachedPaths = draft.files;
    input.value = draft.text;
    autosizeTextarea(input);
    renderAttachments();
    setText('#chat-error', '');
  } else if (moved) autosizeTextarea(input);
  input.disabled = false;
  $('#chat-screen').disabled = input.disabled;
  $('#chat-attach').disabled = input.disabled;
  if ($('#chat-plus')) $('#chat-plus').disabled = input.disabled;
  if ($('#chat-mic')) $('#chat-mic').disabled = input.disabled;
  // Figma v2: an ongoing chat asks for a reply; a new one for a first message.
  input.placeholder = state.chat?.messages?.length ? 'Reply…' : 'Message your agent…';
  renderSkillChip();
  renderChatModelSelect();
  updateStopControls();
}

function syncChatEffort() {
  const slider = $('#chat-reasoning');
  const option = chatEfforts[slider.valueAsNumber];
  const label = slider.dataset.recorded || option?.label || '';
  setText('#chat-reasoning-value', label);
  setText('#chat-model-effort', slider.closest('.chat-reasoning-control')?.hidden ? '' : label);
  slider.setAttribute('aria-valuetext', slider.dataset.recorded || option?.accessibleLabel || label);
  const control = slider.closest('.chat-reasoning-control');
  control.dataset.effort = option?.value || '';
  for (const [index, stop] of [...control.querySelectorAll('.reasoning-stops span')].entries()) {
    stop.classList.toggle('active', index <= slider.valueAsNumber);
  }
  for (const chip of control.querySelectorAll('.effort-chip')) {
    const on = !slider.dataset.recorded && Number(chip.dataset.index) === slider.valueAsNumber;
    chip.classList.toggle('active', on);
    chip.setAttribute('aria-checked', String(on));
  }
  slider.style.setProperty('--effort-fill', Number(slider.max) ? (slider.valueAsNumber / Number(slider.max) * 100) + '%' : '0%');
}

function renderAttachments() {
  const list = $('#chat-files');
  list.replaceChildren(...attachedPaths.map(path => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn tiny attachment-remove';
    const name = path.split(/[\\/]/).pop();
    const item = document.createElement('div');
    item.className = 'attachment-item';
    const file = attachmentFiles.get(path);
    const title = document.createElement(file ? 'button' : 'span');
    title.className = 'attachment-name';
    title.textContent = name;
    if (file) {
      title.type = 'button';
      title.setAttribute('aria-label', 'Preview ' + name);
      title.onclick = () => showAttachmentPreview(name, '', file).catch(error => toast(errorMessage(error), 'err'));
    }
    button.textContent = '×';
    button.setAttribute('aria-label', 'Remove ' + name);
    button.onclick = () => {
      const index = attachedPaths.indexOf(path);
      if (index >= 0) attachedPaths.splice(index, 1);
      attachmentFiles.delete(path);
      URL.revokeObjectURL(attachmentObjectUrls.get(path) || '');
      attachmentObjectUrls.delete(path);
      renderAttachments();
      $('#chat-attach').focus();
    };
    if (file?.type?.startsWith('image/')) {
      if (!attachmentObjectUrls.has(path)) attachmentObjectUrls.set(path, URL.createObjectURL(file));
      const preview = document.createElement('img');
      preview.className = 'attachment-thumbnail';
      preview.src = attachmentObjectUrls.get(path);
      preview.alt = name;
      item.append(preview);
    }
    item.append(title, button);
    return item;
  }));
}

function terminalText(item) {
  return [item.command && '$ ' + item.command, item.output,
    item.exitCode != null && 'Exit code ' + item.exitCode].filter(Boolean).join('\n\n');
}

function updateChatText(element, text) {
  const current = element.textContent;
  if (text === current) return false;
  if (element.firstChild?.nodeType === Node.TEXT_NODE && text.startsWith(current)) {
    element.firstChild.appendData(text.slice(current.length));
  } else {
    element.textContent = text;
  }
  return true;
}

const codeTokens = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)(\s*:)?|(\/\/[^\n]*|# [^\n]*)|\b(0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b|\b(import|export|from|const|let|var|function|return|async|await|if|else|for|while|new|throw|try|catch|class|true|false|null|undefined)\b/gi;

function paintCode(element, text, diff = false) {
  if (element.codeSource === text) return false;
  if (element.isConnected) {
    const selection = window.getSelection();
    if (selection?.anchorNode && element.contains(selection.anchorNode) && !selection.isCollapsed) return false;
  }
  element.codeSource = text;
  element.classList.add('syntax-code');
  if (text.length > 32000) {
    element.textContent = text;
    return true;
  }
  const fragment = document.createDocumentFragment();
  function appendTokens(parent, line) {
    let cursor = 0;
    for (const match of line.matchAll(codeTokens)) {
      parent.append(line.slice(cursor, match.index));
      const token = document.createElement('span');
      token.className = 'syntax-' + (match[2] ? 'key' : match[1] ? 'string' : match[3] ? 'comment' : match[4] ? 'number' : 'keyword');
      token.textContent = match[1] || match[0];
      parent.append(token);
      if (match[2]) parent.append(match[2]);
      cursor = match.index + match[0].length;
    }
    parent.append(line.slice(cursor));
  }
  if (diff || /^(?:diff --git |@@ |\*\*\* (?:Begin Patch|Update File:|Add File:|Delete File:))/m.test(text)) {
    const lines = text.split('\n');
    for (const [index, line] of lines.entries()) {
      const row = document.createElement('span');
      row.className = line.startsWith('+++') || line.startsWith('---') || /^(?:@@|diff |\*\*\*)/.test(line)
        ? 'syntax-hunk' : line.startsWith('+') ? 'syntax-add' : line.startsWith('-') ? 'syntax-remove' : '';
      appendTokens(row, line);
      fragment.append(row);
      if (index < lines.length - 1) fragment.append('\n');
    }
  } else appendTokens(fragment, text);
  element.replaceChildren(fragment);
  return true;
}

function renderMessage(bubble, outputs, text, includeOutputs) {
  let questionAnswer = null;
  try {
    const payload = JSON.parse(text.trim());
    const item = Array.isArray(payload) ? payload.find(value => value && typeof value === 'object' && value.question && value.answer)
      : payload && typeof payload === 'object' ? payload : null;
    if (item && typeof item.question === 'string' && typeof item.answer === 'string'
      && (item.request_user_input_async || item.questionItemId || item.call)) questionAnswer = item;
  } catch {}
  if (questionAnswer) {
    bubble.classList.add('agent-question-answer');
    const question = document.createElement('p');
    question.className = 'question-answer-question';
    question.textContent = questionAnswer.question;
    const answerLabel = document.createElement('strong');
    answerLabel.className = 'question-answer-label';
    answerLabel.textContent = 'Your answer';
    const answer = document.createElement('p');
    answer.className = 'question-answer-response';
    answer.textContent = questionAnswer.answer;
    bubble.replaceChildren(question, answerLabel, answer);
    bubble.hidden = false;
    outputs.replaceChildren();
    return;
  }
  bubble.classList.remove('agent-question-answer');
  const { body: displayText, citations } = splitMemoryCitations(text);
  const raw = document.createElement('template');
  raw.innerHTML = marked.parse(displayText, { breaks: true });
  const localPaths = new Map();
  for (const link of raw.content.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href') || '';
    let path = /^file:\/\/\/[a-z]:\//i.test(href) ? href.slice(8) : href;
    try { path = decodeURIComponent(path); } catch { continue; }
    const isAbsLocal = /^[a-z]:[\\/]/i.test(path);
    const isRelDoc = !isAbsLocal && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith('#') && !path.startsWith('//') && !path.includes('..') && isReadableDocPath(path);
    if (!isAbsLocal && !isRelDoc) continue;
    const marker = 'https://intelli-link.invalid/local-file/' + crypto.randomUUID();
    localPaths.set(marker, path);
    link.setAttribute('href', marker);
  }
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(raw.innerHTML, {
    ALLOWED_TAGS: ['p','br','a','strong','em','del','code','pre','blockquote','ul','ol','li','h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','th','td','hr'],
    ALLOWED_ATTR: ['href','title','start','class'],
  });
  const diffBlocks = new Set([...template.content.querySelectorAll('pre code.language-diff')]);
  template.content.querySelectorAll('[class]').forEach(element => element.removeAttribute('class'));
  for (const table of template.content.querySelectorAll('table')) {
    const scroll = document.createElement('div');
    scroll.className = 'message-table-scroll';
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Scrollable table');
    scroll.setAttribute('tabindex', '0');
    table.parentNode.insertBefore(scroll, table);
    scroll.append(table);
    // Short cells (prices, dates, labels) stay on one line.
    for (const cell of table.querySelectorAll('th, td')) if (cell.textContent.trim().length <= 24) cell.className = 'is-short';
  }
  for (const code of template.content.querySelectorAll('pre code')) paintCode(code, code.textContent, diffBlocks.has(code));
  const FILE_REF_PATTERN = /^(?:[\w.@/-]+[\\/])?[\w.-]+\.(?:[cm]?js|tsx?|css|html|json|md|markdown|txt|docx|rs|py|toml|ya?ml|sh|ps1|sql|svg|png|jpe?g|webp|gif|pdf)(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?$/i;
  for (const inlineCode of template.content.querySelectorAll(':not(pre) > code')) {
    const refText = (inlineCode.textContent || '').trim();
    if (FILE_REF_PATTERN.test(refText)) {
      inlineCode.classList.add('file-ref');
      if (isReadableDocPath(refText)) {
        inlineCode.dataset.docRef = refText;
        inlineCode.title = 'Open in reader';
        inlineCode.style.cursor = 'pointer';
      }
    }
  }
  const cards = new Map();
  for (const link of template.content.querySelectorAll('a')) {
    const localPath = localPaths.get(link.getAttribute('href'));
    if (localPath) {
      const readable = isReadableDocPath(localPath);
      link.href = '#';
      link.dataset.localPath = localPath;
      link.title = readable ? 'Open in reader' : 'Show in File Explorer';
      const paragraph = link.parentElement;
      const standalone = paragraph?.tagName === 'P' && paragraph.textContent.trim() === link.textContent.trim();
      if (includeOutputs && standalone) {
        const card = link.cloneNode();
        card.className = 'message-output';
        const title = document.createElement('strong');
        title.textContent = link.textContent;
        const address = document.createElement('small');
        address.textContent = localPath;
        const action = document.createElement('span');
        action.textContent = readable ? 'Open' : 'Show in Explorer';
        card.append(title, address, action);
        cards.set(localPath, card);
        paragraph.remove();
      }
      continue;
    }
    let url;
    try { url = new URL(link.getAttribute('href')); } catch {}
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      link.replaceWith(document.createTextNode(link.textContent));
      continue;
    }
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const preview = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const paragraph = link.parentElement;
    const standalone = paragraph?.tagName === 'P' && paragraph.textContent.trim() === link.textContent.trim();
    if (!includeOutputs || (!preview && !standalone)) continue;
    if (!cards.has(url.href)) {
      const card = link.cloneNode();
      card.className = 'message-output';
      const title = document.createElement('strong');
      title.textContent = link.textContent === url.href ? (preview ? 'Web preview' : url.host) : link.textContent;
      const address = document.createElement('small');
      address.textContent = url.host + (url.pathname === '/' ? '' : url.pathname);
      const action = document.createElement('span');
      action.textContent = 'Open';
      card.append(title, address, action);
      cards.set(url.href, card);
    }
    if (standalone) paragraph.remove();
  }
  if (citations.length) template.content.append(memorySourcesElement(citations));
  keepFlagsTogether(template.content);
  bubble.replaceChildren(template.content);
  bubble.hidden = !bubble.textContent.trim() && !bubble.querySelector('hr');
  outputs.replaceChildren(...cards.values());
}

// The memory notes a reply drew on, as one quiet line under it.
function memorySourcesElement(citations) {
  const footer = document.createElement('p');
  footer.className = 'memory-sources';
  const label = document.createElement('span');
  label.className = 'memory-sources-label';
  label.textContent = 'From memory';
  footer.append(label);
  for (const { file, lines, note } of citations) {
    const item = document.createElement('span');
    item.className = 'memory-source';
    item.textContent = `${file}${lines ? ` · lines ${lines.replace('-', '–')}` : ''}`;
    if (note) {
      const detail = document.createElement('small');
      detail.textContent = note;
      item.append(detail);
    }
    footer.append(item);
  }
  return footer;
}

// Dictation into a composer through Windows speech recognition in the
const dictationListeners = new Set();
// companion: the main chat's and each docked chat's mic button.
function wireDictation(micButton, input, form) {
  let dictating = false;
  let dictationRequestPending = false;
  let dictationUpdateQueued = false;
  function insertDictation(text) {
    if (!input || !text) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const before = input.value.slice(0, start);
    const spacer = before && !/\s$/.test(before) ? ' ' : '';
    input.setRangeText(spacer + text, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    autosizeTextarea(input);
  }
  function setDictating(on, label) {
    micButton?.classList.toggle('is-recording', on);
    micButton?.setAttribute('aria-pressed', String(on));
    micButton?.setAttribute('aria-label', on ? 'Stop dictation' : 'Dictate a message');
    if (micButton) micButton.title = label || (on ? 'Listening… click to stop' : 'Dictate');
  }
  async function stopDictation() {
    if (!dictating) return;
    dictating = false;
    dictationListeners.delete(onDictationAvailable);
    setDictating(false);
    try { insertDictation((await api('/voice/dictate/stop', { method: 'POST', body: {} })).text); } catch { /* already stopped */ }
  }
  async function onDictationAvailable() {
    if (!dictating) return;
    if (dictationRequestPending) { dictationUpdateQueued = true; return; }
    dictationRequestPending = true;
    try {
      const status = await api('/voice/dictate');
      insertDictation(status.text);
      if (status.ready) setDictating(true);
      if (status.error) { toast(status.error, 'err'); await stopDictation(); }
      else if (!status.listening) await stopDictation();
    } catch (error) { toast(errorMessage(error, 'Dictation stopped.'), 'err'); await stopDictation(); }
    finally {
      dictationRequestPending = false;
      if (dictationUpdateQueued && dictating) {
        dictationUpdateQueued = false;
        void onDictationAvailable();
      }
    }
  }
  micButton?.addEventListener('click', async () => {
    if (dictating) { await stopDictation(); return; }
    if (!state.connected) { toast('Start the local service to use dictation.', 'info'); return; }
    try {
      await api('/voice/dictate/start', { method: 'POST', body: {} });
      store.set('il-voice-ready', '1');
      setDictating(true, 'Starting microphone…');
      input?.focus();
      dictating = true;
      dictationListeners.add(onDictationAvailable);
      void onDictationAvailable();
    } catch (error) {
      toast(errorMessage(error, 'Dictation could not start.'), 'err');
      setDictating(false);
    }
  });
  form?.addEventListener('submit', () => { if (dictating) void stopDictation(); }, true);
}

// ---------- split view: open Agent runs or another chat beside the main view ----------

// Places a popover above its anchor, as the main composer's menus are placed.
function placePopoverAbove(menu, anchor, { width, align = 'right' } = {}) {
  if (!menu || !anchor || !anchor.isConnected || !anchor.getClientRects().length) return;
  closeOtherUsagePopovers(null);
  const rect = getZoomedRect(anchor);
  const viewport = getZoomedViewport();
  const z = getZoomFactor();
  const measuredW = menu.getBoundingClientRect().width / z;
  const menuW = Math.min(width || (measuredW > 40 ? measuredW : 304), viewport.width - 16);
  const preferredLeft = align === 'left' ? rect.left : rect.right - menuW;
  const left = Math.max(8, Math.min(preferredLeft >= 8 ? preferredLeft : rect.left, viewport.width - menuW - 8));
  const spaceAbove = rect.top - 14;
  const spaceBelow = viewport.height - rect.bottom - 14;
  const openUp = spaceAbove >= 260 || spaceAbove >= spaceBelow;
  const room = Math.min(440, Math.max(120, Math.floor(openUp ? spaceAbove : spaceBelow)));
  Object.assign(menu.style, {
    position: 'fixed',
    margin: '0',
    left: Math.round(left) + 'px',
    right: 'auto',
    top: openUp ? 'auto' : Math.max(8, Math.round(rect.bottom + 6)) + 'px',
    bottom: openUp ? Math.max(8, Math.round(viewport.height - rect.top + 6)) + 'px' : 'auto',
    maxHeight: room + 'px',
    ...(width ? { width: Math.min(width, Math.floor(viewport.width - 16)) + 'px' } : {}),
  });
}

// What a docked chat borrows from the main chat (see chat-pane.js).
function dockedChatSurface() {
  return {
    markup: PRISTINE_MARKUP, renderMessageQueue, handleQueueAction,
    api, store, toast, esc, errorMessage, navigate, icon,
    cwd: () => state.chat?.cwd || state.chatCwd || homeFolder() || state.runtime?.folder || '',
    connected: () => state.connected,
    models: () => allModels().filter(model => !model.addon),
    providerReady: providerModelsReady,
    logo: providerLogoMarkup,
    tag: modelTag,
    groupOf: model => model.isAgent ? 'opencode-agent' : modelProviderFromId(model.id),
    permission: (modelId, chat) => {
      const provider = modelId ? modelProviderFromId(modelId) : '';
      const value = providerPermissionValue(provider);
      const level = currentLevel(provider, value);
      return level ? { provider, label: level.label, hint: level.hint, markup: permissionMenuMarkup(provider, value, esc, chat) } : null;
    },
    reasoningFor: reasoningMetadataForModel,
    recordedModel: (chat, threadId) => {
      const thread = threadById(threadId);
      const provider = chat?.provider || (thread ? threadProvider(thread) : '');
      return [chat?.model, thread?.raw?.model, thread?.raw?.modelId]
        .find(value => typeof value === 'string' && value && (!provider || modelProviderFromId(value) === provider)) || chat?.model || '';
    },
    modelLabel: id => allModels().find(model => model.id === id)?.displayName
      || String(id || '').replace(/^opencode-agent\//, '').replace(/^opencode\//, '').split('/').at(-1),
    normalizeMessages,
    renderTranscriptRows,
    usageSnapshot: chat => chatUsageSnapshot(chat),
    fillUsagePanel,
    fillContextRing,
    compactModelLabel,
    wireUsagePopover,
    wireDictation,
    get files() { return composerFiles; },
    get accounts() { return accountsController; },
    autosize: autosizeTextarea,
    placePopover: placePopoverAbove,
    askNewChat: (model, title) => askProviderSwitch(model, title),
    syncDisclosure: syncChatUserMessageDisclosure,
    writeActivityLabel,
  };
}

// The docked browser column: the user may drag it anywhere between its own
// 360px minimum and the width that leaves the workspace 360px. It always
// takes its own column on every page: side panes squeeze beside it rather
// than being covered. Only a window too narrow for both minimums floats it.
const BROWSER_MIN_WIDTH = MIN_PANE_WIDTH;
const WORKSPACE_MIN_WIDTH = MIN_MAIN_WIDTH;
// Custom properties on <html> restyle the whole app, so set them only on change.
function setRootSize(name, px) {
  const value = `${px}px`;
  const root = document.documentElement;
  if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
}
function fitBrowserColumn() {
  const shell = $('#window');
  const body = shell?.querySelector('.app-body');
  if (!shell || !body) return;
  const sidebar = $('#sidebar');
  const sideInFlow = sidebar && !shell.classList.contains('side-narrow') && !shell.classList.contains('side-hidden');
  const room = getZoomedRect(body).width - (sideInFlow ? getZoomedRect(sidebar).width : 0);
  const max = Math.floor(room - WORKSPACE_MIN_WIDTH - 8);
  setRootSize('--browser-max', Math.max(BROWSER_MIN_WIDTH, max));
  shell.classList.toggle('browser-float', room - BROWSER_MIN_WIDTH - 8 < WORKSPACE_MIN_WIDTH);
  return room;
}

// When panes or the browser open, the browser starts no wider than leaves
// every pane its minimum width. Dragging its edge afterwards stays free.
function autoSizeBrowser() {
  const browser = $('#browser-sidebar');
  if (!browser || browser.hidden || !paneDock?.openPanes().length) return;
  const room = fitBrowserColumn();
  if (!room) return;
  const current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--browser-w')) || 440;
  const fits = Math.floor(room - (paneDock.minWidth?.() || WORKSPACE_MIN_WIDTH) - 8);
  if (current > fits) setRootSize('--browser-w', Math.max(BROWSER_MIN_WIDTH, fits));
}
function wireBrowserFit() {
  fitBrowserColumn();
  if (typeof ResizeObserver !== 'function') { window.addEventListener('resize', fitBrowserColumn); return; }
  const observer = new ResizeObserver(() => requestAnimationFrame(fitBrowserColumn));
  for (const el of [$('#window .app-body'), $('#sidebar')].filter(Boolean)) observer.observe(el);
  new MutationObserver(fitBrowserColumn).observe($('#window'), { attributes: true, attributeFilter: ['class'] });
}

let splitSizeFrame = 0;
function scheduleSplitAutoSize() {
  cancelAnimationFrame(splitSizeFrame);
  splitSizeFrame = requestAnimationFrame(() => {
    if (!paneDock) return;
    if (paneDock.orientation() !== 'side') { autoSizeBrowser(); return; }
    const split = $('#main-split');
    const browser = $('#browser-sidebar');
    const count = paneDock.openPanes().length;
    if (!split || !count) return;
    if (browser && !browser.hidden) {
      const total = getZoomedRect(split).width + getZoomedRect(browser).width;
      const gap = parseFloat(getComputedStyle(split).gap) || 0;
      const equal = Math.floor((total - count * gap) / (count + 2));
      const maximum = Math.max(BROWSER_MIN_WIDTH, total - 440 - count * 280 - count * gap);
      setRootSize('--browser-w', Math.max(BROWSER_MIN_WIDTH, Math.min(equal, maximum)));
      autoSizeBrowser();
    }
    requestAnimationFrame(() => paneDock?.equalize());
  });
}

function savedWorkspaceTarget() {
  try {
    const value = JSON.parse(store.get(WORKSPACE_OPEN_KEY, 'null'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const runId = typeof value.runId === 'string' ? value.runId : '';
    const cwd = typeof value.cwd === 'string' ? value.cwd : '';
    if (!runId && !cwd) return null;
    return {
      ...(runId ? { runId } : { cwd }),
      title: typeof value.title === 'string' ? value.title : '',
      state: typeof value.state === 'string' ? value.state : undefined,
      branch: typeof value.branch === 'string' ? value.branch : undefined,
      baseBranch: typeof value.baseBranch === 'string' ? value.baseBranch : undefined,
    };
  } catch {
    return null;
  }
}

function persistWorkspaceTarget(target) {
  if (!target?.runId && !target?.cwd) return;
  store.set(
    WORKSPACE_OPEN_KEY,
    JSON.stringify({
      runId: target.runId || undefined,
      cwd: target.cwd || undefined,
      title: target.title || undefined,
      state: target.state || undefined,
      branch: target.branch || undefined,
      baseBranch: target.baseBranch || undefined,
    }),
  );
}

function currentWorkspaceTarget() {
  if (workspaceRun) {
    const { id, cwd, title, state: runState, branch, baseBranch, worktreeRemoved } = workspaceRun;
    return { runId: id, cwd, title, state: runState, branch, baseBranch, worktreeRemoved };
  }
  const chatCwd = state.chat?.cwd || state.chatCwd;
  if (chatCwd) restoredWorkspaceFolder = '';
  const cwd = workspaceFolder || chatCwd || restoredWorkspaceFolder || store.get('il-home-folder', '');
  return cwd ? { cwd, title: basename(cwd), state: workspaceFolder ? null : state.chat?.state } : null;
}

function resolveReadableDocTarget(rawPath, { preferredCwd = '' } = {}) {
  if (typeof rawPath !== 'string') return null;
  const cleaned = rawPath.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, '');
  if (!isReadableDocPath(cleaned)) return null;
  const candidates = [];
  const seen = new Set();
  const pushRoot = (root) => {
    if (typeof root !== 'string') return;
    const trimmed = root.trim();
    if (!trimmed) return;
    const key = trimmed.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(trimmed);
  };
  pushRoot(preferredCwd);
  pushRoot(currentWorkspaceTarget()?.cwd);
  pushRoot(state.chat?.cwd);
  pushRoot(state.chatCwd);
  pushRoot(state.runtime?.folder);
  for (const project of state.projects || []) pushRoot(typeof project === 'string' ? project : project?.path || project?.cwd);

  const normalized = cleaned.replace(/\\/g, '/');
  if (/^[a-z]:\//i.test(normalized)) {
    const lowerFile = normalized.toLowerCase();
    for (const root of candidates) {
      const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
      const prefix = `${normRoot.toLowerCase()}/`;
      if (lowerFile.startsWith(prefix)) {
        const rel = normalized.slice(normRoot.length + 1);
        if (rel && !rel.includes('..')) return { cwd: root, path: rel, fallbackCwds: [] };
      }
    }
    return null;
  }
  const rel = normalized.replace(/^\.\/+/, '');
  if (!rel || rel.startsWith('/') || rel.includes('..') || !candidates.length) return null;
  return { cwd: candidates[0], path: rel, fallbackCwds: candidates.slice(1) };
}

window.openDocReader = (path, cwd) => {
  const target = cwd ? { cwd, path } : resolveReadableDocTarget(path);
  return target ? openDocReader({ ...target, api }) : null;
};

// Point every Workspace pane at the target and remember it for the next run.
function syncWorkspaceTarget(target = currentWorkspaceTarget()) {
  if (target) persistWorkspaceTarget(target);
  paneDock?.syncWorkspace(target);
}

let changesRequest = 0;
let lastChangesKey = '';
let changesReadAt = 0;
function showChangeCount(folder, count) {
  const button = $('#chat-changes');
  if (!folder || button?.dataset.folder !== folder || !button.querySelector('b')) return;
  button.querySelector('b').textContent = count > 999 ? '999+' : String(count);
  const label = 'Review changes · ' + count + (count === 1 ? ' file' : ' files');
  button.setAttribute('aria-label', label);
  button.dataset.tooltip = label;
  changesReadAt = Date.now();
}
function updateChangesAction(chat, cwd) {
  const button = $('#chat-changes');
  if (!button) return;
  button.hidden = !cwd || !state.connected;
  const key = JSON.stringify([chat?.threadId,cwd,chat?.state,state.connected]);
  if (key === lastChangesKey && Date.now() - changesReadAt < 15000) return;
  changesReadAt = Date.now();
  lastChangesKey = key;
  const request=++changesRequest;
  if (button.dataset.folder !== cwd || !button.querySelector('b')) {
    button.dataset.folder = cwd || '';
    button.innerHTML = icon('code') + '<span>Changes</span><b></b>';
    button.setAttribute('aria-label','Review changes');
    button.dataset.tooltip = 'Review changes in ' + cwd;
  }
  if (button.hidden) return;
  button.onclick = () => showWorkspace(null,cwd);
  if (state.currentView !== 'chat') {lastChangesKey='';return;}
  setTimeout(async()=>{
    if (document.hidden || state.currentView!=='chat' || request!==changesRequest) return;
    try {
      const result=await api('/workspace/changes?' + new URLSearchParams({cwd,summary:'1'}));
      if(request === changesRequest && Array.isArray(result.files)) {
        showChangeCount(cwd, result.files.length);
      }
    } catch { /* Other folders can still be browsed in Project. */ }
  },400);
}

function showWorkspace(run = null, folder = '') {
  workspaceRun = run;
  workspaceFolder = folder;
  restoredWorkspaceFolder = '';
  paneDock?.open('changes');
  syncWorkspaceTarget(currentWorkspaceTarget());
}

async function chooseWorkspaceFolder() {
  try {
    const title = 'Select a project folder';
    const path = isTauri ? await invoke('pick_folder', { title, start: null }) : (await api('/pick-folder', { method: 'POST', body: { title } })).path;
    if (!path) return;
    const verified = await api('/folder/verify', { method: 'POST', body: { path } });
    if (verified?.verified) showWorkspace(null, verified.path);
  } catch (error) {
    toast(errorMessage(error, 'Could not open the project folder.'), 'err');
  }
}

function wireSplitView() {
  // A window that had the Workspace open reopens on the same run or folder,
  // before the chat list arrives, so its file and view do not flash empty.
  if (!workspaceRun && !workspaceFolder) {
    const restored = savedWorkspaceTarget();
    if (restored) {
      workspaceRun = restored.runId ? { ...restored, id: restored.runId } : null;
      restoredWorkspaceFolder = restored.runId ? '' : restored.cwd || '';
    }
  }
  let lastSplitStructure = '';
  paneDock = wirePaneDock({
    state, store, navigate, esc, icon, providerLabel, toast,
    chatSurface: dockedChatSurface(),
    describeThread: id => {
      const thread = threadById(id);
      return thread ? { title: cleanPaletteTitle(thread.title, 'Untitled chat'), provider: threadProvider(thread), cwd: thread.cwd || '' } : {};
    },
    openChatInMain: id => id === 'new' ? newChat() : openChatInMain?.(id),
    refreshView: kind => {
      if (kind === 'runs') refreshRuns?.();
      if (kind === 'sessions') renderSessions();
      if (kind === 'tools') renderCapabilities();
      if (kind === 'voice') renderVoice();
      if (kind === 'feedback') renderTargets();
      if (kind === 'guide' || kind === 'agents') checkEnvironment();
    },
    // The Terminal pane starts in the open chat's folder.
    createTerminal: (body, actions, hooks) => createTerminalPane(body, actions, {
      api, esc, icon, toast, ...hooks,
      agentCommands: () => agentCommandRows(state.chat?.messages),
      cwd: () => state.chat?.cwd || state.chatCwd || state.runtime?.folder || '',
      chatId: () => state.chat?.threadId || `draft:${state.chatCwd || state.runtime?.folder || ''}`,
    }),
    createWorkspace: (body, _actions, hooks) => {
      const controller = createWorkspacePane(body, {
        api, icon, store, target: currentWorkspaceTarget() || savedWorkspaceTarget(), onChooseFolder: chooseWorkspaceFolder,
        onChanges: (target, count) => {
          if (target?.cwd && !target.runId && $('#chat-changes')?.dataset.folder === target.cwd) {
            changesRequest++;
            showChangeCount(target.cwd, count);
          }
        },
        onReview: result => {
          if (result.action === 'discard' && workspaceRun?.id === result.runId) {
            workspaceRun = { ...workspaceRun, worktreeRemoved: true };
            syncWorkspaceTarget();
          }
          refreshRuns?.();
          void refreshLiveRuns();
        },
      });
      hooks.onTitle('Review changes and edit project files');
      return { ...controller, reconnect: () => controller.refresh() };
    },
    onLayoutChange: layout => {
      const count = layout.panes.length;
      queueMicrotask(updateSidebarWork);
      const toggle = $('#tb-split-btn');
      toggle?.classList.toggle('has-panes', count > 0);
      toggle?.setAttribute('title', count ? `Split view · ${count} open (Ctrl+\\)` : 'Split view: open a page or chat beside this one (Ctrl+\\)');
      const structure = `${layout.orientation || 'side'}:${layout.panes.map(pane => pane.kind).join(',')}`;
      if (structure !== lastSplitStructure) {
        // Panes open equal; widths the user dragged afterwards are saved and
        // come back as they were after a refresh or restart, so the layout
        // restored at startup is not shared out again.
        const restored = lastSplitStructure === '';
        lastSplitStructure = structure;
        fitBrowserColumn();
        if (!restored) scheduleSplitAutoSize();
      }
    },
  });
  if (!paneDock) return;
  fitBrowserColumn();
  autoSizeBrowser();
  const button = $('#tb-split-btn');
  const menu = $('#split-menu');
  if (!button || !menu) return;
  // Fixed menus escape the title bar's clipping only from the window root.
  $('#window')?.append(menu);

  function closeMenu() {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }
  // x and y are in zoomed CSS pixels (getZoomedRect / clientX ÷ zoom), so the
  // menu lands on its trigger at every app zoom level.
  function placeMenu(x, y) {
    const box = getZoomedRect(menu);
    const viewport = getZoomedViewport();
    menu.style.position = 'fixed';
    menu.style.left = `${Math.max(8, Math.min(x, viewport.width - box.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, viewport.height - box.height - 8))}px`;
  }
  let menuAnchored = false;
  registerFloatingReposition(() => {
    if (menu.hidden || !menuAnchored) return;
    const box = getZoomedRect(button);
    placeMenu(box.right - 340, box.bottom + 6);
  });
  function showMenu(html, x, y, anchored = false) {
    menu.innerHTML = html;
    syncChatGlyphs();
    menu.hidden = false;
    menuAnchored = anchored;
    placeMenu(x, y);
    menu.querySelector('.popmenu-item')?.focus();
  }
  const titleOf = thread => cleanPaletteTitle(thread.title, 'Untitled chat');
  const chatItem = thread => {
    const provider = threadProvider(thread);
    return `<button type="button" class="popmenu-item split-row split-chat-item" role="menuitem" data-split-chat="${esc(thread.id)}" title="${esc(titleOf(thread))}">
      <span class="split-row-mark">${providerLogoMarkup(provider)}</span>
      <span class="split-row-text"><strong>${esc(titleOf(thread))}</strong><small>${esc(providerLabel(provider))} · ${esc(threadAgeLabel(thread))}</small></span></button>`;
  };
  const chatChoices = query => {
    const docked = new Set(paneDock.dockedChatIds());
    const q = query.trim().toLowerCase();
    const pool = state.threads.filter(thread => !docked.has(thread.id));
    const found = q ? pool.filter(thread => titleOf(thread).toLowerCase().includes(q)) : pool;
    return found.slice(0, q ? 20 : 6);
  };
  const renderChatChoices = query => {
    const host = menu.querySelector('[data-split-chats]');
    if (!host) return;
    const chats = chatChoices(query);
    host.innerHTML = chats.length
      ? chats.map(chatItem).join('')
      : `<p class="split-menu-empty">${query.trim() ? 'No chats match.' : 'No other chats yet.'}</p>`;
  };

  // Figma v2 "Split menu": Layout (side by side / stacked), Panes as
  // toggles (Agent runs, Browser, Terminal), chats to open beside, Close split.
  const browserOpen = () => !$('#browser-sidebar')?.hidden;
  const PANE_TOGGLES = [
    { kind: 'runs', icon: 'activity', title: 'Agent runs', note: 'Live runs beside the chat' },
    { kind: 'changes', icon: 'code', title: 'Workspace', note: 'Review changes and edit files' },
    { kind: 'browser', icon: 'globe', title: 'Browser', note: 'Preview pages next to the chat' },
    { kind: 'terminal', icon: 'terminal', title: 'Terminal', note: 'Shell for the chat folder' },
  ];
  const PANE_PAGES = [
    ['home', 'Home', 'home'], ['sessions', 'Sessions', 'sessions'],
    ['agents', 'Agent connections', 'settings'], ['tools', 'Tools & Skills', 'tools'],
    ['voice', 'Voice', 'mic'], ['feedback', 'Feedback', 'feedback'], ['guide', 'Guide', 'info'],
  ];
  function openSplitMenu() {
    const open = paneDock.openPanes();
    const orientation = paneDock.orientation();
    const box = getZoomedRect(button);
    const layoutRow = (value, mark, title, note) => {
      const on = orientation === value;
      return `<button type="button" class="popmenu-item split-row split-choice${on ? ' is-selected' : ''}" role="menuitemradio" aria-checked="${on}" data-split-layout="${value}">
        <span class="split-row-mark">${icon(mark)}</span>
        <span class="split-row-text"><strong>${title}</strong><small>${note}</small></span>
        <span class="split-row-end">${on ? icon('check') : ''}</span></button>`;
    };
    const paneRow = item => {
      const on = item.kind === 'browser' ? browserOpen() : paneDock.isDocked(item.kind);
      return `<button type="button" class="popmenu-item split-row split-toggle" role="menuitemcheckbox" aria-checked="${on}" data-split-toggle="${item.kind}">
        <span class="split-row-mark">${icon(item.icon)}</span>
        <span class="split-row-text"><strong>${item.title}</strong><small>${item.note}</small></span>
        <span class="split-switch${on ? ' is-on' : ''}" aria-hidden="true"></span></button>`;
    };
    const chatRows = open.filter(pane => pane.kind.startsWith('chat:')).map(pane => `<div class="split-open-row">
        <button type="button" class="popmenu-item split-row" role="menuitem" data-split-focus="${esc(pane.kind)}">
          <span class="split-row-mark">${icon('chat')}</span>
          <span class="split-row-text"><strong>${esc(pane.title)}</strong><small>Open beside</small></span></button>
        <button type="button" class="icon-btn split-open-close" data-split-close="${esc(pane.kind)}" title="Close this pane" aria-label="Close ${esc(pane.title)}">${icon('close')}</button>
      </div>`).join('');
    const anything = open.length > 0 || browserOpen();
    showMenu(`<div class="popmenu-caption">Layout</div>
      ${layoutRow('side', 'split', 'Side by side', 'Panes share the width')}
      ${layoutRow('stacked', 'layers', 'Stacked', 'One pane above the other')}
      <div class="popmenu-caption">Panes</div>
      ${PANE_TOGGLES.map(paneRow).join('')}
      <div class="popmenu-caption">Pages</div>
      ${PANE_PAGES.map(([kind, title, glyph]) => `<button type="button" class="popmenu-item split-row" role="menuitem" data-split-open="${kind}"><span class="split-row-mark">${icon(glyph)}</span><span class="split-row-text"><strong>${title}</strong><small>${paneDock.isDocked(kind) ? 'Already open · show it' : kind === state.currentView ? 'In the main view · show it' : 'Open beside'}</small></span></button>`).join('')}
      <div class="popmenu-caption">Chats</div>
      ${chatRows}
      <label class="split-search">${icon('search')}<input type="search" placeholder="Open another chat beside…" aria-label="Find a chat to open beside" data-split-search></label>
      <div class="split-chats" data-split-chats></div>
      <button type="button" class="popmenu-item split-close-all" role="menuitem" data-split-close-all${anything ? '' : ' aria-disabled="true"'}>
        <span>Close split</span><kbd>Ctrl Shift \\</kbd></button>`, box.right - 340, box.bottom + 6, true);
    renderChatChoices('');
    button.setAttribute('aria-expanded', 'true');
  }

  button.addEventListener('click', event => {
    event.stopPropagation();
    if (!menu.hidden) closeMenu();
    else openSplitMenu();
  });
  menu.addEventListener('input', event => {
    if (event.target.matches('[data-split-search]')) renderChatChoices(event.target.value);
  });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'Backslash') {
      // Close split: every pane, and the browser.
      event.preventDefault();
      paneDock.reset();
      if (browserOpen()) $('#tb-browser-btn')?.click();
      closeMenu();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
      event.preventDefault();
      if (!menu.hidden) closeMenu();
      else openSplitMenu();
    }
  });

  // Right-click a chat in the chat list or Recent to open it beside.
  document.addEventListener('contextmenu', event => {
    const item = event.target.closest?.('#chat-history-list [data-chat-id], #sidebar [data-recent-chat]');
    if (!item) return;
    const id = item.dataset.chatId || item.dataset.recentChat;
    if (!id) return;
    event.preventDefault();
    showMenu(`<button type="button" class="popmenu-item split-row" role="menuitem" data-split-chat="${esc(id)}"><span class="split-row-mark">${icon('split')}</span><span class="split-row-text"><strong>Open beside</strong><small>Show this chat next to the current page</small></span></button>`, event.clientX / getZoomFactor(), event.clientY / getZoomFactor());
  });

  menu.addEventListener('click', event => {
    const layoutChoice = event.target.closest('[data-split-layout]');
    const toggle = event.target.closest('[data-split-toggle]');
    const closeAll = event.target.closest('[data-split-close-all]');
    // Layout and pane toggles keep the menu open so several can be set at once.
    if (layoutChoice) { paneDock.setOrientation(layoutChoice.dataset.splitLayout); openSplitMenu(); return; }
    if (toggle) {
      if (toggle.dataset.splitToggle === 'browser') $('#tb-browser-btn')?.click();
      else paneDock.toggle(toggle.dataset.splitToggle);
      if (toggle.dataset.splitToggle === 'changes' && paneDock.isDocked('changes')) closeMenu();
      else openSplitMenu();
      return;
    }
    if (closeAll) {
      if (closeAll.getAttribute('aria-disabled') === 'true') return;
      paneDock.reset();
      if (browserOpen()) $('#tb-browser-btn')?.click();
      closeMenu();
      return;
    }
    const chat = event.target.closest('[data-split-chat]');
    const view = event.target.closest('[data-split-open]');
    const focus = event.target.closest('[data-split-focus]');
    const close = event.target.closest('[data-split-close]');
    if (close) {
      paneDock.close(close.dataset.splitClose);
      if (paneDock.openPanes().length) openSplitMenu();
      else closeMenu();
      return;
    }
    // A page or chat already in the main view flashes there instead of opening twice.
    const mainKind = state.currentView === 'chat' ? `chat:${state.chat?.threadId || state.selected || ''}` : state.currentView;
    const asked = chat ? `chat:${chat.dataset.splitChat}` : view?.dataset.splitOpen;
    if (asked && asked === mainKind && !paneDock.isDocked(asked)) { flashPanel($('#main-split > .view-stack')); closeMenu(); return; }
    if (focus) paneDock.focus(focus.dataset.splitFocus);
    else if (chat) paneDock.openChat(chat.dataset.splitChat);
    else if (view && view.getAttribute('aria-disabled') !== 'true') paneDock.open(view.dataset.splitOpen);
    else if (view) paneDock.focus(view.dataset.splitOpen);
    else return;
    closeMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !menu.hidden) closeMenu(); });
  let splitLeaveTimer = 0;
  const closeSplitAfterLeave = () => {
    clearTimeout(splitLeaveTimer);
    splitLeaveTimer = setTimeout(() => {
      if (!menu.matches(':hover') && !button.matches(':hover')) closeMenu();
    }, 180);
  };
  for (const control of [button, menu]) {
    control.addEventListener('pointerenter', () => clearTimeout(splitLeaveTimer));
    control.addEventListener('pointerleave', closeSplitAfterLeave);
  }

  // Native drag sources keep normal click and keyboard navigation intact.
  const sourceSelector = '.nav-item[data-view], [data-recent-chat], [data-chat-id]';
  const markDragSources = (scope = document) => {
    scope.querySelectorAll(sourceSelector).forEach(item => {
      if (item.dataset.view && !['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide'].includes(item.dataset.view)) return;
      if (!item.draggable) item.draggable = true;
    });
  };
  for (const host of [$('#sidebar'), $('#chat-history-list')]) {
    if (!host) continue;
    markDragSources(host);
    let dragRaf = 0;
    new MutationObserver(() => {
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        markDragSources(host);
      });
    }).observe(host, { childList: true, subtree: true });
  }
  let dragging = '';
  let dropTarget = null;
  function clearDropTarget() {
    dropTarget?.removeAttribute('data-split-drop');
    dropTarget = null;
  }
  // A small chip follows the pointer instead of a snapshot of the whole header.
  function setDragChip(event, label) {
    const text = String(label || 'Panel').trim().replace(/\s+/g, ' ');
    const chip = document.createElement('div');
    chip.className = 'drag-chip';
    chip.textContent = text.length > 32 ? `${text.slice(0, 31)}…` : text;
    $('#window').append(chip);
    event.dataTransfer.setDragImage(chip, 14, 14);
    requestAnimationFrame(() => chip.remove());
  }
  const PANE_NAMES = { home: 'Home', chat: 'Chat', runs: 'Agent runs', sessions: 'Sessions', agents: 'Agent connections', tools: 'Tools & Skills', voice: 'Voice', feedback: 'Feedback', guide: 'Guide', terminal: 'Terminal', changes: 'Workspace' };
  document.addEventListener('dragstart', event => {
    // A docked pane dragged by its header moves or swaps with another panel.
    const handle = event.target.closest?.('#pane-dock :is(.dock-pane-head, .dock-chat-head)');
    if (handle && !event.target.closest('button, input, select, textarea, a')) {
      const kind = handle.closest('.dock-pane')?.dataset.paneKind;
      if (!kind) return;
      dragging = `pane:${kind}`;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-intelli-pane', dragging);
      setDragChip(event, PANE_NAMES[kind] || (kind.startsWith('chat:') ? 'Chat' : kind));
      return;
    }
    const item = event.target.closest?.(sourceSelector);
    if (!item || !item.draggable) return;
    const chatId = item.dataset.chatId || item.dataset.recentChat;
    dragging = chatId ? `chat:${chatId}` : item.dataset.view === 'chat' ? `chat:${state.selected || 'new'}` : item.dataset.view;
    if (!dragging) return;
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('application/x-intelli-pane', dragging);
    setDragChip(event, chatId ? 'Chat' : PANE_NAMES[item.dataset.view] || item.textContent);
  });
  document.addEventListener('dragend', () => { dragging = ''; clearDropTarget(); });
  const split = $('#main-split');
  function dropPosition(event) {
    const panel = event.target.closest?.('#main-split > .view-stack, #main-split .dock-pane');
    if (!panel || !split.contains(panel)) return null;
    const box = panel.getBoundingClientRect();
    const edge = 28 * getZoomFactor();
    const index = panel.classList.contains('view-stack') ? 0 : [...panel.parentElement.children].indexOf(panel);
    const stacked = split.classList.contains('is-stacked');
    const mode = stacked
      ? event.clientY < box.top + edge ? 'before' : event.clientY > box.bottom - edge ? 'after' : 'replace'
      : event.clientX < box.left + edge ? 'before' : event.clientX > box.right - edge ? 'after' : 'replace';
    return { panel, mode, index, oldKind: panel.dataset.paneKind || '' };
  }
  split?.addEventListener('dragover', event => {
    if (!dragging) return;
    const position = dropPosition(event);
    if (!position) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== position.panel) clearDropTarget();
    dropTarget = position.panel;
    dropTarget.dataset.splitDrop = position.mode;
  });
  split?.addEventListener('drop', event => {
    const kind = event.dataTransfer.getData('application/x-intelli-pane') || dragging;
    const position = dropPosition(event);
    clearDropTarget();
    dragging = '';
    if (!kind || !position) return;
    event.preventDefault();
    if (kind.startsWith('pane:')) { rearrangePane(kind.slice(5), position); return; }
    if (position.mode !== 'replace') paneDock.insert(kind, position.index + (position.oldKind && position.mode === 'after' ? 1 : 0));
    else if (position.oldKind) paneDock.replace(position.oldKind, kind);
    else if (kind.startsWith('chat:') && kind !== 'chat:new') openChatInMain?.(kind.slice(5));
    else if (!kind.startsWith('chat:') && kind !== 'changes' && kind !== 'terminal') {
      if (paneDock.close(kind)) navigate(kind);
    }
    else paneDock.openChat('new');
  });
}

// A docked pane dropped on another pane swaps with it (or moves before or
// after it); dropped on the main view, it trades places with the main page.
function rearrangePane(kind, position) {
  if (!paneDock || position.oldKind === kind) return;
  const order = paneDock.openPanes().map(pane => pane.kind);
  if (position.oldKind) {
    if (position.mode === 'replace') { paneDock.swap(kind, position.oldKind); return; }
    const from = order.indexOf(kind);
    let to = order.indexOf(position.oldKind) + (position.mode === 'after' ? 1 : 0);
    if (from < to) to -= 1;
    paneDock.move(kind, to);
    return;
  }
  if (kind === 'terminal' || kind === 'changes') return;
  const current = state.currentView === 'chat' ? `chat:${state.chat?.threadId || state.selected || 'new'}` : state.currentView;
  const dockable = current.startsWith('chat:') || ['home', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide'].includes(current);
  if (!dockable) return;
  paneSwapping = true;
  paneDock.replace(kind, current, true);
  if (kind.startsWith('chat:')) {
    if (kind === 'chat:new') { newChat(); paneSwapping = false; }
    else Promise.resolve(openChatInMain?.(kind.slice(5))).finally(() => { paneSwapping = false; });
  } else { paneSwapping = false; navigate(kind); }
}

function sessionMessageMarkup(message, includeOutputs, threadId = '') {
  const presentation = messagePresentation(message, /user|human/.test(message.role));
  const wrapper = document.createElement('div');
  wrapper.className = 'session-message-payload';
  wrapper.dataset.copyText = splitMemoryCitations(message.text).body;
  wrapper.innerHTML = (presentation.skills.length ? `<div class="called-skills" aria-label="Skills used">${presentation.skills.map(skill => `<span class="called-skill">/${esc(skill.name || skill)}</span>`).join('')}</div>` : '') +
    '<div class="msg-body"><div class="message-prose"></div></div><div class="message-outputs"></div>' +
    recordedAttachmentMarkup(message.attachments, threadId) +
    '<div class="chat-meta"><time class="chat-time"></time><button type="button" class="chat-copy" data-copy-chat title="Copy message" aria-label="Copy message">' + icon('copy') + '</button></div>';
  setMessageTime(wrapper.querySelector('time'), messageTimestamp(message));
  const prose = wrapper.querySelector('.message-prose');
  renderMessage(prose, wrapper.querySelector('.message-outputs'), presentation.text, includeOutputs);
  wrapper.querySelector('.msg-body').hidden = prose.hidden;
  return wrapper.outerHTML;
}

function setMessageTime(element, date) {
  if (!element) return;
  updateChatText(element, date ? clock(date) : '');
  element.title = date?.toLocaleString() || '';
  if (date) element.dateTime = date.toISOString();
  else element.removeAttribute('datetime');
}

async function loadRecordedOutput(row, threadId, message) {
  if (!row.open || row.dataset.loaded || !threadId || message.output) return;
  if (message.outputOffset == null && /^(started|running|in.?progress)$/i.test(message.status)) return;
  const source = row.dataset.source;
  const threadProvider = message.provider || threadById(threadId)?.provider || state.chat?.provider || '';
  // Only Codex rollouts support /live/process (byte offset) and /thread?id=...;
  // Claude Code and OpenCode already carry their recorded tool outputs inline.
  if (message.outputOffset == null && (threadProvider === 'claude' || threadProvider === 'opencode' || String(threadId).startsWith('ses_'))) {
    row.dataset.loaded = 'done';
    paintCode(row.querySelector('pre'), terminalText(message) || message.text || 'No recorded output for this step.');
    return;
  }
  row.dataset.loaded = 'loading';
  try {
    if (message.outputOffset != null) {
      const { output } = await api('/live/process?' + new URLSearchParams({ id: threadId, offset: message.outputOffset }));
      if (row.dataset.source !== source) return;
      row.dataset.transcript = terminalText({ ...message, output }) || 'This operation has no recorded output.';
      paintCode(row.querySelector('pre'), row.dataset.transcript);
      row.dataset.loaded = 'done';
      if (openedTranscriptDetails.has(row)) revealTranscriptDetails(row);
      return;
    }
    const snapshot = await api('/thread?id=' + encodeURIComponent(threadId));
    const items = (snapshot.thread?.turns || []).flatMap(turn => turn.items || []);
    const item = items.find(entry => entry.id && (entry.id === message.id || 'activity:' + entry.id === message.id));
    if (row.dataset.source !== source) return;
    if (item) {
      const result = item.result?.content?.map?.(part => part.text).filter(Boolean).join('\n');
      row.dataset.transcript = terminalText({command:item.command, output:item.aggregatedOutput || result || item.error?.message, exitCode:item.exitCode});
    }
    paintCode(row.querySelector('pre'), row.dataset.transcript || terminalText(message) || 'This event has no recorded terminal transcript.');
    row.dataset.loaded = 'done';
    if (openedTranscriptDetails.has(row)) revealTranscriptDetails(row);
  } catch {
    if (row.dataset.source !== source) return;
    delete row.dataset.loaded;
    paintCode(row.querySelector('pre'), terminalText(message) || 'Could not read the session transcript. Close and reopen to retry.');
  }
}

const openedTranscriptDetails = new WeakSet();

function transcriptCanScroll(scroller) {
  if (!scroller?.getClientRects().length || scroller.classList.contains('is-page-pinching')) return false;
  const selection = window.getSelection();
  return !selection || selection.isCollapsed || !scroller.contains(selection.anchorNode);
}

const trackedTranscriptScrollers = new WeakSet();

function ensureTranscriptScrollTracking(scroller) {
  if (!scroller || trackedTranscriptScrollers.has(scroller)) return;
  trackedTranscriptScrollers.add(scroller);
  let collapseFrame = 0;
  scroller.addEventListener('scroll', () => {
    if (collapseFrame) return;
    collapseFrame = requestAnimationFrame(() => {
      collapseFrame = 0;
      const expanded = scroller.querySelectorAll('details.turn-activity[open]');
      if (!expanded.length || !scroller.clientHeight) return;
      const viewport = scroller.getBoundingClientRect();
      const outside = [...expanded].filter(group => {
        const bounds = group.getBoundingClientRect();
        return bounds.bottom <= viewport.top || bounds.top >= viewport.bottom;
      });
      if (!outside.length) return;
      const anchor = [...scroller.querySelectorAll('.chat-inner > [data-key]')].find(row => row.getBoundingClientRect().bottom > viewport.top);
      const before = anchor?.getBoundingClientRect().top;
      for (const group of outside) group.open = false;
      if (anchor) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
    });
  }, {passive:true});
  scroller.addEventListener('scroll', () => {
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    // Rows added or removed above the viewport move scrollTop (scroll
    // anchoring) and fire this event; while a follow is pending that is not
    // the user scrolling up.
    if (distanceFromBottom > 40 && scroller.dataset.followPending === 'true') return;
    if (distanceFromBottom > 40) {
      scroller.dataset.userScrolledUp = 'true';
      if (scroller.id === 'chat-messages' && chatHistoryBefore === null && Number.isInteger(state.chat?.messageEnd)) {
        const threadId = state.chat.threadId;
        if (threadId) {
          chatHistoryBefore = state.chat.messageEnd;
          chatHistoryFrozenByScroll = true;
          rememberChatHistory(threadId, { before: chatHistoryBefore, auto: true });
        }
      }
    } else if (distanceFromBottom <= 24) {
      delete scroller.dataset.userScrolledUp;
      if (scroller.id === 'chat-messages' && chatHistoryFrozenByScroll && chatHistoryBefore !== null) {
        chatHistoryBefore = null;
        chatHistoryFrozenByScroll = false;
        if (state.chat?.threadId) {
          rememberChatHistory(state.chat.threadId, null);
        }
        void loadChat(true);
      }
    }
    if (scroller.id === 'chat-messages') {
      const btn = $('#chat-scroll-bottom');
      if (btn) {
        btn.hidden = scroller.dataset.userScrolledUp !== 'true' && !btn.dataset.latest;
        // Sit just above the composer, whatever its height.
        const form = $('#chat-form');
        const host = btn.offsetParent;
        if (!btn.hidden && form && host) {
          const gap = getZoomedRect(host).bottom - getZoomedRect(form).top;
          if (gap > 0) btn.style.bottom = `${Math.round(gap) + 10}px`;
        }
      }
    }
  }, { passive: true });
}

function followTranscript(scroller) {
  ensureTranscriptScrollTracking(scroller);
  if (!scroller || scroller.dataset.userScrolledUp === 'true') return;
  requestAnimationFrame(() => {
    if (scroller.dataset.userScrolledUp === 'true') return;
    if (transcriptCanScroll(scroller)) scroller.scrollTop = scroller.scrollHeight;
  });
}

function scrollTranscriptToLatest(scroller) {
  ensureTranscriptScrollTracking(scroller);
  if (scroller) {
    delete scroller.dataset.userScrolledUp;
    scroller.dataset.followPending = 'true';
  }
  if (scroller?.id === 'chat-messages') {
    const btn = $('#chat-scroll-bottom');
    if (btn) btn.hidden = true;
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!scroller) return;
    delete scroller.dataset.followPending;
    if (scroller.isConnected && scroller.dataset.userScrolledUp !== 'true') {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }));
}

function revealTranscriptDetails(details) {
  requestAnimationFrame(() => {
    const scroller = details.closest('#chat-messages,#activity');
    if (!details.open || !transcriptCanScroll(scroller)) return;
    const viewport = scroller.getBoundingClientRect();
    const content = details.getBoundingClientRect();
    const scale = viewport.height / scroller.offsetHeight;
    if (!scale) return;
    const inset = 10 * scale;
    if (content.top >= viewport.top + inset && content.bottom <= viewport.bottom - inset) return;
    const displacement = content.height > viewport.height - 2 * inset || content.top < viewport.top
      ? content.top - viewport.top - inset
      : content.bottom - viewport.bottom + inset;
    scroller.scrollTop += displacement / scale;
  });
}

// The transcript's own chat provider wins over the composer's current model, so a
// docked chat never borrows the main chat's logo.
function resolveMessageProvider(message, index, allMessages, chatProvider) {
  return messageProvider(message, index, allMessages, chatProvider)
    || modelProviderFromId(composerModelId());
}

let inboxJson = store.get('il-chat-inbox', '{}');
let historyMarkup = '';
function renderChatHistory() {
  paneDock?.refreshTitles();
  const host = $('#chat-history-list');
  const foot = $('#chat-history-foot');
  if (!host) return;

  const q = ($('#chat-history-search')?.value || '').trim().toLowerCase();
  const filter = $('#chat-history-filter .seg-btn.active')?.dataset.chatFilter || 'all';

  const currentId = state.chat?.threadId;
  const visible = !document.hidden && state.currentView === 'chat' && $('#chat-messages')?.dataset.userScrolledUp !== 'true';
  let previous;
  try { previous = JSON.parse(inboxJson); } catch { previous = {}; }
  const inbox = updateInbox(previous,state.threads.map(thread => ({
    id:thread.id, time:historyDate(thread)?.getTime() || 0, active:isActive(thread)
  })), visible && state.chat?.messages?.length ? currentId : '');
  const next = JSON.stringify(inbox.state);
  if (next !== inboxJson) { inboxJson = next; store.set('il-chat-inbox', next); }
  const unread = new Set(inbox.unread);
  const approvals = new Set(state.approvals.map(item => item.params?.threadId).filter(Boolean));
  const needsInput = thread => approvals.has(thread.id) || needsAttention(thread) || thread.raw?.team?.relay?.awaiting === 'confirmation'
    || (currentId === thread.id && state.chat?.team?.relay?.awaiting === 'confirmation');
  const matches = state.threads.filter(thread => {
    if (isSubagentThread(thread) && thread.id !== currentId) return false;
    if (filter === 'active' && !isActive(thread)) return false;
    if (filter === 'inbox' && !unread.has(thread.id) && !needsInput(thread)) return false;
    if (q) {
      const text = `${thread.title} ${thread.cwd} ${thread.id}`.toLowerCase();
      if (!text.includes(q)) return false;
    }
    return true;
  });
  const markedId = currentId || (state.chat ? null : state.selected);
  const { items: threads, hasOlder } = historyWindow(matches, historyDate, {
    keep: thread => thread.id === markedId || isActive(thread) || needsInput(thread) || unread.has(thread.id),
    showOlder: showOlderChats || Boolean(q),
  });
  renderHistoryToggle('#chat-show-older', hasOlder && !q, showOlderChats);

  if (foot) foot.textContent = `${threads.length} ${threads.length === 1 ? 'chat' : 'chats'}`;

  if (!threads.length) {
    historyMarkup = '';
    const message = filter === 'inbox' && !q ? 'All caught up.' : hasOlder ? 'No chats in the last 30 days. Show older to see more.' : q || filter !== 'all'
      ? 'No matching chats found.'
      : 'No chats found.';
    host.innerHTML = `<div class="recent-empty" style="padding:16px 8px;font-size:11px;">${esc(message)}</div>`;
    requestAnimationFrame(syncChatHistoryScrollbar);
    return;
  }

  // A loaded chat (or a new draft) marks only itself; before the chat loads,
  // the chat being opened is marked instead.
  const renderItem = thread => {
    const provider = threadProvider(thread);
    const active = isActive(thread);
    const isSelected = thread.id === markedId;
    const attention = needsInput(thread);
    const badge = attention ? 'Needs you' : active ? 'Working' : unread.has(thread.id) ? 'Unread' : '';
    const title = cleanPaletteTitle(thread.title, 'Untitled chat');
    return `
      <button type="button" class="chat-history-item provider-${esc(provider)}${active ? ' is-working' : ''}${isSelected ? ' active' : ''}" data-chat-id="${esc(thread.id)}"${isSelected ? ' aria-current="true"' : ''} aria-label="${esc(title)} · ${esc(providerLabel(provider))}${badge ? ' · ' + badge : ''}" data-tooltip="${esc(thread.cwd || thread.workingDirectory || thread.directory || 'No working folder')}">
        <span class="chat-item-mark">${providerLogoMarkup(provider)}</span>
        <span class="chat-item-copy"><strong>${esc(title)}</strong></span>
        <time class="session-age${active && !attention ? ' is-working' : ''}" data-session-activity data-inbox-state="${badge}">${active && !attention ? activityMark : ''}${badge || esc(threadAgeLabel(thread))}</time>
      </button>`;
  };
  const groups = ['Needs input', 'Working', 'Unread'].map(label => ({label,items:[]}));
  const recent = [];
  for (const thread of threads) {
    const bucket = needsInput(thread) ? 0 : isActive(thread) ? 1 : unread.has(thread.id) ? 2 : -1;
    (bucket < 0 ? recent : groups[bucket].items).push(thread);
  }
  const markup = [...groups.filter(group => group.items.length), ...groupByRecency(recent, historyDate)]
    .map(group => `<div class="chat-history-group" role="group" aria-label="${esc(group.label)}"><div class="chat-history-group-label" aria-hidden="true">${esc(group.label)}</div>${group.items.map(renderItem).join('')}</div>`)
    .join('');
  if (markup === historyMarkup) return;
  const focusId = host.contains(document.activeElement) && document.activeElement.dataset.chatId;
  const top = host.scrollTop;
  historyMarkup = markup;
  host.innerHTML = markup;
  if (focusId) host.querySelector('[data-chat-id="' + CSS.escape(focusId) + '"]')?.focus({preventScroll:true});
  host.scrollTop = top;
  requestAnimationFrame(syncChatHistoryScrollbar);
}

function syncChatHistoryScrollbar() {
  const pane = $('#chat-history-pane');
  const list = $('#chat-history-list');
  const rail = $('#chat-history-scrollbar');
  const thumb = rail?.querySelector('.chat-history-scroll-thumb');
  if (!pane || !list || !rail || !thumb || document.documentElement.dataset.theme !== 'white') {
    if (rail) rail.hidden = true;
    return;
  }

  const trackHeight = list.clientHeight;
  const maxScroll = Math.max(0, list.scrollHeight - trackHeight);
  if (maxScroll <= 0 || trackHeight <= 0) {
    rail.hidden = true;
    return;
  }

  const paneRect = pane.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  rail.style.top = `${listRect.top - paneRect.top}px`;
  rail.style.height = `${trackHeight}px`;
  rail.hidden = false;

  const thumbHeight = Math.min(trackHeight, Math.max(28, trackHeight * trackHeight / list.scrollHeight));
  const thumbTravel = Math.max(0, trackHeight - thumbHeight);
  thumb.style.height = `${thumbHeight}px`;
  thumb.style.transform = `translateY(${maxScroll ? list.scrollTop / maxScroll * thumbTravel : 0}px)`;
  rail.setAttribute('aria-valuemin', '0');
  rail.setAttribute('aria-valuemax', String(maxScroll));
  rail.setAttribute('aria-valuenow', String(Math.round(list.scrollTop)));
}

function initChatHistoryScrollbar() {
  const list = $('#chat-history-list');
  const rail = $('#chat-history-scrollbar');
  const thumb = rail?.querySelector('.chat-history-scroll-thumb');
  const pane = $('#chat-history-pane');
  if (!list || !rail || !thumb || !pane) return;

  list.addEventListener('scroll', syncChatHistoryScrollbar, { passive: true });
  let dragOffset = null;
  const moveThumb = clientY => {
    const trackHeight = rail.clientHeight;
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    const thumbTravel = Math.max(1, trackHeight - thumb.offsetHeight);
    const trackRect = rail.getBoundingClientRect();
    const position = Math.max(0, Math.min(thumbTravel, clientY - trackRect.top - dragOffset));
    list.scrollTop = position / thumbTravel * maxScroll;
  };
  rail.addEventListener('pointerdown', event => {
    if (rail.hidden || event.button !== 0) return;
    event.preventDefault();
    const thumbRect = thumb.getBoundingClientRect();
    dragOffset = event.target === thumb || thumb.contains(event.target)
      ? event.clientY - thumbRect.top
      : thumb.offsetHeight / 2;
    rail.classList.add('is-dragging');
    rail.setPointerCapture(event.pointerId);
    moveThumb(event.clientY);
  });
  rail.addEventListener('pointermove', event => {
    if (dragOffset !== null) moveThumb(event.clientY);
  });
  const endDrag = () => {
    dragOffset = null;
    rail.classList.remove('is-dragging');
  };
  rail.addEventListener('pointerup', endDrag);
  rail.addEventListener('pointercancel', endDrag);
  rail.addEventListener('keydown', event => {
    const page = Math.max(1, list.clientHeight - 40);
    const next = event.key === 'ArrowDown' ? list.scrollTop + 36
      : event.key === 'ArrowUp' ? list.scrollTop - 36
        : event.key === 'PageDown' ? list.scrollTop + page
          : event.key === 'PageUp' ? list.scrollTop - page
            : event.key === 'Home' ? 0
              : event.key === 'End' ? list.scrollHeight : null;
    if (next === null) return;
    event.preventDefault();
    list.scrollTop = next;
  });

  window.addEventListener('resize', syncChatHistoryScrollbar);
  if (typeof ResizeObserver === 'function') {
    const resizeObserver = new ResizeObserver(syncChatHistoryScrollbar);
    resizeObserver.observe(list);
    resizeObserver.observe(pane);
  }
  new MutationObserver(syncChatHistoryScrollbar).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });
  syncChatHistoryScrollbar();
}

function renderTeamStatus(team) {
  const host = $('#chat-team-status');
  if (!host) return;
  if (!host.dataset.wired) {
    host.dataset.wired = '1';
    host.addEventListener('click', async event => {
      const button = event.target.closest('[data-team-action],[data-team-review],[data-team-thread]');
      if (!button || button.disabled) return;
      const panel = button.closest('.chat-team-panel');
      const {threadId,team} = state.chat || {};
      if (!team || panel.dataset.teamId !== team.id) return;
      button.disabled = true;
      try {
        if (button.dataset.teamThread) return await openChatInMain?.(button.dataset.teamThread);
        if (button.dataset.teamReview) {
          const reply = await api('/runs');
          const run = (reply.runs || reply).find(item => item.id === button.dataset.teamReview);
          if (!run || run.worktreeRemoved) throw Error('This workspace is no longer available.');
          if (state.chat?.threadId === threadId) showWorkspace(run);
          return;
        }
        const revision = button.dataset.revision;
        if (revision !== team.relay?.revision) throw Error('The plan has changed. Review it again.');
        await api('/teams/control', {method:'POST', body:{teamId:team.id, threadId, revision, action:button.dataset.teamAction}});
      } catch (error) {
        toast(errorMessage(error,'Could not update this team.'), 'err');
      } finally {
        button.disabled = false;
        if (state.chat?.threadId === threadId && button.dataset.teamAction) await loadChat(true);
      }
    });
    // A subagent row opening is the moment to read what it ran.
    host.addEventListener('toggle', event => {
      const row = event.target;
      if (row.matches?.('details.team-agent[open][data-agent-thread]')) loadTeamActivity(row.dataset.agentThread);
    }, true);
  }
  if (!team?.id || !Array.isArray(team.members)) {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  let panel = host.querySelector('.chat-team-panel');
  if (!panel || panel.dataset.teamId !== team.id) {
    host.innerHTML = '<details class="chat-team-panel"><summary><span class="chat-team-heading"></span><small class="chat-team-state"></small></summary><div class="chat-team-members"></div></details>';
    panel = host.querySelector('.chat-team-panel');
    panel.dataset.teamId = team.id;
  }
  const working = team.members.filter(member => /^(working|running|started|interacted|inProgress)$/i.test(member.state || '')).length;
  const headline = team.members.length
    ? `${team.members.length} teammate${team.members.length === 1 ? '' : 's'} · ${team.goal || 'Shared goal'}`
    : team.state === 'completed' ? `Team task complete · ${team.goal || 'Shared goal'}`
      : team.error ? `Team needs attention · ${team.goal || 'Shared goal'}`
        : `Planning the team · ${team.goal || 'Shared goal'}`;
  updateChatText(panel.querySelector('.chat-team-heading'), headline);
  const relay = team.relay;
  const awaiting = relay?.awaiting;
  const confirmPlan = awaiting === 'confirmation';
  const teamState = confirmPlan ? 'Review assignments' : team.error ? 'Needs attention' : working ? `${working} working`
    : team.state === 'starting' && !team.members.length ? 'Getting started'
      : team.state === 'completed' ? 'Complete' : team.state === 'failed' ? 'Needs attention' : team.state || 'Ready';
  updateChatText(panel.querySelector('.chat-team-state'), teamState);
  const signature = JSON.stringify([team.state, team.error, team.members, awaiting, relay?.revision, relay?.stops]);
  const list = panel.querySelector('.chat-team-members');
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  const emptyTeamMessage = team.error ? 'The team could not start. Open the chat for details.'
    : team.state === 'completed' ? 'The lead completed the task without starting teammates.'
      : 'The lead is splitting the work and choosing who to involve.';
  const open = new Set([...list.querySelectorAll('details.team-agent[open]')].map(row => row.dataset.memberKey));
  list.innerHTML = team.members.length ? teamMembersMarkup(team.members, { esc, open, activityFor: teamActivityFor })
    : `<p class="chat-team-planning">${esc(emptyTeamMessage)}</p>`;
  if (confirmPlan) {
    panel.open = true;
    for (const row of list.querySelectorAll('details.team-agent')) row.open = true;
  }
  if (relay?.revision) {
    const controls = document.createElement('div');
    controls.className = 'team-actions';
    const add = (action,label) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn tiny';
      button.textContent = label;
      button.dataset.teamAction = action;
      button.dataset.revision = relay.revision;
      controls.append(button);
    };
    if (confirmPlan) add('confirm','Create worktrees and start');
    if (awaiting === 'lead') add('lead','Stop lead');
    if (['lead','planning','confirmation','launching','workers','stopping','stopping-lead'].includes(awaiting)) add('team','Stop team');
    if (team.error || relay.stops?.length) {
      const status = document.createElement('span');
      status.textContent = [team.error, ...(relay.stops || []).map(stop => stop.name + ' · ' + (stop.error || stop.status))].filter(Boolean).join(' / ');
      controls.append(status);
    }
    if (controls.childElementCount) list.prepend(controls);
  }
  for (const row of list.querySelectorAll('details.team-agent[open][data-agent-thread]')) loadTeamActivity(row.dataset.agentThread);
}

// What a subagent ran, read from its own thread and shown inside its row.
function teamActivityFor(member) {
  const cached = member.agentThreadId ? memberActivity.get(member.agentThreadId) : null;
  return activityMarkup(cached?.messages, { esc, loading: Boolean(cached?.loading), error: cached?.error || '' });
}

function loadTeamActivity(id) {
  const cached = memberActivity.get(id);
  if (!id || !state.connected || cached?.loading || (cached?.messages && Date.now() - cached.at < 4000)) return;
  memberActivity.set(id, { ...(cached || {}), loading: true, at: cached?.at || 0 });
  const paint = () => {
    const body = [...$$('[data-activity-for]')].find(el => el.dataset.activityFor === id);
    const member = state.chat?.team?.members?.find(item => item.agentThreadId === id);
    if (body && member) body.innerHTML = teamActivityFor(member);
  };
  paint();
  api(`/live?id=${encodeURIComponent(id)}`)
    .then(payload => memberActivity.set(id, { messages: normalizeMessages(payload), at: Date.now() }))
    .catch(error => memberActivity.set(id, { error: errorMessage(error, "This subagent's activity could not be read."), at: Date.now() }))
    .finally(paint);
}

function renderPersistentProcesses(data) {
  const manager = $('#chat-process-manager');
  const list = $('#chat-process-list');
  if (!manager || !list) return;
  const processes = (data?.messages || []).filter(item => item.role === 'tool' && item.persistent &&
    /^(running|in.?progress|background process started)$/i.test(item.status || ''));
  manager.hidden = !processes.length;
  setText('#chat-process-count', String(processes.length));
  if (!processes.length) {
    list.replaceChildren();
    $('#chat-processes-popout').hidden = true;
    $('#chat-processes-btn')?.setAttribute('aria-expanded', 'false');
    return;
  }
  const signature = JSON.stringify(processes.map(item => [item.id, item.command, item.cwd, item.status, item.processId]));
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.innerHTML = processes.map(item => {
    const itemId = String(item.id || '').replace(/^activity:/, '');
    const canStop = /^\d+$/.test(String(item.processId));
    const command = (item.command || 'Long-running process').split(/\r?\n/, 1)[0];
    return `<article class="chat-process-row"><div class="chat-process-copy"><strong>${esc(command)}</strong><small>${esc(item.cwd || 'Working folder unavailable')}</small><small>${item.processId ? `Process ${esc(item.processId)} · ` : ''}${esc(item.status)}</small></div>
      <button type="button" class="btn danger tiny" data-stop-process="${esc(itemId)}" ${canStop ? '' : 'disabled title="The runtime did not expose a stoppable process ID"'}>Stop</button></article>`;
  }).join('');
}

function compactModelLabel(id) {
  const entry = allModels().find(model => model.id === id);
  const name = entry?.displayName || id || '';
  return name.replace(/^\[[^\]]+\]\s*/, '') || 'this model';
}

let compactionFadeTimer = null;
let compactionHideTimer = null;
let lastActiveCompactionKey = '';

function renderChatCompaction(data) {
  const host = $('#chat-compaction');
  if (!host) return;
  clearTimeout(compactionFadeTimer);
  clearTimeout(compactionHideTimer);
  const compact = data?.compaction;
  if (!compact) {
    host.hidden = true;
    host.classList.remove('is-fading', 'is-active', 'is-error');
    host.replaceChildren();
    return;
  }
  const key = `${data?.threadId || 'draft'}:${compact.startedAt || ''}:${compact.endedAt || ''}`;
  const provider = String(data.provider || threadProvider(data) || modelProviderFromId(compact.model || data.model) || 'agent');
  const model = compactModelLabel(compact.model || data.model || '');
  if (compact.active) {
    lastActiveCompactionKey = key.split(':').slice(0, 2).join(':');
    host.hidden = false;
    host.classList.remove('is-fading', 'is-error');
    host.classList.add('is-active');
    host.textContent = `${providerLabel(provider)} is compacting context with ${model}…`;
    host.title = '';
    return;
  }
  if (compact.error) {
    host.hidden = false;
    host.classList.remove('is-fading', 'is-active');
    host.classList.add('is-error');
    host.textContent = `Context compaction failed for ${model}: ${compact.error}`;
    host.title = toDate(compact.endedAt) ? `Last compacted ${usageDate(compact.endedAt)}` : '';
    return;
  }
  const endedAgo = compact.endedAt ? Date.now() - new Date(compact.endedAt).getTime() : Infinity;
  const justFinished = lastActiveCompactionKey === key.split(':').slice(0, 2).join(':') || (endedAgo >= 0 && endedAgo < 4000);
  if (!justFinished) {
    host.hidden = true;
    host.classList.remove('is-fading', 'is-active', 'is-error');
    return;
  }
  host.hidden = false;
  host.classList.remove('is-active', 'is-error', 'is-fading');
  host.textContent = `Context compacted by ${model}. Continuing with refreshed context.`;
  host.title = toDate(compact.endedAt) ? `Last compacted ${usageDate(compact.endedAt)}` : '';
  compactionFadeTimer = setTimeout(() => {
    host.classList.add('is-fading');
    compactionHideTimer = setTimeout(() => {
      host.hidden = true;
      host.classList.remove('is-fading');
      lastActiveCompactionKey = '';
    }, 600);
  }, 2600);
}

// The theme accent as "r,g,b" for canvas drawing.
function accentRgb() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '236,238,240';
}

function renderChatSessionMeta(data, sessionLabel) {
  const subtitle = $('#chat-sub');
  const sessionName = subtitle.querySelector('.chat-session-name');
  const sessionMeta = subtitle.querySelector('.chat-session-meta');
  const modelMeta = sessionMeta.querySelector('.chat-session-model');
  const effortMeta = sessionMeta.querySelector('.chat-session-effort');
  const activeModel = data?.model || (data?.threadId ? '' : state.selectedModel);
  const recordedEffort = typeof data?.reasoningEffort === 'string' ? data.reasoningEffort : null;
  const control = $('#chat-reasoning-control');
  const selectedEffort = !control?.hidden ? chatEfforts[$('#chat-reasoning').valueAsNumber]?.value ?? '' : null;
  const effort = recordedEffort ?? (selectedEffort !== null ? (selectedEffort || 'default') : null);
  const effortLabel = effort == null ? '' : effort === 'default'
    ? 'Default'
    : effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);
  // Titles read as in the chat list; the full first prompt stays in the tooltip.
  const shownLabel = cleanChatTitle(sessionLabel, 'Chat');
  sessionName.textContent = shownLabel;
  sessionName.title = sessionLabel;
  // One compact row: the chat's title is the heading, model and effort follow.
  const heading = $('#view-chat .chat-title-group h1');
  if (heading) { heading.textContent = shownLabel; heading.title = sessionLabel || ''; }
  // Figma v2: the subtitle names the agent and the folder ("Claude Code ·
  // intelli-link-desktop"); the model and effort live in the composer.
  const provider = data?.provider || (activeModel ? modelProviderFromId(activeModel) : '');
  const folder = String(data?.cwd || state.chat?.cwd || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
  modelMeta.textContent = [provider ? agentName(provider) : '', folder].filter(Boolean).join(' · ');
  modelMeta.title = activeModel ? compactModelLabel(activeModel) : '';
  effortMeta.textContent = '';
  const chatInput = $('#chat-input');
  if (chatInput) chatInput.placeholder = (data?.messages?.length || data?.threadId) ? 'Reply…' : 'Message your agent…';
  effortMeta.title = effortLabel ? `Reasoning: ${effortLabel}` : '';
  sessionMeta.title = recordedEffort && effortLabel
    ? `Last sent reasoning level: ${effortLabel}`
    : effortLabel ? `Selected reasoning level: ${effortLabel}` : modelMeta.textContent;
  const metaLabel = [modelMeta.textContent, effortMeta.textContent].filter(Boolean).join(' · ');
  subtitle.setAttribute('aria-label', [sessionLabel, metaLabel].filter(Boolean).join(' · '));
  subtitle.title = subtitle.getAttribute('aria-label');
}

function refreshChatUserMessageDisclosures() {
  const pairs = [];
  for (const bubble of document.querySelectorAll('#chat-transcript .chat-msg.me .chat-bubble')) {
    const row = bubble.closest('.chat-msg');
    if (row) pairs.push([row, bubble]);
  }
  if (pairs.length) syncChatUserMessageDisclosures(pairs);
}

let renderedChatModelSignature = '';
let chatHistoryBefore = null;
let chatHistoryThreadId = '';
let chatHistoryFrozenByScroll = false;
// The history page each chat was left on, newest first, capped like page memory.
const CHAT_HISTORY_KEY = 'il-chat-history';
function chatHistoryMemory() {
  try { const map = JSON.parse(store.get(CHAT_HISTORY_KEY, '{}')); return map && typeof map === 'object' ? map : {}; }
  catch { return {}; }
}
function rememberChatHistory(threadId, entry) {
  const map = chatHistoryMemory();
  if (entry) map[threadId] = { ...entry, savedAt: Date.now() };
  else delete map[threadId];
  const kept = Object.entries(map).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)).slice(0, 36);
  store.set(CHAT_HISTORY_KEY, JSON.stringify(Object.fromEntries(kept)));
}
const savedChatHistoryBefore = threadId => {
  const value = chatHistoryMemory()[threadId]?.before;
  return Number.isInteger(value) && value >= 0 ? value : null;
};

// The pager is kept and updated in place, so focus on Older/Newer survives a poll.
function renderChatHistoryPager(host, snapshot) {
  const start = Number(snapshot?.messageStart);
  const end = Number(snapshot?.messageEnd);
  const count = Number(snapshot?.messageCount);
  const jump = $('#chat-scroll-bottom');
  if (jump) {
    const behind = count > end;
    if (behind) jump.dataset.latest = 'Latest';
    else delete jump.dataset.latest;
    jump.hidden = !behind && $('#chat-messages')?.dataset.userScrolledUp !== 'true';
    jump.setAttribute('aria-label', behind ? 'Jump to latest' : 'Scroll to bottom');
  }
  let pager = host.querySelector('.chat-history-pager');
  const cut = Boolean(state.chat?.historyTruncated);
  if (!Number.isInteger(start) || !Number.isInteger(end) || !Number.isInteger(count) || (count <= end - start && !cut)) {
    pager?.remove();
    return;
  }
  if (!pager) {
    pager = document.createElement('div');
    pager.className = 'chat-history-pager';
    pager.setAttribute('role', 'navigation');
    pager.setAttribute('aria-label', 'Conversation history pages');
    const label = document.createElement('span');
    const older = document.createElement('button');
    older.type = 'button';
    older.id = 'chat-history-older';
    older.className = 'btn tiny';
    older.textContent = 'Older';
    older.addEventListener('click', () => openChatHistoryPage(Number(pager.dataset.start)));
    const newer = document.createElement('button');
    newer.type = 'button';
    newer.id = 'chat-history-newer';
    newer.className = 'btn tiny';
    newer.textContent = 'Newer';
    newer.addEventListener('click', () => openChatHistoryPage(Math.min(Number(pager.dataset.count), Number(pager.dataset.end) + CHAT_VISIBLE_LIMIT)));
    pager.append(older, label, newer);
  }
  pager.dataset.start = String(start);
  pager.dataset.end = String(end);
  pager.dataset.count = String(count);
  pager.querySelector('span').textContent = `Messages ${start + 1}–${end} of ${count}${cut && start === 0 ? ' · older messages are not loaded' : ''}`;
  pager.querySelector('#chat-history-older').disabled = start === 0;
  pager.querySelector('#chat-history-newer').disabled = end >= count;
  if (host.firstChild !== pager) host.prepend(pager);
}

async function openChatHistoryPage(before, latest = false) {
  const threadId = state.selected || state.chat?.threadId;
  if (!threadId || !state.connected) return;
  chatHistoryThreadId = threadId;
  chatHistoryBefore = before >= Number(state.chat?.messageCount) ? null : before;
  chatHistoryFrozenByScroll = false;
  rememberChatHistory(threadId, chatHistoryBefore === null ? null : { before: chatHistoryBefore, auto: false });
  chatRevision++;
  const scroller = $('#chat-messages');
  if (scroller) scroller.dataset.userScrolledUp = 'true';
  // A poll already in flight would make loadChat return at once and lose the click.
  for (let waited = 0; chatFetchPending && waited < 3000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
  await loadChat(true);
  if (latest || state.chat?.threadId !== threadId) return;
  if (scroller) scroller.scrollTop = 0;
  savePageMemory('chat');
}

// True while a pane and the main view trade chats: for that moment both show the same one.
let paneSwapping = false;

function renderChat() {
  const perfStart = performance.now();
  if (!paneSwapping && state.currentView === 'chat') paneDock?.dropChatPane(state.chat?.threadId);
  // Same source of truth as the Chats list just below: refresh the per-row
  // Working marks in the Projects sidebar too (this also runs updateSidebarWork).
  updateSessionDots();
  renderChatHistory();
  window.__perfTrace?.push({ name: 'renderChatHistory', ms: performance.now() - perfStart });
  const host = $('#chat-transcript');
  const scroller = $('#chat-messages');
  ensureTranscriptScrollTracking(scroller);
  if (scroller && !scroller.dataset.userDisclosureObserver && typeof ResizeObserver === 'function') {
    scroller.dataset.userDisclosureObserver = 'true';
    let disclosureRaf = 0;
    new ResizeObserver(() => {
      if (disclosureRaf || document.hidden || state.currentView !== 'chat') return;
      disclosureRaf = requestAnimationFrame(() => {
        disclosureRaf = 0;
        if (!document.hidden && state.currentView === 'chat') refreshChatUserMessageDisclosures();
      });
    }).observe(scroller);
  }
  const data = state.chat;
  paneDock?.syncTerminalChat?.();
  syncWorkspaceTarget();
  paneDock?.syncAgentCommands?.();
  const messages = chatMessages();
  // The composer names the model this chat records; refresh it whenever the
  // chat, its provider or its model changes, not only when providers reload.
  const modelSignature = [data?.threadId, data?.provider, data?.model, data?.accountId, data?.reasoningEffort, data?.observedPermission, data?.state, state.selectedModel].join('|');
  if (modelSignature !== renderedChatModelSignature) {
    renderedChatModelSignature = modelSignature;
    renderChatModelSelect();
    accountsController?.render();
  }
  if (!messages.length) {
    const jump = $('#chat-scroll-bottom');
    if (jump) { delete jump.dataset.latest; jump.hidden = true; }
  }
  renderChatCompaction(data);
  renderTeamStatus(data?.team);
  renderMessageQueue(data);
  renderPersistentProcesses(data);
  const selectedThread = threadById(data?.threadId || state.selected);
  const hasExistingConversation = Boolean(data?.threadId || selectedThread);
  const cwd = data?.cwd || selectedThread?.cwd || selectedThread?.workingDirectory || selectedThread?.directory || (!hasExistingConversation ? chatFolder({ chat: data, chatCwd: state.chatCwd, defaultFolder: homeFolder() }) : '') || '';
  const cwdLabel = cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd || (hasExistingConversation ? 'Folder unavailable' : 'Choose a working folder');
  setText('#chat-active-cwd', cwdLabel);
  updateChangesAction(data,cwd);
  $('#chat-cwd-badge').title = cwd || cwdLabel;
  $('#chat-cwd-badge').setAttribute('aria-label', cwd ? `Working folder: ${cwd}` : cwdLabel);
  accountsController?.renderChip?.();
  const working = Boolean(data && ['working', 'responding', 'running'].includes(String(data.state || '').toLowerCase()));
  const chip = $('#chat-chip');

  if (!state.connected) {
    chip.hidden = false;
    setChip(chip, 'Offline', 'offline');
  } else if (state.chatBusy || working) {
    chip.hidden = false;
    setChip(chip, 'Responding', 'connecting', true);
  } else {
    const provider = String(data?.provider || threadProvider(data) || modelProviderFromId(data?.model || state.selectedModel));
    const activeProvider = providerById(provider);
    const ready = Boolean(activeProvider?.chatReady ?? activeProvider?.connected);
    chip.hidden = false;
    setChip(chip, `${providerLabel(provider)} · ${ready ? 'Ready' : 'Unavailable'}`, ready ? 'active' : 'offline');
    const account = provider === 'codex' ? (state.codexAccount?.plan || '')
      : provider === 'claude' ? (claudeState()?.authMethod || '') : '';
    chip.title = account ? `${providerLabel(provider)} account: ${account}` : `${providerLabel(provider)} provider status`;
  }
  $('#chat-service-pill').hidden = Boolean(state.connected);
  updateStopControls();

  const sessionLabel = data?.threadId ? (selectedThread?.title || data.title || 'Continuing conversation') : 'New conversation';
  renderChatSessionMeta(data, sessionLabel);

  const error = $('#chat-error');
  if (error && mountedDraft === directDraft) {
    const model = data?.model || state.selectedModel || 'default';
    const isLimit = /(?:rate|usage)[ _-]*limit|quota|too many requests|out of.*(?:messages|tokens|credits)|requires (?:usage )?credits/i.test(data?.error || '');
    const staleLimit = isLimit && modelProviderFromId(model) === 'codex'
      && (modelProviderFromId(model) !== String(data?.provider || 'codex') || hasAvailableCodexUsage());
    const message = staleLimit ? '' : data?.error || '';
    updateChatText(error, message);
    error.classList.toggle('error', Boolean(data?.error));
  }

  const status = $('#chat-working');
  status.hidden = !state.connected || !(working || state.chatBusy);
  const latest = messages.at(-1);
  const activity = latest?.role === 'tool' && (latest.status === 'Running' || latest.text?.endsWith(' started'))
    ? latest.text?.replace(/ started$/, '') : '';
  const label = working || state.chatBusy ? 'Working…' : 'Idle';
  status.title = activity || '';
  writeActivityLabel(status, !status.hidden, label);
  if (!host) return;
  if (!messages.length && state.chatBusy && host.querySelector('[data-optimistic]')) return;
  const startAgents = state.connected && !data?.threadId ? chatStartAgents({
    providers: state.providers || [],
    models: allModels(),
    selectedModel: state.selectedModel,
    providerOf: modelProviderFromId,
    lastModel: Object.fromEntries(['claude', 'codex', 'opencode'].map(id => [id, store.get(`il-model-${id}`, '')])),
    blocked: modelOutOfUsage,
  }) : [];
  // A new chat never starts on a model that is out of usage: the first agent
  // that can still run is picked instead.
  if (!data?.forkPending && startAgents.length && state.selectedModel && modelOutOfUsage(modelProviderFromId(state.selectedModel), state.selectedModel)) {
    const usable = startAgents.find(agent => !agent.blocked);
    if (usable && usable.model !== state.selectedModel) { queueMicrotask(() => selectModel(usable.model)); }
  }
  const emptyKey = 'empty:' + data?.threadId + ':' + data?.historyUnavailable + ':' + state.connected + ':' + chatFolder({ chat: data, chatCwd: state.chatCwd, defaultFolder: homeFolder() }) + ':' + recentFolderChoices(3).join('|') + ':' + startAgents.map(a => a.model + a.selected + a.blocked).join('|');
  if (!messages.length && state.chatKey === emptyKey && host.querySelector('.chat-empty')) return;
  state.chatKey = messages.length ? '' : emptyKey;

  if (!messages.length && state.connected && !data?.threadId) {
    // Minimal start: three recent projects and a way to pick another folder.
    const current = folderKey(chatFolder({ chat: data, chatCwd: state.chatCwd, defaultFolder: homeFolder() }));
    const folders = recentFolderChoices(3);
    const check = '<svg class="chat-start-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    host.innerHTML = `
      <div class="chat-empty chat-start">
        <div class="chat-start-head"><strong>New conversation</strong><p>${startAgents.length > 1 ? 'Pick an agent and a folder, then describe the task.' : 'Pick a folder, then describe the task.'}</p></div>
        ${startAgents.length > 1 ? `<div class="chat-start-agents" role="radiogroup" aria-label="Agent">${startAgents.map(agent => `<button type="button" class="chat-start-agent${agent.selected ? ' is-selected' : ''}" role="radio" aria-checked="${agent.selected}" data-start-model="${esc(agent.model)}"><span class="chat-start-agent-logo">${providerLogoMarkup(agent.id)}</span><span class="chat-start-agent-copy"><strong>${esc(agent.name)}</strong><small>${esc(agent.label)}${agent.blocked ? ' · out of usage' : ''}</small></span>${agent.selected ? check : ''}</button>`).join('')}</div>` : ''}
        <div class="chat-start-card" role="group" aria-label="Project folder">
          ${folders.map(path => {
            const selected = folderKey(path) === current;
            return `<button type="button" class="chat-start-folder${selected ? ' is-selected' : ''}" data-start-folder="${esc(path)}" title="${esc(path)}" aria-pressed="${selected}">${icon('folder')}<span>${esc(basename(path) || path)}</span>${selected ? '<svg class="chat-start-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ''}</button>`;
          }).join('')}
          <button type="button" class="chat-start-other" data-start-folder-pick>${folders.length ? 'Choose another folder…' : 'Choose a project folder…'}</button>
        </div>
      </div>`;
  } else if (!messages.length && data?.threadId) {
    host.innerHTML = `<div class="chat-empty" role="status"><strong>${data.historyUnavailable ? 'Transcript unavailable' : 'No messages loaded'}</strong>
      <p>Check the provider connection or retry this conversation.</p>
      <button type="button" class="btn" data-retry-history>Retry</button></div>`;
    host.querySelector('[data-retry-history]').onclick = () => loadChat();
  } else if (!messages.length) {
    host.innerHTML = `
      <div class="chat-empty">
        <img src="mascot-ui.png" alt="" />
        <strong>${state.connected ? 'Your agent is ready' : 'Start your private runtime'}</strong>
        <p>${state.connected
        ? 'Ask for a change, a review or a status update. Everything stays on this machine.'
        : 'Intelli-Link runs your agents privately in the app — no console, no ports, no tokens.'}</p>
        ${state.connected ? `
          <div class="chat-suggests">
            <button class="suggest" data-suggest="Summarise what changed in this workspace today.">Summarise today</button>
            <button class="suggest" data-suggest="Run the test suite and fix any failures you find.">Run the tests</button>
            <button class="suggest" data-suggest="Review the current diff and list the riskiest changes.">Review the diff</button>
          </div>` : `
          <div class="chat-pills">
            <span>${icon('link')}Local agent service</span>
            <span>${icon('sessions')}Live sessions</span>
            <span>${icon('voice')}Voice ready</span>
          </div>
          <button class="btn primary" data-action="connect">Start runtime</button>`}
      </div>`;
  } else {
    const transcriptStart = performance.now();
    renderTranscriptRows(host, scroller, { threadId: data?.threadId, provider: data?.provider, messages, working, busy: state.chatBusy });
    window.__perfTrace?.push({ name: 'renderTranscriptRows', ms: performance.now() - transcriptStart, count: messages.length });
    renderChatHistoryPager(host, data);
  }
  window.__perfTrace?.push({ name: 'renderChat', ms: performance.now() - perfStart, count: messages.length });
}

// The message rows of a transcript: the main chat and each docked chat draw
// theirs here, so both look and behave the same. Rows are kept and updated in
// place, so scroll position, open tool rows and text selection survive.
// busy: a message is being sent from this chat's composer.
// The first two times an agent starts a command, point at the Terminal pane.
window.addEventListener('resize', () => hideCallout({instant:true}));
const terminalHint = createTerminalHint({
  count: () => Number(store.get('il-terminal-hint', '0')) || 0,
  save: shown => store.set('il-terminal-hint', shown),
  isDocked: () => Boolean(paneDock?.isDocked('terminal')),
  show: () => {
    const button = $('#tb-split-btn');
    if (!button) return;
    showCallout({
      rect: getZoomedRect(button),
      viewportWidth: getZoomedViewport().width,
      text: 'Commands your agents run are listed in the Terminal pane, per chat. Open it from Split view.',
      actionLabel: 'Open Terminal',
      onAction: () => paneDock?.open('terminal'),
    });
  },
});

// A Thought process draws only when opened. Old long ones arrive as a preview (reasoningTotal says how long the
// full text is); opening one shows the preview at once and swaps in the full text when it has loaded.
const thinkingText = new WeakMap();
function fillThinking(thinking) {
  const meta = thinkingText.get(thinking);
  if (!meta) return;
  const body = thinking.querySelector('.chat-thinking-body');
  if (body.textContent !== meta.shown) body.textContent = meta.shown;
  if (meta.total <= meta.shown.length || meta.loading) return;
  meta.loading = true;
  api(`/chat/reasoning?threadId=${encodeURIComponent(meta.threadId)}&id=${encodeURIComponent(meta.id)}`)
    .then(result => {
      if (thinkingText.get(thinking) !== meta || typeof result?.reasoning !== 'string' || result.reasoning.length < meta.shown.length) return;
      meta.shown = result.reasoning;
      meta.total = 0;
      if (thinking.open) fillThinking(thinking);
    })
    .catch(() => {})
    .finally(() => { meta.loading = false; });
}

function renderTurnActivityRow(wrap, group, { threadId, working, busy }) {
  let changed = false;
  const stepsEl = wrap.querySelector('.turn-steps');
  const details = wrap.querySelector('.turn-activity');
  const titleEl = wrap.querySelector('.turn-activity-title');
  const metaEl = wrap.querySelector('.turn-activity-meta');
  const listEl = wrap.querySelector('.turn-activity-list');

  // Persistent checklist card (only shown when the agent emitted structured steps).
  const steps = group.steps || [];
  const stepsSig = steps.length ? JSON.stringify(steps) : '';
  if (stepsEl.dataset.sig !== stepsSig) {
    stepsEl.dataset.sig = stepsSig;
    stepsEl.hidden = !steps.length;
    if (steps.length) {
      const marks = { done: '✓', in_progress: '⠿', failed: '✕', pending: '○' };
      stepsEl.replaceChildren(...steps.map(step => {
        const li = document.createElement('li');
        li.className = `turn-step is-${step.status}`;
        const mark = document.createElement('span');
        mark.className = 'turn-step-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = marks[step.status] || '○';
        const title = document.createElement('span');
        title.className = 'turn-step-title';
        title.textContent = step.title;
        li.append(mark, title);
        return li;
      }));
    } else {
      stepsEl.replaceChildren();
    }
    changed = true;
  }

  // Collapsible action list (hidden only if the group carried steps with zero actions).
  details.hidden = !group.entries.length;
  if (!group.entries.length) return changed;

  details.classList.toggle('is-active', Boolean(group.active));
  const elapsedMs = group.startedAt
    ? (group.active ? Math.max(0, Date.now() - group.startedAt) : Math.max(0, group.endedAt - group.startedAt))
    : 0;
  const elapsedText = formatElapsed(elapsedMs);
  const countText = `${group.entries.length} ${group.entries.length === 1 ? 'step' : 'steps'}`;
  changed = updateChatText(titleEl, activitySummary(group)) || changed;
  changed = updateChatText(metaEl, [elapsedText || countText].filter(Boolean).join(' · ')) || changed;

  // Native details owns disclosure state. Provider snapshots must never reopen it.
  const existing = new Map();
  for (const child of listEl.children) existing.set(child.dataset.actionKey, child);
  const keepKeys = new Set();

  group.entries.forEach(({ message, index, action }, entryIdx) => {
    if (working && !state.chat?.providerHistory && window.innerWidth >= 1000) terminalHint.note(message);
    const actionKey = JSON.stringify([threadId, message.id || index]);
    keepKeys.add(actionKey);
    let item = existing.get(actionKey);
    if (!item) {
      item = document.createElement('details');
      item.className = 'turn-action';
      item.dataset.actionKey = actionKey;
      item.innerHTML =
        '<summary class="turn-action-row">' +
          '<span class="turn-action-verb"></span>' +
          '<span class="turn-action-badge" hidden></span>' +
          '<span class="turn-action-target"></span>' +
          '<span class="turn-action-counts" hidden></span>' +
          '<span class="turn-action-status" hidden></span>' +
          '<span class="turn-action-chevron" aria-hidden="true"></span>' +
        '</summary>' +
        '<pre class="turn-action-output"></pre>';
      changed = true;
    }
    if (listEl.children[entryIdx] !== item) listEl.insertBefore(item, listEl.children[entryIdx] || null);
    item.classList.toggle('is-active', Boolean(working && action.active));
    item.classList.toggle('is-failed', Boolean(action.failed));

    const verbEl = item.querySelector('.turn-action-verb');
    const badgeEl = item.querySelector('.turn-action-badge');
    const targetEl = item.querySelector('.turn-action-target');
    const countsEl = item.querySelector('.turn-action-counts');
    const statusEl = item.querySelector('.turn-action-status');
    const summaryEl = item.querySelector('summary');

    verbEl.hidden = !action.verb;
    if (action.verb) changed = updateChatText(verbEl, action.verb) || changed;

    badgeEl.hidden = !action.badge;
    if (action.badge) {
      badgeEl.className = `turn-action-badge${action.ext ? ` is-${action.ext}` : ''}`;
      changed = updateChatText(badgeEl, action.badge) || changed;
    }

    changed = updateChatText(targetEl, action.target) || changed;
    summaryEl.title = action.detail || action.target;

    const hasCounts = Number.isFinite(action.added) || Number.isFinite(action.removed);
    countsEl.hidden = !hasCounts;
    if (hasCounts) {
      const sig = `${action.added ?? ''}:${action.removed ?? ''}`;
      if (countsEl.dataset.sig !== sig) {
        countsEl.dataset.sig = sig;
        countsEl.replaceChildren();
        if (Number.isFinite(action.added)) {
          const add = document.createElement('span');
          add.className = 'turn-action-added';
          add.textContent = `+${action.added}`;
          countsEl.append(add);
        }
        if (Number.isFinite(action.removed)) {
          const rem = document.createElement('span');
          rem.className = 'turn-action-removed';
          rem.textContent = `-${action.removed}`;
          countsEl.append(rem);
        }
      }
    }

    const statusLabel = action.exitCode != null && action.exitCode !== 0
      ? `Exited with code ${action.exitCode}`
      : action.failed ? 'Failed' : '';
    statusEl.hidden = !statusLabel;
    if (statusLabel) changed = updateChatText(statusEl, statusLabel) || changed;

    const instruction = action.kind === 'instruction';
    const updateOutput = () => paintCode(
      item.querySelector('pre'),
      instruction
        ? message.text
        : (message.output || message.command)
          ? terminalText(message) || item.dataset.transcript || (item.dataset.loaded === 'done' ? 'No recorded output for this step.' : 'Reading session transcript…')
          : message.text,
    );
    item.ontoggle = () => {
      if (!item.open) return;
      updateOutput();
      if (!working && !busy) loadRecordedOutput(item, threadId, message);
    };
    if (item.open) changed = updateOutput() || changed;
  });

  for (const [key, node] of existing) if (!keepKeys.has(key)) node.remove();
  return changed;
}

function renderTranscriptRows(host, scroller, { threadId, provider, messages, working, busy }) {
  const perfParts = window.__perfTrace ? { provider: 0, create: 0, insert: 0, when: 0, selection: 0, userText: 0, markdown: 0, disclosure: 0, thinking: 0, timestamp: 0, other: 0 } : null;
  const wasFollowing = scroller && scroller.dataset.userScrolledUp !== 'true'
    && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 40;
  const data = { threadId };
  const disclosureQueue = [];
  if (!host.dataset.thinkingWired) {
    host.dataset.thinkingWired = '1';
    host.addEventListener('toggle', event => {
      if (event.target.classList?.contains('chat-thinking') && event.target.open) fillThinking(event.target);
    }, true);
  }
  let inner = host.querySelector('.chat-inner');
  if (!inner) {
    inner = document.createElement('div');
    inner.className = 'chat-inner';
    host.replaceChildren(inner);
  }
  const grouped = groupTranscriptItems(messages, { threadId: data?.threadId, working });
  const keys = grouped.map(item => item.key);
  const visibleKeys = new Set(keys);
  const anchor = !wasFollowing && scroller?.dataset.userScrolledUp === 'true'
    ? [...inner.children].find(row => visibleKeys.has(row.dataset.key) && row.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top) : null;
  const anchorY = anchor?.getBoundingClientRect().top;
  const rows = new Map();
  for (const row of inner.children) rows.set(row.dataset.key, row);
  const selection = window.getSelection();
  const selectionAnchor = selection && !selection.isCollapsed ? selection.anchorNode : null;
  const optimistic = inner.querySelector('[data-optimistic]');
  if (optimistic) {
    const match = grouped.findIndex(item => item.type === 'message' && /user|human/.test(item.message.role)
      && item.message.text === optimistic.dataset.messageText && !rows.has(item.key));
    if (match >= 0) {
      optimistic.dataset.key = keys[match];
      delete optimistic.dataset.optimistic;
      rows.delete(undefined);
      rows.set(keys[match], optimistic);
    }
  }
  for (const [key, row] of rows) if (!visibleKeys.has(key)) row.remove();
  let changed = false;
  grouped.forEach((item, domIndex) => {
    const rowStarted = perfParts ? performance.now() : 0;
    const key = item.key;
    let row = rows.get(key);
    if (item.type === 'activity') {
      if (!row || !row.classList.contains('turn-activity-wrap')) {
        row?.remove();
        row = document.createElement('div');
        row.className = 'turn-activity-wrap';
        row.dataset.key = key;
        row.innerHTML =
          '<ul class="turn-steps" hidden aria-label="Agent steps"></ul>' +
          '<details class="turn-activity">' +
            '<summary class="turn-activity-head">' +
              '<span class="turn-activity-title"></span>' +
              '<span class="turn-activity-meta"></span>' +
              '<span class="turn-activity-chevron" aria-hidden="true"></span>' +
            '</summary>' +
            '<div class="turn-activity-list"></div>' +
          '</details>';
        const details = row.querySelector('.turn-activity');
        details.addEventListener('toggle', () => {
          if (!details.open) for (const step of details.querySelectorAll('details[open]')) step.open = false;
        });
        changed = true;
      }
      if (inner.children[domIndex] !== row) inner.insertBefore(row, inner.children[domIndex] || null);
      changed = renderTurnActivityRow(row, item, { threadId: data?.threadId, working, busy }) || changed;
      if (perfParts) perfParts.other += performance.now() - rowStarted;
      return;
    }
    const { message, index } = item;
    if (message.role === 'compaction') {
      if (!row) {
        row = document.createElement('div');
        row.className = 'chat-compact-marker';
        row.dataset.key = key;
        changed = true;
      }
      const at = toDate(message.at);
      const label = at && Number.isFinite(at.getTime())
        ? 'Context compacted · ' + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'Context compacted';
      if (row.textContent !== label) { row.textContent = label; changed = true; }
      if (inner.children[domIndex] !== row) inner.insertBefore(row, inner.children[domIndex] || null);
      return;
    }
    const user = /user|human/.test(message.role);
    const providerStarted = perfParts ? performance.now() : 0;
    const prov = resolveMessageProvider(message, index, messages, provider);
    if (perfParts) perfParts.provider += performance.now() - providerStarted;
    if (!row) {
      const createStarted = perfParts ? performance.now() : 0;
      const next = document.createElement('div');
      next.className = user ? `chat-msg me provider-${prov}` : `chat-msg agent provider-${prov}`;
      next.dataset.provider = prov;
      next.dataset.key = key;
      next.innerHTML =
        (user ? '<span class="chat-avatar me">' + esc(initials(state.name)) + '</span>'
          : `<span class="chat-avatar is-provider" title="${esc(providerLabel(prov))}">${providerLogoMarkup(prov)}</span>`) +
        '<div class="chat-message-content">' +
        (user ? '' : '<details class="chat-thinking" hidden><summary>' + icon('spark') + '<span>Thought process</span></summary><div class="chat-thinking-body"></div></details>') +
        '<div class="called-skills" hidden></div><div class="chat-bubble"></div><div class="message-outputs"></div>' + recordedAttachmentMarkup(message.attachments, data?.threadId) + '<div class="chat-meta"><time class="chat-time"></time><button type="button" class="chat-copy" data-copy-chat title="Copy message" aria-label="Copy ' +
        (user ? 'your message' : 'agent message') + '"><svg class="ic" aria-hidden="true"><use href="#i-copy"/></svg></button>' +
        (user ? '' : '<button type="button" class="chat-copy chat-retry" data-retry-chat title="Retry: send the prompt before this reply again" aria-label="Retry this reply"><svg class="ic" aria-hidden="true"><use href="#i-refresh"/></svg></button>') +
        '</div></div>';
      row = next;
      if (perfParts) perfParts.create += performance.now() - createStarted;
      changed = true;
    } else {
      const cls = user ? `chat-msg me provider-${prov}` : `chat-msg agent provider-${prov}`;
      if (row.className !== cls) row.className = cls;
      const avatar = row.dataset.provider !== prov && row.querySelector(':scope > .chat-avatar.is-provider');
      if (avatar) { avatar.title = providerLabel(prov); avatar.innerHTML = providerLogoMarkup(prov); }
      row.dataset.provider = prov;
    }
    const insertStarted = perfParts ? performance.now() : 0;
    if (inner.children[domIndex] !== row) inner.insertBefore(row, inner.children[domIndex] || null);
    if (perfParts) perfParts.insert += performance.now() - insertStarted;
    const whenStarted = perfParts ? performance.now() : 0;
    const when = messageTimestamp(message);
    if (perfParts) perfParts.when += performance.now() - whenStarted;
    {
      const bubble = row.querySelector('.chat-bubble');
      const presentation = messagePresentation(message, user);
      const hasText = Boolean(presentation.text);
      const rich = hasText && (!working || index !== messages.length - 1 || user);
      let bubbleChanged = false;
      const called = row.querySelector('.called-skills');
      if (called) {
        called.hidden = !presentation.skills.length;
        const skillsKey = JSON.stringify(presentation.skills.map(skill => skill.name || skill));
        if (called.dataset.skills !== skillsKey) {
          called.dataset.skills = skillsKey;
          called.replaceChildren(...presentation.skills.map(skill => {
            const chip = document.createElement('span');
            chip.className = 'called-skill';
            chip.textContent = '/' + (skill.name || skill);
            return chip;
          }));
        }
      }
      const selecting = selectionAnchor && bubble.contains(selectionAnchor);
      if (!selecting && (row.messageText !== message.text || row.displayText !== presentation.text || row.richMessage !== rich)) {
        if (!hasText) {
          bubble.hidden = true;
          bubble.classList.remove('message-prose');
          row.querySelector('.message-outputs').replaceChildren();
        } else if (rich) {
          bubble.hidden = false;
          bubble.classList.add('message-prose');
          const markdownStarted = perfParts ? performance.now() : 0;
          renderMessage(bubble, row.querySelector('.message-outputs'), presentation.text, !user);
          if (perfParts) perfParts.markdown += performance.now() - markdownStarted;
        } else {
          const userTextStarted = perfParts ? performance.now() : 0;
          bubble.hidden = false;
          bubble.classList.remove('message-prose');
          row.querySelector('.message-outputs').replaceChildren();
          updateChatText(bubble, presentation.text);
          if (perfParts) perfParts.userText += performance.now() - userTextStarted;
        }
        row.messageText = message.text;
        row.displayText = presentation.text;
        row.richMessage = rich;
        bubbleChanged = true;
        changed = true;
      }
      if (user && bubbleChanged) {
        disclosureQueue.push([row, bubble]);
      }
      const thinkingStarted = perfParts ? performance.now() : 0;
      const thinking = row.querySelector('.chat-thinking');
      if (thinking) {
        const reasoning = message.reasoning || '';
        thinking.hidden = !reasoning;
        const known = thinkingText.get(thinking);
        const total = message.reasoningTotal || 0;
        // A snapshot that sends the same preview again, or a preview of text already loaded in full, changes nothing.
        const holdsFull = known && total > reasoning.length && known.shown.length >= total && known.shown.startsWith(reasoning);
        const unchanged = known && ((known.incoming === reasoning && known.incomingTotal === total) || holdsFull);
        if (holdsFull) { known.incoming = reasoning; known.incomingTotal = total; }
        if (reasoning && !unchanged) {
          thinkingText.set(thinking, { incoming: reasoning, incomingTotal: total, shown: reasoning, total, threadId, id: message.id });
          // A closed Thought process keeps its text in memory and is drawn when opened: reasoning is most of
          // a long chat's bytes and nobody reads it until they open it.
          if (thinking.open) fillThinking(thinking);
          else thinking.querySelector('.chat-thinking-body').replaceChildren();
          if (!thinking.dataset.seen) {
            thinking.dataset.seen = '1';
            thinking.open = false;
          }
          changed = true;
        }
        const label = thinking.querySelector('summary span');
        const nextLabel = working && !hasText ? 'Thinking…' : 'Thought process';
        if (label && label.textContent !== nextLabel) label.textContent = nextLabel;
      }
      if (perfParts) perfParts.thinking += performance.now() - thinkingStarted;
    }
    const timestampStarted = perfParts ? performance.now() : 0;
    setMessageTime(row.querySelector('time'), when);
    if (perfParts) perfParts.timestamp += performance.now() - timestampStarted;
    if (perfParts) perfParts.other += performance.now() - rowStarted;
  });
  const disclosureStarted = perfParts ? performance.now() : 0;
  syncChatUserMessageDisclosures(disclosureQueue);
  if (perfParts) perfParts.disclosure += performance.now() - disclosureStarted;
  if (perfParts) window.__perfTrace.push({ name: 'transcriptParts', ...perfParts });
  watchRecordedImages(inner);
  host.querySelector('.chat-followups')?.remove();
  if (changed && wasFollowing) followTranscript(scroller);
  else if (anchor?.isConnected) {
    const delta = anchor.getBoundingClientRect().top - anchorY;
    if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
  }
}

const chatReopenAttempts = new Set();
async function loadChat(silent = false) {
  if (!state.connected) { renderChat(); return; }
  if (state.chatBusy || chatFetchPending) return;
  chatFetchPending = true;
  const revision = chatRevision;
  const requestedThreadId = state.selected || state.chat?.threadId || '';
  if (requestedThreadId !== chatHistoryThreadId) {
    chatHistoryBefore = savedChatHistoryBefore(requestedThreadId);
    chatHistoryFrozenByScroll = Boolean(chatHistoryMemory()[requestedThreadId]?.auto);
    chatHistoryThreadId = requestedThreadId;
  }
  // A new chat lives only here until its first message; the service's
  // current chat would pull the previous conversation back in.
  if (state.chatDraft && !requestedThreadId) {
    chatFetchPending = false;
    renderChat();
    return;
  }
  try {
    const query = new URLSearchParams({ tail: String(CHAT_VISIBLE_LIMIT) });
    if (requestedThreadId) query.set('threadId', requestedThreadId);
    if (chatHistoryBefore !== null) query.set('before', String(chatHistoryBefore));
    let snapshot;
    try {
      snapshot = await api('/chat?' + query.toString());
    } catch (err) {
      // The service only serves chats opened since it started, so a chat
      // remembered from an earlier launch is opened again, once, instead of
      // polling a 404 behind an empty "New conversation".
      if (err.status !== 404 || !requestedThreadId || state.currentView !== 'chat' || chatReopenAttempts.has(requestedThreadId)) throw err;
      chatReopenAttempts.add(requestedThreadId);
      try {
        snapshot = await api('/chat/select', { method: 'POST', body: { threadId: requestedThreadId, tail: CHAT_VISIBLE_LIMIT } });
      } catch (reopenError) {
        if (reopenError.status === 401) throw reopenError;
        // The chat is gone for good: let go of it so it is not requested on
        // every refresh, and say so instead of showing a silent blank chat.
        if ((state.selected || state.chat?.threadId || '') === requestedThreadId) {
          state.selected = '';
          store.del('il-session');
          state.chat = null;
          state.chatDraft = true;
          renderChat();
          renderChatHistory();
          renderSidebarSessions();
          toast('That chat could not be opened. Pick another chat or start a new one.', 'err');
        }
        return;
      }
    }
    if (revision !== chatRevision || state.chatBusy) return;
    const currentThreadId = state.selected || state.chat?.threadId || '';
    if (currentThreadId !== requestedThreadId) return;
    if (requestedThreadId && snapshot?.threadId !== requestedThreadId) return;
    state.chat = snapshot;
    if (snapshot?.threadId) state.chatDraft = false;
    state.lastSync = Date.now();
    renderChat();
    if (state.currentView === 'chat') restorePendingPageMemory('chat');
    if (state.currentView !== 'chat') updateSessionDots();
    renderUsage();
  } catch (err) {
    if (err.status === 401) { handleAuthError(); return; }
    setChip($('#chat-chip'), 'Offline', 'offline');
    if (!silent) setText('#chat-error', err.message || 'Chat is unavailable.');
  } finally { chatFetchPending = false; }
}

function appendOptimisticChat(text) {
  const host = $('#chat-transcript');
  if (!host) return;
  if (!host.querySelector('.chat-inner')) host.innerHTML = '<div class="chat-inner"></div>';
  const inner = host.querySelector('.chat-inner');
  const row = document.createElement('div');
  const prov = resolveMessageProvider(null, -1, [], state.chat?.provider);
  row.className = `chat-msg me provider-${prov}`;
  row.dataset.provider = prov;
  row.dataset.optimistic = 'true';
  row.dataset.messageText = text;
  row.innerHTML = `<span class="chat-avatar me">${esc(initials(state.name))}</span><div class="chat-message-content"><div class="called-skills" hidden></div><div class="chat-bubble"></div><div class="message-outputs"></div><div class="chat-meta"><time class="chat-time"></time><button type="button" class="chat-copy" data-copy-chat title="Copy message" aria-label="Copy your message"><svg class="ic" aria-hidden="true"><use href="#i-copy"/></svg></button></div></div>`;
  row.querySelector('.chat-bubble').textContent = text;
  inner.append(row);
  syncChatUserMessageDisclosure(row, row.querySelector('.chat-bubble'));
  const scroller = $('#chat-messages');
  if (scroller) {
    ensureTranscriptScrollTracking(scroller);
    delete scroller.dataset.userScrolledUp;
    scroller.scrollTop = scroller.scrollHeight;
  }
}

async function submitChat() {
  const input = $('#chat-input');
  let text = input?.value.trim() || '';
  if (!text && !attachedPaths.length) { input?.focus(); return; }
  if (!state.connected) { toast('Starting the local service…', 'info'); startRuntime(false); return; }
  if (state.chatBusy || $('#chat-send').disabled) return;

    const boundSession = Boolean(state.chat?.threadId);
    const model = composerModelId() || (!boundSession ? state.selectedModel : '') || null;
  const previousChat = state.chat;
  const selectedThread = previousChat?.threadId ? threadById(previousChat.threadId) : null;
  const previousModel = previousChat?.model || selectedThread?.raw?.model || selectedThread?.raw?.modelId || '';
  const previousProvider = previousChat?.provider || modelProviderFromId(previousModel || state.selectedModel);
  const nextProvider = modelProviderFromId(model);
  const hasExistingThread = Boolean(previousChat?.threadId);
  const changedModel = Boolean(previousModel && model && previousModel.toLowerCase() !== model.toLowerCase());
  const changedProvider = Boolean(previousProvider && nextProvider !== previousProvider);
  if (hasExistingThread && (changedProvider || changedModel)) {
    const destination = changedModel ? model : providerLabel(nextProvider);
    const accepted = await askProviderSwitch(destination, previousChat.title || selectedThread?.title || 'this conversation');
    if (!accepted) return;
    const cwd = previousChat.cwd || selectedThread?.cwd || selectedThread?.workingDirectory || selectedThread?.directory || '';
    if (!cwd) {
      openNewChatDialog({ draft: text, preserveFiles: true, model });
      return;
    }
    try {
      await api('/chat/new', { method: 'POST', body: { cwd, model } });
      chatRevision++;
      state.chat = { messages: [], threadId: null, cwd, model, provider: nextProvider, state: 'idle' };
      state.chatCwd = cwd;
      state.selected = '';
      state.chatDraft = true;
      store.set('il-chat-cwd', cwd);
      store.set('il-selected-model', model);
    } catch (error) {
      toast(errorMessage(error, 'Could not start a new chat'), 'err');
      return;
    }
  }

  // Slash commands stay in the composer: /skills opens the picker, /skill <name>
  // arms a specific skill, and /stop interrupts the current turn.
  const command = text.match(/^\/([a-z][a-z-]*)(?:\s+([\s\S]+))?$/i);
  if (command) {
    const name = command[1].toLowerCase();
    const argument = (command[2] || '').trim();
    if (name === 'skills' || name === 'skill') {
      input.value = '';
      input.style.height = '';
      if (name === 'skill' && argument) {
        const skill = skillByName(argument);
        if (!skill) { toast(`No skill named “${argument}”`, 'err'); return; }
        chooseSkill(skill);
        return;
      }
      openSkills();
      return;
    }
    if (name === 'stop') {
      input.value = '';
      input.style.height = '';
      await stopChat();
      return;
    }
  }

  text = extractLeadingSkillCommands(text, state.pendingSkills);
  if (text !== input.value.trim()) {
    input.value = text;
    autosizeTextarea(input);
    renderSkillChip();
  }
  if (!text && !attachedPaths.length) { input.value = ''; autosizeTextarea(input); return; }

  // Offer a skill that matches the request, but only after the user accepts.
  if (!state.pendingSkills.length) {
    const suggested = suggestSkill(text);
    if (suggested) {
      const accepted = await askSkillSuggestion(suggested, text);
      if (accepted == null) return;
      if (accepted) {
        state.pendingSkills.push(suggested);
        renderSkillChip();
      } else {
        state.dismissedSkills.add(suggested.name);
      }
    }
  }

  const selectedSkills = state.pendingSkills;
  const skills = selectedSkills.map(skill => ({ name: skill.name, path: skill.path || null }));
  const skillCommands = skills.map(skill => `/${skill.name}`).join(' ');
  const sentText = skillCommands ? `${skillCommands}\n${text}` : text;

  state.chatBusy = true;
  input.value = '';
  input.style.height = '';
  const files = attachedPaths.slice();
  chatRevision++;
  renderChat();
  updateStopControls();
  appendOptimisticChat([sentText, ...files.map(path => path.split(/[\\/]/).pop())].filter(Boolean).join('\n'));
  setChip($('#chat-chip'), 'Responding', 'connecting', true);
  setText('#chat-error', 'Sending to your agent…');

  try {
    const cwdCandidate = chatFolder({ chat: state.chat, chatCwd: state.chatCwd, defaultFolder: homeFolder() });
    const cwdVal = isCompanionWorkingFolder(cwdCandidate) ? undefined : cwdCandidate || undefined;
    if (!cwdVal && !state.chat?.threadId) {
      state.chatBusy = false;
      updateStopControls();
      input.value = text;
      autosizeTextarea(input);
      openNewChatDialog({ draft: text, preserveFiles: true });
      // Say why nothing was sent: the chat needs a folder first.
      setText('#chat-error', 'Choose a folder for this chat first.');
      $('#chat-error')?.classList.add('error');
      return;
    }
    const fresh = needsFreshChat({ chat: state.chat });
    const effort = chatEfforts[$('#chat-reasoning').valueAsNumber]?.value || undefined;
    const started = await api('/chat', { method: 'POST', body: { ...(previousChat?.state === 'working' && !fresh ? {delivery:'steer',executionId:previousChat.executionId,turnId:previousChat.turnId} : {}), message: sentText, attachments: files, cwd: cwdVal, model, effort, threadId: fresh ? null : state.chat?.threadId || null, ...(fresh ? { newChat: true } : {}), ...(skills.length ? { skills, skill: skills[0] } : {}) } });
    if (started.threadId) {
      state.selected = started.threadId;
      state.chatDraft = false;
      if (state.chat) Object.assign(state.chat, { threadId: started.threadId, cwd: started.cwd || cwdVal || state.chat.cwd, provider: started.provider || state.chat.provider });
      // The service streams live replies only for its selected chat: select
      // the new one so its reply shows as it arrives, not on the next refresh.
      if (fresh) {
        const snapshot = await api('/chat/select', { method: 'POST', body: { threadId: started.threadId, tail: CHAT_VISIBLE_LIMIT } }).catch(() => null);
        if (snapshot?.threadId === started.threadId && state.selected === started.threadId) state.chat = snapshot;
        // List the new chat in the sidebar now rather than on the next refresh.
        void refreshThreadInventory().catch(() => {});
      }
    }
    recordSentMessage(sentText);
    for (const path of files) {
      const index = directDraft.files.indexOf(path);
      if (index >= 0) directDraft.files.splice(index, 1);
      attachmentFiles.delete(path);
      URL.revokeObjectURL(attachmentObjectUrls.get(path) || '');
      attachmentObjectUrls.delete(path);
    }
    if (mountedDraft === directDraft) renderAttachments();
    state.chatBusy = false;
    selectedSkills.splice(0, selectedSkills.length);
    renderSkillChip();
    await loadChat(true);
    renderChat();
    updateStopControls();

  } catch (err) {
    const limited = recordUsageLimit(err, model);
    state.chatBusy = false;
    updateStopControls();
    if (mountedDraft === directDraft) {
      input.value = [text, input.value].filter(Boolean).join('\n');
      autosizeTextarea(input);
    } else directDraft.text = [text, directDraft.text].filter(Boolean).join('\n');
    if (err.status === 401 || err.status === 403) { handleAuthError(); return; }
    state.chatKey = '';
    renderChat();
    if (mountedDraft === directDraft && !limited) {
      setText('#chat-error', err.message || 'Unable to send this message.');
      $('#chat-error')?.classList.add('error');
    }
    if (!limited) toast(err.message || 'Message was not sent', 'err');
  }
}

/* ---------------- providers ---------------- */

const PROVIDER_NAMES = {
  codex: ['ChatGPT / Codex', 'chatgpt'],
  claude: ['Claude Code', 'claude'],
  opencode: ['OpenCode', 'opencode'],
};

function providerCard(provider) {
  const [title, iconClass] = PROVIDER_NAMES[provider.id] || [provider.name || provider.id, 'rea'];
  const ready = Boolean(provider.chatReady);
  const connected = Boolean(provider.connected || provider.signedIn);
  const installed = Boolean(provider.installed);
  const label = ready ? 'Ready' : connected ? 'Connected' : provider.accountKnown === false ? 'Status unavailable' : installed ? 'Sign in' : 'Not installed';
  const tone = ready ? 'online' : connected ? 'warn' : installed ? 'quiet' : 'offline';
  let actions = '';
  if (provider.id === 'codex') {
    actions = provider.accountKnown === false
      ? '<button class="btn tiny" data-provider-action="codex-refresh">Refresh account</button>'
      : connected
      ? '<button class="btn tiny" data-provider-action="codex-refresh">Refresh account</button><button class="btn tiny quiet" data-provider-action="codex-logout">Sign out</button>'
      : `<button class="btn tiny primary" data-provider-action="codex-login"${installed ? '' : ' disabled'}>Sign in</button>`;
  } else if (provider.id === 'claude') {
    actions = `<button class="btn tiny ${connected ? '' : 'primary'}" data-provider-action="claude-manage">${connected ? 'Manage' : 'Connect Claude'}</button>`;
  } else if (provider.id === 'opencode') {
    const startAction = 'opencode-start';
    const startLabel = connected ? 'Open app' : 'Connect';
    actions = `<button class="btn tiny ${connected ? '' : 'primary'}" data-provider-action="${startAction}">${startLabel}</button>`;
  } else if (provider.id === 'antigravity') {
    actions = connected
      ? '<button class="btn tiny" data-provider-action="antigravity-refresh">Refresh account</button>'
      : `<button class="btn tiny primary" data-provider-action="antigravity-login"${installed ? '' : ' disabled'}>Sign in</button>`;
  }
  const version = provider.version ? cleanVersion(provider.version) : '';
  const summary = provider.detail || 'Not configured yet.';
  return `
    <article class="prov-card${installed ? '' : ' missing'} ${provider.id}">
      <div class="prov-content">
        <div class="prov-head">
          ${providerLogoMarkup(provider.id)}
          <div class="prov-name"><strong>${esc(title)}</strong>${version ? `<small>${esc(version)}</small>` : ''}</div>
          <span class="chip ${tone}"><i></i>${esc(label)}</span>
        </div>
        <p class="prov-detail">${esc(summary)}</p>
      </div>
      ${actions ? `<div class="prov-actions">${actions}</div>` : ''}
    </article>`;
}

// Guide checklist (Figma 25:2436): progress, steps and their actions.
function renderGuideSteps() {
  const host = $('#guide-steps');
  if (!host) return;
  const guide = guideSteps({
    providers: state.providers || [],
    folder: homeFolder(),
    theme: currentTheme() === 'glass' ? 'obsidian' : currentTheme(),
    themeChosen: store.get('il-theme-picked', '') === '1',
    voiceReady: store.get('il-voice-ready', '') === '1',
    feedbackSent: store.get('il-feedback-sent', '') === '1',
  });
  setText('#guide-progress-label', `${guide.done} of ${guide.total} done`);
  setText('#guide-progress-left', guide.left);
  const bar = $('#guide-progress');
  bar?.setAttribute('aria-valuenow', String(guide.done));
  bar?.style.setProperty('--done', String(guide.done / guide.total));
  host.replaceChildren(...guide.steps.map(step => {
    const row = document.createElement('li');
    row.className = `guide-step${step.done ? ' is-done' : ''}`;
    row.dataset.step = step.id;
    row.innerHTML = `<span class="guide-step-mark" aria-hidden="true">${step.done ? icon('check') : ''}</span>
      <div class="guide-step-copy"><strong>${esc(step.title)}</strong><small>${esc(step.detail)}</small></div>
      <span class="sr-only">${step.done ? 'Done' : 'To do'}</span>`;
    if (!step.done) {
      const action = document.createElement(step.action.href ? 'a' : 'button');
      action.className = 'btn guide-step-action';
      action.textContent = step.action.label;
      if (step.action.href) action.href = step.action.href;
      else { action.type = 'button'; action.addEventListener('click', () => { void pickHomeFolder(); }); }
      row.append(action);
    }
    return row;
  }));
}

function renderGuideProviders() {
  renderGuideSteps();
  renderEnvironmentChecks();
  const list = $('#guide-provider-list');
  if (!list) return;
  if (!state.connected || state.providerError || !state.providers.length) {
    list.textContent = !state.connected ? 'Start the local service to check provider connections.' :
      state.providerError ? 'Provider status is unavailable. Refresh the environment to check again.' : 'Checking provider connections…';
    return;
  }
  list.replaceChildren(...state.providers.map(provider => {
    const row = document.createElement('div');
    row.className = 'guide-provider';
    const left = document.createElement('div');
    left.className = 'guide-provider-left';
    left.innerHTML = providerLogoMarkup(provider.id) + `<strong class="guide-provider-name">${esc(provider.name || provider.id)}</strong>`;
    const right = document.createElement('div');
    right.className = 'guide-provider-right';
    const status = document.createElement('span');
    status.className = 'guide-provider-status' + (provider.connected || provider.chatReady ? ' connected' : '');
    status.textContent = provider.chatReady ? 'Connected · ready for chat' : provider.connected ? 'Connected' :
      provider.accountKnown === false ? 'Account status unavailable' : provider.installed ? 'Installed · disconnected' : 'Unavailable';
    right.append(status);
    if (!provider.connected && provider.accountKnown !== false && ['codex','claude'].includes(provider.id)) {
      const button = document.createElement('button');
      button.className='btn tiny'; button.textContent=provider.id==='codex' ? 'Sign in to ChatGPT' : 'Connect Claude';
      button.onclick=provider.id==='codex' ? startCodexLogin : openClaudeDialog;
      right.append(button);
    }
    row.append(left, right);
    return row;
  }));
}

function renderProviders() {
  renderGuideProviders();
  renderAgentCards();
  const host = $('#provider-runtime-list');
  if (!host) return;
  if (state.providerError) {
    host.innerHTML = `<div class="prov-error">${esc(state.providerError)}</div>`;
    return;
  }
  if (!state.providers.length) {
    host.textContent = state.connected ? 'Checking installed agents…' : 'Account details appear when the local service connects.';
    return;
  }
  host.innerHTML = state.providers.map(providerCard).join('');
}

function providerModelsReady(providerKey) {
  const provider = providerById(providerKey);
  return Boolean(state.connected && (provider?.chatReady ?? provider?.connected ?? false));
}

function renderChatModelSelect() {
  const trigger = $('#chat-model-select');
  const menu = $('#chat-model-menu');
  const inSession = mountedDraft !== directDraft;
  const currentSessionThread = inSession ? threadById(state.selected) : null;
  const boundChat = inSession ? Boolean(currentSessionThread) : Boolean(state.chat?.threadId);
  const models = allModels().filter(model => !model.addon);
  const modelId = composerModelId();
  const selected = models.find(model => model.id === modelId)
    || (modelId && boundChat
      ? { id: modelId, provider: modelProviderFromId(modelId), reasoning: [], defaultReasoning: '' }
      : null);
  trigger.disabled = inSession && !threadById(state.selected);
  trigger.setAttribute('aria-label', boundChat ? 'Model used in this chat' : 'Model for new chats');
  if (models.length || selected) trigger.setAttribute('popovertarget', 'chat-model-menu');
  else trigger.removeAttribute('popovertarget');
  trigger.classList.toggle('no-models', !models.length && !selected);
  const recordedModelLabel = modelId
    ? String(modelId).replace(/^opencode-agent\//, '').replace(/^opencode\//, '').split('/').at(-1)
    : '';
  const label = selected?.displayName || (boundChat && recordedModelLabel) || (models.length
    ? (boundChat ? 'Model unavailable' : 'Choose model')
    : 'Connect account');
  updateChatText($('#chat-model-name'), label);
  trigger.title = models.length || selected ? label + (boundChat ? ' · Used by this chat' : ' · Model for new chats') : 'Connect a provider to choose a model';
  const reasoning = $('#chat-reasoning');
  // Effort choices describe the selected model; keep them available while its
  // provider reconnects as long as its model metadata is still in the catalog.
  const selectedReasoning = reasoningMetadataForModel(selected, models);
  const options = !trigger.disabled ? selectedReasoning.options : [];
  const effortStorageKey = chatEffortPreferenceKey(selected?.id);
  const observed = inSession && state.chat?.threadId !== state.selected ? currentSessionThread?.raw : state.chat;
  const recorded = boundChat && (!observed?.model || observed.model === modelId) ? observed?.reasoningEffort : null;
  const saved = store.get(effortStorageKey, boundChat ? null : store.get('il-effort-' + selected?.id, ''));
  const effortKey = JSON.stringify([selected?.id, selectedReasoning.defaultReasoning, options, effortStorageKey, recorded, saved]);
  if (reasoning.dataset.options !== effortKey) {
    chatEfforts = effortChoices(options, selectedReasoning.defaultReasoning);
    reasoning.max = String(chatEfforts.length - 1);
    const selection = effortSelection(chatEfforts, saved, recorded);
    reasoning.value = String(selection.index);
    reasoning.dataset.recorded = selection.label === chatEfforts[selection.index].label ? '' : selection.label;
    const control = reasoning.closest('.chat-reasoning-control');
    // Hide the Effort header when the current model has no selectable effort levels.
    control.hidden = !selected || !options.length;
    control.classList.toggle('fixed', !options.length);
    if (!options.length) setText('#chat-model-effort', '');
    control.querySelector('.reasoning-stops').replaceChildren(...chatEfforts.map(() => document.createElement('span')));
    control.querySelector('.effort-chips').replaceChildren(...(options.length ? chatEfforts.map((option, index) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'effort-chip';
      chip.dataset.index = String(index);
      chip.setAttribute('role', 'radio');
      chip.textContent = index === 0 ? 'Auto' : option.label;
      chip.title = index === 0 ? option.accessibleLabel : `Reasoning: ${option.label}`;
      chip.addEventListener('click', event => {
        event.stopPropagation();
        reasoning.value = String(index);
        reasoning.dispatchEvent(new Event('input', { bubbles: true }));
      });
      return chip;
    }) : []));
    syncChatEffort();
    reasoning.dataset.options = effortKey;
  }
  const rows = modelMenuMarkup(models, {
    selectedId: selected?.id,
    activeProvider: boundChat ? selected?.provider : undefined,
    ready: providerModelsReady,
    logo: providerLogoMarkup,
    tag: modelTag,
    esc,
    recentIds: recentModels(),
    groupOf: model => model.isAgent ? 'opencode-agent' : modelProviderFromId(model.id),
  });
  const rowsHost = $('#chat-model-rows') || menu;
  setModelRows(rowsHost, rows);
  setText('#chat-model-hint', inSession
    ? 'Model and reasoning changes apply when starting a turn. An active turn keeps its settings.'
    : models.length ? 'Current conversations keep their original model.' : 'Connect a provider to choose a model.');
  renderLimitNotice();
  renderPermissionChips();
}

function codexPermissionDescription(mode) {
  if (mode === 'auto') return 'Codex reviews routine requests on the next turn. Risky actions can still need approval.';
  if (mode === 'full') return 'The next turn runs without the Codex sandbox. Team reviewers stay read-only.';
  return 'Ask before actions outside the workspace on the next turn. Team reviewers stay read-only.';
}

// Tell the user once when a provider runs out of usage or becomes unavailable,
// and again when it is available.
const providerAlerts = createProviderAlerts();
function announceProviderAlerts() {
  for (const alert of providerAlerts.update({ providers: state.providers || [], usageBlocks: state.usageBlocks || [] })) {
    toast(alert.message, alert.tone);
  }
}

let providerSnapshotRevision = 0;
async function loadProviders(silent = true, force = false) {
  const revision = ++providerSnapshotRevision;
  const permissionRevision = permissionVersion;
  if (!canUseCompanion()) {
    state.providers = [];
    state.codexAccount = null;
    state.rateLimits = null;
    renderProviders();
    return;
  }
  try {
    const [snapshotResult, codexConfigResult, openCodeConfigResult, antigravityConfigResult] = await Promise.allSettled([
      api('/providers' + ((force || !silent) ? '?refresh=true' : '')),
      api('/codex/config'),
      api('/opencode/config'),
      api('/antigravity/config'),
    ]);
    if (revision !== providerSnapshotRevision) return;
    if (snapshotResult.status === 'fulfilled') {
      const snapshot = snapshotResult.value || {};
      const nextProviders = Array.isArray(snapshot.providers) ? snapshot.providers : [];
      const nextAccount = snapshot.codexAccount || null;
      state.providers = nextProviders;
      state.usageBlocks = Array.isArray(snapshot.usageBlocks) ? snapshot.usageBlocks : [];
      state.codexAccount = nextAccount;
      const nextIdentity = codexAccountIdentity();
      const reportedIdentity = String(snapshot.rateLimits?.accountId || '').trim().toLowerCase();
      const limitsMatchAccount = Boolean(snapshot.rateLimits) && (
        (reportedIdentity && reportedIdentity === nextIdentity) ||
        (!reportedIdentity && !nextIdentity && Boolean(nextAccount?.type))
      );
      state.rateLimits = limitsMatchAccount ? snapshot.rateLimits : null;
      state.codexAccountCheckedAt = Date.now();
      state.providerError = '';
      announceProviderAlerts();
    } else {
      state.providerError = errorMessage(snapshotResult.reason);
      if (force) {
        state.providers = [];
        state.codexAccount = null;
        state.rateLimits = null;
      }
    }
    const syncLevels = permissionRevision === permissionVersion && !permissionSaves.size;
    if (syncLevels && codexConfigResult.status === 'fulfilled') {
      state.codexPermissionMode = ['ask', 'auto', 'full'].includes(codexConfigResult.value?.permissionMode)
        ? codexConfigResult.value.permissionMode : 'ask';
      const permissionSelect = $('#codex-permission-mode');
      if (permissionSelect) permissionSelect.value = state.codexPermissionMode;
      setText('#codex-permission-help', codexPermissionDescription(state.codexPermissionMode));
    }
    if (syncLevels && openCodeConfigResult.status === 'fulfilled') {
      state.openCodePermissionMode = openCodeConfigResult.value?.permissionMode === 'auto' ? 'auto' : 'ask';
      const openCodeSelect = $('#opencode-permission-mode');
      if (openCodeSelect) openCodeSelect.value = state.openCodePermissionMode;
    }
    if (syncLevels && antigravityConfigResult.status === 'fulfilled') {
      state.antigravityPermissionMode = ['ask', 'auto', 'full'].includes(antigravityConfigResult.value?.permissionMode)
        ? antigravityConfigResult.value.permissionMode : 'ask';
      const agySelect = $('#antigravity-permission-mode');
      if (agySelect) agySelect.value = state.antigravityPermissionMode;
    }
    const previousMode = state.claude?.permissionMode;
    state.claude = providerById('claude') || null;
    if (!syncLevels && previousMode && state.claude) state.claude.permissionMode = previousMode;
    const claudeSelect = $('#claude-permission');
    if (claudeSelect && state.claude?.permissionMode) claudeSelect.value = state.claude.permissionMode;
    renderPermissionChips();
    document.dispatchEvent(new CustomEvent('il-permission-changed'));
    ensureSelectedModel();
    renderProviders();
    renderChatModelSelect();
    paneDock?.refreshTitles();
    if (state.currentView === 'chat') renderChat();
    renderLimitNotice();
    renderHome();
    renderHomeComposer();
    renderSettings();
    renderProfile();
    renderUsage();
    void accountsController?.refresh().then(renderAgentCards);
    void loadUsageSummary();
  } catch (error) {
    if (revision !== providerSnapshotRevision) return;
    state.providerError = errorMessage(error);
    if (force) {
      state.providers = [];
      state.codexAccount = null;
      state.rateLimits = null;
    }
    renderProviders();
    if (!silent) toast(state.providerError, 'err');
  }
}

let providerRefreshTimer = null;
let providerRefreshForce = false;
let providerVisibilityRefresh = null;
function queueProviderRefresh(force = false) {
  providerRefreshForce ||= force;
  if (providerRefreshTimer) clearTimeout(providerRefreshTimer);
  providerRefreshTimer = setTimeout(() => {
    providerRefreshTimer = null;
    const refresh = providerRefreshForce;
    providerRefreshForce = false;
    if (canUseCompanion()) loadProviders(true, refresh);
  }, 800);
}

/* ---------------- agent instructions ---------------- */

let instructionDirty = false;
let instructionVersion = 0;
let instructionDefaults = '';
async function loadAgentInstructions() {
  if (instructionDirty) return;
  const version = ++instructionVersion;
  const field = $('#agent-instructions');
  try {
    const online = canUseCompanion();
    const result = online ? await api('/agent-instructions') : { content: store.get('il-preview-instructions','') };
    if (instructionDirty || version !== instructionVersion) return;
    // The Main Brain ships with the app: with no service, or nothing saved yet, the editor still shows it.
    field.value = result.content || DEFAULT_MAIN_BRAIN;
    instructionDefaults = result.defaults || DEFAULT_MAIN_BRAIN;
    $('#agent-instructions-reset').disabled = !instructionDefaults;
    setText('#agent-instructions-status', online ? 'Stored in your agent library' : 'Browser preview · saved drafts stay in this browser');
  } catch(error) {
    if (instructionDirty) return;
    if (!field.value) field.value = DEFAULT_MAIN_BRAIN;
    instructionDefaults = DEFAULT_MAIN_BRAIN;
    $('#agent-instructions-reset').disabled = false;
    setText('#agent-instructions-status', 'Shipped default · the service is not connected');
  }
}
async function saveAgentInstructions() {
  const field = $('#agent-instructions');
  const content = field.value;
  const button = $('#agent-instructions-save');
  button.disabled = true;
  try {
    const online = canUseCompanion();
    if (online) await api('/agent-instructions',{method:'PUT',body:{content}});
    else localStorage.setItem('il-preview-instructions',content);
    instructionDirty = field.value !== content;
    setText('#agent-instructions-status',instructionDirty ? 'Unsaved changes' : online ? 'Saved to your agent library' : 'Draft saved in this browser');
    toast(online ? 'Instructions saved to your agent library' : 'Instructions draft saved in this browser');
  } catch(error) { setText('#agent-instructions-status',errorMessage(error)); toast(errorMessage(error), 'err'); }
  finally { button.disabled = false; }
}

/* ---------------- runtime ---------------- */

function renderRuntimeInfo() {
  const runtime = state.runtime || {};
  const running = isTauri ? runtime.running : state.connected;
  const node = runtime.node || state.env?.node?.version || '';
  setText('#runtime-node', node ? `Private Node runtime · ${node}` : 'Preparing the private runtime…');
  setText('#runtime-folder', runtime.folder || 'Preparing…');
  setText('#guide-start-state', running
    ? (isTauri ? 'Running privately · no console window' : 'Browser preview connected')
    : runtime.starting ? 'Starting…' : 'Not running');
  setText('#runtime-status-line', running ? 'Online' : runtime.starting ? 'Starting' : 'Offline');
  const guideChip = $('#guide-chip');
  if (guideChip) setChip(guideChip, running ? 'Online' : runtime.starting ? 'Starting' : 'Offline', running ? 'online' : runtime.starting ? 'connecting' : 'offline');
  const error = $('#runtime-error');
  if (error) {
    error.hidden = !runtime.error;
    error.textContent = runtime.error || '';
  }
  renderProviders();
  renderSettings();
  renderProfile();
}

async function loadRuntimeStatus() {
  if (!isTauri) {
    state.runtime.running = state.connected;
    renderRuntimeInfo();
    return null;
  }
  try {
    const status = await invoke('companion_status_command');
    state.runtime = { ...state.runtime, ...status };
    renderRuntimeInfo();
    return status;
  } catch (error) {
    state.runtime.error = errorMessage(error);
    renderRuntimeInfo();
    return null;
  }
}

async function waitForCompanion(timeout = 25000) {
  const end = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const health = await api('/health');
      state.runtime.running = true;
      state.runtime.error = health?.codex?.error || null;
      state.claude = health?.claude || state.claude;
      await refreshAll({ silent: true });
      await loadProviders(true);
      renderRuntimeInfo();
      return health;
    } catch (error) {
      lastError = error;
      await delay(420);
    }
  }
  throw lastError || new ApiError('The private runtime did not start in time.', 0);
}

let previewConnection;

async function startRuntime(restart = false) {
  if (!isTauri) {
    previewConnection ??= (async () => {
      const wasConnected = state.connected;
      try {
        setConnection('connecting');
        if (restart && wasConnected) {
          await api('/shutdown', { method: 'POST' });
          const deadline = Date.now() + 5000;
          let serviceStopped = false;
          while (Date.now() < deadline) {
            try {
              const health = await fetch(normalizeBase(state.base) + '/health', { signal: AbortSignal.timeout(700) });
              if (!health.ok) { serviceStopped = true; break; }
            } catch { serviceStopped = true; break; }
            await delay(100);
          }
          if (!serviceStopped) throw new Error('The local service did not stop for restart.');
        }
        await ensurePreviewService();
        const paired = Boolean(await pairPreview());
        if (!paired) setConnection('offline');
        return paired;
      } catch (error) {
        setConnection('offline');
        setText('#guide-start-state', errorMessage(error));
        toast(errorMessage(error), 'err');
        return false;
      }
    })().finally(() => { previewConnection = null; });
    return previewConnection;
  }
  if (state.runtime.starting) return false;
  state.runtime.starting = true;
  state.runtime.error = null;
  setConnection('connecting');
  renderRuntimeInfo();
  try {
    const result = await invoke(restart ? 'restart_companion' : 'start_companion');
    state.runtime.running = Boolean(result?.started || result?.alreadyRunning);
    if (result?.pid) state.runtime.pid = result.pid;
    if (result?.node) state.runtime.node = result.node;
    if (result?.folder) state.runtime.folder = result.folder;
    await waitForCompanion(25000);
    return true;
  } catch (error) {
    state.runtime.error = errorMessage(error);
    setConnection('offline');
    toast(state.runtime.error, 'err');
    return false;
  } finally {
    state.runtime.starting = false;
    renderRuntimeInfo();
  }
}

async function openRuntimeFolder() {
  if (!isTauri) { toast('The runtime folder is available in the desktop app.'); return; }
  try {
    const folder = await invoke('open_companion_folder');
    if (folder) state.runtime.folder = folder;
  } catch (error) {
    toast(errorMessage(error), 'err');
  }
}

/* ---------------- token use per agent ---------------- */
let usageSummary = null;
let usageSummaryAt = 0;

async function loadUsageSummary(force = false) {
  if (!state.connected || (!force && Date.now() - usageSummaryAt < 60_000)) return;
  usageSummaryAt = Date.now();
  try { usageSummary = await api('/usage/summary'); renderAgentCards(); } catch { usageSummaryAt = 0; }
}

/* ---------------- documentation ---------------- */
function wireDocs() {
  const search = $('#docs-search');
  const topics = $$('.doc-topic');
  search?.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    let shown = 0;
    for (const topic of topics) {
      const match = !query || topic.textContent.toLowerCase().includes(query);
      topic.hidden = !match;
      if (match) shown += 1;
      topic.open = Boolean(query) && match;
    }
    $('#docs-empty').hidden = shown > 0;
  });
  for (const link of $$('[data-doc-jump]')) {
    link.addEventListener('click', event => {
      event.preventDefault();
      const topic = $(`#doc-${link.dataset.docJump}`);
      if (!topic) return;
      topic.hidden = false;
      topic.open = true;
      topic.scrollIntoView({ behavior: 'smooth', block: 'start' });
      topic.classList.remove('flash');
      void topic.offsetWidth;
      topic.classList.add('flash');
    });
  }
}

/* ---------------- adding accounts ---------------- */
function wireAccountAdding() {
  for (const button of $$('[data-account-add]')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.accountAdd;
      if (!state.connected) { toast('Connect the local service first', 'err'); return; }
      if (kind === 'claude-subscription') { claudeLogin('claudeai'); return; }
      if (kind === 'chatgpt') { startCodexLogin(); return; }
      if (kind === 'claude-token' || kind === 'claude-key') {
        openClaudeDialog();
        const details = $$('#claude-dialog .claude-alt')[kind === 'claude-token' ? 0 : 1];
        if (details) { details.open = true; details.querySelector('input')?.focus(); }
        return;
      }
      if (kind === 'openai-key') openKeyForm(button);
      if (kind === 'opencode' || kind === 'opencode-provider') {
        openOpenCodeConnect(button, {
          preset: kind === 'opencode' ? { integrationID: 'opencode', method: 'oauth:device' } : null,
          api, toast, errorMessage,
          openExternal: url => (isTauri ? invoke('open_external', { url }).catch(error => toast(errorMessage(error), 'err')) : window.open(url, '_blank', 'noopener')),
          onConnected: () => { accountsController?.refresh(); queueProviderRefresh(true); },
        });
      }
    });
  }
}

// A small inline form, so an OpenAI key is never typed into a browser prompt.
function openKeyForm(anchor) {
  const host = anchor.closest('.accounts-add');
  if (!host || host.querySelector('.account-key-form')) { host?.querySelector('.account-key-form input')?.focus(); return; }
  const form = document.createElement('form');
  form.className = 'account-key-form';
  form.innerHTML = '<input class="input" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…" aria-label="OpenAI API key"><button class="btn tiny primary" type="submit">Save key</button><button class="btn tiny quiet" type="button">Cancel</button>';
  const [input, save, cancel] = form.querySelectorAll('input,button');
  cancel.onclick = () => form.remove();
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      await api('/accounts/openai-key', { method: 'POST', body: { key: input.value.trim() } });
      toast('OpenAI API key added', 'info');
      form.remove();
      queueProviderRefresh(true);
    } catch (error) { toast(errorMessage(error), 'err'); save.disabled = false; }
  };
  host.append(form);
  input.focus();
}

/* ---------------- ChatGPT sign-in ---------------- */

let codexLoginPollTimer = null;
let startingCodexLogin = false;
let codexVerificationWindow = null;
const LOGIN_RETURN_KEY = 'il-codex-login-return';
const LOGIN_TIMEOUT = 8 * 60 * 1000;

function openCodexVerification(url) {
  if (isTauri) {
    invoke('open_external', { url }).catch(error => toast(errorMessage(error), 'err'));
    return;
  }
  if (codexVerificationWindow && !codexVerificationWindow.closed) {
    codexVerificationWindow.focus();
    return;
  }
  const tab = window.open('about:blank', '_blank');
  if (!tab) return;
  tab.opener = null;
  tab.location.replace(url);
  codexVerificationWindow = tab;
}

function clearCodexLogin() {
  stopCodexLoginPoll();
  sessionStorage.removeItem(LOGIN_RETURN_KEY);
  state.codexLogin = null;
  codexVerificationWindow?.close();
  codexVerificationWindow = null;
  closeDialog('#codex-login-dialog');
  renderCodexLogin();
  renderHome();
}

function finishCodexLogin(login, success, error) {
  if (!login || state.codexLogin !== login) return;
  clearCodexLogin();
  if (!success) { toast(error || 'ChatGPT sign-in was not completed', 'err'); return; }
  const origin = login.origin;
  if (origin.threadId && ['chat','sessions'].includes(origin.route) && state.selected !== origin.threadId) {
    ++chatRevision;
    state.selected = origin.threadId;
    store.set('il-session', origin.threadId);
    state.chat = null;
    state.chatDraft = false;
    state.activity = null;
  }
  navigate(origin.route, { replace: true, keepScroll: true });
  if (origin.onboardStep) {
    openOnboard();
    onboardCurrentStep = origin.onboardStep;
    renderOnboardStep();
  }
  if (isTauri) invoke('return_from_sign_in').catch(error => toast(errorMessage(error), 'err'));
  else window.focus();
  state.codexAccountCheckedAt = 0;
  void loadProviders(false);
  toast('Signed in to ChatGPT');
}

function stopCodexLoginPoll() {
  if (codexLoginPollTimer) {
    clearTimeout(codexLoginPollTimer);
    codexLoginPollTimer = null;
  }
}

function pollCodexLogin() {
  stopCodexLoginPoll();
  const login = state.codexLogin;
  if (!login) return;
  const poll = async () => {
    if (state.codexLogin !== login) return;
    if (Date.now() - login.at > LOGIN_TIMEOUT) return finishCodexLogin(login, false, 'This sign-in expired. Start sign-in again.');
    try {
      if (login.loginId) {
        const result = await api('/codex-login/status?id=' + encodeURIComponent(login.loginId));
        if (result.loginId === login.loginId && result.status !== 'pending') {
          return finishCodexLogin(login, result.status === 'success', result.error || 'The local service lost this sign-in. Start sign-in again.');
        }
      } else {
        // Earlier companion versions only expose the account polling endpoint.
        const account = await api('/codex-account?refresh=true');
        if (account?.type) return finishCodexLogin(login, true);
      }
    } catch { /* transient connection failure */ }
    // codex-login events finish it sooner; this re-check also ends an expired
    // sign-in on time rather than up to a minute late.
    if (state.codexLogin === login) codexLoginPollTimer = setTimeout(poll, codexLoginRecheckDelay(login.at, Date.now(), LOGIN_TIMEOUT));
  };
  void poll();
}

async function startCodexLogin() {
  if ((!state.connected || !canUseCompanion()) && !(await startRuntime(false))) return;
  if (!codexAccountKnown()) {
    await loadProviders(true, true);
    if (!codexAccountKnown()) { toast('ChatGPT account status is unavailable. Check the local service and try again.', 'err'); return; }
  }
  if (state.codexAccount?.type || providerById('codex')?.connected) { navigate('settings/providers'); return; }
  if (state.codexLogin) { openCodexLoginDialog(); return; }
  if (startingCodexLogin) return;
  startingCodexLogin = true;
  const origin = {
    route: location.hash.slice(1) || state.currentView,
    threadId: state.selected || state.chat?.threadId || '',
    onboardStep: $('#onboard-dialog')?.open ? onboardCurrentStep : 0,
  };
  const button = $('#codex-account-login');
  if (button) button.disabled = true;
  try {
    toast('Requesting ChatGPT device code…', 'info');
    const data = await api('/codex-login', { method: 'POST' });
    state.codexLogin = {
      loginId: data.loginId || '',
      origin,
      verificationUrl: data.verificationUrl,
      userCode: data.userCode,
      at: Date.now(),
    };
    const { loginId, at } = state.codexLogin;
    sessionStorage.setItem(LOGIN_RETURN_KEY, JSON.stringify({ loginId, origin, at }));
    renderCodexLogin();
    renderHome();
    openCodexLoginDialog();

    // Make the device flow one step: copy the code, then open the page that
    // accepts it. The user only has to paste and approve.
    if (data.userCode) {
      copyToClipboard(data.userCode).catch(() => { });
    }
    if (data.verificationUrl) {
      openCodexVerification(data.verificationUrl);
      toast('Use the code shown here to finish sign-in in your browser.');
    }
    pollCodexLogin();
  } catch (error) {
    stopCodexLoginPoll();
    toast(errorMessage(error), 'err');
  } finally {
    startingCodexLogin = false;
    if (button) button.disabled = false;
  }
}

function renderCodexLogin() {
  const code = state.codexLogin?.userCode || '';
  setText('#codex-login-code', code);
  setText('#home-login-code', code);
  setText('#codex-dialog-code', code);
  const details = $('#codex-login-details');
  if (details) details.hidden = !code;
  const homeRow = $('#home-login-code-row');
  if (homeRow) homeRow.hidden = !code;
  const dialogStatus = $('#codex-dialog-status');
  if (dialogStatus) dialogStatus.textContent = code
    ? 'Waiting for you to finish in the browser. This window updates automatically.'
    : state.codexLogin ? 'Waiting for browser sign-in. Cancel to request a new code.' : 'Requesting a sign-in code…';
}

function openCodexLoginDialog() {
  renderCodexLogin();
  const dialog = $('#codex-login-dialog');
  if (dialog && !dialog.open) dialog.showModal();
}

/* ---------------- Claude ---------------- */

function openClaudeDialog() {
  setClaudeKeyFieldError();
  renderClaudeDialog();
  const dialog = $('#claude-dialog');
  if (dialog && !dialog.open) dialog.showModal();
}

function renderClaudeDialog() {
  const claude = claudeState() || {};
  const ready = Boolean(claude.signedIn || claude.connected);
  const signedOut = $('#claude-signed-out');
  if (signedOut) signedOut.hidden = false;
  setText('.claude-dialog-title', ready ? 'Add another Claude account' : 'Connect Claude');
  const signedIn = $('#claude-signed-in');
  if (signedIn) signedIn.hidden = !ready;
  const actions = $('#claude-dialog-actions');
  if (actions) actions.hidden = !ready;
  const permission = $('#claude-permission');
  if (permission && claude.permissionMode) permission.value = claude.permissionMode;
  const apiKeyMode = String(claude.authMethod || '').includes('api');
  const permissionRow = permission?.closest('.claude-option');
  if (permissionRow) permissionRow.hidden = apiKeyMode;
  const login = state.claudeLogin;
  const loginStatus = $('#claude-login-status');
  if (loginStatus) loginStatus.hidden = !login;
  setText('#claude-login-status', login
    ? (login.status === 'failed' ? (login.error || 'Sign-in failed.') : login.message || 'Opening Claude sign-in…')
    : '');
  const loginBusy = login && ['started', 'waiting'].includes(login.status);
  const subButton = $('#claude-login-btn');
  if (subButton) subButton.disabled = Boolean(loginBusy);
  const setupButton = $('#claude-setup-btn');
  if (setupButton) setupButton.disabled = Boolean(loginBusy);
}

async function claudeLogin(mode = 'claudeai') {
  if (!canUseCompanion()) { openConnect(); return; }
  setText('#claude-login-status', 'Opening Claude sign-in…');
  try {
    await api('/claude/login', { method: 'POST', body: { mode } });
    state.claudeLogin = { status: 'started' };
    renderClaudeDialog();
  } catch (error) {
    state.claudeLogin = { status: 'failed', error: errorMessage(error) };
    renderClaudeDialog();
    toast(errorMessage(error), 'err');
  }
}

async function claudeSetupToken() {
  if (!canUseCompanion()) { openConnect(); return; }
  setText('#claude-login-status', 'Opening the Claude token page…');
  try {
    await api('/claude/setup-token', { method: 'POST' });
    state.claudeLogin = { status: 'started', message: 'Finish in the browser, or paste the token below.' };
    renderClaudeDialog();
  } catch (error) {
    state.claudeLogin = { status: 'failed', error: errorMessage(error) };
    renderClaudeDialog();
  }
}

async function saveClaudeTokenFromDialog() {
  const input = $('#claude-token-input');
  const value = input?.value.trim() || '';
  if (!value) { input?.focus(); return; }
  const button = $('#claude-token-save');
  if (button) button.disabled = true;
  try {
    await api('/claude/token', { method: 'POST', body: { token: value } });
    input.value = '';
    toast('Claude subscription token saved');
    await loadProviders(false);
    renderClaudeDialog();
  } catch (error) {
    toast(errorMessage(error), 'err');
  } finally {
    if (button) button.disabled = false;
  }
}

function setClaudeKeyFieldError(message = '') {
  const input = $('#claude-key-input');
  const error = $('#claude-key-error');
  const icon = $('#claude-key-error-icon');
  if (!input) return;
  const invalid = Boolean(message);
  input.setAttribute('aria-invalid', String(invalid));
  if (error) {
    error.textContent = message;
    error.hidden = !invalid;
  }
  if (icon) icon.hidden = !invalid;
}

async function saveClaudeKeyFromDialog() {
  const input = $('#claude-key-input');
  const value = input?.value.trim() || '';
  if (!value) {
    setClaudeKeyFieldError('Enter your Anthropic API key. Paste the full key that starts with sk-ant-.');
    input?.focus();
    return;
  }
  if (!value.startsWith('sk-ant-') || value.length < 24) {
    setClaudeKeyFieldError('This key looks incomplete. Paste the entire Anthropic key, including the characters after sk-ant-.');
    input?.focus();
    return;
  }
  setClaudeKeyFieldError();
  const button = $('#claude-key-save');
  if (button) button.disabled = true;
  try {
    await api('/claude/key', { method: 'POST', body: { key: value } });
    input.value = '';
    toast('Anthropic API key saved');
    await loadProviders(false);
    renderClaudeDialog();
  } catch (error) {
    const message = error.status === 401 || error.status === 403
      ? 'Anthropic rejected this key. Check that the full key is correct and active.'
      : errorMessage(error, 'The API key could not be saved. Check the local service and try again.');
    setClaudeKeyFieldError(message);
    toast(message, 'err');
  } finally {
    if (button) button.disabled = false;
  }
}

async function saveClaudePermission() {
  const select = $('#claude-permission');
  const mode = select?.value || 'acceptEdits';
  if (mode === 'bypassPermissions' && !window.confirm('Bypass permission prompts?\n\nClaude will edit files and run commands in your projects without asking first. Each agent run will still ask you to confirm.')) {
    if (select) select.value = state.claude?.permissionMode || 'acceptEdits';
    return;
  }
  try {
    const result = await api('/claude/config', { method: 'POST', body: { permissionMode: mode } });
    if (result?.permissionMode !== mode) throw Error('Claude permission change was not confirmed.');
    state.claude ||= {};
    state.claude.permissionMode = mode;
    toast('Claude permission mode saved');
  } catch (error) {
    if (select) select.value = state.claude?.permissionMode || 'acceptEdits';
    toast(errorMessage(error), 'err');
  }
}

// The permission chips beside the model pickers show and change the level of
// the provider the picked model belongs to.
function providerPermissionValue(provider) {
  if (provider === 'claude') return state.claude?.permissionMode;
  if (provider === 'codex') return state.codexPermissionMode;
  if (provider === 'antigravity') return state.antigravityPermissionMode || 'ask';
  return state.openCodePermissionMode;
}

function renderPermissionChips() {
  const chips = [
    ['#chat-permission-select', '#chat-permission-name', '#chat-permission-menu', composerModelId()],
    ['#home-permission', '#home-permission-label', '#home-permission-menu', state.selectedModel],
  ];
  for (const [buttonSelector, nameSelector, menuSelector, modelId] of chips) {
    const button = $(buttonSelector);
    const menu = $(menuSelector);
    if (!button || !menu) continue;
    const provider = modelId ? modelProviderFromId(modelId) : '';
    const level = currentLevel(provider, providerPermissionValue(provider));
    button.hidden = !level;
    if (!level) continue;
    const observed = buttonSelector === '#chat-permission-select' && (mountedDraft === directDraft || state.selected === state.chat?.threadId) ? state.chat : null;
    const display = permissionDisplay(provider, level, observed);
    setText(nameSelector, display.label);
    button.title = display.title;
    button.setAttribute('aria-label', display.title);
    menu.dataset.provider = provider;
    const markup = permissionMenuMarkup(provider, providerPermissionValue(provider), esc, observed);
    if (menu.dataset.markup !== markup) {
      menu.dataset.markup = markup;
      menu.innerHTML = markup;
    }
  }
}

async function pickPermissionLevel(provider, value) {
  const [selector, save] = {
    claude: ['#claude-permission', saveClaudePermission],
    codex: ['#codex-permission-mode', saveCodexPermissionMode],
    opencode: ['#opencode-permission-mode', saveOpenCodePermissionMode],
    antigravity: ['#antigravity-permission-mode', saveAntigravityPermissionMode],
  }[provider] || [];
  const select = selector && $(selector);
  if (!select || permissionSaves.has(save)) return;
  select.value = value;
  await saveAndSyncPermission(save);
}

let permissionVersion = 0;
const permissionSaves = new Set();
async function saveAndSyncPermission(save) {
  if (permissionSaves.has(save)) return;
  permissionVersion++;
  permissionSaves.add(save);
  const selector = save === saveClaudePermission
    ? '#claude-permission'
    : save === saveCodexPermissionMode
      ? '#codex-permission-mode'
      : save === saveAntigravityPermissionMode
        ? '#antigravity-permission-mode'
        : '#opencode-permission-mode';
  const trigger = $(selector)?.closest('.cselect')?.querySelector('.cselect-btn');
  if (trigger) trigger.disabled = true;
  try {
    await save();
  } finally {
    permissionSaves.delete(save);
    permissionVersion++;
    if (trigger) trigger.disabled = false;
    renderPermissionChips();
    document.dispatchEvent(new CustomEvent('il-permission-changed'));
  }
}

async function saveAntigravityPermissionMode() {
  const select = $('#antigravity-permission-mode');
  const mode = ['ask', 'auto', 'full'].includes(select?.value) ? select.value : 'ask';
  if (mode === 'full' && !window.confirm('Turn on full access for Antigravity?\n\nNew Antigravity turns will skip all tool permission prompts.')) {
    if (select) select.value = state.antigravityPermissionMode || 'ask';
    renderPermissionChips();
    return;
  }
  try {
    const result = await api('/antigravity/config', { method: 'POST', body: { permissionMode: mode } });
    if (result?.permissionMode !== mode) throw Error('Permission change was not confirmed.');
    state.antigravityPermissionMode = mode;
    toast(mode === 'full' ? 'Antigravity full access enabled' : mode === 'auto' ? 'Antigravity will accept edits automatically' : 'Antigravity will ask for approval');
  } catch (error) {
    if (select) select.value = state.antigravityPermissionMode || 'ask';
    toast(errorMessage(error), 'err');
  }
}

async function saveOpenCodePermissionMode() {
  const select = $('#opencode-permission-mode');
  const mode = select?.value === 'auto' ? 'auto' : 'ask';
  if (mode === 'auto' && !window.confirm('Let OpenCode run without asking?\n\nOpenCode will run commands and change files in chats you send from here without asking first. Each agent run will still ask you to confirm.')) {
    if (select) select.value = state.openCodePermissionMode || 'ask';
    renderPermissionChips();
    return;
  }
  try {
    const result = await api('/opencode/config', { method: 'POST', body: { permissionMode: mode } });
    if (result?.permissionMode !== mode) throw Error('Permission change was not confirmed.');
    state.openCodePermissionMode = mode;
    toast(mode === 'auto' ? 'OpenCode will run tools without asking' : 'OpenCode will ask for approval');
  } catch (error) {
    if (select) select.value = state.openCodePermissionMode || 'ask';
    toast(errorMessage(error), 'err');
  }
}

async function saveCodexPermissionMode() {
  const select = $('#codex-permission-mode');
  const mode = ['ask', 'auto', 'full'].includes(select?.value) ? select.value : 'ask';
  if (mode === 'full' && !window.confirm('Turn on full access for Codex?\n\nNew Codex chats run without the sandbox and can read, change and delete any file your Windows account can, and use the network. Each agent run will still ask you to confirm.')) {
    if (select) select.value = state.codexPermissionMode || 'ask';
    return;
  }
  if (select) select.disabled = true;
  try {
    const result = await api('/codex/config', { method: 'POST', body: { permissionMode: mode } });
    if (result?.permissionMode !== mode) throw Error('Permission change was not confirmed.');
    state.codexPermissionMode = mode;
    setText('#codex-permission-help', codexPermissionDescription(state.codexPermissionMode));
    toast(mode === 'full' ? 'Codex full access enabled' : mode === 'auto' ? 'Codex approval review enabled' : 'Codex will ask for approval');
  } catch (error) {
    if (select) select.value = state.codexPermissionMode || 'ask';
    toast(errorMessage(error), 'err');
  } finally {
    if (select) select.disabled = false;
  }
}

async function claudeLogout() {
  if (!window.confirm('Sign Claude out of Intelli-Link? Saved tokens and keys are removed from this PC.')) return;
  try {
    await api('/claude/logout', { method: 'POST' });
    state.claudeLogin = null;
    toast('Claude signed out');
    await loadProviders(false);
    renderClaudeDialog();
  } catch (error) {
    toast(errorMessage(error), 'err');
  }
}

/* ---------------- approvals ---------------- */

function handleCompanionEvent(payload) {
  const name = payload?.event;
  const data = payload?.data;
  if (!name) return;

  if (name === 'chat-activity' && data?.threadId) {
    paneDock?.activity(data.threadId, Boolean(data.working));
    activityChanged(data.threadId);
    if (data.working) state.workingThreadIds.add(data.threadId);
    else {
      state.workingThreadIds.delete(data.threadId);
      const thread = threadById(data.threadId);
      if (thread?.status === 'active') thread.status = 'idle';
    }
    renderSessions();
    renderChatHistory();
    // The Projects sidebar shows the same Working mark; without this it kept
    // "Working" after a turn ended until the next thread-list refresh.
    renderSidebarSessions();
    return;
  }

  if (name === 'thread-list-invalidated') {
    void refreshThreadInventory().catch(() => {});
    return;
  }

  if (name === 'terminal.updated') {
    paneDock?.terminalUpdated(data?.ids || []);
    return;
  }
  if (name === 'chat.updated') {
    for (const threadId of data?.threadIds || []) { paneDock?.updated(threadId); activityChanged(threadId); }
    return;
  }
  if (name === 'run.updated') {
    refreshRuns?.();
    void refreshLiveRuns();
    // The terminal pane lists the chat's agent commands; a running tool's
    // status and output can change without the chat re-rendering.
    paneDock?.syncAgentCommands?.();
    return;
  }
  if (name === 'voice.updated') {
    if (state.currentView === 'voice') void refreshVoice(true);
    return;
  }
  if (name === 'voice.dictation.available') {
    for (const listener of dictationListeners) void listener();
    return;
  }

  if (name === 'chat') {
    const currentThreadId = state.chat?.threadId || '';
    const incomingThreadId = data?.threadId || '';
    // A chat locked by another Codex app continues in a copy with a new id.
    const movedToCopy = Boolean(currentThreadId && data?.forkedFrom?.threadId === currentThreadId && data?.notice);
    activityChanged(incomingThreadId);
    if (currentThreadId && incomingThreadId && currentThreadId !== incomingThreadId && !movedToCopy) return;
    if (movedToCopy) {
      if (state.selected === currentThreadId) state.selected = incomingThreadId;
      toast(data.notice);
      void refreshThreadInventory().catch(() => {});
    }
    if (!currentThreadId && state.chat?.provider && data?.provider && state.chat.provider !== data.provider) return;
    const prevWorking = state.chat && ['working', 'responding', 'running'].includes(String(state.chat.state || '').toLowerCase());
    const nextWorking = data && ['working', 'responding', 'running'].includes(String(data.state || '').toLowerCase());
    if (prevWorking && !nextWorking && (data?.state === 'completed' || data?.state === 'idle')) {
      playFinishedSound();
    }
    const previousError = state.chat?.error;
    if (chatHistoryBefore !== null && !movedToCopy) {
      // The reader is on an earlier page: its rows stay, but the chat's
      // state, error, usage and message count still move on.
      if (state.chat && data) {
        const { messages, messageStart, messageEnd, hasEarlierMessages, hasLaterMessages, ...rest } = data;
        Object.assign(state.chat, rest);
        if (data.error && data.error !== previousError) recordUsageLimit(data.error, data.model || state.selectedModel);
        scheduleChatRender();
        renderUsage();
      }
      return;
    }
    chatRevision++;
    state.chat = data || state.chat;
    if (data?.error && data.error !== previousError) recordUsageLimit(data.error, data.model || state.selectedModel);
    state.chatKey = '';
    scheduleChatRender();
    renderUsage();
    return;
  }
  if (name === 'chat-delta') {
    if (data?.threadId && data.threadId !== state.chat?.threadId && data.threadId !== state.chat?.sessionId) return;
    if (data?.executionId && state.chat?.executionId && data.executionId !== state.chat.executionId) return;
    if (chatHistoryBefore !== null) return; // live output belongs to a later page
    chatRevision++;
    if (!state.chat) state.chat = { state: 'working', messages: [] };
    if (!Array.isArray(state.chat.messages)) state.chat.messages = [];
    let item = state.chat.messages.find(message => message.id === data?.itemId);
    let created = false;
    if (!item) {
      item = { id: data?.itemId || `delta_${Date.now()}`, role: 'assistant', text: '' };
      state.chat.messages.push(item);
      created = true;
    }
    item.text = `${item.text || ''}${data?.delta || ''}`;
    scheduleChatRender(created ? {} : { deltaItemId: item.id });
    return;
  }
  if (name === 'chat-terminal-output') {
    if (chatHistoryBefore !== null) return;
    if (!state.chat || data?.threadId !== state.chat.threadId) return;
    const outputs = new Map(data.items.map(item => [item.id, item.output]));
    for (const item of state.chat.messages || []) {
      if (outputs.has(item.id)) item.output = outputs.get(item.id);
    }
    chatRevision++;
    scheduleChatRender();
    return;
  }
  if (name === 'chat-interrupt' || name === 'chat-error') {
    if (data?.error) {
      recordUsageLimit(data.error, state.chat?.model || state.selectedModel);
      toast(data.error, 'err');
    }
    return;
  }
  if (name === 'approval') {
    enqueueApproval(data);
    return;
  }
  if (name === 'approval-closed') {
    state.approvals = state.approvals.filter(approval => String(approval.id) !== String(data?.id));
    if (state.activeApprovalId && String(state.activeApprovalId) === String(data?.id)) {
      state.activeApprovalId = '';
      hideApprovalCard();
      showNextApproval();
    }
    if (data?.reason === 'timeout') toast('An approval request timed out and was declined', 'err');
    return;
  }
  if (name === 'codex-status') {
    state.runtime.running = Boolean(data?.running);
    if (data?.error) state.runtime.error = data.error;
    if (data?.version) state.runtime.codexVersion = data.version;
    if (data?.running) queueProviderRefresh();
    else if (state.connected) {
      setConnection('offline');
      scheduleReconnect();
    }
    renderRuntimeInfo();
    return;
  }
  if (name === 'codex-login') {
    const login = state.codexLogin;
    if (login && login.loginId === (data?.loginId || '')) finishCodexLogin(login, Boolean(data?.success), data?.error);
    return;
  }
  if (name === 'codex-rate-limits') {
    state.rateLimits = null;
    queueProviderRefresh(true);
    renderUsage();
    renderLimitNotice();
    return;
  }
  if (name === 'provider-snapshot-invalidated') {
    queueProviderRefresh(true);
    return;
  }
  if (name === 'claude-login') {
    state.claudeLogin = data || null;
    if (data?.status === 'success') {
      toast('Claude connected');
      loadProviders(false).then(() => renderClaudeDialog());
    } else if (data?.status === 'failed') {
      toast(data?.error || 'Claude sign-in failed', 'err');
    }
    renderClaudeDialog();
    return;
  }
  if (name === 'claude-status') {
    state.claude = { ...(state.claude || {}), ready: Boolean(data?.ready) };
    renderUsage();
    return;
  }
  if (name === 'status') {
    if (data?.running === false) {
      state.runtime.running = false;
      setConnection('offline');
      scheduleReconnect();
    } else if (data?.running === true) {
      queueProviderRefresh();
    }
    if (data?.error) state.runtime.error = data.error;
    renderRuntimeInfo();
  }
}

// Fast-path for live streaming token deltas: updates only the active streaming
// turn's text node in place without rebuilding chat history or iterating earlier rows.
function tryRenderStreamingDelta(itemId) {
  const data = state.chat;
  const messages = data?.messages;
  if (!data || !Array.isArray(messages) || !messages.length) return false;
  const working = ['working', 'responding', 'running'].includes(String(data.state || '').toLowerCase());
  if (!working) return false;
  const lastIndex = messages.length - 1;
  const item = messages[lastIndex];
  if (!item || item.id !== itemId || /user|human/.test(String(item.role || ''))) return false;
  const host = $('#chat-transcript');
  const inner = host?.querySelector('.chat-inner');
  const scroller = $('#chat-messages');
  if (!inner || !scroller) return false;
  const key = JSON.stringify([data.threadId, item.role, item.id || lastIndex]);
  const row = inner.lastElementChild;
  if (!row || row.dataset.key !== key || row.richMessage) return false;
  const bubble = row.querySelector('.chat-bubble');
  if (!bubble) return false;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.anchorNode && bubble.contains(selection.anchorNode)) return true;
  const wasFollowing = scroller.dataset.userScrolledUp !== 'true'
    && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48;
  const presentation = messagePresentation(item, false);
  if (presentation.skills.length) return false;
  bubble.hidden = !presentation.text;
  bubble.classList.remove('message-prose');
  updateChatText(bubble, presentation.text);
  row.messageText = item.text;
  row.displayText = presentation.text;
  row.richMessage = false;
  if (wasFollowing) scroller.scrollTop = scroller.scrollHeight;
  return true;
}

let pendingDeltaItemId = '';
let needsFullChatRender = false;
function scheduleChatRender({ deltaItemId = '' } = {}) {
  if (deltaItemId) {
    if (!pendingDeltaItemId || pendingDeltaItemId === deltaItemId) pendingDeltaItemId = deltaItemId;
    else needsFullChatRender = true;
  } else {
    needsFullChatRender = true;
  }
  if (state.chatRenderQueued) return;
  state.chatRenderQueued = true;
  requestAnimationFrame(() => {
    state.chatRenderQueued = false;
    const full = needsFullChatRender;
    const deltaId = pendingDeltaItemId;
    needsFullChatRender = false;
    pendingDeltaItemId = '';
    if (state.currentView !== 'chat') {
      updateSessionDots();
      return;
    }
    if (!full && deltaId && tryRenderStreamingDelta(deltaId)) return;
    renderChat();
  });
}

const pendingCompanionEvents = [];
let companionEventFrame = null;
function queueCompanionEvent(payload) {
  pendingCompanionEvents.push(payload);
  if (companionEventFrame !== null) return;
  companionEventFrame = requestAnimationFrame(() => {
    companionEventFrame = null;
    for (const event of pendingCompanionEvents.splice(0)) {
      try { handleCompanionEvent(event); } catch (error) { console.warn('[event]', error); }
    }
  });
}

function wireCompanionEvents() {
  if (!isTauri) return;
  const events = window.__TAURI__?.event;
  if (!events?.listen) return;
  events.listen('companion-event', event => {
    queueCompanionEvent(event.payload);
  }).catch(error => console.warn('Could not subscribe to runtime events', error));
}

let browserEventAbort = null;
let browserEventRetry = null;
function stopBrowserEvents() {
  browserEventAbort?.abort();
  browserEventAbort = null;
  clearTimeout(browserEventRetry);
  browserEventRetry = null;
}
function connectBrowserEvents() {
  if (isTauri || !state.connected || !state.token || browserEventAbort || browserEventRetry) return;
  const controller = new AbortController();
  browserEventAbort = controller;
  void streamCompanionEvents({
    url: `${normalizeBase(state.base)}/events`, token: state.token, signal: controller.signal,
    onEvent: payload => {
      if (payload.event === 'snapshot-required') void pollTick();
      else queueCompanionEvent(payload);
    },
  }).catch(error => {
    if (!controller.signal.aborted) console.warn('Companion event stream:', error);
  }).finally(() => {
    if (browserEventAbort !== controller) return;
    browserEventAbort = null;
    if (!state.connected) return;
    browserEventRetry = setTimeout(() => {
      browserEventRetry = null;
      connectBrowserEvents();
    }, 5000);
  });
}

function closeDialog(selector) {
  const dialog = $(selector);
  if (dialog?.open) dialog.close();
}

function enqueueApproval(approval) {
  if (!approval || approval.id === undefined) return;
  if (!state.approvals.some(entry => String(entry.id) === String(approval.id))) {
    state.approvals.push(approval);
    playAssistanceSound();
  }
  showNextApproval();
}

function isAgentQuestion(approval) {
  return approval.method === 'item/tool/requestUserInput' || approval.method === 'opencode/form';
}

let approvalPollBusy = false;
async function syncApprovals() {
  if (!state.connected || document.hidden || approvalPollBusy) return;
  approvalPollBusy = true;
  try {
    const previous = state.approvals.slice();
    const pending = await api('/approvals');
    if (!Array.isArray(pending?.data)) return;
    const ids = new Set(pending.data.map(item => String(item.id)));
    for (const item of previous) {
      if (!item.local && !ids.has(String(item.id))) closeApproval(item.id);
    }
    for (const approval of Array.isArray(pending?.data) ? pending.data : []) {
      if (typeof approval?.method !== 'string') continue;
      enqueueApproval({
        ...approval,
        kind: isAgentQuestion(approval) ? 'question'
          : approval.method === 'mcpServer/elicitation/request' ? 'elicitation'
            : approval.method === 'item/permissions/requestApproval' ? 'permissions' : 'command',
      });
    }
  } catch {}
  finally { approvalPollBusy = false; }
}

function closeApproval(id) {
  state.approvals = state.approvals.filter(entry => String(entry.id) !== String(id));
  if (state.activeApprovalId !== String(id)) return;
  state.activeApprovalId = '';
  hideApprovalCard();
  showNextApproval();
}

function showNextApproval() {
  if (state.activeApprovalId) return;
  const next = state.approvals[0];
  if (!next) return;
  state.activeApprovalId = String(next.id);
  renderApproval(next);
  const card = $('#approval-dialog');
  if (card) {
    card.classList.remove('is-leaving');
    card.hidden = false;
  }
  placeActiveApproval();
}

// The card eases out (and its slot closes up) before it is hidden; showing the next request cancels the exit.
function hideApprovalCard() {
  const card = $('#approval-dialog');
  if (!card || card.hidden) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    card.hidden = true;
    return;
  }
  card.classList.add('is-leaving');
  setTimeout(() => {
    if (!card.classList.contains('is-leaving')) return;
    card.classList.remove('is-leaving');
    card.hidden = true;
  }, 230);
}

// Chat when the open chat owns the request, otherwise floating over the page.
function placeActiveApproval() {
  const card = $('#approval-dialog');
  if (!card || card.hidden) return;
  const active = state.approvals.find(entry => String(entry.id) === state.activeApprovalId);
  placeApprovalCard(card, $('#approval-slot'), approvalPlacement({
    view: state.currentView, selected: state.chat?.threadId || state.selected, threadId: active?.params?.threadId,
  }));
}

function approvalTitle(approval) {
  if (isSkillSuggestion(approval)) return skillSuggestCopy(approval).title;
  if (isAgentQuestion(approval)) return approval.params?.title || 'The agent has a question';
  if (isToolApproval(approval.method)) return toolApprovalTitle(approval.params);
  if (approval.method === 'mcpServer/elicitation/request') return 'An MCP server needs input';
  if (approval.kind === 'permissions') return 'Grant additional access?';
  if (approval.method === 'item/fileChange/requestApproval') return 'Apply these file changes?';
  return 'Run this command?';
}

function approvalDetail(approval) {
  const params = approval.params || {};
  if (isSkillSuggestion(approval)) return skillSuggestCopy(approval).detail;
  if (isToolApproval(approval.method)) return toolApprovalDetail(params);
  if (approval.method === 'item/commandExecution/requestApproval') {
    return [params.command || 'A command is waiting for approval.', params.cwd ? `Working folder: ${params.cwd}` : ''].filter(Boolean).join('\n\n');
  }
  if (approval.method === 'item/fileChange/requestApproval') {
    return [params.reason || 'The agent wants to write files in this workspace.', params.grantRoot ? `Requested root: ${params.grantRoot}` : ''].filter(Boolean).join('\n\n');
  }
  if (approval.kind === 'permissions') {
    return JSON.stringify(params.permissions || {}, null, 2);
  }
  if (approval.method === 'mcpServer/elicitation/request') {
    return `${params.serverName ? `${params.serverName}: ` : ''}${params.message || 'The server is requesting input.'}`;
  }
  return '';
}

function renderApproval(approval) {
  const isQuestion = isAgentQuestion(approval);
  const isElicitation = approval.method === 'mcpServer/elicitation/request';
  const skillCopy = isSkillSuggestion(approval) ? skillSuggestCopy(approval) : null;
  setText('#approval-kind', skillCopy ? skillCopy.kind : approval.kind === 'question' ? 'Question' : approval.kind === 'elicitation' ? 'MCP request' : approval.kind === 'permissions' ? 'Permissions' : 'Approval required');
  setText('#approval-title', approvalTitle(approval));
  const detail = $('#approval-detail');
  if (detail) {
    const text = approvalDetail(approval);
    detail.textContent = text;
    detail.hidden = !text;
  }
  const questionsHost = $('#approval-questions');
  if (questionsHost) {
    const questions = isQuestion && Array.isArray(approval.params?.questions)
      ? approval.params.questions
      : [];
    if (isElicitation) {
      const schema = approval.params?.requestedSchema;
      const properties = schema?.properties && typeof schema.properties === 'object' ? Object.entries(schema.properties).slice(0, 16) : [];
      const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
      questionsHost.innerHTML = properties.length ? properties.map(([key, field]) => {
        const options = Array.isArray(field?.enum) ? field.enum : [];
        const requiredLabel = required.has(key) ? ' · required' : '';
        const label = `${esc(field?.title || key)}${requiredLabel}`;
        if (options.length) return `<label class="approval-question"><span>${label}</span><select class="select" data-elicitation-key="${esc(key)}" ${required.has(key) ? 'required' : ''}><option value="">Choose…</option>${options.map(option => `<option value="${esc(option)}">${esc(option)}</option>`).join('')}</select><small>${esc(field?.description || '')}</small></label>`;
        if (field?.type === 'boolean') return `<label class="approval-option"><input type="checkbox" data-elicitation-key="${esc(key)}" /><span><strong>${label}</strong><small>${esc(field?.description || '')}</small></span></label>`;
        const secret = /password|secret|token|key/i.test(key);
        const type = field?.type === 'number' || field?.type === 'integer' ? 'number' : secret ? 'password' : 'text';
        return `<label class="approval-question"><span>${label}</span><input class="input" data-elicitation-key="${esc(key)}" type="${type}" ${required.has(key) ? 'required' : ''} /><small>${esc(field?.description || '')}</small></label>`;
      }).join('') : '<label class="approval-question"><span>Response data</span><textarea class="input" data-elicitation-json rows="3" placeholder="Enter JSON only if the MCP server requested structured data."></textarea></label>';
    } else questionsHost.innerHTML = questions.map((question, index) => {
      const options = Array.isArray(question.options) ? question.options : [];
      const optionType = question.multiple ? 'checkbox' : 'radio';
      const optionHtml = options.map(option => `
        <label class="approval-option">
          <input type="${optionType}" name="approval_q_${index}" value="${esc(option.value ?? option.label)}" />
          <span><strong>${esc(option.label)}</strong>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span>
        </label>`).join('');
      const customChoice = options.length && question.isOther ? `<label class="approval-option"><input type="${optionType}" name="approval_q_${index}" data-custom-choice /><span>Type your own answer</span></label>` : '';
      const freeText = !options.length || customChoice
        ? `<input class="input approval-other" aria-label="Your answer" type="${question.isSecret ? 'password' : question.inputType === 'number' ? 'number' : 'text'}" ${customChoice ? 'hidden' : ''} />` : '';
      return `
        <fieldset class="approval-question" data-question-id="${esc(question.id)}" data-required="${question.required !== false}">
          <legend class="approval-question-head">${esc(question.question || question.header || 'Question')}</legend>
          ${question.description ? `<small>${esc(question.description)}</small>` : ''}
          ${optionHtml}
          ${customChoice}
          ${freeText}
        </fieldset>`;
    }).join('');
  }
  const accept = $('#approval-accept');
  const session = $('#approval-session');
  const deny = $('#approval-deny');
  if (accept) { accept.textContent = skillCopy ? skillCopy.accept : isQuestion ? 'Submit' : isElicitation ? 'Accept' : 'Allow once'; accept.disabled = false; }
  if (deny) deny.textContent = skillCopy ? skillCopy.deny : isQuestion ? 'Dismiss' : 'Deny';
  setText('#approval-stop', skillCopy ? skillCopy.stop : 'Cancel this request');
  $('#approval-stop').hidden = isQuestion;
  if (session) session.hidden = isQuestion || isElicitation || Boolean(skillCopy);
  setText('#approval-hint', skillCopy ? skillCopy.hint : isQuestion
    ? [providerLabel(approval.params?.provider || 'codex'), threadById(approval.params?.threadId)?.title || threadById(approval.params?.threadId)?.name].filter(Boolean).join(' · ')
    : isElicitation
      ? 'Accepting shares only what you provide here.'
      : 'The agent is paused until you decide.');
  if (isQuestion) updateQuestionInputs();
}

function updateQuestionInputs() {
  const fields = $$('#approval-questions fieldset');
  if (!fields.length) return;
  const answers = collectApprovalAnswers();
  $('#approval-accept').disabled = fields.some(field => field.dataset.required === 'true' && !answers[field.dataset.questionId]);
}

function collectApprovalAnswers() {
  const answers = Object.create(null);
  $$('#approval-questions .approval-question').forEach(question => {
    const id = question.dataset.questionId;
    const selected = [...question.querySelectorAll('input:checked:not([data-custom-choice])')].map(input => input.value);
    const custom = question.querySelector('[data-custom-choice]');
    const other = question.querySelector('.approval-other');
    if (other && (!custom || custom.checked) && other.value.trim()) selected.push(other.value.trim());
    if (selected.length) answers[id] = { answers: selected };
  });
  return answers;
}

function collectElicitationContent(approval) {
  const host = $('#approval-questions');
  const jsonField = host?.querySelector('[data-elicitation-json]');
  if (jsonField) {
    const value = jsonField.value.trim();
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Enter a JSON object for the MCP response.');
    return parsed;
  }
  const schema = approval.params?.requestedSchema;
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const content = {};
  for (const field of host?.querySelectorAll('[data-elicitation-key]') || []) {
    const key = field.dataset.elicitationKey;
    const spec = schema?.properties?.[key] || {};
    let value;
    if (field.type === 'checkbox') value = field.checked;
    else if (field.value.trim() === '') {
      if (required.has(key)) throw Error(`Provide ${spec.title || key} before accepting.`);
      continue;
    } else if (spec.type === 'number' || spec.type === 'integer') {
      value = Number(field.value);
      if (!Number.isFinite(value)) throw Error(`Enter a number for ${spec.title || key}.`);
    } else value = field.value.trim();
    content[key] = value;
  }
  return Object.keys(content).length ? content : null;
}

async function resolveApproval(decision) {
  const approval = state.approvals.find(entry => String(entry.id) === String(state.activeApprovalId));
  if (!approval) return;
  if (approval.local) {
    resolveSkillSuggestion(skillSuggestDecision(decision));
    return;
  }
  const answers = collectApprovalAnswers();
  let content = null;
  if (approval.method === 'mcpServer/elicitation/request' && decision === 'accept') {
    try { content = collectElicitationContent(approval); }
    catch (error) { toast(error.message, 'err'); return; }
  }
  if (isAgentQuestion(approval) && decision === 'accept') {
    const questions = Array.isArray(approval.params?.questions) ? approval.params.questions : [];
    if (questions.some(q => q.required !== false && !answers[q.id])) {
      toast('Answer every question before sending', 'err');
      return;
    }
  }
  const buttons = ['#approval-accept', '#approval-session', '#approval-deny'].map(selector => $(selector)).filter(Boolean);
  buttons.forEach(button => { button.disabled = true; });
  try {
    await api('/approval', {
      method: 'POST',
      body: {
        id: approval.id,
        decision,
        scope: decision === 'session' ? 'session' : 'turn',
        answers: decision === 'accept' ? answers : {},
        content,
      },
    });
    closeApproval(approval.id);
    if (state.currentView === 'runs' || state.dockedViews?.has('runs')) void refreshRuns?.();
    else void refreshLiveRuns();
  } catch (error) {
    toast(errorMessage(error), 'err');
  } finally {
    buttons.forEach(button => { button.disabled = false; });
    updateQuestionInputs();
  }
}

/* ---------------- skills ---------------- */

// Prompt shapes that map cleanly onto the model-invoked skills. The first
// match wins, so put the more specific intents before the broader ones.
const SKILL_TRIGGERS = [
  { name: 'diagnosing-bugs', pattern: /\b(bug|bugs|broken|debug|diagnose|diagnosing|crash|crashing|failing|failure|throws?|error|errors|slow|regression|regressed|flake|flaky)\b/i },
  { name: 'tdd', pattern: /\b(tdd|test|tests|testing|red[- ]green|unit test|integration test|regression test|write a test|(?:add|build|implement) (?:a |the )?(?:new )?feature)\b/i },
  { name: 'code-review', pattern: /\b(review|code review|diff|changes|pull request|pr|commit|before (?:i )?commit)\b/i },
  { name: 'codebase-design', pattern: /\b(module|modules|interface|refactor|architecture|seam|deep module|design the|restructure)\b/i },
  { name: 'domain-modeling', pattern: /\b(glossary|terminology|domain model|domain language|adr|naming|ubiquitous language)\b/i },
  { name: 'prototype', pattern: /\b(prototype|mockup|mock-up|wireframe|throwaway|sanity[- ]check|explore the ui|design question)\b/i },
  { name: 'research', pattern: /\b(research|investigate|look up|primary sources|compare options|gather docs|api facts)\b/i },
  { name: 'pr', pattern: /\b(pr body|pull request body|pull request description|write the pr)\b/i },
  { name: 'grilling', pattern: /\b(grill|grilling|stress[- ]test|challenge my|poke holes|sharpen the plan)\b/i },
  { name: 'writing-for-agents', pattern: /\b(agents\.md|claude\.md|skill\.md|write a skill|edit the skill|agent instructions)\b/i },
];

function skillList() {
  return (state.capabilities || []).filter(item => item?.type === 'skill' && item.name);
}

function skillByName(name) {
  const needle = String(name || '').toLowerCase();
  return skillList().find(skill => skill.name.toLowerCase() === needle || skill.id.toLowerCase() === needle);
}

function extractLeadingSkillCommands(text, selected = draftSkills()) {
  let remaining = String(text || '').trimStart();
  let match = /^\/([\w.-]+)(?:\s+|$)/.exec(remaining);
  while (match) {
    const skill = skillByName(match[1]);
    if (!skill) break;
    if (!selected.some(item => item.name.toLowerCase() === skill.name.toLowerCase())) selected.push(skill);
    remaining = remaining.slice(match[0].length).trimStart();
    match = /^\/([\w.-]+)(?:\s+|$)/.exec(remaining);
  }
  return remaining;
}

function skillOneLiner(skill) {
  const text = String(skill?.description || '').replace(/\s+/g, ' ').trim();
  if (!text || /^[>|][+-]?$/.test(text)) return 'Description unavailable.';
  const sentence = text.match(/^(.+?[.!?])(?:\s|$)/)?.[1] || text;
  return sentence.length > 180 ? sentence.slice(0, 177).trimEnd() + '…' : sentence;
}

function suggestSkill(text) {
  if (store.get('il-skill-suggest', 'on') === 'off') return null;
  if (!text || text.length < 8 || /^[/!]/.test(text.trim())) return null;
  if (draftSkills().length) return null;
  if (!$('#approval-dialog')?.hidden || state.skillSuggestion) return null;
  if (state.currentView === 'sessions' && ['claude', 'opencode'].includes(threadById(state.selected)?.raw?.provider)) return null;
  if (modelProviderFromId(composerModelId() || state.selectedModel) !== 'codex') return null;
  const skills = skillList().filter(skill => skill.modelInvocable !== false && !state.dismissedSkills.has(skill.name));
  if (!skills.length) return null;
  for (const trigger of SKILL_TRIGGERS) {
    if (!trigger.pattern.test(text)) continue;
    const match = skills.find(skill => skill.name === trigger.name);
    if (match) return match;
  }
  const lower = text.toLowerCase();
  return skills.find(skill => {
    const name = skill.name.toLowerCase();
    if (name.length >= 4 && lower.includes(name)) return true;
    const words = name.split(/[-_\s]+/).filter(word => word.length >= 4);
    return words.length > 1 && words.every(word => lower.includes(word));
  }) || null;
}

function renderSkillChip() {
  const chip = $('#chat-inline-command');
  if (!chip) return;
  const draft = mountedDraft;
  const skills = draftSkills(draft);
  chip.hidden = !skills.length;
  chip.replaceChildren(...skills.flatMap((skill, index) => {
    const name = document.createElement('span');
    name.className = 'chat-inline-command-name';
    name.textContent = `/${skill.name}`;
    return index ? [document.createTextNode(' '), name] : [name];
  }));
}

function chooseSkill(skill) {
  if (!skill) return;
  const skills = draftSkills(mountedDraft);
  if (!skills.some(item => item.path === skill.path && item.name === skill.name)) skills.push(skill);
  renderSkillChip();
  if (state.currentView !== 'sessions') navigate('chat');
  setTimeout(() => $('#chat-input')?.focus(), 30);
}

function renderSkills() {
  const host = $('#skills-list');
  if (!host) return;
  const entered = ($('#skills-search')?.value || '').trim().toLowerCase().replace(/^\//, '');
  const query = entered === 'skills' ? '' : entered;
  const installed = new Map();
  for (const skill of state.pickerSkills || skillList()) {
    const key = skill.name.toLowerCase();
    if (!installed.has(key) || (mattSkill(skill) && !mattSkill(installed.get(key)))) installed.set(key, skill);
  }
  const items = [...installed.values()];
  const packCount = items.filter(mattSkill).length;
  const pack = $('#skills-matt');
  pack.textContent = packCount ? `Matt Pocock skills (${packCount})` : 'Matt Pocock skills';
  pack.setAttribute('aria-pressed', String(query === 'matt pocock'));
  const skills = items.filter(skill => !query ||
    `${skill.name} ${skill.description} ${mattSkill(skill) ? 'Matt Pocock skills' : skill.source}`.toLowerCase().includes(query))
    .sort((a, b) => Number(mattSkill(b)) - Number(mattSkill(a)) || a.name.localeCompare(b.name));
  state.skillResults = skills;
  if (!skills.length) {
    host.innerHTML = '<div class="cmdk-empty">No skills found. Add a skill folder in Settings → Library.</div>';
    return;
  }
  host.innerHTML = skills.map((skill, index) => `
    <button type="button" class="skill-row" data-skill-index="${index}">
      ${icon('spark')}
      <span class="skill-row-copy"><strong>${esc(skill.name)}</strong><small>${esc(skillOneLiner(skill))}</small></span>
      <span class="skill-row-use">Use</span>
    </button>`).join('');
}

async function openSkills(fromSlash = false) {
  const dialog = $('#skills-dialog');
  if (!dialog) return;
  $('#slash-launch-agent').hidden = fromSlash !== true;
  $('#skills-title').textContent = fromSlash === true ? 'Commands and skills' : 'Skills';
  const input = $('#skills-search');
  if (input) input.value = '';
  state.pickerSkills = null;
  renderSkills();
  if (!dialog.open) dialog.showModal();
  input?.focus();
  const cwd = state.currentView === 'sessions' ? threadById(state.selected)?.cwd : state.chatCwd;
  if (!state.connected || !cwd) return;
  const request = Symbol();
  state.skillPickerRequest = request;
  try {
    const {skills} = await api('/skills?' + new URLSearchParams({cwd}));
    if (dialog.open && state.skillPickerRequest === request && Array.isArray(skills)) {
      state.pickerSkills = skills;
      renderSkills();
    }
  } catch {
    // Keep the existing library available if the project scan fails.
  }
}

let skillSuggestionResolve = null;
function askSkillSuggestion(skill, text) {
  state.skillSuggestion = skill;
  const answer = new Promise(resolve => { skillSuggestionResolve = resolve; });
  enqueueApproval(skillSuggestApproval(skill, skillOneLiner(skill), text));
  return answer;
}

function resolveSkillSuggestion(accepted) {
  const resolve = skillSuggestionResolve;
  skillSuggestionResolve = null;
  state.skillSuggestion = null;
  closeApproval('local:skill-suggest');
  if (resolve) resolve(accepted);
}

let providerSwitchResolve = null;
function askProviderSwitch(destination, chatTitle = '') {
  const dialog = $('#chat-provider-switch-dialog');
  if (!dialog) return Promise.resolve(false);
  setText('#chat-provider-switch-message', `“${chatTitle || 'This conversation'}” can’t continue with ${destination}. Start a new chat with it in the same working folder?`);
  if (!dialog.open) dialog.showModal();
  return new Promise(resolve => { providerSwitchResolve = resolve; });
}

function resolveProviderSwitch(value) {
  const dialog = $('#chat-provider-switch-dialog');
  const resolve = providerSwitchResolve;
  providerSwitchResolve = null;
  if (dialog?.open) dialog.close();
  resolve?.(value);
}

const stoppingThreads = new Set();
const queuedDraftIds = new WeakMap();
async function queueDraft() {
  const draft = mountedDraft;
  const input = $('#chat-input');
  const message = input.value.trim();
  const threadId = draft === directDraft ? state.chat?.threadId : state.selected;
  if (!message || !threadId || draft.queueing) return;
  if (attachedPaths.length || draftSkills(draft).length) {
    toast('Queue accepts text only. Send attachments and skills after this turn.', 'info');
    return;
  }
  const previous = queuedDraftIds.get(draft);
  const messageId = previous?.threadId === threadId && previous.message === message ? previous.id : crypto.randomUUID();
  queuedDraftIds.set(draft,{threadId,message,id:messageId});
  draft.queueing = true;
  try {
    const result = await sendFeedback(threadId,message,{delivery:'queue',messageId});
    queuedDraftIds.delete(draft);
    if (mountedDraft === draft && input.value.trim() === message && threadId === (draft === directDraft ? state.chat?.threadId : state.selected)) {
      input.value = '';
      autosizeTextarea(input);
      updateStopControls();
    }
    toast(result.detail || 'Queued');
    if (state.chat?.threadId === threadId) await loadChat(true);
  } catch (error) { toast(errorMessage(error,'Queue request unconfirmed.'),'err'); }
  finally { draft.queueing = false; }
}

const queueSignatures = new WeakMap();
function renderMessageQueue(chat, host = $('#message-queue')) {
  const items = chat?.pendingQueue || [];
  const history = feedbackHistory();
  let changed = false;
  for (const entry of history) {
    if (!entry.messageId || entry.threadId !== chat?.threadId) continue;
    const status = chat.deliveryReceipts?.find(item => item.id === entry.messageId)?.status
      || items.find(item => item.id === entry.messageId)?.status;
    if (status && status.toLowerCase() !== entry.status?.toLowerCase()) {
      entry.status = status.charAt(0).toUpperCase() + status.slice(1);
      changed = true;
    }
  }
  if (changed) store.set(FEEDBACK_HISTORY_KEY, JSON.stringify(history));
  const signature = JSON.stringify([chat?.threadId,items,chat?.queuePaused,chat?.queueError,chat?.state]);
  if (queueSignatures.get(host) === signature) return;
  queueSignatures.set(host, signature);
  host.hidden = !items.length;
  host.replaceChildren();
  if (!items.length) return;
  host.dataset.thread = chat.threadId;
  const paused = chat.queuePaused;
  host.innerHTML = `<div><strong>${items.length} queued${paused ? ' · paused' : ''}</strong>
    <button type="button" data-queue-action="${paused ? 'retry' : 'pause'}" ${paused && chat.state === 'working' ? 'disabled' : ''}>${paused ? 'Resume' : 'Pause'}</button></div>
    ${chat.queueError ? '<small>' + esc(chat.queueError) + '</small>' : ''}
    ${items.map(item => `<div data-queue-id="${esc(item.id)}"><span title="${esc(item.message)}">${esc(item.message)}</span>
      ${item.status === 'sending' ? '<small>Sending…</small>' : (item.status === 'uncertain' ? '<small>Unconfirmed</small>' : '<button type="button" data-queue-action="edit">Edit</button>') + '<button type="button" data-queue-action="cancel">Remove</button>'}</div>`).join('')}`;
}

async function handleQueueAction(event, chat = state.chat, refresh) {
  const button = event.target.closest('[data-queue-action]');
  if (!button || button.disabled || chat?.threadId !== event.currentTarget.dataset.thread) return;
  const action = button.dataset.queueAction;
  const body = {threadId:chat.threadId,messageId:button.closest('[data-queue-id]')?.dataset.queueId};
  if (action === 'edit') {
    const item = chat.pendingQueue.find(entry => entry.id === body.messageId);
    body.message = window.prompt('Edit queued message',item.message)?.trim();
    if (!body.message) return;
  }
  if (action === 'retry' && chat.pendingQueue[0].status === 'uncertain') {
    if (!window.confirm('Delivery was not confirmed. Have you checked the transcript and want to send it again?')) return;
    body.confirmMessageId = chat.pendingQueue[0].id;
  }
  button.disabled = true;
  try {
    await api('/chat/queue/' + action,{method:'POST',body});
  } catch (error) { toast(errorMessage(error,'Could not update the queue.'),'err'); }
  finally {
    button.disabled = false;
    if (refresh) await refresh().catch(() => toast('Could not refresh the queue.', 'err'));
    else if (state.chat?.threadId === chat.threadId) await loadChat(true);
  }
}

function updateStopControls() {
  const session = state.currentView === 'sessions' ? threadById(state.selected) : null;
  const inSessions = state.currentView === 'sessions';
  const threadId = inSessions ? session?.id : state.chat?.threadId;
  const working = inSessions ? isActive(session) : chatIsWorking() || state.chatBusy;
  const canStop = Boolean(threadId && working);
  const send = $('#chat-send');
  const hasDraft = Boolean($('#chat-input')?.value.trim());
  const turn = threadId && threadId === state.chat?.threadId ? state.chat : session?.raw;
  const external = Boolean(turn?.providerHistory && !turn.turnId);
  const canSteer = !external && ['codex','opencode'].includes(turn?.provider) && Boolean(turn?.executionId || turn?.turnId);
  const drafting = Boolean(canStop && state.connected && hasDraft && !state.chatBusy);
  $('#queue-next').hidden = !drafting;
  $('#queue-next').title = external ? 'Save locally. Resume in Chat once the original turn ends.' : 'Wait until the current turn finishes';
  $('#draft-stop').hidden = !drafting || external;
  $('#draft-stop').disabled = stoppingThreads.has(threadId);
  const stopping = canStop && state.connected && !hasDraft;
  const stopPending = stopping && stoppingThreads.has(threadId);
  send.type = stopping ? 'button' : 'submit';
  send.disabled = !state.connected || stopPending || (stopping && external) || (drafting && !canSteer);
  send.classList.toggle('is-steer', drafting && canSteer);
  send.classList.toggle('danger', stopping);
  send.classList.toggle('primary', !stopping);
  send.classList.toggle('is-loading', stopPending);
  if (stopPending) send.setAttribute('aria-busy', 'true');
  else send.removeAttribute('aria-busy');
  send.querySelector('use').setAttribute('href', stopping ? '#i-stop' : '#i-arrow-up');
  send.title = stopping ? external ? 'Stop this turn in the original provider' : 'Stop response'
    : drafting ? canSteer ? 'Steer the active turn (Enter)' : 'Queue this message or wait until the turn ends' : 'Send (Enter)';
  send.setAttribute('aria-label', stopping && !external ? 'Stop response' : working ? send.title : 'Send');
}

function sessionTurn(id) {
  return threadById(id)?.raw;
}

async function stopChat() {
  if (!state.connected) return;
  const inSessions = state.currentView === 'sessions';
  const threadId = inSessions ? state.selected : state.chat?.threadId;
  if (!threadId || stoppingThreads.has(threadId)) return;
  stoppingThreads.add(threadId);
  updateStopControls();
  try {
    const turn = state.chat?.threadId === threadId ? state.chat : sessionTurn(threadId);
    const result = await api('/chat/interrupt', { method: 'POST', body: {threadId, executionId: turn?.executionId, turnId: turn?.turnId || turn?.observedTurnId} });
    if (inSessions && state.selected === threadId) await loadActivity(threadId, true);
    else if (!inSessions && state.chat?.threadId === threadId) await loadChat(true);
    toast(result?.alreadyFinished ? 'This response had already finished.' : 'Stop requested for this response');
  } catch (error) {
    if (error.status === 409) {
      if (inSessions && state.selected === threadId) await loadActivity(threadId, true);
      else if (state.chat?.threadId === threadId) await loadChat(true);
    }
    toast(errorMessage(error, 'Could not stop the response'), 'err');
  } finally {
    stoppingThreads.delete(threadId);
    updateStopControls();
  }
}

/* ---------------- command palette ---------------- */

function paletteCommands() {
  return [
    { id: 'new-chat', section: 'Actions', title: 'New chat', sub: 'Start a conversation', icon: 'plus', keywords: 'compose conversation', run: newChat },
    { id: 'open-folder', section: 'Actions', title: 'Open folder', sub: 'Choose a project folder', icon: 'folder', keywords: 'project directory working folder', run: () => openNewChatDialog({requireFolder:true}) },
    { id: 'launch-team', section: 'Actions', title: 'Start a team', sub: 'Coordinate named subagents in one chat', icon: 'team', keywords: 'team subagents launch', run: () => { navigate('runs'); requestAnimationFrame(() => openTeamLaunch?.()); } },
    { id: 'launch-agent', section: 'Actions', title: 'New agent task', sub: 'A fresh agent in a folder you choose', icon: 'play', keywords: 'run task launch agent', run: () => { navigate('runs'); requestAnimationFrame(() => $('#launch-run')?.click()); } },
  ];
}

function slashCommands(rawQuery = '') {
  let query = rawQuery.trim().toLowerCase();
  let typeFilter = '';
  const groupMatch = query.match(/^(skills?|plugins?|tools?)(?:\s+|$)/);
  if (groupMatch) {
    typeFilter = groupMatch[1].startsWith('skill') ? 'skill' : groupMatch[1].startsWith('plugin') ? 'plugin' : 'tool';
    query = query.slice(groupMatch[0].length).trim();
  }
  const typeOrder = {skill: 0, plugin: 1, tool: 2};
  return (state.capabilities || [])
    .filter(cap => ['skill', 'plugin', 'tool'].includes(cap?.type) && cap.name)
    .filter(cap => !typeFilter || cap.type === typeFilter)
    .filter(cap => !query || `${cap.name} ${cap.description} ${cap.source} ${cap.type}`.toLowerCase().includes(query))
    .sort((a, b) => (typeOrder[a.type] - typeOrder[b.type]) || a.name.localeCompare(b.name))
    .map(cap => ({
      id: `${cap.type}-${cap.id}`,
      type: cap.type,
      command: cap.name,
      description: skillOneLiner(cap),
      icon: CAP_META[cap.type]?.icon || 'spark',
      run: cap.type === 'skill' ? () => chooseSkill(cap) : () => openCapabilityEditor(cap),
    }));
}

function slashContext(input) {
  const value = input.value;
  const caret = input.selectionStart ?? value.length;
  const lineStart = value.slice(0, caret).lastIndexOf('\n') + 1;
  const slash = value[caret] === '/' ? caret : value.lastIndexOf('/', caret - 1);
  if (slash < lineStart || slash < 0) return null;
  if (slash > lineStart && !/\s/.test(value[slash - 1])) return null;
  if (value[slash - 1] === '/' || value[slash + 1] === '/') return null;
  const query = caret <= slash ? '' : value.slice(slash + 1, caret);
  if (query.includes('/') || /[\s\n]/.test(query)) return null;
  return { start: slash, end: Math.max(caret, slash + 1), query };
}

let sentMessageHistory = [];
try {
  const savedHistory = JSON.parse(store.get('il-sent-message-history', '[]'));
  if (Array.isArray(savedHistory)) sentMessageHistory = savedHistory.filter(item => typeof item === 'string').slice(-100);
} catch { /* Ignore malformed local history. */ }
let sentHistoryIndex = sentMessageHistory.length;
let sentHistoryDraft = '';
let sentHistoryBrowsing = false;

function recordSentMessage(text) {
  const value = String(text || '').trim();
  if (!value || sentMessageHistory.at(-1) === value) return;
  sentMessageHistory.push(value);
  sentMessageHistory = sentMessageHistory.slice(-100);
  sentHistoryIndex = sentMessageHistory.length;
  sentHistoryBrowsing = false;
  store.set('il-sent-message-history', JSON.stringify(sentMessageHistory));
}

function cycleSentMessageHistory(input, direction) {
  if (!input || !sentMessageHistory.length) return false;
  if (direction < 0) {
    if (!sentHistoryBrowsing && input.value) return false;
    if (!sentHistoryBrowsing) sentHistoryDraft = input.value;
    sentHistoryBrowsing = true;
    sentHistoryIndex = Math.max(0, sentHistoryIndex - 1);
  } else {
    if (!sentHistoryBrowsing) return false;
    sentHistoryIndex = Math.min(sentMessageHistory.length, sentHistoryIndex + 1);
    if (sentHistoryIndex === sentMessageHistory.length) sentHistoryBrowsing = false;
  }
  input.value = sentHistoryIndex === sentMessageHistory.length
    ? sentHistoryDraft : sentMessageHistory[sentHistoryIndex];
  input.setSelectionRange(input.value.length, input.value.length);
  autosizeTextarea(input);
  mountedDraft.text = input.value;
  renderSlashMenu();
  return true;
}

function closeSlashMenu(dismiss = false) {
  const menu = $('#chat-slash-menu');
  const input = $('#chat-input');
  if (menu) menu.hidden = true;
  input?.setAttribute('aria-expanded', 'false');
  input?.removeAttribute('aria-activedescendant');
  if (dismiss) state.slashMenu.dismissed = true;
}

function renderSlashMenu() {
  const menu = $('#chat-slash-menu');
  const input = $('#chat-input');
  if (!menu || !input) return;
  const context = slashContext(input);
  const canShow = ['chat', 'sessions'].includes(state.currentView) && Boolean(mountedDraft) &&
    context !== null && !state.slashMenu.dismissed;
  if (!canShow) {
    closeSlashMenu();
    return;
  }

  const query = context.query.toLowerCase();
  const items = slashCommands(context.query);

  state.slashMenu.items = items;
  state.slashMenu.index = Math.max(0, Math.min(state.slashMenu.index, items.length - 1));
  if (!items.length) {
    const typed = query.trim();
    menu.innerHTML = typed
      ? `<div class="chat-slash-empty" role="status">No installed skill, plugin, or tool matches <strong>/${esc(typed)}</strong>. Press Enter to ask the agent about it.</div>`
      : '<div class="chat-slash-empty" role="status">No installed skills, plugins, or tools found.</div>';
  } else {
    let section = '';
    menu.innerHTML = items.map((item, index) => {
      const group = item.type === 'skill' ? 'Skills' : item.type === 'plugin' ? 'Plugins' : 'Tools';
      const heading = group === section ? '' : `<div class="chat-slash-section">${group}</div>`;
      section = group;
      return `${heading}
        <button type="button" class="chat-slash-item" id="chat-slash-option-${index}"
          role="option" aria-selected="${index === state.slashMenu.index}" data-slash-index="${index}">
          ${icon(item.icon)}<span class="chat-slash-item-copy"><strong>${esc(item.command)}</strong>
            <small>${esc(item.description)}</small></span>
        </button>`;
    }).join('');
  }
  menu.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.removeAttribute('aria-activedescendant');
  const active = $(`#chat-slash-option-${state.slashMenu.index}`);
  if (active) input.setAttribute('aria-activedescendant', active.id);
}

function moveSlashMenu(delta) {
  const count = state.slashMenu.items.length;
  if (!count) return;
  state.slashMenu.index = (state.slashMenu.index + delta + count) % count;
  renderSlashMenu();
  $(`#chat-slash-option-${state.slashMenu.index}`)?.scrollIntoView({ block: 'nearest' });
}

function runSlashMenu(index) {
  const item = state.slashMenu.items[index];
  if (!item) return;
  const input = $('#chat-input');
  if (input) {
    const context = slashContext(input);
    if (context) {
      input.value = input.value.slice(0, context.start) + input.value.slice(context.end);
      const caret = Math.min(context.start, input.value.length);
      input.setSelectionRange(caret, caret);
    }
    autosizeTextarea(input);
  }
  if (mountedDraft && input) mountedDraft.text = input.value;
  closeSlashMenu();
  item.run();
}

function recentPaletteFiles() {
  try {
    const files = JSON.parse(store.get('il-recent-files', '[]'));
    return Array.isArray(files) ? files.filter(path => typeof path === 'string' && /^(?:[a-z]:[\\/]|\\\\)/i.test(path)).slice(0, 12) : [];
  } catch { return []; }
}

function rememberPaletteFile(path) {
  const value = String(path || '').trim();
  if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(value)) return;
  store.set('il-recent-files', JSON.stringify([value, ...recentPaletteFiles().filter(item => item.toLowerCase() !== value.toLowerCase())].slice(0, 12)));
}

function cleanPaletteTitle(text, fallback = 'Untitled chat') {
  return cleanChatTitle(text, fallback);
}

function paletteItems() {
  const rawQuery = ($('#cmdk-input')?.value || '').trim();
  const query = rawQuery.replace(/^\//, '').toLowerCase();
  const filter = state.palette.filter || 'all';
  const matches = value => !query || String(value || '').toLowerCase().includes(query);
  const actions = paletteCommands().filter(item => matches([item.title, item.sub, item.keywords].join(' ')));
  const threads = state.threads.filter(thread => !isSubagentThread(thread));
  const chats = threads
    .filter(thread => matches([thread.title, thread.cwd, thread.model, threadProvider(thread)].join(' ')))
    .slice(0, query ? 8 : 5)
    .map(thread => ({
      id: 'chat-' + thread.id, section: 'Chats', title: cleanPaletteTitle(thread.title, 'Untitled chat'),
      sub: [basename(thread.cwd) || 'Folder unavailable', providerLabel(threadProvider(thread))].join(' · '),
      icon: 'chat', run: () => { navigate('sessions'); selectSession(thread.id); },
    }));
  const files = recentPaletteFiles()
    .filter(path => matches(path))
    .slice(0, query ? 8 : 3)
    .map(path => ({
      id: 'file-' + path, section: 'Files', title: basename(path),
      sub: path.replace(/[\\/][^\\/]+$/, ''),
      icon: 'file', run: () => {
        if (!directDraft.files.includes(path)) directDraft.files.push(path);
        rememberPaletteFile(path);
        navigate('chat');
        requestAnimationFrame(() => { if (mountedDraft === directDraft) renderAttachments(); $('#chat-input')?.focus(); });
      },
    }));
  const textItems = query ? (state.chat?.messages || [])
    .filter(message => matches(message.text))
    .slice(-8).reverse()
    .map(message => {
      const body = String(message.text || '').replace(/\s+/g, ' ').trim();
      const offset = Math.max(0, body.toLowerCase().indexOf(query) - 42);
      const snippet = body.slice(offset, offset + 110);
      return {
        id: 'text-' + (message.id || snippet), section: 'Text',
        title: snippet || 'Message match',
        sub: (state.chat?.title || 'Current chat') + (message.role === 'user' ? ' · You' : ' · Agent'),
        icon: 'chat', run: () => {
          navigate('chat');
          requestAnimationFrame(() => {
            const row = [...$$('#chat-transcript [data-key]')].find(element => element.dataset.key.includes(String(message.id || '')));
            row?.scrollIntoView({block:'center',behavior:'smooth'});
          });
        },
      };
    }) : [];
  const people = (state.chat?.team?.members || [])
    .filter(member => matches([member.name, member.task, member.state].join(' ')))
    .slice(0, 8)
    .map(member => ({
      id: 'person-' + member.name, section: 'People', title: member.name,
      sub: [member.task, member.state].filter(Boolean).join(' · '), icon: 'profile', run: () => navigate('chat'),
    }));
  const groups = {all:[],actions,chats,files,text:textItems,people};
  if (filter === 'all') {
    if (query) return [...actions, ...chats, ...files, ...textItems, ...people];
    return [...paletteCommands(), ...chats, ...files];
  }
  return groups[filter] || [];
}

function renderPalette() {
  const list = $('#cmdk-list');
  if (!list) return;
  const search = $('#cmdk-input');
  search.removeAttribute('aria-activedescendant');
  search.setAttribute('aria-expanded', String($('#cmdk').open));
  const items = paletteItems();
  state.palette.items = items;
  state.palette.index = items.length
    ? Math.max(-1, Math.min(state.palette.index, items.length - 1))
    : -1;
  $$('#cmdk-filters [data-palette-filter]').forEach(button => {
    const active = button.dataset.paletteFilter === state.palette.filter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  if (!items.length) {
    const hints = {
      all: 'No matches in chats, files, or actions.',
      actions: 'No matching actions.',
      chats: 'No matching chats.',
      files: 'Recent files you attach in Chat will appear here.',
      text: 'Search messages in the open chat.',
      people: 'Agent names appear here while a team is active.',
    };
    list.innerHTML = `<div class="cmdk-empty">${esc(hints[state.palette.filter] || hints.all)}</div>`;
    return;
  }

  let html = '';
  let section = '';
  items.forEach((item, index) => {
    if (item.section !== section) {
      section = item.section;
      const heading = section === 'Files' ? 'Recent files' : section;
      html += `<div class="cmdk-section">${esc(heading)}</div>`;
    }
    const iconName = item.icon;
    html += `
      <button class="cmdk-item${index === state.palette.index ? ' active' : ''}" data-command-index="${index}" id="cmdk-option-${index}" role="option" tabindex="-1" aria-selected="${index === state.palette.index}" aria-posinset="${index + 1}" aria-setsize="${items.length}">
        <span class="cmdk-icon" aria-hidden="true">${icon(iconName)}</span>
        <div class="cmdk-text-wrap">
          <span class="cmdk-item-title">${esc(item.title)}</span>
          <span class="cmdk-item-sub">${esc(item.sub)}</span>
        </div>
      </button>`;
  });
  list.innerHTML = html;
  const selected = list.querySelector('.cmdk-item.active');
  if (selected) search.setAttribute('aria-activedescendant',selected.id);
  selected?.scrollIntoView({ block: 'nearest' });
}
function openPalette() {
  const dialog = $('#cmdk');
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  const input = $('#cmdk-input');
  if (input) { input.value = ''; input.focus(); }
  state.palette.index = -1;
  state.palette.filter = 'all';
  renderPalette();
}

function closePalette() {
  $('#cmdk-input').removeAttribute('aria-activedescendant');
  $('#cmdk-input').setAttribute('aria-expanded','false');
  const dialog = $('#cmdk');
  if (dialog?.open) dialog.close();
}

function movePalette(delta) {
  const count = state.palette.items.length;
  if (!count) return;
  state.palette.index = state.palette.index < 0
    ? (delta > 0 ? 0 : count - 1)
    : (state.palette.index + delta + count) % count;
  renderPalette();
}

function runPalette(index) {
  if (index < 0) return;
  const item = state.palette.items[index];
  if (!item) return;
  closePalette();
  setTimeout(() => item.run(), 10);
}

/* ---------------- connect dialog ---------------- */

function openConnect() {
  if (isTauri) {
    if (!state.connected) startRuntime(false);
    navigate('guide');
    return;
  }
  if (usesLocalPreview()) {
    if (!state.connected) void startRuntime();
    else navigate('settings/providers');
    return;
  }
  const dialog = $('#connect-dialog');
  const input = $('#token-input');
  setText('#connect-error', '');
  if (input) input.value = '';
  if (dialog && !dialog.open) dialog.showModal();
  setTimeout(() => input?.focus(), 40);
}


async function connectWithTokenValue(token) {
  if (isTauri) { openConnect(); return; }
  if (!token) return;
  try {
    const payload = await api('/threads', { token });
    state.token = token;
    sessionStorage.setItem('factory-token', token);
    state.threads = normalizeThreads(payload);
    reconcileSelection();
    state.lastSync = Date.now();
    await loadCapabilities(true);
    setConnection('online');
    cancelReconnect();
    state.reconnectAttempts = 0;
    renderAll();
    renderSourcesStrip();
    $('#connect-dialog')?.close();
    void loadProviders(true);
    if (state.selected) loadActivity(state.selected, true);
    if (state.currentView === 'chat') loadChat(true);
    return true;
  } catch (err) {
    toast('Connection failed: ' + err.message, 'err');
    setText('#guide-token-error', err.message);
    setText('#connect-error', err.message);
  }
}

async function connectWithToken() {
  if (isTauri) { openConnect(); return; }
  const input = $('#token-input');
  const button = $('#connect-submit');
  const token = input?.value.trim() || '';
  if (!token) {
    setText('#connect-error', 'Paste the access token printed by the companion.');
    input?.focus();
    return;
  }
  if (button) { button.disabled = true; button.textContent = 'Connecting…'; }
  setText('#connect-error', '');
  try {
    const payload = await api('/threads', { token });
    state.token = token;
    sessionStorage.setItem('factory-token', token);
    state.threads = normalizeThreads(payload);
    reconcileSelection();
    state.lastSync = Date.now();
    await loadCapabilities(true);
    setConnection('online');
    cancelReconnect();
    state.reconnectAttempts = 0;
    renderAll();
    $('#connect-dialog')?.close();
    void loadProviders(true);
    if (state.selected) loadActivity(state.selected, true);
    if (state.currentView === 'chat') loadChat(true);
    if (state.currentView === 'voice') refreshVoice(true);
  } catch (err) {
    setText('#connect-error', err?.status === 401
      ? 'Token rejected. Check the companion terminal and try again.'
      : `Cannot reach ${state.base}. Start the companion and try again.`);
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Connect'; }
  }
}

/* ---------------- voice ---------------- */

function speechVoices() {
  try { return window.speechSynthesis?.getVoices?.() || []; }
  catch { return []; }
}

function populateVoiceSelect() {
  const select = $('#set-voice');
  if (!select) return;
  const voices = speechVoices();
  const key = voices.map(v => v.name).join('|');
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.innerHTML = '<option value="">System default</option>' +
      voices.map(v => `<option value="${esc(v.name)}">${esc(v.name)}</option>`).join('');
  }
  select.value = voices.some(v => v.name === state.voiceName) ? state.voiceName : '';
  select._syncCselect?.();
}

function renderVoice() {
  const listening = state.listening;
  const wake = $('#wake-toggle');
  if (wake) {
    wake.classList.toggle('listening', listening);
    wake.setAttribute('aria-pressed', String(listening));
    wake.setAttribute('aria-label', listening ? 'Stop listening' : 'Start listening');
  }
  const conversation = listening && state.voice?.conversationActive;
  setText('#wake-label', conversation ? 'Following you…' : listening ? 'Listening…' : 'Microphone off');
  const spoken = state.voice?.transcript?.trim() || '';
  const transcript = $('#voice-transcript');
  if (transcript) {
    transcript.textContent = spoken ? `“${spoken}”` : '';
    transcript.hidden = !spoken;
  }
  const useButton = $('#voice-use');
  if (useButton) useButton.hidden = !spoken;
  const whisper = state.voice?.engine === 'whisper';
  setText('#voice-engine-name', whisper ? 'Local Whisper' : 'Windows speech');
  const engineHint = $('#voice-engine-hint');
  if (engineHint && whisper) engineHint.textContent = 'Speech is transcribed on this PC with local Whisper.';
  const chatThread = threadById(state.chat?.threadId || '');
  setText('#voice-target', chatThread ? sessionTitle(chatThread) : 'A new chat');
  const wakeState = $('#wake-state');
  if (wakeState) {
    if (state.voice?.error) wakeState.textContent = state.voice.error;
    else if (listening) wakeState.textContent = conversation
      ? 'Conversation on. The agent is following your speech.'
      : 'Say “Intelli-Link”, then your request.';
    else wakeState.textContent = state.connected
      ? 'Click the microphone to start listening hands-free.'
      : 'Start the local service to use the microphone.';
  }
  const toggle = $('#voice-toggle');
  if (toggle) toggle.setAttribute('aria-checked', String(state.voiceEnabled));
  const settingsToggle = $('#set-voice-enabled');
  if (settingsToggle) settingsToggle.setAttribute('aria-checked', String(state.voiceEnabled));
  const engine = $('#voice-engine-label');
  if (engine) engine.textContent = state.voiceName || 'System default voice';
  populateVoiceSelect();
}

let voiceReadSeq = 0;
async function refreshVoice(silent = false) {
  if (!state.connected) { state.listening = false; renderVoice(); return; }
  const seq = ++voiceReadSeq;
  try {
    const voice = normalizeVoice(await api('/voice'));
    if (seq !== voiceReadSeq) return; // a newer read is on its way
    state.voice = voice;
    state.listening = state.voice.listening;
    renderVoice();
  } catch (err) {
    if (err.status === 401) { handleAuthError(); return; }
    state.listening = false;
    renderVoice();
    if (!silent) setText('#wake-state', 'The voice bridge did not answer. Check the companion terminal.');
  }
}

async function toggleWake() {
  if (!state.connected) { toast('Starting the local service…', 'info'); startRuntime(false); return; }
  const button = $('#wake-toggle');
  if (button) button.disabled = true;
  try {
    const path = state.listening ? '/voice/stop' : '/voice/start';
    await api(path, { method: 'POST', body: state.voiceName ? { voice: state.voiceName } : {} });
    await new Promise(resolve => setTimeout(resolve, 550));
    await refreshVoice(true);
    if (state.listening) { store.set('il-voice-ready', '1'); renderGuideSteps(); }
    toast(state.listening ? 'Microphone listening' : 'Microphone stopped');
  } catch (err) {
    if (err.status === 401) handleAuthError();
    else toast(err.message || 'Voice control failed', 'err');
  } finally {
    if (button) button.disabled = false;
  }
}

function speak(text, force = false) {
  if (!('speechSynthesis' in window)) return;
  if (!state.voiceEnabled && !force) return;
  try {
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = speechVoices().find(v => v.name === state.voiceName);
    if (voice) utterance.voice = voice;
    utterance.rate = 1;
    utterance.pitch = 1;
    speechSynthesis.speak(utterance);
  } catch { }
}

function toggleSpoken(enabled) {
  state.voiceEnabled = enabled;
  store.set('il-voice-enabled', enabled ? 'true' : 'false');
  renderVoice();
  if (enabled) speak('Spoken updates are on.', true);
  else { try { speechSynthesis.cancel(); } catch { } }
  toast(enabled ? 'Spoken updates on' : 'Spoken updates off');
}

function useTranscript() {
  const text = state.voice?.transcript?.trim() || '';
  if (!text) { toast('No speech has been captured yet', 'err'); return; }
  const field = $('#feedback-message');
  if (field) { field.value = text; autosizeTextarea(field); }
  setFeedbackMode('session');
  navigate('feedback');
  setTimeout(() => field?.focus(), 80);
  toast('Transcript moved to feedback');
}

/* ---------------- settings ---------------- */

function renderSettings() {
  const base = $('#set-base');
  if (base && document.activeElement !== base) base.value = state.base;
  setText('#set-token', state.token ? 'Stored for this session only' : isTauri ? 'Managed privately by the app' : 'No token stored');
  const auto = $('#set-autoreconnect');
  if (auto) auto.setAttribute('aria-checked', String(state.autoreconnect));
  const toggle = $('#set-voice-enabled');
  if (toggle) toggle.setAttribute('aria-checked', String(state.voiceEnabled));
  const skillSuggest = $('#set-skill-suggest');
  if (skillSuggest) skillSuggest.setAttribute('aria-checked', String(store.get('il-skill-suggest', 'on') !== 'off'));
  setText('#about-runtime', isTauri ? 'Tauri 2 · WebView2' : 'Browser preview');

  const runtime = state.runtime || {};
  setText('#set-conn-detail', state.connected
    ? (runtime.pid ? `Private process · PID ${runtime.pid}` : 'Connected and responding on this PC')
    : (state.status === 'connecting' ? 'Connecting to the local service' : (runtime.error || 'Local service is not responding')));
  setText('#settings-runtime-detail', state.connected
    ? `Connected and responding${runtime.node ? ` · ${runtime.node}` : ''}`
    : state.status === 'connecting' ? 'Connecting to the local service' : 'Windows starts the local service when you open Intelli-Link');
  const signedIn = Boolean(state.codexAccount?.type || providerById('codex')?.connected);
  setText('#codex-account-status', signedIn ? 'Signed in' + (state.codexAccount?.plan ? ' · ' + state.codexAccount.plan : '') : state.connected ? (codexAccountKnown() ? 'Sign in to use your ChatGPT plan.' : codexAccountStatusText()) : 'Open the desktop app or connect the preview to check your account.');
  $('#codex-account-login').hidden = signedIn || (state.connected && !codexAccountKnown());
  $('#codex-account-logout').hidden = !signedIn;
  const providerCount = state.providers.filter(provider => provider.connected || provider.signedIn).length;
  setText('#settings-provider-summary', state.providers.length
    ? `${state.providers.length} providers detected · ${providerCount} connected`
    : 'Connect to check available agents');
  setText('#env-summary', runtime.running
    ? `Runtime online${state.env?.node?.version ? ` · Node ${state.env.node.version}` : ''}${state.codexAccount?.type ? ' · ChatGPT connected' : ''}`
    : 'Open Guide to check the connection');
  populateVoiceSelect();
}

async function saveBase() {
  const input = $('#set-base');
  const value = normalizeBase(input?.value || '');
  state.base = value;
  store.set('il-base', value);
  if (input) input.value = value;
  renderProfile();
  setConnection('offline');
  renderAll();
  toast('Bridge address saved');
  if (state.token) {
    cancelReconnect();
    await refreshAll({ silent: true });
  }
}

function toggleAutoreconnect() {
  state.autoreconnect = !state.autoreconnect;
  store.set('il-autoreconnect', state.autoreconnect ? 'true' : 'false');
  renderSettings();
  if (!state.autoreconnect) cancelReconnect();
  else if (state.token && !state.connected) scheduleReconnect();
  toast(state.autoreconnect ? 'Auto-reconnect enabled' : 'Auto-reconnect disabled');
}

function toggleSkillSuggest() {
  const enabled = store.get('il-skill-suggest', 'on') === 'off';
  store.set('il-skill-suggest', enabled ? 'on' : 'off');
  renderSettings();
  toast(enabled ? 'Skill suggestions enabled' : 'Skill suggestions disabled');
}

function resetLocalData() {
  if (!window.confirm('Reset Intelli-Link local data? This clears your profile, layout, voice and connection settings.')) return;
  try {
    Object.keys(localStorage).filter(key => key.startsWith('il-') || key.startsWith('intellilink-')).forEach(key => localStorage.removeItem(key));
    sessionStorage.removeItem('factory-token');
  } catch { }
  location.reload();
}

/* ---------------- profile ---------------- */

function renderProfile() {
  const caps = allCapabilities();
  setText('#p-sessions', String(state.threads.length));
  setText('#p-tools', String(caps.length));
  setText('#p-sync', state.lastSync ? (timeAgo(state.lastSync) === 'now' ? 'Just now' : timeAgo(state.lastSync)) : 'Never');
  setText('#p-conn', state.connected ? 'Connected' : state.status === 'connecting' ? 'Connecting' : 'Offline');
  setText('#profile-runtime', isTauri ? 'Windows desktop app' : 'Browser preview');
  const avatar = $('#profile-avatar');
  if (avatar) avatar.textContent = initials(state.name);

  const account = state.codexAccount;
  const claude = claudeState();
  const codexConnected = Boolean(account?.type || providerById('codex')?.connected);
  const claudeConnected = Boolean(claude?.signedIn || claude?.connected);
  setText('#profile-codex-state', codexConnected
    ? `Connected${account?.plan ? ` · ${account.plan}` : ''}`
    : state.connected ? (codexAccountKnown() ? 'Not signed in' : codexAccountStatusText()) : 'Connect to check this account');
  setText('#profile-claude-state', claude?.signedIn || claude?.connected
    ? 'Connected'
    : claude?.installed === false ? 'Not installed' : 'Not connected');
  // Onboarding cards keep their layout and only change their status line.
  const label = (button, text, detail) => {
    const small = button.querySelector('small');
    if (small) { small.textContent = detail; button.classList.toggle('connected', text.startsWith('Connected')); }
    else button.textContent = text;
  };
  for (const button of $$('[data-action="codex-login"]')) {
    label(button, codexConnected ? 'Connected · Manage' : codexAccountKnown() ? 'Sign in to ChatGPT' : 'Check account',
      codexConnected ? 'Connected · select to manage' : 'Sign in with your ChatGPT account');
  }
  for (const button of $$('[data-action="claude-connect"]')) {
    label(button, claudeConnected ? 'Connected · Manage' : 'Connect Claude',
      claudeConnected ? 'Connected · select to manage' : 'Subscription, setup token or API key');
  }
  const agyProvider = providerById('antigravity');
  const agyConnected = Boolean(agyProvider?.connected && agyProvider?.chatReady);
  for (const button of $$('[data-action="antigravity-login"]')) {
    label(button, agyConnected ? 'Connected · Refresh' : 'Sign in to Antigravity',
      agyConnected ? `${agyProvider.models?.length || 0} live subscription models` : 'Sign in with your Antigravity subscription');
  }
  setText('#profile-runtime-state', state.runtime.running ? 'Running' : 'Stopped');

  const start = $('#profile-start');
  if (start && start.value !== state.startView) start.value = state.startView;
  const compact = $('#profile-compact');
  if (compact) compact.setAttribute('aria-checked', String(state.collapsed));
  $('#profile-voice')?.setAttribute('aria-checked', String(state.voiceEnabled));

  updateClockLabels();
}

/* ---------------- data refresh ---------------- */

async function loadCapabilities(silent = false) {
  if (!canUseCompanion()) { state.capabilities = []; renderCapabilities(); return; }
  try {
    state.capabilities = normalizeCapabilities(await api('/capabilities'));
  } catch (err) {
    if (err.status === 401) { handleAuthError(); return; }
    state.capabilities = [];
    if (!silent) toast('Live capabilities are unavailable', 'err');
  }
  renderCapabilities();
}

// A refresh the person asked for is visible: a progress line runs across the
// top and the page settles back in when the data arrives.
async function refreshAll(options = {}) {
  if (options.silent) return refreshWorkspace(options);
  const root = document.documentElement;
  const main = $('#window .main');
  if (main && !main.querySelector('.refresh-overlay')) {
    main.insertAdjacentHTML('beforeend', '<div class="refresh-overlay" role="status" aria-live="polite"><span class="refresh-ring" aria-hidden="true"></span><strong>Refreshing workspace…</strong></div>');
  }
  root.classList.remove('workspace-refreshed');
  root.classList.add('workspace-refreshing');
  // The overlay stays long enough to be seen even when the data comes back at once.
  const shown = new Promise(resolve => setTimeout(resolve, 650));
  try {
    const [ok] = await Promise.all([refreshWorkspace(options), shown]);
    return ok;
  } finally {
    root.classList.remove('workspace-refreshing');
    void root.offsetWidth;
    root.classList.add('workspace-refreshed');
    setTimeout(() => root.classList.remove('workspace-refreshed'), 700);
  }
}

async function refreshWorkspace(options = {}) {
  const silent = Boolean(options.silent);
  if (!canUseCompanion()) {
    setConnection('offline');
    renderAll();
    if (!silent && !isTauri) openConnect();
    return false;
  }
  try {
    const payload = await api('/threads');
    state.threads = normalizeThreads(payload);
    reconcileSelection();
    state.lastSync = Date.now();
    setConnection('online');
    cancelReconnect();
    await loadCapabilities(true);
    queueProviderRefresh();
    renderAll();
    if (state.selected) await loadActivity(state.selected, true);
    if (state.currentView === 'chat') await loadChat(true);
    if (state.currentView === 'voice') await refreshVoice(true);
    return true;
  } catch (err) {
    if (err.status === 401) { handleAuthError(); return false; }
    setConnection('offline');
    scheduleReconnect();
    renderAll();
    if (!silent) toast(err.message || 'Local agent service is unreachable', 'err');
    return false;
  }
}

function disconnectLocal(showToast = true) {
  if (isTauri) {
    startRuntime(true);
    return;
  }
  cancelReconnect();
  sessionStorage.setItem('il-manually-disconnected', '1');
  state.token = '';
  sessionStorage.removeItem('factory-token');
  state.threads = [];
  state.capabilities = [];
  state.activity = null;
  state.activityKey = '';
  state.selected = '';
  state.chat = null;
  state.chatKey = '';
  state.chatDraft = false;
  state.voice = null;
  state.listening = false;
  state.lastSync = 0;
  store.del('il-session');
  setConnection('offline');
  renderAll();
  if (showToast) toast('Companion disconnected');
}

/* ---------------- polling / timers ---------------- */

function startPolling() {
  clearInterval(state.timers.poll);
  state.timers.poll = setInterval(() => {
    if (document.hidden) return;
    void pollTick();
    updateClockLabels();
    renderLimitNotice();
  }, 60_000);
  clearInterval(state.timers.threadInventory);
  state.timers.threadInventory = null;
}

let threadInventoryPending = null;
function refreshThreadInventory() {
  if (!canUseCompanion()) return Promise.resolve();
  if (threadInventoryPending) return threadInventoryPending;
  threadInventoryPending = (async () => {
    const payload = await api('/threads');
    state.threads = normalizeThreads(payload);
    reconcileSelection();
    state.lastSync = Date.now();
    renderSessions();
    renderHome();
    renderTargets();
    renderProfile();
    renderStatusbar();
    if (state.currentView === 'chat') {
      renderChatHistory();
      updateSidebarWork();
    }
    if (state.currentView === 'sessions' && state.selected && !threadById(state.selected)) {
      await loadActivity(state.selected, true);
    }
  })().finally(() => { threadInventoryPending = null; });
  return threadInventoryPending;
}

// A live run that has started editing asks for the Workspace once. Probes are
// one at a time and at most every few seconds, so a long run that only reads
// never turns into a stream of Git work.
function probeWorkspaceEdits(runs) {
  if (!paneDock || !canUseCompanion() || workspaceEditProbes.reading) return;
  const live = runs.filter((run) => isLiveRun(run) && run.cwd && !workspaceEditProbes.opened.has(run.id));
  if (!live.length || Date.now() - workspaceEditProbes.at < 6000) return;
  const run = live.find((entry) => !workspaceEditProbes.pending.has(entry.id));
  if (!run) return;
  workspaceEditProbes.at = Date.now();
  workspaceEditProbes.reading = true;
  workspaceEditProbes.pending.add(run.id);
  api(`/workspace/changes?${new URLSearchParams({ runId: run.id })}`)
    .then((result) => {
      if (!Array.isArray(result?.files) || !result.files.length) return;
      workspaceEditProbes.opened.add(run.id);
      // An open workspace belongs to whoever opened it; do not retarget it.
      if (paneDock.isDocked('changes')) return;
      workspaceRun = run;
      workspaceFolder = '';
      paneDock.ensure('changes');
      syncWorkspaceTarget(currentWorkspaceTarget());
    })
    .catch(() => {})
    .finally(() => {
      workspaceEditProbes.pending.delete(run.id);
      workspaceEditProbes.reading = false;
    });
}

// How many runs are live, for the sidebar and a docked runs pane, whether or
// not the runs page is open. Coalesced: a run event during a read reads again.
let lastInventory = '';
function updateRunInventory(runs) {
  const key = 'il-run-notices:' + state.base;
  let previous = null;
  try { previous = JSON.parse(store.get(key, 'null')); } catch {}
  const viewing = !document.hidden && (state.currentView === 'runs' || state.dockedViews?.has('runs'));
  const {entries, events, unread, attention, running} = runNotices(previous, runs, viewing);
  const next = JSON.stringify(entries);
  if (lastInventory !== key + next) {
    lastInventory = key + next;
    store.set(key, next);
    if (events.length) {
      const label = {attention:'Needs input', failed:'Failed', done:'Done', stopped:'Stopped'};
      toast('Agent runs · ' + [...new Set(events)].map(group => label[group] + ' (' + events.filter(value=>value===group).length + ')').join(' · '), events.includes('failed') ? 'err' : 'info');
    }
  }
  if (state.liveRuns !== running || state.runAttention !== attention || state.runUnread !== unread) {
    Object.assign(state, {liveRuns:running, runAttention:attention, runUnread:unread});
    updateSidebarWork();
  }
}
function receiveRuns(runs) {
  updateRunInventory(runs);
  probeWorkspaceEdits(runs);
  const updated = workspaceRun && runs.find(run => run.id === workspaceRun.id);
  if (updated) {
    workspaceRun = updated;
    syncWorkspaceTarget();
  }
}
let liveRunsReading = false, liveRunsAgain = false;
async function refreshLiveRuns() {
  if (!canUseCompanion()) return;
  if (liveRunsReading) { liveRunsAgain = true; return; }
  liveRunsReading = true;
  try {
    const runs = runsOf(await api('/runs'));
    receiveRuns(runs);
  } catch {}
  finally {
    liveRunsReading = false;
    if (liveRunsAgain) { liveRunsAgain = false; void refreshLiveRuns(); }
  }
}

async function pollTick() {
  if (!canUseCompanion() || state.polling) return;
  if (state.currentView === 'runs' || state.dockedViews?.has('runs')) void refreshRuns?.();
  else void refreshLiveRuns();
  state.polling = true;
  try {
    await refreshThreadInventory();
    await loadCapabilities(true);
    queueProviderRefresh(true);
    setConnection('online');
    cancelReconnect();
    if (state.selected && (state.currentView === 'sessions' || !state.activity)) await loadActivity(state.selected, true);
    if (state.currentView === 'chat') await loadChat(true);
    if (state.currentView === 'voice') await refreshVoice(true);
    await syncApprovals();
    // A codex-login event may have been missed while the connection was down.
    if (state.codexLogin) pollCodexLogin();
  } catch (err) {
    if (err.status === 401) handleAuthError();
    else {
      if (state.connected) setConnection('offline');
      scheduleReconnect();
    }
  } finally {
    state.polling = false;
  }
}

function startTimers() {
  startPolling();
  clearInterval(state.timers.activity);
  clearInterval(state.timers.chat);
  clearInterval(state.timers.voice);
  clearInterval(state.timers.clock);
  clearInterval(state.timers.limit);
  clearInterval(state.timers.approvals);
  clearInterval(state.timers.providers);

  let lastRead = 0;
  state.timers.chat = setInterval(() => {
    if (document.hidden || state.currentView !== 'chat' || !state.connected || !state.chat?.providerHistory) return;
    if (Date.now() - lastRead < (state.chat.state === 'working' ? 2500 : 14000)) return;
    lastRead = Date.now();
    void loadChat(true);
  }, 3000);
  void syncApprovals();
  if (providerVisibilityRefresh) document.removeEventListener('visibilitychange', providerVisibilityRefresh);
  document.documentElement.classList.toggle('is-window-hidden', document.hidden);
  providerVisibilityRefresh = () => {
    document.documentElement.classList.toggle('is-window-hidden', document.hidden);
    if (!document.hidden && state.connected) {
      const now = Date.now();
      if (now - (state.codexAccountCheckedAt || 0) > 20_000) loadProviders(true, false);
      if (now - (state.lastSync || 0) > 15_000) void refreshThreadInventory().catch(() => {});
    }
  };
  document.addEventListener('visibilitychange', providerVisibilityRefresh);

}

/* ---------------- actions ---------------- */

function newChat(customCwd) {
  openNewChatDialog({ cwd: customCwd || '' });
}

async function refreshFrom(button) {
  return runWithButtonBusy(button, () => refreshAll());
}

async function runWithButtonBusy(button, action, { busyLabel = '' } = {}) {
  const startedAt = performance.now();
  const keepBusyVisible = () => new Promise(resolve => setTimeout(resolve, Math.max(0, 260 - (performance.now() - startedAt))));
  const origHtml = button ? button.innerHTML : '';
  const shouldSwapLabel = Boolean(button && busyLabel);
  if (button) {
    button.disabled = true;
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    if (shouldSwapLabel) {
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(busyLabel)}</span>`;
    }
  }
  try {
    const result = await action();
    await keepBusyVisible();
    return result;
  }
  catch (error) {
    await keepBusyVisible();
    throw error;
  }
  finally {
    if (button && button.isConnected) {
      if (shouldSwapLabel) button.innerHTML = origHtml;
      button.disabled = false;
      button.classList.remove('is-loading');
      button.removeAttribute('aria-busy');
    }
  }
}

/* ---------------- wiring ---------------- */

function setMobileMenu(open) {
  $('#window').classList.toggle('side-narrow-pinned', open);
  $('#mobile-menu').setAttribute('aria-expanded', String(open));
  $('#mobile-menu').setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
}

let chatHistoryCompactOpen = false;
let chatHistoryWideCollapsed = store.get('il-chat-history-collapsed', 'false') === 'true';

// The docked list's width, read while it is not the wider pop-over, so the
// fold rule in chat-history-fold.js weighs the list as it sits beside messages.
let chatHistoryListWidth = 0;
function chatHistoryFolds(width) {
  const pane = $('#chat-history-pane');
  if (pane && !$('#chat-split')?.classList.contains('history-open')) {
    chatHistoryListWidth = Number.parseFloat(getComputedStyle(pane).width) || chatHistoryListWidth;
  }
  return foldsAt(width, { panelView: Boolean($('.main-split.has-panes')), listWidth: chatHistoryListWidth });
}

function syncChatHistoryLayout() {
  const view = $('#view-chat');
  const split = $('#chat-split');
  const toggle = $('#chat-history-expand');
  if (!view || !split || !toggle) return;
  const width = getZoomedRect(view).width;
  if (!width) return;
  const compact = chatHistoryFolds(width);
  split.classList.toggle('history-compact', compact);
  if (compact) {
    split.classList.add('history-collapsed');
    split.classList.toggle('history-open', chatHistoryCompactOpen);
  } else {
    split.classList.toggle('history-collapsed', chatHistoryWideCollapsed);
    split.classList.remove('history-open');
  }
  toggle.hidden = compact ? chatHistoryCompactOpen : !chatHistoryWideCollapsed;
  toggle.setAttribute('aria-expanded', String(compact ? chatHistoryCompactOpen : !chatHistoryWideCollapsed));
  const closeLabel = compact && chatHistoryCompactOpen;
  toggle.setAttribute('aria-label', closeLabel ? 'Close chat list' : 'Open chat list');
  // Compact + open: the button closes the list, so the arrow points back left.
  toggle.querySelector('use')?.setAttribute('href', closeLabel ? '#i-px-left' : '#i-px-right');
}

function setChatHistoryOpen(open) {
  const view = $('#view-chat');
  const width = view ? getZoomedRect(view).width : 0;
  if (chatHistoryFolds(width)) {
    chatHistoryCompactOpen = open;
  }
  else {
    chatHistoryWideCollapsed = !open;
    store.set('il-chat-history-collapsed', chatHistoryWideCollapsed ? 'true' : 'false');
  }
  syncChatHistoryLayout();
}

function wirePageZoom() {
  let touchStartDist = 0;
  let initialZoom = 100;

  // Touchpad pinch and Ctrl+wheel zoom
  window.addEventListener('wheel', event => {
    if (!event.ctrlKey || isDocReaderOpen()) return;
    event.preventDefault();
    const current = parseInt(store.get('il-zoom', '100'), 10) || 100;
    const delta = event.deltaY;
    if (Math.abs(delta) < 0.5) return;
    const step = delta > 0 ? -5 : 5;
    applyZoom(Math.min(160, Math.max(60, current + step)));
  }, { passive: false });

  // Touchscreen / precision two-finger pinch
  window.addEventListener('touchstart', event => {
    if (isDocReaderOpen()) { touchStartDist = 0; return; }
    if (event.touches.length === 2) {
      const dx = event.touches[0].clientX - event.touches[1].clientX;
      const dy = event.touches[0].clientY - event.touches[1].clientY;
      touchStartDist = Math.hypot(dx, dy);
      initialZoom = parseInt(store.get('il-zoom', '100'), 10) || 100;
    }
  }, { passive: true });

  window.addEventListener('touchmove', event => {
    if (isDocReaderOpen()) return;
    if (event.touches.length === 2 && touchStartDist > 0) {
      event.preventDefault();
      const dx = event.touches[0].clientX - event.touches[1].clientX;
      const dy = event.touches[0].clientY - event.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const factor = dist / touchStartDist;
      const nextZoom = Math.min(160, Math.max(60, Math.round(initialZoom * factor)));
      applyZoom(nextZoom);
    }
  }, { passive: false });

  window.addEventListener('touchend', () => {
    touchStartDist = 0;
  }, { passive: true });

  // Keyboard zoom controls (Ctrl + Plus, Ctrl + Minus, Ctrl + 0)
  window.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.metaKey || event.altKey || isDocReaderOpen()) return;
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      const current = parseInt(store.get('il-zoom', '100'), 10) || 100;
      applyZoom(Math.min(150, current + 10));
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      const current = parseInt(store.get('il-zoom', '100'), 10) || 100;
      applyZoom(Math.max(75, current - 10));
    } else if (event.key === '0') {
      event.preventDefault();
      applyZoom(100);
    }
  });
}

function wire() {
  wirePageZoom();
  const queuePageMemorySave = () => {
    clearTimeout(pageMemorySaveTimer);
    pageMemorySaveTimer = setTimeout(() => savePageMemory(), 160);
  };
  document.addEventListener('scroll', event => {
    if (event.target instanceof Element && event.target.closest('.view:not([hidden])')) queuePageMemorySave();
  }, true);
  document.addEventListener('input', event => {
    if (event.target.matches('input[type="search"],input[aria-label*="Search"],input[placeholder*="Search"]')) queuePageMemorySave();
  }, true);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-filter],[data-chat-filter],[data-tab],.seg-btn')) queuePageMemorySave();
  }, true);
  document.addEventListener('toggle', event => {
    if (event.target instanceof HTMLDetailsElement) queuePageMemorySave();
  }, true);
  window.addEventListener('beforeunload', () => savePageMemory());
  for (const scroller of [$('#chat-messages'), $('#activity')]) {
    scroller.addEventListener('click', event => {
      const details = event.target.closest('summary')?.parentElement;
      if (!details?.matches('.chat-tool,.session-process') || details.open) return;
      openedTranscriptDetails.add(details);
      revealTranscriptDetails(details);
    });
  }
  $('#chat-limit-dismiss').addEventListener('click', () => {
    const model = composerModelId() || state.selectedModel || 'default';
    store.set(limitDismissKey(model), 'true');
    renderLimitNotice();
    $('#chat-input').focus();
  });
  $('#home-limit-switch')?.addEventListener('click', event => {
    event.stopPropagation();
    $('#home-model')?.click();
  });
  $('#chat-limit-switch')?.addEventListener('click', event => {
    event.stopPropagation();
    if (state.chat?.threadId && state.chat?.messages?.length) {
      $('#chat-fork-btn')?.click();
      return;
    }
    $('#chat-model-select')?.click();
  });
  $('#attachment-preview').addEventListener('close', () => {
    previewRevision++;
    if (attachmentPreviewUrl) URL.revokeObjectURL(attachmentPreviewUrl);
    attachmentPreviewUrl = null;
    $('#attachment-preview img').removeAttribute('src');
    $('#attachment-preview-pdf').removeAttribute('src');
    setText('#attachment-preview-text', '');
  });
  $('#attachment-preview').addEventListener('click', event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  const compact = matchMedia('(max-width: 720px)');
  const hover = matchMedia('(any-hover: hover) and (any-pointer: fine)');
  const shell = $('#window');
  let hideSidebarTimer;
  function showSidebarOnHover(event) {
    const canPeek = compact.matches || shell.classList.contains('side-hidden');
    if (!canPeek || !hover.matches || event.pointerType === 'touch') return;
    clearTimeout(hideSidebarTimer);
    shell.classList.add('side-hover-open');
  }
  function hideSidebarOnLeave() {
    clearTimeout(hideSidebarTimer);
    hideSidebarTimer = setTimeout(() => shell.classList.remove('side-hover-open'), 180);
  }
  // The hidden sidebar peeks only while the pointer is on the sidebar toggle
  // (or the peeking sidebar itself); a click docks it. The left page edge no
  // longer opens it, so moving through the chat list never pops it up.
  for (const target of [$('#sidebar-toggle'), $('#mobile-menu'), $('#sidebar')].filter(Boolean)) {
    target.addEventListener('pointerenter', showSidebarOnHover);
    target.addEventListener('pointerleave', hideSidebarOnLeave);
  }
  function resizeMenu() {
    shell.classList.toggle('side-narrow', compact.matches);
    // A hidden docked sidebar only applies to wide windows.
    shell.classList.toggle('side-hidden', !compact.matches && state.collapsed);
    shell.classList.remove('side-hover-open');
    setMobileMenu(false);
  }
  compact.addEventListener('change', resizeMenu);
  resizeMenu();
  $('#mobile-menu').addEventListener('click', () => setMobileMenu(!shell.classList.contains('side-narrow-pinned')));
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#sidebar,#mobile-menu')) setMobileMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (shell.classList.contains('side-narrow-pinned') || shell.classList.contains('side-hover-open'))) {
      shell.classList.remove('side-hover-open');
      setMobileMenu(false);
      $('#mobile-menu').focus();
    }
  });
  if ($('#settings-mobile-return')) $('#settings-mobile-return').onclick = event => { event.preventDefault(); navigate(state.lastWorkspaceView || 'home'); };
  if ($('#settings-return')) $('#settings-return').onclick = event => { event.preventDefault(); navigate(event.currentTarget.hash.slice(1) || 'home'); };
  const runsController = wireRuns({onInventory:receiveRuns,api,invoke,isTauri,state,navigate,allModels,upgradeSelects,
    providerMark: provider => providerLogoMarkup(provider),
    openWorkspace: run => showWorkspace(run),
    openThread: threadId => openChatInMain?.(threadId)});
  accountsController = wireAccounts({ api, state, toast, errorMessage, onChange: () => { queueProviderRefresh(true); renderChatModelSelect(); } });
  wireAccountAdding();
  wireDocs();
  refreshRuns = runsController.refresh;
  openTeamLaunch = runsController.openTeam;
  wireSplitView();
  wireBrowserFit();
  wireWindowControls();
  initTargetPopout();
  wireTargets();
  wireUsage();



  // In a narrow window the sidebar is a slide-out menu; collapsing the docked
  // sidebar there would squeeze the page to a sliver.
  $('#sidebar-toggle')?.addEventListener('click', () => {
    const shell = $('#window');
    if (shell.classList.contains('side-narrow')) setMobileMenu(!shell.classList.contains('side-narrow-pinned'));
    else setSidebar(!state.collapsed);
  });

  document.addEventListener('click', event => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'connect') openConnect();
      else if (action === 'disconnect') disconnectLocal(true);
      else if (action === 'palette') openPalette();
      else if (action === 'sources') openSources();
      else if (action === 'onboard') openOnboard();
      else if (action === 'close-onboard') closeOnboard();
      else if (action === 'skip-onboard') { store.set('il-onboarded', '1'); closeOnboard(); }
      else if (action === 'open-guide') { closeOnboard(); navigate('guide'); }
      else if (action === 'open-token') { navigate('settings/providers'); }
      else if (action === 'start-companion') {
        startRuntime(false).then(ok => { if (ok) checkEnvironment({ force: true }); });
      }
      else if (action === 'runtime-restart') startRuntime(true);
      else if (action === 'runtime-folder') openRuntimeFolder();
      else if (action === 'codex-login') startCodexLogin();
      else if (action === 'claude-connect') openClaudeDialog();
      else if (action === 'antigravity-login') {
        api('/antigravity/login', { method: 'POST', body: {} })
          .then(() => toast('Finish signing in in the Antigravity window. This page updates automatically.', 'info'))
          .catch(error => toast(errorMessage(error), 'err'));
      }
      else if (action === 'close-sources') closeSources();
      else if (action === 'close-editor') closeEditor();
      else if (action === 'close-new-capability') closeDialog('#new-capability-dialog');
      else if (action === 'dismiss-permissions') closeDialog('#permissions-dialog');
      else if (action === 'check-env') checkEnvironment({ force: true });
      else if (action === 'copy') { const t = actionEl.dataset.copy; if (t) copyToClipboard(t); }
      else if (action === 'refresh-activity' && state.selected) loadActivity(state.selected);
      else if (action === 'clear-tools') {
        state.toolFilter = 'all';
        state.toolQuery = '';
        const search = $('#tool-search');
        if (search) search.value = '';
        renderCapabilities();
      }
      return;
    }

    const recentChatEl = event.target.closest('[data-recent-chat]');
    if (recentChatEl) {
      const threadId = recentChatEl.dataset.recentChat;
      if (threadId) selectChatThread(threadId);
      return;
    }

    const memberEl = event.target.closest('[data-team-member]');
    if (memberEl) {
      const parentId = memberEl.dataset.teamMember;
      const index = Number(memberEl.dataset.memberIndex);
      const open = state.memberFocus?.parentId === parentId && state.memberFocus.index === index && state.sessionFocusExplicit;
      if (open) { state.sessionFocusExplicit = false; state.memberFocus = null; renderSessions(); return; }
      selectSession(parentId);
      state.memberFocus = { parentId, index };
      renderSessions();
      return;
    }
    const backEl = event.target.closest('[data-member-back]');
    if (backEl) { state.memberFocus = null; renderSessions(); return; }

    const sessionEl = event.target.closest('[data-session]');
    if (sessionEl) {
      const sid = sessionEl.dataset.session;
      // A row on the Sessions page opens its details there, even when that
      // page is docked beside the chat. Only chat-list rows open the chat.
      // A row on the Sessions page opens its details there, docked or not.
      // Only rows in the chat list and sidebar open the chat.
      const inSessionsPage = Boolean(sessionEl.closest('#view-sessions'));
      if (state.currentView === 'chat' && !inSessionsPage) {
        selectChatThread(sid);
      } else {
        if (!inSessionsPage && state.currentView !== 'sessions') navigate('sessions');
        if (sessionsId() === sid && state.sessionFocusExplicit) {
          state.sessionFocusExplicit = false;
          renderSessions();
        } else {
          selectSession(sid);
        }
      }
      return;
    }

    const docRef = event.target.closest('.message-prose :not(pre) > code.file-ref[data-doc-ref]');
    if (docRef) {
      const preferredCwd = docRef.closest('.dock-chat')?.querySelector('[data-ref="chat-cwd-badge"]')?.title || '';
      const target = resolveReadableDocTarget(docRef.dataset.docRef, { preferredCwd });
      if (target) {
        event.preventDefault();
        void openDocReader({ ...target, api });
        return;
      }
    }

    const outputLink = event.target.closest('.message-output,.message-prose a');
    if (outputLink?.dataset.localPath) {
      event.preventDefault();
      const preferredCwd = outputLink.closest('.dock-chat')?.querySelector('[data-ref="chat-cwd-badge"]')?.title || '';
      const target = resolveReadableDocTarget(outputLink.dataset.localPath, { preferredCwd });
      if (target) {
        void openDocReader({ ...target, api });
        return;
      }
      if (isTauri) invoke('reveal_in_explorer', { path: outputLink.dataset.localPath })
        .catch(error => toast(errorMessage(error, 'Could not show that file in Explorer'), 'err'));
      else toast('Open the desktop app to show this file in Explorer.', 'info');
      return;
    }
    if (outputLink && isTauri) {
      event.preventDefault();
      window.openInAppBrowser(outputLink.href);
      return;
    }
    const image = event.target.closest('[data-recorded-image]');
    if (image) {
      recordedImage(image.dataset.recordedImage)
      .then(source => showAttachmentPreview(image.getAttribute('aria-label')?.replace(/^Preview\s+/i, '') || 'Attached image', source))
        .catch(error => toast(errorMessage(error), 'err'));
      return;
    }
    const copyChat = event.target.closest('[data-copy-chat]');
    if (copyChat) {
      const text = copyChat.closest('.chat-msg')?.messageText ?? copyChat.closest('[data-copy-text]')?.dataset.copyText;
      copyToClipboard(text).then(copied => {
        toast(copied ? 'Message copied' : 'Clipboard unavailable. Select the text and press Ctrl+C.', copied ? 'info' : 'err');
      });
      return;
    }
    const retryChat = event.target.closest('[data-retry-chat]');
    if (retryChat) {
      // Retry sends the prompt that produced this reply again, as a new turn.
      let prompt = retryChat.closest('.chat-msg')?.previousElementSibling;
      while (prompt && !prompt.matches('.chat-msg.me')) prompt = prompt.previousElementSibling;
      const text = prompt?.messageText ?? prompt?.querySelector('.chat-bubble')?.textContent ?? '';
      const input = $('#chat-input');
      if (!text.trim() || !input) { toast('There is no prompt before this reply to send again.', 'err'); return; }
      if (state.chatBusy) { toast('Wait for the agent to finish, then retry.', 'info'); return; }
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      void submitChat();
      return;
    }
    const startModel = event.target.closest('[data-start-model]');
    if (startModel) { selectModel(startModel.dataset.startModel); return; }
    const startFolder = event.target.closest('[data-start-folder]');
    if (startFolder) { void startChatInFolder(startFolder.dataset.startFolder); return; }
    if (event.target.closest('[data-start-folder-pick]')) {
      void (async () => {
        try {
          const title = 'Choose the project folder for this chat';
          const picked = isTauri ? await invoke('pick_folder', { title, start: null }) : (await api('/pick-folder', { method: 'POST', body: { title } })).path;
          if (picked) await startChatInFolder(picked);
        } catch (error) { toast(errorMessage(error, 'Could not open the folder picker.'), 'err'); }
      })();
      return;
    }
    const suggest = event.target.closest('[data-suggest]');
    if (suggest) {
      const input = $('#chat-input');
      if (input) {
        input.value = suggest.dataset.suggest;
        autosizeTextarea(input);
        input.focus();
      }
      return;
    }

    const viewEl = event.target.closest('[data-view]');
    if (viewEl && !event.defaultPrevented) {
      if (viewEl.matches('a') && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      navigate(viewEl.dataset.view);
    }
  });

  $('#session-filter')?.addEventListener('click', event => {
    const button = event.target.closest('[data-session-provider]');
    if (!button) return;
    state.sessionFocusExplicit = false;
    state.filter = 'sessions';
    state.sessionProvider = button.dataset.sessionProvider;
    renderSessions();
  });

  $('#session-group-by')?.addEventListener('click', event => {
    const button = event.target.closest('[data-session-group]');
    if (!button) return;
    state.sessionGroupBy = button.dataset.sessionGroup === 'project' ? 'project' : 'time';
    renderSessions();
  });

  $('#sessions-toggle-internal')?.addEventListener('click', () => {
    state.showInternalSessions = !state.showInternalSessions;
    renderSessions();
  });

  $('#session-list')?.addEventListener('click', async event => {
    const splitBtn = event.target.closest('[data-session-split]');
    if (splitBtn) {
      event.preventDefault();
      event.stopPropagation();
      const id = splitBtn.dataset.sessionSplit;
      if (!id) return;
      if (paneDock?.openChat) paneDock.openChat(id);
      else selectChatThread(id);
      return;
    }
    const forkBtn = event.target.closest('[data-session-fork]');
    if (forkBtn) {
      event.preventDefault();
      event.stopPropagation();
      const id = forkBtn.dataset.sessionFork;
      if (!id) return;
      await selectChatThread(id);
      $('#chat-fork-btn')?.click();
    }
  });

  $('#tool-filter')?.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.toolFilter = button.dataset.filter;
    renderCapabilities();
  });

  let sessionSearchTimer = 0;
  $('#session-search')?.addEventListener('input', event => {
    state.query = event.target.value;
    clearTimeout(sessionSearchTimer);
    if (!state.query.trim()) { renderSessions(); return; }
    sessionSearchTimer = setTimeout(renderSessions, 80);
  });

  $('#tool-search')?.addEventListener('input', event => {
    state.toolQuery = event.target.value;
    renderCapabilities();
  });
  $('#tool-matt').addEventListener('click', () => {
    const input = $('#tool-search');
    input.value = input.value.trim().toLowerCase() === 'matt pocock' ? '' : 'matt pocock';
    input.dispatchEvent(new Event('input'));
  });

  $('#feedback-target')?.addEventListener('change', renderFeedbackPage);
  $('#voice-settings')?.addEventListener('click', () => navigate('settings/voice'));
  $('#feedback-form')?.addEventListener('submit', event => {
    event.preventDefault();
    sendFeedbackForm();
  });
  wireProductFeedback();
  $('#quick-send')?.addEventListener('click', sendQuickTask);
  wireHomeComposer();

  function addAttachment(draft, path, file) {
    if (draft.files.includes(path)) return;
    if (draft.files.length >= 12) throw Error('Choose up to twelve attachments.');
    draft.files.push(path);
    rememberPaletteFile(path);
    if (/\.(png|jpe?g|gif|webp|bmp|pdf|txt|md|csv|json|log)$/i.test(file.name)) attachmentFiles.set(path, file);
    if (mountedDraft === draft) renderAttachments();
  }
  async function stageFiles(files, draft = mountedDraft, add = (path, file) => addAttachment(draft, path, file), count = draft.files.length) {
    if (!state.connected) throw Error('Connect the local service before attaching files.');
    if (files.length + count > 12) throw Error('Choose up to twelve attachments.');
    for (const file of files) {
      if (file.size > 32 * 1024 * 1024) throw Error('Each attachment must be under 32 MB.');
      const data = await new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const {path} = await api('/chat/attachment',{method:'POST',body:{name:file.name,data}});
      add(path, file);
    }
  }
  function clipboardFiles(event) {
    const clipboard = event.clipboardData;
    // Chromium exposes a pasted image through both `files` and `items`.
    // Prefer files when present; merging both lists stages the same image twice.
    const files = Array.from(clipboard?.files || []);
    if (!files.length) {
      for (const item of Array.from(clipboard?.items || [])) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    return files.map((file, index) => {
      if (file.name) return file;
      const extension = ({ 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' })[file.type] || 'png';
      return new File([file], `pasted-image-${Date.now()}-${index + 1}.${extension}`, { type: file.type || 'image/png' });
    });
  }
  // Files dropped anywhere on the composer are attached to the current draft.
  const composer = $('#chat-form');
  composer?.addEventListener('dragover', event => {
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    composer.classList.add('is-dropping');
  });
  composer?.addEventListener('dragleave', event => { if (!composer.contains(event.relatedTarget)) composer.classList.remove('is-dropping'); });
  composer?.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files || []);
    composer.classList.remove('is-dropping');
    if (!files.length) return;
    event.preventDefault();
    stageFiles(files).catch(error => toast(errorMessage(error),'err'));
  });
  // A file dropped elsewhere must not replace the app page.
  window.addEventListener('dragover', event => event.preventDefault());
  window.addEventListener('drop', event => event.preventDefault());
  $('#chat-input').addEventListener('paste', event => {
    const files = clipboardFiles(event);
    if (!files.length) return;
    event.preventDefault();
    stageFiles(files).catch(error => toast(errorMessage(error),'err'));
  });
  // draft: whose files the capture joins (the main composer's by default, or
  // a docked chat's); onChange runs once the files are staged.
  async function captureScreen(draft = mountedDraft, onChange = () => {}) {
    if (!navigator.mediaDevices?.getDisplayMedia) { toast('Screen sharing is unavailable here. Attach a screenshot instead.', 'err'); return; }
    if (!state.connected) { toast('Connect the local service before sharing a screen.', 'err'); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video,0,0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
      if (!blob) throw Error('Could not capture the selected screen.');
      await stageFiles([new File([blob],'screen.png',{type:'image/png'})], draft);
      onChange();
    } catch(error) {
      if (error.name !== 'NotAllowedError') toast(errorMessage(error),'err');
    } finally { stream?.getTracks().forEach(track=>track.stop()); }
  }
  async function pickAttachments(draft = mountedDraft, onChange = () => {}) {
    if (!isTauri) {
      const picker = document.createElement('input');
      picker.type = 'file'; picker.multiple = true; picker.accept = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.rtf,.odt,.zip,.txt,.md,.csv,.tsv,.json,.jsonl,.yaml,.yml,.toml,.ini,.xml,.html,.css,.js,.mjs,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.cs,.php,.sh,.ps1,.sql,.log';
      picker.onchange = () => stageFiles(Array.from(picker.files), draft).then(onChange).catch(error => toast(errorMessage(error),'err'));
      picker.click(); return;
    }
    try {
      const paths = await invoke('pick_chat_files');
      const next = [...new Set([...draft.files, ...paths])];
      if (next.length > 12) throw Error('Choose up to twelve attachments.');
      draft.files.splice(0, draft.files.length, ...next);
      if (mountedDraft === draft) renderAttachments();
      onChange();
    } catch (error) { toast(errorMessage(error), 'err'); }
  }
  composerFiles = { pick: pickAttachments, screen: captureScreen, stage: (files, draft) => stageFiles(files, draft) };
  $('#chat-screen').onclick = () => captureScreen();
  $('#chat-attach').onclick = () => pickAttachments();
  $('#queue-next').addEventListener('click', queueDraft);
  $('#draft-stop').addEventListener('click', stopChat);
  $('#message-queue').addEventListener('click', handleQueueAction);
  $('#chat-form')?.addEventListener('submit', event => {
    event.preventDefault();
    if ($('#chat-send').type !== 'submit') return;
    if (mountedDraft === directDraft) submitChat();
    else submitSessionFeedback();
  });
  $('#codex-permission-mode')?.addEventListener('change', () => saveAndSyncPermission(saveCodexPermissionMode));
  $('#opencode-permission-mode')?.addEventListener('change', () => saveAndSyncPermission(saveOpenCodePermissionMode));
  $('#antigravity-permission-mode')?.addEventListener('change', () => saveAndSyncPermission(saveAntigravityPermissionMode));
  document.addEventListener('click', event => {
    const settings = event.target.closest?.('.permission-settings');
    if (settings) {
      const menu = settings.closest('.permission-menu');
      menu.hidePopover?.();
      navigate('settings/permissions');
      const id = {codex:'codex-permission-mode',claude:'claude-permission',opencode:'opencode-permission-mode',antigravity:'antigravity-permission-mode'}[menu.dataset.provider];
      requestAnimationFrame(() => {
        const trigger = document.getElementById(id)?.closest('.cselect')?.querySelector('.cselect-btn');
        trigger?.scrollIntoView({block:'nearest'});
        trigger?.focus({preventScroll:true});
      });
      return;
    }
    const option = event.target.closest?.('.permission-option');
    const menu = option?.closest('.permission-menu');
    if (!menu) return;
    menu.hidePopover?.();
    void pickPermissionLevel(menu.dataset.provider, option.dataset.level);
  });

  $('#chat-processes-btn')?.addEventListener('click', event => {
    const button = event.currentTarget;
    const popout = $('#chat-processes-popout');
    const open = popout.hidden;
    popout.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  });
  $('#chat-processes-close')?.addEventListener('click', () => {
    $('#chat-processes-popout').hidden = true;
    $('#chat-processes-btn')?.setAttribute('aria-expanded', 'false');
  });
  $('#chat-process-list')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-stop-process]');
    if (!button) return;
    button.disabled = true;
    try {
      await api('/process/stop', { method: 'POST', body: { threadId: state.chat?.threadId, itemId: button.dataset.stopProcess } });
      await loadChat(true);
    } catch (error) { toast(errorMessage(error), 'err'); }
    finally { button.disabled = false; }
  });

  $('#chat-input')?.addEventListener('input', event => {
    if (event.isComposing) return;
    state.slashMenu.dismissed = false;
    state.slashMenu.index = 0;
    if (event.isTrusted) {
      sentHistoryBrowsing = false;
      sentHistoryIndex = sentMessageHistory.length;
    }
    updateStopControls();
    renderSlashMenu();
  });
  $('#chat-input')?.addEventListener('click', renderSlashMenu);
  $('#chat-input')?.addEventListener('keyup', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) renderSlashMenu();
  });
  $('#chat-slash-menu')?.addEventListener('click', event => {
    const option = event.target.closest('[data-slash-index]');
    if (option) runSlashMenu(Number(option.dataset.slashIndex));
  });
  document.addEventListener('click', event => {
    const menu = $('#chat-slash-menu');
    const input = $('#chat-input');
    if (!menu || menu.hidden || menu.contains(event.target) || event.target === input) return;
    closeSlashMenu();
  });
  $('#slash-launch-agent')?.addEventListener('click', () => {
    if (!state.connected) { toast('Connect the local service to launch an agent.', 'err'); return; }
    closeDialog('#skills-dialog');
    $('#launch-run').click();
  });
  $('#chat-input')?.addEventListener('keydown', event => {
    const menu = $('#chat-slash-menu');
    if (!menu?.hidden) {
      if (event.key === 'ArrowDown') { event.preventDefault(); moveSlashMenu(1); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); moveSlashMenu(-1); return; }
      if (event.key === 'Escape') { event.preventDefault(); closeSlashMenu(true); return; }
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && state.slashMenu.items.length) {
        event.preventDefault();
        runSlashMenu(state.slashMenu.index);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('#chat-form')?.requestSubmit();
      return;
    }
    if (event.key === 'Backspace' && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) {
      const skills = draftSkills();
      if (skills.length) {
        event.preventDefault();
        skills.pop();
        renderSkillChip();
      }
      return;
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (cycleSentMessageHistory(event.currentTarget, event.key === 'ArrowUp' ? -1 : 1)) event.preventDefault();
    }
  });

  // Skills: picker, suggestion prompt, and the per-message chip.
  $('#skills-search')?.addEventListener('input', renderSkills);
  $('#skills-matt').addEventListener('click', () => {
    const input = $('#skills-search');
    input.value = input.value.trim().toLowerCase() === 'matt pocock' ? '' : 'matt pocock';
    renderSkills();
  });
  $('#skills-list')?.addEventListener('click', event => {
    const row = event.target.closest('[data-skill-index]');
    if (!row) return;
    const skill = state.skillResults[Number(row.dataset.skillIndex)];
    if (!skill) return;
    closeDialog('#skills-dialog');
    chooseSkill(skill);
  });
  $('#skills-close')?.addEventListener('click', () => closeDialog('#skills-dialog'));
  $('#skills-dialog')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeDialog('#skills-dialog');
  });
  $('#chat-provider-switch-confirm')?.addEventListener('click', () => resolveProviderSwitch(true));
  $('#chat-provider-switch-cancel')?.addEventListener('click', () => resolveProviderSwitch(false));
  $('#chat-provider-switch-dialog')?.addEventListener('cancel', event => {
    event.preventDefault();
    resolveProviderSwitch(false);
  });
  $('#chat-provider-switch-dialog')?.addEventListener('close', () => {
    if (!$('#chat-provider-switch-dialog').open) resolveProviderSwitch(false);
  });

  // Stop the selected turn or cancel the current approval request.
  $('#chat-send').addEventListener('click', event => {
    if (event.currentTarget.type === 'button') stopChat();
  });
  $('#approval-stop')?.addEventListener('click', () => resolveApproval('cancel'));
  $('#set-skill-suggest')?.addEventListener('click', toggleSkillSuggest);

  // Chat history navigation & split pane controls
  openChatInMain = threadId => selectChatThread(threadId);
  async function selectChatThread(threadId) {
    if (!threadId || !state.connected) return;
    // A chat open in the split is not opened a second time in the main view: show that pane. Fork it to continue elsewhere.
    if (paneDock?.dockedChatIds().includes(threadId)) {
      if (state.chat?.threadId === threadId && state.currentView === 'chat') paneDock.close(`chat:${threadId}`);
      else { paneDock.focus(`chat:${threadId}`); return; }
    }
    const intent = ++chatSelectionIntent;
    // Ignore a periodic chat refresh that started before this selection.
    chatRevision++;
    try {
      const snapshot = await api('/chat/select', { method: 'POST', body: { threadId, tail: CHAT_VISIBLE_LIMIT } });
      if (intent !== chatSelectionIntent) return;
      if (snapshot?.threadId !== threadId) throw new Error('The provider returned a different chat. The selected conversation was left unchanged.');
      state.chat = snapshot;
      state.selected = threadId;
      store.set('il-session', threadId);
      chatHistoryThreadId = '';
      state.chatDraft = false;
      state.chatCwd = snapshot.cwd || threadById(threadId)?.cwd || '';
      rememberWorkingFolder(state.chatCwd);
      if (state.chatCwd) store.set('il-chat-cwd', state.chatCwd);
      else store.del('il-chat-cwd');
      if ($('#chat-cwd-input')) $('#chat-cwd-input').value = snapshot.cwd || '';
      navigate('chat');
      syncChatHistoryLayout();
      if ($('#chat-split')?.classList.contains('history-compact')) setChatHistoryOpen(false);
      renderChat();
      scrollTranscriptToLatest($('#chat-messages'));
      renderChatHistory();
      renderSidebarSessions();
      requestAnimationFrame(() => {
        if (intent !== chatSelectionIntent) return;
        const history = $('#chat-history-list');
        scrollItemIntoComfortView(history, history?.querySelector(`[data-chat-id="${CSS.escape(threadId)}"]`));
        const side = $('#side-sessions');
        scrollItemIntoComfortView(side, side?.querySelector(`[data-session="${CSS.escape(threadId)}"]`));
      });
      renderUsage();
      $('#chat-input')?.focus();
    } catch (error) {
      if (intent !== chatSelectionIntent) return;
      toast(errorMessage(error), 'err');
    }
  }

  $('#chat-history-toggle')?.addEventListener('click', () => {
    const isOpen = $('#chat-split')?.classList.contains('history-open') || !$('#chat-split')?.classList.contains('history-collapsed');
    setChatHistoryOpen(!isOpen);
  });
  $('#chat-history-collapse')?.addEventListener('click', () => {
    setChatHistoryOpen(false);
  });
  $('#chat-history-expand')?.addEventListener('click', () => {
    const split = $('#chat-split');
    const isOpen = split?.classList.contains('history-open') || !split?.classList.contains('history-collapsed');
    setChatHistoryOpen(!isOpen);
  });
  window.addEventListener('resize', syncChatHistoryLayout);
  // Docking a pane or opening the browser changes chat width without resizing
  // the window. Keep the history in overlay mode as soon as its own view narrows.
  if (window.ResizeObserver) new ResizeObserver(syncChatHistoryLayout).observe($('#view-chat'));
  $('#chat-sidebar-new')?.addEventListener('click', openNewChatDialog);
  let chatHistorySearchTimer = 0;
  $('#chat-history-search')?.addEventListener('input', event => {
    clearTimeout(chatHistorySearchTimer);
    if (!event.target.value.trim()) { renderChatHistory(); return; }
    chatHistorySearchTimer = setTimeout(renderChatHistory, 80);
  });
  $('#chat-history-filter')?.addEventListener('click', event => {
    const btn = event.target.closest('.seg-btn');
    if (!btn) return;
    $('#chat-history-filter .seg-btn.active')?.classList.remove('active');
    btn.classList.add('active');
    for (const item of btn.parentElement.querySelectorAll('[data-chat-filter]')) item.setAttribute('aria-pressed',String(item === btn));
    renderChatHistory();
  });
  $('#chat-history-list')?.addEventListener('click', event => {
    const item = event.target.closest('[data-chat-id]');
    if (item?.dataset?.chatId) {
      selectChatThread(item.dataset.chatId);
    }
  });
  $('#chat-show-older')?.addEventListener('click', () => {
    showOlderChats = !showOlderChats;
    renderChatHistory();
  });
  // Persistent usage-limit banner: open inside the floating in-app browser sidebar.
  const openLimitPage = url => {
    openInAppBrowser(url);
  };
  $('#chat-limit-credits')?.addEventListener('click', () => openLimitPage('https://chatgpt.com/codex/settings/usage'));
  $('#chat-limit-upgrade')?.addEventListener('click', () => openLimitPage('https://chatgpt.com/pricing'));
  $('#chat-limit-close')?.addEventListener('click', () => {
    const model = composerModelId() || state.selectedModel || 'default';
    store.set(limitDismissKey(model), 'true');
    renderLimitNotice();
    $('#chat-input')?.focus();
  });

  $('#quick-target')?.addEventListener('change', renderHomeComposer);

  for (const selector of ['#hero-connect', '#guide-connect', '#tools-connect', '#profile-connect', '#p-token-btn', '#set-token-change']) {
    $(selector)?.addEventListener('click', openConnect);
  }

  for (const selector of ['#sessions-refresh', '#tools-refresh', '#p-refresh']) {
    const button = $(selector);
    button?.addEventListener('click', () => refreshFrom(button));
  }

  const closeSessionFocus = () => {
    state.sessionFocusExplicit = false;
    state.memberFocus = null;
    renderSessions();
  };
  $('#detail-close')?.addEventListener('click', closeSessionFocus);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || state.currentView !== 'sessions' || !state.sessionFocusExplicit) return;
    if (document.querySelector('dialog[open]') || event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    closeSessionFocus();
  });
  $('#detail-open')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const threadId = sessionsId();
    if (!threadId || !state.connected) return;
    button.disabled = true;
    try {
      const snapshot = await api('/chat/select', { method: 'POST', body: { threadId, tail: CHAT_VISIBLE_LIMIT } });
      chatRevision++;
      state.chat = snapshot;
      if (sessionsId() !== threadId) return;
      state.selected = threadId;
      store.set('il-session', threadId);
      state.chatDraft = false;
      chatHistoryThreadId = '';
      if ($('#chat-cwd-input')) $('#chat-cwd-input').value = snapshot.cwd || '';
      navigate('chat');
      $('#chat-input').focus();
    } catch (error) {
      if (sessionsId() === threadId) {
        setText('#chat-error', errorMessage(error));
        $('#chat-error').classList.add('error');
      }
    } finally {
      button.disabled = false;
    }
  });

  $('#chat-refresh')?.addEventListener('click', event => { void runWithButtonBusy(event.currentTarget, () => loadChat()); });
  $('#p-disconnect')?.addEventListener('click', () => disconnectLocal(true));
  $('#tb-status')?.addEventListener('click', () => {
    navigate('settings/connection');
  });

  $('#cmdk-open')?.addEventListener('click', openPalette);
  $('#connect-submit')?.addEventListener('click', connectWithToken);
  $('#guide-connect')?.addEventListener('click', openConnect);

  const connectForm = $('#connect-dialog form');
  connectForm?.addEventListener('submit', event => {
    const submitter = event.submitter;
    if (submitter && submitter.value === 'cancel') return;
    event.preventDefault();
    connectWithToken();
  });
  $('#token-input')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      connectWithToken();
    }
  });
  $('#connect-dialog')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });

  $('#cmdk-input')?.addEventListener('input', () => {
    state.palette.index = -1;
    renderPalette();
  });
  $('#cmdk-filters')?.addEventListener('click', event => {
    const button = event.target.closest('[data-palette-filter]');
    if (!button) return;
    state.palette.filter = button.dataset.paletteFilter || 'all';
    state.palette.index = -1;
    renderPalette();
  });
  $('#cmdk-input')?.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); movePalette(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); movePalette(-1); }
    else if (event.key === 'Enter') { event.preventDefault(); runPalette(state.palette.index); }
    else if (event.key === 'Escape') { event.preventDefault(); closePalette(); }
  });
  $('#cmdk-list')?.addEventListener('click', event => {
    const item = event.target.closest('[data-command-index]');
    if (item) runPalette(Number(item.dataset.commandIndex));
  });
  $('#cmdk')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closePalette();
  });

  $('#wake-toggle')?.addEventListener('click', toggleWake);
  $('#voice-toggle')?.addEventListener('click', () => toggleSpoken(!state.voiceEnabled));
  $('#set-voice-enabled')?.addEventListener('click', () => toggleSpoken(!state.voiceEnabled));
  $('#voice-test')?.addEventListener('click', () => speak('Intelli-Link voice is ready.', true));
  $('#voice-use')?.addEventListener('click', useTranscript);
  $('#set-voice')?.addEventListener('change', event => {
    state.voiceName = event.target.value;
    store.set('il-voice', state.voiceName);
    renderVoice();
    toast(`Voice set to ${state.voiceName || 'the default voice'}`);
  });

  $('#set-base-save')?.addEventListener('click', saveBase);
  $('#set-base')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); saveBase(); }
  });
  $('#set-autoreconnect')?.addEventListener('click', toggleAutoreconnect);
  $('#reset-data')?.addEventListener('click', resetLocalData);

  const nameInput = $('#profile-name-input');
  nameInput?.addEventListener('input', () => {
    const value = nameInput.value.trim() || 'User';
    state.name = value;
    store.set('il-name', value);
    autoSize(nameInput, 4, 28);
    applyProfile();
    renderHome();
  });
  let nameShown = state.name;
  nameInput?.addEventListener('blur', () => {
    nameInput.value = state.name;
    autoSize(nameInput, 4, 28);
    if (state.name !== nameShown) toast('Name saved');
    nameShown = state.name;
  });

  const roleInput = $('#profile-role-input');
  roleInput?.addEventListener('input', () => {
    const value = roleInput.value.trim() || 'Personal workspace';
    state.role = value;
    store.set('il-role', value);
    autoSize(roleInput, 6, 40);
    applyProfile();
  });
  let roleShown = state.role;
  roleInput?.addEventListener('blur', () => {
    roleInput.value = state.role;
    autoSize(roleInput, 6, 40);
    if (state.role !== roleShown) toast('Workspace description saved');
    roleShown = state.role;
  });

  $('#profile-start')?.addEventListener('change', event => {
    const value = event.target.value || 'home';
    state.startView = value;
    store.set('il-start', value);
    const label = event.target.options[event.target.selectedIndex]?.text || 'Home';
    toast(`Opens on ${label} next time`);
  });

  $('#profile-compact')?.addEventListener('click', () => {
    setSidebar(!state.collapsed);
    renderProfile();
  });

  $('#profile-voice')?.addEventListener('click', () => {
    toggleSpoken(!state.voiceEnabled);
    renderProfile();
  });

  $$('textarea').forEach(el => el.addEventListener('input', () => autosizeTextarea(el)));

  $('#quick-input')?.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendQuickTask(); }
  });
  $('#feedback-message')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendFeedbackForm(); }
  });

  document.addEventListener('keydown', event => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === 'k') {
      event.preventDefault();
      if ($('#cmdk')?.open) closePalette();
      else openPalette();
    } else if (key === 'b' && event.shiftKey) {
      event.preventDefault();
      $('#tb-browser-btn')?.click();
    } else if (key === 'b') {
      event.preventDefault();
      $('#sidebar-toggle')?.click();
    } else if (event.code === 'Backslash' && !event.shiftKey) {
      event.preventDefault();
      $('#tb-split-btn')?.click();
    } else if (event.key === ',' && !event.shiftKey) {
      event.preventDefault();
      navigate('settings');
    } else if (['1', '2', '3', '4', '5'].includes(event.key)) {
      event.preventDefault();
      navigate(['home', 'sessions', 'tools', 'chat', 'profile'][Number(event.key) - 1]);
    } else if (key === 'r') {
      event.preventDefault();
      refreshAll();
    }
  });

  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = () => renderVoice();
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.booted && state.connected) refreshAll({ silent: true });
  });

  // Workspace button toggles Workspace dropdown menu
  const wsBtn = $('#workspace-btn');
  const wsMenu = $('#workspace-menu');
  if (wsBtn && wsMenu) {
    wsBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = !wsMenu.hidden;
      wsMenu.hidden = open;
      wsBtn.setAttribute('aria-expanded', String(!open));
      if (!open) {
        const r = getZoomedRect(wsBtn);
        wsMenu.style.top = (r.bottom + 6) + 'px';
        wsMenu.style.left = r.left + 'px';
      }
    });
    const closeWsMenu = () => {
      if (wsMenu.hidden) return;
      wsMenu.hidden = true;
      wsBtn.setAttribute('aria-expanded', 'false');
    };
    // Choosing an item, clicking anywhere else, or Escape closes the menu.
    // Capture, so a control that stops its click does not keep it open.
    document.addEventListener('click', e => {
      if (wsMenu.hidden || wsBtn.contains(e.target)) return;
      if (!wsMenu.contains(e.target) || e.target.closest('button, a, [role="menuitem"]')) closeWsMenu();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeWsMenu(); });
  }

  // Setup guide button in top panel opens guide page
  $('#tb-guide-btn')?.addEventListener('click', () => navigate('guide'));

  // Guide direct auto-detect and connect
  $('#guide-autodetect')?.addEventListener('click', async () => {
    const btn = $('#guide-autodetect');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch(state.base + '/pair-token');
      if (r.ok) {
        const data = await r.json();
        if (data.token) {
          const inp = $('#guide-token-input');
          if (inp) inp.value = data.token;
          setText('#guide-token-error', '');
          toast('Token auto-detected!');
          await connectWithTokenValue(data.token);
        }
      } else {
        setText('#guide-token-error', 'Companion bridge returned ' + r.status);
      }
    } catch {
      setText('#guide-token-error', 'Companion not running on port 4174. Run node companion.mjs');
    }
    if (btn) btn.disabled = false;
  });

  $('#guide-connect-direct')?.addEventListener('click', () => {
    const token = $('#guide-token-input')?.value.trim();
    if (!token) {
      setText('#guide-token-error', 'Please paste your 64-character token');
      return;
    }
    connectWithTokenValue(token);
  });

  // Sidebar tooltip (collapsed)
  const sidePop = $('#side-pop');
  if (sidePop) {
    document.querySelector('.sidebar')?.addEventListener('mouseover', e => {
      const item = e.target.closest('.nav-item');
      if (!item || !document.getElementById('window')?.classList.contains('side-collapsed')) return;
      const r = getZoomedRect(item);
      const label = item.querySelector('span')?.textContent || item.title || '';
      const ic = item.querySelector('.ic')?.outerHTML || '';
      sidePop.innerHTML = ic + `<span class='sp-title'>${esc(label)}</span>`;
      sidePop.style.top = (r.top + r.height / 2) + 'px';
      sidePop.style.left = (r.right + 14) + 'px';
      sidePop.classList.add('show');
    });
    document.querySelector('.sidebar')?.addEventListener('mouseout', e => {
      if (!e.target.closest('.nav-item')) return;
      sidePop.classList.remove('show');
    });
  }

  // Sources strip manage button
  $('#sources-strip-manage')?.addEventListener('click', openSources);

  // Onboard autodetect
  $('#onboard-autodetect')?.addEventListener('click', async () => {
    const btn = $('#onboard-autodetect');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch(state.base + '/pair-token');
      if (r.ok) {
        const data = await r.json();
        if (data.token) {
          const inp = $('#onboard-token');
          if (inp) inp.value = data.token;
          setText('#onboard-error', '');
          toast('Token auto-detected!');
        }
      }
    } catch { setText('#onboard-error', 'Companion not running on port 4174'); }
    if (btn) btn.disabled = false;
  });

  // Onboard next/back
  $('#onboard-next')?.addEventListener('click', () => onboardStep(1));
  $('#onboard-back')?.addEventListener('click', () => onboardStep(-1));

  // Sources dialog
  $('#sources-save')?.addEventListener('click', saveSources);
  $('#sources-reset')?.addEventListener('click', resetSources);

  // Editor save
  $('#editor-save')?.addEventListener('click', saveCapabilityEdit);

  // wm-connect / wm-disconnect
  $('#wm-connect')?.addEventListener('click', () => { wsMenu && (wsMenu.hidden = true); openConnect(); });
  $('#wm-disconnect')?.addEventListener('click', () => { wsMenu && (wsMenu.hidden = true); disconnectLocal(true); });

  // Provider cards (Settings) and agent cards (Agent connections, docked or main)
  const runProviderBusy = async (actionKey, button, busyLabel, task) => {
    if (busyProviderActions.has(actionKey)) return undefined;
    busyProviderActions.set(actionKey, busyLabel);
    try {
      return await runWithButtonBusy(button, task, { busyLabel });
    } finally {
      busyProviderActions.delete(actionKey);
      renderAgentCards();
    }
  };
  const onProviderAction = async event => {
    const button = event.target.closest('[data-provider-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.providerAction;
    if (action === 'configure') navigate('settings/providers');
    else if (action === 'copy-install') {
      const ok = await copyToClipboard(button.dataset.value || '');
      if (ok) {
        button.classList.add('is-copied');
        const original = button.dataset.origLabel || button.textContent;
        button.dataset.origLabel = original;
        button.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg><span>Copied!</span>';
        setTimeout(() => {
          button.classList.remove('is-copied');
          button.textContent = original;
        }, 1800);
      }
      toast(ok ? 'Install command copied. Run it in a terminal, then check again.' : 'Could not copy the command', ok ? 'ok' : 'err');
    } else if (action === 'codex-login') {
      await runProviderBusy(action, button, 'Starting…', () => startCodexLogin());
    } else if (action === 'codex-refresh') {
      if (!canUseCompanion()) { toast('Start the local service first', 'err'); return; }
      try {
        const acct = await runProviderBusy(action, button, 'Checking…', async () => {
          const fresh = await api('/codex-account?refresh=true');
          await loadProviders(false, true);
          if (!state.rateLimits && (fresh?.type || providerById('codex')?.connected)) {
            const rl = await api('/rate-limits').catch(() => null);
            if (rl) {
              const id = codexAccountIdentity();
              state.rateLimits = id ? { ...rl, accountId: id } : rl;
            }
          }
          await accountsController?.refresh();
          await loadUsageSummary(true);
          renderUsage();
          return fresh;
        });
        const codexProv = providerById('codex');
        const plan = acct?.plan || codexProv?.plan || '';
        const signedIn = Boolean(acct?.type || codexProv?.connected);
        toast(signedIn ? `ChatGPT account checked${plan ? ` · ${plan}` : ''}` : 'ChatGPT is not signed in', signedIn ? 'ok' : 'info');
      } catch (error) { toast(errorMessage(error), 'err'); }
    } else if (action === 'codex-logout') {
      if (!window.confirm('Sign ChatGPT out of Intelli-Link on this PC?')) return;
      try {
        await runProviderBusy(action, button, 'Signing out…', async () => {
          await api('/codex-logout', { method: 'POST' });
          await loadProviders(false, true);
          await accountsController?.refresh();
        });
        toast('ChatGPT signed out');
      } catch (error) { toast(errorMessage(error), 'err'); }
    } else if (action === 'claude-manage') openClaudeDialog();
    else if (action === 'opencode-start') {
      if (!canUseCompanion()) { toast('Start the local service first', 'err'); return; }
      try {
        const data = await runProviderBusy(action, button, 'Starting…', async () => {
          const res = await api('/opencode/start', { method: 'POST' });
          await loadProviders(false, true);
          await accountsController?.refresh();
          return res;
        });
        toast(data?.detail || 'OpenCode service started');
      } catch (error) { toast(errorMessage(error), 'err'); }
    } else if (action === 'antigravity-login') {
      if (!canUseCompanion()) { toast('Start the local service first', 'err'); return; }
      try {
        await runProviderBusy(action, button, 'Opening…', async () => {
          await api('/antigravity/login', { method: 'POST', body: {} });
        });
        toast('Finish signing in in the Antigravity window. This page updates automatically.', 'info');
      } catch (error) { toast(errorMessage(error), 'err'); }
    } else if (action === 'antigravity-refresh') {
      if (!canUseCompanion()) { toast('Start the local service first', 'err'); return; }
      try {
        const status = await runProviderBusy(action, button, 'Checking…', async () => {
          const fresh = await api('/antigravity/status?refresh=true');
          await loadProviders(false, true);
          await accountsController?.refresh();
          await loadUsageSummary(true);
          renderUsage();
          return fresh;
        });
        const agyProv = providerById('antigravity');
        const signedIn = Boolean(status?.signedIn ?? agyProv?.connected);
        const count = (status?.models || agyProv?.models || []).length;
        toast(signedIn ? `Antigravity checked${count ? ` · ${count} model${count === 1 ? '' : 's'}` : ''}` : 'Antigravity is not signed in', signedIn ? 'ok' : 'info');
      } catch (error) { toast(errorMessage(error), 'err'); }
    } else if (action === 'providers-refresh') {
      if (!canUseCompanion()) { toast('Start the local service first', 'err'); return; }
      try {
        await runProviderBusy(action, button, 'Checking…', async () => {
          await loadProviders(false, true);
          await accountsController?.refresh();
          await loadUsageSummary(true);
          renderUsage();
        });
        toast('Agent connections checked');
      } catch (error) { toast(errorMessage(error), 'err'); }
    }
  };
  $('#window')?.addEventListener('click', async event => {
    const inlineBtn = event.target.closest('[data-copy-inline]');
    if (inlineBtn) {
      event.stopPropagation();
      const ok = await copyToClipboard(inlineBtn.dataset.copyInline || '');
      if (ok) {
        inlineBtn.classList.remove('is-copied');
        void inlineBtn.offsetWidth;
        inlineBtn.classList.add('is-copied');
        setTimeout(() => inlineBtn.classList.remove('is-copied'), 1800);
        toast('Install command copied');
      } else {
        toast('Could not copy the command', 'err');
      }
      return;
    }
    if (event.target.closest('[data-provider-action]')) {
      return onProviderAction(event);
    }
  });
  $('#agents-start')?.addEventListener('click', event => {
    void runWithButtonBusy(event.currentTarget, () => startRuntime(false)).catch(error => toast(errorMessage(error), 'err'));
  });
  // Agent connections model list
  $('#home-models')?.addEventListener('click', event => {
    const chip = event.target.closest('[data-model-id]');
    if (!chip) return;
    selectModel(chip.dataset.modelId);
  });

  $$('[data-home-prompt]').forEach(button => button.addEventListener('click', () => {
    const input = $('#quick-input');
    if (!input) return;
    input.value = button.dataset.homePrompt || '';
    autosizeTextarea(input);
    input.focus();
  }));
  $('#home-login-copy')?.addEventListener('click', () => {
    const code = state.codexLogin?.userCode;
    if (!code) return;
    copyToClipboard(code).then(ok => toast(ok ? 'Device code copied' : 'Could not copy the code', ok ? 'ok' : 'err'));
  });

  // Chat model picker
  const modelMenu = $('#chat-model-menu');

  // Minimal composer: the + menu holds attach and share screen.
  const plusMenu = $('#chat-plus-menu');
  function positionPlusMenu() {
    const btn = $('#chat-plus');
    if (!btn || !plusMenu) return;
    const rect = getZoomedRect(btn);
    const viewport = getZoomedViewport();
    Object.assign(plusMenu.style, { position: 'fixed', margin: '0', top: 'auto', right: 'auto', left: Math.max(12, rect.left) + 'px', bottom: Math.max(12, viewport.height - rect.top + 6) + 'px' });
  }
  plusMenu?.addEventListener('beforetoggle', event => { if (event.newState === 'open') positionPlusMenu(); });
  plusMenu?.addEventListener('click', event => { if (event.target.closest('.compose-plus-item')) plusMenu.hidePopover(); });
  registerFloatingReposition(() => { if (plusMenu?.matches(':popover-open')) positionPlusMenu(); });
  // Every account menu, in the main chat or a docked one, opens above its own chip.
  const placeAccountMenu = menu => {
    const chip = menu.id && document.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`);
    if (!chip) return;
    if (menu.id === 'home-permission-menu') {
      // On Home there is room below the composer, so the menu opens there and covers nothing.
      const rect = getZoomedRect(chip);
      const viewport = getZoomedViewport();
      Object.assign(menu.style, {
        position: 'fixed', margin: '0', bottom: 'auto', left: 'auto',
        top: rect.bottom + 6 + 'px',
        right: Math.max(12, viewport.width - rect.right) + 'px',
        maxHeight: Math.max(120, viewport.height - rect.bottom - 18) + 'px',
      });
      return;
    }
    // The permission chip is the last thing in its composer row: its menu opens leftwards, over its own column.
    const fitsRight = !menu.classList.contains('permission-menu') && getZoomedRect(chip).left + 372 <= getZoomedViewport().width;
    placePopoverAbove(menu, chip, { align: fitsRight ? 'left' : 'right' });
  };
  document.addEventListener('beforetoggle', event => {
    if (event.newState === 'open' && event.target.matches?.('.account-menu')) placeAccountMenu(event.target);
  }, true);
  registerFloatingReposition(() => document.querySelectorAll('.account-menu:popover-open').forEach(placeAccountMenu));

  wireDictation($('#chat-mic'), $('#chat-input'), $('#chat-form'));
  $('#chat-model-select').addEventListener('click', event => {
    if (!event.currentTarget.hasAttribute('popovertarget')) navigate('settings/providers');
  });
  $('#chat-reasoning').addEventListener('input', event => {
    delete event.currentTarget.dataset.recorded;
    syncChatEffort();
    const option = chatEfforts[event.currentTarget.valueAsNumber];
    const model = composerModelId();
    if (option) store.set(chatEffortPreferenceKey(model), option.value);
    const selectedChat = state.chat;
    const selectedThread = threadById(selectedChat?.threadId || state.selected);
    const sessionLabel = selectedChat?.threadId
      ? (selectedThread?.title || selectedChat.title || 'Continuing conversation')
      : 'New conversation';
    renderChatSessionMeta(selectedChat, sessionLabel);
  });
  function positionModelMenu() {
    const btn = $('#chat-model-select');
    if (!btn || !modelMenu || !btn.isConnected || !btn.getClientRects().length) return;
    placePopoverAbove(modelMenu, btn, { align: 'right' });
    modelMenu.style.width = '';
  }
  $('#chat-model-select')?.addEventListener('pointerdown', positionModelMenu);
  $('#chat-model-select')?.addEventListener('click', positionModelMenu);
  registerFloatingReposition(() => {
    if (modelMenu.matches(':popover-open')) positionModelMenu();
  });
  modelMenu.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') {
      closeOtherUsagePopovers(null);
      positionModelMenu();
    }
  });
  modelMenu.addEventListener('toggle', () => positionModelMenu());
  modelMenu.addEventListener('click', event => {
    const option = event.target.closest('button[data-pick]');
    if (!option || option.disabled) return;
    modelMenu.hidePopover();
    if (mountedDraft === directDraft) selectModel(option.dataset.pick);
    else {
      mountedDraft.model = option.dataset.pick;
      renderChatModelSelect();
    }
    renderUsage();
    renderLimitNotice();
    renderStatusbar();
    $('#chat-model-select').focus();
  });

  // Agent instructions
  const editor = $('.instructions-editor');
  const expand = $('#expand-instructions');
  function sizeInstructions(open) {
    editor.classList.toggle('expanded',open);
    expand.textContent = open ? 'Reduce editor' : 'Expand editor';
    expand.setAttribute('aria-expanded',String(open));
  }
  expand.onclick = () => { sizeInstructions(!editor.classList.contains('expanded')); $('#agent-instructions').focus(); };
  editor.onkeydown = event => { if(event.key === 'Escape') sizeInstructions(false); };
  $('#agent-instructions').oninput = () => { instructionDirty = true; instructionVersion++; setText('#agent-instructions-status','Unsaved changes'); };
  $('#agent-instructions-save')?.addEventListener('click', saveAgentInstructions);
  $('#agent-instructions-reset').addEventListener('click', () => {
    $('#agent-instructions').value = instructionDefaults;
    instructionDirty = true;
    instructionVersion++;
    setText('#agent-instructions-status', 'Default restored in the editor. Save to apply it.');
    toast('Default restored in the editor. Save to apply it.', 'info');
  });

  // Codex settings + sign-in dialog
  $('#codex-account-refresh')?.addEventListener('click', async event => {
    try { await runWithButtonBusy(event.currentTarget, async () => { await api('/codex-account?refresh=true'); await loadProviders(false); }); toast('ChatGPT account refreshed'); }
    catch (error) { toast(errorMessage(error), 'err'); }
  });
  $('#codex-account-login')?.addEventListener('click', startCodexLogin);
  $('#codex-account-logout')?.addEventListener('click', async () => {
    if (!window.confirm('Sign ChatGPT out of Intelli-Link on this PC?')) return;
    try { await api('/codex-logout', { method: 'POST' }); toast('ChatGPT signed out'); await loadProviders(false); }
    catch (error) { toast(errorMessage(error), 'err'); }
  });
  const copyCodexCode = () => {
    const code = state.codexLogin?.userCode;
    if (!code) return;
    copyToClipboard(code).then(ok => toast(ok ? 'Device code copied' : 'Could not copy the code', ok ? 'ok' : 'err'));
  };
  $('#codex-login-copy')?.addEventListener('click', copyCodexCode);
  $('#codex-dialog-copy')?.addEventListener('click', copyCodexCode);
  const openCodexPage = () => {
    const url = state.codexLogin?.verificationUrl;
    if (!url) { toast('No sign-in link yet', 'err'); return; }
    openCodexVerification(url);
  };
  $('#codex-login-link')?.addEventListener('click', openCodexPage);
  $('#codex-dialog-open')?.addEventListener('click', openCodexPage);
  $('#codex-dialog-close')?.addEventListener('click', () => closeDialog('#codex-login-dialog'));
  $('#codex-dialog-cancel')?.addEventListener('click', () => {
    const loginId = state.codexLogin?.loginId;
    clearCodexLogin();
    if (loginId) api('/codex-login/cancel', { method: 'POST', body: { loginId } }).catch(error => toast(errorMessage(error), 'err'));
  });

  // Claude dialog
  $('#claude-login-btn')?.addEventListener('click', () => claudeLogin('claudeai'));
  $('#claude-console-btn')?.addEventListener('click', () => claudeLogin('console'));
  $('#claude-setup-btn')?.addEventListener('click', claudeSetupToken);
  $('#claude-token-save')?.addEventListener('click', saveClaudeTokenFromDialog);
  $('#claude-key-save')?.addEventListener('click', saveClaudeKeyFromDialog);
  $('#claude-permission')?.addEventListener('change', () => saveAndSyncPermission(saveClaudePermission));
  $('#claude-logout')?.addEventListener('click', claudeLogout);
  $('#claude-refresh')?.addEventListener('click', async event => {
    try { await runWithButtonBusy(event.currentTarget, async () => { await api('/claude/status?refresh=true'); await loadProviders(false); renderClaudeDialog(); }); }
    catch (error) { toast(errorMessage(error), 'err'); }
  });
  $('#claude-token-input')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); saveClaudeTokenFromDialog(); }
  });
  $('#claude-key-input')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); saveClaudeKeyFromDialog(); }
  });
  $('#claude-key-input')?.addEventListener('input', () => setClaudeKeyFieldError());
  document.addEventListener('click', event => {
    const dialog = event.target;
    if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
    const bounds = dialog.getBoundingClientRect();
    const outside = event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom;
    if (outside) dialog.close();
  });
  for (const selector of ['#claude-dialog-close', '#claude-dialog-done']) {
    $(selector)?.addEventListener('click', () => closeDialog('#claude-dialog'));
  }

  // Approvals
  $('#approval-questions')?.addEventListener('input', event => {
    const field = event.target.closest('fieldset');
    const custom = field?.querySelector('[data-custom-choice]');
    const other = field?.querySelector('.approval-other');
    if (custom && other) {
      other.hidden = !custom.checked;
      if (event.target === custom && custom.checked) other.focus();
    }
    updateQuestionInputs();
  });
  $('#approval-dialog')?.addEventListener('keydown', event => {
    const action = approvalKeyAction(event, { isQuestion: Boolean($('#approval-questions fieldset')) });
    if (!action) return;
    event.preventDefault();
    if (action === 'submit') $('#approval-accept').click();
    else if (action === 'dismiss') void resolveApproval('deny');
    else toast('Choose Allow or Deny to continue');
  });
  $('#approval-accept')?.addEventListener('click', () => resolveApproval('accept'));
  $('#approval-session')?.addEventListener('click', () => resolveApproval('session'));
  $('#approval-deny')?.addEventListener('click', () => resolveApproval('deny'));

  // Runtime controls
  for (const selector of ['#runtime-restart-btn', '#settings-runtime-restart']) {
    $(selector)?.addEventListener('click', () => startRuntime(true));
  }
  for (const selector of ['#runtime-start-btn', '#settings-runtime-start']) {
    $(selector)?.addEventListener('click', () => startRuntime(false));
  }
  for (const selector of ['#runtime-folder-btn', '#settings-runtime-folder']) {
    $(selector)?.addEventListener('click', openRuntimeFolder);
  }
  $('#p-runtime-restart')?.addEventListener('click', () => startRuntime(true));

  // Workspace menu, library and permission actions
  $('#wm-new-chat')?.addEventListener('click', () => {
    const menu = $('#workspace-menu');
    if (menu) menu.hidden = true;
    navigate('chat');
    newChat();
  });
  $('#wm-refresh')?.addEventListener('click', event => {
    const menu = $('#workspace-menu');
    if (menu) menu.hidden = true;
    void runWithButtonBusy(event.currentTarget, () => refreshAll());
  });
  $('#tools-new')?.addEventListener('click', () => {
    const dialog = $('#new-capability-dialog');
    if (dialog && !dialog.open) dialog.showModal();
    $('#new-capability-name')?.focus();
  });
  $('#tools-sources')?.addEventListener('click', openSources);
  $('#perm-settings-review')?.addEventListener('click', () => {
    const dialog = $('#permissions-dialog');
    if (dialog && !dialog.open) dialog.showModal();
  });
  $('#perm-windows-settings')?.addEventListener('click', () => {
    if (isTauri) invoke('open_mic_privacy_settings').catch(() => { });
  });
  $('#perm-allow-all')?.addEventListener('click', () => {
    closeDialog('#permissions-dialog');
    toggleWake();
  });
  $('#new-capability-create')?.addEventListener('click', async () => {
    const nameInput = $('#new-capability-name');
    const typeSelect = $('#new-capability-type');
    const name = nameInput?.value.trim();
    const type = typeSelect?.value || 'tool';
    const errorEl = $('#new-capability-error');
    if (!name) {
      if (errorEl) { errorEl.textContent = 'Please enter a name.'; errorEl.hidden = false; }
      nameInput?.focus();
      return;
    }
    const button = $('#new-capability-create');
    if (button) button.disabled = true;
    try {
      const result = await api('/capability', { method: 'POST', body: { name, type } });
      toast(`Created ${type} “${name}”`);
      closeDialog('#new-capability-dialog');
      if (nameInput) nameInput.value = '';
      if (errorEl) errorEl.hidden = true;
      await loadCapabilities(true);
      renderCapabilities();
      if (result?.capability) openCapabilityEditor(result.capability);
    } catch (error) {
      if (errorEl) { errorEl.textContent = errorMessage(error); errorEl.hidden = false; }
      toast(errorMessage(error), 'err');
    } finally {
      if (button) button.disabled = false;
    }
  });

  $('#about-notices')?.addEventListener('toggle', async event => {
    const panel = event.currentTarget;
    if (!panel.open || panel.dataset.loaded) return;
    const output = panel.querySelector('pre');
    try {
      const response = await fetch('./vendor/third-party-notices.txt');
      if (!response.ok) throw Error('Missing notices');
      output.textContent = await response.text();
      panel.dataset.loaded = 'true';
    } catch {
      output.textContent = 'Could not load the bundled notices. Close and reopen to retry.';
    }
  });


  upgradeSelects();
}


/* ---------------- workspace menu ---------------- */
function openWsMenu() {
  const btn = $('#workspace-btn');
  const menu = $('#workspace-menu');
  if (!menu || !btn) return;
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  const r = getZoomedRect(btn);
  menu.style.top = (r.bottom + 6) + 'px';
  menu.style.left = r.left + 'px';
}

/* ---------------- onboarding ---------------- */
let onboardCurrentStep = 1;
const ONBOARD_LABELS = ['Appearance', 'Connection', 'Account', 'First task'];
const ONBOARD_STEPS = ONBOARD_LABELS.length;

function openOnboard() {
  onboardCurrentStep = 1;
  renderOnboardStep();
  updateScaleLimits();
  const d = $('#onboard-dialog');
  if (d && !d.open) d.showModal();
}
function closeOnboard() {
  const d = $('#onboard-dialog');
  if (d?.open) d.close();
}
function renderOnboardStep() {
  const steps = $$('[data-step]', document.querySelector('#onboard-dialog'));
  steps.forEach(s => s.hidden = Number(s.dataset.step) !== onboardCurrentStep);
  if (onboardCurrentStep === 2) {
    requestAnimationFrame(() => {
      for (const map of $$('#onboard-dialog .ob-linkmap.is-3d')) layoutConnectionBus(map);
    });
  }
  const back = $('#onboard-back');
  const next = $('#onboard-next');
  setText('#ob-step-num', `${ONBOARD_LABELS[onboardCurrentStep - 1]} · ${onboardCurrentStep} of ${ONBOARD_STEPS}`);
  if (back) back.hidden = onboardCurrentStep <= 1;
  for (const dot of $$('[data-step-dot]')) {
    const step = Number(dot.dataset.stepDot);
    dot.classList.toggle('active', step === onboardCurrentStep);
    dot.classList.toggle('done', step < onboardCurrentStep);
  }
  if (next) next.textContent = ['Check connection', 'Choose account', 'See how it works', 'Open workspace'][onboardCurrentStep - 1];
  if (onboardCurrentStep === 2 || onboardCurrentStep === 3) checkEnvironment({ force: onboardCurrentStep === 2 });
}
async function onboardStep(dir) {
  if (dir > 0 && onboardCurrentStep >= ONBOARD_STEPS) {
    store.set('il-onboarded', '1');
    closeOnboard();
    if (!state.connected && isTauri) await startRuntime(false);
    navigate('home');
    return;
  }
  onboardCurrentStep = Math.max(1, Math.min(ONBOARD_STEPS, onboardCurrentStep + dir));
  renderOnboardStep();
}
let lastEnvironmentCheckedAt = 0;
async function checkEnvironment({ force = false } = {}) {
  const fresh = !force && state.providers.length > 0 && Date.now() - lastEnvironmentCheckedAt < 15_000;
  if (!fresh) {
    lastEnvironmentCheckedAt = Date.now();
    if (isTauri) {
      try {
        state.env = { ...(state.env || {}), ...(await invoke('probe_environment')) };
      } catch { }
      await loadRuntimeStatus();
      if (canUseCompanion()) await loadProviders(true).catch(() => { });
    } else if (canUseCompanion()) {
      try { state.env = { ...(state.env || {}), health: await api('/health') }; } catch { }
      await loadProviders(true).catch(() => { });
    }
  }

  renderSettings();
  renderProviders();
  renderHome();
  renderProfile();
  if (!fresh) loadAgentInstructions();
}

function renderEnvironmentChecks() {
  const codex = providerById('codex');
  const claude = claudeState();
  const runtimeReady = Boolean(state.runtime.running || state.connected);
  const startBtn = $('#onboard-dialog [data-action="start-companion"]');
  if (startBtn) {
    startBtn.classList.toggle('primary', !runtimeReady);
    startBtn.classList.toggle('quiet', runtimeReady);
  }
  const nodeInfo = state.env?.node || {};
  const nodeReady = isTauri ? nodeInfo.ok === true : false;
  const codexInstalled = Boolean(codex?.installed ?? state.env?.codex?.found);
  const codexReady = Boolean(codex?.connected || state.codexAccount?.type);
  const claudeInstalled = Boolean(claude?.installed ?? state.env?.claude?.found);
  const claudeReady = Boolean(claude?.signedIn || claude?.connected);
  const opencode = providerById('opencode');
  const opencodeReady = Boolean(opencode?.connected || opencode?.chatReady);
  const antigravity = providerById('antigravity');
  const antigravityReady = Boolean(antigravity?.connected && antigravity?.chatReady);

  const checks = {
    runtime: {
      ok: runtimeReady,
      text: runtimeReady ? 'Running privately on this PC' : (state.runtime.error || (isTauri ? 'Service is offline' : 'Browser preview · desktop service disconnected')),
    },
    node: {
      ok: nodeReady,
      text: nodeReady ? (nodeInfo.version || 'Node.js available') : (isTauri ? 'Node.js 22+ required' : 'Checked in the Windows app'),
    },
    codex: {
      ok: codexReady,
      text: codexReady
        ? `Signed in${state.codexAccount?.plan ? ` · ${state.codexAccount.plan}` : ''}`
        : !codexAccountKnown() ? codexAccountStatusText() : codexInstalled ? 'Installed · sign in to use your plan' : 'Install the Codex CLI',
    },
    claude: {
      ok: claudeReady,
      text: claudeReady
        ? 'Connected'
        : !claude || state.providerError ? 'Checking provider connection…' : claudeInstalled ? 'Installed · connect an account' : 'Optional · install the Claude Code CLI',
    },
    opencode: {
      ok: opencodeReady,
      text: opencodeReady ? 'Server running' : !opencode ? 'Checking provider connection…' : opencode.installed ? 'Installed · not connected' : 'Optional · not installed',
    },
    antigravity: {
      ok: antigravityReady,
      text: antigravityReady
        ? `${antigravity.models?.length || 0} subscription models`
        : !antigravity ? 'Checking provider connection…' : antigravity.installed ? 'Installed · sign in to connect' : 'Optional · install agy CLI',
    },
  };

  for (const [key, result] of Object.entries(checks)) {
    if (!isTauri && !state.connected && ['codex','claude','opencode','antigravity'].includes(key)) result.text = 'Connect the local service to check';
    for (const host of $$(`[data-check="${key}"]`)) {
      const dot = host.querySelector('.status-dot');
      const detail = host.querySelector('.check-detail');
      if (dot) dot.className = `status-dot sm${result.ok ? ' active' : ''}`;
      if (detail) detail.textContent = result.text;
      host.classList.toggle('is-ready', Boolean(result.ok));
    }
    for (const rail of $$(`[data-rail="${key}"]`)) {
      rail.classList.toggle('is-active', Boolean(result.ok));
    }
    const legacy = document.getElementById(`check-${key}`);
    if (legacy) {
      const dot = legacy.querySelector('.status-dot');
      const detail = legacy.querySelector('.check-detail');
      if (dot) dot.className = `status-dot sm${result.ok ? ' active' : ''}`;
      if (detail) detail.textContent = result.text;
    }
  }
  for (const map of $$('.ob-linkmap.is-3d')) layoutConnectionBus(map);
}

/* ---------------- sources dialog ---------------- */
function openSources() {
  const d = $('#sources-dialog');
  if (!d) return;
  loadSourcesForm();
  if (!d.open) d.showModal();
}
function closeSources() {
  $('#sources-dialog')?.close();
}
async function loadSourcesForm() {
  if (!state.connected) return;
  try {
    const data = await api('/sources');
    if (data.defaults) {
      const def = data.defaults;
      setText('#dir-default-skills', def.skills || '');
      setText('#dir-default-plugins', def.plugins || '');
      setText('#dir-default-tools', def.tools || '');
    }
    if (data.extra) {
      const ex = data.extra;
      const inp = id => document.getElementById(id);
      if (inp('dir-input-skills')) inp('dir-input-skills').value = ex.skills || '';
      if (inp('dir-input-plugins')) inp('dir-input-plugins').value = ex.plugins || '';
      if (inp('dir-input-tools')) inp('dir-input-tools').value = ex.tools || '';
    }
  } catch { }
}
async function saveSources() {
  const get = id => document.getElementById(id)?.value.trim() || '';
  const payload = { skills: get('dir-input-skills'), plugins: get('dir-input-plugins'), tools: get('dir-input-tools') };
  try {
    await api('/sources', { method: 'POST', body: payload });
    toast('Library paths saved');
    closeSources();
    await loadCapabilities(true);
    renderCapabilities();
    renderSourcesStrip();
  } catch (e) { toast('Could not save: ' + e.message, 'err'); }
}
function resetSources() {
  ['dir-input-skills', 'dir-input-plugins', 'dir-input-tools'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
}

/* ---------------- sources strip rendering ---------------- */
function renderSourcesStrip() {
  const caps = state.capabilities || [];
  const counts = { skills: 0, plugins: 0, tools: 0 };
  caps.forEach(c => {
    if (c.builtin) return;
    if (c.type === 'skill') counts.skills++;
    else if (c.type === 'plugin') counts.plugins++;
    else counts.tools++;
  });
  for (const [type, count] of Object.entries(counts)) {
    setText(`#src-count-${type}`, String(count));
    const path = $(`#src-path-${type}`);
    if (path) {
      const fullPath = path.textContent.trim();
      path.title = fullPath;
      path.setAttribute('aria-label', `${type[0].toUpperCase()}${type.slice(1)} folder: ${fullPath}`);
    }
  }
}

/* ---------------- capability editor ---------------- */
function closeEditor() {
  editingVersion++;
  $('#editor-dialog')?.close();
}
function updateEditorGutter(textarea, gutter) {
  if (!gutter) return;
  const lines = (textarea.value.match(/\n/g) || []).length + 1;
  gutter.innerHTML = Array.from({ length: lines }, (_, i) => `<span>${i + 1}</span>`).join('');
}
async function saveCapabilityEdit() {
  if (!editingCapability) return;
  const {cap,path,source,crlf} = editingCapability;
  const field = $('#editor-content');
  const button = $('#editor-save');
  button.disabled = true;
  try {
    if (cap.builtin) {
      const entry = JSON.parse(field.value);
      if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 100 ||
          typeof entry.description !== 'string' || entry.description.length > 2000) throw Error('Enter a name (1–100 characters) and a description (up to 2,000 characters).');
      const updated = {...builtinDetails,[cap.id]:{name:entry.name.trim(),description:entry.description}};
      localStorage.setItem('il-builtin-details',JSON.stringify(updated));
      builtinDetails = updated;
    } else {
      const content = crlf ? field.value.replace(/\n/g, '\r\n') : field.value;
      if (/[\\/]\.codex[\\/]config\.toml$/i.test(path) && !window.confirm('Save changes to the Codex config file?\n\nThis file controls how Codex runs: models, approvals, the sandbox and tools. A backup is kept beside it.')) return;
      await api('/capability',{method:'PUT',body:{path,content,original:source}});
      await loadCapabilities(true);
    }
    closeEditor(); renderCapabilities(); toast(cap.builtin ? 'Workspace display details saved' : 'Definition saved to disk');
  } catch(error) { setText('#editor-status', errorMessage(error)); }
  finally { button.disabled = false; }
}

/* ---------------- custom select dropdowns ---------------- */
function upgradeSelects() {
  $$('select.select, #feedback-target, #profile-start, #set-refresh, #set-voice').forEach(sel => {
    if (sel.closest('.cselect')) return;
    const permissionProvider = sel.dataset.permissionProvider;
    if (permissionProvider) {
      for (const {value, label, hint} of permissionLevels(permissionProvider)) {
        const option = new Option(label,value);
        option.dataset.desc = hint;
        sel.add(option);
      }
      sel.value = currentLevel(permissionProvider, providerPermissionValue(permissionProvider)).value;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'cselect';
    sel.parentNode.insertBefore(wrapper, sel);
    wrapper.appendChild(sel);
    sel.style.display = 'none';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cselect-btn';
    btn.setAttribute('aria-haspopup', 'listbox');
    if (permissionProvider) btn.setAttribute('aria-labelledby', sel.id + '-label ' + sel.id + '-value');
    const val = document.createElement('span');
    val.className = 'cselect-value';
    if (permissionProvider) val.id = sel.id + '-value';
    const chev = document.createElement('span');
    chev.innerHTML = `<svg class="ic cselect-chev"><use href="#i-chev"/></svg>`;
    btn.append(val, chev);
    wrapper.appendChild(btn);
    const menu = document.createElement('div');
    menu.className = 'cselect-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    wrapper._cselectMenu = menu;
    wrapper.appendChild(menu);
    const makeProviderMark = provider => {
      const host = document.createElement('span');
      host.className = 'cselect-provider-mark';
      host.setAttribute('aria-hidden', 'true');
      host.innerHTML = providerLogoMarkup(provider);
      return host;
    };
    function sync() {
      const opt = sel.options[sel.selectedIndex];
      val.replaceChildren();
      if (opt?.dataset.provider) val.append(makeProviderMark(opt.dataset.provider));
      const label = document.createElement('span');
      label.textContent = opt?.text || '';
      val.append(label);
      $$('.cselect-opt', menu).forEach(o => o.setAttribute('aria-selected', o.dataset.val === sel.value ? 'true' : 'false'));
    }
    sel._syncCselect = sync;
    // Code that sets the value (a saved setting loading, a failed save
    // rolling back) fires no change event, so the label follows the setter.
    for (const prop of ['value', 'selectedIndex']) {
      const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      Object.defineProperty(sel, prop, {
        configurable: true,
        get() { return native.get.call(this); },
        set(next) { native.set.call(this, next); sync(); },
      });
    }
    function buildMenu() {
      menu.innerHTML = '';
      Array.from(sel.options).forEach(opt => {
        const li = document.createElement('button');
        li.type = 'button';
        li.className = 'cselect-opt';
        li.dataset.val = opt.value;
        if (opt.dataset.provider) li.dataset.provider = opt.dataset.provider;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', opt.value === sel.value ? 'true' : 'false');
        if (opt.dataset.provider) li.append(makeProviderMark(opt.dataset.provider));
        const copy = document.createElement('div');
        copy.className = 'cselect-copy';
        const title = document.createElement('strong');
        title.textContent = opt.text;
        copy.append(title);
        if (opt.dataset.desc) {
          const description = document.createElement('small');
          description.textContent = opt.dataset.desc;
          copy.append(description);
        }
        li.appendChild(copy);
        const badge = opt.dataset.badge;
        if (badge === 'free' || badge === 'agent') {
          const pill = document.createElement('span');
          pill.className = badge === 'free' ? 'model-pill-free' : 'model-pill-agent';
          pill.textContent = badge === 'free' ? 'Free' : 'Agent';
          li.appendChild(pill);
        } else if (badge === 'key') {
          const key = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          key.setAttribute('class', 'ic model-key-icon');
          key.setAttribute('title', 'Requires API key');
          key.setAttribute('aria-label', 'Requires API key');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', '#i-key');
          key.appendChild(use);
          li.appendChild(key);
        }
        li.addEventListener('click', () => {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          sync();
          menu.hidden = true;
          wrapper.classList.remove('open');
        });
        menu.appendChild(li);
      });
    }
    function positionMenu() {
      const r = getZoomedRect(btn);
      const viewport = getZoomedViewport();
      menu.style.minWidth = r.width + 'px';
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const left = Math.max(8, Math.min(r.left, viewport.width - menuWidth - 8));
      let top = r.bottom + 4;
      if (top + menuHeight > viewport.height - 8) top = Math.max(8, r.top - menuHeight - 4);
      menu.style.top = top + 'px';
      menu.style.left = left + 'px';
    }
    registerFloatingReposition(() => {
      if (!menu.hidden) positionMenu();
    });
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const isOpen = !menu.hidden;
      $$('.cselect.open').forEach(c => { c.classList.remove('open'); c._cselectMenu.hidden = true; });
      if (!isOpen) {
        sync();
        buildMenu();
        const host = wrapper.closest('dialog') || document.body;
        // A dialog is in the browser's top layer; a body-level menu sits
        // underneath its backdrop. Keep the picker in the same top-layer
        // dialog so it remains visible and clickable.
        host.appendChild(menu);
        menu.hidden = false;
        positionMenu();
        wrapper.classList.add('open');
      }
    });
    document.addEventListener('click', () => {
      if (!menu.hidden) { menu.hidden = true; wrapper.classList.remove('open'); }
    });
    sel.addEventListener('change', sync);
    sync();
  });
}

/* ---------------- galaxy splash ---------------- */
function initGalaxy() {
  const canvas = document.getElementById('galaxy-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let w, h, stars = [], rafId;
  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  }
  function mkStars() {
    stars = Array.from({ length: 320 }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: Math.random() * 1.4 + 0.2,
      a: Math.random(), speed: Math.random() * 0.0004 + 0.0001,
      angle: Math.random() * Math.PI * 2,
    }));
  }
  function draw() {
    ctx.clearRect(0, 0, w, h);
    const cx = w * 0.5, cy = h * 0.5;
    stars.forEach(s => {
      s.angle += s.speed;
      s.x = cx + Math.cos(s.angle) * (s.angle * 40 % (w * 0.6));
      s.y = cy + Math.sin(s.angle) * (s.angle * 24 % (h * 0.5));
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${accentRgb()},${s.a * 0.75})`;
      ctx.fill();
    });
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(w, h) * 0.5);
    g.addColorStop(0, `rgba(${accentRgb()},0.09)`);
    g.addColorStop(0.4, 'rgba(125,211,192,0.04)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    rafId = requestAnimationFrame(draw);
  }
  resize();
  mkStars();
  draw();
  window.addEventListener('resize', () => { resize(); mkStars(); });
  return () => cancelAnimationFrame(rafId);
}

/* ---------------- boot ---------------- */


async function boot() {
  const started = Date.now();
  splashStatus('Loading workspace…');
  setConnection('connecting');
  renderAll();

  if (isTauri) {
    try { setMaximized(await invoke('win_is_maximized')); } catch { }
    splashStatus('Starting the local service…');
    const status = await loadRuntimeStatus();
    if (!status?.running) {
      await startRuntime(false);
    } else {
      try {
        splashStatus('Connecting to your agents…');
        await waitForCompanion(20000);
      } catch (error) {
        state.runtime.error = errorMessage(error);
        setConnection('offline');
      }
    }
  } else if (state.token) {
    splashStatus('Connecting to the companion…');
    await Promise.race([
      refreshAll({ silent: true }),
      new Promise(resolve => setTimeout(resolve, 2400)),
    ]);
  } else if (usesLocalPreview() && sessionStorage.getItem('il-manually-disconnected') !== '1') {
    splashStatus('Connecting to the local companion…');
    await Promise.race([startRuntime(), delay(2400)]);
  } else {
    setConnection('offline');
    splashStatus('Starting offline workspace…');
    await new Promise(resolve => setTimeout(resolve, 450));
  }

  const remaining = Math.max(0, MIN_SPLASH - (Date.now() - started));
  if (remaining) await new Promise(resolve => setTimeout(resolve, remaining));
  splashStatus(state.connected ? 'Ready' : 'Ready · offline');
  await new Promise(resolve => setTimeout(resolve, 160));
  hideSplash();
  state.booted = true;
  startTimers();
  renderRuntimeInfo();
  renderProviders();

  if (state.currentView === 'home') {
    // Leave the user on the dashboard after boot.
    navigate('home', { keepScroll: true });
  }
}


/* ---------------- Universal Custom Dark Tooltip System ---------------- */
function initCustomTooltips() {
  const tooltip = $('#app-tooltip');
  if (!tooltip) return;

  let activeEl = null;

  const runControls = '#runs-filter [data-runs-filter], #runs-new';
  function showTooltip(e) {
    // Suppress custom tooltip on session rows, recent items, and target popout (handled by rich flyout)
    if (e.target.closest('.sess-row, .recent-item, .row-item, #session-flyout, .tp-item, #chat-history-expand, #chat-history-collapse, #session-list-expand, #session-list-collapse')) {
      tooltip.classList.remove('visible');
      return;
    }
    const run = e.target.closest(runControls);
    const el = run || e.target.closest('[title], [data-tooltip]');
    if (!el) return;
    if (run) {
      run.removeAttribute('title');
      if (run.querySelector('span')?.getClientRects().length || run.getAttribute('aria-expanded') === 'true') {
        hideTooltip();
        return;
      }
      run.dataset.tooltip = run.getAttribute('aria-label');
    }
    const inSidebar = Boolean(el.closest('#sidebar'));
    const isCollapsed = Boolean($('#window')?.classList.contains('side-collapsed'));
    if (el.id === 'workspace-btn' || el.closest('.popmenu') || (inSidebar && isCollapsed && el.matches('.side-scroll .nav-item')) || (inSidebar && !isCollapsed && el.matches('.nav-item, .profile-chip')) || (el.textContent.trim() && !el.hasAttribute('data-tooltip') && !(inSidebar && isCollapsed))) {
      el.removeAttribute('title');
      tooltip.classList.remove('visible');
      return;
    }

    if (el.hasAttribute('title')) {
      const t = el.getAttribute('title');
      if (t && t.trim()) {
        el.setAttribute('data-tooltip', t);
      }
      el.removeAttribute('title');
    }

    const text = el.getAttribute('data-tooltip');
    if (!text || !text.trim()) return;

    activeEl = el;
    tooltip.textContent = text;
    tooltip.classList.add('visible');
    const directoryTip = el.matches('.chat-history-item');
    const dockRight = directoryTip || inSidebar;
    if (directoryTip) tooltip.classList.add('directory-tip');
    else tooltip.classList.remove('directory-tip');

    const r = getZoomedRect(el);
    const vp = getZoomedViewport();
    if (directoryTip) {
      const availableWidth = Math.max(80, vp.width - r.right - 18);
      tooltip.style.width = `${Math.min(260, availableWidth)}px`;
      tooltip.style.maxWidth = `${availableWidth}px`;
    } else {
      tooltip.style.width = '';
      tooltip.style.maxWidth = `${Math.max(120, vp.width - 16)}px`;
    }
    tooltip.style.left = '0px';
    tooltip.style.top = '0px';
    const origin = getZoomedRect(tooltip);
    const tipW = origin.width || tooltip.offsetWidth || 120;
    const tipH = origin.height || tooltip.offsetHeight || 26;

    let top = dockRight ? r.top + (r.height - tipH) / 2 : r.bottom + 6;
    let left = dockRight ? r.right + 10 : r.left + (r.width / 2) - (tipW / 2);

    if (dockRight) {
      if (left + tipW > vp.width - 8 && r.left - tipW - 10 >= 8) left = r.left - tipW - 10;
      top = Math.max(8, Math.min(vp.height - tipH - 8, top));
    } else {
      if (top + tipH > vp.height - 8 && r.top - tipH - 6 >= 8) top = r.top - tipH - 6;
      top = Math.max(8, Math.min(vp.height - tipH - 8, top));
    }
    left = Math.max(8, Math.min(left, vp.width - tipW - 8));

    tooltip.style.top = `${Math.round(top - origin.top)}px`;
    tooltip.style.left = `${Math.round(left - origin.left)}px`;
  }
  function hideTooltip() {
    tooltip.classList.remove('visible');
    activeEl = null;
  }
  document.addEventListener('mouseover', showTooltip, true);
  document.addEventListener('scroll', hideTooltip, true);
  registerFloatingReposition(hideTooltip);
  document.addEventListener('focusin', event => {
    if (event.target.matches(runControls + ', .dock-pane-head [data-dock-close]') &&
        event.target.matches(':focus-visible')) showTooltip(event);
  });
  document.addEventListener('focusout', event => {
    if (event.target === activeEl) hideTooltip();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hideTooltip(); });
  window.addEventListener('resize', hideTooltip);
  document.addEventListener('click', hideTooltip, true);

  document.addEventListener('mouseout', e => {
    if (activeEl && !activeEl.contains(e.relatedTarget)) {
      tooltip.classList.remove('visible');
      activeEl = null;
    }
  }, true);

  // Suppress native OS context menu
  document.addEventListener('contextmenu', e => {
    if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
      e.preventDefault();
    }
  });
}



/* ---------------- One-Click Secure Token Generation & Copy ---------------- */
async function pairPreview(copy = false) {
  const response = await fetch(normalizeBase(state.base) + '/pair-token', {signal: AbortSignal.timeout(4000)});
  if (!response.ok) throw Error('This local service does not pair with browsers automatically. Paste the session token from its console window, or start the preview with npm run preview.');
  const {token} = await response.json();
  if (!token) throw Error('The companion returned an empty token.');
  if (copy) await copyToClipboard(token).catch(() => false);
  sessionStorage.removeItem('il-manually-disconnected');
  return connectWithTokenValue(token);
}

async function generateAndCopyToken(btn) {
  btn.disabled = true;
  try {
    await ensurePreviewService();
    await pairPreview(true);
  } catch (error) {
    setText('#connect-error', errorMessage(error));
    toast(errorMessage(error), 'err');
  } finally { btn.disabled = false; }
}

async function ensurePreviewService() {
  try {
    if ((await fetch(normalizeBase(state.base) + '/health', {signal: AbortSignal.timeout(2500)})).ok) return;
  } catch {}
  const response = await fetch('/preview/start', {
    method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(20000),
  });
  // Other dev servers answer unknown paths with index.html, not JSON.
  if (!response.ok || !String(response.headers.get('content-type')).includes('json')) {
    throw Error('This page cannot start the local service. Open the Intelli-Link desktop app, or run npm run preview and open http://127.0.0.1:8899.');
  }
  const result = await response.json();
  if (!result.ready) throw Error(result.error || 'Local service could not start.');
}

/* ---------------- Action Feedback Animations ---------------- */
function flashSuccess(btn, message) {
  if (btn) {
    btn.classList.add('btn-success');
    setTimeout(() => btn.classList.remove('btn-success'), 1600);
  }
  if (message) toast(message);
}

/* ---------------- Session Side Flyout (Out to the Right) ---------------- */
function initSessionFlyout() {
  const flyout = $('#session-flyout');
  const sfTitle = $('#sf-title');
  const sfPath = $('#sf-path');
  if (!flyout) return;

  let activeItem = null;

  document.addEventListener('mouseover', e => {
    const row = e.target.closest('.sess-row, .recent-item');
    if (!row) return;

    // Sessions is a work monitor with complete task and folder labels inline;
    // its hover flyout obscures neighboring tasks and duplicates that content.
    if (row.closest('#view-sessions')) {
      flyout.classList.remove('visible');
      activeItem = null;
      return;
    }

    // Suppress native OS tooltip
    if (row.hasAttribute('title')) {
      row.removeAttribute('title');
    }

    const sid = row.dataset.session;
    const thread = state.threads.find(t => t.id === sid);
    const title = thread?.title || row.querySelector('strong, span')?.textContent?.trim() || '';
    const path = thread?.cwd || row.querySelector('small')?.textContent?.trim() || 'Local workspace';

    if (!title) return;

    activeItem = row;
    sfTitle.textContent = title;
    sfPath.textContent = path;
    flyout.classList.add('visible');

    const r = getZoomedRect(row);
    const vp = getZoomedViewport();
    const flyW = Math.min(flyout.offsetWidth || 240, vp.width - 16);
    const flyH = flyout.offsetHeight || 44;

    // Keep the compact session flyout to the right of the row. Reduce its
    // width to the remaining viewport instead of moving it over the row.
    const left = r.right + 8;
    const availableWidth = Math.max(80, vp.width - left - 8);
    flyout.style.width = `${Math.min(280, availableWidth)}px`;
    let top = r.top + (r.height / 2) - (flyH / 2);
    if (top < 8) top = 8;
    if (top + flyH > vp.height - 8) {
      top = vp.height - flyH - 8;
    }

    flyout.style.left = left + 'px';
    flyout.style.top = top + 'px';
  }, true);

  document.addEventListener('mouseout', e => {
    if (activeItem && !activeItem.contains(e.relatedTarget)) {
      flyout.classList.remove('visible');
      activeItem = null;
    }
  }, true);

  const hideFlyout = () => {
    flyout.classList.remove('visible');
    activeItem = null;
  };
  document.addEventListener('mousedown', hideFlyout, true);
  document.addEventListener('scroll', hideFlyout, true);
  window.addEventListener('hashchange', hideFlyout);
}

async function init() {
  applyProfile();
  setSidebar(state.collapsed, false);
  wire();
  wireCompanionEvents();
  initAppearanceSettings();
  initCustomTooltips();
  initSessionFlyout();
  initChatHistoryScrollbar();
  setConnection(isTauri ? 'connecting' : state.token ? 'connecting' : 'offline');
  renderAll();

  const hash = location.hash.replace('#', '');
  const rememberedPage = store.get('il-last-page', '');
  const startup = ['home', 'sessions', 'tools', 'chat', 'voice', 'feedback', 'settings', 'profile', 'guide'].includes(state.startView)
    ? state.startView
    : 'home';
  navigate(hash || rememberedPage || startup, { keepScroll: true, replace: true });
  window.addEventListener('hashchange', () => navigate(location.hash.slice(1) || startup, { replace: true }));

  // Web links open beside the app by default. Sign-in and the browser's
  // explicit external-open control use open_external directly.
  if (isTauri) document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || event.defaultPrevented) return;
    let url;
    try { url = new URL(link.href, location.href); } catch { return; }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin === location.origin) return;
    event.preventDefault();
    window.openInAppBrowser(url.href);
  });

  try {
    await boot();
  } catch (error) {
    // A startup failure must never leave the window hidden behind the splash.
    console.error('Startup failed', error);
    setConnection('offline');
    hideSplash();
    state.booted = true;
    toast(`Startup problem: ${errorMessage(error)}`, 'err');
  }
  try {
    const login = JSON.parse(sessionStorage.getItem(LOGIN_RETURN_KEY));
    if (!state.codexLogin && login?.origin?.route && Date.now() - login.at < LOGIN_TIMEOUT) {
      state.codexLogin = login;
      pollCodexLogin();
    } else if (!state.codexLogin) sessionStorage.removeItem(LOGIN_RETURN_KEY);
  } catch { sessionStorage.removeItem(LOGIN_RETURN_KEY); }
  if (!store.get('il-onboarded') && !state.token && state.currentView === 'home' && !document.querySelector('dialog[open]')) openOnboard();
}

init().catch(err => {
  console.error('[Intelli-Link] boot failed', err);
  hideSplash();
  setConnection('offline');
  toast('The workspace could not finish loading', 'err');
});



/* ---------------- Appearance & Accessibility Settings ---------------- */
function initAppearanceSettings() {
  // 1. Settings tab switcher & modal close
  $('#settings-section').addEventListener('change', event => navigate(`settings/${event.target.value}`));
  const closeSettingsModal = () => {
    if (state.currentView === 'settings') navigate(state.lastWorkspaceView || 'home');
  };
  $('#settings-close')?.addEventListener('click', closeSettingsModal);
  $('#view-settings')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeSettingsModal();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state.currentView === 'settings' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      closeSettingsModal();
    }
  });
  const tabBtns = $$('#settings-tabs [data-tab]');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(`settings/${btn.dataset.tab}`);
    });
  });

  // 2. Theme switcher: Pitch Black & Green vs Obsidian Glass (Default)
  // A theme the user picks (not the default) marks the Guide's theme step done.
  document.addEventListener('click', event => {
    if (event.target.closest('[data-theme-val], [data-theme-choice], #theme-pitch-black-btn, #theme-glass-btn')) {
      store.set('il-theme-picked', '1');
      renderGuideSteps();
    }
  });
  const THEME_NAMES = { white: 'Chalk', glass: 'Graphite', 'pitch-black': 'Ink', kryptonite: 'Kryptonite' };
  const systemToggle = $('#theme-system-toggle');
  const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');

  function updateThemeUI(theme) {
    $$('[data-theme-choice]').forEach(c => {
      c.classList.toggle('active', c.dataset.themeChoice === theme);
    });
    for (const button of $$('[data-theme-val]')) {
      const on = button.dataset.themeVal === theme;
      button.classList.toggle('active', on);
      button.setAttribute('aria-checked', String(on));
    }
    for (const button of $$('[data-theme-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
    }
    systemToggle?.setAttribute('aria-checked', String(store.get('il-theme-system', '') === '1'));
  }

  // Picking a theme by hand stops following Windows.
  $$('[data-theme-val]').forEach(button => button.addEventListener('click', () => {
    const theme = button.dataset.themeVal;
    const changed = currentTheme() !== theme;
    store.set('il-theme-system', '');
    applyTheme(theme);
    updateThemeUI(theme);
    if (changed) toast(`${THEME_NAMES[theme]} theme enabled`);
  }));

  const followSystem = () => {
    if (store.get('il-theme-system', '') !== '1') return;
    const theme = systemTheme(Boolean(darkQuery?.matches));
    applyTheme(theme);
    updateThemeUI(theme);
  };
  darkQuery?.addEventListener?.('change', followSystem);
  systemToggle?.addEventListener('click', () => {
    const on = store.get('il-theme-system', '') !== '1';
    store.set('il-theme-system', on ? '1' : '');
    if (on) followSystem();
    else updateThemeUI(currentTheme());
    toast(on ? 'Theme follows Windows' : 'Theme no longer follows Windows');
  });
  followSystem();

  // Density: tighter rows in lists and the sidebar.
  const updateDensityUI = density => {
    for (const button of $$('[data-density-val]')) {
      const on = button.dataset.densityVal === density;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    }
  };
  $$('[data-density-val]').forEach(button => button.addEventListener('click', () => {
    const changed = currentDensity() !== button.dataset.densityVal;
    applyDensity(button.dataset.densityVal);
    updateDensityUI(currentDensity());
    if (changed) toast(`${currentDensity() === 'compact' ? 'Compact' : 'Comfortable'} spacing on`);
  }));
  updateDensityUI(currentDensity());

  // Reduce motion: stops the orbs and panel animations.
  const motionToggle = $('#reduce-motion-toggle');
  const updateMotionUI = () => motionToggle?.setAttribute('aria-checked', String(document.documentElement.hasAttribute('data-reduce-motion')));
  motionToggle?.addEventListener('click', () => {
    applyReduceMotion(!document.documentElement.hasAttribute('data-reduce-motion'));
    updateMotionUI();
    toast(document.documentElement.hasAttribute('data-reduce-motion') ? 'Reduced motion on' : 'Reduced motion off');
  });
  updateMotionUI();

  // Contrast switcher: Default vs Strong per theme
  const contrastDefaultBtn = $('#contrast-default-btn');
  const contrastStrongBtn = $('#contrast-strong-btn');

  function updateContrastUI(contrast) {
    const mode = contrast === 'strong' ? 'strong' : 'default';
    for (const button of $$('[data-contrast-val]')) {
      const active = button.dataset.contrastVal === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  contrastDefaultBtn?.addEventListener('click', () => {
    const changed = currentContrast() !== 'default';
    applyContrast('default');
    updateContrastUI('default');
    if (changed) toast('Default contrast enabled');
  });

  contrastStrongBtn?.addEventListener('click', () => {
    const changed = currentContrast() !== 'strong';
    applyContrast('strong');
    updateContrastUI('strong');
    if (changed) toast('Strong contrast enabled');
  });

  // Onboarding theme picker buttons
  $$('[data-theme-choice]').forEach(card => {
    card.addEventListener('click', () => {
      const theme = card.dataset.themeChoice;
      applyTheme(theme);
      updateThemeUI(theme);
    });
  });

  const ZOOM_STEPS = [...new Set($$('.zoom-presets [data-zoom]').map(button => Number(button.dataset.zoom)))];

  function updateZoom(z) {
    const target = ZOOM_STEPS.reduce((prev, curr) => Math.abs(curr - z) < Math.abs(prev - z) ? curr : prev);
    applyZoom(target, { announce: true });
  }

  $$('.zoom-presets .mini-chip').forEach(c => {
    c.addEventListener('click', () => {
      const z = parseInt(c.dataset.zoom, 10);
      if (z) updateZoom(z);
    });
  });

  // 4. Font scale controls (increase only)
  $$('.font-scale-group .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      applyFontScale(parseInt(btn.dataset.fontScale, 10) || 100, { announce: true });
    });
  });

  // Restore current values to UI (default is 'glass' green theme)
  const storedTheme = store.get('il-theme', 'glass');
  const savedTheme = storedTheme === 'silver' ? 'white' : storedTheme;
  if (storedTheme === 'silver') store.set('il-theme', 'white');
  updateThemeUI(savedTheme);
  updateContrastUI(store.get('il-contrast', 'default'));
  const savedZoom = parseInt(store.get('il-zoom', '100'), 10) || 100;
  $$('.zoom-presets .mini-chip').forEach(c => {
    c.classList.toggle('active', parseInt(c.dataset.zoom, 10) === savedZoom);
  });

}

// Theme, contrast, density and text size switch instantly: hold every
// transition off until the new look has painted, so nothing flickers.
let switchingFrame = 0;
function holdTransitions() {
  const root = document.documentElement;
  root.classList.add('il-switching');
  cancelAnimationFrame(switchingFrame);
  switchingFrame = requestAnimationFrame(() => {
    switchingFrame = requestAnimationFrame(() => root.classList.remove('il-switching'));
  });
}

function applyTheme(theme) {
  holdTransitions();
  if (theme === 'pitch-black') {
    document.documentElement.setAttribute('data-theme', 'pitch-black');
    document.documentElement.removeAttribute('data-finish');
    document.body.classList.add('theme-pitch-black');
  } else if (theme === 'kryptonite') {
    document.documentElement.setAttribute('data-theme', 'kryptonite');
    document.documentElement.removeAttribute('data-finish');
    document.body.classList.remove('theme-pitch-black');
  } else {
    if (theme === 'white' || theme === 'silver') {
      document.documentElement.dataset.theme = 'white';
      document.documentElement.removeAttribute('data-finish');
      theme = 'white';
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    document.body.classList.remove('theme-pitch-black');
  }
  store.set('il-theme', theme);
}

function currentTheme() {
  const theme = document.documentElement.dataset.theme;
  return theme === 'pitch-black' || theme === 'kryptonite' ? theme : theme === 'white' ? 'white' : 'glass';
}

function applyContrast(contrast) {
  const mode = contrast === 'strong' ? 'strong' : 'default';
  holdTransitions();
  if (mode === 'strong') {
    document.documentElement.setAttribute('data-contrast', 'strong');
  } else {
    document.documentElement.removeAttribute('data-contrast');
  }
  store.set('il-contrast', mode);
}

function applyDensity(density) {
  const mode = density === 'compact' ? 'compact' : 'comfortable';
  // The buttons always show what is applied, whoever applied it (boot or click).
  for (const button of $$('[data-density-val]')) {
    const on = button.dataset.densityVal === mode;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  if (mode === currentDensity()) { store.set('il-density', mode); return; }
  // One restyle, not three: holding transitions toggles a class on <html>,
  // which restyles the whole app twice more and made density feel slow.
  // Density only changes sizes and spacing, which never animate.
  if (mode === 'compact') document.documentElement.setAttribute('data-density', 'compact');
  else document.documentElement.removeAttribute('data-density');
  store.set('il-density', mode);
}

function currentDensity() {
  return document.documentElement.getAttribute('data-density') === 'compact' ? 'compact' : 'comfortable';
}

// The orbs (orb3d.js) read data-reduce-motion as well as the Windows setting.
function applyReduceMotion(on) {
  if (on) document.documentElement.setAttribute('data-reduce-motion', '');
  else document.documentElement.removeAttribute('data-reduce-motion');
  store.set('il-reduce-motion', on ? '1' : '');
  window.dispatchEvent(new Event('il-motion-change'));
}

function currentContrast() {
  return document.documentElement.getAttribute('data-contrast') === 'strong' ? 'strong' : 'default';
}

// The zoom factor the window is drawn at now; the desktop app's native zoom
// shrinks innerWidth/innerHeight by this much.
let appliedZoomFactor = 1;

function scalePresets() {
  const zooms = [...new Set($$('.zoom-presets [data-zoom]').map(button => Number(button.dataset.zoom)))];
  const fonts = [...new Set($$('.font-scale-group [data-font-scale]').map(button => Number(button.dataset.fontScale)))];
  return { zooms: zooms.length ? zooms : [90, 100, 105, 115, 125], fonts: fonts.length ? fonts : [75, 80, 90, 100, 110, 120, 130, 140] };
}

function fittedScale(zoom, font) {
  const factor = isTauri ? appliedZoomFactor : 1;
  return fitUiScale({ zoom, font, width: innerWidth * factor, height: innerHeight * factor, ...scalePresets() });
}

function storedZoom() { return parseInt(store.get('il-zoom', '100'), 10) || 100; }
function storedFontScale() { return parseInt(store.get('il-font-scale', '100'), 10) || 100; }

// Presets that would not fit at the current zoom and window size are disabled.
function updateScaleLimits() {
  const zoom = storedZoom();
  $$('.zoom-presets [data-zoom]').forEach(chip => {
    const value = Number(chip.dataset.zoom);
    const blocked = fittedScale(value, 75).zoom < value;
    chip.disabled = blocked;
    chip.title = blocked ? 'The window is too small for this zoom' : '';
  });
  $$('.font-scale-group [data-font-scale]').forEach(button => {
    const value = Number(button.dataset.fontScale);
    const blocked = fittedScale(zoom, value).font < value;
    button.disabled = blocked;
    button.title = blocked ? `Too large at ${zoom}% zoom` : '';
  });
}

function setFontScale(s) {
  holdTransitions();
  document.documentElement.setAttribute('data-font-scale', String(s));
  document.documentElement.style.setProperty('--font-scale', `${s / 100}`);
  refreshChatUserMessageDisclosures();
  store.set('il-font-scale', s);
  // S / M / L: the nearest size is the selected one.
  const choice = textSizeChoice(s);
  $$('.font-scale-group .seg-btn').forEach(b => {
    const on = textSizeChoice(b.dataset.fontScale) === choice;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function applyZoom(zoom, { announce = false } = {}) {
  const requested = parseInt(zoom, 10) || 100;
  const font = storedFontScale();
  const fit = fittedScale(requested, font);
  const z = fit.zoom;
  const factor = (z / 100).toFixed(2);
  document.documentElement.style.zoom = '';
  if (isTauri) {
    // The desktop app zooms the whole webview, so layouts reflow normally.
    document.body.style.zoom = '';
    document.documentElement.style.setProperty('--ui-zoom', '1');
    appliedZoomFactor = Number(factor);
    invoke('set_ui_zoom', { factor: Number(factor) }).catch(() => {
      appliedZoomFactor = 1;
      document.body.style.zoom = factor;
      document.documentElement.style.setProperty('--ui-zoom', factor);
    });
  } else {
    document.body.style.zoom = factor;
    document.documentElement.style.setProperty('--ui-zoom', factor);
  }
  // Keep any menu that is already open tethered to its trigger at the new
  // scale instead of leaving it at the old viewport coordinates.
  repositionFloatingLayers();
  requestAnimationFrame(() => { for (const map of $$('.ob-linkmap.is-3d')) layoutConnectionBus(map); });
  refreshChatUserMessageDisclosures();
  const zoomText = $('#zoom-val-text');
  if (zoomText) zoomText.textContent = `${z}%`;
  $$('.zoom-presets .mini-chip').forEach(c => {
    c.classList.toggle('active', parseInt(c.dataset.zoom, 10) === z);
  });
  store.set('il-zoom', z);
  if (fit.font !== font) setFontScale(fit.font);
  updateScaleLimits();
  if (announce && fit.limited) {
    toast(z < requested ? `Zoom is limited to ${z}% in this window size` : `Text size lowered to ${fit.font}% to fit at ${z}% zoom`);
  }
  return z;
}

function applyFontScale(scale, { announce = false } = {}) {
  const { fonts } = scalePresets();
  const requested = Number(scale) || 100;
  const preset = fonts.reduce((best, value) => Math.abs(value - requested) <= Math.abs(best - requested) ? value : best, 100);
  const zoom = storedZoom();
  const s = fittedScale(zoom, preset).font;
  setFontScale(s);
  requestAnimationFrame(() => { for (const map of $$('.ob-linkmap.is-3d')) layoutConnectionBus(map); });
  updateScaleLimits();
  if (announce) toast(s < preset ? `Text size is limited to ${s}% at ${zoom}% zoom` : `Text size set to ${s}%`);
  return s;
}

// Re-fit when the window shrinks so the layout keeps its minimum room.
let scaleRefitTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(scaleRefitTimer);
  scaleRefitTimer = setTimeout(() => {
    const zoom = storedZoom();
    if (fittedScale(zoom, storedFontScale()).zoom !== zoom) applyZoom(zoom);
    else updateScaleLimits();
  }, 250);
});

// Apply stored appearance immediately before any render (green theme is default)
(function () {
  const storedTheme = store.get('il-theme', 'glass');
  const theme = storedTheme === 'silver' ? 'white' : storedTheme;
  const contrast = store.get('il-contrast', 'default');
  const zoom = parseInt(store.get('il-zoom', '100'), 10) || 100;
  const fontScale = parseInt(store.get('il-font-scale', '100'), 10) || 100;
  applyTheme(theme);
  applyContrast(contrast);
  applyDensity(store.get('il-density', 'comfortable'));
  applyReduceMotion(store.get('il-reduce-motion', '') === '1');
  applyZoom(zoom);
  applyFontScale(fontScale);
  ensureTranscriptScrollTracking($('#chat-messages'));
  ensureTranscriptScrollTracking($('#activity'));
  $('#chat-scroll-bottom')?.addEventListener('click', async () => {
    const threadId = state.chat?.threadId;
    if (chatHistoryBefore !== null) {
      await openChatHistoryPage(Infinity, true);
      if (state.chat?.threadId !== threadId || chatHistoryBefore !== null) return;
    }
    scrollTranscriptToLatest($('#chat-messages'));
  });
})();



/* ---------------- profile edit pen & floating in-app browser sidebar ---------------- */
(function initInAppBrowserAndProfileEdit() {
  const nameEditBtn = $('#profile-name-edit');
  const nameInput = $('#profile-name-input');
  nameEditBtn?.addEventListener('click', () => {
    if (!nameInput) return;
    nameInput.focus();
    const len = nameInput.value.length;
    nameInput.setSelectionRange?.(len, len);
  });

  const drawer = $('#browser-sidebar');
  const toggleBtn = $('#tb-browser-btn');
  const chatToggleBtn = $('#chat-browser-btn');
  const closeBtn = $('#browser-close');
  const backBtn = $('#browser-back');
  const forwardBtn = $('#browser-forward');
  const reloadBtn = $('#browser-reload');
  const urlForm = $('#browser-url-form');
  const urlInput = $('#browser-url-input');
  const frame = $('#browser-frame');
  const empty = $('#browser-empty');
  const statusText = $('#browser-status-text');
  const extBtn = $('#browser-external-btn');
  const footExtBtn = $('#browser-foot-external');
  const resizeHandle = $('#browser-resize-handle');
  const frameWrap = $('.browser-frame-wrap');

  // In the desktop app each tab is a native WebView2 drawn over the pane, so
  // sites that refuse <iframe>s load and sign-ins persist. The browser preview
  // keeps the iframe.
  const nativeBrowser = isTauri ? createBrowserViews({ invoke }) : null;

  function reportBrowserError(error) {
    const message = errorMessage(error, 'The page could not be opened.');
    if (statusText) statusText.textContent = message;
    toast(message, 'err');
  }

  // A native page sits above every DOM layer, so it hides while a dialog or
  // the history menu is open, and whenever the pane is closed.
  function nativeBrowserCovered() {
    return !drawer || drawer.hidden || Boolean(document.querySelector('dialog[open], [data-overlay]:not([hidden])')) || (histPop && !histPop.hidden);
  }

  function syncNativeBrowser() {
    if (!nativeBrowser) return;
    const tab = activeBrowserTab();
    if (nativeBrowserCovered() || !tab?.url || !frameWrap) {
      nativeBrowser.hide().catch(reportBrowserError);
      return;
    }
    nativeBrowser.show(tab.id, tab.url, frameWrap.getBoundingClientRect(), appliedZoomFactor).catch(reportBrowserError);
  }

  function placeNativeBrowser() {
    if (!nativeBrowser || !frameWrap || nativeBrowserCovered()) return;
    nativeBrowser.place(frameWrap.getBoundingClientRect(), appliedZoomFactor).catch(reportBrowserError);
  }

  const historyStack = [];
  let historyIndex = -1;
  let currentUrl = '';

  const histBtn = $('#browser-history-btn');
  const histPop = $('#browser-history-popout');
  const histList = $('#browser-history-list');
  const histClear = $('#browser-history-clear');
  const chatMoreBtn = $('#chat-more-btn');
  const chatMoreMenu = $('#chat-more-menu');
  $('#chat-workspace-btn')?.addEventListener('click', () => {
    if (chatMoreMenu) chatMoreMenu.hidden = true;
    chatMoreBtn?.setAttribute('aria-expanded', 'false');
    showWorkspace();
  });

  // Fork the open chat into a new chat with another provider.
  const forkDialog = $('#fork-dialog');
  let forkChoice = '';
  $('#chat-fork-btn')?.addEventListener('click', () => {
    if (chatMoreMenu) chatMoreMenu.hidden = true;
    chatMoreBtn?.setAttribute('aria-expanded', 'false');
    const current = state.chat || {};
    if (!current.threadId || !current.messages?.length) { toast('Send a message in this chat first; there is nothing to carry over yet.', 'info'); return; }
    if (current.state === 'working') { toast('Wait for this chat to finish, or stop it, before forking it.', 'info'); return; }
    const from = current.provider || modelProviderFromId(current.model);
    const blockCtx = { providers: state.providers || [], usageBlocks: state.usageBlocks || [] };
    const models = allModels().filter(model => !model.isAgent && model.id !== current.model);
    const groups = new Map();
    for (const model of models) {
      const key = model.provider || modelProviderFromId(model.id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(model);
    }
    const providerReason = new Map();
    for (const [provider, entries] of groups) {
      entries.sort(byAccess);
      const whole = providerBlocked(blockCtx, provider, '');
      const allBlocked = whole || (entries.length && entries.every(model => providerBlocked(blockCtx, provider, model.id)));
      providerReason.set(provider, whole || (allBlocked ? providerBlocked(blockCtx, provider, entries[0].id) : ''));
    }
    const order = [...groups.keys()].sort((a, b) =>
      Number(Boolean(providerReason.get(a))) - Number(Boolean(providerReason.get(b)))
      || Number(a === from) - Number(b === from));
    const byId = new Map(models.map(model => [model.id, model]));
    const recentFork = recentModels()
      .map(id => byId.get(id))
      .filter(model => model && !providerBlocked(blockCtx, model.provider || modelProviderFromId(model.id), model.id))
      .slice(0, 4);
    const renderForkModel = (model, wholeReason = '') => {
      const p = model.provider || modelProviderFromId(model.id);
      const reason = providerBlocked(blockCtx, p, model.id);
      const name = model.displayName.replace(/^\[[^\]]+\]\s*/, '');
      const badge = modelBadgeMarkup(model);
      const itemNote = reason && !wholeReason ? `<small class="fork-model-reason">${esc(reason)}</small>` : '';
      return `<button type="button" class="fork-model" role="radio" aria-checked="false" data-fork-model="${esc(model.id)}"${reason ? ` disabled title="${esc(reason)}"` : ''}><span class="fork-model-name">${esc(name)}</span>${badge}${itemNote}</button>`;
    };
    const openProvider = order.find(p => !providerReason.get(p)) || order[0];
    forkChoice = '';
    $('#fork-confirm').disabled = true;
    setText('#fork-error', '');
    setText('#fork-sub', `${current.cwd ? basename(current.cwd) : 'Same folder'} · carries this ${providerLabel(from)} chat`);
    const recentHtml = recentFork.length
      ? `<section class="model-recent"><h3><span>Recent</span></h3>${recentFork.map(m => renderForkModel(m)).join('')}</section>`
      : '';
    $('#fork-models').innerHTML = order.length
      ? recentHtml + order.map(provider => {
          const whole = providerReason.get(provider);
          const entries = groups.get(provider);
          const note = whole
            ? `<small class="fork-status">${esc(whole)}</small>`
            : provider === from ? '<small>same provider</small>' : `<small class="model-group-count">${entries.length}</small>`;
          const open = provider === openProvider ? ' open' : '';
          return `<details class="model-group"${open}><summary class="model-group-head">${providerLogoMarkup(provider)}<span class="model-group-title">${esc(providerLabel(provider))}</span>${note}<svg class="ic chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="model-group-body">${entries.map(model => renderForkModel(model, whole)).join('')}</div></details>`;
        }).join('')
      : '<p class="hint">Connect another provider in Agents to continue there.</p>';
    forkDialog?.showModal();
  });
  $('#fork-models')?.addEventListener('click', event => {
    const button = event.target.closest('[data-fork-model]');
    if (!button || button.disabled) return;
    forkChoice = button.dataset.forkModel;
    $$('#fork-models [data-fork-model]').forEach(item => item.setAttribute('aria-checked', String(item === button)));
    $('#fork-confirm').disabled = false;
  });
  $('#fork-confirm')?.addEventListener('click', async () => {
    const confirmButton = $('#fork-confirm');
    if (!forkChoice || confirmButton.disabled) return;
    confirmButton.disabled = true;
    try {
      const fork = await api('/chat/fork', { method: 'POST', body: { threadId: state.chat.threadId, model: forkChoice } });
      chatSelectionIntent++;
      chatRevision++;
      state.selectedModel = forkChoice;
      store.set('il-selected-model', forkChoice);
      rememberModel(forkChoice);
      state.chat = { messages: [], threadId: null, cwd: fork.cwd, model: forkChoice, provider: fork.provider, state: 'idle', forkPending: true, forkedFrom: fork.forkedFrom };
      state.chatCwd = fork.cwd;
      state.selected = '';
      state.chatDraft = true;
      forkDialog?.close();
      navigate('chat');
      renderChatModelSelect();
      renderChat();
      const input = $('#chat-input');
      if (input) { input.placeholder = 'Continue the forked conversation…'; input.focus(); }
      toast(`New ${providerLabel(fork.provider)} chat ready. Your next message carries the conversation so far.`, 'info');
    } catch (error) {
      setText('#fork-error', errorMessage(error, 'Could not fork this chat.'));
      confirmButton.disabled = false;
    }
  });
  const browserTabsList = $('#browser-tabs-list');
  const browserTabNew = $('#browser-tab-new');
  const browserZoomBtn = $('#browser-zoom-btn');
  let browserZoomed = false;

  function setBrowserZoomed(zoomed) {
    browserZoomed = Boolean(zoomed);
    $('#window')?.classList.toggle('browser-zoomed', browserZoomed);
    browserZoomBtn?.classList.toggle('is-active', browserZoomed);
    browserZoomBtn?.setAttribute('aria-pressed', String(browserZoomed));
    requestAnimationFrame(syncChatHistoryLayout);
  }

  let browserTabs = [];
  try { browserTabs = JSON.parse(store.get('il-browser-tabs', '[]')) || []; } catch { browserTabs = []; }
  if (!Array.isArray(browserTabs) || !browserTabs.length) {
    const fallbackUrl = store.get('il-browser-url', '');
    browserTabs = [{ id: 'bt-1', url: fallbackUrl, label: fallbackUrl ? (() => { try { return new URL(fallbackUrl).host || fallbackUrl; } catch { return fallbackUrl; } })() : 'New tab', history: fallbackUrl ? [fallbackUrl] : [], index: fallbackUrl ? 0 : -1 }];
  }
  let activeBrowserTabId = store.get('il-browser-active-tab', browserTabs[0]?.id || 'bt-1');
  if (!browserTabs.some(t => t.id === activeBrowserTabId)) activeBrowserTabId = browserTabs[0].id;

  function saveBrowserTabs() {
    store.set('il-browser-tabs', JSON.stringify(browserTabs));
    store.set('il-browser-active-tab', activeBrowserTabId);
  }

  function activeBrowserTab() {
    return browserTabs.find(t => t.id === activeBrowserTabId) || browserTabs[0];
  }

  function renderBrowserTabs() {
    if (!browserTabsList) return;
    browserTabsList.innerHTML = browserTabs.map((tab) => {
      const active = tab.id === activeBrowserTabId;
      return `<div class="browser-tab${active ? ' active' : ''}" role="tab" aria-selected="${active}" data-bt-id="${esc(tab.id)}" title="${esc(tab.url || 'New tab')}"><span class="browser-tab-label">${esc(tab.label || 'New tab')}</span>${browserTabs.length > 1 || tab.url ? `<button type="button" class="browser-tab-close" data-bt-close="${esc(tab.id)}" aria-label="Close tab">×</button>` : ''}</div>`;
    }).join('');
  }

  function activateBrowserTab(tabId) {
    const tab = browserTabs.find(t => t.id === tabId);
    if (!tab) return;
    activeBrowserTabId = tab.id;
    currentUrl = tab.url || '';
    store.set('il-browser-url', currentUrl);
    if (urlInput) urlInput.value = currentUrl;
    if (nativeBrowser) {
      if (frame) frame.hidden = true;
      if (empty) empty.hidden = Boolean(currentUrl);
      if (statusText) statusText.textContent = currentUrl || 'Ready';
      syncNativeBrowser();
    } else if (currentUrl && frame) {
      if (empty) empty.hidden = true;
      frame.hidden = false;
      frame.src = currentUrl;
      if (statusText) statusText.textContent = currentUrl;
    } else if (frame) {
      frame.hidden = true;
      frame.removeAttribute('src');
      if (empty) empty.hidden = false;
      if (statusText) statusText.textContent = 'Ready';
    }
    saveBrowserTabs();
    renderBrowserTabs();
    syncNavButtons();
  }

  let persistedHistory = [];
  try { persistedHistory = JSON.parse(store.get('il-browser-history', '[]')) || []; } catch { persistedHistory = []; }

  function renderBrowserHistory() {
    if (!histList) return;
    if (!persistedHistory.length) {
      histList.innerHTML = '<div class="browser-history-empty">No visited pages yet.</div>';
      return;
    }
    histList.innerHTML = persistedHistory.map((item, idx) =>
      `<button type="button" class="popmenu-item browser-history-item" data-hist-idx="${idx}" title="${esc(item.url)}"><span class="bh-host">${esc(item.host || item.url)}</span><small class="bh-url">${esc(item.url)}</small></button>`
    ).join('');
  }

  function recordBrowserHistory(url) {
    let host = url;
    try { host = new URL(url).host || url; } catch {}
    persistedHistory = [{ url, host, ts: Date.now() }, ...persistedHistory.filter(i => i.url !== url)].slice(0, 30);
    store.set('il-browser-history', JSON.stringify(persistedHistory));
    renderBrowserHistory();
  }

  renderBrowserHistory();

  const savedWidth = parseInt(store.get('il-browser-width', '440'), 10);
  if (savedWidth >= 260 && savedWidth <= 2400) {
    document.documentElement.style.setProperty('--browser-w', `${savedWidth}px`);
  }

  function normalizeBrowserUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) return `http://${trimmed}`;
    return `https://${trimmed}`;
  }

  function syncNavButtons() {
    const tab = activeBrowserTab();
    const idx = tab ? tab.index : historyIndex;
    const len = tab ? tab.history.length : historyStack.length;
    if (backBtn) backBtn.disabled = idx <= 0;
    if (forwardBtn) forwardBtn.disabled = idx < 0 || idx >= len - 1;
  }

  let autoCollapsedForBrowser = false;

  function syncChatHistoryForBrowser() {
    requestAnimationFrame(syncChatHistoryLayout);
  }

  function setDrawerOpen(open) {
    if (!drawer) return;
    drawer.hidden = !open;
    $('#window')?.classList.toggle('browser-open', open);
    toggleBtn?.classList.toggle('is-open', open);
    toggleBtn?.setAttribute('aria-expanded', String(open));
    chatToggleBtn?.classList.toggle('is-open', open);
    chatToggleBtn?.setAttribute('aria-expanded', String(open));
    syncChatHistoryForBrowser();
    scheduleSplitAutoSize();
    requestAnimationFrame(syncNativeBrowser);
  }

  function loadUrlInFrame(url, pushHistory = true) {
    const normalized = normalizeBrowserUrl(url);
    if (!normalized || !frame) return;
    currentUrl = normalized;
    store.set('il-browser-url', normalized);
    const tab = activeBrowserTab();
    if (tab) {
      tab.url = normalized;
      try { tab.label = new URL(normalized).host || normalized; } catch { tab.label = normalized; }
      if (!Array.isArray(tab.history)) tab.history = [];
      if (pushHistory) {
        tab.history.splice((tab.index ?? -1) + 1);
        tab.history.push(normalized);
        tab.index = tab.history.length - 1;
      }
      saveBrowserTabs();
      renderBrowserTabs();
    }
    if (urlInput) urlInput.value = normalized;
    if (empty) empty.hidden = true;
    if (nativeBrowser) {
      if (tab) nativeBrowser.navigate(tab.id, normalized).then(syncNativeBrowser, reportBrowserError);
    } else {
      frame.hidden = false;
      frame.src = normalized;
    }
    if (statusText) statusText.textContent = normalized;
    if (pushHistory) recordBrowserHistory(normalized);
    syncNavButtons();
  }

  window.openInAppBrowser = function openInAppBrowser(url) {
    setDrawerOpen(true);
    if (url) loadUrlInFrame(url, true);
    else urlInput?.focus();
  };

  function openCurrentExternally() {
    const target = currentUrl || normalizeBrowserUrl(urlInput?.value);
    if (!target) return;
    if (isTauri) invoke('open_external', { url: target }).catch(() => { });
    else window.open(target, '_blank', 'noopener');
  }

  toggleBtn?.addEventListener('click', () => {
    const nextOpen = Boolean(drawer?.hidden);
    setDrawerOpen(nextOpen);
    if (nextOpen && !currentUrl) urlInput?.focus();
  });

  chatToggleBtn?.addEventListener('click', () => {
    const nextOpen = Boolean(drawer?.hidden);
    setDrawerOpen(nextOpen);
    if (nextOpen && !currentUrl) urlInput?.focus();
  });

  closeBtn?.addEventListener('click', () => setDrawerOpen(false));
  backBtn?.addEventListener('click', () => {
    const tab = activeBrowserTab();
    if (!tab || tab.index <= 0) return;
    tab.index -= 1;
    loadUrlInFrame(tab.history[tab.index], false);
  });
  forwardBtn?.addEventListener('click', () => {
    const tab = activeBrowserTab();
    if (!tab || tab.index >= tab.history.length - 1) return;
    tab.index += 1;
    loadUrlInFrame(tab.history[tab.index], false);
  });
  browserTabNew?.addEventListener('click', () => {
    const newId = `bt-${Date.now()}`;
    browserTabs.push({ id: newId, url: '', label: 'New tab', history: [], index: -1 });
    if (browserTabs.length > 8) browserTabs.shift();
    activateBrowserTab(newId);
    urlInput?.focus();
  });
  browserTabsList?.addEventListener('click', (event) => {
    const closeBtn = event.target?.closest?.('[data-bt-close]');
    if (closeBtn) {
      event.stopPropagation();
      const closeId = closeBtn.dataset.btClose;
      const idx = browserTabs.findIndex(t => t.id === closeId);
      if (idx === -1) return;
      // Closing a tab unloads its page. Closing the last one leaves an empty
      // tab on the browser home, with nothing loaded.
      if (activeBrowserTabId === closeId && frame) { frame.src = 'about:blank'; frame.removeAttribute('src'); }
      nativeBrowser?.close(closeId).catch(reportBrowserError);
      browserTabs.splice(idx, 1);
      if (!browserTabs.length) browserTabs.push({ id: 'bt-' + Date.now(), url: '', label: 'New tab', history: [], index: -1 });
      if (activeBrowserTabId === closeId || browserTabs.length === 1) {
        const next = browserTabs[idx] || browserTabs[idx - 1] || browserTabs[0];
        activateBrowserTab(next.id);
      } else {
        saveBrowserTabs();
        renderBrowserTabs();
      }
      return;
    }
    const tabEl = event.target?.closest?.('[data-bt-id]');
    if (tabEl) activateBrowserTab(tabEl.dataset.btId);
  });
  reloadBtn?.addEventListener('click', () => {
    if (!frame) return;
    const target = currentUrl || normalizeBrowserUrl(urlInput?.value);
    if (!target) return;
    if (!currentUrl) {
      loadUrlInFrame(target, true);
      return;
    }
    if (statusText) statusText.textContent = `Reloading · ${target}`;
    if (nativeBrowser) {
      nativeBrowser.reload(activeBrowserTab()?.id).catch(reportBrowserError);
      return;
    }
    try {
      frame.contentWindow?.location.reload();
    } catch {
      frame.removeAttribute('src');
      requestAnimationFrame(() => { frame.src = target; });
    }
  });
  urlForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    loadUrlInFrame(urlInput?.value, true);
    // Hand focus to the page: the bar then follows links clicked inside it.
    urlInput?.blur();
  });
  extBtn?.addEventListener('click', openCurrentExternally);
  footExtBtn?.addEventListener('click', openCurrentExternally);

  frame?.addEventListener('load', () => {
    if (statusText && currentUrl) statusText.textContent = `Loaded · ${currentUrl}`;
  });

  browserZoomBtn?.addEventListener('click', () => {
    setBrowserZoomed(!browserZoomed);
  });

  if (nativeBrowser) {
    // Links followed inside a page, titles and pop-ups come back from the
    // native view and update the tab, its back/forward history and the bar.
    window.__TAURI__?.event?.listen?.('browser-view', ({ payload }) => {
      const tab = browserTabs.find(t => t.id === payload?.id);
      if (!tab) return;
      const active = tab.id === activeBrowserTabId;
      if (payload.kind === 'popup' && payload.url) {
        const newId = `bt-${Date.now()}`;
        browserTabs.push({ id: newId, url: '', label: 'New tab', history: [], index: -1 });
        activateBrowserTab(newId);
        loadUrlInFrame(payload.url, true);
        return;
      }
      if (payload.kind === 'title' && payload.title) {
        tab.label = String(payload.title).slice(0, 80);
      } else if ((payload.kind === 'started' || payload.kind === 'finished') && /^https?:/i.test(payload.url || '')) {
        const url = payload.url;
        if (!Array.isArray(tab.history)) tab.history = [];
        if (tab.history[tab.index] !== url) {
          const known = tab.history.indexOf(url);
          if (known !== -1 && Math.abs(known - tab.index) === 1) tab.index = known;
          else { tab.history.splice((tab.index ?? -1) + 1); tab.history.push(url); tab.index = tab.history.length - 1; }
        }
        if (tab.url !== url) {
          tab.url = url;
          try { tab.label = new URL(url).host || url; } catch { tab.label = url; }
        }
        if (payload.kind === 'finished') recordBrowserHistory(url);
        if (active) {
          currentUrl = url;
          store.set('il-browser-url', url);
          if (urlInput && document.activeElement !== urlInput) urlInput.value = url;
          if (statusText) statusText.textContent = payload.kind === 'finished' ? `Loaded · ${url}` : `Loading · ${url}`;
        }
      }
      saveBrowserTabs();
      renderBrowserTabs();
      if (active) syncNavButtons();
    })?.catch?.(error => console.warn('Could not subscribe to browser events', error));

    if (frameWrap && 'ResizeObserver' in window) new ResizeObserver(placeNativeBrowser).observe(frameWrap);
    window.addEventListener('resize', placeNativeBrowser);
    drawer?.addEventListener('transitionend', placeNativeBrowser);
    let nativeSyncRaf = 0;
    new MutationObserver(() => {
      if (!nativeBrowser || !drawer || drawer.hidden || nativeSyncRaf) return;
      nativeSyncRaf = requestAnimationFrame(() => {
        nativeSyncRaf = 0;
        syncNativeBrowser();
      });
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
  }

  // Left-edge drag resize for floating right browser sidebar (updates --browser-w on :root so .app-body grid tracks it)
  resizeHandle?.addEventListener('pointerdown', (event) => {
    if (!drawer) return;
    if (browserZoomed) setBrowserZoomed(false);
    event.preventDefault();
    try { resizeHandle.setPointerCapture?.(event.pointerId); } catch { /* pointer already gone */ }
    drawer.classList.add('is-resizing');
    document.body.classList.add('is-browser-resizing');
    const z = getZoomFactor();
    const startX = event.clientX / z;
    const startWidth = getZoomedViewport().width - getZoomedRect(drawer).left;
    let lastDragWidth = Math.round(startWidth);
    let pendingX = null;
    let frame = 0;
    const paneCount = paneDock?.orientation() === 'side' ? paneDock.openPanes().length : 0;
    const splitGap = parseFloat(getComputedStyle($('#main-split')).gap) || 0;
    const sharedWidth = getZoomedRect($('#main-split')).width + getZoomedRect(drawer).width;
    const equalWidth = Math.floor((sharedWidth - paneCount * splitGap) / (paneCount + 2));
    let snapReady = false;
    const applyMove = () => {
      frame = 0;
      if (pendingX === null) return;
      const currentZoom = getZoomFactor();
      // The same range the column's CSS clamps to, so every pixel of drag moves it.
      const floating = $('#window')?.classList.contains('browser-float');
      const maxW = floating
        ? Math.max(BROWSER_MIN_WIDTH, Math.round(getZoomedViewport().width - 16))
        : Math.max(BROWSER_MIN_WIDTH, parseFloat(document.documentElement.style.getPropertyValue('--browser-max')) || 440);
      const deltaX = startX - (pendingX / currentZoom);
      const nextW = Math.round(Math.min(maxW, Math.max(BROWSER_MIN_WIDTH, startWidth + deltaX)));
      lastDragWidth = nextW;
      document.documentElement.style.setProperty('--browser-w', `${nextW}px`);
      snapReady = Math.abs(deltaX) > 20 && Math.abs(nextW - equalWidth) <= 12;
      drawer.classList.toggle('is-snap-ready', snapReady);
    };
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      pendingX = moveEvent.clientX;
      if (!frame) frame = requestAnimationFrame(applyMove);
    };
    const onUp = (upEvent) => {
      if (upEvent.pointerId !== event.pointerId) return;
      pendingX = upEvent.clientX;
      if (frame) cancelAnimationFrame(frame);
      applyMove();
      if (snapReady) {
        lastDragWidth = equalWidth;
        document.documentElement.style.setProperty('--browser-w', `${equalWidth}px`);
        paneDock?.equalize();
      }
      drawer.classList.remove('is-snap-ready');
      try { resizeHandle.releasePointerCapture?.(upEvent.pointerId); } catch { /* capture already lost */ }
      drawer.classList.remove('is-resizing');
      document.body.classList.remove('is-browser-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const measuredW = Math.round(getZoomedViewport().width - getZoomedRect(drawer).left);
      const finalW = lastDragWidth >= 260 ? lastDragWidth : measuredW;
      if (finalW >= 260) store.set('il-browser-width', String(finalW));
      syncChatHistoryLayout();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // Browser history popout & Chat 3-dot overflow menu
  histBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const nextHidden = !histPop?.hidden;
    if (histPop) histPop.hidden = nextHidden;
    histBtn.setAttribute('aria-expanded', String(!nextHidden));
  });
  histList?.addEventListener('click', (event) => {
    const item = event.target?.closest?.('[data-hist-idx]');
    if (!item) return;
    const entry = persistedHistory[Number(item.dataset.histIdx)];
    if (entry?.url) loadUrlInFrame(entry.url, true);
    if (histPop) histPop.hidden = true;
    histBtn?.setAttribute('aria-expanded', 'false');
  });
  histClear?.addEventListener('click', () => {
    persistedHistory = [];
    store.set('il-browser-history', '[]');
    renderBrowserHistory();
  });

  chatMoreBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const nextHidden = !chatMoreMenu?.hidden;
    if (chatMoreMenu) chatMoreMenu.hidden = nextHidden;
    chatMoreBtn.setAttribute('aria-expanded', String(!nextHidden));
  });
  chatMoreMenu?.addEventListener('click', (event) => {
    if (event.target?.closest?.('#chat-processes-btn, #chat-processes-popout')) return;
    if (event.target?.closest?.('.popmenu-item')) {
      chatMoreMenu.hidden = true;
      chatMoreBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('click', (event) => {
    if (histPop && !histPop.hidden && !event.target?.closest?.('.browser-history-wrap')) {
      histPop.hidden = true;
      histBtn?.setAttribute('aria-expanded', 'false');
    }
    if (chatMoreMenu && !chatMoreMenu.hidden && !event.target?.closest?.('#chat-more-wrap')) {
      chatMoreMenu.hidden = true;
      chatMoreBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  // Intercept http(s) link clicks across the app to open in the floating browser sidebar
  document.addEventListener('click', (event) => {
    const link = event.target?.closest?.('a[href]');
    if (!link || link.closest('#browser-sidebar') || link.dataset.external === 'true') return;
    const href = link.getAttribute('href') || '';
    if (isInPageLink(href) && link.closest('.run-answer, .message-prose, .chat-bubble')) { event.preventDefault(); return; }
    if (!/^https?:\/\//i.test(href)) return;
    event.preventDefault();
    window.openInAppBrowser(href);
  });

  // Ctrl+Shift+B toggles the floating browser sidebar
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      setDrawerOpen(Boolean(drawer?.hidden));
    }
  });

  // The browser panel starts closed on launch; its tabs and last page are kept.
  renderBrowserTabs();
  {
    const tab = activeBrowserTab();
    if (tab?.url && urlInput) {
      urlInput.value = tab.url;
      currentUrl = tab.url;
    }
  }

  // Up to 5 active chat tabs in #chat-tabs
  const MAX_CHAT_TABS = 5;
  const tabsHost = $('#chat-tabs');
  let chatTabs = [];
  try { chatTabs = JSON.parse(store.get('il-chat-tabs', '[]')) || []; } catch { chatTabs = []; }
  if (!Array.isArray(chatTabs)) chatTabs = [];

  function saveChatTabs() {
    store.set('il-chat-tabs', JSON.stringify(chatTabs.slice(0, MAX_CHAT_TABS)));
  }

  function renderChatTabs(activeId) {
    if (!tabsHost) return;
    tabsHost.hidden = chatTabs.length === 0;
    tabsHost.innerHTML = chatTabs.map((tab) => {
      const active = tab.id === activeId;
      return `<div class="chat-tab${active ? ' active' : ''}" role="tab" aria-selected="${active}" data-tab-id="${esc(tab.id)}" title="${esc(tab.title || 'Chat')}"><span class="chat-tab-label">${esc(tab.title || 'Chat')}</span><button type="button" class="chat-tab-close" data-tab-close="${esc(tab.id)}" aria-label="Close tab">×</button></div>`;
    }).join('');
  }

  function upsertChatTab(id, title) {
    if (!id) return;
    const cleanTitle = String(title || 'Chat').trim() || 'Chat';
    const existing = chatTabs.find(t => t.id === id);
    if (existing) {
      existing.title = cleanTitle;
    } else {
      if (chatTabs.length >= MAX_CHAT_TABS) chatTabs.pop();
      chatTabs.unshift({ id, title: cleanTitle });
    }
    saveChatTabs();
    renderChatTabs(id);
  }

  window.upsertChatTab = upsertChatTab;

  tabsHost?.addEventListener('click', (event) => {
    const closeBtn = event.target?.closest?.('[data-tab-close]');
    if (closeBtn) {
      event.stopPropagation();
      const closeId = closeBtn.dataset.tabClose;
      const idx = chatTabs.findIndex(t => t.id === closeId);
      if (idx !== -1) {
        const wasActive = (state.chat?.threadId || state.selected) === closeId;
        chatTabs.splice(idx, 1);
        saveChatTabs();
        const nextTab = chatTabs[idx] || chatTabs[idx - 1] || null;
        renderChatTabs(wasActive ? nextTab?.id : (state.chat?.threadId || state.selected));
        if (wasActive && nextTab && typeof selectChatThread === 'function') {
          selectChatThread(nextTab.id);
        }
      }
      return;
    }
    const tabEl = event.target?.closest?.('[data-tab-id]');
    if (tabEl && typeof selectChatThread === 'function') {
      selectChatThread(tabEl.dataset.tabId);
      renderChatTabs(tabEl.dataset.tabId);
    }
  });

  $('#chat-history-list')?.addEventListener('click', (event) => {
    const item = event.target?.closest?.('[data-chat-id]');
    if (!item) return;
    const id = item.dataset.chatId;
    const title = item.querySelector('.chat-item-title, strong')?.textContent?.trim() || 'Chat';
    upsertChatTab(id, title);
  });

  renderChatTabs(state.chat?.threadId || state.selected || chatTabs[0]?.id || '');
})();
