import assert from 'node:assert/strict';
import test from 'node:test';
import { detectHost } from './host-bridge.js';

test('falls back to browser preview when no desktop bridge is present', async () => {
  const host = detectHost({});
  assert.equal(host.isDesktop, false);
  assert.equal(host.kind, 'browser');
  assert.equal(host.label, 'Browser preview');
  assert.equal(host.invoke, null);

  const unlisten = await host.listen('companion-event', () => {});
  assert.equal(typeof unlisten, 'function');
  assert.doesNotThrow(() => unlisten());
});

test('detects Tauri 2 host and forwards invoke and event.listen', async () => {
  const invokeCalls = [];
  const listenCalls = [];
  let unlistened = false;

  const win = {
    __TAURI__: {
      core: {
        invoke: async (cmd, args) => {
          invokeCalls.push([cmd, args]);
          return { ok: true };
        },
      },
      event: {
        listen: async (event, cb) => {
          listenCalls.push([event, cb]);
          cb({ payload: { kind: 'ready' } });
          return () => {
            unlistened = true;
          };
        },
      },
    },
  };

  const host = detectHost(win);
  assert.equal(host.isDesktop, true);
  assert.equal(host.kind, 'tauri');
  assert.equal(host.label, 'Tauri 2 · WebView2');

  const res = await host.invoke('companion_status_command', { verbose: true });
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(invokeCalls, [['companion_status_command', { verbose: true }]]);

  const received = [];
  const unlisten = await host.listen('companion-event', (ev) => received.push(ev.payload));
  assert.equal(listenCalls.length, 1);
  assert.equal(listenCalls[0][0], 'companion-event');
  assert.deepEqual(received, [{ kind: 'ready' }]);
  unlisten();
  assert.equal(unlistened, true);
});

test('handles Tauri host without event.listen by resolving to a safe no-op unlisten', async () => {
  const win = {
    __TAURI__: {
      core: {
        invoke: async () => 'ok',
      },
    },
  };

  const host = detectHost(win);
  assert.equal(host.isDesktop, true);
  assert.equal(host.kind, 'tauri');
  assert.equal(await host.invoke('ping'), 'ok');

  const unlisten = await host.listen('browser-view', () => {});
  assert.equal(typeof unlisten, 'function');
  assert.doesNotThrow(() => unlisten());
});

test('detects Electron host, preserves label, forwards invoke and sync listen', async () => {
  const invokeCalls = [];
  const listenCalls = [];
  let unlistened = false;

  const win = {
    intelliLink: {
      label: 'Electron 35 · Chromium 134',
      invoke: async (cmd, args) => {
        invokeCalls.push([cmd, args]);
        return { running: true };
      },
      listen: (event, cb) => {
        listenCalls.push([event, cb]);
        cb({ payload: { event: 'started' } });
        return () => {
          unlistened = true;
        };
      },
    },
  };

  const host = detectHost(win);
  assert.equal(host.isDesktop, true);
  assert.equal(host.kind, 'electron');
  assert.equal(host.label, 'Electron 35 · Chromium 134');

  const res = await host.invoke('start_companion');
  assert.deepEqual(res, { running: true });
  assert.deepEqual(invokeCalls, [['start_companion', undefined]]);

  const received = [];
  const promise = host.listen('companion-event', (ev) => received.push(ev.payload));
  assert.equal(typeof promise.then, 'function');
  assert.equal(typeof promise.catch, 'function');
  assert.deepEqual(received, [{ event: 'started' }]);
  const unlisten = await promise;
  assert.equal(typeof unlisten, 'function');
  unlisten();
  assert.equal(unlistened, true);
});

test('defaults Electron label when missing and prefers Electron over Tauri when both exist', async () => {
  const calls = [];
  const win = {
    intelliLink: {
      invoke: async (cmd) => {
        calls.push(`electron:${cmd}`);
        return 'e';
      },
      listen: () => () => {},
    },
    __TAURI__: {
      core: {
        invoke: async (cmd) => {
          calls.push(`tauri:${cmd}`);
          return 't';
        },
      },
    },
  };

  const host = detectHost(win);
  assert.equal(host.isDesktop, true);
  assert.equal(host.kind, 'electron');
  assert.equal(host.label, 'Electron · Chromium');
  assert.equal(await host.invoke('win_is_maximized'), 'e');
  assert.deepEqual(calls, ['electron:win_is_maximized']);
});

test('handles async Electron listen, missing/non-function unlisten, and listen errors consistently', async () => {
  let asyncUnlistened = false;
  const asyncHost = detectHost({
    intelliLink: {
      invoke: async () => null,
      listen: async () => () => {
        asyncUnlistened = true;
      },
    },
  });
  const unlistenAsync = await asyncHost.listen('browser-view', () => {});
  unlistenAsync();
  assert.equal(asyncUnlistened, true);

  const voidHost = detectHost({
    intelliLink: {
      invoke: async () => null,
      listen: () => undefined,
    },
  });
  const unlistenVoid = await voidHost.listen('browser-view', () => {});
  assert.equal(typeof unlistenVoid, 'function');
  assert.doesNotThrow(() => unlistenVoid());

  const noListenHost = detectHost({
    intelliLink: { invoke: async () => null },
  });
  const unlistenMissing = await noListenHost.listen('browser-view', () => {});
  assert.equal(typeof unlistenMissing, 'function');
  assert.doesNotThrow(() => unlistenMissing());

  const throwingHost = detectHost({
    intelliLink: {
      invoke: async () => null,
      listen: () => {
        throw new Error('ipc failed');
      },
    },
  });
  await assert.rejects(
    throwingHost.listen('companion-event', () => {}),
    /ipc failed/,
  );
});

test('ignores partial/non-function host globals and falls through safely', () => {
  assert.equal(detectHost(null).kind, 'browser');
  assert.equal(detectHost({ intelliLink: { invoke: 'not-a-fn' } }).kind, 'browser');
  assert.equal(
    detectHost({
      intelliLink: { invoke: null },
      __TAURI__: { core: { invoke: async () => {} } },
    }).kind,
    'tauri',
  );
  assert.equal(detectHost({ __TAURI__: { core: {} } }).kind, 'browser');
});
