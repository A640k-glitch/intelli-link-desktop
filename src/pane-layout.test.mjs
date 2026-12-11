import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closePane,
  dockHeightOf,
  emptyLayout,
  openPane,
  orientationOf,
  renamePane,
  resizeDock,
  resizePane,
  restoreLayout,
  setOrientation,
} from './pane-layout.js';

test('opening a view in a side pane docks it next to the main view and focuses it', () => {
  const layout = openPane(emptyLayout(), 'runs');
  assert.deepEqual(layout, { panes: [{ kind: 'runs', width: 420 }], focused: 'runs' });
});

test('opening a view that is already docked focuses it instead of docking a second copy', () => {
  const layout = openPane(openPane(openPane(emptyLayout(), 'runs'), 'browser'), 'runs');
  assert.deepEqual(
    layout.panes.map((pane) => pane.kind),
    ['runs', 'browser'],
  );
  assert.equal(layout.focused, 'runs');
});

const three = () => ['runs', 'sessions', 'browser'].reduce(openPane, emptyLayout());

test('closing the focused pane hands focus to the pane beside it; closing the last leaves the main view alone', () => {
  const afterMiddle = closePane(openPane(three(), 'sessions'), 'sessions');
  assert.deepEqual(
    afterMiddle.panes.map((pane) => pane.kind),
    ['runs', 'browser'],
  );
  assert.equal(afterMiddle.focused, 'browser');
  assert.deepEqual(closePane(closePane(afterMiddle, 'runs'), 'browser'), { panes: [], focused: '' });
});

test('a pane can be dragged wider or narrower, but never below 360px or so wide the main view drops under 360px', () => {
  const layout = openPane(openPane(emptyLayout(), 'runs'), 'browser'); // 420 + 420
  assert.equal(resizePane(layout, 'runs', 600, 1600).panes[0].width, 600);
  assert.equal(resizePane(layout, 'runs', 120, 1600).panes[0].width, 360);
  // 1600 available: main keeps 360, browser keeps 420, so runs can grow to 820.
  assert.equal(resizePane(layout, 'runs', 2000, 1600).panes[0].width, 820);
});

test('a saved layout is restored, dropping views that no longer exist, duplicates and broken widths', () => {
  const saved = JSON.stringify({
    panes: [
      { kind: 'runs', width: 500 },
      { kind: 'gone', width: 300 },
      { kind: 'runs', width: 300 },
      { kind: 'browser', width: 'wide' },
    ],
    focused: 'gone',
  });
  assert.deepEqual(restoreLayout(saved, ['runs', 'sessions', 'browser']), {
    panes: [
      { kind: 'runs', width: 500 },
      { kind: 'browser', width: 420 },
    ],
    focused: 'runs',
  });
  assert.deepEqual(restoreLayout('not json', ['runs']), { panes: [], focused: '' });
});

test('a workspace holds at most five views including the main page', () => {
  const kinds = ['runs', 'sessions', 'agents', 'tools', 'voice'];
  const layout = kinds.reduce((current, kind) => openPane(current, kind), emptyLayout());
  assert.deepEqual(
    layout.panes.map((pane) => pane.kind),
    kinds.slice(0, 4),
  );
  assert.deepEqual(
    restoreLayout(JSON.stringify({ panes: kinds.map((kind) => ({ kind, width: 420 })) }), kinds).panes.map(
      (pane) => pane.kind,
    ),
    kinds.slice(0, 4),
  );
});

test('side chats restore by thread, so each open chat comes back in its own pane', () => {
  const saved = JSON.stringify({
    panes: [
      { kind: 'chat:t-1', width: 460 },
      { kind: 'chat:t-2', width: 400 },
      { kind: 'chat:', width: 400 },
    ],
  });
  const isKnown = (kind) => ['runs', 'sessions'].includes(kind) || /^chat:.+/.test(kind);
  assert.deepEqual(
    restoreLayout(saved, isKnown).panes.map((pane) => pane.kind),
    ['chat:t-1', 'chat:t-2'],
  );
});

