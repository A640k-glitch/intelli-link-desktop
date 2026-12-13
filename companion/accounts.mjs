import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSecret, writeSecret } from './secret-file.mjs';

// Every provider account the user connects: a Claude subscription or API key,
// a ChatGPT sign-in, an OpenAI key, or a Google Antigravity subscription. The
// list holds labels and colours only; each credential is sealed in its own file.
const PALETTE = ['#c6f47c', '#7dd3c0', '#b9a6ff', '#f0c37a', '#60a5fa', '#f2776b', '#f9a8d4', '#a3e635'];
const PROVIDERS = new Set(['claude', 'codex', 'antigravity']);
const KINDS = new Set(['subscription', 'api_key', 'chatgpt', 'cli', 'google']);

function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function codexAuthIdentity(auth = null, rpcAccount = null) {
  const idPayload = decodeJwtPayload(auth?.tokens?.id_token);
  const accessPayload = decodeJwtPayload(auth?.tokens?.access_token);
  const idAuth = idPayload?.['https://api.openai.com/auth'];
  const accessAuth = accessPayload?.['https://api.openai.com/auth'];
  const rawEmail = rpcAccount?.email || idPayload?.email || accessPayload?.email || null;
  const email = typeof rawEmail === 'string' && rawEmail.trim() ? rawEmail.trim() : null;
  const rawAccountId =
    rpcAccount?.accountId ||
    rpcAccount?.account_id ||
    rpcAccount?.id ||
    auth?.tokens?.account_id ||
    auth?.tokens?.accountId ||
    idAuth?.chatgpt_account_id ||
    idAuth?.chatgpt_user_id ||
    idPayload?.sub ||
    accessAuth?.chatgpt_account_id ||
    accessAuth?.chatgpt_user_id ||
    accessPayload?.sub ||
    null;
  const accountId = typeof rawAccountId === 'string' && rawAccountId.trim() ? rawAccountId.trim().toLowerCase() : null;
  return {
    email,
    accountId,
    fingerprint: accountId ? `chatgpt:${accountId}` : null,
  };
}

function sameEmail(a, b) {
  return Boolean(a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase());
}

function dedupeAccounts(data) {
  let changed = false;
  const active = data.active || {};
  const kept = [];

  const isRenamedChatgpt = (entry) =>
    entry.provider === 'codex' && entry.kind === 'chatgpt' && entry.label !== 'ChatGPT account';

  for (const entry of data.accounts) {
    const matchIndex = kept.findIndex(
      (other) =>
        other.provider === entry.provider &&
        other.kind === entry.kind &&
        (sameEmail(other.email, entry.email) || (entry.fingerprint && other.fingerprint === entry.fingerprint)),
    );
    if (matchIndex < 0) {
      kept.push(entry);
      continue;
    }
    changed = true;
    const other = kept[matchIndex];
    const preferEntry =
      (isRenamedChatgpt(entry) && !isRenamedChatgpt(other)) ||
      (isRenamedChatgpt(entry) === isRenamedChatgpt(other) &&
        active[entry.provider] === entry.id &&
        active[other.provider] !== other.id);
    const winner = preferEntry ? entry : other;
    const loser = preferEntry ? other : entry;
    if (!winner.email && loser.email) winner.email = loser.email;
    if (!winner.fingerprint && loser.fingerprint) winner.fingerprint = loser.fingerprint;
    if (active[winner.provider] === loser.id) active[winner.provider] = winner.id;
    kept[matchIndex] = winner;
  }

  const chatgptEntries = kept.filter((entry) => entry.provider === 'codex' && entry.kind === 'chatgpt');
  if (chatgptEntries.length > 1) {
    const isUnnamedDup = (entry) =>
      entry.provider === 'codex' &&
      entry.kind === 'chatgpt' &&
      !entry.email &&
      !entry.fingerprint &&
      entry.label === 'ChatGPT account';
    const unnamed = chatgptEntries.filter(isUnnamedDup);
    if (unnamed.length) {
      const namedOrIdentified = chatgptEntries.filter((entry) => !isUnnamedDup(entry));
      const survivor =
        namedOrIdentified.find((entry) => active.codex === entry.id) ||
        namedOrIdentified.find((entry) => entry.label !== 'ChatGPT account') ||
        namedOrIdentified[0] ||
        unnamed.find((entry) => active.codex === entry.id) ||
        unnamed[0];
      const dropIds = new Set(unnamed.filter((entry) => entry.id !== survivor.id).map((entry) => entry.id));
      if (dropIds.size) {
        changed = true;
        if (dropIds.has(active.codex)) active.codex = survivor.id;
        data.accounts = kept.filter((entry) => !dropIds.has(entry.id));
        data.active = active;
        return changed;
      }
    }
  }

  if (changed) {
    data.accounts = kept;
    data.active = active;
  }
  return changed;
}

