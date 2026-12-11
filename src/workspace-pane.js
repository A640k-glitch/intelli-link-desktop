import { changedPhrase } from './change-age.js';
import { changeMarkers, mountChangeMarkers } from './diff-markers.js';

const CHANGE_LABELS = {
  added: 'Added',
  copied: 'Copied',
  deleted: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
  untracked: 'Untracked',
  'type-changed': 'Type changed',
  unmerged: 'Unmerged',
};
// A one-letter mark carries the Git state in the row itself, so the repeated
// file glyph (or a second copy of the status word) is not needed.
const CHANGE_BADGES = {
  added: { letter: 'A', tone: 'added', label: 'Added' },
  copied: { letter: 'C', tone: 'added', label: 'Copied' },
  deleted: { letter: 'D', tone: 'removed', label: 'Deleted' },
  modified: { letter: 'M', tone: 'modified', label: 'Modified' },
  renamed: { letter: 'R', tone: 'modified', label: 'Renamed' },
  untracked: { letter: '?', tone: 'untracked', label: 'Untracked' },
  'type-changed': { letter: 'T', tone: 'modified', label: 'Type changed' },
  unmerged: { letter: '!', tone: 'removed', label: 'Unmerged' },
};
const NUMBERS = new Intl.NumberFormat();
const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const BUSY_STATES = new Set(['starting', 'working', 'responding', 'running', 'inprogress', 'in_progress']);
const working = (target) => BUSY_STATES.has(String(target?.state || '').toLowerCase());
const targetKey = (target) => (target?.runId ? `run:${target.runId}` : target?.cwd || '');
const fileName = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
const extOf = (path) =>
  fileName(path)
    .match(/\.[^.]+$/)?.[0]
    .toLowerCase();
const APPLICATION_PDF = 'application/pdf';
const PREVIEW_TYPES = new Map([
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.pdf', APPLICATION_PDF],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
]);
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
// Poll faster while an agent is actively editing; relax when idle so Windows
// does not spawn Git subprocesses every few seconds in the background.
const LIVE_POLL_BUSY_MS = 4000;
const LIVE_POLL_IDLE_MS = 12000;
// What each run or folder had open last: its view (Changes or Project) and the
// file that was being read. Reopening the pane puts the person back there.
const LAST_KEY = 'il-workspace-last-v1';
const LAST_LIMIT = 30;

