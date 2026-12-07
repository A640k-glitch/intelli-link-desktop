import { spawn } from 'node:child_process';
import readline from 'node:readline';

const child = spawn(process.execPath, ['companion/companion.mjs', '--ipc'], {
  cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
});
let nextId = 0;
const waiting = new Map();
readline.createInterface({ input: child.stdout }).on('line', line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'res') { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
  else if (msg.type === 'event' && msg.event !== 'chat-delta') console.log('EVENT', msg.event, JSON.stringify(msg.data).slice(0, 240));
});
child.stderr.on('data', () => {});
function call(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(new Error(`timeout ${path}`)), 60000);
    waiting.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ type: 'req', id, path, method, body: body ? JSON.stringify(body) : null }) + '\n');
  });
}
try {
  console.log('CONFIG', JSON.stringify(await call('/claude/config', 'POST', { permissionMode: 'acceptEdits' })).slice(0, 300));
  console.log('STATUS', JSON.stringify(await call('/claude/status?refresh=true')).slice(0, 600));
  const bad = await call('/claude/token', 'POST', { token: 'nope' });
  console.log('BAD TOKEN', bad.status, JSON.stringify(bad.body));
  const newChat = await call('/chat/new', 'POST', { cwd: process.cwd(), model: 'claude-opus' });
  console.log('NEW', newChat.status, JSON.stringify(newChat.body));
  const sent = await call('/chat', 'POST', { message: 'hello' });
  console.log('SEND', sent.status, JSON.stringify(sent.body));
  const state = await call('/chat');
  console.log('STATE', JSON.stringify(state.body).slice(0, 400));
} catch (error) {
  console.error('FAIL', error.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 1000);
}
