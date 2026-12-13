export const COMMAND_NAMES = Object.freeze([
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
]);

export function createCommandRouter(handlers) {
  const table = new Map();
  for (const name of COMMAND_NAMES) {
    const fn = handlers && Object.hasOwn(handlers, name) ? handlers[name] : null;
    if (typeof fn !== 'function') {
      throw new Error(`Missing IPC command handler: ${name}`);
    }
    table.set(name, fn);
  }

  return async function dispatch(command, args) {
    if (typeof command !== 'string' || !table.has(command)) {
      throw new Error(`Unknown command: ${String(command ?? '')}`);
    }
    const normalizedArgs = args && typeof args === 'object' ? args : {};
    return table.get(command)(normalizedArgs);
  };
}
