#!/usr/bin/env node
/* Preview-only mock companion.
   Serves the static frontend and a realistic API on the same origin so the
   browser preview can exercise populated sessions, chat and voice states.
   Not part of the packaged app. */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'src');
const port = Number(process.env.MOCK_PORT || 4175);
const now = Date.now();
const ago = minutes => new Date(now - minutes * 60000).toISOString();

const threads = [
  { id: 'th_9f2c41a8', name: 'Polish Intelli-Link window chrome', cwd: 'C:\\Users\\USER\\Documents\\Codex\\2026-11-15\\for-the-x20', updatedAt: ago(4), status: 'active' },
  { id: 'th_71d0be34', name: 'Wire the companion bridge', cwd: 'C:\\Users\\USER\\Documents\\Codex\\2026-11-15\\for-the-x20\\work\\factory-control', updatedAt: ago(38), status: 'active' },
  { id: 'th_2ab5f7c1', name: 'Voice wake listener tuning', cwd: 'C:\\Users\\USER\\Documents\\Codex\\2026-11-15\\for-the-x20\\work\\factory-control', updatedAt: ago(190), status: 'idle' },
  { id: 'th_c84e09d2', name: 'Agent workspace information architecture', cwd: 'C:\\Users\\USER\\Documents\\Codex\\2026-11-14\\agent-ui', updatedAt: ago(1500), status: 'idle' },
  { id: 'th_13ba6e57', name: 'Icon pipeline and transparency', cwd: 'C:\\Users\\USER\\AppData\\Local\\Temp\\opencode\\intelli-link-desktop\\tools', updatedAt: ago(2900), status: 'idle' },
  { id: 'th_5d90c2f0', name: 'Session log parser review', cwd: 'C:\\Users\\USER\\Documents\\Codex\\2026-11-15\\for-the-x20\\work\\factory-control', updatedAt: ago(7300), status: 'idle' },
];

const conversations = {
  th_9f2c41a8: {
    state: 'active',
    usage: { total: 184320, lastInput: 42500, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'The window still reads like a black panel. Make it feel like frosted glass.', timestamp: ago(26) },
      { role: 'agent', text: 'I moved the shell onto a layered acrylic surface: a translucent base, a top-left specular highlight, and a soft lime bloom behind the sidebar. The frame is now frameless with custom controls, so the glass runs edge to edge.', timestamp: ago(22) },
      { role: 'user', text: 'Keep the green accent but make the cards feel more expensive.', timestamp: ago(17) },
      { role: 'agent', text: 'Cards now use a 158° gradient with a 1px inner highlight and 24px backdrop blur. I also tightened the type scale and moved Settings to the sidebar footer.', timestamp: ago(13) },
      { role: 'system', text: 'Applied 14 style edits · 0 errors · 0 warnings', timestamp: ago(9) },
      { role: 'agent', text: 'Window chrome is rebuilt. Ready for a packaging pass whenever you are.', timestamp: ago(4) },
    ],
  },
  th_71d0be34: {
    state: 'active',
    usage: { total: 96780, lastInput: 21800, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'The desktop window cannot call the companion because of origin rules. Fix it without weakening the companion.', timestamp: ago(64) },
      { role: 'agent', text: 'I routed every request through a Rust command instead of the webview. The companion only ever sees a loopback request from the desktop process, so its CORS allow-list stays exactly as strict as before.', timestamp: ago(58) },
      { role: 'user', text: 'Keep the browser preview usable too.', timestamp: ago(47) },
      { role: 'agent', text: 'The frontend falls back to fetch when the Tauri API is absent. In the packaged app the proxy handles it; in a plain browser the preview still works when the server allows the origin.', timestamp: ago(41) },
      { role: 'system', text: 'cargo check · finished in 4.2s · 0 warnings', timestamp: ago(38) },
    ],
  },
  th_2ab5f7c1: {
    state: 'idle',
    usage: { total: 48120, lastInput: 12400, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'The wake phrase fires twice when I pause between words.', timestamp: ago(220) },
      { role: 'agent', text: 'I added a 900ms debounce around the listener and kept the phrase match fuzzy on the second syllable. Re-test with a deliberate pause mid-phrase.', timestamp: ago(205) },
      { role: 'system', text: 'listening stopped · transcript saved · 0 errors', timestamp: ago(190) },
    ],
  },
  th_c84e09d2: {
    state: 'idle',
    usage: { total: 312400, lastInput: 54100, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'Map the pages an agent workspace actually needs.', timestamp: ago(1600) },
      { role: 'agent', text: 'Home for orientation, Sessions for live work, Tools for the registry, Chat for direct conversation, Voice for hands-free control, Feedback for steering, plus Settings, Profile and a setup Guide. Nine pages, each with one job.', timestamp: ago(1560) },
    ],
  },
  th_13ba6e57: {
    state: 'idle',
    usage: { total: 22040, lastInput: 8100, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'The screenshot logo has a background. I need the original high-res mark on dark glass.', timestamp: ago(3000) },
      { role: 'agent', text: 'I flood-filled the original 1254px source from the edges, eroded the alpha by 2px, and exported a 768px transparent mark. Verified clean at 24, 40, 72 and 160px on the dark surface.', timestamp: ago(2960) },
      { role: 'system', text: 'wrote mascot-ui.png · icon.ico · 7 sizes', timestamp: ago(2900) },
    ],
  },
  th_5d90c2f0: {
    state: 'idle',
    usage: { total: 148900, lastInput: 33200, contextWindow: 200000 },
    messages: [
      { role: 'user', text: 'Review the session log parser for anything that could stall the bridge.', timestamp: ago(7400) },
      { role: 'agent', text: 'The parser reads only the tail of each rollout file and caps messages at 60. The one risk is a truncated final line during an active write; I wrapped the parse in a try/catch and skip malformed lines instead of failing the request.', timestamp: ago(7360) },
    ],
  },
};

