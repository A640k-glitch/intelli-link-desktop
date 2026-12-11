// Side panes: views docked to the right of the main view so several can be
// used at once (a chat beside Agent runs, Sessions or the browser).
//
// A layout is plain data, so it can be saved and restored: the docked panes in
// order, each with its width in CSS pixels, and which pane has focus. Every
// function returns a new layout and never changes the one it is given.

const DEFAULT_WIDTH = 420;
export const MAX_PANES = 4;

export function emptyLayout() {
  return { panes: [], focused: '' };
}

export function openPane(layout, kind) {
  return insertPane(layout, kind, layout.panes.length);
}

export function insertPane(layout, kind, index) {
  if (layout.panes.some((pane) => pane.kind === kind)) return { ...layout, focused: kind };
  if (layout.panes.length >= MAX_PANES) return layout;
  const panes = [...layout.panes];
  panes.splice(Math.max(0, Math.min(panes.length, index)), 0, { kind, width: DEFAULT_WIDTH });
  return { ...layout, panes, focused: kind };
}

export function replacePane(layout, oldKind, kind) {
  const index = layout.panes.findIndex((pane) => pane.kind === oldKind);
  if (index < 0) return layout;
  if (layout.panes.some((pane) => pane.kind === kind)) return { ...layout, focused: kind };
  return { ...layout, panes: layout.panes.map((pane, i) => (i === index ? { ...pane, kind } : pane)), focused: kind };
}

export const MIN_PANE_WIDTH = 360;
export const MIN_MAIN_WIDTH = 360;

export function closePane(layout, kind) {
  const index = layout.panes.findIndex((pane) => pane.kind === kind);
  if (index === -1) return layout;
  const panes = layout.panes.filter((_, i) => i !== index);
  if (layout.focused !== kind) return { ...layout, panes };
  const neighbour = panes[index] || panes[index - 1];
  return { ...layout, panes, focused: neighbour?.kind || '' };
}

// A pane that now shows something else (a docked chat that started a new
// thread) keeps its place, width and focus.
export function renamePane(layout, from, to) {
  if (!layout.panes.some((pane) => pane.kind === from)) return layout;
  return {
    ...layout,
    panes: layout.panes.map((pane) => (pane.kind === from ? { ...pane, kind: to } : pane)),
    focused: layout.focused === from ? to : layout.focused,
  };
}

// available: the width shared by the main view and every pane.
export function resizePane(layout, kind, width, available) {
  const others = layout.panes.reduce((sum, pane) => sum + (pane.kind === kind ? 0 : pane.width), 0);
  const widest = Math.max(MIN_PANE_WIDTH, available - MIN_MAIN_WIDTH - others);
  const next = Math.round(Math.min(widest, Math.max(MIN_PANE_WIDTH, width)));
  return { ...layout, panes: layout.panes.map((pane) => (pane.kind === kind ? { ...pane, width: next } : pane)) };
}

// A gutter changes the widths of the two panels it separates. The main view
// is panel zero; its width is whatever remains after the docked panes.
export function resizeBoundary(layout, rightKind, delta, available) {
  const index = layout.panes.findIndex((pane) => pane.kind === rightKind);
  if (index < 0) return layout;
  const panes = layout.panes.map((pane) => ({ ...pane }));
  const leftWidth = index === 0 ? available - panes.reduce((sum, pane) => sum + pane.width, 0) : panes[index - 1].width;
  const rightWidth = panes[index].width;
  const leftMin = index === 0 ? MIN_MAIN_WIDTH : MIN_PANE_WIDTH;
  const change = Math.max(leftMin - leftWidth, Math.min(delta, rightWidth - MIN_PANE_WIDTH));
  if (index > 0) panes[index - 1].width = Math.round(leftWidth + change);
  panes[index].width = Math.round(rightWidth - change);
  return { ...layout, panes };
}

