import { appendFileSync } from 'node:fs';
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin });
// Threads exist across processes; a thread is usable only once this process
// has started or resumed it, like the real app-server.
const loaded = new Set();
let started = 0;

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ id, result })}\n`);
}
function fail(id, message) {
  process.stdout.write(`${JSON.stringify({ id, error: { code: -32000, message } })}\n`);
}

rl.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message;
  if (!method || id === undefined) return;
  if (method === 'initialize') return reply(id, {});
  if (method === 'account/read') return reply(id, { account: { type: 'chatgpt', planType: 'free' } });
  if (method === 'model/list') return reply(id, { data: [{ id: 'mock-model', displayName: 'Mock Model' }] });
  if (method === 'thread/list') return reply(id, { data: [] });
  if (method === 'thread/start') {
    const threadId = `mock-thread-${Date.now()}`;
    loaded.add(threadId);
    return reply(id, { thread: { id: threadId, cwd: params?.cwd }, model: params?.model || 'mock-model' });
  }
  // MOCK_CODEX_WRITER_LOCK: every existing thread is open in another process.
  if (method === 'thread/resume' && process.env.MOCK_CODEX_WRITER_LOCK)
    return fail(id, `thread ${params?.threadId} already has an active writer`);
  if (method === 'thread/fork') {
    const threadId = `mock-fork-${Date.now()}`;
    loaded.add(threadId);
    return reply(id, {
      thread: { id: threadId, cwd: params?.cwd },
      model: params?.model || 'mock-model',
      cwd: params?.cwd,
    });
  }
  if (method === 'thread/resume') {
    loaded.add(params?.threadId);
    return reply(id, { thread: { id: params?.threadId, turns: [] } });
  }
  if (method === 'turn/start') {
    if (!loaded.has(params?.threadId)) return fail(id, `thread not found: ${params?.threadId}`);
    if (process.env.MOCK_CODEX_POLICIES) {
      const { approvalPolicy, approvalsReviewer, sandboxPolicy } = params;
      appendFileSync(
        process.env.MOCK_CODEX_POLICIES,
        JSON.stringify({ approvalPolicy, approvalsReviewer, sandboxPolicy }) + '\n',
      );
    }
    started += 1;
    reply(id, { turn: { id: `turn-${started}`, status: 'inProgress' } });
    const turnId = `turn-${started}`;
    setTimeout(
      () =>
        process.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { threadId: params?.threadId, turn: { id: turnId, status: 'completed' } } })}
`),
      50,
    );
    return;
  }
  return reply(id, {});
});
