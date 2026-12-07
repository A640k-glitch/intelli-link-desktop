import { spawn } from 'node:child_process';
import readline from 'node:readline';

const child = spawn(process.execPath, ['companion/companion.mjs', '--ipc'], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, INTELLI_LINK_IPC: '1' },
  windowsHide: true,
});

let nextId = 0;
const waiting = new Map();

readline.createInterface({ input: child.stdout }).on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { console.log('RAW', line); return; }
  if (msg.type === 'res') {
    const entry = waiting.get(msg.id);
    if (entry) {
      waiting.delete(msg.id);
      entry(msg);
    } else {
      console.log('UNMATCHED RES', msg.id);
    }
    return;
  }
  if (msg.type === 'event') {
    if (msg.event === 'chat-delta') return;
    console.log('EVENT', msg.event, JSON.stringify(msg.data).slice(0, 300));
  }
});

child.stderr.on('data', chunk => {
  const text = String(chunk).trim();
  if (text) console.log('LOG', text.slice(0, 400));
});

function call(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(new Error(`timeout ${path}`)), 60000);
    waiting.set(id, msg => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ type: 'req', id, path, method, body: body ? JSON.stringify(body) : null }) + '\n');
  });
}

try {
  const health = await call('/health');
  console.log('HEALTH', health.status, JSON.stringify(health.body).slice(0, 900));
  const providers = await call('/providers');
  console.log('PROVIDERS', providers.status, JSON.stringify(providers.body).slice(0, 1800));
  const account = await call('/codex-account');
  console.log('ACCOUNT', account.status, JSON.stringify(account.body).slice(0, 900));
  const chat = await call('/chat');
  console.log('CHAT', chat.status, JSON.stringify(chat.body).slice(0, 400));
  const newChat = await call('/chat/new', 'POST', { cwd: process.cwd() });
  console.log('NEW', newChat.status, JSON.stringify(newChat.body));
} catch (error) {
  console.error('FAIL', error.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 1500);
}
