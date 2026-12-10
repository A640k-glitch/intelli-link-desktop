// Routes for OpenCode accounts: /accounts/opencode/* (connect) and the OpenCode case of /accounts/update,
// /accounts/remove and /accounts/activate. Returns { status, data }, or null when the path is not its own.

import { isOpenCodeAccountId, LOCAL_ID } from './opencode-accounts.mjs';

const fail = (error) => ({ status: 400, data: { error: String(error?.message || error) } });

export function createOpenCodeAccountRoutes({
  accounts,
  parseBody,
  running,
  chatIsBusy,
  setChatAccount,
  onChanged = () => {},
}) {
  const offline = { status: 503, data: { error: 'OpenCode is not running. Start OpenCode, then try again.' } };

  async function handle(method, pathname, bodyText) {
    const isConnect = pathname.startsWith('/accounts/opencode/');
    const isAccountEdit = ['/accounts/update', '/accounts/remove', '/accounts/activate'].includes(pathname);
    if (method !== 'POST' && !(method === 'GET' && pathname === '/accounts/opencode/integrations')) return null;
    if (!isConnect && !isAccountEdit) return null;
    const body = method === 'POST' ? parseBody(bodyText) : {};
    if (isAccountEdit && !isOpenCodeAccountId(body.id)) return null;
    if (!running() && body.id !== LOCAL_ID) return offline; // OpenCode's own name and colour are kept here, so they work offline
    try {
      let data = { ok: true };
      switch (pathname) {
        case '/accounts/opencode/integrations':
          data = { integrations: await accounts.integrations() };
          break;
        case '/accounts/opencode/key':
          await accounts.connectKey(body);
          break;
        case '/accounts/opencode/oauth/start':
          data = await accounts.beginOAuth(body);
          break;
        case '/accounts/opencode/oauth/status':
          data = await accounts.oauthStatus(body.integrationID, body.attemptID);
          break;
        case '/accounts/opencode/oauth/complete':
          await accounts.completeOAuth(body.integrationID, body.attemptID, body.code);
          break;
        case '/accounts/opencode/oauth/cancel':
          await accounts.cancelOAuth(body.integrationID, body.attemptID);
          break;
        case '/accounts/update':
          data = await accounts.update(body.id, { label: body.label, color: body.color });
          break;
        case '/accounts/remove':
          await accounts.remove(body.id);
          data = { removed: true };
          break;
        case '/accounts/activate':
          if (body.threadId && chatIsBusy(body.threadId))
            return { status: 409, data: { error: 'Switch accounts when this chat finishes its turn.' } };
          await accounts.activate(body.id);
          if (body.threadId) setChatAccount(body.threadId, body.id);
          data = (await accounts.list()).find((account) => account.id === body.id) || { ok: true };
          break;
        default:
          return null;
      }
      onChanged();
      return { status: 200, data };
    } catch (error) {
      return fail(error);
    }
  }

  return { handle };
}
