// The side-pane dock: views and chats docked to the right of the main view.
//
// pane-layout.js decides what is docked and how wide; this module draws it.
// A docked view (Agent runs) is the real page moved into a pane and moved back
// when the pane closes. A docked chat is a full chat of its own (chat-pane.js).
// A built pane (the Terminal) is drawn by its own module and exists only
// while docked.
//
// Panes sit beside the main view, or under it when the layout is stacked; in
// stacked mode they share one row whose height the user drags.

import { chatAlreadyShown, emptyLayout, openPane, insertPane, replacePane, closePane, resizeBoundary, equalizePanes, restoreLayout, renamePane, setOrientation, orientationOf, resizeDock, dockHeightOf, fitLayout, roomForPanes, minWorkspaceWidth, movePane, swapPanes, scalePaneWidths, MIN_MAIN_WIDTH, MIN_PANE_WIDTH, MIN_MAIN_HEIGHT } from './pane-layout.js';
import { createChatPane } from './chat-pane.js';

const VIEW_PANES = { home: 'Home', runs: 'Agent runs', sessions: 'Sessions', agents: 'Agent connections', tools: 'Tools & Skills', voice: 'Voice', feedback: 'Feedback', guide: 'Guide' };
const BUILT_PANES = { terminal: 'Terminal', changes: 'Workspace' };
const WIDTHS_KEY = 'il-pane-widths';
const SHARE_RESET_KEY = 'il-pane-share-reset';
const STORE_KEY = 'il-pane-layout';
const isKnown = kind => Object.hasOwn(VIEW_PANES, kind) || Object.hasOwn(BUILT_PANES, kind) || /^chat:.+/.test(kind);
const chatKind = threadId => `chat:${threadId}`;

// Flashes a panel's border once (see .is-flashing in v2.css) to show where
// something already is. A timer backs up animationend, which never comes
// while animations are paused, and children's bubbling animations are ignored.
export function flashPanel(el) {
  if (!el) return;
  clearTimeout(el._flashTimer);
  el.classList.remove('is-flashing');
  void el.offsetWidth;
  el.classList.add('is-flashing');
  const done = event => {
    if (event && (event.target !== el || !event.animationName.startsWith('panelFlash'))) return;
    clearTimeout(el._flashTimer);
    el.classList.remove('is-flashing');
    el.removeEventListener('animationend', done);
  };
  el.addEventListener('animationend', done);
  el._flashTimer = setTimeout(done, 1000);
}

