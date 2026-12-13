const TAB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_NAVIGATION_PROTOCOLS = new Set(['http:', 'https:', 'about:', 'blob:']);

export function validateTabId(id) {
  if (typeof id !== 'string' || !TAB_ID_PATTERN.test(id)) {
    throw new Error('Invalid browser tab id.');
  }
  return `browser-${id}`;
}

export function validateBrowserUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Not a web address: empty URL');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new Error(`Not a web address: ${error.message}`);
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return parsed.href;
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  throw new Error(`The in-app browser opens http and https pages, not ${scheme}: links.`);
}

export function isAllowedBrowserNavigation(raw) {
  try {
    const parsed = new URL(raw);
    return ALLOWED_NAVIGATION_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function validateExternalUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('That address is not a valid URL');
  }
  const isWebUrl = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  const hasHost = Boolean(parsed.hostname);
  const hasCreds = Boolean(parsed.username || parsed.password);
  if (!isWebUrl || !hasHost || hasCreds) {
    throw new Error('Only valid HTTP and HTTPS links can be opened.');
  }
  return parsed.href;
}

export function clampZoomFactor(factor) {
  const num = Number(factor);
  if (!Number.isFinite(num)) return 1.0;
  return Math.min(1.6, Math.max(0.6, num));
}

export function clampHistoryDelta(delta) {
  const num = Number(delta);
  if (!Number.isFinite(num)) return 0;
  const int = Math.trunc(num);
  return Math.min(50, Math.max(-50, int));
}

export function normalizeBounds({ x = 0, y = 0, width = 1, height = 1 } = {}) {
  const safeNum = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  return {
    x: Math.round(safeNum(x)),
    y: Math.round(safeNum(y)),
    width: Math.max(1, Math.round(safeNum(width))),
    height: Math.max(1, Math.round(safeNum(height))),
  };
}

export function stripWindowsVerbatimPrefix(filePath) {
  const text = String(filePath ?? '');
  if (text.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${text.slice('\\\\?\\UNC\\'.length)}`;
  }
  if (text.startsWith('\\\\?\\')) {
    return text.slice('\\\\?\\'.length);
  }
  return text;
}
