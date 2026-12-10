// OpenCode keeps its own sign-ins ("credentials"): one per provider, with one active per provider.
// This module shows them next to the Claude and Codex accounts and drives them through OpenCode's own
// API, so a key or token is never kept here. Only a colour per credential is stored, because OpenCode
// has no colour field. Everything OpenCode-specific stays in this file; `request` and `colourStore`
// (load() and save(map), backed by the account store) are injected.

const ID_PREFIX = 'opencode:';
// OpenCode itself: free models need no sign-in, so it is always an account you can name and colour.
// Its name and colour live in the same map as the credential colours, under these two keys.
export const LOCAL_ID = `${ID_PREFIX}local`;
const LOCAL_COLOUR_KEY = 'local';
const LOCAL_LABEL_KEY = 'local.label';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;
const INTEGRATION_TTL_MS = 60_000;
const KINDS = { key: 'api_key', oauth: 'oauth', external: 'external' };
// OpenCode's own accounts: the Console sign-in (opencode.ai) and an OpenCode Go key. Every other credential
// belongs to another provider (OpenAI, Groq...) that OpenCode runs models with.
const OWN_INTEGRATIONS = new Set(['opencode', 'opencode-go']);

export const isOpenCodeAccountId = (id) => typeof id === 'string' && id.startsWith(ID_PREFIX);
const credentialId = (accountId) => {
  const id = String(accountId || '').slice(ID_PREFIX.length);
  if (!isOpenCodeAccountId(accountId) || !SAFE_ID.test(id)) throw Error('Choose an OpenCode account.');
  return id;
};
const safeId = (value, what) => {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) throw Error(`Choose a valid ${what}.`);
  return encodeURIComponent(value);
};
const cleanLabel = (value) => {
  const label = String(value ?? '')
    .trim()
    .slice(0, 60);
  return label || null;
};

// The three usage windows OpenCode reports for a subscription workspace, as rows the Accounts list draws.
export function openCodeLimitRows(data) {
  const go = data?.go;
  if (!go || typeof go !== 'object') return [];
  const rows = [];
  for (const [key, label] of [
    ['rolling', 'Rolling'],
    ['weekly', 'Weekly'],
    ['monthly', 'Monthly'],
  ]) {
    const item = go[key];
    if (!item || !Number.isFinite(item.percent)) continue;
    rows.push({
      label,
      usedPercent: Math.max(0, Math.min(100, Math.round(item.percent))),
      limited: item.limited === true,
      resetsAt: Number.isFinite(item.resetsAt) ? new Date(item.resetsAt).toISOString() : null,
    });
  }
  return rows;
}

