// OpenCode permission level: /opencode/config. 'ask' shows each request as an approval card,
// 'auto' approves each request once without asking.

const MODES = ['ask', 'auto'];

export const openCodePermissionMode = (config) => (config?.opencodePermissionMode === 'auto' ? 'auto' : 'ask');

export function createOpenCodeConfigRoutes({ parseBody, readConfig, writeConfig }) {
  // Returns { status, data }, or null when the path is not its own.
  async function handle(method, pathname, bodyText) {
    if (pathname !== '/opencode/config') return null;
    if (method === 'GET') return { status: 200, data: { permissionMode: openCodePermissionMode(await readConfig()) } };
    if (method !== 'POST') return null;
    const mode = String(parseBody(bodyText).permissionMode || '');
    if (!MODES.includes(mode))
      return { status: 400, data: { error: 'Choose Ask for approval or Approve automatically.' } };
    await writeConfig({ opencodePermissionMode: mode });
    return { status: 200, data: { saved: true, permissionMode: mode } };
  }

  return { handle };
}
