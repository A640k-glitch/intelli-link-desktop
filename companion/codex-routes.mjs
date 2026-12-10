// ChatGPT / Codex routes: /codex-account, /rate-limits, /codex-login (start, status, cancel), /codex-logout and
// /codex/config. Kept apart from handleRoute so they can be tested with fakes.
// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createCodexRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams, bodyText) {
    const d = deps();
    const {
      claudeAuthStatus,
      claudePath,
      codexAccount,
      codexLogins,
      codexModels,
      codexPermissionMode,
      parseBody,
      readLibraryConfig,
      recordCodexLogin,
      resetAccountCache,
      resetModelsCache,
      rpc,
      snapshotCodexAccount,
      writeLibraryConfig,
    } = d;
    if (method === 'GET' && pathname === '/codex-account') {
      const result = await codexAccount(searchParams.get('refresh') === 'true');
      const models = [...(await codexModels(searchParams.get('refresh') === 'true'))];
      const claude = await claudeAuthStatus();
      for (const m of claude.models) {
        if (!models.some((existing) => existing.id === m.id)) models.push(m);
      }
      return {
        status: 200,
        data: {
          type: result?.account?.type || null,
          plan: result?.account?.planType || null,
          email: result?.account?.email || null,
          models,
          claude: {
            installed: Boolean(claudePath),
            signedIn: claude.signedIn,
            authMethod: claude.authMethod,
            detail: claude.detail,
          },
        },
      };
    }

    if (method === 'GET' && pathname === '/rate-limits') {
      if (!d.child) return { status: 200, data: null };
      const result = await rpc('account/rateLimits/read', {}, 15000).catch(() => null);
      return { status: 200, data: result };
    }

    if (method === 'POST' && pathname === '/codex-login') {
      if (!d.child) return { status: 503, data: { error: d.codexExit || 'Codex app-server is not running.' } };
      await snapshotCodexAccount().catch(() => {});
      const result = await rpc('account/login/start', { type: 'chatgptDeviceCode' }, 30000);
      if (
        !result?.loginId ||
        typeof result.verificationUrl !== 'string' ||
        typeof result.userCode !== 'string' ||
        !result.userCode.trim()
      ) {
        return {
          status: 502,
          data: { error: 'Intelli-Link could not start browser sign-in. Restart the local service and try again.' },
        };
      }
      resetAccountCache();
      if (!codexLogins.has(result.loginId)) recordCodexLogin(result.loginId, 'pending');
      return {
        status: 200,
        data: { loginId: result.loginId, verificationUrl: result.verificationUrl, userCode: result.userCode },
      };
    }

    if (method === 'GET' && pathname === '/codex-login/status') {
      const loginId = searchParams.get('id');
      return { status: 200, data: codexLogins.get(loginId) || { loginId, status: 'unknown' } };
    }

    if (method === 'POST' && pathname === '/codex-login/cancel') {
      const { loginId } = parseBody(bodyText);
      if (codexLogins.get(loginId)?.status === 'pending') {
        await rpc('account/login/cancel', { loginId }, 10000);
        recordCodexLogin(loginId, 'failed', 'Sign-in canceled.');
      }
      return { status: 200, data: { ok: true } };
    }

    if (method === 'POST' && pathname === '/codex-logout') {
      if (!d.child) return { status: 503, data: { error: 'Codex app-server is not running.' } };
      await rpc('account/logout', {}, 20000).catch(() => null);
      resetAccountCache();
      resetModelsCache();
      return { status: 200, data: { ok: true } };
    }

    if (method === 'GET' && pathname === '/codex/config') {
      return { status: 200, data: { permissionMode: codexPermissionMode(await readLibraryConfig()) } };
    }

    if (method === 'POST' && pathname === '/codex/config') {
      const mode = String(parseBody(bodyText).permissionMode || '');
      if (!['ask', 'auto', 'full'].includes(mode)) {
        return { status: 400, data: { error: 'Choose Ask for approval, Approve for me, or Full access.' } };
      }
      await writeLibraryConfig({ codexPermissionMode: mode });
      return { status: 200, data: { saved: true, permissionMode: mode } };
    }

    return null;
  }

  return { handle };
}