export function createAccountStore(dir) {
  const file = join(dir, 'accounts.json');
  const secretFile = (id) => join(dir, 'accounts', `${id}.secret`);
  let writeChain = Promise.resolve();
  const serialized = (fn) => {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  };

  async function load() {
    let data;
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      data = {
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        active: parsed.active || {},
        colours: parsed.colours && typeof parsed.colours === 'object' ? parsed.colours : {},
      };
    } catch {
      return { accounts: [], active: {}, colours: {} };
    }
    if (dedupeAccounts(data)) {
      await save(data).catch(() => {});
    }
    return data;
  }
  async function save(data) {
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify(data, null, 2), 'utf8');
  }
  const publicAccount = (account, data) => ({ ...account, active: data.active[account.provider] === account.id });

  function defaultLabel(provider, kind, email, secret) {
    if (email) return email;
    if (kind === 'api_key') return `API key ····${String(secret).slice(-4)}`;
    if (provider === 'antigravity') return 'Antigravity subscription';
    return provider === 'claude' ? 'Claude subscription' : 'ChatGPT account';
  }

  function findExisting(data, { provider, kind, email, fingerprint }) {
    const exact = data.accounts.find(
      (entry) =>
        entry.provider === provider &&
        entry.kind === kind &&
        (sameEmail(entry.email, email) || (fingerprint && entry.fingerprint === fingerprint)),
    );
    if (exact) return exact;
    if (provider === 'codex' && kind === 'chatgpt') {
      const legacy = data.accounts.filter(
        (entry) => entry.provider === 'codex' && entry.kind === 'chatgpt' && !entry.email && !entry.fingerprint,
      );
      if (legacy.length) {
        return (
          legacy.find((entry) => entry.label !== 'ChatGPT account') ||
          legacy.find((entry) => data.active.codex === entry.id) ||
          legacy[0]
        );
      }
      if (!email && !fingerprint) {
        const existingChatgpt = data.accounts.filter((entry) => entry.provider === 'codex' && entry.kind === 'chatgpt');
        return existingChatgpt.find((entry) => data.active.codex === entry.id) || existingChatgpt[0] || null;
      }
    }
    return null;
  }

  return {
    async list(provider = null) {
      const data = await load();
      return data.accounts
        .filter((account) => !provider || account.provider === provider)
        .map((account) => publicAccount(account, data));
    },
    async active(provider) {
      const data = await load();
      const account =
        data.accounts.find((entry) => entry.id === data.active[provider]) ||
        data.accounts.find((entry) => entry.provider === provider);
      return account ? publicAccount(account, data) : null;
    },
    async get(id) {
      const data = await load();
      const account = data.accounts.find((entry) => entry.id === id);
      return account ? publicAccount(account, data) : null;
    },
    add({ provider, kind, secret, email = null, label = null, color = null, fingerprint = null }) {
      return serialized(async () => {
        if (!PROVIDERS.has(provider) || !KINDS.has(kind)) throw Error('Choose a supported provider account.');
        if (typeof secret !== 'string' || secret.trim().length < 8) throw Error('The account credential is missing.');
        const data = await load();
        // Signing in to the same email/account again refreshes that account instead of duplicating it.
        const existing = findExisting(data, { provider, kind, email, fingerprint });
        const used = new Set(data.accounts.map((entry) => entry.color));
        const account = existing || {
          id: randomUUID(),
          provider,
          kind,
          email: email || null,
          fingerprint: fingerprint || null,
          label: (label || defaultLabel(provider, kind, email, secret.trim())).slice(0, 60),
          color: color || PALETTE.find((entry) => !used.has(entry)) || PALETTE[data.accounts.length % PALETTE.length],
          createdAt: new Date().toISOString(),
        };
        if (existing) {
          if (email && !existing.email) existing.email = email;
          if (fingerprint && !existing.fingerprint) existing.fingerprint = fingerprint;
        }
        await writeSecret(secretFile(account.id), secret.trim());
        if (!existing) data.accounts.push(account);
        if (!data.active[provider]) data.active[provider] = account.id;
        await save(data);
        return publicAccount(account, data);
      });
    },
    ensure({ provider, kind, email = null, label = null, color = null, fingerprint = null }) {
      return serialized(async () => {
        if (!PROVIDERS.has(provider) || !KINDS.has(kind)) throw Error('Choose a supported provider account.');
        const data = await load();
        const existing = data.accounts.find(
          (entry) =>
            entry.provider === provider &&
            entry.kind === kind &&
            (!email && !fingerprint
              ? true
              : sameEmail(entry.email, email) ||
                (fingerprint && entry.fingerprint === fingerprint) ||
                (!entry.email && !entry.fingerprint)),
        );
        if (existing) {
          let dirty = false;
          if (email && !existing.email) {
            existing.email = email;
            dirty = true;
          }
          if (fingerprint && !existing.fingerprint) {
            existing.fingerprint = fingerprint;
            dirty = true;
          }
          if (!data.active[provider]) {
            data.active[provider] = existing.id;
            dirty = true;
          }
          if (dirty) await save(data);
          return publicAccount(existing, data);
        }
        const used = new Set(data.accounts.map((entry) => entry.color));
        const account = {
          id: randomUUID(),
          provider,
          kind,
          email: email || null,
          fingerprint: fingerprint || null,
          label: (label || defaultLabel(provider, kind, email, '')).slice(0, 60),
          color: color || PALETTE.find((entry) => !used.has(entry)) || PALETTE[data.accounts.length % PALETTE.length],
          createdAt: new Date().toISOString(),
        };
        data.accounts.push(account);
        if (!data.active[provider]) data.active[provider] = account.id;
        await save(data);
        return publicAccount(account, data);
      });
    },
    update(id, patch = {}) {
      return serialized(async () => {
        const data = await load();
        const account = data.accounts.find((entry) => entry.id === id);
        if (!account) throw Error('This account no longer exists.');
        if (patch.label !== undefined) {
          const label = String(patch.label).trim().slice(0, 60);
          if (!label) throw Error('Enter a name for this account.');
          account.label = label;
        }
        if (patch.color !== undefined) {
          if (!/^#[0-9a-f]{6}$/i.test(String(patch.color))) throw Error('Choose a colour from the palette.');
          account.color = patch.color;
        }
        if (patch.email !== undefined) account.email = patch.email || null;
        await save(data);
        return publicAccount(account, data);
      });
    },
    setActive(provider, id) {
      return serialized(async () => {
        const data = await load();
        if (!data.accounts.some((entry) => entry.id === id && entry.provider === provider))
          throw Error('This account no longer exists.');
        data.active[provider] = id;
        await save(data);
      });
    },
    remove(id) {
      return serialized(async () => {
        const data = await load();
        const account = data.accounts.find((entry) => entry.id === id);
        if (!account) return;
        data.accounts = data.accounts.filter((entry) => entry.id !== id);
        if (data.active[account.provider] === id) {
          const next = data.accounts.find((entry) => entry.provider === account.provider);
          if (next) data.active[account.provider] = next.id;
          else delete data.active[account.provider];
        }
        await save(data);
        await rm(secretFile(id), { force: true });
      });
    },
    // Colours for accounts another program owns (OpenCode credentials), keyed by their id.
    async colours() {
      return (await load()).colours;
    },
    saveColours(colours) {
      return serialized(async () => {
        const data = await load();
        data.colours = colours;
        await save(data);
      });
    },
    secret(id) {
      return readSecret(secretFile(id));
    },
    palette: PALETTE,
  };
}