export function equalizePanes(layout, available, gap = 0) {
  if (!layout.panes.length) return layout;
  const width = (available - gap * layout.panes.length) / (layout.panes.length + 1);
  const main = Math.max(MIN_MAIN_WIDTH, width);
  const paneWidth = Math.max(
    MIN_PANE_WIDTH,
    Math.floor((available - gap * layout.panes.length - main) / layout.panes.length),
  );
  return { ...layout, panes: layout.panes.map((pane) => ({ ...pane, width: paneWidth })) };
}

// The room grew or shrank (window, app zoom, sidebar): keep each side pane at
// the same share of it, so a half-and-half split stays half-and-half.
export function scalePaneWidths(layout, from, to) {
  if (!layout.panes.length || !(from > 0) || !(to > 0) || from === to) return layout;
  return { ...layout, panes: layout.panes.map((pane) => ({ ...pane, width: Math.floor((pane.width * to) / from) })) };
}

// kinds: the views that can be docked, as a list or a test function.
export function restoreLayout(saved, kinds) {
  const isKnown = typeof kinds === 'function' ? kinds : (kind) => kinds.includes(kind);
  let data;
  try {
    data = JSON.parse(saved);
  } catch {
    return emptyLayout();
  }
  const panes = [];
  for (const pane of Array.isArray(data?.panes) ? data.panes : []) {
    if (panes.length >= MAX_PANES) break;
    if (typeof pane?.kind !== 'string' || !isKnown(pane.kind) || panes.some((p) => p.kind === pane.kind)) continue;
    const width = Number.isFinite(pane.width) && pane.width >= MIN_PANE_WIDTH ? Math.round(pane.width) : DEFAULT_WIDTH;
    panes.push({ kind: pane.kind, width });
  }
  const focused = panes.some((pane) => pane.kind === data?.focused) ? data.focused : panes[0]?.kind || '';
  let layout = { panes, focused };
  if (data?.orientation === 'stacked') layout = setOrientation(layout, 'stacked');
  if (Number.isFinite(data?.dockHeight) && data.dockHeight >= MIN_DOCK_HEIGHT)
    layout = { ...layout, dockHeight: Math.round(data.dockHeight) };
  for (const key of ['gridColWidth', 'gridTopHeight', 'gridMiddleHeight']) {
    if (Number.isFinite(data?.[key]) && data[key] >= 200) layout = { ...layout, [key]: Math.round(data[key]) };
  }
  return layout;
}

// Orientation: 'side' (panes to the right of the main view, the default) or
// 'stacked' (panes in one row under it, sharing dockHeight). The default is
// left out of the data so a plain layout stays { panes, focused }.
export const ORIENTATIONS = ['side', 'stacked'];
const DEFAULT_DOCK_HEIGHT = 320;
export const MIN_DOCK_HEIGHT = 200;
export const MIN_MAIN_HEIGHT = 240;

export function orientationOf(layout) {
  return layout.orientation === 'stacked' ? 'stacked' : 'side';
}

export function setOrientation(layout, orientation) {
  if (!ORIENTATIONS.includes(orientation)) return layout;
  const { orientation: _drop, ...rest } = layout;
  return orientation === 'side' ? rest : { ...rest, orientation };
}

export function dockHeightOf(layout) {
  return Number.isFinite(layout.dockHeight) ? layout.dockHeight : DEFAULT_DOCK_HEIGHT;
}

// available: the height shared by the main view and the stacked panes.
export function resizeDock(layout, height, available) {
  const tallest = Math.max(MIN_DOCK_HEIGHT, available - MIN_MAIN_HEIGHT);
  return { ...layout, dockHeight: Math.round(Math.min(tallest, Math.max(MIN_DOCK_HEIGHT, height))) };
}

