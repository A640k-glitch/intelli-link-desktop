// Account routes: GET /accounts (the list) and /accounts/update, /remove, /activate and /openai-key. Kept apart from
// handleRoute so they can be tested with a fake account store; everything they touch comes in through `deps`.
// OpenCode accounts are handled before these (opencode-account-routes.mjs).

import { createHash } from 'node:crypto';

const OPENAI_KEY = /^sk-[A-Za-z0-9_-]{20,}$/;

export function createAccountRoutes({
  accountStore,
  parseBody,
  claudeLogout,
  forgetSecret,
  resetClaudeStatus,
  clearClaudeUsage,
  codexBusy,
  switchCodexAccount,
  codexSignOut,
  getChat,
  setChatAccount,
  claudeAuthStatus,
  antigravityAuthStatus = null,
  refreshClaudeUsage,
  openCodeAccounts,
  opencodeServiceRunning,
  currentClaudeUsage,
}) {
  async function update(body) {
    const account = await accountStore.update(body.id, { label: body.label, color: body.color });
    resetClaudeStatus();
    return { status: 200, data: account };
  }

  async function remove(body) {
    const account = await accountStore.get(body.id);
    if (account?.provider === 'codex' && account.active && codexBusy())
      return {
        status: 409,
        data: { error: 'A ChatGPT / Codex turn is running. Remove this account when it finishes.' },
      };
    if (account?.kind === 'cli') await claudeLogout();
    await accountStore.remove(body.id);
    forgetSecret(body.id);
    resetClaudeStatus();
    if (account?.provider === 'claude') clearClaudeUsage();
    if (account?.provider === 'codex' && account.active) {
      const next = await accountStore.active('codex');
      if (next) await switchCodexAccount(next.id);
      else await codexSignOut();
    }
    return { status: 200, data: { removed: true } };
  }

  async function activate(body) {
    const account = await accountStore.get(body.id);
    if (!account) return { status: 404, data: { error: 'This account no longer exists.' } };
    const chat = body.threadId ? getChat(body.threadId) : null;
    if (chat?.state === 'working')
      return { status: 409, data: { error: 'Switch accounts when this chat finishes its turn.' } };
    if (account.provider === 'codex') await switchCodexAccount(account.id);
    else if (account.provider === 'claude') {
      await accountStore.setActive('claude', account.id);
      clearClaudeUsage();
    } else {
      await accountStore.setActive(account.provider, account.id);
    }
    // The chat keeps its thread or session: the next turn runs as this account.
    if (chat) setChatAccount(chat, account.id);
    resetClaudeStatus();
    return { status: 200, data: await accountStore.get(account.id) };
  }

  async function addOpenAIKey(body) {
    const key = String(body.key || '').trim();
    if (!OPENAI_KEY.test(key)) return { status: 400, data: { error: 'Paste an OpenAI API key that starts with sk-.' } };
    if (codexBusy())
      return { status: 409, data: { error: 'A ChatGPT / Codex turn is running. Add the key when it finishes.' } };
    const fingerprint = createHash('sha256').update(key).digest('hex').slice(0, 16);
    const account = await accountStore.add({
      provider: 'codex',
      kind: 'api_key',
      secret: JSON.stringify({ OPENAI_API_KEY: key }),
      fingerprint,
      label: body.label || null,
    });
    return { status: 200, data: await switchCodexAccount(account.id) };
  }

  const routes = {
    '/accounts/update': update,
    '/accounts/remove': remove,
    '/accounts/activate': activate,
    '/accounts/openai-key': addOpenAIKey,
  };

  // Returns { status, data }, or null when the path is not one of these routes.
  // The account list: ours, plus OpenCode's own sign-ins and usage windows while OpenCode is running (a slow or
  // failing lookup shows none). Concurrent calls coalesce onto one in-flight lookup.
  let listPending = null;
  function list() {
    if (listPending) return listPending;
    listPending = (async () => {
      const openCodePending = opencodeServiceRunning()
        ? Promise.all([openCodeAccounts.list().catch(() => []), openCodeAccounts.limits().catch(() => null)])
        : Promise.resolve([[], null]);
      const antigravityPending = antigravityAuthStatus
        ? antigravityAuthStatus().catch(() => null)
        : Promise.resolve(null);
      await claudeAuthStatus().catch(() => null);
      // A slow usage lookup must not hold the account list; the next request shows it.
      await Promise.race([refreshClaudeUsage(), new Promise((resolve) => setTimeout(resolve, 800).unref())]);
      const antigravityStatus = await antigravityPending;
      if (antigravityStatus?.signedIn && typeof accountStore.ensure === 'function') {
        await accountStore
          .ensure({
            provider: 'antigravity',
            kind: 'google',
            email: antigravityStatus.email || null,
          })
          .catch(() => {});
      }
      const storedAccounts = await accountStore.list();
      const accounts =
        antigravityAuthStatus && !antigravityStatus?.signedIn
          ? storedAccounts.filter((account) => account.provider !== 'antigravity')
          : storedAccounts;
      const activeClaude = accounts.find((account) => account.provider === 'claude' && account.active);
      const [openCodeList, openCodeLimits] = await openCodePending;
      return {
        status: 200,
        data: {
          accounts: [...accounts, ...openCodeList],
          palette: accountStore.palette,
          claudeLimits: currentClaudeUsage(activeClaude?.id),
          openCodeLimits,
          openCodeAvailable: opencodeServiceRunning(),
        },
      };
    })().finally(() => {
      listPending = null;
    });
    return listPending;
  }

  async function handle(method, pathname, bodyText) {
    if (method === 'GET' && pathname === '/accounts') return list();
    const route = method === 'POST' ? routes[pathname] : null;
    return route ? route(parseBody(bodyText)) : null;
  }

  return { handle };
}
