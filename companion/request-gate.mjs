import { timingSafeEqual } from 'node:crypto';

const PUBLIC_PATHS = new Set(['/health']);
const PAIRING_PATHS = new Set(['/pair', '/pair-token', '/token']);
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

export function originAllowed(origin) {
  if (!origin) return true;
  if (origin.startsWith('tauri://')) return true;
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname.endsWith('.localhost') ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

// Every HTTP request is loopback because the server binds to 127.0.0.1, so
// loopback is not evidence of trust: only the session token is.
export function createRequestGate({ token, port, devPairing = false }) {
  const expected = Buffer.from(token);
  const hosts = new Set(LOOPBACK_HOSTS.map(host => `${host}:${port}`));

  function hasToken(value) {
    const given = Buffer.from(String(value || ''));
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  function check({ pathname, host, origin, token: given }) {
    if (!hosts.has(String(host || '').toLowerCase())) return { allow: false, status: 403 };
    if (!originAllowed(origin)) return { allow: false, status: 403 };
    if (PUBLIC_PATHS.has(pathname)) return { allow: true };
    if (PAIRING_PATHS.has(pathname)) return devPairing ? { allow: true } : { allow: false, status: 404 };
    return hasToken(given) ? { allow: true } : { allow: false, status: 401 };
  }

  return { check };
}
