// Claude sign-in and permission routes: /claude/status, login, setup-token, token, key, logout and config.
// Kept apart from handleRoute so they can be tested with fakes; the sign-in work itself stays in companion.mjs
// and comes in through `deps`.

const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];

export function createClaudeRoutes({
  parseBody,
  authStatus,
  startLogin,
  startSetupToken,
  saveToken,
  saveKey,
  clearAuth,
  writeConfig,
  resetStatus,
}) {
  const ok = (data) => ({ status: 200, data });

  // Returns { status, data }, or null when the path is not a Claude route.
  async function handle(method, pathname, searchParams, bodyText) {
    if (method === 'GET' && pathname === '/claude/status')
      return ok(await authStatus(searchParams.get('refresh') === 'true'));
    if (method !== 'POST') return null;
    switch (pathname) {
      case '/claude/login':
        return ok(await startLogin(parseBody(bodyText).mode === 'console' ? 'console' : 'claudeai'));
      case '/claude/setup-token':
        return ok(await startSetupToken());
      case '/claude/token': {
        const body = parseBody(bodyText);
        return ok(await saveToken(body.token, body.label));
      }
      case '/claude/key': {
        const body = parseBody(bodyText);
        return ok(await saveKey(body.key, body.label));
      }
      case '/claude/logout':
        return ok(await clearAuth());
      case '/claude/config': {
        const mode = String(parseBody(bodyText).permissionMode || '');
        if (!PERMISSION_MODES.includes(mode))
          return { status: 400, data: { error: 'Unknown Claude permission mode.' } };
        await writeConfig({ claudePermissionMode: mode });
        resetStatus();
        return ok({ saved: true, permissionMode: mode });
      }
      default:
        return null;
    }
  }

  return { handle };
}
