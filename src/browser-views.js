// Native browser views for the in-app browser pane.
//
// Each browser tab is backed by its own native WebView2, drawn over the pane's
// box in the window. This module decides which native commands to send as tabs
// are shown, moved, hidden and closed; the Rust side (browser_view.rs) owns the
// webviews themselves.

function toWindowBounds(rect, zoom) {
  const z = zoom || 1;
  return { x: rect.left * z, y: rect.top * z, width: rect.width * z, height: rect.height * z };
}

export function createBrowserViews({ invoke: rawInvoke }) {
  const open = new Set();
  let visible = '';
  let placed = '';

  // Native commands run on a thread pool, so a "place" sent right after an
  // "open" could land first. Send them one at a time, in order. State is
  // updated before each await so overlapping calls see the latest intent.
  let queue = Promise.resolve();
  const invoke = (command, args) => {
    const next = queue.catch(() => {}).then(() => rawInvoke(command, args));
    queue = next;
    return next;
  };

  return {
    async show(tabId, url, rect, zoom) {
      if (visible === tabId) return this.place(rect, zoom);
      const bounds = toWindowBounds(rect, zoom);
      const previous = visible;
      const reopen = open.has(tabId);
      visible = tabId;
      placed = JSON.stringify(bounds);
      open.add(tabId);
      if (previous) await invoke('browser_view_set_visible', { id: previous, visible: false });
      if (reopen) {
        await invoke('browser_view_place', { id: tabId, ...bounds });
        await invoke('browser_view_set_visible', { id: tabId, visible: true });
        return;
      }
      try {
        await invoke('browser_view_open', { id: tabId, url, ...bounds });
      } catch (error) {
        open.delete(tabId);
        if (visible === tabId) visible = '';
        throw error;
      }
    },

    async place(rect, zoom) {
      if (!visible) return;
      const bounds = toWindowBounds(rect, zoom);
      const key = JSON.stringify(bounds);
      if (key === placed) return;
      placed = key;
      await invoke('browser_view_place', { id: visible, ...bounds });
    },

    async navigate(tabId, url) {
      if (open.has(tabId)) await invoke('browser_view_navigate', { id: tabId, url });
    },

    async reload(tabId) {
      if (open.has(tabId)) await invoke('browser_view_reload', { id: tabId });
    },

    async go(tabId, delta) {
      if (open.has(tabId)) await invoke('browser_view_go', { id: tabId, delta });
    },

    async close(tabId) {
      if (!open.has(tabId)) return;
      open.delete(tabId);
      if (visible === tabId) visible = '';
      await invoke('browser_view_close', { id: tabId });
    },

    async hide() {
      if (!visible) return;
      const id = visible;
      visible = '';
      await invoke('browser_view_set_visible', { id, visible: false });
    },
  };
}