test('a docked chat that moves to a new thread keeps its place, width and focus', () => {
  const layout = {
    panes: [
      { kind: 'runs', width: 400 },
      { kind: 'chat:old', width: 520 },
    ],
    focused: 'chat:old',
  };
  assert.deepEqual(renamePane(layout, 'chat:old', 'chat:new'), {
    panes: [
      { kind: 'runs', width: 400 },
      { kind: 'chat:new', width: 520 },
    ],
    focused: 'chat:new',
  });
  assert.equal(renamePane(layout, 'chat:missing', 'chat:new'), layout);
});

test('panes sit beside the main view by default; stacked puts them under it and survives a restore', () => {
  assert.equal(orientationOf(emptyLayout()), 'side');
  const stacked = setOrientation(openPane(emptyLayout(), 'runs'), 'stacked');
  assert.equal(orientationOf(stacked), 'stacked');
  assert.equal(orientationOf(setOrientation(stacked, 'side')), 'side');
  assert.equal(setOrientation(stacked, 'diagonal'), stacked);
  // Closing, opening and renaming panes keep the orientation.
  const changed = renamePane(closePane(openPane(stacked, 'chat:a'), 'runs'), 'chat:a', 'chat:b');
  assert.equal(orientationOf(changed), 'stacked');
  assert.equal(orientationOf(restoreLayout(JSON.stringify(changed), (kind) => kind.startsWith('chat:'))), 'stacked');
  assert.equal(orientationOf(restoreLayout(JSON.stringify({ panes: [], orientation: 'upside' }), [])), 'side');
});

test('in stacked mode the panes share one height, never under 200px or so tall the main view drops under 240px', () => {
  const layout = setOrientation(openPane(emptyLayout(), 'runs'), 'stacked');
  assert.equal(dockHeightOf(layout), 320);
  assert.equal(dockHeightOf(resizeDock(layout, 400, 900)), 400);
  assert.equal(dockHeightOf(resizeDock(layout, 50, 900)), 200);
  assert.equal(dockHeightOf(resizeDock(layout, 2000, 900)), 660);
  const restored = restoreLayout(JSON.stringify(resizeDock(layout, 410.6, 900)), ['runs']);
  assert.equal(dockHeightOf(restored), 411);
  assert.equal(dockHeightOf(restoreLayout(JSON.stringify({ panes: [], dockHeight: -5 }), [])), 320);
});

// ---- Fitting the panes into the room the window gives them ----
import { fitLayout, roomForPanes } from './pane-layout.js';

test('side by side shows while every panel keeps 360px', () => {
  assert.deepEqual(fitLayout({ orientation: 'side', count: 2, width: 1096, height: 700 }), { mode: 'side' });
  assert.deepEqual(fitLayout({ orientation: 'side', count: 4, width: 1840, height: 700 }), { mode: 'side' });
});

test('without room side by side, the stacked layout shows every panel instead', () => {
  assert.deepEqual(fitLayout({ orientation: 'side', count: 2, width: 900, height: 700 }), { mode: 'stacked' });
  assert.deepEqual(fitLayout({ orientation: 'stacked', count: 3, width: 1500, height: 420 }), { mode: 'side' });
});

test('stacked keeps its grid while every cell has room', () => {
  assert.deepEqual(fitLayout({ orientation: 'stacked', count: 4, width: 800, height: 700 }), { mode: 'stacked' });
});

test('with room for neither, panels share the room in the grid, so none becomes a sliver', () => {
  assert.deepEqual(fitLayout({ orientation: 'side', count: 4, width: 700, height: 500 }), {
    mode: 'stacked',
    squeeze: true,
  });
  assert.deepEqual(fitLayout({ orientation: 'side', count: 2, width: 716, height: 850 }), {
    mode: 'stacked',
    squeeze: true,
  });
});

test('wide enough side by side but too short: side by side shares the height', () => {
  assert.deepEqual(fitLayout({ orientation: 'side', count: 2, width: 1200, height: 150 }), {
    mode: 'side',
    squeeze: true,
  });
});

