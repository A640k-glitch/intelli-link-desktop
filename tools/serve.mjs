import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const port = Number(process.env.PORT || 8899);
const companionPort = Number(process.env.INTELLI_LINK_PREVIEW_COMPANION_PORT || 4174);
if (!Number.isInteger(companionPort) || companionPort < 1 || companionPort > 65535) {
  throw new Error('Invalid preview companion port.');
}
const companionOrigin = 'http://127.0.0.1:' + companionPort;
const previewMode = process.env.INTELLI_LINK_PREVIEW_STATE_DIR
  ? '<meta name="intellilink-preview-mode" content="isolated">' : '';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

let starting;
async function startService() {
  const healthy = async () => {
    try { return (await fetch(companionOrigin + '/health',{signal:AbortSignal.timeout(1500)})).ok; }
    catch { return false; }
  };
  if (await healthy()) return;
  const companionDir = fileURLToPath(new URL('../companion/', import.meta.url));
  const child = spawn(process.execPath,['companion.mjs'],{
    cwd: companionDir, stdio:'ignore', windowsHide:true,
    env:{...process.env, INTELLI_LINK_PORT:String(companionPort), INTELLI_LINK_DEV_PAIRING:'1', INTELLI_LINK_PREVIEW_PORT:String(port)},
  });
  let failure;
  child.on('error', error => { failure = error; });
  for (let i=0;i<40;i++) {
    if (await healthy()) return;
    if (failure || child.exitCode !== null) throw Error('Local service exited during startup.');
    await new Promise(resolve => setTimeout(resolve,250));
  }
  throw Error('Local service timed out during startup.');
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/preview/start') {
      const isLoopbackHost = ['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host);
      if (req.method !== 'POST' || !isLoopbackHost || req.headers['content-type'] !== 'application/json') {
        res.writeHead(403).end(); return;
      }
      starting ??= startService().finally(() => { starting = null; });
      try { await starting; res.writeHead(200,{'Content-Type':'application/json'}).end('{"ready":true}'); }
      catch (error) { res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (pathname === '/') pathname = '/index.html';
    const file = normalize(join(root, pathname));
    if (!file.startsWith(normalize(root))) throw new Error('nope');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(pathname === '/index.html'
      ? data.toString('utf8').replace('<head>', '<head><meta name="intellilink-companion" content="' + companionOrigin + '">' + previewMode)
      : data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`preview http://127.0.0.1:${port}`);
  startService().catch(err => console.error('Companion auto-start error:', err));
});
