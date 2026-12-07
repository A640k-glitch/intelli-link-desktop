// Claude subscription usage windows, read from Anthropic's OAuth usage
// endpoint (the data Claude Code's /usage shows) so the account popout can
// show the five-hour and weekly windows before any reply has reported them.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const WINDOWS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'];

export function currentClaudeUsage(limits, accountId) {
  return accountId && limits?.accountId === accountId ? limits : null;
}

export function mergeClaudeUsage(current, incoming) {
  const sameAccount = currentClaudeUsage(current, incoming.accountId) || {};
  return sameAccount.at && sameAccount.at > incoming.at
    ? { ...incoming, ...sameAccount }
    : { ...sameAccount, ...incoming };
}

// Claude Code's own sign-in on this PC. Only an unexpired access token is
// returned; the token never leaves this process except for the usage call.
export async function readClaudeCliToken({ home = homedir(), now = Date.now() } = {}) {
  let parsed;
  try { parsed = JSON.parse(await readFile(join(home, '.claude', '.credentials.json'), 'utf8')); }
  catch { return null; }
  const oauth = parsed?.claudeAiOauth;
  if (typeof oauth?.accessToken !== 'string' || !oauth.accessToken) return null;
  if (Number.isFinite(oauth.expiresAt) && oauth.expiresAt <= now) return null;
  return oauth.accessToken;
}

// The usage body as the account popout's limit rows: the same shape the
// companion builds from a reply's rate_limit_event, keyed by window.
export function parseClaudeUsage(body, { accountId = null, now = new Date() } = {}) {
  if (!body || typeof body !== 'object') return null;
  const limits = {};
  for (const key of WINDOWS) {
    const item = body[key];
    if (!item || typeof item !== 'object') continue;
    const utilization = Number(item.utilization);
    const usedPercent = Number.isFinite(utilization) ? Math.max(0, Math.min(100, Math.round(utilization))) : null;
    const resetsAt = item.resets_at ? new Date(item.resets_at) : null;
    limits[key] = {
      status: usedPercent != null && usedPercent >= 100 ? 'rejected' : 'allowed',
      resetsAt: resetsAt && Number.isFinite(resetsAt.getTime()) ? resetsAt.toISOString() : null,
      usedPercent,
    };
  }
  if (!Object.keys(limits).length) return null;
  return { ...limits, accountId, at: now.toISOString(), source: 'usage' };
}

export async function fetchClaudeUsage(token, { fetch = globalThis.fetch, timeoutMs = 8000, accountId = null } = {}) {
  if (!token) return null;
  const response = await fetch(CLAUDE_USAGE_URL, {
    headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Claude usage request failed (${response.status})`);
  return parseClaudeUsage(await response.json(), { accountId });
}
