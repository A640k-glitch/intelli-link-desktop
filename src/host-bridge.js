const noop = () => {};

function normalizeListen(getSubscribe) {
  return (event, cb) => {
    try {
      const subscribe = getSubscribe();
      if (typeof subscribe !== 'function') return Promise.resolve(noop);
      return Promise.resolve(subscribe(event, cb)).then((unlisten) =>
        typeof unlisten === 'function' ? unlisten : noop,
      );
    } catch (error) {
      return Promise.reject(error);
    }
  };
}

export function detectHost(win = globalThis) {
  if (typeof win?.intelliLink?.invoke === 'function') {
    const label =
      typeof win.intelliLink.label === 'string' && win.intelliLink.label.trim()
        ? win.intelliLink.label
        : 'Electron · Chromium';
    return {
      isDesktop: true,
      kind: 'electron',
      label,
      invoke: (cmd, args) => win.intelliLink.invoke(cmd, args),
      listen: normalizeListen(() =>
        typeof win.intelliLink.listen === 'function' ? (event, cb) => win.intelliLink.listen(event, cb) : null,
      ),
    };
  }

  if (typeof win?.__TAURI__?.core?.invoke === 'function') {
    return {
      isDesktop: true,
      kind: 'tauri',
      label: 'Tauri 2 · WebView2',
      invoke: (cmd, args) => win.__TAURI__.core.invoke(cmd, args),
      listen: normalizeListen(() =>
        typeof win.__TAURI__.event?.listen === 'function' ? (event, cb) => win.__TAURI__.event.listen(event, cb) : null,
      ),
    };
  }

  return {
    isDesktop: false,
    kind: 'browser',
    label: 'Browser preview',
    invoke: null,
    listen: () => Promise.resolve(noop),
  };
}