export function createOpenCodeAccounts({ request, colourStore, palette }) {
  let integrationCache = { at: 0, list: [] };

  const loadColours = () => colourStore.load();
  const saveColours = (colours) => colourStore.save(colours);

  async function integrations() {
    if (Date.now() - integrationCache.at < INTEGRATION_TTL_MS && integrationCache.list.length)
      return integrationCache.list;
    const result = await request('GET', '/api/integration');
    const rows = Array.isArray(result?.data) ? result.data : [];
    const list = rows
      .filter((row) => typeof row?.id === 'string' && SAFE_ID.test(row.id))
      .map((row) => ({
        id: row.id,
        name: String(row.name || row.id),
        methods: (Array.isArray(row.methods) ? row.methods : [])
          .filter((method) => method?.type === 'key' || method?.type === 'oauth')
          .map((method) => ({ type: method.type, id: method.id || null, label: method.label || null })),
      }))
      .filter((row) => row.methods.length);
    integrationCache = { at: Date.now(), list };
    return list;
  }

  async function list() {
    const [result, known, colours] = await Promise.all([
      request('GET', '/api/credential').catch(() => null),
      integrations().catch(() => []),
      loadColours(),
    ]);
    const credentials = Array.isArray(result?.data)
      ? result.data.filter((row) => typeof row?.id === 'string' && SAFE_ID.test(row.id))
      : [];
    const names = new Map(known.map((row) => [row.id, row.name]));
    // Keep a colour only while its credential exists; give a new one the first palette colour nobody uses.
    const next = {};
    for (const credential of credentials) {
      const used = new Set(Object.values(next));
      next[credential.id] = HEX_COLOUR.test(colours[credential.id])
        ? colours[credential.id]
        : palette.find((colour) => !used.has(colour)) || palette[Object.keys(next).length % palette.length];
    }
    const taken = new Set(Object.values(next));
    const localColour = HEX_COLOUR.test(colours[LOCAL_COLOUR_KEY])
      ? colours[LOCAL_COLOUR_KEY]
      : palette.find((colour) => !taken.has(colour)) || palette[0];
    const localLabel = cleanLabel(colours[LOCAL_LABEL_KEY]) || 'OpenCode';
    next[LOCAL_COLOUR_KEY] = localColour;
    if (colours[LOCAL_LABEL_KEY]) next[LOCAL_LABEL_KEY] = colours[LOCAL_LABEL_KEY];
    if (JSON.stringify(next) !== JSON.stringify(colours)) await saveColours(next).catch(() => {});
    const accounts = credentials.map((credential) => ({
      id: ID_PREFIX + credential.id,
      provider: 'opencode',
      kind: KINDS[credential.value?.type] || 'external',
      integrationID: credential.integrationID,
      integrationName: names.get(credential.integrationID) || credential.integrationID,
      own: OWN_INTEGRATIONS.has(credential.integrationID),
      label: String(credential.label || names.get(credential.integrationID) || credential.integrationID).slice(0, 60),
      color: next[credential.id],
      active: credential.active === true,
    }));
    if (accounts.some((account) => account.own)) return accounts;
    const local = {
      id: LOCAL_ID,
      provider: 'opencode',
      kind: 'local',
      integrationID: 'opencode',
      integrationName: 'OpenCode',
      own: true,
      label: localLabel,
      color: localColour,
      active: true,
    };
    return [local, ...accounts];
  }

  async function update(accountId, { label, color }) {
    const isLocal = accountId === LOCAL_ID;
    const id = isLocal ? LOCAL_COLOUR_KEY : credentialId(accountId);
    if (label !== undefined) {
      const clean = cleanLabel(label);
      if (!clean) throw Error('Enter a name for this account.');
      if (isLocal) {
        const colours = await loadColours();
        colours[LOCAL_LABEL_KEY] = clean;
        await saveColours(colours);
      } else await request('PATCH', `/api/credential/${encodeURIComponent(id)}`, { label: clean });
    }
    if (color !== undefined) {
      if (!HEX_COLOUR.test(String(color))) throw Error('Choose a colour from the palette.');
      const colours = await loadColours();
      colours[id] = color;
      await saveColours(colours);
    }
    return (await list()).find((account) => account.id === accountId) || null;
  }

  async function activate(accountId) {
    if (accountId === LOCAL_ID) return;
    await request('POST', `/api/credential/${encodeURIComponent(credentialId(accountId))}/activate`);
  }

  async function remove(accountId) {
    if (accountId === LOCAL_ID) throw Error("OpenCode itself can't be removed.");
    const id = credentialId(accountId);
    await request('DELETE', `/api/credential/${encodeURIComponent(id)}`);
    const colours = await loadColours();
    if (id in colours) {
      delete colours[id];
      await saveColours(colours).catch(() => {});
    }
  }

  // A turn started from an account that is not the active one for its provider switches to it first.
  async function ensureActive(accountId) {
    if (!isOpenCodeAccountId(accountId) || accountId === LOCAL_ID) return false;
    const account = (await list()).find((entry) => entry.id === accountId);
    if (!account || account.active) return false;
    await activate(accountId);
    return true;
  }

  async function connectKey({ integrationID, key, label }) {
    const integration = safeId(integrationID, 'provider');
    if (typeof key !== 'string' || key.trim().length < 8 || key.length > 4096)
      throw Error('Paste the API key for this provider.');
    try {
      await request('POST', `/api/integration/${integration}/connect/key`, {
        key: key.trim(),
        label: cleanLabel(label),
      });
    } catch (error) {
      // A rejected key must not be repeated back from OpenCode's error text.
      throw Error(
        String(error.message || error)
          .split(key.trim())
          .join('…'),
      );
    }
  }

  async function beginOAuth({ integrationID, methodID, label }) {
    const integration = safeId(integrationID, 'provider');
    if (typeof methodID !== 'string' || !SAFE_ID.test(methodID)) throw Error('Choose a sign-in method.');
    const result = await request('POST', `/api/integration/${integration}/connect/oauth`, {
      methodID,
      label: cleanLabel(label),
    });
    const data = result?.data || {};
    return {
      attemptID: data.attemptID,
      url: data.url,
      instructions: data.instructions || '',
      mode: data.mode === 'code' ? 'code' : 'auto',
      expires: data.time?.expires ?? null,
    };
  }

  async function oauthStatus(integrationID, attemptID) {
    const result = await request(
      'GET',
      `/api/integration/${safeId(integrationID, 'provider')}/connect/oauth/${safeId(attemptID, 'sign-in attempt')}`,
    );
    const data = result?.data || {};
    return { status: data.status || 'failed', message: data.message || '' };
  }

  async function completeOAuth(integrationID, attemptID, code) {
    const body = typeof code === 'string' && code.trim() ? { code: code.trim().slice(0, 4096) } : {};
    await request(
      'POST',
      `/api/integration/${safeId(integrationID, 'provider')}/connect/oauth/${safeId(attemptID, 'sign-in attempt')}/complete`,
      body,
    );
  }

  async function cancelOAuth(integrationID, attemptID) {
    await request(
      'DELETE',
      `/api/integration/${safeId(integrationID, 'provider')}/connect/oauth/${safeId(attemptID, 'sign-in attempt')}`,
    );
  }

  async function limits() {
    const result = await request('GET', '/api/experimental/usage/limits');
    const rows = openCodeLimitRows(result?.data);
    return rows.length ? { integrationID: 'opencode', workspace: result.data.workspace?.name || null, rows } : null;
  }

  return {
    list,
    integrations,
    update,
    activate,
    remove,
    ensureActive,
    connectKey,
    beginOAuth,
    oauthStatus,
    completeOAuth,
    cancelOAuth,
    limits,
  };
}
