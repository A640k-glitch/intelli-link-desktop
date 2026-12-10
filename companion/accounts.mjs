import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSecret, writeSecret } from './secret-file.mjs';

// Every provider account the user connects: a Claude subscription or API key,
// a ChatGPT sign-in, an OpenAI key. The list holds labels and colours only;
// each credential is sealed in its own file.
const PALETTE = ['#c6f47c', '#7dd3c0', '#b9a6ff', '#f0c37a', '#60a5fa', '#f2776b', '#f9a8d4', '#a3e635'];
const PROVIDERS = new Set(['claude', 'codex']);
const KINDS = new Set(['subscription', 'api_key', 'chatgpt', 'cli']);

export function createAccountStore(dir) {
  const file = join(dir, 'accounts.json');
  const secretFile = (id) => join(dir, 'accounts', `${id}.secret`);

  async function load() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      return {
        accounts: Array.isArray(data.accounts) ? data.accounts : [],
        active: data.active || {},
        colours: data.colours && typeof data.colours === 'object' ? data.colours : {},
      };
    } catch {
      return { accounts: [], active: {}, colours: {} };
    }
  }
  async function save(data) {
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify(data, null, 2), 'utf8');
  }
  const publicAccount = (account, data) => ({ ...account, active: data.active[account.provider] === account.id });

  function defaultLabel(provider, kind, email, secret) {
    if (email) return email;
    if (kind === 'api_key') return `API key ····${String(secret).slice(-4)}`;
    return provider === 'claude' ? 'Claude subscription' : 'ChatGPT account';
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
    async add({ provider, kind, secret, email = null, label = null, color = null, fingerprint = null }) {
      if (!PROVIDERS.has(provider) || !KINDS.has(kind)) throw Error('Choose a supported provider account.');
      if (typeof secret !== 'string' || secret.trim().length < 8) throw Error('The account credential is missing.');
      const data = await load();
      // Signing in to the same email again refreshes that account instead of duplicating it.
      const existing = data.accounts.find(
        (entry) =>
          entry.provider === provider &&
          entry.kind === kind &&
          ((email && entry.email === email) || (fingerprint && entry.fingerprint === fingerprint)),
      );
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
      await writeSecret(secretFile(account.id), secret.trim());
      if (!existing) data.accounts.push(account);
      if (!data.active[provider]) data.active[provider] = account.id;
      await save(data);
      return publicAccount(account, data);
    },
    async update(id, patch = {}) {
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
    },
    async setActive(provider, id) {
      const data = await load();
      if (!data.accounts.some((entry) => entry.id === id && entry.provider === provider))
        throw Error('This account no longer exists.');
      data.active[provider] = id;
      await save(data);
    },
    async remove(id) {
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
    },
    // Colours for accounts another program owns (OpenCode credentials), keyed by their id.
    async colours() {
      return (await load()).colours;
    },
    async saveColours(colours) {
      const data = await load();
      data.colours = colours;
      await save(data);
    },
    secret(id) {
      return readSecret(secretFile(id));
    },
    palette: PALETTE,
  };
}