test('a new pane opens only if every panel keeps its minimum size', () => {
  assert.equal(roomForPanes(2, 1096, 500), true);
  assert.equal(roomForPanes(2, 900, 700), true);
  assert.equal(roomForPanes(4, 900, 500), false);
});

test('no panes needs no fitting', () => {
  assert.deepEqual(fitLayout({ orientation: 'side', count: 0, width: 300, height: 300 }), { mode: 'none' });
});

import { movePane, swapPanes } from './pane-layout.js';

const four = () => ['a', 'b', 'c'].reduce(openPane, emptyLayout());

test('a pane can be moved to another place in the row and keeps its width', () => {
  const layout = movePane(four(), 'a', 2);
  assert.deepEqual(
    layout.panes.map((p) => p.kind),
    ['b', 'c', 'a'],
  );
  assert.deepEqual(
    movePane(four(), 'c', 0).panes.map((p) => p.kind),
    ['c', 'a', 'b'],
  );
  assert.deepEqual(
    movePane(four(), 'zz', 0).panes.map((p) => p.kind),
    ['a', 'b', 'c'],
  );
});

test('two panes can swap places', () => {
  assert.deepEqual(
    swapPanes(four(), 'a', 'c').panes.map((p) => p.kind),
    ['c', 'b', 'a'],
  );
  assert.deepEqual(
    swapPanes(four(), 'a', 'a').panes.map((p) => p.kind),
    ['a', 'b', 'c'],
  );
});

import { minWorkspaceWidth } from './pane-layout.js';

test('the workspace needs the narrower of side by side and stacked', () => {
  assert.equal(minWorkspaceWidth(0, 800), 360);
  assert.equal(minWorkspaceWidth(2, 800), 728);
  assert.equal(minWorkspaceWidth(1, 300), 728);
  assert.equal(minWorkspaceWidth(1, 800), 360);
});

test('the narrowest workspace that keeps every panel at its minimum', () => {
  assert.equal(minWorkspaceWidth(0, 700), 360);
  assert.equal(minWorkspaceWidth(1, 700), 360);
  assert.equal(minWorkspaceWidth(2, 700), 728);
  // Too short to stack four: only side by side keeps the minimums.
  assert.equal(minWorkspaceWidth(4, 500), 360 + 4 * 368);
});

test('panes move and swap without losing any', () => {
  const layout = { panes: [{ kind: 'home' }, { kind: 'runs' }, { kind: 'sessions' }], focused: 'home' };
  assert.deepEqual(
    movePane(layout, 'home', 2).panes.map((p) => p.kind),
    ['runs', 'sessions', 'home'],
  );
  assert.deepEqual(
    swapPanes(layout, 'home', 'sessions').panes.map((p) => p.kind),
    ['sessions', 'runs', 'home'],
  );
  assert.equal(movePane(layout, 'missing', 0), layout);
  assert.equal(swapPanes(layout, 'home', 'home'), layout);
});

test('a zoom or window change keeps each side pane at the same share of the room', async () => {
  const { scalePaneWidths } = await import('./pane-layout.js');
  const half = { ...openPane(emptyLayout(), 'changes'), orientation: 'side' };
  half.panes = half.panes.map((pane) => ({ ...pane, width: 600 }));
  assert.equal(scalePaneWidths(half, 1200, 1333).panes[0].width, 666);
  assert.equal(scalePaneWidths(half, 1200, 1200), half);
  assert.equal(scalePaneWidths(half, 0, 900), half);
});

import { chatAlreadyShown } from './pane-layout.js';

test('a chat is not opened a second time in the main view or the split', () => {
  const layout = { panes: [{ kind: 'chat:b' }, { kind: 'runs' }] };
  assert.equal(chatAlreadyShown('chat:a', layout, 'a'), true);
  assert.equal(chatAlreadyShown('chat:b', layout, 'a'), true);
  assert.equal(chatAlreadyShown('chat:c', layout, 'a'), false);
  assert.equal(chatAlreadyShown('chat:new', layout, 'new'), false);
  assert.equal(chatAlreadyShown('runs', layout, 'a'), false);
});