const capabilities = [
  { id: 'skill-review', name: 'Code Review', type: 'skill', description: 'Reads the current diff and reports risky changes before they ship.', source: 'Local skills', status: 'active' },
  { id: 'tool-playwright', name: 'Playwright', type: 'tool', description: 'Drives a real Chromium window for UI verification and screenshots.', source: 'Codex tools', status: 'active' },
  { id: 'plugin-figma', name: 'Figma Bridge', type: 'plugin', description: 'Pulls frames and tokens from a Figma file into the workspace.', source: 'Plugins', status: 'active' },
  { id: 'skill-release', name: 'Release Packager', type: 'skill', description: 'Builds the Windows installer and checks the output before signing.', source: 'Local skills', status: 'active' },
  { id: 'tool-index', name: 'Session Index', type: 'tool', description: 'Queries the local Codex session database for history and usage.', source: 'Codex tools', status: 'active' },
  { id: 'plugin-voice', name: 'Voice Capture', type: 'plugin', description: 'Streams microphone audio into the local wake listener.', source: 'Plugins', status: 'active' },
  { id: 'skill-docs', name: 'Docs Writer', type: 'skill', description: 'Turns a finished change into a short, human changelog.', source: 'Local skills', status: 'active' },
  { id: 'tool-clipboard', name: 'Clipboard Actions', type: 'tool', description: 'Copies session IDs, paths and diffs with one click.', source: 'Codex tools', status: 'active' },
];

const chat = {
  threadId: 'th_9f2c41a8',
  model: 'gpt-5.1-codex',
  state: 'idle',
  messages: [
    { role: 'user', text: 'Give me the short version of where the desktop shell stands.' },
    { role: 'agent', text: 'The shell is complete: custom titlebar, acrylic window, collapsible sidebar, nine pages, session steering and voice controls. The remaining work is packaging and a visual pass on the real window.' },
    { role: 'user', text: 'What still feels off?' },
    { role: 'agent', text: 'Two things. Cards read slightly flat in the browser preview because acrylic is unavailable there, and the Guide page needed more substance — I added what the companion unlocks, plus troubleshooting.' },
  ],
};

const voice = {
  listening: false,
  transcript: 'Remind me to test the installer on the second machine before sharing it.',
  conversationActive: false,
};

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const json = (res, data, status = 200) => {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Factory-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  const route = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Factory-Token',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  if (route === '/threads') return json(res, threads);
  if (route === '/live') {
    const id = url.searchParams.get('id') || threads[0].id;
    const convo = conversations[id] || { state: 'idle', usage: {}, messages: [] };
    return json(res, {
      messages: convo.messages,
      tokensUsed: convo.usage.total || 0,
      usage: convo.usage,
      observedState: convo.state,
      source: 'local session log',
      observedAt: new Date().toISOString(),
    });
  }
  if (route === '/capabilities') return json(res, capabilities);
  if (route === '/chat' && req.method === 'GET') {
    if (chat.state === 'idle') return json(res, chat);
    return json(res, chat);
  }
  if (route === '/chat' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (payload.message) {
        chat.messages.push({ role: 'user', text: String(payload.message) });
        chat.state = 'working';
        setTimeout(() => {
          chat.messages.push({ role: 'agent', text: 'On it — the mock companion is echoing this back so the populated state stays visible in preview.' });
          chat.state = 'idle';
        }, 400);
      }
    } catch {}
    return json(res, { ok: true });
  }
  if (route === '/feedback' && req.method === 'POST') {
    for await (const _ of req) { /* drain */ }
    return json(res, { ok: true, detail: 'Feedback queued for the selected session' });
  }
  if (route === '/voice' && req.method === 'GET') return json(res, voice);
  if (route === '/voice/start' && req.method === 'POST') {
    for await (const _ of req) { /* drain */ }
    voice.listening = true;
    voice.conversationActive = true;
    return json(res, { ok: true });
  }
  if (route === '/voice/stop' && req.method === 'POST') {
    for await (const _ of req) { /* drain */ }
    voice.listening = false;
    voice.conversationActive = false;
    return json(res, { ok: true });
  }

  const rel = normalize(route === '/' ? 'index.html' : route.replace(/^\/+/, ''));
  if (rel.startsWith('..')) { res.writeHead(403); res.end('forbidden'); return; }
  const file = join(root, rel);
  try {
    let body = await readFile(file);
    if (extname(file) === '.html') {
      const bootstrap = `<script>try{sessionStorage.setItem('factory-token','preview-token');localStorage.setItem('il-base',location.origin);localStorage.setItem('il-name','AK');localStorage.setItem('il-role','Personal workspace');}catch(e){}</script>`;
      body = Buffer.from(String(body).replace('<link rel="stylesheet"', `${bootstrap}<link rel="stylesheet"`));
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Mock companion + preview at http://127.0.0.1:${port}`);
});
