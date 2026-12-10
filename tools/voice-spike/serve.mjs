// Throwaway Phase 0 harness. Serves the spike page and mints Gemini
// ephemeral tokens locally so the API key never reaches the browser.
//
//   npm run voice:spike
//
// The key is read from GEMINI_API_KEY or tools/voice-spike/.env (gitignored).
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const envFile = fileURLToPath(new URL('./.env', import.meta.url));
const port = Number(process.env.VOICE_SPIKE_PORT || 8901);
const host = '127.0.0.1';
const tokenEndpoint = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
const modelAllowlist = new Set([
  'gemini-3.8-live',
  'gemini-4-live',
  'gemini-3.8-live-extended-thinking',
  'gemini-3.1-flash-live-preview',
]);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function loadDotEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const eq = text.indexOf('=');
    if (eq < 1) continue;
    const key = text.slice(0, eq).trim();
    let value = text.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const dotenv = loadDotEnv(envFile);
const apiKey = (process.env.GEMINI_API_KEY || dotenv.GEMINI_API_KEY || '').trim();
const allowedOrigins = new Set([`http://${host}:${port}`, `http://localhost:${port}`]);

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000) throw new Error('Request body too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function mintToken(model) {
  if (!apiKey) {
    const error = new Error('GEMINI_API_KEY is not set. Put it in tools/voice-spike/.env or the environment.');
    error.status = 500;
    throw error;
  }
  if (!modelAllowlist.has(model)) {
    const error = new Error(`Model "${model}" is not in the spike allowlist.`);
    error.status = 400;
    throw error;
  }
  const now = Date.now();
  const expiresAt = new Date(now + 30 * 60 * 1000).toISOString();
  const newSessionExpireAt = new Date(now + 2 * 60 * 1000).toISOString();
  const started = performance.now();
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      uses: 1,
      expireTime: expiresAt,
      newSessionExpireTime: newSessionExpireAt,
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error('Gemini rejected the token request.');
    error.status = 502;
    error.detail = text.slice(0, 600);
    throw error;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const error = new Error('Gemini returned a non-JSON token response.');
    error.status = 502;
    error.detail = text.slice(0, 600);
    throw error;
  }
  const token = data.name || data.token;
  if (!token) {
    const error = new Error('Gemini token response did not contain a token name.');
    error.status = 502;
    error.detail = text.slice(0, 600);
    throw error;
  }
  return {
    token,
    model,
    expiresAt,
    newSessionExpireAt,
    mintMs: Math.round(performance.now() - started),
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      json(res, 403, { error: 'Origin not allowed.' });
      return;
    }

    if (url.pathname === '/api/health') {
      json(res, 200, { ok: true, hasKey: Boolean(apiKey), models: [...modelAllowlist] });
      return;
    }

    if (url.pathname === '/api/token') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'POST required.' });
        return;
      }
      if (req.headers['content-type'] !== 'application/json') {
        json(res, 415, { error: 'application/json required.' });
        return;
      }
      const body = await readJson(req);
      const result = await mintToken(String(body.model || 'gemini-3.8-live'));
      json(res, 200, result);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      json(res, 405, { error: 'Method not allowed.' });
      return;
    }

    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const file = normalize(join(root, pathname));
    if (!file.startsWith(normalize(root))) {
      json(res, 403, { error: 'Not found.' });
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, {
      'content-type': types[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    const missing = error.code === 'ENOENT' || error.code === 'EISDIR';
    json(res, error.status || (missing ? 404 : 500), {
      error: missing ? 'Not found.' : error.message || 'Voice spike request failed.',
      ...(error.detail ? { detail: error.detail } : {}),
    });
  }
});

server.listen(port, host, () => {
  console.log(`voice spike  http://${host}:${port}`);
  console.log(apiKey ? 'Gemini key: loaded (server-side only)' : 'Gemini key: MISSING — add tools/voice-spike/.env');
});