export function wirePaneDock(deps) {
  const { state, store, navigate, esc, icon, describeThread, providerLabel, chatSurface, openChatInMain, refreshView, onLayoutChange, createTerminal, createWorkspace, toast } = deps;
  const dock = document.getElementById('pane-dock');
  const split = document.getElementById('main-split');
  const stack = split?.querySelector('.view-stack');
  if (!dock || !split || !stack) return null;

  let layout = restoreLayout(store.get(STORE_KEY, ''), isKnown);
  const panes = new Map();
  // How the panes fit the room right now (see fitLayout).
  let fit = { mode: 'none' };
  state.dockedViews = new Set();
  // A closed pane leaves the layout, but its last width stays here so opening
  // it again restores the size it had instead of an equal share.
  let widths = readWidths();

  function readWidths() {
    try {
      const data = JSON.parse(store.get(WIDTHS_KEY, '{}'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function save() {
    store.set(STORE_KEY, JSON.stringify(layout));
    for (const pane of layout.panes) widths[pane.kind] = pane.width;
    store.set(WIDTHS_KEY, JSON.stringify(widths));
  }

  function setLayout(next, autoSize = true) {
    const kept = new Set(next.panes.map(pane => pane.kind));
    for (const [kind, pane] of panes) {
      if (!kept.has(kind) && pane.built?.canClose?.() === false) return false;
    }
    layout = next;
    if (autoSize && orientationOf(layout) === 'side' && layout.panes.length) {
      // First open of a pane that has no remembered size: an equal share, so
      // the main view and the pane each take half of the room.
      layout = equalizePanes(layout, roomWidth(), gapOf());
    }
    render();
    return true;
  }

  function equalize() {
    if (!layout.panes.length || orientationOf(layout) !== 'side') return;
    layout = equalizePanes(layout, roomWidth(), gapOf());
    render();
  }

  // Open a pane at a width it had before instead of an equal share.
  function setLayoutAt(kind, width) {
    const next = openPane(layout, kind);
    const panes = next.panes.map(pane => (pane.kind === kind ? { ...pane, width } : pane));
    return setLayout({ ...next, panes }, false);
  }

  function rememberedWidth(kind) {
    const width = Math.round(Number(widths[kind]));
    return Number.isFinite(width) && width >= MIN_PANE_WIDTH ? width : 0;
  }

  function head(title) {
    return `<header class="dock-pane-head">
      <div class="dock-pane-title"><strong>${esc(title)}</strong><small></small></div>
      <div class="dock-pane-actions">
        <button type="button" class="icon-btn" data-dock-close title="Close pane" aria-label="Close pane">${icon('close')}</button>
      </div>
    </header>`;
  }

  function buildPane(kind) {
    const el = document.createElement('section');
    el.className = 'dock-pane';
    el.dataset.paneKind = kind;
    el.setAttribute('aria-label', 'Side pane');
    const pane = { el, kind };
    if (kind.startsWith('chat:')) {
      // The chat draws its own header, like the main chat's.
      el.classList.add('is-chat');
      el.innerHTML = '<div class="dock-resize" role="separator" aria-orientation="vertical" aria-label="Resize pane"></div>';
      pane.chat = createChatPane(el, {
        threadId: kind === 'chat:new' ? '' : kind.slice(5), surface: chatSurface, describeThread, providerLabel,
        // Another model started a new chat: the pane now shows that thread.
        onThread: (from, to) => retarget(pane, chatKind(from || 'new'), chatKind(to)),
      });
    } else if (Object.hasOwn(BUILT_PANES, kind)) {
      el.classList.add(`is-${kind}`);
      el.innerHTML = `<div class="dock-resize" role="separator" aria-orientation="vertical" aria-label="Resize pane"></div>
        ${head(BUILT_PANES[kind])}<div class="dock-pane-body"></div>`;
      const subtitle = el.querySelector('.dock-pane-title small');
      const build = kind === 'changes' ? createWorkspace : createTerminal;
      pane.built = build?.(el.querySelector('.dock-pane-body'), el.querySelector('.dock-pane-actions'), {
        onTitle: text => { subtitle.textContent = text; subtitle.title = text; },
      });
    } else {
      el.innerHTML = `<div class="dock-resize" role="separator" aria-orientation="vertical" aria-label="Resize pane"></div>
        ${head(VIEW_PANES[kind])}<div class="dock-pane-body"></div>`;
      const view = document.getElementById(`view-${kind}`);
      if (view) {
        el.querySelector('.dock-pane-body').append(view);
        view.hidden = false;
        pane.view = view;
        // A view's own controls (filters, New run) join the pane's title row,
        // so a docked view spends one row on its header instead of several.
        const actions = view.querySelector('[data-dock-actions]');
        if (actions) {
          pane.actions = { el: actions, home: actions.parentElement, next: actions.nextSibling };
          el.querySelector('.dock-pane-actions').prepend(actions);
        }
      }
      // The main view would otherwise be left empty.
      if (state.currentView === kind) navigate('chat', { replace: true });
      queueMicrotask(() => refreshView?.(kind));
    }
    el.querySelector('[data-dock-close]').addEventListener('click', () => setLayout(closePane(layout, pane.kind)));
    el.querySelector('[data-dock-main]')?.addEventListener('click', () => {
      const threadId = pane.kind.slice(5);
      setLayout(closePane(layout, pane.kind));
      openChatInMain?.(threadId);
    });
    // The header is the handle for dragging the pane to another place.
    const handle = el.querySelector('.dock-pane-head, .dock-chat-head');
    if (handle) { handle.draggable = true; handle.dataset.paneHandle = ''; }
    el.addEventListener('pointerdown', () => { if (layout.focused !== pane.kind) { layout = { ...layout, focused: pane.kind }; markFocus(); save(); } });
    wireResize(pane);
    panes.set(kind, pane);
    return pane;
  }

  // The chat in the main view is not opened again beside it.
  function mainShows(kind) {
    const id = state.currentView === 'chat' ? state.chat?.threadId || state.selected : '';
    return chatAlreadyShown(kind, { panes: [] }, id);
  }

  function retarget(pane, from, to) {
    panes.delete(from);
    pane.kind = to;
    pane.el.dataset.paneKind = to;
    panes.set(to, pane);
    setLayout(renamePane(layout, from, to));
  }

  function removePane(pane) {
    pane.chat?.dispose();
    if (pane.built?.destroy) pane.built.destroy();
    else pane.built?.dispose();
    if (pane.actions) pane.actions.home.insertBefore(pane.actions.el, pane.actions.next);
    if (pane.view) {
      stack.append(pane.view);
      pane.view.hidden = state.currentView !== pane.kind;
    }
    pane.el.remove();
    panes.delete(pane.kind);
  }

  function markFocus() {
    for (const pane of panes.values()) pane.el.classList.toggle('is-focused', pane.kind === layout.focused);
  }

  // The room the window gives the split: its parent's box, not the split's
  // own, which its minimum widths could stretch past the window.
  const host = () => split.parentElement || split;
  function roomWidth() { return host().clientWidth; }
  function roomHeight() {
    const parent = host();
    if (parent === split) return split.clientHeight;
    let other = 0;
    for (const child of parent.children) if (child !== split && child.offsetParent !== null) other += child.offsetHeight;
    return parent.clientHeight - other;
  }

  function gapOf() { return parseFloat(getComputedStyle(split).gap) || 0; }

  function measureFit() {
    return fitLayout({ orientation: orientationOf(layout), count: layout.panes.length, width: roomWidth(), height: roomHeight(), gap: gapOf() });
  }

  function render() {
    for (const pane of [...panes.values()]) if (!layout.panes.some(p => p.kind === pane.kind)) removePane(pane);
    fit = measureFit();
    const stacked = fit.mode === 'stacked';
    const count = layout.panes.length;
    split.classList.toggle('is-stacked', stacked);
    split.dataset.paneCount = String(count);
    if (fit.squeeze) split.dataset.fit = 'squeeze';
    else delete split.dataset.fit;
    if (stacked && count >= 2) {
      split.style.setProperty('--stack-col-left', Number.isFinite(layout.gridColWidth) ? `${layout.gridColWidth}px` : '');
      split.style.setProperty('--stack-top-height', Number.isFinite(layout.gridTopHeight) ? `${layout.gridTopHeight}px` : '');
      split.style.setProperty('--stack-middle-height', Number.isFinite(layout.gridMiddleHeight) ? `${layout.gridMiddleHeight}px` : '');
      split.style.setProperty('--stack-lower-height', Number.isFinite(layout.dockHeight) ? `${layout.dockHeight}px` : '');
    } else {
      for (const name of ['--stack-col-left', '--stack-top-height', '--stack-middle-height', '--stack-lower-height']) split.style.removeProperty(name);
    }
    // A stacked row never leaves the main view less than its minimum height.
    const gap = gapOf();
    const roomBelow = roomHeight() - MIN_MAIN_HEIGHT - gap;
    dock.style.height = stacked && count === 1 ? `${Math.max(fit.squeeze ? 0 : 200, Math.min(dockHeightOf(layout), roomBelow))}px` : '';
    // Side by side, saved widths that no longer fit are shared out again.
    if (fit.mode === 'side' && !fit.squeeze) {
      const used = layout.panes.reduce((sum, p) => sum + p.width + gap, 0);
      if (used + MIN_MAIN_WIDTH > roomWidth()) layout = equalizePanes(layout, roomWidth(), gap);
    }
    layout.panes.forEach((entry, index) => {
      const pane = panes.get(entry.kind) || buildPane(entry.kind);
      // Stacked panes share their row; squeezed panes share the width.
      pane.el.style.width = fit.mode === 'side' && !fit.squeeze ? `${entry.width}px` : '';
      const gridAxis = !stacked ? 'x'
        : count === 2 ? (index === 0 ? 'x' : 'y')
        : count === 3 ? (index === 1 ? 'y' : 'x')
        : count >= 4 ? (index % 2 === 0 ? 'y' : 'x') : 'y';
      pane.el.dataset.resizeAxis = gridAxis;
      pane.el.querySelector('.dock-resize')?.setAttribute('aria-orientation', gridAxis === 'y' ? 'horizontal' : 'vertical');
      // Move a pane only when it is out of place, so scroll and typing survive.
      if (dock.children[index] !== pane.el) dock.insertBefore(pane.el, dock.children[index] || null);
    });
    markFocus();
    dock.hidden = count === 0;
    split.classList.toggle('has-panes', count > 0);
    state.dockedViews = new Set(layout.panes.map(p => p.kind).filter(kind => Object.hasOwn(VIEW_PANES, kind)));
    save();
    onLayoutChange?.(layout);
  }

  // A new pane opens only when every panel keeps its minimum size.
  function hasRoomFor(kind) {
    if (layout.panes.some(pane => pane.kind === kind)) return true;
    // A docked browser gives way (it narrows or floats), so its column counts as room.
    const browser = document.getElementById('browser-sidebar');
    const docked = browser && !browser.hidden && getComputedStyle(browser).position !== 'fixed';
    const browserRoom = docked ? browser.getBoundingClientRect().width / (parseFloat(document.body.style.zoom) || 1) : 0;
    if (roomForPanes(layout.panes.length + 1, roomWidth() + browserRoom, roomHeight(), gapOf())) return true;
    toast?.('No room for another pane. Close one, or the browser, or widen the window.');
    return false;
  }

  function wireResize(pane) {
    const handle = pane.el.querySelector('.dock-resize');
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      try { handle.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
      const zoom = parseFloat(document.body.style.zoom) || 1;
      const startX = event.clientX / zoom;
      const startY = event.clientY / zoom;
      const startLayout = layout;
      const startHeight = dock.offsetHeight;
      const stacked = fit.mode === 'stacked';
      const grid = stacked && [2, 3, 4].includes(startLayout.panes.length);
      const gridAxis = pane.el.dataset.resizeAxis;
      const startColumn = (startLayout.panes.length >= 4 ? panes.get(startLayout.panes[0].kind)?.el : stack)?.offsetWidth || stack.offsetWidth;
      const startTop = stack.offsetHeight;
      const startMiddle = panes.get(startLayout.panes[0].kind)?.el.offsetHeight || 0;
      const gridGap = parseFloat(getComputedStyle(split).gap) || 0;
      const gap = parseFloat(getComputedStyle(split).gap) || 0;
      const available = roomWidth() - gap * startLayout.panes.length;
      const equal = stacked ? null : equalizePanes(startLayout, roomWidth(), gap);
      const equalWidth = equal?.panes.find(p => p.kind === pane.kind)?.width;
      const guideX = equal && (() => {
        const index = startLayout.panes.findIndex(p => p.kind === pane.kind);
        return available - equal.panes.reduce((sum, p) => sum + p.width, 0)
          + equal.panes.slice(0, index).reduce((sum, p) => sum + p.width + gap, 0);
      })();
      let pending = null;
      let frame = 0;
      let lastDelta = 0;
      let snapReady = false;
      document.body.classList.add('is-pane-resizing');
      document.body.classList.toggle('is-pane-resizing-y', stacked && gridAxis === 'y');
      const applyMove = () => {
        frame = 0;
        if (!pending) return;
        const { x, y } = pending;
        if (grid) {
          if (gridAxis === 'x') {
            const width = Math.round(Math.max(MIN_MAIN_WIDTH, Math.min(roomWidth() - gridGap - MIN_PANE_WIDTH, startColumn + x / zoom - startX)));
            layout = { ...startLayout, gridColWidth: width };
            split.style.setProperty('--stack-col-left', `${width}px`);
          } else if (startLayout.panes.length === 2) {
            const top = Math.round(Math.max(200, Math.min(roomHeight() - gridGap - 200, startMiddle + y / zoom - startY)));
            layout = { ...startLayout, gridTopHeight: top };
            split.style.setProperty('--stack-top-height', `${top}px`);
          } else if (startLayout.panes.length === 3) {
            const top = Math.round(Math.max(240, Math.min(roomHeight() - gridGap - 200, startTop + y / zoom - startY)));
            const lower = roomHeight() - gridGap - top;
            layout = { ...startLayout, dockHeight: lower };
            split.style.setProperty('--stack-lower-height', `${lower}px`);
          } else if (startLayout.panes.findIndex(p => p.kind === pane.kind) < 2) {
            const change = Math.max(240 - startTop, Math.min(y / zoom - startY, startMiddle - 200));
            layout = { ...startLayout, gridTopHeight: Math.round(startTop + change), gridMiddleHeight: Math.round(startMiddle - change) };
            split.style.setProperty('--stack-top-height', `${layout.gridTopHeight}px`);
            split.style.setProperty('--stack-middle-height', `${layout.gridMiddleHeight}px`);
          } else {
            const bottom = roomHeight() - gridGap * 2 - startTop - startMiddle;
            const change = Math.max(200 - startMiddle, Math.min(y / zoom - startY, bottom - 200));
            layout = { ...startLayout, gridTopHeight: startTop, gridMiddleHeight: Math.round(startMiddle + change) };
            split.style.setProperty('--stack-top-height', `${layout.gridTopHeight}px`);
            split.style.setProperty('--stack-middle-height', `${layout.gridMiddleHeight}px`);
          }
          return;
        }
        if (stacked) {
          layout = resizeDock(startLayout, startHeight + (startY - y / zoom), roomHeight());
          dock.style.height = `${dockHeightOf(layout)}px`;
          return;
        }
        lastDelta = x / zoom - startX;
        layout = resizeBoundary(startLayout, pane.kind, lastDelta, available);
        const resized = layout.panes.find(p => p.kind === pane.kind)?.width;
        snapReady = Math.abs(lastDelta) > 20 && Math.abs(resized - equalWidth) <= 12;
        split.classList.toggle('is-snap-ready', snapReady);
        split.style.setProperty('--snap-guide-x', `${guideX}px`);
        for (const entry of layout.panes) panes.get(entry.kind).el.style.width = `${entry.width}px`;
      };
      const onMove = move => {
        if (move.pointerId !== event.pointerId) return;
        pending = { x: move.clientX, y: move.clientY };
        if (!frame) frame = requestAnimationFrame(applyMove);
      };
      const onUp = up => {
        if (up.pointerId !== event.pointerId) return;
        pending = { x: up.clientX, y: up.clientY };
        if (frame) cancelAnimationFrame(frame);
        applyMove();
        if (!stacked && snapReady) {
          layout = equal;
          for (const entry of layout.panes) panes.get(entry.kind).el.style.width = `${entry.width}px`;
          split.classList.add('did-snap');
          setTimeout(() => split.classList.remove('did-snap'), 220);
        }
        split.classList.remove('is-snap-ready');
        document.body.classList.remove('is-pane-resizing', 'is-pane-resizing-y');
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        try { handle.releasePointerCapture?.(event.pointerId); } catch { /* capture already lost */ }
        save();
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
  }

  // Widths saved before panes kept their share across zoom could be left
  // squeezed (a 90% zoom shrank a half split). Reset those once to half.
  if (store.get(SHARE_RESET_KEY, '') !== '1') {
    widths = {};
    store.set(WIDTHS_KEY, '{}');
    store.set(SHARE_RESET_KEY, '1');
    if (layout.panes.length && orientationOf(layout) === 'side') {
      layout = equalizePanes(layout, roomWidth(), gapOf());
      save();
    }
  }
  render();
  // The room changes with the window, the app zoom, the sidebar and the
  // browser: fit the panes again whenever the split's own size changes.
  let observed = `${roomWidth()}x${roomHeight()}`;
  let observedWidth = roomWidth();
  const refit = () => {
    if (!layout.panes.length || document.body.classList.contains('is-pane-resizing')) return;
    const size = `${roomWidth()}x${roomHeight()}`;
    const next = measureFit();
    if (size === observed && next.mode === fit.mode && Boolean(next.squeeze) === Boolean(fit.squeeze)) return;
    // Panes keep their share of the room, so zooming or resizing the window
    // never turns a half split into a narrow strip.
    if (orientationOf(layout) === 'side') {
      const scaled = scalePaneWidths(layout, observedWidth, roomWidth());
      if (scaled !== layout) {
        layout = scaled;
        save();
      }
    }
    observed = size;
    observedWidth = roomWidth();
    render();
  };
  window.addEventListener('resize', refit);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => requestAnimationFrame(refit)).observe(split.parentElement || split);
  // The sidebar and browser columns ease open: fit again once they settle.
  split.closest('.app-body')?.addEventListener('transitionend', event => {
    if (event.target === event.currentTarget) refit();
  });

  // A pane asked for again flashes its border to show where it already is.
  function flash(kind) {
    const el = panes.get(kind)?.el;
    if (el) flashPanel(el);
    return Boolean(el);
  }
  const isOpen = kind => layout.panes.some(pane => pane.kind === kind);

  return {
    isDocked: isOpen,
    flash,
    // The pane's title carries the working glyph while what it shows works.
    setWorking(kind, on) {
      const pane = panes.get(kind);
      const title = pane?.el.querySelector('.dock-pane-title strong, [data-dock-title]');
      if (!title) return;
      pane.el.classList.toggle('is-working', on);
      const mark = title.querySelector(':scope > .work-mark');
      if (on && !mark) title.insertAdjacentHTML('afterbegin', '<span class="work-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>');
      if (!on && mark) mark.remove();
    },
    openPanes: () => layout.panes.map(({ kind }) => ({
      kind,
      title: VIEW_PANES[kind] || BUILT_PANES[kind] || panes.get(kind)?.chat?.title || 'Chat',
    })),
    open(kind) {
      if (isOpen(kind)) { this.focus(kind); return; }
      if (!isKnown(kind) || !hasRoomFor(kind)) return;
      const width = rememberedWidth(kind);
      if (width) setLayoutAt(kind, width);
      else setLayout(openPane(layout, kind));
      panes.get(kind)?.built?.focus?.();
    },
    // Open a pane without taking the keyboard: used when a run's first edit
    // asks for the Workspace while the person is typing somewhere else.
    ensure(kind) {
      if (!isKnown(kind) || !hasRoomFor(kind)) return false;
      if (!isOpen(kind)) {
        const width = rememberedWidth(kind);
        if (width) setLayoutAt(kind, width);
        else setLayout(openPane(layout, kind));
      }
      return true;
    },
    insert(kind, index) {
      if (!isKnown(kind) || !hasRoomFor(kind) || mainShows(kind)) return;
      setLayout(insertPane(layout, kind, index));
    },
    // `swap`: the pane takes the main view's chat while the main view takes another (see rearrangePane).
    replace(oldKind, kind, swap = false) {
      if (!isKnown(kind) || (!swap && mainShows(kind))) return;
      return setLayout(replacePane(layout, oldKind, kind), false);
    },
    equalize,
    move(kind, index) { setLayout(movePane(layout, kind, index), false); },
    swap(a, b) { setLayout(swapPanes(layout, a, b), false); },
    // Open the pane, or close it if it is open: the split menu's toggles.
    toggle(kind) {
      if (layout.panes.some(pane => pane.kind === kind)) setLayout(closePane(layout, kind));
      else this.open(kind);
    },
    orientation: () => orientationOf(layout),
    setOrientation(orientation) { setLayout(setOrientation(layout, orientation)); },
    openChat(threadId) {
      if (threadId && isOpen(chatKind(threadId))) { this.focus(chatKind(threadId)); return; }
      if (!threadId || mainShows(chatKind(threadId)) || !hasRoomFor(chatKind(threadId))) return;
      setLayout(openPane(layout, chatKind(threadId)));
      panes.get(chatKind(threadId))?.chat?.focus();
    },
    focus(kind) {
      if (!layout.panes.some(pane => pane.kind === kind)) return;
      layout = { ...layout, focused: kind };
      markFocus();
      save();
      flash(kind);
    },
    // The narrowest the split may get with the panes now open.
    minWidth: () => minWorkspaceWidth(layout.panes.length, roomHeight(), gapOf()),
    refit: () => { if (layout.panes.length) render(); },
    close(kind) { return setLayout(closePane(layout, kind)); },
    activity(threadId, working) { panes.get(chatKind(threadId))?.chat?.activity(working); },
    updated(threadId) { panes.get(chatKind(threadId))?.chat?.updated(); },
    // The companion came online: load docked chats that could not load before.
    reconnect() { for (const pane of panes.values()) { pane.chat?.reconnect(); pane.built?.reconnect?.(); } },
    // The chat list or the providers loaded: redraw names, models and menus.
    refreshTitles() { for (const pane of panes.values()) pane.chat?.render(); },
    terminalUpdated(ids) { panes.get('terminal')?.built?.updated?.(ids); },
    syncTerminalChat() { panes.get('terminal')?.built?.syncChat?.(); },
    syncAgentCommands() { panes.get('terminal')?.built?.syncAgentCommands?.(); },
    syncWorkspace(target) { panes.get('changes')?.built?.setTarget(target); },
    // The main view shows this chat: a pane showing it too is closed, so a chat is never on screen twice.
    dropChatPane(threadId) { return threadId && isOpen(chatKind(threadId)) ? setLayout(closePane(layout, chatKind(threadId))) : false; },
    dockedChatIds: () => layout.panes.filter(pane => pane.kind.startsWith('chat:')).map(pane => pane.kind.slice(5)),
    // Close every pane; the chosen orientation stays for next time.
    reset() { setLayout(setOrientation(emptyLayout(), orientationOf(layout))); },
  };
}
