// Provider routes: /providers, /opencode/status, /opencode/start, /usage/summary and /set-key. Kept apart from
// handleRoute so they can be tested with fakes.
// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createProviderRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams, bodyText) {
    const d = deps();
    const {
      ensureOpenCodeService,
      opencodeServiceRunning,
      parseBody,
      providerSummary,
      saveAnthropicKey,
      startOpenCodeEvents,
      usageGate,
      usageSummary,
    } = d;
    if (method === 'GET' && pathname === '/providers') {
      return {
        status: 200,
        data: { ...(await providerSummary(searchParams.get('refresh') === 'true')), usageBlocks: usageGate.list() },
      };
    }

    if (method === 'GET' && pathname === '/opencode/status') {
      return { status: 200, data: { running: opencodeServiceRunning() } };
    }

    if (method === 'POST' && pathname === '/opencode/start') {
      try {
        const result = await ensureOpenCodeService();
        if (result.ok) void startOpenCodeEvents();
        return { status: result.ok ? 200 : 500, data: result };
      } catch (error) {
        return { status: 500, data: { error: String(error.message || error) } };
      }
    }

    if (method === 'GET' && pathname === '/usage/summary') {
      return { status: 200, data: await usageSummary() };
    }

    if (method === 'POST' && pathname === '/set-key') {
      const body = parseBody(bodyText);
      if (body?.provider === 'anthropic' && typeof body?.key === 'string') {
        await saveAnthropicKey(body.key);
        return { status: 200, data: { ok: true, message: 'Anthropic API key saved' } };
      }
      return { status: 400, data: { error: 'Unknown provider or missing key' } };
    }

    return null;
  }

  return { handle };
}
