import {
  clampHistoryDelta,
  isAllowedBrowserNavigation,
  normalizeBounds,
  validateBrowserUrl,
  validateTabId,
} from './validators.mjs';

export const BROWSER_PARTITION = 'persist:intelli-link-browser';
const BROWSER_EVENT = 'browser-view';

function safeLoadUrl(webContents, url) {
  try {
    const promise = webContents.loadURL(url);
    if (promise && typeof promise.catch === 'function') {
      promise.catch((error) => {
        // ERR_ABORTED (-3) happens normally during redirects or superseded navigations.
        if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return;
      });
    }
  } catch {
    // WebContents may have been destroyed concurrently.
  }
}

export function createBrowserViewManager({ getMainWindow, createView, emit }) {
  const views = new Map();

  function requireWindow() {
    const win = getMainWindow();
    if (!win || win.isDestroyed?.()) {
      throw new Error('Main window is unavailable.');
    }
    return win;
  }

  function findView(id) {
    const key = validateTabId(id);
    const view = views.get(key);
    if (!view || view.webContents?.isDestroyed?.()) {
      views.delete(key);
      throw new Error('That browser tab is not open.');
    }
    return { key, view };
  }

  function attachEvents(view, id) {
    const { webContents } = view;
    webContents.on('will-navigate', (event, url) => {
      if (!isAllowedBrowserNavigation(url)) {
        event.preventDefault();
      }
    });

    webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return;
      emit(BROWSER_EVENT, { id, kind: 'started', url });
    });

    webContents.on('did-finish-load', () => {
      const url = webContents.getURL();
      emit(BROWSER_EVENT, { id, kind: 'finished', url });
    });

    webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      emit(BROWSER_EVENT, { id, kind: 'finished', url });
    });

    webContents.on('page-title-updated', (_event, title) => {
      emit(BROWSER_EVENT, { id, kind: 'title', title });
    });

    webContents.setWindowOpenHandler(({ url }) => {
      emit(BROWSER_EVENT, { id, kind: 'popup', url });
      return { action: 'deny' };
    });
  }

  return {
    async browser_view_open({ id, url, x, y, width, height }) {
      const target = validateBrowserUrl(url);
      const key = validateTabId(id);
      const win = requireWindow();
      const bounds = normalizeBounds({ x, y, width, height });

      const existing = views.get(key);
      if (existing && !existing.webContents?.isDestroyed?.()) {
        safeLoadUrl(existing.webContents, target);
        existing.setBounds(bounds);
        existing.setVisible(true);
        win.contentView.addChildView(existing);
        return;
      }

      let view;
      try {
        view = createView({
          webPreferences: {
            partition: BROWSER_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
      } catch (error) {
        throw new Error(`Could not open the page: ${error?.message || String(error)}`);
      }

      attachEvents(view, id);
      win.contentView.addChildView(view);
      view.setBounds(bounds);
      view.setVisible(true);
      views.set(key, view);
      safeLoadUrl(view.webContents, target);
    },

    async browser_view_place({ id, x, y, width, height }) {
      const { view } = findView(id);
      view.setBounds(normalizeBounds({ x, y, width, height }));
    },

    async browser_view_set_visible({ id, visible }) {
      const { view } = findView(id);
      const show = Boolean(visible);
      view.setVisible(show);
      if (show) {
        const win = getMainWindow();
        if (win && !win.isDestroyed?.()) {
          win.contentView.addChildView(view);
        }
      }
    },

    async browser_view_navigate({ id, url }) {
      const { view } = findView(id);
      const target = validateBrowserUrl(url);
      safeLoadUrl(view.webContents, target);
    },

    async browser_view_reload({ id }) {
      const { view } = findView(id);
      view.webContents.reload();
    },

    async browser_view_go({ id, delta }) {
      const { view } = findView(id);
      const clamped = clampHistoryDelta(delta);
      if (clamped === 0) return;
      const history = view.webContents.navigationHistory;
      if (history && typeof history.goToOffset === 'function') {
        if (typeof history.canGoToOffset !== 'function' || history.canGoToOffset(clamped)) {
          history.goToOffset(clamped);
        }
        return;
      }
      if (typeof view.webContents.executeJavaScript === 'function') {
        await view.webContents.executeJavaScript(`history.go(${clamped})`);
      }
    },

    async browser_view_close({ id }) {
      let key;
      try {
        key = validateTabId(id);
      } catch {
        return;
      }
      const view = views.get(key);
      if (!view) return;
      views.delete(key);
      const win = getMainWindow();
      if (win && !win.isDestroyed?.()) {
        try {
          win.contentView.removeChildView(view);
        } catch {}
      }
      if (!view.webContents?.isDestroyed?.()) {
        try {
          view.webContents.close();
        } catch {}
      }
    },

    closeAll() {
      const win = getMainWindow();
      for (const [key, view] of views.entries()) {
        views.delete(key);
        if (win && !win.isDestroyed?.()) {
          try {
            win.contentView.removeChildView(view);
          } catch {}
        }
        if (!view.webContents?.isDestroyed?.()) {
          try {
            view.webContents.close();
          } catch {}
        }
      }
    },
  };
}