function previewBytes(data, expectedMime) {
  if (data?.mime !== expectedMime || typeof data.data !== 'string') throw Error('The file type could not be verified.');
  if (data.data.length > Math.ceil(MAX_PREVIEW_BYTES / 3) * 4) throw Error('This file exceeds the preview size limit.');
  const decoded = atob(data.data);
  if (decoded.length > MAX_PREVIEW_BYTES) throw Error('This file exceeds the preview size limit.');
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

export function createWorkspacePane(host, { api, store, target: initialTarget, icon, onReview, onChooseFolder }) {
  host.innerHTML = `<section class="workspace-pane" aria-label="Engineering workspace">
    <div class="workspace-toolbar">
      <div class="workspace-toolbar-context">
        <strong class="workspace-target"></strong>
        <span class="workspace-target-detail"></span>
      </div>
      <div class="workspace-modes" role="group" aria-label="Workspace view">
        <button type="button" class="workspace-button" data-mode="changes" aria-pressed="true">Changes</button>
        <button type="button" class="workspace-button" data-mode="project" aria-pressed="false">Project</button>
      </div>
      <span class="workspace-list-count" aria-live="polite"></span>
      <button type="button" class="workspace-button workspace-refresh" title="Refresh workspace" aria-label="Refresh workspace"></button>
    </div>
    <div class="workspace-pending" hidden>
      <p role="status">Save or discard your edit to switch workspaces.</p>
      <button type="button" class="workspace-button workspace-discard-edit">Discard Edit</button>
    </div>
    <div class="workspace-body">
      <div class="workspace-list"></div>
      <section class="workspace-document" aria-label="Workspace document">
        <div class="workspace-file-head" hidden>
          <div class="workspace-file-label">
            <strong class="workspace-file-title"></strong>
            <span class="workspace-file-path" translate="no"></span>
          </div>
          <span class="workspace-file-state" role="status"></span>
          <button type="button" class="workspace-button workspace-source" hidden>Edit Source</button>
          <button type="button" class="workspace-button workspace-save" hidden>Save</button>
        </div>
        <div class="workspace-conflict" hidden>
          <p>The file changed on disk. Your edit is still open. Copy it before reloading if you want to keep it.</p>
          <button type="button" class="workspace-button workspace-reload">Reload From Disk</button>
        </div>
        <p class="workspace-inline-message" role="status" hidden></p>
        <div class="workspace-editor"></div>
      </section>
    </div>
    <div class="workspace-review" hidden>
      <form class="workspace-feedback" hidden>
        <label>Review Note<textarea name="review-note" rows="2" maxlength="16000" autocomplete="off" required></textarea></label>
        <div class="workspace-feedback-actions">
          <button type="button" class="workspace-button workspace-cancel-feedback">Cancel</button>
          <button type="submit" class="workspace-button workspace-send">Send to Agent</button>
        </div>
      </form>
      <p class="workspace-review-status" role="status" hidden></p>
      <div class="workspace-review-actions">
        <button type="button" class="workspace-button" data-review="feedback" aria-expanded="false">Request Changes</button>
        <button type="button" class="workspace-button" data-review="discard">Discard Worktree</button>
        <button type="button" class="workspace-button workspace-primary" data-review="merge">Merge</button>
      </div>
    </div>
  </section>`;

  const root = host.firstElementChild;
  const find = (selector) => root.querySelector(selector);
  const refreshButton = find('.workspace-refresh');
  const pending = find('.workspace-pending');
  const modeButtons = [...root.querySelectorAll('[data-mode]')];
  const list = find('.workspace-list');
  const count = find('.workspace-list-count');
  const fileHead = find('.workspace-file-head');
  const editorSlot = find('.workspace-editor');
  const fileState = find('.workspace-file-state');
  const sourceButton = find('.workspace-source');
  const saveButton = find('.workspace-save');
  const conflict = find('.workspace-conflict');
  const inline = find('.workspace-inline-message');
  const review = find('.workspace-review');
  const feedback = find('.workspace-feedback');
  const note = feedback.elements.namedItem('review-note');
  const send = find('.workspace-send');
  const reviewStatus = find('.workspace-review-status');
  const reviewButtons = [...root.querySelectorAll('[data-review]')];
  const requestChanges = reviewButtons[0];

  let target;
  let pendingTarget = null;
  let mode = 'changes';
  let location = '';
  let file = null;
  let editor = null;
  let preview = null;
  let source = false;
  let listRequest = 0;
  let viewRequest = 0;
  // Documents being read right now. A reconnect must not abort a restore that
  // is already in flight.
  let activeLoads = 0;
  let saving = false;
  let reviewing = false;
  let conflictOpen = false;
  let reviewFinished = false;
  let destroyed = false;
  let listSignature = '';
  let documentSignature = '';
  let previewRevision = '';
  // The Git status and optional commit hash of the open changed file, so a
  // restored document keeps its context.
  let lastChange = '';
  let lastChangedAt = 0;
  let activeCommit = '';
  let polling = false;
  let pollRound = 0;
  let pollTimer = 0;
  const expandedFolders = new Set();
  const expandedCommits = new Set();

  if (icon) refreshButton.innerHTML = icon('refresh');
  if (!refreshButton.firstElementChild) refreshButton.textContent = 'Refresh';

  function readLast() {
    try {
      const data = JSON.parse(store?.get(LAST_KEY, '{}') || '{}');
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function lastFor(key) {
    const entry = key ? readLast()[key] : null;
    if (!entry || typeof entry !== 'object') return null;
    const files = entry.files && typeof entry.files === 'object' ? entry.files : null;
    const file = files ? files[entry.mode] : entry.path ? { path: entry.path, source: entry.source } : null;
    return { mode: entry.mode, file: file?.path ? file : null };
  }

  function remember({
    path = location,
    source: wasSource = source,
    view = mode,
    change = lastChange,
    commit = activeCommit,
  } = {}) {
    const key = targetKey(target);
    if (!key) return;
    const map = readLast();
    const entry = map[key] && typeof map[key] === 'object' ? map[key] : {};
    const files = entry.files && typeof entry.files === 'object' ? { ...entry.files } : {};
    if (path) files[view] = { path, source: Boolean(wasSource), change: change || '', commit: commit || '' };
    map[key] = { mode: view, files };
    const keys = Object.keys(map);
    for (const stale of keys.slice(0, Math.max(0, keys.length - LAST_LIMIT))) delete map[stale];
    store?.set(LAST_KEY, JSON.stringify(map));
  }

  function setMode(next) {
    mode = next;
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }

  function hasTarget() {
    return Boolean(targetKey(target)) && !target.worktreeRemoved;
  }

  function editable() {
    return target?.writable !== false && file?.writable !== false && !working(target);
  }

  function dirty() {
    return Boolean(file && editor && editor.text() !== file.content);
  }

  function confirmLeave() {
    return !saving && !reviewing && (!dirty() || window.confirm(`Discard unsaved edits to ${fileName(location)}?`));
  }

  function request(route, path, extra) {
    const context = target.runId ? { runId: target.runId } : { cwd: target.cwd };
    if (path !== undefined) context.path = path;
    if (extra) Object.assign(context, extra);
    return api(`/workspace/${route}?${new URLSearchParams(context)}`);
  }

  function diffSignature(data) {
    return JSON.stringify([data?.state, data?.diff, data?.text, data?.originalText]);
  }

  function listSignatureOf(result, changes) {
    if (changes) {
      const filesSig = (result.files || [])
        .map((file) =>
          [
            file.path,
            file.status,
            file.oldPath || '',
            file.added,
            file.removed,
            file.binary ? 1 : 0,
            file.mtimeMs || 0,
          ].join('\u0000'),
        )
        .join('\u0001');
      const commitsSig = (result.commits || [])
        .map((commit) => `${commit.hash}:${commit.totalFiles ?? commit.files?.length ?? 0}`)
        .join('\u0001');
      return `${filesSig}\u0002${commitsSig}`;
    }
    return [
      result.truncated ? 'more' : '',
      ...(result.entries || []).map((entry) => `${entry.type}:${entry.path}`),
    ].join('\u0000');
  }

  function writeMessage(element, text, error = false) {
    element.textContent = text;
    element.hidden = !text;
    element.classList.toggle('is-error', error);
  }

  function empty(parent, headline, detail = '', opts = {}) {
    const box = document.createElement('div');
    box.className = 'workspace-empty';
    box.setAttribute('role', 'status');
    if (icon && opts.icon) {
      const glyph = document.createElement('span');
      glyph.className = 'workspace-empty-icon';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.innerHTML = icon(opts.icon);
      box.append(glyph);
    }
    const title = document.createElement('strong');
    title.textContent = headline;
    box.append(title);
    if (detail) {
      const description = document.createElement('p');
      description.textContent = detail;
      box.append(description);
    }
    if (opts.action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'workspace-button';
      button.textContent = opts.action.label;
      button.addEventListener('click', opts.action.run);
      box.append(button);
    }
    parent.replaceChildren(box);
  }

  function errorText(error, fallback) {
    return error?.status === 403 ? fallback : error?.message || fallback;
  }

  function row({ title, secondary, iconName, badge, path, commit = '', status, changedAt, activate }) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-row';
    button.dataset.path = path;
    if (commit) button.dataset.commit = commit;
    button.title = path;
    if (badge) {
      const mark = document.createElement('span');
      mark.className = `workspace-row-badge is-${badge.tone}`;
      mark.textContent = badge.letter;
      mark.title = badge.label;
      mark.setAttribute('aria-label', badge.label);
      button.append(mark);
    } else if (icon) {
      const glyph = document.createElement('span');
      glyph.className = 'workspace-row-icon';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.innerHTML = icon(iconName);
      button.append(glyph);
    }
    const copy = document.createElement('span');
    copy.className = 'workspace-row-copy';
    const name = document.createElement('span');
    name.className = 'workspace-row-name';
    name.textContent = title;
    name.translate = false;
    copy.append(name);
    if (secondary) {
      const sub = document.createElement('span');
      sub.className = 'workspace-row-detail';
      sub.textContent = secondary;
      sub.translate = false;
      copy.append(sub);
    }
    button.append(copy);
    if (status) button.append(status);
    // When the change happened shows on hover, so the narrow list keeps its room.
    const when = changedPhrase(changedAt);
    if (when) button.title = `${path}\n${when} · ${DATE_FORMAT.format(changedAt)}`;
    button.addEventListener('click', activate);
    item.append(button);
    return { item, button };
  }

  function showSelection() {
    for (const button of list.querySelectorAll('button[data-path]:not([aria-expanded])')) {
      if (button.dataset.path === location && (button.dataset.commit || '') === activeCommit) {
        button.setAttribute('aria-current', 'true');
      } else {
        button.removeAttribute('aria-current');
      }
    }
  }

  function updateEditorState() {
    const changed = dirty();
    const readOnly = !editable() || saving || reviewing;
    saveButton.hidden = !file || (!editable() && !changed);
    saveButton.disabled = !file || !changed || readOnly || conflictOpen;
    saveButton.textContent = saving ? 'Saving…' : 'Save';
    if (!file) {
      // A changed image or PDF previews even in Changes mode, so it is not a
      // "Unified diff"; a deleted file or historical commit diff stays one.
      const mime =
        location && !source && !activeCommit && lastChange !== 'deleted' ? PREVIEW_TYPES.get(extOf(location)) : null;
      if (mime) fileState.textContent = mime === APPLICATION_PDF ? 'PDF' : 'Image';
      else if (mode === 'changes' && location) {
        fileState.textContent = activeCommit ? `Commit ${activeCommit.slice(0, 7)}` : 'Unified diff';
      } else fileState.textContent = '';
    } else if (saving) fileState.textContent = 'Saving…';
    else if (conflictOpen) fileState.textContent = 'Conflict';
    else if (readOnly) fileState.textContent = changed ? 'Unsaved · Read-only' : 'Read-only';
    else fileState.textContent = changed ? 'Unsaved' : '';
    if (file) editor?.setReadOnly(readOnly);
    pending.hidden = !pendingTarget;
    pending.querySelector('p').textContent =
      saving || reviewing
        ? 'Switching workspaces after the current action finishes.'
        : 'Save or discard your edit to switch workspaces.';
    find('.workspace-discard-edit').disabled = saving || reviewing;
    refreshButton.disabled = !hasTarget() || saving || reviewing;
    conflict.hidden = !conflictOpen;
  }

  function clearDocument() {
    ++viewRequest;
    editorSlot.querySelector('.diff-markers')?._cleanup?.();
    editor?.destroy();
    editor = null;
    preview?.destroy();
    preview = null;
    file = null;
    location = '';
    source = false;
    lastChange = '';
    lastChangedAt = 0;
    activeCommit = '';
    conflictOpen = false;
    documentSignature = '';
    previewRevision = '';
    fileHead.hidden = true;
    sourceButton.hidden = true;
    writeMessage(inline, '');
    updateEditorState();
    showSelection();
  }

  function showDocumentPrompt() {
    if (!hasTarget()) {
      if (target?.worktreeRemoved) {
        empty(editorSlot, 'Worktree removed', 'This run’s workspace is no longer on disk.', { icon: 'folder' });
      } else {
        empty(editorSlot, 'Choose a project folder', 'Select a workspace to browse files and review changes.', {
          icon: 'folder',
          action: onChooseFolder ? { label: 'Choose Folder', run: onChooseFolder } : undefined,
        });
      }
      return;
    }
    if (mode === 'project') {
      empty(editorSlot, 'Open a project file', 'Select a file to edit text or preview an image or PDF.', {
        icon: 'file',
      });
    } else {
      empty(editorSlot, 'Review a changed file', 'Select a file to see its unified diff.', { icon: 'file' });
    }
  }

  function changeCounts(change, label) {
    const counts = document.createElement('span');
    counts.className = 'workspace-counts';
    counts.title = label;
    if (change.binary) {
      counts.textContent = 'Binary';
      return counts;
    }
    for (const [kind, symbol, description] of [
      ['added', '+', 'added'],
      ['removed', '−', 'removed'],
    ]) {
      if (!Number.isFinite(change[kind])) continue;
      const value = document.createElement('span');
      value.className = `workspace-${kind}`;
      value.textContent = `${symbol}${NUMBERS.format(change[kind])}`;
      value.setAttribute('aria-label', `${change[kind]} lines ${description}`);
      counts.append(value);
    }
    return counts;
  }

  function changeRowElement(change, { commit = '', changedAt = change.mtimeMs } = {}) {
    const parts = change.path.split('/');
    const title = parts.pop();
    const folder = parts.join('/');
    const label = CHANGE_LABELS[change.status] || 'Changed';
    // One line per row: the badge carries the status, the dim tail the
    // folder (or the old name for a rename).
    const detail = change.oldPath ? `From ${change.oldPath}` : folder;
    return row({
      title,
      path: change.path,
      commit,
      secondary: detail,
      badge: CHANGE_BADGES[change.status] || { letter: '•', tone: 'neutral', label },
      status: changeCounts(change, label),
      changedAt,
      activate: () => openDocument(change.path, { change: change.status, changedAt, commit }),
    }).item;
  }

  function updatePathTimestamp(changedAt) {
    if (!location || !changedAt || mode !== 'changes') return;
    lastChangedAt = changedAt;
    const pathLabel = find('.workspace-file-path');
    const when = changedPhrase(changedAt);
    pathLabel.textContent = when ? `${location} · ${when}` : location;
    pathLabel.title = when ? `${location}\n${when} · ${DATE_FORMAT.format(changedAt)}` : location;
  }

  function drawChanges(files, commits = []) {
    if (files.length > 0) {
      count.textContent = `${NUMBERS.format(files.length)} ${files.length === 1 ? 'file' : 'files'}`;
    } else if (commits.length > 0) {
      count.textContent = `${NUMBERS.format(commits.length)} ${commits.length === 1 ? 'commit' : 'commits'}`;
    } else {
      count.textContent = '0 files';
    }
    if (files.length === 0 && commits.length === 0) {
      empty(list, 'No changes');
      if (location && !activeCommit && !dirty() && !saving) {
        clearDocument();
        showDocumentPrompt();
      }
      return;
    }
    const fragment = document.createDocumentFragment();
    if (files.length > 0) {
      // The file edited most recently leads the list. Deleted files have no
      // modification time and follow the rest, in path order.
      const ordered = [...files].sort(
        (a, b) => (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0) || a.path.localeCompare(b.path),
      );
      const rows = document.createElement('ul');
      rows.className = 'workspace-rows';
      rows.setAttribute('aria-label', 'Changed files');
      for (const change of ordered) rows.append(changeRowElement(change));
      fragment.append(rows);
      if (location && !activeCommit) {
        const current = files.find((item) => item.path === location);
        if (current?.mtimeMs && !lastChangedAt) updatePathTimestamp(current.mtimeMs);
        else if (!current && !dirty() && !saving) {
          clearDocument();
          showDocumentPrompt();
        }
      }
    } else if (location && !activeCommit && !dirty() && !saving) {
      clearDocument();
      showDocumentPrompt();
    }
    if (commits.length > 0) {
      if (files.length === 0 && expandedCommits.size === 0) {
        expandedCommits.add(activeCommit || commits[0].hash);
      }
      const section = document.createElement('div');
      section.className = 'workspace-history';
      const heading = document.createElement('div');
      heading.className = 'workspace-section-head';
      heading.textContent = files.length === 0 ? 'Working tree clean · Recent commits' : 'Recent commits';
      section.append(heading);
      const commitList = document.createElement('ul');
      commitList.className = 'workspace-commits';
      commitList.setAttribute('aria-label', 'Recent commits');
      for (const commit of commits) {
        const item = document.createElement('li');
        item.className = 'workspace-commit';
        const open = expandedCommits.has(commit.hash);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'workspace-commit-head';
        button.setAttribute('aria-expanded', String(open));
        const subject = document.createElement('span');
        subject.className = 'workspace-commit-subject';
        subject.textContent = commit.subject;
        const meta = document.createElement('span');
        meta.className = 'workspace-commit-meta';
        const total = commit.totalFiles ?? commit.files.length;
        const when = changedPhrase(commit.committedAt).replace(/^Changed /, '');
        meta.textContent = [commit.shortHash, `${NUMBERS.format(total)}f`, when].filter(Boolean).join(' · ');
        button.title = `${commit.subject}\n${commit.shortHash} · ${DATE_FORMAT.format(commit.committedAt)}`;
        button.append(subject, meta);
        const body = document.createElement('div');
        body.className = 'workspace-commit-files';
        body.hidden = !open;
        let rendered = false;
        const renderFiles = () => {
          if (rendered) return;
          rendered = true;
          const rows = document.createElement('ul');
          rows.className = 'workspace-rows';
          for (const change of commit.files) {
            rows.append(changeRowElement(change, { commit: commit.hash, changedAt: commit.committedAt }));
          }
          body.append(rows);
          if (total > commit.files.length) {
            const notice = document.createElement('p');
            notice.className = 'workspace-inline-message';
            notice.textContent = `Showing first ${NUMBERS.format(commit.files.length)} of ${NUMBERS.format(total)} files.`;
            body.append(notice);
          }
        };
        if (open) renderFiles();
        button.addEventListener('click', () => {
          const nextOpen = body.hidden;
          body.hidden = !nextOpen;
          button.setAttribute('aria-expanded', String(nextOpen));
          if (nextOpen) {
            expandedCommits.add(commit.hash);
            renderFiles();
            showSelection();
          } else {
            expandedCommits.delete(commit.hash);
          }
        });
        item.append(button, body);
        commitList.append(item);
      }
      section.append(commitList);
      fragment.append(section);
    }
    list.replaceChildren(fragment);
    showSelection();
  }

  function drawTree(parent, entries, loadId, truncated) {
    const rows = document.createElement('ul');
    rows.className = 'workspace-rows workspace-tree';
    if (!entries.length) {
      empty(parent, 'Empty folder');
      return;
    }
    for (const entry of entries) {
      const directory = entry.type === 'directory';
      const { item, button } = row({
        title: entry.name,
        path: entry.path,
        iconName: directory ? 'folder' : 'file',
        activate: directory ? toggle : () => openDocument(entry.path),
      });
      rows.append(item);
      if (!directory) continue;
      const children = document.createElement('div');
      let loaded = false;
      children.className = 'workspace-tree-children';
      children.hidden = true;
      item.append(children);
      button.setAttribute('aria-expanded', 'false');
      if (expandedFolders.has(entry.path)) toggle();

      async function toggle() {
        children.hidden = !children.hidden;
        if (children.hidden) expandedFolders.delete(entry.path);
        else expandedFolders.add(entry.path);
        button.setAttribute('aria-expanded', String(!children.hidden));
        if (children.hidden || loaded) return;
        loaded = true;
        empty(children, 'Loading folder…');
        try {
          const result = await request('tree', entry.path);
          if (loadId !== listRequest) return;
          drawTree(children, result.entries || [], loadId, result.truncated);
          showSelection();
        } catch (error) {
          if (loadId !== listRequest) return;
          empty(children, 'Could not open folder', errorText(error, 'Refresh the project and try again.'), {
            action: {
              label: 'Retry',
              run: () => {
                loaded = false;
                children.hidden = true;
                toggle();
              },
            },
          });
        }
      }
    }
    parent.replaceChildren(rows);
    if (truncated) {
      const notice = document.createElement('p');
      notice.className = 'workspace-inline-message';
      notice.textContent = 'This folder exceeds the file listing limit.';
      parent.append(notice);
    }
  }

  async function loadList({ silent = false } = {}) {
    const loadId = silent ? listRequest : ++listRequest;
    if (!hasTarget()) {
      if (!silent) {
        list.hidden = true;
        count.textContent = '';
        list.replaceChildren();
        listSignature = '';
      }
      return;
    }
    if (!silent) {
      list.hidden = false;
      count.textContent = '';
    }
    const changes = mode === 'changes';
    if (!silent) empty(list, changes ? 'Checking for changes…' : 'Loading project files…');
    try {
      const result = await request(changes ? 'changes' : 'tree');
      if (loadId !== listRequest) return false;
      const signature = listSignatureOf(result, changes);
      if (silent && signature === listSignature) return false;
      listSignature = signature;
      if (changes) drawChanges(result.files || [], result.commits || []);
      else drawTree(list, result.entries || [], loadId, result.truncated);
      showSelection();
      return true;
    } catch (error) {
      // A background read keeps the list that is already there.
      if (loadId !== listRequest || silent) return false;
      const needsFolder = onChooseFolder && (error.status === 404 || (!target?.runId && error.status === 403));
      empty(
        list,
        changes ? 'Changes unavailable' : 'Project files unavailable',
        errorText(
          error,
          needsFolder
            ? 'Choose and verify the project folder in Intelli-Link.'
            : 'Check the project folder and refresh.',
        ),
        { action: needsFolder ? { label: 'Choose Folder', run: onChooseFolder } : { label: 'Retry', run: loadList } },
      );
      return false;
    }
  }

  async function openPreview(path, mime, loadId) {
    const data = await request('preview', path);
    if (loadId !== viewRequest) return;
    previewRevision = data.revision || '';
    const bytes = previewBytes(data, mime);
    if (mime === APPLICATION_PDF) {
      const { mountPdfPreview } = await import('./workspace-pdf.js');
      if (loadId !== viewRequest) return;
      editorSlot.replaceChildren();
      preview = mountPdfPreview(editorSlot, { bytes, path });
      return;
    }
    const image = document.createElement('img');
    image.className = 'workspace-image';
    image.alt = fileName(path);
    image.decoding = 'async';
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    preview = { destroy: () => URL.revokeObjectURL(url) };
    image.addEventListener(
      'error',
      () => {
        if (loadId !== viewRequest) return;
        preview.destroy();
        preview = null;
        empty(editorSlot, 'Could not display image', 'Check that this file opens as a valid image.');
      },
      { once: true },
    );
    image.src = url;
    editorSlot.replaceChildren(image);
  }

  async function openDocument(path, options) {
    const opened = await loadDocument(path, options);
    if (opened && !destroyed) remember();
    return opened;
  }

  async function loadDocument(
    path,
    { reload = false, asSource = false, change = '', changedAt = 0, commit = '', restoring = false } = {},
  ) {
    const nextCommit = commit || (reload ? activeCommit : '');
    if (!hasTarget() || (!reload && path === location && asSource === source && nextCommit === activeCommit)) {
      return false;
    }
    if (!reload && !confirmLeave()) return false;
    if (!reload && pendingTarget) {
      applyPendingTarget();
      return false;
    }
    // A silent reload keeps the status of the file it is reloading; a fresh
    // open takes the status from the row that asked for it.
    const previousChange = lastChange;
    const previousChangedAt = lastChangedAt;
    clearDocument();
    lastChange = change || (reload ? previousChange : '');
    lastChangedAt = changedAt || (reload ? previousChangedAt : 0);
    activeCommit = mode === 'changes' ? nextCommit : '';
    location = path;
    source = asSource;
    showSelection();
    fileHead.hidden = false;
    find('.workspace-file-title').textContent = fileName(path);
    const pathLabel = find('.workspace-file-path');
    // The header says when the open change happened.
    const when = mode === 'changes' ? changedPhrase(lastChangedAt) : '';
    pathLabel.textContent = when ? `${path} · ${when}` : path;
    pathLabel.title = when ? `${path}\n${when} · ${DATE_FORMAT.format(lastChangedAt)}` : path;
    fileState.textContent =
      mode === 'changes' ? (activeCommit ? `Commit ${activeCommit.slice(0, 7)}` : 'Unified diff') : '';
    empty(editorSlot, 'Loading file…');
    const loadId = ++viewRequest;
    const changes = mode === 'changes';
    const extension = extOf(path);
    // A changed image or PDF is still worth seeing as a picture: the diff has
    // no text to show, and the Preview is the current file. A deleted file or
    // historical commit diff has no live working-tree preview, so it stays on
    // the diff path.
    const mime =
      !source && !activeCommit && lastChange !== 'deleted' && extension ? PREVIEW_TYPES.get(extension) : null;
    sourceButton.hidden = changes || extension !== '.svg';
    sourceButton.textContent = source ? 'Preview' : 'Edit Source';
    activeLoads += 1;
    try {
      if (mime) {
        fileState.textContent = mime === APPLICATION_PDF ? 'PDF' : 'Image';
        await openPreview(path, mime, loadId);
        if (loadId === viewRequest) documentSignature = previewRevision;
        return true;
      }
      const data = await request(
        changes ? 'diff' : 'file',
        path,
        changes && activeCommit ? { commit: activeCommit } : undefined,
      );
      if (loadId !== viewRequest) return false;
      if (changes && data.state === 'binary') {
        empty(editorSlot, 'Binary file', 'There is no text diff for this file.');
        return true;
      }
      if (changes && data.state === 'too-large') {
        empty(editorSlot, 'Diff exceeds the size limit', 'Open the file in an external editor to inspect it.');
        return true;
      }
      const { mountEditor } = await import('./vendor/workspace-editor.esm.js');
      if (loadId !== viewRequest) return false;
      editorSlot.replaceChildren();

      if (changes) {
        const hasVersions = typeof data.originalText === 'string' && typeof data.text === 'string';
        const useMerge = hasVersions && data.originalText !== data.text;
        const patch = !useMerge && Boolean(data.diff);
        if (!useMerge && !patch) {
          if (restoring) {
            clearDocument();
            showDocumentPrompt();
            return false;
          }
          empty(editorSlot, 'No text changes', 'Refresh the Changes list to see the current file status.');
          return true;
        }
        editor = mountEditor(editorSlot, {
          content: useMerge ? data.text : data.diff,
          original: useMerge ? data.originalText : undefined,
          readOnly: true,
          label: `Unified diff for ${path}`,
          patch,
        });
        const lines = (useMerge ? data.text : data.diff).split(/\r\n|\r|\n/).length;
        mountChangeMarkers(editorSlot, changeMarkers(data.diff, { lines, merged: useMerge }), editor.scrollToLine, {
          merged: useMerge,
          positionFor: editor.markerPosition,
        });
        documentSignature = diffSignature(data);
      } else {
        editor = mountEditor(editorSlot, {
          content: data.content,
          label: `Edit ${path}`,
          onChange: () => {
            updateEditorState();
            if (pendingTarget && !dirty()) {
              queueMicrotask(() => {
                if (!dirty()) applyPendingTarget();
              });
            }
          },
          onSave: saveFile,
          readOnly: data.writable === false || !editable(),
        });
        file = { content: editor.text(), revision: data.revision, writable: data.writable };
        documentSignature = data.revision;
        updateEditorState();
      }
      return true;
    } catch (error) {
      if (loadId !== viewRequest) return false;
      // A remembered file that has since been deleted or moved should not
      // reopen the pane on an error: show the normal prompt instead.
      if (restoring && (error?.status === 403 || error?.status === 404)) {
        clearDocument();
        showDocumentPrompt();
        return false;
      }
      if (error?.data?.code === 'binary_file') {
        empty(editorSlot, 'Unsupported file', 'This file is binary, so it cannot be shown or edited here.', {
          icon: 'file',
        });
        return true;
      }
      if (error?.data?.code === 'file_too_large') {
        empty(editorSlot, 'File is too large to edit', 'Open it in an external editor to inspect it.', {
          icon: 'file',
        });
        return true;
      }
      empty(
        editorSlot,
        mime ? 'Preview unavailable' : 'Could not open file',
        errorText(error, 'Check file permissions and try again.'),
        {
          action: { label: 'Retry', run: () => openDocument(path, { reload: true, asSource }) },
        },
      );
      return false;
    } finally {
      activeLoads -= 1;
    }
  }

  function applyPendingTarget() {
    if (destroyed || !pendingTarget) return;
    const next = pendingTarget.target;
    pendingTarget = null;
    applyTarget(next);
  }

  async function saveFile() {
    if (!dirty() || !editable() || saving || reviewing || conflictOpen) return;
    const content = editor.text();
    saving = true;
    writeMessage(inline, '');
    updateEditorState();
    try {
      const body = { path: location, content, revision: file.revision };
      if (target.runId) body.runId = target.runId;
      else body.cwd = target.cwd;
      const result = await api('/workspace/file', { method: 'PUT', body });
      if (destroyed) return;
      file = { content, revision: result.revision, writable: result.writable };
      writeMessage(inline, 'File saved.');
      applyPendingTarget();
    } catch (error) {
      if (destroyed) return;
      if (error?.data?.code === 'stale_file' || (error?.status === 409 && /changed on disk/i.test(error.message)))
        conflictOpen = true;
      else {
        if (error?.data?.code === 'workspace_busy') file.writable = false;
        writeMessage(inline, errorText(error, 'Could not save the file. Your edit is still open.'), true);
      }
    } finally {
      saving = false;
      if (!destroyed) updateEditorState();
    }
  }

  async function refresh() {
    if (!hasTarget() || saving || reviewing) return;
    loadList();
    if (!location || activeLoads) return;
    if (!dirty()) {
      openDocument(location, { reload: true, asSource: source });
      return;
    }
    const loadId = viewRequest;
    const currentFile = file;
    try {
      const result = await request('file', location);
      if (loadId !== viewRequest || currentFile !== file || saving || reviewing) return;
      file.writable = result.writable;
      conflictOpen = result.revision !== file.revision;
      writeMessage(inline, '');
      updateEditorState();
    } catch (error) {
      if (loadId !== viewRequest || currentFile !== file) return;
      writeMessage(inline, errorText(error, 'Could not check the file on disk.'), true);
    }
  }

  async function pollDocument() {
    if (!hasTarget() || !location || dirty() || saving || reviewing || conflictOpen || activeCommit) return;
    if (preview) {
      if (source || !previewRevision) return;
      const meta = await request('preview', location, { meta: '1' }).catch(() => null);
      if (!meta?.revision || meta.revision === previewRevision) return;
      await openDocument(location, { reload: true, asSource: source });
      return;
    }
    if (mode === 'changes') {
      if (!editor) return;
      const data = await request('diff', location).catch(() => null);
      if (!data || diffSignature(data) === documentSignature) return;
      await openDocument(location, { reload: true, asSource: source });
      return;
    }
    if (!file) return;
    const data = await request('file', location).catch(() => null);
    if (!data || data.revision === file.revision) return;
    await openDocument(location, { reload: true, asSource: source });
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (destroyed) return;
    const delay = working(target) ? LIVE_POLL_BUSY_MS : LIVE_POLL_IDLE_MS;
    pollTimer = setTimeout(() => void pollLive(), delay);
  }

  // A silent read keeps the pane current while it is open. The list is redrawn
  // only when its signature changes, so scroll position and selection survive.
  async function pollLive() {
    if (destroyed || polling || document.hidden) {
      schedulePoll();
      return;
    }
    polling = true;
    try {
      pollRound += 1;
      let listChanged = false;
      if (mode === 'changes' || pollRound % 2 === 1) {
        listChanged = Boolean(await loadList({ silent: true }));
      }
      // In Changes mode, skip polling the diff when the file list signature did
      // not change — avoiding redundant Git subprocesses on every idle tick.
      if (mode !== 'changes' || listChanged) await pollDocument();
    } finally {
      polling = false;
      schedulePoll();
    }
  }

  function toggleFeedback(show) {
    feedback.hidden = !show;
    requestChanges.setAttribute('aria-expanded', String(show));
    if (show) note.focus();
  }

  function updateReview() {
    const hasReview = Boolean(target?.runId && target.branch && !target.worktreeRemoved);
    review.hidden = !hasReview;
    for (const button of reviewButtons) button.disabled = reviewing || reviewFinished || working(target);
    send.disabled = reviewing || reviewFinished || working(target);
    send.textContent = reviewing ? 'Sending…' : 'Send to Agent';
  }

  async function reviewAction(action) {
    if (review.hidden || reviewing || reviewFinished || working(target) || saving) return;
    if (dirty()) {
      writeMessage(reviewStatus, 'Save or discard your file edit before reviewing the run.', true);
      return;
    }
    const runId = target.runId;
    const message = note.value.trim();
    if (action === 'feedback' && !message) {
      note.focus();
      return;
    }
    if (
      action === 'discard' &&
      !window.confirm(
        `Remove the worktree for ${target.branch}? The branch and committed changes stay in the repository.`,
      )
    )
      return;
    if (
      action === 'merge' &&
      !window.confirm(`Merge ${target.branch} into ${target.baseBranch || 'the project’s base branch'}?`)
    )
      return;

    const body = { runId, action };
    if (action === 'feedback') body.message = message;
    reviewing = true;
    writeMessage(
      reviewStatus,
      action === 'merge' ? 'Merging…' : action === 'discard' ? 'Removing worktree…' : 'Sending review note…',
    );
    updateReview();
    updateEditorState();
    try {
      let result;
      try {
        result = await api('/workspace/review', { method: 'POST', body });
      } catch (error) {
        if (action !== 'merge' || error.data?.code !== 'run_changes') throw error;
        if (
          !window.confirm(
            'Commit the saved changes in this worktree before merging? This includes staged, unstaged and untracked files.',
          )
        ) {
          writeMessage(reviewStatus, 'Merge canceled.');
          return;
        }
        result = await api('/workspace/review', { method: 'POST', body: { ...body, includeUncommitted: true } });
      }
      if (destroyed) return;
      reviewFinished = action === 'discard' || action === 'merge';
      if (action === 'feedback') {
        note.value = '';
        toggleFeedback(false);
      }
      writeMessage(
        reviewStatus,
        {
          feedback: 'Review note sent.',
          discard: 'Worktree removed.',
          merge: result.alreadyMerged ? 'Branch already merged.' : 'Branch merged.',
        }[action],
      );
      if (action === 'discard') applyTarget({ ...target, worktreeRemoved: true });
      onReview?.(result);
    } catch (error) {
      if (!destroyed) writeMessage(reviewStatus, errorText(error, 'Could not complete the review action.'), true);
    } finally {
      reviewing = false;
      if (!destroyed) {
        updateReview();
        updateEditorState();
        if (!dirty()) applyPendingTarget();
      }
    }
  }

  function showContext() {
    const title = find('.workspace-target');
    const detail = find('.workspace-target-detail');
    title.textContent =
      target?.title || fileName(target?.cwd || '') || (target?.runId ? 'Agent run' : 'No project selected');
    const subtitle = target?.branch
      ? [target.branch, target.baseBranch ? `into ${target.baseBranch}` : '', working(target) ? 'Agent working' : '']
          .filter(Boolean)
          .join(' · ')
      : [target?.cwd, working(target) ? 'Workspace in use' : ''].filter(Boolean).join(' · ');
    detail.textContent = subtitle;
    title.title = title.textContent;
    detail.title = subtitle;
    refreshButton.disabled = !hasTarget();
    for (const button of modeButtons) button.disabled = !hasTarget();
  }

  function applyTarget(next) {
    target = next;
    const saved = lastFor(targetKey(next));
    if (saved?.mode === 'changes' || saved?.mode === 'project') setMode(saved.mode);
    expandedFolders.clear();
    expandedCommits.clear();
    reviewFinished = false;
    note.value = '';
    toggleFeedback(false);
    writeMessage(reviewStatus, '');
    clearDocument();
    showContext();
    showDocumentPrompt();
    updateReview();
    // Reopen the remembered document beside the list, not after it: the pane
    // shows the file it left on as soon as it appears, instead of filling in
    // a moment later.
    const restore = saved?.file?.path && hasTarget() ? saved.file : null;
    if (restore) {
      if (restore.commit) expandedCommits.add(restore.commit);
      void openDocument(restore.path, {
        reload: true,
        asSource: Boolean(restore.source),
        change: restore.change || '',
        commit: restore.commit || '',
        restoring: true,
      });
    }
    void loadList();
    schedulePoll();
  }

  function setTarget(next) {
    if (destroyed) return;
    if (targetKey(target) === targetKey(next) && Boolean(target?.worktreeRemoved) === Boolean(next?.worktreeRemoved)) {
      const wasWorking = working(target);
      target = next;
      pendingTarget = null;
      showContext();
      updateEditorState();
      updateReview();
      if (wasWorking && !working(next)) refresh();
      else if (wasWorking !== working(next)) schedulePoll();
      return;
    }
    if (dirty() || saving || reviewing) {
      pendingTarget = { target: next };
      updateEditorState();
      return;
    }
    applyTarget(next);
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      if (mode === button.dataset.mode || !confirmLeave()) return;
      if (pendingTarget) applyPendingTarget();
      setMode(button.dataset.mode);
      // The chosen view is part of where the workspace left off.
      remember({ view: mode, path: '', change: '' });
      clearDocument();
      showDocumentPrompt();
      loadList();
    });
  }

  refreshButton.addEventListener('click', refresh);
  saveButton.addEventListener('click', saveFile);
  sourceButton.addEventListener('click', () => openDocument(location, { asSource: !source }));
  find('.workspace-reload').addEventListener('click', () => {
    if (confirmLeave()) openDocument(location, { reload: true, asSource: source });
  });
  find('.workspace-discard-edit').addEventListener('click', () => {
    if (confirmLeave()) applyPendingTarget();
  });
  requestChanges.addEventListener('click', () => toggleFeedback(feedback.hidden));
  find('.workspace-cancel-feedback').addEventListener('click', () => {
    toggleFeedback(false);
    requestChanges.focus();
  });
  feedback.addEventListener('submit', (event) => {
    event.preventDefault();
    reviewAction('feedback');
  });
  for (const button of reviewButtons.slice(1)) {
    button.addEventListener('click', () => reviewAction(button.dataset.review));
  }
  const beforeUnload = (event) => {
    if (!dirty() && !saving) return;
    event.preventDefault();
    event.returnValue = true;
  };
  const onVisible = () => {
    if (!document.hidden && !destroyed) void pollLive();
  };
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('focus', onVisible);
  document.addEventListener('visibilitychange', onVisible);
  applyTarget(initialTarget);

  return {
    setTarget,
    refresh,
    canClose: confirmLeave,
    destroy() {
      destroyed = true;
      clearTimeout(pollTimer);
      ++listRequest;
      ++viewRequest;
      editorSlot.querySelector('.diff-markers')?._cleanup?.();
      editor?.destroy();
      preview?.destroy();
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      root.remove();
    },
  };
}
