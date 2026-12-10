// Agent-run routes: /runs (list, start), /runs/clear, /runs/remove-worktree and /runs/interrupt. Kept apart from
// handleRoute so they can be tested with fakes.
// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createRunsRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, _searchParams, bodyText) {
    const d = deps();
    const {
      FULL_ACCESS_UNCONFIRMED,
      agentInstructionsFor,
      clearFinishedRuns,
      codexModels,
      codexPermissionMode,
      interruptProviderRun,
      interruptRun,
      launchProviderRun,
      launchRun,
      listRuns,
      loadedCodexThreads,
      modelsForProvider,
      parseBody,
      persistRuns,
      providerForModel,
      providerRunSnapshot,
      providerRuns,
      readClaudePermissionMode,
      readLibraryConfig,
      refreshCodexUsage,
      removeRunWorktree,
      rpc,
      usageBlocked,
      usageGate,
    } = d;
    if (method === 'GET' && pathname === '/runs') {
      const runs = [...listRuns(), ...[...providerRuns.values()].map(providerRunSnapshot)].sort((a, b) =>
        String(b.startedAt || '').localeCompare(String(a.startedAt || '')),
      );
      return { status: 200, data: { runs } };
    }
    if (method === 'POST' && pathname === '/runs') {
      const input = parseBody(bodyText);
      const provider = ['codex', 'claude', 'opencode'].includes(input.provider)
        ? input.provider
        : providerForModel(input.model);
      const fullAccess =
        provider === 'codex'
          ? codexPermissionMode(await readLibraryConfig()) === 'full'
          : provider === 'claude' && (await readClaudePermissionMode()) === 'bypassPermissions';
      if (fullAccess && input.confirmedFullAccess !== true) {
        return { status: 409, data: { error: FULL_ACCESS_UNCONFIRMED, code: 'full-access-confirmation' } };
      }
      if (provider !== 'codex') {
        const runModels = await modelsForProvider(provider).catch(() => []);
        const runModel =
          typeof input.model === 'string' && input.model.trim()
            ? input.model.trim()
            : (runModels.find((item) => !usageGate.check({ provider, model: item.id })) || runModels[0])?.id;
        const providerBlocked = usageBlocked(provider, runModel);
        if (providerBlocked) return providerBlocked;
        return { status: 200, data: await launchProviderRun(input, provider) };
      }
      if (!d.child) return { status: 503, data: { error: d.codexExit || 'ChatGPT / Codex is offline.' } };
      await refreshCodexUsage();
      const codexBlocked = usageBlocked('codex', input.model);
      if (codexBlocked) return codexBlocked;
      if (input.model != null || input.effort != null) {
        const model = (await codexModels()).find((entry) => entry.id === input.model);
        if (
          !model ||
          (input.effort != null &&
            !model.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === input.effort))
        ) {
          return { status: 400, data: { error: 'Choose a Codex model and a supported reasoning effort.' } };
        }
      }
      input.permissionMode = codexPermissionMode(await readLibraryConfig());
      const instructions = await agentInstructionsFor();
      const run = await launchRun(input, rpc, instructions);
      persistRuns();
      return { status: 200, data: run };
    }
    if (method === 'POST' && pathname === '/runs/clear') {
      const result = clearFinishedRuns();
      persistRuns();
      return { status: 200, data: result };
    }
    if (method === 'POST' && pathname === '/runs/remove-worktree') {
      const { id } = parseBody(bodyText);
      // Codex keeps a finished thread loaded and watches its folder; unload it
      // first or Windows refuses to delete the folder.
      const threadId = listRuns().find((run) => run.id === id)?.threadId;
      if (threadId && d.child) {
        await rpc('thread/unsubscribe', { threadId }, 10000).catch(() => null);
        loadedCodexThreads.delete(threadId);
      }
      const result = await removeRunWorktree(id);
      persistRuns();
      return { status: 200, data: result };
    }
    if (method === 'POST' && pathname === '/runs/interrupt') {
      const id = parseBody(bodyText).id;
      const providerResult = await interruptProviderRun(id);
      return { status: 200, data: providerResult || (await interruptRun(id, rpc)) };
    }

    return null;
  }

  return { handle };
}
