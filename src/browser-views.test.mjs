import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserViews } from './browser-views.js';

function recorder() {
  const calls = [];
  const invoke = async (command, args) => { calls.push([command, args]); };
  return { calls, invoke };
}

const rect = { left: 800, top: 90, width: 440, height: 600 };

test('showing a tab for the first time opens a native view at the pane, in window pixels', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1.25);
  assert.deepEqual(calls, [
    ['browser_view_open', { id: 'bt-1', url: 'https://github.com/', x: 1000, y: 112.5, width: 550, height: 750 }],
  ]);
});

test('switching tabs hides the old page and brings back an already-open one without reloading it', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  await views.show('bt-2', 'https://example.com/', rect, 1);
  calls.length = 0;
  await views.show('bt-1', 'https://github.com/', rect, 1);
  assert.deepEqual(calls, [
    ['browser_view_set_visible', { id: 'bt-2', visible: false }],
    ['browser_view_place', { id: 'bt-1', x: 800, y: 90, width: 440, height: 600 }],
    ['browser_view_set_visible', { id: 'bt-1', visible: true }],
  ]);
});

test('the visible page follows the pane as it resizes, and an unchanged pane sends nothing', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  calls.length = 0;
  await views.place({ ...rect, width: 600 }, 1);
  await views.place({ ...rect, width: 600 }, 1);
  assert.deepEqual(calls, [
    ['browser_view_place', { id: 'bt-1', x: 800, y: 90, width: 600, height: 600 }],
  ]);
});

test('hiding the pane hides the page; nothing is placed while it is hidden', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  calls.length = 0;
  await views.hide();
  await views.place({ ...rect, width: 600 }, 1);
  await views.hide();
  assert.deepEqual(calls, [
    ['browser_view_set_visible', { id: 'bt-1', visible: false }],
  ]);
});

test('typing a new address in an open tab navigates its page instead of opening another', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  calls.length = 0;
  await views.navigate('bt-1', 'https://example.com/');
  await views.reload('bt-1');
  await views.go('bt-1', -1);
  assert.deepEqual(calls, [
    ['browser_view_navigate', { id: 'bt-1', url: 'https://example.com/' }],
    ['browser_view_reload', { id: 'bt-1' }],
    ['browser_view_go', { id: 'bt-1', delta: -1 }],
  ]);
});

test('closing a tab destroys its page, so showing that tab again opens a fresh one', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  calls.length = 0;
  await views.close('bt-1');
  await views.place({ ...rect, width: 600 }, 1);
  await views.navigate('bt-1', 'https://example.com/');
  await views.show('bt-1', 'https://example.com/', rect, 1);
  assert.deepEqual(calls, [
    ['browser_view_close', { id: 'bt-1' }],
    ['browser_view_open', { id: 'bt-1', url: 'https://example.com/', x: 800, y: 90, width: 440, height: 600 }],
  ]);
});

test('showing the page that is already on screen, in the same place, sends nothing', async () => {
  const { calls, invoke } = recorder();
  const views = createBrowserViews({ invoke });
  await views.show('bt-1', 'https://github.com/', rect, 1);
  calls.length = 0;
  await views.show('bt-1', 'https://github.com/', rect, 1);
  assert.deepEqual(calls, []);
});
