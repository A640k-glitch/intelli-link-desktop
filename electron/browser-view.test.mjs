import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { BROWSER_PARTITION, createBrowserViewManager } from './browser-view.mjs';

function makeFakeView(options) {
  const webContents = new EventEmitter();
  let currentUrl = '';
  let windowOpenHandler = null;
  let closed = false;
  const calls = [];

  webContents.getURL = () => currentUrl;
  webContents.loadURL = async (url) => {
    currentUrl = url;
    calls.push(['loadURL', url]);
  };
  webContents.reload = () => calls.push(['reload']);
  webContents.close = () => {
    closed = true;
    calls.push(['close']);
  };
  webContents.isDestroyed = () => closed;
  webContents.setWindowOpenHandler = (fn) => {
    windowOpenHandler = fn;
  };
  webContents.navigationHistory = {
    canGoToOffset: (offset) => offset !== 0,
    goToOffset: (offset) => calls.push(['goToOffset', offset]),
  };

  let bounds = { x: 0, y: 0, width: 1, height: 1 };
  let visible = true;
  return {
    options,
    webContents,
    calls,
    getWindowOpenHandler: () => windowOpenHandler,
    getBounds: () => bounds,
    setBounds: (next) => {
      bounds = next;
      calls.push(['setBounds', next]);
    },
    getVisible: () => visible,
    setVisible: (next) => {
      visible = next;
      calls.push(['setVisible', next]);
    },
  };
}

function makeFakeWindow() {
  const children = [];
  return {
    children,
    isDestroyed: () => false,
    contentView: {
      addChildView(view) {
        const idx = children.indexOf(view);
        if (idx !== -1) children.splice(idx, 1);
        children.push(view);
      },
      removeChildView(view) {
        const idx = children.indexOf(view);
        if (idx !== -1) children.splice(idx, 1);
      },
    },
  };
}

describe('createBrowserViewManager', () => {
  it('opens a persistent-partition WebContentsView and emits lifecycle + popup events', async () => {
    const win = makeFakeWindow();
    const views = [];
    const emitted = [];
    const manager = createBrowserViewManager({
      getMainWindow: () => win,
      createView: (opts) => {
        const v = makeFakeView(opts);
        views.push(v);
        return v;
      },
      emit: (channel, payload) => emitted.push({ channel, payload }),
    });

    await manager.browser_view_open({
      id: 'bt-1',
      url: 'https://example.com/start',
      x: 100.4,
      y: 50.6,
      width: 600.2,
      height: 700.9,
    });

    assert.equal(views.length, 1);
    const view = views[0];
    assert.equal(view.options.webPreferences.partition, BROWSER_PARTITION);
    assert.equal(view.options.webPreferences.contextIsolation, true);
    assert.equal(view.options.webPreferences.nodeIntegration, false);
    assert.equal(view.options.webPreferences.sandbox, true);
    assert.deepEqual(view.getBounds(), { x: 100, y: 51, width: 600, height: 701 });
    assert.deepEqual(win.children, [view]);

    // Emits started, finished, title, popup matching browser_view.rs payload shapes
    view.webContents.emit('did-start-navigation', {}, 'https://example.com/start', false, true);
    view.webContents.emit('did-finish-load');
    view.webContents.emit('page-title-updated', {}, 'Example Domain');
    const popupDecision = view.getWindowOpenHandler()({ url: 'https://example.com/pop' });
    assert.deepEqual(popupDecision, { action: 'deny' });

    assert.deepEqual(emitted, [
      { channel: 'browser-view', payload: { id: 'bt-1', kind: 'started', url: 'https://example.com/start' } },
      { channel: 'browser-view', payload: { id: 'bt-1', kind: 'finished', url: 'https://example.com/start' } },
      { channel: 'browser-view', payload: { id: 'bt-1', kind: 'title', title: 'Example Domain' } },
      { channel: 'browser-view', payload: { id: 'bt-1', kind: 'popup', url: 'https://example.com/pop' } },
    ]);

    // Blocks disallowed navigation schemes via will-navigate
    let prevented = false;
    view.webContents.emit(
      'will-navigate',
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      'file:///C:/secret',
    );
    assert.equal(prevented, true);

    let allowedPrevented = false;
    view.webContents.emit(
      'will-navigate',
      {
        preventDefault: () => {
          allowedPrevented = true;
        },
      },
      'https://example.com/next',
    );
    assert.equal(allowedPrevented, false);
  });

  it('reuses existing view on repeat open, supports place/visibility/navigate/reload/go/close', async () => {
    const win = makeFakeWindow();
    const views = [];
    const manager = createBrowserViewManager({
      getMainWindow: () => win,
      createView: (opts) => {
        const v = makeFakeView(opts);
        views.push(v);
        return v;
      },
      emit: () => {},
    });

    await manager.browser_view_open({ id: 'tab_a', url: 'https://a.test', x: 0, y: 0, width: 300, height: 400 });
    await manager.browser_view_set_visible({ id: 'tab_a', visible: false });
    assert.equal(views[0].getVisible(), false);

    // Re-opening same id reuses the view, updates URL/bounds, and shows it
    await manager.browser_view_open({ id: 'tab_a', url: 'https://b.test', x: 20, y: 30, width: 500, height: 600 });
    assert.equal(views.length, 1);
    assert.equal(views[0].getVisible(), true);
    assert.deepEqual(views[0].getBounds(), { x: 20, y: 30, width: 500, height: 600 });

    await manager.browser_view_place({ id: 'tab_a', x: 5, y: 6, width: 400, height: 500 });
    assert.deepEqual(views[0].getBounds(), { x: 5, y: 6, width: 400, height: 500 });

    await manager.browser_view_navigate({ id: 'tab_a', url: 'https://c.test' });
    await manager.browser_view_reload({ id: 'tab_a' });
    await manager.browser_view_go({ id: 'tab_a', delta: -100 });
    assert.ok(views[0].calls.some(([op, arg]) => op === 'loadURL' && arg === 'https://c.test/'));
    assert.ok(views[0].calls.some(([op]) => op === 'reload'));
    assert.ok(views[0].calls.some(([op, arg]) => op === 'goToOffset' && arg === -50));

    await manager.browser_view_close({ id: 'tab_a' });
    assert.equal(win.children.length, 0);
    assert.equal(views[0].webContents.isDestroyed(), true);

    // Closing an already-closed or unknown tab succeeds silently (matching browser_view.rs)
    await manager.browser_view_close({ id: 'tab_a' });
    await manager.browser_view_close({ id: 'missing-tab' });
  });

  it('rejects invalid tab ids, bad URLs, and operations on unopened tabs', async () => {
    const win = makeFakeWindow();
    const manager = createBrowserViewManager({
      getMainWindow: () => win,
      createView: (opts) => makeFakeView(opts),
      emit: () => {},
    });

    await assert.rejects(
      () =>
        manager.browser_view_open({ id: 'bad id!', url: 'https://example.com', x: 0, y: 0, width: 100, height: 100 }),
      /Invalid browser tab id\./,
    );
    await assert.rejects(
      () => manager.browser_view_open({ id: 'ok-1', url: 'ftp://example.com', x: 0, y: 0, width: 100, height: 100 }),
      /The in-app browser opens http and https pages, not ftp: links\./,
    );
    await assert.rejects(
      () => manager.browser_view_place({ id: 'missing', x: 0, y: 0, width: 100, height: 100 }),
      /That browser tab is not open\./,
    );
    await assert.rejects(() => manager.browser_view_reload({ id: 'missing' }), /That browser tab is not open\./);
  });
});
