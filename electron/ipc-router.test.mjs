import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMAND_NAMES, createCommandRouter } from './ipc-router.mjs';

const EXPECTED_24_COMMANDS = [
  'companion_call',
  'companion_status_command',
  'start_companion',
  'restart_companion',
  'probe_environment',
  'open_mic_privacy_settings',
  'open_external',
  'open_companion_folder',
  'reveal_in_explorer',
  'pick_folder',
  'pick_chat_files',
  'return_from_sign_in',
  'win_minimize',
  'win_toggle_maximize',
  'win_is_maximized',
  'win_close',
  'set_ui_zoom',
  'browser_view_open',
  'browser_view_place',
  'browser_view_set_visible',
  'browser_view_navigate',
  'browser_view_reload',
  'browser_view_go',
  'browser_view_close',
];

describe('ipc-router', () => {
  it('declares all 24 Tauri IPC commands for 100% parity', () => {
    assert.deepEqual([...COMMAND_NAMES].sort(), [...EXPECTED_24_COMMANDS].sort());
    assert.equal(COMMAND_NAMES.length, 24);
  });

  it('rejects incomplete handler maps at creation time', () => {
    assert.throws(() => createCommandRouter({ win_close: () => {} }), /Missing IPC command handler/);
  });

  it('routes commands to their handler with normalized args object', async () => {
    const calls = [];
    const handlers = Object.fromEntries(
      EXPECTED_24_COMMANDS.map((name) => [
        name,
        async (args) => {
          calls.push({ name, args });
          return { ok: name, received: args };
        },
      ]),
    );
    const dispatch = createCommandRouter(handlers);

    const res1 = await dispatch('win_toggle_maximize');
    assert.deepEqual(res1, { ok: 'win_toggle_maximize', received: {} });

    const res2 = await dispatch('set_ui_zoom', { factor: 1.25 });
    assert.deepEqual(res2, { ok: 'set_ui_zoom', received: { factor: 1.25 } });
    assert.equal(calls.length, 2);
  });

  it('rejects unknown or prototype-polluted command names', async () => {
    const handlers = Object.fromEntries(EXPECTED_24_COMMANDS.map((name) => [name, async () => null]));
    const dispatch = createCommandRouter(handlers);

    await assert.rejects(() => dispatch('nonexistent_cmd', {}), /Unknown command: nonexistent_cmd/);
    await assert.rejects(() => dispatch('toString', {}), /Unknown command: toString/);
    await assert.rejects(() => dispatch('constructor', {}), /Unknown command: constructor/);
    await assert.rejects(() => dispatch('', {}), /Unknown command:/);
  });
});
