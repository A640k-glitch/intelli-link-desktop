// Which providers cannot take new work right now, and what the user should be
// told once about it. Pure: the app feeds it each provider snapshot.

const defaultTime = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const wholeProvider = (block) => !block.model || block.key === block.provider;
const live = (block, now) => Number(block?.resetAt) > now;
const nameOf = (provider) => provider?.name || provider?.id || 'Provider';
const usable = (provider) => Boolean(provider?.chatReady || provider?.connected);

function blockWording(block, provider, formatTime) {
  const name = nameOf(provider);
  const when = Number.isFinite(Number(block.resetAt)) ? formatTime(block.resetAt) : '';
  const whole = wholeProvider(block);
  return {
    text: `${whole ? 'out of usage' : 'needs usage credits'}${when ? ` · resets ${when}` : ''}`,
    headline: whole ? `${name} is out of usage` : `${name}: ${block.model} needs usage credits`,
    reset: when ? ` It resets ${when}.` : '',
  };
}

// Why a model cannot be chosen now, or '' when it can.
export function providerBlocked(
  { providers = [], usageBlocks = [], now = Date.now(), formatTime = defaultTime },
  providerId,
  model,
) {
  const provider = providers.find((item) => item.id === providerId);
  const block = usageBlocks.find(
    (item) => live(item, now) && item.provider === providerId && (wholeProvider(item) || item.model === model),
  );
  if (block) return blockWording(block, provider || { id: providerId }, formatTime).text;
  if (provider && provider.installed === false) return 'not installed';
  if (provider && !usable(provider)) return 'unavailable';
  return '';
}

// Remembers what the user has already been told, so each change is announced
// once: a limit (per reset time), a provider going down, and either coming back.
export function createProviderAlerts({ now = Date.now, formatTime = defaultTime } = {}) {
  const wasUsable = new Set();
  const down = new Set();
  const limits = new Map();
  return {
    update({ providers = [], usageBlocks = [] }) {
      const time = now();
      const alerts = [];
      const byId = new Map(providers.map((provider) => [provider.id, provider]));
      const current = new Set();
      for (const block of usageBlocks) {
        if (!live(block, time)) continue;
        const id = `${block.key || block.provider}:${block.resetAt}`;
        current.add(id);
        if (limits.has(id)) continue;
        const provider = byId.get(block.provider) || { id: block.provider };
        const wording = blockWording(block, provider, formatTime);
        limits.set(id, { provider, whole: wholeProvider(block) });
        alerts.push({ id: `limit:${id}`, tone: 'err', message: `${wording.headline}.${wording.reset}` });
      }
      for (const [id, entry] of [...limits]) {
        if (current.has(id)) continue;
        limits.delete(id);
        if (entry.whole)
          alerts.push({ id: `limit-over:${id}`, tone: 'ok', message: `${nameOf(entry.provider)} can be used again.` });
      }
      for (const provider of providers) {
        if (provider.installed === false) continue;
        if (usable(provider)) {
          wasUsable.add(provider.id);
          if (down.delete(provider.id))
            alerts.push({ id: `up:${provider.id}`, tone: 'ok', message: `${nameOf(provider)} is available again.` });
        } else if (wasUsable.has(provider.id) && !down.has(provider.id)) {
          down.add(provider.id);
          alerts.push({
            id: `down:${provider.id}`,
            tone: 'err',
            message: `${nameOf(provider)} is unavailable.${provider.detail ? ` ${provider.detail}` : ''}`,
          });
        }
      }
      return alerts;
    },
  };
}