// Fitting: the panes never push the workspace wider or taller than the
// window, and every panel stays on screen. With room for every panel at its
// minimum size, the chosen orientation shows; if only the other orientation
// has room, that one shows (the chosen one comes back when there is room).
// With room for neither, the chosen orientation shares what there is.
export const SPLIT_GAP = 8;
const STACK_TOP = MIN_MAIN_HEIGHT;
const STACK_ROW = MIN_DOCK_HEIGHT;

function fitsAll(orientation, count, width, height, gap) {
  if (orientation === 'side') return width >= MIN_MAIN_WIDTH + count * (MIN_PANE_WIDTH + gap) && height >= STACK_ROW;
  const twoCols = 2 * MIN_PANE_WIDTH + gap;
  if (count === 1) return width >= MIN_MAIN_WIDTH && height >= STACK_TOP + STACK_ROW + gap;
  if (count === 2) return width >= twoCols && height >= 2 * STACK_ROW + gap;
  if (count === 3) return width >= twoCols && height >= STACK_TOP + STACK_ROW + gap;
  return width >= twoCols && height >= STACK_TOP + 2 * STACK_ROW + 2 * gap;
}

export function fitLayout({ orientation, count, width, height, gap = SPLIT_GAP }) {
  if (!count) return { mode: 'none' };
  const preferred = orientation === 'stacked' ? 'stacked' : 'side';
  const other = preferred === 'side' ? 'stacked' : 'side';
  if (fitsAll(preferred, count, width, height, gap)) return { mode: preferred };
  if (fitsAll(other, count, width, height, gap)) return { mode: other };
  // Too narrow for side by side: the grid halves the width instead of
  // cutting it into slivers, and the rows share the height.
  const sideWidth = MIN_MAIN_WIDTH + count * (MIN_PANE_WIDTH + gap);
  return { mode: width < sideWidth ? 'stacked' : 'side', squeeze: true };
}

// A pane may open only when every panel will still have its minimum size.
export function roomForPanes(count, width, height, gap = SPLIT_GAP) {
  return fitsAll('side', count, width, height, gap) || fitsAll('stacked', count, width, height, gap);
}

// The narrowest the split can be with `count` panes at this height while
// every panel keeps its minimum size (side by side or stacked, whichever is
// narrower). The browser column gives up room down to this.
export function minWorkspaceWidth(count, height, gap = SPLIT_GAP) {
  if (!count) return MIN_MAIN_WIDTH;
  const side = MIN_MAIN_WIDTH + count * (MIN_PANE_WIDTH + gap);
  const stacked = count === 1 ? MIN_MAIN_WIDTH : 2 * MIN_PANE_WIDTH + gap;
  const options = [];
  if (fitsAll('side', count, side, height, gap)) options.push(side);
  if (fitsAll('stacked', count, stacked, height, gap)) options.push(stacked);
  return options.length ? Math.min(...options) : side;
}

// Rearranging: a pane dragged to another place in the dock.
export function movePane(layout, kind, index) {
  const from = layout.panes.findIndex((pane) => pane.kind === kind);
  if (from < 0) return layout;
  const panes = layout.panes.filter((_, i) => i !== from);
  panes.splice(Math.max(0, Math.min(panes.length, index)), 0, layout.panes[from]);
  return { ...layout, panes, focused: kind };
}

export function swapPanes(layout, a, b) {
  const i = layout.panes.findIndex((pane) => pane.kind === a);
  const j = layout.panes.findIndex((pane) => pane.kind === b);
  if (i < 0 || j < 0 || i === j) return layout;
  const panes = [...layout.panes];
  [panes[i], panes[j]] = [panes[j], panes[i]];
  return { ...layout, panes, focused: a };
}

// One chat is shown once: a chat already open in the main view or in a pane cannot be opened a second time.
// To continue it with another provider, fork it: the fork is a different chat.
export function chatAlreadyShown(kind, layout, mainThreadId) {
  if (!/^chat:.+/.test(kind) || kind === 'chat:new') return false;
  return kind === `chat:${mainThreadId}` || layout.panes.some((pane) => pane.kind === kind);
}
