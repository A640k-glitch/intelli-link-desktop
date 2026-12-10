// Remembers that a provider (or one of its models) is out of usage, so new
// runs and chat turns are refused up front with the provider's own message
// instead of starting and failing.
//
// A Codex limit belongs to the whole ChatGPT account and is also read from the
// account's rate limits, so it blocks before any run fails. A Claude "requires
// usage credits" refusal belongs to that one model. A block ends at the time
// the message names, after a fallback period, or when the account changes.
// Blocks are saved, so a restart does not forget them.

const LIMIT = /usage limit|rate limit|quota|requires (?:usage )?credits|too many requests|out of (?:credits|tokens|messages)|credit balance/i;
const CREDITS = /requires (?:usage )?credits|out of credits|credit balance/i;
const DAY = 24 * 60 * 60 * 1000;

export function usageLimitReset(message, now = Date.now()) {
  const match = /try again at (\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(String(message || ''));
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3]) hour = (hour % 12) + (match[3].toUpperCase() === 'PM' ? 12 : 0);
  const at = new Date(now);
  at.setHours(hour, Number(match[2]), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

function keyFor(provider, model, message) {
  if (provider === 'claude' && CREDITS.test(message || '')) return `claude:${model || 'default'}`;
  return provider;
}

function rateWindows(limits) {
  const source = limits?.rateLimits || limits;
  return ['primary', 'secondary'].map(key => source?.[key]).filter(Boolean);
}

export function createUsageGate({ now = Date.now, fallbackMs = 30 * 60 * 1000, load = () => [], save = () => {} } = {}) {
  const blocks = new Map();
  for (const block of (() => { try { return load() || []; } catch { return []; } })()) {
    if (block?.key && block.resetAt > now()) blocks.set(block.key, block);
  }
  const persist = () => { try { save([...blocks.values()]); } catch {} };
  function live(key) {
    const block = blocks.get(key);
    if (!block) return null;
    if (block.resetAt <= now()) { blocks.delete(key); persist(); return null; }
    return block;
  }
  function clear(provider) {
    let changed = false;
    for (const key of [...blocks.keys()]) if (key === provider || key.startsWith(`${provider}:`)) { blocks.delete(key); changed = true; }
    if (changed) persist();
  }
  return {
    record({ provider, model, error }) {
      const message = typeof error === 'string' ? error : error?.message;
      if (!provider || !message || !LIMIT.test(message)) return false;
      const resetAt = usageLimitReset(message, now()) ?? now() + (CREDITS.test(message) ? DAY : fallbackMs);
      const key = keyFor(provider, model, message);
      blocks.set(key, { key, error: message, resetAt, provider, model: model || null });
      persist();
      return true;
    },
    // Codex reports how much of each window is used: a full window blocks
    // Codex until it resets, and spare capacity in every window lifts it.
    observeRateLimits(limits) {
      const windows = rateWindows(limits);
      if (!windows.length) return;
      // Paid credits keep Codex usable after a window fills.
      const credits = (limits?.rateLimits || limits)?.credits;
      if (credits?.unlimited || credits?.hasCredits) { clear('codex'); return; }
      const full = windows.find(item => Number(item.usedPercent ?? item.used_percent ?? 0) >= 100);
      if (!full) { clear('codex'); return; }
      const resetsAt = Number(full.resetsAt ?? full.resets_at) * 1000;
      const resetAt = Number.isFinite(resetsAt) && resetsAt > now() ? resetsAt : now() + fallbackMs;
      const when = new Date(resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      blocks.set('codex', { key: 'codex', error: `You’ve used your Codex usage limit. Try again at ${when}, or choose a Claude or OpenCode model.`, resetAt, provider: 'codex', model: null });
      persist();
    },
    check({ provider, model }) {
      return live(provider) || live(`${provider}:${model || 'default'}`) || null;
    },
    clear,
    list() { return [...blocks.keys()].map(live).filter(Boolean); },
  };
}
