/*
 * Intelli-Link companion
 * ----------------------
 * The private local runtime for the Intelli-Link desktop app.
 *
 * In desktop mode the app starts this file with `--ipc`. It then speaks
 * newline-delimited JSON over stdin/stdout: no listening port, no browser
 * token, no localhost step. The same file still understands `npm start`
 * (HTTP on 127.0.0.1:4174) for browser preview and diagnostics.
 *
 * It owns no cloud account. It drives the official local agent engines:
 *   - OpenAI Codex app-server (ChatGPT subscription models)
 *   - Claude Code CLI (Claude subscription token or Anthropic API key)
 *   - an already-running OpenCode service, when present
 *
 * Node 22+ is required for the built-in SQLite reader. The packaged app ships
 * its own Node runtime, so this is only a concern in development.
 */

import http from 'node:http';
import { openCodeQuestions } from './opencode-questions.mjs';
import { MAIN_BRAIN, resolveAgentInstructions } from './agent-instructions.mjs';
import { listRuns, launchRun, interruptRun, onRunEvent, onRunChange, disconnectRuns, startTeam, teamSnapshot, teamMessage, listTeams, reviewTeams, FULL_ACCESS_UNCONFIRMED, restoreRuns, removeRunWorktree, clearFinishedRuns, removePendingFolders } from './agent-runs.mjs';
import { runAdmission } from './run-admission.mjs';
import { createUsageGate } from './usage-gate.mjs';
import { createRequestGate } from './request-gate.mjs';
import { createTerminals } from './terminal.mjs';
import { readableError } from './error-text.mjs';
import { readSecret, writeSecret } from './secret-file.mjs';
import { createAccountStore } from './accounts.mjs';
import { createScheduleService } from './schedule-service.mjs';
import { openStateStore, canonicalId } from './state-store.mjs';
import { displayUserText, mergeThreadHistory, openCodeUserText } from './thread-history.mjs';
import { listClaudeThreads, readClaudeTranscript, claudeUsageEntries } from './claude-history.mjs';
import { fetchClaudeUsage, readClaudeCliToken, currentClaudeUsage, mergeClaudeUsage } from './claude-usage.mjs';
import { forkContextFrom, withForkContext, forkedMessageText } from './chat-fork.mjs';
import { createTeamRelay } from './team-relay.mjs';
import { summarizeUsage } from './usage-ledger.mjs';
import { sendProductFeedback, formEndpoint, FEEDBACK_FORM } from './product-feedback.mjs';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve, relative, isAbsolute, extname, basename } from 'node:path';
import { homedir, tmpdir, release as osRelease, version as osVersion } from 'node:os';
import { readFile, writeFile, mkdir, mkdtemp, readdir, stat, open, rename, realpath, access, rm } from 'node:fs/promises';
import { existsSync, constants, readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const VERSION = '2.0.0';
const IPC = process.argv.includes('--ipc') || process.env.INTELLI_LINK_IPC === '1';
const HOST = '127.0.0.1';
const PORT = Number(process.env.INTELLI_LINK_PORT || 4174);
const ROOT = dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex');
const LIBRARY_DIR = join(CODEX_HOME, 'intelli-link');
const CONFIG_FILE = join(CODEX_HOME, 'config.toml');
const SOURCES_FILE = join(LIBRARY_DIR, 'library.json');
const INSTRUCTIONS_FILE = join(LIBRARY_DIR, 'agent-instructions.md');
async function readAgentInstructions() {
  const content = await readFile(INSTRUCTIONS_FILE, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return resolveAgentInstructions(content);
}
const ANTHROPIC_KEY_FILE = join(LIBRARY_DIR, 'anthropic.key');
const CLAUDE_TOKEN_FILE = join(LIBRARY_DIR, 'claude.token');
const LOG_FILE = join(LIBRARY_DIR, 'companion.log');
const MAX_BODY = 600_000;
const MAX_EDIT = 512_000;

const token = randomBytes(32).toString('hex');
const startedAt = new Date().toISOString();
const httpEventClients = new Set();
let eventSequence = 0;

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

// Keys and tokens never reach the log, the console or the window, even when
// a provider echoes them in an error.
const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
  /("?(?:access_token|refresh_token|id_token|api[_-]?key|OPENAI_API_KEY|ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|password|secret)"?\s*[:=]\s*)"?[^"\s,}]{6,}"?/gi,
];
function redactSecrets(value) {
  let text = String(value ?? '');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, (match, prefix) => (typeof prefix === 'string' && match.startsWith(prefix) ? `${prefix}[redacted]` : '[redacted]'));
  if (token) text = text.split(token).join('[redacted]');
  return text;
}

function log(...parts) {
  const line = redactSecrets(parts.map(part => typeof part === 'string' ? part : String(part)).join(' '));
  if (IPC) process.stderr.write(`${line}\n`);
  else console.log(line);
}

function emit(event, data) {
  const payload = { event, data, sequence: ++eventSequence, emittedAt: new Date().toISOString() };
  try {
    if (IPC) process.stdout.write(`${JSON.stringify({ type: 'event', ...payload })}\n`);
    else {
      const frame = `id: ${payload.sequence}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const client of httpEventClients) client.write(frame);
    }
  } catch {}
}

// Providers or models that refused work for lack of usage: new runs and turns
// on them are refused up front instead of starting and failing.
const USAGE_BLOCKS_FILE = join(LIBRARY_DIR, 'usage-blocks.json');
const usageGate = createUsageGate({
  load: () => JSON.parse(readFileSync(USAGE_BLOCKS_FILE, 'utf8')),
  save: list => { mkdirSync(LIBRARY_DIR, { recursive: true }); writeFileSync(USAGE_BLOCKS_FILE, JSON.stringify(list)); },
});
// Read Codex's rate limits before a Codex run so a full window refuses it up
// front, rather than after the run starts and fails.
async function refreshCodexUsage() {
  if (!child) return;
  const limits = await rpc('account/rateLimits/read', {}, 4000).catch(() => null);
  if (limits) usageGate.observeRateLimits(limits);
}
function noteUsageLimit(provider, model, error) {
  if (!error || !usageGate.record({ provider, model, error })) return false;
  emit('provider-snapshot-invalidated', { provider, reason: 'usage-limit' });
  return true;
}
function retryOnUsableModel(session) {
  const entry = session.runId ? providerRuns.get(session.runId) : null;
  if (!entry || !entry.defaultModel || entry.retried) return;
  entry.retried = true;
  // The failed default attempt is replaced by the retry, so it leaves the list.
  providerRuns.delete(session.runId);
  queueRunEvent(session.runId);
  launchProviderRun({ ...entry.input, model: undefined }, entry.provider)
    .then(snapshot => { if (snapshot?.id) queueRunEvent(snapshot.id); })
    .catch(error => appendLog(`Retry on another model failed: ${error.message}`));
}
function usageBlocked(provider, model) {
  const block = provider ? usageGate.check({ provider, model }) : null;
  return block ? { status: 429, data: { error: block.error, code: 'usage-limit', provider, resetAt: block.resetAt } } : null;
}

const changedRunIds = new Set();
let runChangeTimer = null;
function queueRunEvent(id) {
  changedRunIds.add(id);
  if (runChangeTimer) return;
  runChangeTimer = setTimeout(() => {
    runChangeTimer = null;
    emit('run.updated', { ids: [...changedRunIds] });
    changedRunIds.clear();
  }, 100);
  runChangeTimer.unref?.();
}
onRunChange(({ id }) => {
  queueRunEvent(id);
  const run = listRuns().find(entry => entry.id === id);
  if (run?.error) noteUsageLimit('codex', run.model, run.error);
});

// Chats other than the selected one (docked side chats) get a throttled
// invalidation instead of full snapshots; the pane reloads its own tail.
const changedChatIds = new Set();
let chatChangeTimer = null;
function queueChatEvent(threadId) {
  changedChatIds.add(threadId);
  if (chatChangeTimer) return;
  chatChangeTimer = setTimeout(() => {
    chatChangeTimer = null;
    emit('chat.updated', { threadIds: [...changedChatIds] });
    changedChatIds.clear();
  }, 250);
  chatChangeTimer.unref?.();
}

async function appendLog(text) {
  try {
    await mkdir(LIBRARY_DIR, { recursive: true });
    await writeFile(LOG_FILE, `${new Date().toISOString()} ${redactSecrets(text)}\n`, { encoding: 'utf8', flag: 'a' });
  } catch {}
}

/* ------------------------------------------------------------------ */
/* Codex process                                                       */
/* ------------------------------------------------------------------ */

// npm installs CLIs as .cmd shims, which only cmd.exe can run. Node would
// backslash-escape the quotes cmd.exe needs, so pass the line verbatim.
function scriptInvocation(file, args) {
  // cmd.exe would act on these inside an argument; refusing them keeps a model
  // name, session id or path from becoming a second command.
  for (const arg of [file, ...args]) {
    if (/["%^&|<>!\r\n]/.test(String(arg))) throw new Error('A command argument contains characters that are not allowed.');
  }
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `""${file}" ${args.map(arg => `"${arg}"`).join(' ')}"`],
    options: { windowsVerbatimArguments: true },
  };
}

function runVersion(command) {
  try {
    const isScript = /\.(cmd|bat)$/i.test(command);
    const run = isScript ? scriptInvocation(command, ['--version']) : { command, args: ['--version'], options: {} };
    const out = execFileSync(run.command, run.args, {
      encoding: 'utf8', timeout: 8000, windowsHide: true, ...run.options,
    });
    return String(out || '').trim().split(/\r?\n/)[0] || 'unknown';
  } catch {
    return null;
  }
}

function findOnPath(name) {
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(finder, [name], {
      encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    return out.split(/\r?\n/).map(line => line.trim()).find(Boolean) || null;
  } catch {
    return null;
  }
}

function findCodex() {
  const candidates = [];
  if (process.env.FACTORY_CODEX_PATH) candidates.push(process.env.FACTORY_CODEX_PATH);
  if (process.env.INTELLI_LINK_CODEX) candidates.push(process.env.INTELLI_LINK_CODEX);
  const onPath = findOnPath('codex');
  // Windows PATH can resolve npm's extensionless POSIX shim first. Node
  // cannot launch it directly, so fall through to a native executable.
  if (onPath && (process.platform !== 'win32' || extname(onPath))) candidates.push(onPath);
  const home = homedir();
  // A companion run from the source tree (preview, tests) uses the repository's
  // own Codex. It must never run the installed app's copy: a running codex.exe
  // under Program Files makes the next installer stop and ask to close it.
  candidates.push(join(ROOT, '..', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'));
  candidates.push(
    join(home, '.codex', '.sandbox-bin', 'codex.exe'),
    join(home, '.codex', 'bin', 'codex.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'codex', 'codex.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'codex.exe'),
    join(process.env.APPDATA || '', 'npm', 'codex.cmd'),
    join(process.env.ProgramFiles || '', 'Codex', 'codex.exe'),
  );
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

const codexPath = findCodex();
const codexVersion = codexPath ? runVersion(codexPath) : null;

function findClaude() {
  const candidates = [];
  for (const value of [process.env.INTELLI_LINK_CLAUDE, process.env.CLAUDE_PATH, process.env.CLAUDE_CODE_PATH]) {
    if (value) candidates.push(value);
  }
  const onPath = findOnPath('claude');
  if (onPath) candidates.push(onPath);
  const home = homedir();
  candidates.push(
    join(LIBRARY_DIR, 'runtime', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    join(home, '.claude', 'local', 'claude.exe'),
    join(home, '.local', 'bin', 'claude.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
    join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
    join(process.env.APPDATA || '', 'npm', 'claude.ps1'),
    join(process.env.ProgramFiles || '', 'Claude', 'claude.exe'),
  );
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

const claudePath = findClaude();
const claudeVersion = claudePath ? runVersion(claudePath) : null;

function findOpenCode() {
  if (process.env.INTELLI_LINK_DISABLE_OPENCODE === '1') return null;
  const onPath = findOnPath('opencode') || findOnPath('opencode-cli');
  if (onPath) return onPath;
  const home = homedir();
  const candidates = [
    join(process.env.LOCALAPPDATA || '', 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
    join(home, '.cache', 'opencode', 'bin', 'opencode-cli.exe'),
    join(process.env.ProgramFiles || '', 'OpenCode', 'opencode-cli.exe'),
  ];
  for (const c of candidates) {
    try { if (c && existsSync(c)) return c; } catch {}
  }
  return null;
}

const opencodePath = findOpenCode();
const opencodeVersion = opencodePath ? runVersion(opencodePath) : null;

/* ------------------------------------------------------------------ */
/* OpenCode background service                                        */
/* ------------------------------------------------------------------ */

function opencodeServiceFile() {
  return join(homedir(), '.local', 'state', 'opencode', 'service.json');
}

function opencodeServiceRunning() {
  try { return existsSync(opencodeServiceFile()); } catch { return false; }
}

async function openCodeServiceHealthy() {
  const service = await getOpenCodeService();
  if (!service) return false;
  try {
    const auth = 'Basic ' + Buffer.from('opencode:' + service.password).toString('base64');
    const url = `${service.url.replace(/\/+$/, '')}/api/info`;
    const response = await fetch(url, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(1200),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function launchOpenCode() {
  if (!opencodePath) throw new Error('OpenCode is not installed on this PC.');
  if (await openCodeServiceHealthy()) return { ok: true, started: false, detail: 'The OpenCode background service is already running.' };
  const restart = opencodeServiceRunning();
  try {
    spawn(opencodePath, ['service', restart ? 'restart' : 'start'], { windowsHide: true, detached: true, stdio: 'ignore' });
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    if (await openCodeServiceHealthy()) return { ok: true, started: true, detail: 'Started the OpenCode background service.' };
  }
  return { ok: false, error: 'OpenCode did not start its background service in time. Check the OpenCode installation and try again.' };
}

let openCodeLaunchPending = null;
function ensureOpenCodeService() {
  if (!opencodePath) return Promise.resolve({ ok: false, error: 'OpenCode is not installed on this PC.' });
  if (!openCodeLaunchPending) {
    openCodeLaunchPending = launchOpenCode().finally(() => { openCodeLaunchPending = null; });
  }
  return openCodeLaunchPending;
}

let child = null;
let codexExit = null;
let codexInitialized = false;
let nextId = 0;
const pending = new Map();
const approvals = new Map();

function codexCommand() {
  const args = ['app-server', '--enable', 'multi_agent'];
  return /\.(cmd|bat)$/i.test(codexPath || '') ? scriptInvocation(codexPath, args) : { command: codexPath, args, options: {} };
}

function spawnCodex() {
  if (!codexPath) {
    codexExit = 'Codex CLI was not found. Install it with: npm install -g @openai/codex';
    log(codexExit);
    return;
  }
  const { command, args, options } = codexCommand();
  try {
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...options });
  } catch (error) {
    codexExit = `Could not start Codex: ${error.message}`;
    log(codexExit);
    child = null;
    return;
  }
  child.on('error', error => {
    codexExit = `Codex process error: ${error.message}`;
    appendLog(codexExit);
  });
  child.on('exit', code => {
    codexInitialized = false;
    codexExit = `Codex app-server exited${code ? ` with code ${code}` : ''}`;
    child = null;
    loadedCodexThreads.clear();
    disconnectRuns(codexExit);
    persistRuns();
    for (const session of ownedChats.values()) {
      if (session.provider === 'codex' && ['working','responding','running'].includes(session.state)) {
        session.state = 'failed';
        session.error = codexExit;
        session.updatedAt = new Date().toISOString();
        emitSelectedChat(session);
      }
    }
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(codexExit));
    }
    pending.clear();
    for (const entry of approvals.values()) clearTimeout(entry.timer);
    approvals.clear();
    emit('codex-status', { running: false, error: codexExit });
  });
  readline.createInterface({ input: child.stdout }).on('line', handleCodexLine);
  child.stderr.on('data', chunk => {
    const text = String(chunk || '').trim();
    if (text) appendLog(`[codex] ${text.slice(0, 1200)}`);
  });
  child.on('spawn', () => {
    appendLog(`Codex started: ${codexPath} (${codexVersion || 'unknown version'})`);
    emit('codex-status', { running: true, version: codexVersion, path: codexPath });
  });
}

// A Codex app-server only knows the threads it started or resumed itself.
// Chats restored after a restart must be resumed before their next turn.
const loadedCodexThreads = new Set();

async function rpc(method, params, timeoutMs = 30000) {
  const result = await rawRpc(method, params, timeoutMs);
  if (method === 'thread/start' && result?.thread?.id) loadedCodexThreads.add(result.thread.id);
  if (method === 'thread/resume' && params?.threadId) loadedCodexThreads.add(params.threadId);
  return result;
}

// For chats this companion owns. Imported sessions go through /feedback,
// which first checks that no other Codex process is writing to the thread.
async function ensureCodexThreadLoaded(threadId) {
  if (threadId && !loadedCodexThreads.has(threadId)) await rpc('thread/resume', { threadId });
}

const WRITER_LOCKED = /already has an active writer/i;
const COPY_NOTICE = 'The original chat is still open in another Codex app, so this continues in a copy with the same history. The original is unchanged.';

// Codex lets one process write to a thread. When another Codex app (the CLI,
// an IDE extension, the ChatGPT app) holds it, continue in a fork that copies
// its history, so the user can keep working here.
async function continueInCodexCopy(session, permissions = {}) {
  const original = session.threadId;
  const forked = await rpc('thread/fork', {
    threadId: original, excludeTurns: true,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    ...(session.model ? { model: session.model } : {}),
    ...(permissions.approvalPolicy ? { approvalPolicy: permissions.approvalPolicy } : {}),
    ...(permissions.approvalsReviewer ? { approvalsReviewer: permissions.approvalsReviewer } : {}),
    ...(permissions.sandbox ? { sandbox: permissions.sandbox } : {}),
  });
  const threadId = forked?.thread?.id;
  if (!threadId) throw Error('Codex could not copy this chat. Close it in the other Codex app and try again.');
  loadedCodexThreads.add(threadId);
  session.threadId = threadId;
  session.forkedFrom = { threadId: original, provider: 'codex', model: session.model, reason: 'writer-locked' };
  session.notice = COPY_NOTICE;
  ownedChats.set(threadId, session);
  stateStore?.save(session, 'owned');
  if (session === chat) stateStore?.setSelectedChatId(canonicalId(session));
  emitSelectedChat(session);
  return threadId;
}

function rawRpc(method, params, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!child) {
      reject(new Error(codexExit || 'Codex CLI is not running.'));
      return;
    }
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error(`Could not talk to Codex: ${error.message}`));
    }
  });
}

const APPROVAL_METHODS = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
  'mcpServer/elicitation/request',
  'execCommandApproval',
  'applyPatchApproval',
]);

function sendCodexResponse(id, result) {
  if (!child) return;
  try {
    child.stdin.write(`${JSON.stringify({ id, result })}\n`);
  } catch (error) {
    appendLog(`Could not answer Codex request ${id}: ${error.message}`);
  }
}

function denyResult(method, params) {
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    return { decision: 'decline' };
  }
  if (method === 'item/permissions/requestApproval') {
    return { permissions: {}, scope: 'turn' };
  }
  if (method === 'item/tool/requestUserInput') {
    return { answers: {} };
  }
  if (method === 'mcpServer/elicitation/request') {
    return { action: 'decline', content: null };
  }
  return { decision: 'abort' };
}

function handleServerRequest(message) {
  const { id, method, params } = message;
  if (!APPROVAL_METHODS.has(method)) {
    // Unknown server request. Answer with a protocol error so the engine does
    // not wait forever for a client that cannot provide the capability.
    try {
      child?.stdin.write(`${JSON.stringify({
        id,
        error: { code: -32601, message: `Intelli-Link does not implement ${method}` },
      })}\n`);
    } catch {}
    return;
  }

  const entry = {
    id,
    method,
    params: params || {},
    timer: setTimeout(() => {
      if (!approvals.has(String(id))) return;
      approvals.delete(String(id));
      sendCodexResponse(id, denyResult(method, params || {}));
      emit('approval-closed', { id, reason: 'timeout' });
    }, 5 * 60 * 1000),
  };
  approvals.set(String(id), entry);
  emit('approval', {
    id,
    method,
    params: params || {},
    kind: method === 'item/tool/requestUserInput' ? 'question'
      : method === 'mcpServer/elicitation/request' ? 'elicitation'
        : method === 'item/permissions/requestApproval' ? 'permissions'
          : 'command',
    createdAt: Date.now(),
  });
}

function resolveApproval(id, input = {}) {
  const key = String(id);
  const entry = approvals.get(key);
  if (!entry) throw new Error('That approval request has already been answered.');
  approvals.delete(key);
  clearTimeout(entry.timer);

  const decision = String(input.decision || '').toLowerCase();
  const approved = decision === 'accept' || decision === 'approved' || decision === 'session' || decision === 'acceptforsession';

  let result;
  switch (entry.method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      result = { decision: approved ? (decision === 'session' || decision === 'acceptforsession' ? 'acceptForSession' : 'accept') : (decision === 'cancel' ? 'cancel' : 'decline') };
      break;
    case 'item/permissions/requestApproval':
      result = approved
        ? { permissions: entry.params.permissions || {}, scope: input.scope === 'session' ? 'session' : 'turn' }
        : { permissions: {}, scope: 'turn' };
      break;
    case 'item/tool/requestUserInput':
      result = { answers: approved && input.answers && typeof input.answers === 'object' ? input.answers : {} };
      break;
    case 'mcpServer/elicitation/request':
      result = {
        action: approved ? 'accept' : decision === 'cancel' ? 'cancel' : 'decline',
        content: input.content ?? null,
      };
      break;
    default:
      result = { decision: approved ? 'approved' : 'abort' };
  }
  sendCodexResponse(entry.id, result);
  emit('approval-closed', { id: entry.id, decision: approved ? 'accept' : 'decline' });
  return result;
}

const ownedChats = new Map();
const providerRuns = new Map();
const providerRunProcesses = new Map();
let stateStore = null;
let runSaveTimer = null;
// Agent runs are kept so the Runs page still lists them after a restart.
function persistRuns() {
  clearTimeout(runSaveTimer);
  runSaveTimer = setTimeout(() => { try { stateStore?.saveAgentRuns(listRuns()); } catch {} }, 400);
}
let scheduleService = null;
let powerMonitor = null;
let shuttingDown = false;
const externalSessionMessage = 'Another Codex process still owns this session. Continue there, or close the original chat and try again here.';
const dirtyTerminalItems = new Map();
let terminalUpdateTimer;
let voiceSession = null;

// Mixed-provider teams (see team-relay.mjs): teamId -> { relay, session }, runId -> teamId.
const teamRelays = new Map();
const relayRuns = new Map();
const SETTLED = new Set(['completed', 'failed', 'interrupted', 'error', 'cancelled']);
function relayAfterSettle(session) {
  const state = String(session.state || '').toLowerCase();
  if (!SETTLED.has(state)) return;
  const lastAssistant = () => [...session.messages].reverse().find(message => message.role === 'assistant' && message.text)?.text || '';
  const entry = session.team?.mode === 'relay' ? teamRelays.get(session.team.id) : null;
  if (entry && entry.session === session && entry.handledLength !== session.messages.length) {
    // Only this turn's reply counts. Codex can report the turn finished just
    // before its final message lands, so wait briefly for it.
    const lastUser = session.messages.findLastIndex(message => /user|human/i.test(message.role || ''));
    const text = session.messages.slice(lastUser + 1).filter(message => message.role === 'assistant' && message.text).at(-1)?.text || '';
    if (!text && state === 'completed' && (entry.waits = (entry.waits || 0) + 1) <= 8) {
      setTimeout(() => relayAfterSettle(session), 750);
      return;
    }
    entry.waits = 0;
    entry.handledLength = session.messages.length;
    setTimeout(() => {
      entry.relay.leadReplied({ state: state === 'completed' ? 'completed' : state, text, error: session.error })
        .catch(error => { session.team.state = 'failed'; session.team.error = error.message; })
        .finally(() => emitSelectedChat(session));
    }, 0);
  }
  const teamId = session.runId ? relayRuns.get(session.runId) : null;
  const runEntry = teamId ? teamRelays.get(teamId) : null;
  if (runEntry) {
    relayRuns.delete(session.runId);
    const runId = session.runId;
    const report = lastAssistant();
    setTimeout(() => {
      runEntry.relay.workerSettled(runId, { state, report, error: session.error })
        .catch(error => { runEntry.session.team.error = error.message; })
        .finally(() => emitSelectedChat(runEntry.session));
    }, 0);
  }
}

const workingThreadIds = new Set();

function emitSelectedChat(session) {
  const working = ['working', 'responding', 'running'].includes(session.state);
  if (session.threadId && workingThreadIds.has(session.threadId) !== working) {
    if (working) workingThreadIds.add(session.threadId);
    else workingThreadIds.delete(session.threadId);
    emit('chat-activity', { threadId: session.threadId, working });
  }
  relayAfterSettle(session);
  if (session.runId && !['starting', 'working', 'responding', 'running'].includes(String(session.state || '').toLowerCase())) {
    runAdmission.finish(session.runId);
  }
  if (session.admissionRunId && !['starting', 'working', 'responding', 'running'].includes(String(session.state || '').toLowerCase())) {
    runAdmission.finish(session.admissionRunId);
    session.admissionGroup?.release();
    session.admissionRunId = null;
  }
  if (session.error && session.provider && noteUsageLimit(session.provider, session.model, session.error)) retryOnUsableModel(session);
  const id = stateStore?.save(session, 'owned');
  if (session === chat && id) stateStore?.setSelectedChatId(id);
  if (session === chat) emit('chat', publicChat(session));
  else if (session.threadId) queueChatEvent(session.threadId);
  if (session.runId) queueRunEvent(session.runId);
}

function publicChat(session, limit = 160, before = null) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 250) : 160;
  const messageEnd = Number.isInteger(before) ? Math.max(0, Math.min(before, messages.length)) : messages.length;
  const messageStart = Math.max(0, messageEnd - safeLimit);
  const { forkContext, ...shown } = session;
  return {
    ...shown,
    forkPending: Boolean(forkContext),
    messageCount: messages.length,
    messageStart,
    messageEnd,
    hasEarlierMessages: messageStart > 0,
    hasLaterMessages: messageEnd < messages.length,
    messages: messages.slice(messageStart, messageEnd).map(message => ({
      ...message,
      ...(/user|human/i.test(message.role || '') && typeof message.text === 'string' ? { text: forkedMessageText(message.text) } : {}),
      attachments: Array.isArray(message.attachments)
        ? message.attachments.map(({ localPath, ...attachment }) => attachment)
        : message.attachments,
    })),
  };
}

function finishVoiceTurn(session, reply) {
  if (voiceSession !== session) return;
  voiceSession = null;
  if (session === chat && reply) speakThenListen(reply);
}

function queueTerminalUpdate(session, item) {
  if (!IPC || session !== chat) return;
  dirtyTerminalItems.set(item, session);
  terminalUpdateTimer ??= setTimeout(() => {
    terminalUpdateTimer = undefined;
    const items = [...dirtyTerminalItems]
      .filter(([, session]) => session === chat)
      .map(([item]) => ({ id: item.id, output: item.output }));
    dirtyTerminalItems.clear();
    if (items.length) emit('chat-terminal-output', { threadId: chat.threadId, items });
  }, 150);
}

const persistentCommandTimers = new Map();
const persistentCommandPattern = /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview)\b|\bvite\b.*\b(?:--host|dev)\b|\bnext\s+dev\b|\bastro\s+dev\b|\bwebpack\s+serve\b|\bpython(?:3)?\s+-m\s+http\.server\b|\bcargo\s+tauri\s+dev\b|\bdocker\s+compose\s+up\b|\buvicorn\b|\bflask\s+run\b|\bng\s+serve\b|\bngrok\b|\bcloudflared\s+tunnel\b)/i;
const finiteCommandPattern = /\b(?:test|vitest|jest|pytest|lint|clippy|check|build|compile|bundle|install|format|typecheck)\b/i;

function persistCommandAfterDelay(session, entry) {
  const key = `${session.threadId}:${String(entry.id || '').replace(/^activity:/, '')}`;
  clearTimeout(persistentCommandTimers.get(key));
  const persistentByCommand = persistentCommandPattern.test(entry.command || '');
  const delay = persistentByCommand ? 3500 : finiteCommandPattern.test(entry.command || '') ? 0 : 15000;
  if (!delay) return;
  const timer = setTimeout(() => {
    persistentCommandTimers.delete(key);
    if (!session.messages.includes(entry) || !/^(running|in.?progress|background process started)$/i.test(entry.status || '')) return;
    entry.persistent = true;
    entry.persistentSince = new Date().toISOString();
    emitSelectedChat(session);
  }, delay);
  persistentCommandTimers.set(key, timer);
}

function safeActivityValue(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (typeof value === 'string') return value.length > 2400 ? `${value.slice(0, 2400)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 12).map(entry => safeActivityValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, entry]) => [
      key, /password|secret|token|api.?key|authorization|cookie/i.test(key) ? '[redacted]' : safeActivityValue(entry, depth + 1),
    ]));
  }
  return value;
}

function activityEntry(item, method) {
  const done = method === 'item/completed';
  const status = done ? (item.status || 'Completed') : 'Running';
  const entry = { id: `activity:${item.id}`, role: 'tool', text: '', status, at: new Date().toISOString() };
  if (item.type === 'commandExecution') {
    entry.text = 'Terminal command';
    entry.command = item.command || '';
    entry.output = item.aggregatedOutput || '';
    entry.processId = item.processId || null;
    entry.cwd = item.cwd || null;
    entry.durationMs = item.durationMs || null;
    entry.exitCode = item.exitCode ?? null;
    if (persistentCommandPattern.test(entry.command) && /^(running|in.?progress|background process started)$/i.test(status)) {
      entry.persistent = true;
      entry.persistentSince = entry.at;
    }
    return entry;
  }
  if (item.type === 'webSearch') {
    entry.text = `Web search · ${item.query || item.action?.query || 'Search query unavailable'}`;
    entry.output = JSON.stringify(safeActivityValue({ query: item.query, action: item.action, results: item.results }), null, 2);
    return entry;
  }
  if (item.type === 'mcpToolCall') {
    entry.text = `MCP · ${item.server || 'server unavailable'} / ${item.tool || 'tool unavailable'}`;
    entry.output = JSON.stringify(safeActivityValue({ server: item.server, tool: item.tool, arguments: item.arguments, result: item.result, error: item.error }), null, 2);
    return entry;
  }
  if (item.type === 'collabAgentToolCall') {
    entry.text = `Subagent coordination · ${item.tool || 'agent tool'}`;
    entry.output = JSON.stringify(safeActivityValue({ tool: item.tool, prompt: item.prompt, model: item.model, reasoningEffort: item.reasoningEffort,
      receiverThreadIds: item.receiverThreadIds, agentsStates: item.agentsStates }), null, 2);
    return entry;
  }
  if (item.type === 'subAgentActivity') {
    const pathName = String(item.agentPath || '').split(/[\\/]/).filter(Boolean).at(-1);
    entry.text = `Subagent activity · ${pathName || item.agentThreadId || 'agent'} · ${item.kind || 'update'}`;
    entry.output = JSON.stringify(safeActivityValue({ agentPath: item.agentPath, agentThreadId: item.agentThreadId, kind: item.kind,
      model: item.model, reasoningEffort: item.reasoningEffort }), null, 2);
    return entry;
  }
  if (item.type === 'contextCompaction') {
    entry.text = 'Context compacted';
    entry.output = 'Older conversation was summarized so this thread can continue in a fresh context window.';
    return entry;
  }
  const label = String(item.type || 'Activity').replace(/([a-z])([A-Z])/g, '$1 $2');
  entry.text = label;
  entry.output = JSON.stringify(safeActivityValue(item), null, 2);
  return entry;
}

function updateTeamActivity(session, item) {
  const team = session.team;
  if (!team || !Array.isArray(team.members)) return;
  const palette = team.colorPalette || ['#a7e163', '#7ec8ff', '#d7a7ff', '#ffb36b', '#71dbc6', '#ff8fb2'];
  const parseAssignment = prompt => {
    const text = String(prompt || '');
    const name = text.match(/^\s*(?:Agent name|Display name|Name)\s*:\s*(.{1,48})\s*$/im)?.[1]?.trim();
    const task = text.match(/^\s*Task\s*:\s*([\s\S]*?)(?=\n\s*(?:Model|Reasoning|Notes?)\s*:|$)/im)?.[1]?.trim();
    const shortTask = task?.replace(/\s+/g, ' ').slice(0, 1500);
    const inferredName = /\b(?:design|visual|ui|ux|layout|style|graphic)\b/i.test(text) ? 'Designer'
      : /\b(?:research|source|search|compare|investigate)\b/i.test(text) ? 'Researcher'
        : /\b(?:review|audit|inspect|analyse|analyze)\b/i.test(text) ? 'Reviewer'
          : /\b(?:test|verify|qa|quality)\b/i.test(text) ? 'Tester'
            : /\b(?:document|docs|readme|guide|copy)\b/i.test(text) ? 'Writer'
              : /\b(?:build|implement|develop|code|fix)\b/i.test(text) ? 'Builder' : `Agent ${team.members.length + 1}`;
    return { name: name || inferredName, task: shortTask || 'Working on the team goal' };
  };
  const addAutomaticMember = (id, prompt = '') => {
    let member = team.members.find(entry => entry.agentThreadId === id);
    if (member) return member;
    const assignment = parseAssignment(prompt);
    let name = assignment.name;
    const base = name;
    let suffix = 2;
    const names = new Set(team.members.map(entry => entry.name.toLowerCase()));
    while (names.has(name.toLowerCase())) name = `${base} ${suffix++}`;
    member = {
      ...assignment, name, color: palette[team.members.length % palette.length], state: 'working',
      agentThreadId: id || null, model: null, effort: null, actualModel: null, actualEffort: null,
    };
    team.members.push(member);
    return member;
  };
  if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
    const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index];
      let member = team.members.find(entry => entry.agentThreadId === id);
      if (!member) member = team.members.find(entry => !entry.agentThreadId && entry.state === 'ready');
      if (!member && team.workerMode === 'lead') member = addAutomaticMember(id, item.prompt);
      if (!member) continue;
      member.agentThreadId = id;
      member.actualModel = item.model || member.actualModel || null;
      member.actualEffort = item.reasoningEffort || member.actualEffort || null;
      const agentState = item.agentsStates?.[id];
      if (agentState?.status) member.state = agentState.status;
      member.report = agentState?.message || member.report || '';
    }
  }
  if (item.type === 'collabAgentToolCall' && item.agentsStates) {
    for (const [id, agentState] of Object.entries(item.agentsStates)) {
      const member = team.members.find(entry => entry.agentThreadId === id);
      if (!member) continue;
      if (agentState?.status) member.state = agentState.status;
      if (agentState?.message) member.report = agentState.message;
    }
  }
  if (item.type === 'subAgentActivity') {
    const id = item.agentThreadId;
    let member = team.members.find(entry => entry.agentThreadId === id);
    const pathName = String(item.agentPath || '').split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase();
    if (!member) {
      member = team.members.find(entry => pathName && String(entry.agentPath || '').split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() === pathName)
        || team.members.find(entry => pathName && entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === pathName)
        || team.members.find(entry => !entry.agentThreadId && entry.state === 'ready');
      if (!member && team.workerMode === 'lead' && (id || item.agentPath)) member = addAutomaticMember(id, '');
      if (member && id) member.agentThreadId = id;
    }
    if (member) {
      member.agentPath = item.agentPath || member.agentPath || null;
      member.state = item.kind || member.state;
      member.actualModel = item.model || member.actualModel || null;
      member.actualEffort = item.reasoningEffort || member.actualEffort || null;
    }
  }
  team.updatedAt = new Date().toISOString();
}

function handleCodexLine(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }

  // Server -> client request (approval, user input, MCP elicitation).
  if (message.id !== undefined && message.method && message.result === undefined && message.error === undefined) {
    handleServerRequest(message);
    return;
  }

  if (message.id !== undefined && pending.has(message.id)) {
    const { resolve, reject, timer } = pending.get(message.id);
    clearTimeout(timer);
    pending.delete(message.id);
    if (message.error) reject(new Error(readableError(message.error.message) || 'Codex request failed'));
    else resolve(message.result);
    return;
  }

  const params = message.params;
  if (!params) return;

  if (message.method === 'account/login/completed') {
    accountCache = { at: 0, data: null };
    modelsCache = { at: 0, data: null };
    if (params.success) void snapshotCodexAccount().then(() => emit('provider-snapshot-invalidated', { provider: 'codex', reason: 'account' })).catch(() => {});
    if (params.loginId) recordCodexLogin(params.loginId, params.success ? 'success' : 'failed', params.error);
    if (params.success) usageGate.clear('codex');
    emit('codex-login', { loginId: params.loginId, success: Boolean(params.success), error: params.error || null });
    emit('provider-snapshot-invalidated', { provider: 'codex', reason: 'login' });
    return;
  }
  if (message.method === 'account/updated' || message.method === 'account/rateLimits/updated') {
    if (message.method === 'account/updated') usageGate.clear('codex');
    accountCache = { at: 0, data: null };
    modelsCache = { at: 0, data: null };
    if (message.method === 'account/rateLimits/updated') {
      if (params.rateLimits) usageGate.observeRateLimits(params.rateLimits);
      emit('codex-rate-limits', params.rateLimits || null);
    }
    emit('provider-snapshot-invalidated', { provider: 'codex', reason: message.method });
    return;
  }
  if (message.method === 'error') {
    emit('codex-error', params);
  }

  onRunEvent(message.method, params);
  if (/^turn\/|tokenUsage/.test(message.method)) persistRuns();
  if (message.method === 'turn/completed') {
    void scheduleService?.refresh().catch(error => appendLog(`Could not persist scheduled result: ${error.message}`));
    reviewTeams(rpc);
  }
  const eventChat = ownedChats.get(params.threadId);
  if (!eventChat || eventChat.threadId !== params.threadId) return;
  const emitActiveChat = () => emitSelectedChat(eventChat);

  if (message.method === 'item/started' && params.item && !['agentMessage', 'userMessage', 'reasoning'].includes(params.item.type)) {
    if (params.item.type === 'contextCompaction') {
      eventChat.compaction = {
        active: true,
        reason: 'auto',
        startedAt: new Date().toISOString(),
        model: eventChat.model,
      };
    }
    const entry = activityEntry(params.item, message.method);
    const existing = eventChat.messages.find(item => item.id === entry.id);
    if (existing) Object.assign(existing, entry);
    else eventChat.messages.push(entry);
    updateTeamActivity(eventChat, params.item);
    if (params.item.type === 'commandExecution') persistCommandAfterDelay(eventChat, entry);
    emitActiveChat();
  }
  if (message.method === 'item/commandExecution/outputDelta') {
    const item = eventChat.messages.find(entry => entry.id === `activity:${params.itemId}`);
    if (item) {
      item.output = ((item.output || '') + (params.delta || '')).slice(-32000);
      queueTerminalUpdate(eventChat, item);
    }
  }
  if (message.method === 'item/completed' && params.item) {
    if (params.item.type === 'contextCompaction') {
      eventChat.compaction = {
        ...(eventChat.compaction || {}),
        active: false,
        endedAt: new Date().toISOString(),
        model: eventChat.model,
      };
      emitActiveChat();
    }
    const item = eventChat.messages.find(entry => entry.id === `activity:${params.item.id}`);
    if (item) {
      dirtyTerminalItems.delete(item);
      const startedAt = item.at;
      const terminalStatus = params.item.status || 'Completed';
      const isStillRunning = /^(running|in.?progress|background process started)$/i.test(terminalStatus);
      Object.assign(item, activityEntry(params.item, message.method));
      item.at = startedAt || item.at || new Date().toISOString();
      item.status = isStillRunning ? 'Running' : terminalStatus;
      item.completedAt = isStillRunning ? null : new Date().toISOString();
      if (params.item.type === 'commandExecution') {
        const key = `${eventChat.threadId}:${String(item.id || '').replace(/^activity:/, '')}`;
        clearTimeout(persistentCommandTimers.get(key));
        persistentCommandTimers.delete(key);
        if (isStillRunning && persistentCommandPattern.test(item.command || '')) {
          item.persistent = true;
          item.persistentSince ||= item.at;
        } else if (!isStillRunning) item.persistent = false;
      }
    }
    updateTeamActivity(eventChat, params.item);
    emitActiveChat();
  }
  if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
    let item = eventChat.messages.find(entry => entry.id === params.itemId);
    if (!item) {
      item = { id: params.itemId, role: 'assistant', text: '', at: new Date().toISOString() };
      eventChat.messages.push(item);
    }
    item.text += params.delta;
    if (eventChat === chat) emit('chat-delta', { threadId: params.threadId, itemId: params.itemId, delta: params.delta });
  }
  if (message.method === 'thread/tokenUsage/updated') {
    eventChat.usage = params.tokenUsage;
    eventChat.updatedAt = new Date().toISOString();
    emitActiveChat();
  }
  if (message.method === 'thread/compacted') {
    eventChat.compaction = {
      ...(eventChat.compaction || {}),
      active: false,
      reason: 'auto',
      endedAt: new Date().toISOString(),
      model: eventChat.model,
    };
    emitActiveChat();
  }
  if (message.method === 'turn/completed') {
    eventChat.state = params.turn?.status || 'unknown';
    eventChat.turnId = null;
    eventChat.error = params.turn?.error?.message ? readableError(params.turn.error.message) : null;
    if (eventChat.compaction?.active) {
      eventChat.compaction = { ...eventChat.compaction, active: false, endedAt: new Date().toISOString() };
    }
    if (eventChat.team) {
      eventChat.team.state = eventChat.state;
      eventChat.team.completedAt = new Date().toISOString();
      for (const member of eventChat.team.members) {
        // A completed lead turn does not prove that its child agents completed.
        // Preserve each child's last observed state until its own events arrive.
        if (!member.agentThreadId && member.state === 'ready') member.state = 'not started';
      }
    }
    emitActiveChat();
    finishVoiceTurn(eventChat, eventChat.state === 'completed'
      ? eventChat.messages.findLast(item => item.role === 'assistant')?.text
      : null);
    void processPendingQueue(eventChat);
  }
  if (message.method === 'turn/started') {
    eventChat.state = 'working';
    eventChat.turnId = params.turn?.id || eventChat.turnId || null;
    if (eventChat.team) eventChat.team.state = 'working';
    emitActiveChat();
  }
}

/* ------------------------------------------------------------------ */
/* Claude Code CLI                                                     */
/* ------------------------------------------------------------------ */

// Each model carries its reasoning levels and context window in the same shape
// Codex reports, so the composer shows them the same way for every provider.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const claudeModel = (id, displayName, description, efforts, defaultEffort) => {
  const details = {
    contextWindow: claudeContextWindow(id),
    supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })),
    defaultReasoningEffort: defaultEffort,
    inputModalities: ['text', 'image', 'document'],
  };
  return { id, displayName, provider: 'claude', description, ...details, raw: { id, ...details } };
};
const CLAUDE_MODELS = [
  // Defaults are each model's own API default (Fable: start at high).
  claudeModel('claude-fable-5-2', 'Claude Fable 5.2', 'Most capable; long, hard agentic work', CLAUDE_EFFORTS, 'high'),
  claudeModel('claude-opus-5-5', 'Claude Opus 5.5', 'Deep reasoning and complex coding', CLAUDE_EFFORTS, 'medium'),
  claudeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Fast, strong everyday coding', CLAUDE_EFFORTS, 'high'),
  claudeModel('claude-haiku-5-5', 'Claude Haiku 5.5', 'Quickest and lowest cost', CLAUDE_EFFORTS, 'medium'),
  claudeModel('claude-fable-5-1', 'Claude Fable 5.1', 'Previous Fable', CLAUDE_EFFORTS, 'high'),
];
// Chats saved before full model IDs keep working.
const CLAUDE_MODEL_ALIASES = { 'claude-opus': 'claude-opus-5-5', opus: 'claude-opus-5-5', 'claude-sonnet': 'claude-sonnet-5-5', sonnet: 'claude-sonnet-5-5', 'claude-haiku': 'claude-haiku-5-5', haiku: 'claude-haiku-5-5', 'claude-fable': 'claude-fable-5-2', fable: 'claude-fable-5-2' };
const CLAUDE_MODEL_ID = /^[a-z0-9][a-z0-9.\-_\[\]]{0,80}$/;

let claudeStatusCache = { at: 0, data: null };

function claudeModelArg(model) {
  const clean = String(model || '').replace(/^anthropic\//, '').trim().toLowerCase();
  const id = CLAUDE_MODEL_ALIASES[clean] || clean || 'claude-opus-5-5';
  // The value becomes a command-line argument: only a plain model ID passes.
  if (!CLAUDE_MODEL_ID.test(id)) throw new Error('Choose a Claude model from the list.');
  return id;
}

// Claude CLI accepts short family names (opus/sonnet/haiku); the Messages API
// needs full model IDs. Keep these dateless aliases current with the Claude API.
function claudeApiModel(model) {
  const clean = String(model || '').replace(/^anthropic\//, '').trim().toLowerCase();
  const id = CLAUDE_MODEL_ALIASES[clean] || clean;
  if (/^claude-(?:opus|sonnet|haiku|fable|mythos)-\d[\w.-]*$/.test(id)) return id;
  return 'claude-sonnet-5-5';
}

// USD per million tokens. Source: platform.claude.com pricing (Nov 2026).
// cacheWrite is the 5-minute cache rate; cacheRead is a cache hit/refresh.
const CLAUDE_PRICING = [
  { match: 'claude-opus-5-5', input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  { match: 'claude-opus-5', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-8', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-7', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-6', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-5', input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  { match: 'claude-opus-4-1', input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  { match: 'claude-opus-4', input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  { match: 'claude-sonnet-5-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  { match: 'claude-sonnet-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  { match: 'claude-sonnet-4-6', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  { match: 'claude-sonnet-4-5', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  { match: 'claude-sonnet-4', input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  {
    match: 'claude-haiku-5-5', input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01,
    longInput: 0.5, longOutput: 2.5, longCacheWrite: 0.625, longCacheRead: 0.05,
  },
  { match: 'claude-haiku-4-5', input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  { match: 'claude-fable-5-2', input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2 },
  { match: 'claude-mythos-5-2', input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2 },
  { match: 'claude-fable-5-1', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  { match: 'claude-mythos-5-1', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  { match: 'claude-fable-5', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 },
  { match: 'claude-mythos-5', input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 },
];

function claudePricing(model) {
  const id = String(model || '').toLowerCase();
  return CLAUDE_PRICING.find(entry => id.startsWith(entry.match)) || CLAUDE_PRICING.find(entry => entry.match === 'claude-sonnet-5-5');
}

function claudeContextWindow(model) {
  const id = String(model || '').toLowerCase();
  if (id.startsWith('claude-opus-5-5') || id.startsWith('claude-sonnet-5-5') || id.startsWith('claude-haiku-5-5')) return 1_000_000;
  if (id.startsWith('claude-fable') || id.startsWith('claude-mythos')) return 1_000_000;
  if (id.startsWith('claude-opus-5') || id.startsWith('claude-opus-4-8') || id.startsWith('claude-opus-4-7') || id.startsWith('claude-opus-4-6')) return 1_000_000;
  if (id.startsWith('claude-sonnet-5') || id.startsWith('claude-sonnet-4-6')) return 1_000_000;
  return 200_000;
}

function anthropicCostUsd(model, usage = {}) {
  const pricing = claudePricing(model);
  const input = Number(usage.input_tokens || 0);
  const output = Number(usage.output_tokens || 0);
  const cacheWrite = Number(usage.cache_creation_input_tokens || 0);
  const cacheRead = Number(usage.cache_read_input_tokens || 0);
  const promptTokens = input + cacheWrite + cacheRead;
  const long = pricing.longInput && promptTokens > 100_000;
  const inputRate = long ? pricing.longInput : pricing.input;
  const outputRate = long ? pricing.longOutput : pricing.output;
  const writeRate = long ? pricing.longCacheWrite : pricing.cacheWrite;
  const readRate = long ? pricing.longCacheRead : pricing.cacheRead;
  return (input * inputRate + output * outputRate + cacheWrite * writeRate + cacheRead * readRate) / 1_000_000;
}

function claudeUsageTotals(previous, turn, turnCost) {
  const base = previous && previous.totals ? previous.totals : {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    cost_usd: 0,
    turns: 0,
  };
  return {
    input_tokens: base.input_tokens + Number(turn.input_tokens || 0),
    output_tokens: base.output_tokens + Number(turn.output_tokens || 0),
    cache_creation_input_tokens: base.cache_creation_input_tokens + Number(turn.cache_creation_input_tokens || 0),
    cache_read_input_tokens: base.cache_read_input_tokens + Number(turn.cache_read_input_tokens || 0),
    cost_usd: base.cost_usd + Number(turnCost || 0),
    turns: base.turns + 1,
  };
}

function claudeUsageSnapshot(model, turn, previous, options = {}) {
  const modelId = model || 'claude-sonnet-5-5';
  const turnCost = options.turnCost ?? anthropicCostUsd(modelId, turn);
  const totals = claudeUsageTotals(previous, turn, turnCost);
  return {
    provider: 'claude',
    model: modelId,
    context_window: claudeContextWindow(modelId),
    last: { ...turn },
    totals,
    cost_usd: totals.cost_usd,
    last_cost_usd: turnCost,
    cost_kind: options.costKind || 'api',
  };
}

function isClaudeModel(model) {
  const id = String(model || '').toLowerCase();
  return id.startsWith('claude') || id.startsWith('anthropic/') || ['opus', 'sonnet', 'haiku'].includes(id);
}

// Unsealing a DPAPI secret starts PowerShell, so each file is read once.
const savedSecrets = new Map();
function cachedSecret(path) {
  if (!savedSecrets.has(path)) savedSecrets.set(path, readSecret(path).catch(() => { savedSecrets.delete(path); return null; }));
  return savedSecrets.get(path);
}

const accountStore = createAccountStore(LIBRARY_DIR);
const accountSecrets = new Map();
function accountSecret(id) {
  if (!accountSecrets.has(id)) accountSecrets.set(id, accountStore.secret(id).catch(() => { accountSecrets.delete(id); return null; }));
  return accountSecrets.get(id);
}

// The Claude account a turn runs as: the chat's own choice, else the active
// account. A "cli" account means Claude Code's own sign-in on this PC.
// Accounts the user added in the app come first; a key or token in the
// environment (for example one inherited from a terminal) is only a fallback.
async function claudeCredentials(session = null) {
  const chosen = session?.accountId ? await accountStore.get(session.accountId) : null;
  const account = chosen?.provider === 'claude' ? chosen : await accountStore.active('claude');
  if (!account) {
    if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return { oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN.trim(), account: null };
    if (process.env.ANTHROPIC_API_KEY) return { apiKey: process.env.ANTHROPIC_API_KEY.trim(), account: null };
    return { account: null };
  }
  if (account.kind === 'cli') return { account, cliLogin: true };
  const secret = await accountSecret(account.id);
  return account.kind === 'api_key' ? { account, apiKey: secret } : { account, oauthToken: secret };
}

async function readClaudeToken(session = null) { return (await claudeCredentials(session)).oauthToken || null; }
async function getAnthropicApiKey(session = null) { return (await claudeCredentials(session)).apiKey || null; }

// Older versions kept one token and one key in plain files; they become accounts.
async function migrateLegacyClaudeCredentials() {
  for (const [file, kind] of [[CLAUDE_TOKEN_FILE, 'subscription'], [ANTHROPIC_KEY_FILE, 'api_key']]) {
    const secret = await readSecret(file).catch(() => null);
    if (!secret) continue;
    await accountStore.add({ provider: 'claude', kind, secret }).catch(() => {});
    await rm(file, { force: true }).catch(() => {});
  }
}

async function readClaudePermissionMode() {
  const config = await readLibraryConfig();
  const value = String(config.claudePermissionMode || process.env.INTELLI_LINK_CLAUDE_PERMISSION || 'acceptEdits');
  return ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'].includes(value) ? value : 'acceptEdits';
}

function claudeEnv(oauthToken, apiKey, cliLogin = false) {
  const env = { ...process.env };
  // Keep the child from inheriting unrelated Anthropic test switches.
  delete env.ANTHROPIC_BASE_URL;
  if (cliLogin) {
    // Claude Code's own sign-in: an inherited key or token would override it.
    delete env.ANTHROPIC_API_KEY;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
  } else if (oauthToken) {
    env.CLAUDE_CODE_OAUTH_TOKEN = oauthToken;
    delete env.ANTHROPIC_API_KEY;
  } else if (apiKey) {
    env.ANTHROPIC_API_KEY = apiKey;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
  }
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC || '1';
  return env;
}

function runProcess(command, args, options = {}) {
  return new Promise(resolvePromise => {
    const isScript = /\.(cmd|bat)$/i.test(command);
    const run = isScript ? scriptInvocation(command, args) : { command, args, options: {} };
    execFile(run.command, run.args, {
      ...run.options,
      encoding: 'utf8', timeout: options.timeout || 20000,
      windowsHide: true, env: options.env || process.env,
      cwd: options.cwd || ROOT,
      maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      resolvePromise({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function claudeAuthStatus(force = false) {
  if (!force && Date.now() - claudeStatusCache.at < 8000 && claudeStatusCache.data) return claudeStatusCache.data;
  // The CLI's own sign-in is checked without any saved token in its environment.
  let parsed = null;
  if (claudePath) {
    const result = await runProcess(claudePath, ['auth', 'status', '--json'], { timeout: 12000, env: claudeEnv(null, null, true) });
    try { parsed = JSON.parse(result.stdout.trim()); } catch {
      try { const match = /(\{[\s\S]*\})/.exec(result.stdout); if (match) parsed = JSON.parse(match[1]); } catch {}
    }
  }
  const cliLoggedIn = Boolean(parsed?.loggedIn);
  if (cliLoggedIn) {
    const email = parsed.email || parsed.account?.emailAddress || parsed.account?.email || null;
    const known = (await accountStore.list('claude')).find(account => account.kind === 'cli');
    if (!known) await accountStore.add({ provider: 'claude', kind: 'cli', secret: 'claude-code-cli-login', email, label: email || 'Claude Code sign-in' }).catch(() => {});
    else if (email && !known.email) await accountStore.update(known.id, { email }).catch(() => {});
  } else {
    for (const account of await accountStore.list('claude')) if (account.kind === 'cli') await accountStore.remove(account.id);
  }
  const accounts = await accountStore.list('claude');
  const active = accounts.find(account => account.active) || null;
  const signedIn = Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY || active);
  const method = active?.kind === 'api_key' ? 'api-key' : active?.kind === 'subscription' ? 'oauth-token' : active?.kind === 'cli' ? (parsed?.authMethod || 'claude.ai') : 'none';
  const detail = !claudePath && !signedIn ? 'Install Claude Code or add an Anthropic API key to use Claude.'
    : active ? `Using ${active.label}.`
    : 'Not signed in. Sign in with your Claude subscription, or add a setup token or an API key.';
  const data = {
    installed: Boolean(claudePath) || signedIn,
    version: claudeVersion,
    path: claudePath,
    signedIn,
    cliLoggedIn,
    authMethod: method,
    detail,
    accounts,
    activeAccountId: active?.id || null,
    rateLimits: currentClaudeUsage(claudeRateLimits, active?.id),
    models: CLAUDE_MODELS,
    permissionMode: await readClaudePermissionMode(),
    consoleProfileSignInOffered: Boolean(parsed?.consoleProfileSignInOffered),
  };
  claudeStatusCache = { at: Date.now(), data };
  return data;
}

async function addClaudeAccount(kind, secret, label = null) {
  const count = (await accountStore.list('claude')).filter(account => account.kind === kind).length;
  const fallback = kind === 'subscription' && count ? `Claude subscription ${count + 1}` : null;
  const fingerprint = createHash('sha256').update(secret).digest('hex').slice(0, 16);
  const account = await accountStore.add({ provider: 'claude', kind, secret, label: label || fallback, fingerprint });
  await accountStore.setActive('claude', account.id);
  accountSecrets.delete(account.id);
  claudeStatusCache = { at: 0, data: null };
  return { saved: true, account: await accountStore.get(account.id) };
}

async function saveClaudeToken(value, label = null) {
  const clean = String(value || '').trim();
  if (!clean) throw new Error('Paste the token printed by `claude setup-token`.');
  if (!/^sk-ant-oat/.test(clean) || clean.length < 20 || /\s/.test(clean)) throw new Error('That does not look like a Claude setup token. It starts with sk-ant-oat.');
  return addClaudeAccount('subscription', clean, label);
}

async function saveAnthropicKey(value, label = null) {
  const clean = String(value || '').trim();
  if (!/^sk-ant-/.test(clean) || clean.length < 20) throw new Error('Paste an Anthropic API key that starts with sk-ant-.');
  return addClaudeAccount('api_key', clean, label);
}

async function clearClaudeAuth() {
  try { await import('node:fs/promises').then(fs => fs.unlink(CLAUDE_TOKEN_FILE)); } catch {}
  try { await import('node:fs/promises').then(fs => fs.unlink(ANTHROPIC_KEY_FILE)); } catch {}
  savedSecrets.clear();
  for (const account of await accountStore.list('claude')) await accountStore.remove(account.id);
  accountSecrets.clear();
  if (claudePath) {
    await runProcess(claudePath, ['auth', 'logout'], { timeout: 12000 });
  }
  claudeStatusCache = { at: 0, data: null };
  clearClaudeUsage();
  return { signedOut: true };
}

let claudeLoginProcess = null;
let claudeRateLimits = null;

// The active Claude account's usage windows, asked from Anthropic at most
// once a minute so the account popout shows them like the Codex one does,
// not only after a reply has reported them. API-key accounts have none.
let claudeUsageRefresh = { at: 0, accountId: null, promise: null };
let claudeUsageGeneration = 0;
function clearClaudeUsage() {
  claudeUsageGeneration++;
  claudeUsageRefresh = { at: 0, accountId: null, promise: null };
  claudeRateLimits = null;
  claudeStatusCache = { at: 0, data: null };
}
async function refreshClaudeUsage() {
  const account = await accountStore.active('claude');
  if (claudeUsageRefresh.accountId && claudeUsageRefresh.accountId !== (account?.id || null)) clearClaudeUsage();
  if (claudeRateLimits?.accountId && claudeRateLimits.accountId !== account?.id) claudeRateLimits = null;
  if (!account || account.kind === 'api_key') return null;
  if (Date.now() - claudeUsageRefresh.at < 60_000) return claudeUsageRefresh.promise;
  const generation = claudeUsageGeneration;
  const promise = (async () => {
    const token = account.kind === 'cli' ? await readClaudeCliToken() : await accountSecret(account.id);
    const started = new Date().toISOString();
    const limits = await fetchClaudeUsage(token, { accountId: account.id });
    if (limits && generation === claudeUsageGeneration && (await accountStore.active('claude'))?.id === account.id) {
      // A reply's rate_limit_event that arrived during the lookup is fresher.
      claudeRateLimits = mergeClaudeUsage(claudeRateLimits, { ...limits, at: started });
      claudeStatusCache = { at: 0, data: null };
    }
    return limits;
  })().catch(() => null);
  claudeUsageRefresh = { at: Date.now(), accountId: account.id, promise };
  return promise;
}

// Claude Code's sign-in screens need a real terminal, so they open in a
// console window the user can see. Sign-in is detected by polling.
function openClaudeConsole(title, args) {
  if (!claudePath) throw new Error('Claude Code is not installed on this PC. Add an Anthropic API key instead.');
  const line = `start "${title}" cmd /k ""${claudePath}" ${args.join(' ')}"`;
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true, cwd: ROOT, env: claudeEnv(null, null, true),
  });
  child.unref();
}

let claudeLoginWatch = null;
async function startClaudeLogin(mode = 'claudeai') {
  const before = await claudeAuthStatus(true);
  openClaudeConsole('Claude sign-in', mode === 'console' ? ['auth', 'login', '--console'] : ['auth', 'login', '--claudeai']);
  emit('claude-login', { status: 'waiting', mode, message: 'Finish signing in in the Claude window and your browser. This page updates when you are signed in.' });
  clearInterval(claudeLoginWatch);
  const startedAt = Date.now();
  claudeLoginWatch = setInterval(async () => {
    const status = await claudeAuthStatus(true).catch(() => null);
    if (status?.cliLoggedIn && !before.cliLoggedIn) {
      clearInterval(claudeLoginWatch);
      const cli = status.accounts.find(account => account.kind === 'cli');
      if (cli) await accountStore.setActive('claude', cli.id);
      claudeStatusCache = { at: 0, data: null };
      usageGate.clear('claude');
      emit('claude-login', { status: 'success', detail: 'Signed in with your Claude subscription.' });
    } else if (Date.now() - startedAt > 8 * 60 * 1000) {
      clearInterval(claudeLoginWatch);
      emit('claude-login', { status: 'failed', error: 'Claude sign-in did not finish. Try again, or add a setup token.' });
    }
  }, 3000);
  return { started: true, mode: 'console-window' };
}

async function startClaudeSetupToken() {
  openClaudeConsole('Claude setup token', ['setup-token']);
  emit('claude-login', { status: 'waiting', mode: 'setup-token', message: 'Sign in in the Claude window, then paste the token it prints (sk-ant-oat…) here.' });
  return { started: true, mode: 'console-window', needsPaste: true };
}

function claudeSpawn(model, cwd, permissionMode, oauthToken, apiKey, sessionId, { effort = null, extraDirs = [], cliLogin = false } = {}) {
  if (sessionId && !/^[0-9a-f-]{36}$/i.test(String(sessionId))) throw new Error('This Claude session id is not valid.');
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode', permissionMode,
    '--permission-prompts', 'none',
  ];
  const modelArg = claudeModelArg(model);
  if (modelArg) args.push('--model', modelArg);
  if (sessionId) args.push('--resume', sessionId);
  if (CLAUDE_EFFORTS.includes(effort)) args.push('--effort', effort);
  // Attachments live outside the project; let Claude read just those folders.
  for (const dir of [...new Set(extraDirs)]) args.push('--add-dir', dir);

  const isScript = /\.(cmd|bat)$/i.test(claudePath);
  const run = isScript ? scriptInvocation(claudePath, args) : { command: claudePath, args, options: {} };

  return spawn(run.command, run.args, {
    ...run.options,
    cwd: cwd && isAbsolute(cwd) ? cwd : process.cwd(),
    env: claudeEnv(oauthToken, apiKey, cliLogin),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}


// Attachments as Messages API content: images and PDFs as files, text-like
// files inline, anything else named so Claude knows it was attached.
const CLAUDE_IMAGE_TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp']]);
async function claudeAttachmentBlocks(paths) {
  const blocks = [];
  for (const path of paths) {
    const ext = extname(path).toLowerCase();
    const name = basename(path);
    if (CLAUDE_IMAGE_TYPES.has(ext)) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: CLAUDE_IMAGE_TYPES.get(ext), data: (await readFile(path)).toString('base64') } });
    } else if (ext === '.pdf') {
      blocks.push({ type: 'document', title: name, source: { type: 'base64', media_type: 'application/pdf', data: (await readFile(path)).toString('base64') } });
    } else if (TEXT_ATTACHMENT.test(path)) {
      blocks.push({ type: 'text', text: `Attached file ${name}:\n${(await readFile(path, 'utf8')).slice(0, 400_000)}` });
    } else {
      blocks.push({ type: 'text', text: `Attached file ${name} (${ext.slice(1).toUpperCase()}) could not be read as text through the API. Convert it to PDF or text to share its contents.` });
    }
  }
  return blocks;
}

async function sendClaudeDirectApi(apiKey, message, model, session, assistantItem, attachments = []) {
  const antModel = claudeApiModel(model);
  const apiMessages = [];
  for (const m of session.messages) {
    if (m === assistantItem) continue;
    if (m.role === 'user' || m.role === 'assistant') {
      if (m.role === 'assistant' && Array.isArray(m.providerContent) && m.providerContent.length) {
        apiMessages.push({ role: 'assistant', content: m.providerContent });
        continue;
      }
      const text = String(m.text || '').trim();
      if (!text) continue;
      apiMessages.push({ role: m.role, content: text });
    }
  }
  if (!apiMessages.length) {
    apiMessages.push({ role: 'user', content: message });
  }
  if (attachments.length) {
    const last = apiMessages.findLast(item => item.role === 'user');
    const text = typeof last.content === 'string' ? last.content : '';
    last.content = [...await claudeAttachmentBlocks(attachments), ...(text ? [{ type: 'text', text }] : [])];
  }

  const contextWindow = claudeContextWindow(antModel);
  const compactAt = Math.max(50_000, Math.floor(contextWindow * 0.8));
  const contextManagement = pause => ({ edits: [{
    type: 'compact_20260112',
    trigger: { type: 'input_tokens', value: compactAt },
    pause_after_compaction: pause,
  }] });
  const request = async (pauseAfterCompaction, inputMessages) => {
    let response;
    try {
      response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'compact-2026-01-12',
        },
        body: JSON.stringify({
          model: antModel,
          max_tokens: 8192,
          messages: inputMessages,
          context_management: contextManagement(pauseAfterCompaction),
        }),
      });
    } catch (error) {
      throw new Error(`Could not reach the Anthropic API: ${error.message}`);
    }
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      const detail = errData?.error?.message || `Anthropic API returned ${response.status}`;
      if (response.status === 401) throw new Error('Anthropic rejected the API key (401). Update it in Settings → Claude.');
      if (response.status === 429) throw new Error('Anthropic rate limit reached (429). Wait a moment and retry.');
      throw new Error(detail);
    }
    return response.json();
  };

  let data = await request(true, apiMessages);
  const blocks = Array.isArray(data.content) ? data.content : [];
  const checkpoint = blocks.filter(part => part?.type === 'compaction');
  const checkpointHasSummary = checkpoint.some(part => part.content != null || part.encrypted_content != null);
  let continuationContent = null;
  if (data.stop_reason === 'compaction' && !checkpointHasSummary) {
    throw new Error('Claude could not create a context summary, so the conversation was kept intact. Retry after shortening the latest message.');
  }
  if (data.stop_reason === 'compaction' && checkpointHasSummary) {
    assistantItem.providerContent = checkpoint;
    session.compaction = {
      active: true, reason: 'auto', startedAt: new Date().toISOString(),
      model: antModel, provider: 'claude',
    };
    emitSelectedChat(session);
    const continuationMessages = [...apiMessages, { role: 'assistant', content: checkpoint }];
    data = await request(false, continuationMessages);
    continuationContent = Array.isArray(data.content) ? data.content : [];
    const continuation = {
      id: `claude_compact_${Date.now()}`,
      role: 'assistant', text: '', providerContent: continuationContent,
    };
    session.messages.push(continuation);
  }
  const responseContent = continuationContent || blocks;
  const reply = responseContent
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim();
  if (!reply) throw new Error('Anthropic returned an empty response.');
  if (!continuationContent) assistantItem.providerContent = responseContent;
  const modelId = data.model || antModel;
  const turn = {
    input_tokens: Number(data.usage?.input_tokens || 0),
    output_tokens: Number(data.usage?.output_tokens || 0),
    cache_creation_input_tokens: Number(data.usage?.cache_creation_input_tokens || 0),
    cache_read_input_tokens: Number(data.usage?.cache_read_input_tokens || 0),
  };
  session.usage = claudeUsageSnapshot(modelId, turn, session.usage, { costKind: 'api' });
  assistantItem.text = reply;
  if (checkpoint.length) {
    session.compaction = {
      active: false, reason: 'auto',
      startedAt: session.compaction?.startedAt || null,
      endedAt: new Date().toISOString(), model: modelId,
      tokens: turn.input_tokens,
    };
  }
  session.state = 'completed';
  session.error = null;
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
  finishVoiceTurn(session, reply);
  return session;
}

async function sendClaude(message, model, cwd, session, { attachments = [], effort = null } = {}) {
  claudeModelArg(model || session.model);
  const credentials = await claudeCredentials(session);
  const { oauthToken = null, apiKey = null } = credentials;
  const status = await claudeAuthStatus();
  session.accountId = credentials.account?.id || session.accountId || null;
  if (!oauthToken && !apiKey && !(credentials.account?.kind === 'cli' && status.cliLoggedIn)) {
    throw new Error('Claude is not connected. Open Settings › Provider accounts to sign in with your Claude subscription, a setup token or an API key.');
  }

  const assistantItem = { id: `claude_${Date.now()}`, role: 'assistant', text: '' };
  session.messages.push(assistantItem);
  session.state = 'working';
  session.provider = 'claude';
  session.model = model || session.model || 'claude-sonnet-5-5';
  session.cwd = cwd || session.cwd || null;
  emitSelectedChat(session);
  let settled = false;

  const settle = (state, error = null) => {
    if (settled) return;
    settled = true;
    if (session.runId) providerRunProcesses.delete(session.runId);
    if (session.compaction?.active) {
      session.compaction = { ...session.compaction, active: false, endedAt: new Date().toISOString() };
    }
    session.state = state;
    session.error = error ? redactSecrets(readableError(error)) : null;
    session.updatedAt = new Date().toISOString();
    emitSelectedChat(session);
    finishVoiceTurn(session, state === 'completed' ? assistantItem.text : null);
    void processPendingQueue(session);
  };

  // With Claude Code installed every account runs through it, so a chat keeps
  // one resumable session while the user switches between accounts.
  if (apiKey && !claudePath && !['agent', 'team'].includes(session.workType)) {
    void sendClaudeDirectApi(apiKey, message, session.model, session, assistantItem, attachments)
      .catch(error => settle('failed', error.message));
    return session;
  }

  // Claude Code opens attachments itself with its file tools, including images and PDFs.
  if (attachments.length) {
    message = [message, '', 'Attached files (open each one before answering):', ...attachments.map(path => `- ${path}`)].join('\n');
  }
  const permissionMode = await readClaudePermissionMode();
  let proc;
  try {
    proc = claudeSpawn(session.model, session.cwd, permissionMode, oauthToken, apiKey, session.sessionId, {
      cliLogin: Boolean(credentials.cliLogin),
      effort,
      extraDirs: attachments.map(path => dirname(path)),
    });
  } catch (error) {
    settle('failed', error.message);
    return session;
  }
  if (session.runId) providerRunProcesses.set(session.runId, proc);
  let stderr = '';
  let sawResult = false;
  let sawDelta = false;

  const handleEvent = event => {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'system' && event.subtype === 'init') {
      if (event.session_id) session.sessionId = event.session_id;
      if (event.model) session.model = event.model;
      emit('claude-status', { ready: true, sessionId: session.sessionId, model: session.model });
      return;
    }
    if (event.type === 'system' && event.subtype === 'status') {
      // Claude prints a status line every 30 seconds while it compacts. Open
      // one marker for the whole compaction instead of restarting it each time.
      if (event.status === 'compacting') {
        if (!session.compaction?.active) {
          session.compaction = {
            active: true,
            reason: 'auto',
            startedAt: new Date().toISOString(),
            model: session.model,
          };
          emitSelectedChat(session);
        }
      } else if (event.compact_result === 'failed') {
        session.compaction = {
          ...(session.compaction || {}),
          active: false,
          endedAt: new Date().toISOString(),
          error: event.message || 'Context compaction failed.',
        };
        emitSelectedChat(session);
      }
      return;
    }
    if (event.type === 'system' && event.subtype === 'compact_boundary') {
      const meta = event.compact_metadata || {};
      const postTokens = Number(meta.post_tokens);
      session.compaction = {
        active: false,
        reason: meta.trigger === 'manual' ? 'manual' : 'auto',
        startedAt: session.compaction?.startedAt || null,
        endedAt: new Date().toISOString(),
        model: session.model,
        preTokens: Number(meta.pre_tokens) || null,
        postTokens: Number.isFinite(postTokens) ? postTokens : null,
        durationMs: Number(meta.duration_ms) || null,
      };
      if (session.usage && Number.isFinite(postTokens)) {
        session.usage.last = {
          ...(session.usage.last || {}),
          input_tokens: postTokens,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        };
      }
      session.updatedAt = new Date().toISOString();
      emitSelectedChat(session);
      return;
    }
    // Subscription sessions report their five-hour and weekly windows.
    if (event.type === 'rate_limit_event' && event.rate_limit_info) {
      const info = event.rate_limit_info;
      claudeRateLimits = { ...(currentClaudeUsage(claudeRateLimits, session.accountId) || {}), [info.rateLimitType || 'current']: {
        status: info.status || null, resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null,
        usedPercent: Number.isFinite(info.utilization) ? Math.round(info.utilization * 100) : null,
      }, accountId: session.accountId || null, at: new Date().toISOString() };
      claudeStatusCache = { at: 0, data: null };
    }
    if (event.type === 'stream_event') {
      const inner = event.event || {};
      if (inner.type === 'content_block_delta' && inner.delta?.type === 'text_delta') {
        const delta = inner.delta.text || '';
        if (delta) {
          assistantItem.text += delta;
          sawDelta = true;
          if (session === chat) emit('chat-delta', { threadId: session.sessionId || 'claude', itemId: assistantItem.id, delta });
        }
      }
      if (inner.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
        const name = inner.content_block.name || 'tool';
        session.messages.push({ id: `claude-tool-${Date.now()}-${inner.index}`, role: 'tool', text: `${name} started` });
        emitSelectedChat(session);
      }
      return;
    }
    if (event.type === 'assistant' && event.message?.content) {
      const blocks = Array.isArray(event.message.content) ? event.message.content : [];
      const text = blocks.filter(block => block.type === 'text').map(block => block.text || '').join('');
      if (!sawDelta && text) assistantItem.text = text;
      for (const block of blocks) {
        if (block.type === 'tool_use') {
          const name = block.name || 'tool';
          const item = [...session.messages].reverse().find(entry => entry.role === 'tool' && entry.text.startsWith(`${name} started`));
          if (item) item.text = `${name} completed`;
        }
      }
      return;
    }
    if (event.type === 'result') {
      sawResult = true;
      if (!assistantItem.text && typeof event.result === 'string') assistantItem.text = event.result;
      if (event.usage) {
        const modelId = event.model || session.usage?.model || session.model;
        const turn = {
          input_tokens: Number(event.usage.input_tokens || 0),
          output_tokens: Number(event.usage.output_tokens || 0),
          cache_creation_input_tokens: Number(event.usage.cache_creation_input_tokens || 0),
          cache_read_input_tokens: Number(event.usage.cache_read_input_tokens || 0),
        };
        const hasTokens = turn.input_tokens + turn.output_tokens + turn.cache_creation_input_tokens + turn.cache_read_input_tokens > 0;
        const turnCost = hasTokens
          ? anthropicCostUsd(modelId, turn)
          : Number(event.total_cost_usd || 0);
        session.usage = claudeUsageSnapshot(modelId, turn, session.usage, { turnCost, costKind: 'subscription' });
        session.usage.provider_total_cost_usd = event.total_cost_usd != null ? Number(event.total_cost_usd) : null;
      }
      if (event.session_id) session.sessionId = event.session_id;
      if (event.is_error || (event.subtype && event.subtype !== 'success')) {
        settle('failed', String(event.result || event.subtype || 'Claude returned an error.'));
      } else {
        settle('completed');
      }
    }
  };

  readline.createInterface({ input: proc.stdout }).on('line', line => {
    if (!line.trim()) return;
    try { handleEvent(JSON.parse(line)); } catch {
      appendLog(`[claude] unparsed output: ${line.slice(0, 400)}`);
    }
  });
  proc.stderr.on('data', chunk => {
    stderr += String(chunk || '');
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });
  proc.on('error', error => settle('failed', `Could not start Claude Code: ${error.message}`));
  proc.on('close', code => {
    if (!settled) {
      if (session.interruptRequested) settle('interrupted');
      else if (sawResult || assistantItem.text) settle('completed');
      else {
        const hint = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ') || `Claude exited with code ${code}.`;
        settle('failed', hint.slice(0, 1200));
      }
    }
    emitSelectedChat(session);
  });

  try {
    proc.stdin.write(message);
    proc.stdin.end();
  } catch (error) {
    settle('failed', `Could not send the message to Claude: ${error.message}`);
  }
  return session;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, () => {});
    } else if (process.platform === 'darwin') {
      execFile('open', [url], () => {});
    } else {
      execFile('xdg-open', [url], () => {});
    }
  } catch {}
}

/* ------------------------------------------------------------------ */
/* OpenCode                                                            */
/* ------------------------------------------------------------------ */

async function getOpenCodeService() {
  try {
    const serviceFile = join(homedir(), '.local', 'state', 'opencode', 'service.json');
    if (existsSync(serviceFile)) {
      const data = JSON.parse(await readFile(serviceFile, 'utf8'));
      if (data?.url && data?.password) return data;
    }
  } catch {}
  return null;
}

async function opencodeFetch(path, options = {}) {
  const service = await getOpenCodeService();
  if (!service) throw new Error('OpenCode service is not running. Launch OpenCode first.');
  const auth = 'Basic ' + Buffer.from('opencode:' + service.password).toString('base64');
  const headers = {
    Authorization: auth,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const url = `${service.url.replace(/\/+$/, '')}${path.startsWith('/') ? path : '/' + path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(3500), ...options, headers });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`OpenCode ${res.status}: ${errBody || res.statusText}`);
  }
  return res.status === 204 ? null : res.json();
}

async function listOpenCodeSessions() {
  const sessions = [];
  const seenCursors = new Set();
  let cursor = '';
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ limit: '500', order: 'desc', archived: 'false' });
    if (cursor) params.set('cursor', cursor);
    const result = await opencodeFetch('/api/session?' + params.toString());
    const rows = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : [];
    sessions.push(...rows);
    const next = String(result?.cursor?.next || '');
    if (!next || seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return sessions;
}

async function listOpenCodeActiveSessionIds() {
  const result = await opencodeFetch('/api/session/active');
  const rows = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : [];
  return new Set(rows.map(row => String(row?.id || row?.sessionID || row?.sessionId || '')).filter(Boolean));
}

async function listOpenCodeMessages(sessionId) {
  const messages = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  let cursor = '';
  for (let page = 0; page < 200; page += 1) {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    else params.set('order', 'asc');
    const result = await opencodeFetch(
      `/api/session/${encodeURIComponent(sessionId)}/message?${params.toString()}`,
    );
    const rows = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : [];
    for (const row of rows) {
      const id = String(row?.id || '');
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      messages.push(row);
    }
    const next = String(result?.cursor?.next || '');
    if (!next || seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return messages;
}

async function listCodexThreads() {
  const threads = [];
  const seenCursors = new Set();
  let cursor = '';
  for (let page = 0; page < 50; page += 1) {
    const params = { limit: 100, sortKey: 'updated_at', archived: false, modelProviders: [] };
    if (cursor) params.cursor = cursor;
    const result = await rpc('thread/list', params);
    if (!Array.isArray(result?.data)) throw new Error('Codex returned an invalid thread list.');
    threads.push(...result.data);
    const next = String(result.nextCursor || '');
    if (!next || seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return { data: threads };
}

async function openCodeSessionInfo(sessionId) {
  if (!sessionId) return null;
  const result = await opencodeFetch('/api/session/' + encodeURIComponent(sessionId)).catch(() => null);
  const value = result?.data || result || null;
  return value?.info ? { ...value.info, ...value } : value;
}

function applyOpenCodeSessionInfo(session, info) {
  if (!session || !info) return session;
  if (typeof info.title === 'string' && info.title.trim()) session.title = info.title.trim();
  if (info.model?.id) session.model = `opencode/${info.model.id}`;
  else if (info.agent && !session.model) session.model = `opencode-agent/${info.agent}`;
  const directory = info.directory || info.location?.directory || info.cwd || info.path?.cwd || info.project?.directory || info.workspace?.directory;
  if (typeof directory === 'string' && directory.trim()) session.cwd = directory.trim();
  if (Number.isFinite(info.time?.created)) session.createdAt = new Date(info.time.created).toISOString();
  if (Number.isFinite(info.time?.updated)) session.updatedAt = new Date(info.time.updated).toISOString();
  session.outcome = info.outcome || session.outcome || null;
  return session;
}

function openCodeMessageInfo(row) {
  return row?.info || row?.message || row || {};
}

function openCodeMessageType(row) {
  const info = openCodeMessageInfo(row);
  const type = String(row?.type || info?.type || info?.role || '').toLowerCase();
  if (type === 'user' || type === 'assistant' || type === 'compaction' || type === 'synthetic') return type;
  return '';
}

function openCodeMessageParts(row) {
  const info = openCodeMessageInfo(row);
  const parts = row?.parts || info?.parts || row?.content || info?.content;
  return Array.isArray(parts) ? parts : [];
}

function openCodeMessageFiles(row) {
  const info = openCodeMessageInfo(row);
  const files = row?.files || info?.files;
  if (Array.isArray(files)) return files;
  return openCodeMessageParts(row).filter(part => part?.type === 'file' && (part.uri || part.url));
}

function openCodeMessageText(row) {
  const info = openCodeMessageInfo(row);
  const direct = row?.text || row?.payload?.text || info?.text || info?.payload?.text;
  if (typeof direct === 'string' && direct.trim()) return direct;
  return openCodeMessageParts(row)
    .filter(part => part?.type === 'text' || typeof part === 'string')
    .map(part => typeof part === 'string' ? part : part.text || '')
    .join('\n').trim();
}

function openCodeMessageTime(row) {
  const info = openCodeMessageInfo(row);
  return row?.time || info?.time || {};
}

function openCodeSessionBusy(info) {
  const time = info?.time || {};
  return Boolean(time.busy && (!time.idle || time.busy > time.idle));
}

// The inbox is OpenCode's durable queue. Reading it is the only reliable way
// to show messages that have not been delivered yet, including ones queued by
// the OpenCode app itself.
async function syncOpenCodeInbox(session) {
  if (!session?.sessionId) return session;
  const result = await opencodeFetch('/api/session/' + encodeURIComponent(session.sessionId) + '/inbox').catch(() => null);
  const rows = Array.isArray(result?.data) ? result.data : null;
  if (!rows) return session;
  session.inbox = rows
    .filter(row => row && row.id && row.type === 'user')
    .map(row => ({
      id: String(row.id),
      text: String(row.payload?.text || '').trim(),
      delivery: row.delivery === 'steer' ? 'steer' : 'queue',
      at: Number.isFinite(row.time?.created) ? new Date(row.time.created).toISOString() : new Date().toISOString(),
    }))
    .filter(row => row.text);
  session.queued = session.inbox.filter(row => row.delivery === 'queue').length;
  return session;
}

async function getOpenCodeModels() {
  try {
    const [modelRes, agentRes] = await Promise.allSettled([
      opencodeFetch('/api/model'),
      opencodeFetch('/api/agent'),
    ]);

    const modelsData = modelRes.status === 'fulfilled' && Array.isArray(modelRes.value?.data)
      ? modelRes.value.data
      : [];
    const agentsData = agentRes.status === 'fulfilled' && Array.isArray(agentRes.value?.data)
      ? agentRes.value.data
      : [];

    const agents = agentsData
      .filter(a => a && !a.hidden)
      .map(a => {
        const variants = [
          { reasoningEffort: 'low' },
          { reasoningEffort: 'medium' },
          { reasoningEffort: 'high' },
          { reasoningEffort: 'max' },
        ];
        return {
          id: `opencode-agent/${a.id}`,
          rawId: a.id,
          agentId: a.id,
          displayName: `[OpenCode Agent] ${a.name || a.id}`,
          description: a.description || '',
          provider: 'opencode',
          isAgent: true,
          isFree: true,
          needsApiKey: false,
          raw: {
            ...a,
            supportedReasoningEfforts: variants,
            defaultReasoningEffort: 'medium',
            context_window: 1048576,
          },
        };
      });

    const models = modelsData.map(m => {
      const variants = Array.isArray(m.variants)
        ? m.variants.filter(variant => variant && typeof variant.id === 'string' && variant.id && variant.id !== 'default')
        : [];
      const isFree = Boolean(
        (m.cost && Array.isArray(m.cost) && m.cost[0]?.input === 0) ||
        m.settings?.apiKey === 'public' ||
        /free/i.test(m.id || '') ||
        /free/i.test(m.name || '')
      );
      const contextWindow = m.limit?.context || (m.providerID === 'openai' ? 628000 : 1048576);
      return {
        id: `opencode/${m.id}`,
        rawId: m.id,
        displayName: m.name || m.id,
        provider: 'opencode',
        providerID: m.providerID,
        isAgent: false,
        isFree,
        needsApiKey: !isFree,
        raw: {
          ...m,
          supportedReasoningEfforts: variants.map(variant => ({ reasoningEffort: variant.id })),
          defaultReasoningEffort: '',
          context_window: contextWindow,
        },
      };
    });

    return [...agents, ...models];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* OpenCode live turn state                                            */
/* ------------------------------------------------------------------ */

// OpenCode sessions this companion owns, keyed by OpenCode session id.
const openCodeSessions = new Map();
const openForms = openCodeQuestions(opencodeFetch, id => openCodeSessions.has(id), emit);
const openCodeSyncTimers = new Map();
let openCodeEventController = null;
let openCodeEventRetry = null;

function openCodeIsoTime(value) {
  const number = Number(value);
  return number > 0 ? new Date(number).toISOString() : new Date().toISOString();
}

const OPEN_CODE_IMAGE_MIME = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp'],
]);

function openCodeAttachmentName(file) {
  if (typeof file?.name === 'string' && file.name) return file.name;
  try {
    const url = new URL(file?.uri || file?.url || '');
    if (url.protocol === 'file:') return basename(fileURLToPath(url));
  } catch {}
  return 'Attachment';
}

function openCodeToolLabel(part) {
  const name = String(part?.name || 'tool');
  const input = part?.state?.input || {};
  if (name === 'shell' || name === 'bash') return 'Terminal command';
  if (name === 'read') return `Read ${input.filePath || input.path || 'file'}`;
  if (name === 'write' || name === 'edit') return `${name === 'edit' ? 'Edit' : 'Write'} ${input.filePath || input.path || 'file'}`;
  return name.replace(/[-_]/g, ' ').replace(/^./, character => character.toUpperCase());
}

// Rebuild a chat session from OpenCode's authoritative message log. This gives
// us reasoning, text and tool cards in the same order the server recorded them.
async function syncOpenCodeSession(session) {
  if (!session?.sessionId) return session;
  const rows = await listOpenCodeMessages(session.sessionId);

  const entries = [];
  let input = 0;
  let output = 0;
  let reasoningTokens = 0;
  let cacheRead = 0;

  for (const row of rows) {
    const info = openCodeMessageInfo(row);
    const type = openCodeMessageType(row);
    const time = openCodeMessageTime(row);
    const parts = openCodeMessageParts(row);
    if (type === 'compaction') {
      const model = row.model?.id ? `opencode/${row.model.id}` : session.model;
      const compactionStatus = row.status === 'running' ? 'running' : row.status === 'failed' ? 'failed' : 'completed';
      entries.push({
        id: row.id,
        role: 'tool',
        outputType: 'tool',
        text: 'Context compacted',
        status: compactionStatus === 'running' ? 'Running' : compactionStatus === 'failed' ? 'Failed' : 'Completed',
        command: '',
        output: row.summary || row.error?.message || '',
        model,
        at: openCodeIsoTime(time.created),
      });
      session.compaction = {
        active: compactionStatus === 'running',
        reason: row.reason || 'auto',
        startedAt: openCodeIsoTime(time.created),
        endedAt: compactionStatus === 'running' ? null : openCodeIsoTime(time.completed || time.updated || time.created),
        model,
        ...(compactionStatus === 'failed' ? { error: row.error?.message || 'OpenCode could not compact this context.' } : {}),
        ...(row.summary ? { text: row.summary } : {}),
      };
      continue;
    }
    if (type === 'user') {
      const userText = openCodeUserText(row);
      if (userText === null) continue;
      const messageId = row.id || info.id || info.messageID || info.messageId;
      const files = openCodeMessageFiles(row);
      entries.push({
        id: messageId,
        role: 'user',
        text: userText,
        attachments: files.flatMap((file, index) => {
          const name = openCodeAttachmentName(file);
          const declaredMime = file?.mime || file?.mediaType || '';
          const mime = declaredMime.startsWith('image/') ? declaredMime : OPEN_CODE_IMAGE_MIME.get(extname(name).toLowerCase()) || '';
          if (![...OPEN_CODE_IMAGE_MIME.values()].includes(mime)) return [];
          return [{
          provider: 'opencode',
          messageId,
          index,
          name,
          mime,
          uri: file?.uri || file?.url || '',
          }];
        }),
        at: openCodeIsoTime(time.created),
      });
      continue;
    }
    if (type !== 'assistant') continue;

    const text = parts.filter(part => part.type === 'text').map(part => part.text || '').join('');
    const reasoning = parts.filter(part => part.type === 'reasoning').map(part => part.text || '').join('');
    const tools = parts.filter(part => part.type === 'tool' || part.type === 'tool-call');
    const at = openCodeIsoTime(time.created);

    if (text || reasoning) {
      entries.push({ id: row.id || info.id || info.messageID || info.messageId, role: 'assistant', text, reasoning, at });
    }

    for (const tool of tools) {
      const state = tool.state || {};
      const toolOutput = Array.isArray(state.content)
        ? state.content.filter(item => item.type === 'text').map(item => item.text || '').join('\n')
        : '';
      entries.push({
        id: 'tool:' + (tool.id || row.id),
        role: 'tool',
        text: openCodeToolLabel(tool),
        status: state.status === 'running' ? 'Running' : state.status === 'error' ? 'Failed' : 'Completed',
        command: state.input?.command || '',
        output: toolOutput,
        exitCode: state.metadata?.exit,
        at: openCodeIsoTime(tool.time?.created || row.time?.created),
      });
    }

    input += info.tokens?.input || row.tokens?.input || 0;
    output += info.tokens?.output || row.tokens?.output || 0;
    reasoningTokens += info.tokens?.reasoning || row.tokens?.reasoning || 0;
    cacheRead += info.tokens?.cache?.read || row.tokens?.cache?.read || 0;
  }

  // The inbox owns messages that have not been delivered yet. Keeping a local
  // copy of a delivered message makes it survive forever after the server
  // records the real one, which is what produced phantom "queued" counts.
  session.messages = entries;
  if (input || output || reasoningTokens || cacheRead) {
    const contextWindow = session.contextWindow || (session.model && session.model.includes('openai') ? 628000 : 1048576);
    session.usage = {
      input_tokens: input,
      output_tokens: output,
      reasoning_output_tokens: reasoningTokens,
      cached_input_tokens: cacheRead,
      context_window: contextWindow,
      model_context_window: contextWindow,
    };
  }
  const latestTime = openCodeMessageTime(rows.at(-1));
  const latestMessageTime = Number(latestTime.created || latestTime.updated || 0);
  if (latestMessageTime > 0) session.updatedAt = new Date(latestMessageTime).toISOString();
  emitSelectedChat(session);
  return session;
}

function scheduleOpenCodeSync(session, delay = 120) {
  if (!session?.sessionId || openCodeSyncTimers.has(session.sessionId)) return;
  const timer = setTimeout(() => {
    openCodeSyncTimers.delete(session.sessionId);
    void syncOpenCodeSession(session).catch(() => {});
  }, delay);
  openCodeSyncTimers.set(session.sessionId, timer);
}

function applyOpenCodeDelta(session, data, field) {
  const id = data?.assistantMessageID;
  if (!id) return;
  let entry = session.messages.find(message => message.id === id && message.role === 'assistant');
  if (!entry) {
    entry = { id, role: 'assistant', text: '', reasoning: '', at: new Date().toISOString() };
    session.messages.push(entry);
  }
  if (field === 'text') entry.text = (entry.text || '') + (data.delta || '');
  else entry.reasoning = (entry.reasoning || '') + (data.delta || '');
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
}

function finishOpenCodeTurn(session, state, error = null) {
  session.state = state;
  session.error = error;
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
  if (state === 'completed') {
    const reply = session.messages.filter(message => message.role === 'assistant').at(-1)?.text || null;
    finishVoiceTurn(session, reply);
  } else {
    finishVoiceTurn(session, null);
  }
  void processPendingQueue(session);
}

function handleOpenCodeEvent(event) {
  openForms.event(event);
  const data = event?.data || {};
  const type = String(event?.type || '');
  if (type === 'session.created' || type === 'session.updated') {
    emit('thread-list-invalidated', { provider: 'opencode' });
  }
  const session = openCodeSessions.get(data.sessionID);
  if (!session) return;

  if (type === 'session.execution.started' || type === 'session.step.started') {
    if (session.state !== 'working') {
      session.state = 'working';
      session.error = null;
      session.updatedAt = new Date().toISOString();
      emitSelectedChat(session);
    }
    scheduleOpenCodeSync(session, type === 'session.step.started' ? 60 : 120);
    return;
  }
  if (type === 'session.reasoning.delta') return applyOpenCodeDelta(session, data, 'reasoning');
  if (type === 'session.text.delta') return applyOpenCodeDelta(session, data, 'text');
  if (type === 'session.reasoning.ended' || type === 'session.text.ended') return scheduleOpenCodeSync(session, 80);
  if (type.startsWith('session.tool.')) return scheduleOpenCodeSync(session, 90);
  if (type === 'session.compaction.started') {
    session.compaction = {
      active: true,
      reason: data.reason === 'manual' ? 'manual' : 'auto',
      startedAt: new Date().toISOString(),
      model: session.model,
      text: '',
    };
    session.updatedAt = new Date().toISOString();
    emitSelectedChat(session);
    return;
  }
  if (type === 'session.compaction.delta') {
    if (!session.compaction?.active) {
      session.compaction = {
        active: true,
        reason: 'auto',
        startedAt: new Date().toISOString(),
        model: session.model,
        text: '',
      };
    }
    session.compaction.text = ((session.compaction.text || '') + (data.text || '')).slice(-4000);
    emitSelectedChat(session);
    return;
  }
  if (type === 'session.compaction.ended') {
    session.compaction = {
      active: false,
      reason: data.reason === 'manual' ? 'manual' : (session.compaction?.reason || 'auto'),
      startedAt: session.compaction?.startedAt || null,
      endedAt: new Date().toISOString(),
      model: data.model?.id ? `opencode/${data.model.id}` : session.model,
      tokens: data.tokens || null,
      text: data.text || session.compaction?.text || '',
    };
    session.updatedAt = new Date().toISOString();
    emitSelectedChat(session);
    scheduleOpenCodeSync(session, 60);
    return;
  }
  if (type === 'session.compaction.failed') {
    session.compaction = {
      ...(session.compaction || {}),
      active: false,
      endedAt: new Date().toISOString(),
      error: data?.error?.message || data?.message || 'Context compaction failed.',
    };
    session.updatedAt = new Date().toISOString();
    emitSelectedChat(session);
    return;
  }
  if (type === 'session.inbox.enqueued') {
    void syncOpenCodeInbox(session).then(() => emitSelectedChat(session)).catch(() => {});
    return;
  }
  if (type === 'session.inbox.delivered' || type === 'session.inbox.cancelled') {
    const inboxID = String(data.inboxID || '');
    if (inboxID && Array.isArray(session.inbox)) {
      session.inbox = session.inbox.filter(item => item.id !== inboxID);
      session.queued = session.inbox.filter(item => item.delivery === 'queue').length;
    } else {
      void syncOpenCodeInbox(session).catch(() => {});
    }
    emitSelectedChat(session);
    scheduleOpenCodeSync(session, 60);
    return;
  }
  if (type === 'session.execution.succeeded') {
    session.compaction = session.compaction?.active ? { ...session.compaction, active: false, endedAt: new Date().toISOString() } : session.compaction;
    void syncOpenCodeSession(session).catch(() => {}).finally(() => finishOpenCodeTurn(session, 'completed'));
    return;
  }
  if (type === 'session.execution.failed') {
    session.compaction = session.compaction?.active ? { ...session.compaction, active: false, endedAt: new Date().toISOString() } : session.compaction;
    void syncOpenCodeSession(session).catch(() => {});
    finishOpenCodeTurn(session, 'failed', data?.error?.message || data?.message || 'The OpenCode turn failed.');
    return;
  }
  if (type === 'session.execution.interrupted') {
    session.compaction = session.compaction?.active ? { ...session.compaction, active: false, endedAt: new Date().toISOString() } : session.compaction;
    void syncOpenCodeSession(session).catch(() => {});
    finishOpenCodeTurn(session, 'interrupted');
    return;
  }
  if (type === 'session.idle') {
    if (session.compaction?.active) {
      session.compaction = { ...session.compaction, active: false, endedAt: new Date().toISOString() };
      emitSelectedChat(session);
    }
    if (session.state === 'working') finishOpenCodeTurn(session, 'completed');
  }
}

// Restored OpenCode chats must be reattached to the live service. Otherwise
// their model, folder and queue stay frozen at whatever the last app session
// wrote to the database.
let openCodeHydrated = false;
async function rehydrateOpenCodeChats() {
  if (openCodeHydrated || !openCodeSessions.size) return;
  openCodeHydrated = true;
  const activeIds = await listOpenCodeActiveSessionIds().catch(() => null);
  for (const session of openCodeSessions.values()) {
    try {
      const info = await openCodeSessionInfo(session.sessionId);
      if (!info) continue;
      applyOpenCodeSessionInfo(session, info);
      session.state = activeIds
        ? activeIds.has(String(session.sessionId)) ? 'working' : 'idle'
        : openCodeSessionBusy(info) ? 'working' : 'idle';
      if (session.state === 'idle') session.error = null;
      await syncOpenCodeInbox(session).catch(() => {});
      await syncOpenCodeSession(session).catch(() => {});
    } catch {}
  }
}

async function startOpenCodeEvents() {
  if (openCodeEventController) return;  const service = await getOpenCodeService().catch(() => null);
  if (!service) {
    openCodeEventRetry ??= setTimeout(() => {
      openCodeEventRetry = null;
      void startOpenCodeEvents();
    }, 5000);
    return;
  }
  const controller = new AbortController();
  openCodeEventController = controller;
  const auth = 'Basic ' + Buffer.from('opencode:' + service.password).toString('base64');
  try {
    const res = await fetch(service.url.replace(/\/+$/, '') + '/api/event', {
      headers: { Authorization: auth, Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error('OpenCode event stream ' + res.status);
    void openForms.recover().catch(() => {});
    void rehydrateOpenCodeChats();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        const line = frame.split('\n').find(part => part.startsWith('data:'));
        if (!line) continue;
        try { handleOpenCodeEvent(JSON.parse(line.slice(5).trim())); } catch {}
      }
    }
  } catch {
    // The server may not be running yet, or it restarted. Retry below.
  } finally {
    if (openCodeEventController === controller) openCodeEventController = null;
    openCodeEventRetry ??= setTimeout(() => {
      openCodeEventRetry = null;
      void startOpenCodeEvents();
    }, 3000);
  }
}

async function deliverOpenCodeInput(session, message, delivery = 'steer') {
  if (!session?.sessionId) throw new Error('This chat has no OpenCode session yet.');
  const endpoint = '/api/session/' + encodeURIComponent(session.sessionId);
  const result = await opencodeFetch(endpoint + '/prompt', {
    method: 'POST',
    body: JSON.stringify({ text: message, delivery }),
  });
  // Do not invent a local copy of the message: the inbox and message log are
  // authoritative, and a local copy survives forever when delivery succeeds.
  await syncOpenCodeInbox(session).catch(() => {});
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
  return result;
}

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

let accountCache = { at: 0, data: null };
let modelsCache = { at: 0, data: null };
const codexLogins = new Map();

// Codex keeps one sign-in in CODEX_HOME/auth.json. Each signed-in account is
// saved, sealed, and swapped back in when chosen; threads live in CODEX_HOME
// too, so a chat continues on the new account after the app-server restarts.
const CODEX_AUTH_FILE = join(CODEX_HOME, 'auth.json');
async function snapshotCodexAccount() {
  let content;
  try { content = await readFile(CODEX_AUTH_FILE, 'utf8'); } catch { return null; }
  let auth;
  try { auth = JSON.parse(content); } catch { return null; }
  const kind = auth.tokens ? 'chatgpt' : auth.OPENAI_API_KEY ? 'api_key' : null;
  if (!kind) return null;
  const email = kind === 'chatgpt' ? (await codexAccount(true))?.account?.email || null : null;
  const fingerprint = kind === 'api_key' ? createHash('sha256').update(auth.OPENAI_API_KEY).digest('hex').slice(0, 16) : null;
  const saved = await accountStore.add({ provider: 'codex', kind, secret: content, email, fingerprint });
  accountSecrets.delete(saved.id);
  await accountStore.setActive('codex', saved.id);
  return saved;
}

function codexBusy() {
  return [...ownedChats.values()].some(session => session.provider === 'codex' && ['working', 'starting'].includes(session.state))
    || listRuns().some(run => ['starting', 'working'].includes(run.state));
}

async function restartCodex() {
  if (child) {
    const old = child;
    const exited = new Promise(resolve => old.once('exit', resolve));
    try { old.kill(); } catch {}
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
  }
  codexExit = null;
  spawnCodex();
  await initializeCodex();
}

async function switchCodexAccount(id) {
  const target = await accountStore.get(id);
  if (!target || target.provider !== 'codex') throw Error('This account no longer exists.');
  if (target.active && child && codexInitialized) return target;
  if (codexBusy()) throw Error('A ChatGPT / Codex turn is running. Switch accounts when it finishes.');
  await snapshotCodexAccount().catch(() => {});
  const secret = await accountStore.secret(id);
  if (!secret) throw Error('This account needs to sign in again.');
  await writeFile(CODEX_AUTH_FILE, secret, 'utf8');
  await accountStore.setActive('codex', id);
  accountCache = { at: 0, data: null };
  modelsCache = { at: 0, data: null };
  await restartCodex();
  emit('provider-snapshot-invalidated', { provider: 'codex', reason: 'account' });
  return accountStore.get(id);
}

function recordCodexLogin(loginId, status, error = null) {
  codexLogins.set(loginId, { loginId, status, error: error || null });
  if (codexLogins.size > 32) codexLogins.delete(codexLogins.keys().next().value);
}

async function codexAccount(force = false) {
  if (!child) return null;
  if (!force && Date.now() - accountCache.at < 8000) return accountCache.data;
  try {
    const result = await rpc('account/read', { refreshToken: false }, 15000);
    accountCache = { at: Date.now(), data: result };
    return result;
  } catch {
    if (force) accountCache = { at: 0, data: null };
    return force ? null : accountCache.data;
  }
}

async function codexModels(force = false) {
  if (!child) return [];
  if (!force && Date.now() - modelsCache.at < 15000) return modelsCache.data;
  try {
    const result = await rpc('model/list', {}, 15000);
    const models = (result?.data || []).map(model => ({
      id: model.id,
      displayName: model.displayName || model.name || model.id,
      provider: 'codex',
      raw: model,
    }));
    modelsCache = { at: Date.now(), data: models };
    return models;
  } catch {
    if (force) modelsCache = { at: 0, data: null };
    return force ? [] : modelsCache.data || [];
  }
}

async function modelsForProvider(provider) {
  if (provider === 'claude') return (await claudeAuthStatus()).models || [];
  if (provider === 'opencode') return await getOpenCodeModels();
  if (provider === 'codex') return await codexModels(true);
  throw Error('Choose ChatGPT / Codex, Claude, or OpenCode as the team provider.');
}

async function providerSummary(force = false) {
  let account = await codexAccount(force);
  let models = await codexModels(false);
  const identityOf = value => String(value?.account?.accountId || value?.account?.account_id || value?.account?.id || value?.account?.email || '').trim().toLowerCase();
  if (force) {
    const latestAccount = await codexAccount(true);
    if (identityOf(account) !== identityOf(latestAccount)) {
      account = latestAccount;
      models = await codexModels(true);
    } else account = latestAccount;
  }
  const [claude, initialRateLimits] = await Promise.all([
    claudeAuthStatus(force),
    child ? rpc('account/rateLimits/read', {}, 15000).catch(() => null) : null,
  ]);
  let rateLimits = initialRateLimits;
  if (force) {
    const confirmedAccount = await codexAccount(true);
    if (identityOf(account) !== identityOf(confirmedAccount)) {
      account = confirmedAccount;
      models = await codexModels(true);
      rateLimits = child ? await rpc('account/rateLimits/read', {}, 15000).catch(() => null) : null;
      const finalAccount = await codexAccount(true);
      if (identityOf(account) !== identityOf(finalAccount)) rateLimits = null;
      else account = finalAccount;
    }
  }
  const signedIn = Boolean(account?.account?.type);

  let openCodeStarted = await openCodeServiceHealthy();
  if (!openCodeStarted && opencodePath) {
    // Start the local service independently of the desktop UI. The startup
    // path usually makes it ready before this endpoint is first read; this
    // bounded wait also returns models quickly when the desktop just started.
    const launchResult = await Promise.race([
      ensureOpenCodeService(),
      new Promise(resolve => setTimeout(() => resolve(null), 2500)),
    ]);
    if (launchResult?.ok) {
      openCodeStarted = true;
      void startOpenCodeEvents();
    } else if (launchResult === null) {
      void ensureOpenCodeService().then(result => {
        if (result?.ok) void startOpenCodeEvents();
      }).catch(() => {});
    }
  }

  const providers = [
    {
      id: 'codex',
      name: 'ChatGPT / Codex',
      installed: Boolean(codexPath),
      version: codexVersion,
      path: codexPath,
      accountKnown: account != null,
      connected: Boolean(child) && signedIn,
      chatReady: Boolean(child) && signedIn && models.length > 0,
      accountType: account?.account?.type || null,
      plan: account?.account?.planType || null,
      email: account?.account?.email || null,
      accountId: identityOf(account) || null,
      models: signedIn ? models : [],
      detail: !codexPath
        ? 'Codex CLI is not installed. Install it with npm install -g @openai/codex.'
        : !child
          ? (codexExit || 'Codex CLI is installed but its local app server is not running.')
          : !account
            ? 'The local service could not verify the ChatGPT account. Refresh the account status.'
          : !signedIn
            ? 'Sign in with your ChatGPT account to load the models included in your plan.'
            : `${models.length} live model${models.length === 1 ? '' : 's'} available · ${account?.account?.planType || account?.account?.type || 'ChatGPT'}.`,
    },
    {
      id: 'claude',
      name: 'Claude Code',
      installed: Boolean(claudePath),
      version: claudeVersion,
      path: claudePath,
      connected: claude.signedIn,
      chatReady: claude.signedIn,
      authMethod: claude.authMethod,
      models: claude.models,
      permissionMode: claude.permissionMode,
      detail: claude.detail,
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      installed: Boolean(opencodePath),
      version: opencodeVersion,
      connected: openCodeStarted,
      chatReady: openCodeStarted,
      models: await getOpenCodeModels(),
      detail: !opencodePath
        ? 'OpenCode is not installed on this PC.'
        : openCodeStarted
          ? 'The OpenCode background service is running. OpenCode models appear in Chat.'
          : 'Starting the OpenCode background service. Models will appear when it is ready.',
    },
  ];
  if (rateLimits) usageGate.observeRateLimits(rateLimits);
  const codexAccountSnapshot = {
    type: account?.account?.type || null,
    plan: account?.account?.planType || null,
    email: account?.account?.email || null,
    accountId: identityOf(account) || null,
    models: signedIn ? models : [],
    checkedAt: new Date().toISOString(),
  };
  return {
    providers,
    codexAccount: codexAccountSnapshot,
    rateLimits: rateLimits ? { ...rateLimits, accountId: codexAccountSnapshot.accountId } : null,
  };
}

/* ------------------------------------------------------------------ */
/* Chat state                                                          */
/* ------------------------------------------------------------------ */

let chat = {
  provider: null,
  threadId: null,
  sessionId: null,
  model: null,
  state: 'idle',
  messages: [],
  usage: null,
  error: null,
  cwd: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
let chatSelectionRevision = 0;
let listening = false;
let voiceError = null;
let wakeCount = 0;
let conversationActive = false;
let transcript = '';
let voiceCapture = null;
let dictator = null, dictationQueue = '', dictationError = null, dictationReady = false, chatDictationTimer = null;
process.on('exit', () => { try { dictator?.kill(); } catch {} });
let listener = null;

function providerForModel(model) {
  if (isClaudeModel(model)) return 'claude';
  if (String(model || '').startsWith('opencode/') || String(model || '').startsWith('opencode-agent/')) return 'opencode';
  return 'codex';
}

async function processPendingQueue(session) {
  if (!session || session.queueDraining || !session.pendingQueue?.length || session.state === 'working') return;
  session.queueDraining = true;
  const next = session.pendingQueue.shift();
  session.queued = session.pendingQueue.length;
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
  try {
    session.queueError = null;
    await sendChat(next.message, next.fromVoice, next.cwd, next.model, next.attachments, next.effort, session, next.skill);
  } catch (err) {
    session.pendingQueue.unshift(next);
    session.queued = session.pendingQueue.length;
    session.error = err.message;
    session.queueError = err.message;
    session.updatedAt = new Date().toISOString();
    emitSelectedChat(session);
  } finally {
    session.queueDraining = false;
  }
}

function speakThenListen(text) {
  const encoded = Buffer.from(text.slice(0, 2500), 'utf16le').toString('base64');
  const script = `$s=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')); Add-Type -AssemblyName System.Speech; $v=New-Object System.Speech.Synthesis.SpeechSynthesizer; $v.Speak($s); $v.Dispose()`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 120000 }, () => {
    if (listening && conversationActive) startVoiceCapture();
  });
}

function codexTurnInput(message, attachments) {
  const images = attachments.filter(path => /\.(png|jpe?g|gif|webp)$/i.test(path));
  const documents = attachments.filter(path => !images.includes(path));
  const text = [message, ...documents.map(path => 'Attached document: ' + JSON.stringify(path))].filter(Boolean).join('\n');
  return [...(text ? [{ type: 'text', text, text_elements: [] }] : []),
    ...images.map(path => ({ type: 'localImage', path }))];
}

// Text-like files every provider can read directly.
const TEXT_ATTACHMENT = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|ini|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|ps1|bat|sql|log|env\.example|gitignore|dockerfile)$/i;
const ATTACHMENT_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|docx?|xlsx?|pptx?|rtf|odt|zip)$/i;
const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;

function productFeedbackForm() {
  return formEndpoint(process.env.INTELLI_LINK_FEEDBACK_FORM || FEEDBACK_FORM);
}

async function attachmentError(files) {
  if (!Array.isArray(files) || files.length > 12 || files.some(path =>
    typeof path !== 'string' || path.length > 1024 || !isAbsolute(path) || /[\r\n\0"%^&|<>!]/.test(path)
    || !(TEXT_ATTACHMENT.test(path) || ATTACHMENT_EXTENSIONS.test(path)))) {
    return 'Choose up to twelve images, documents, spreadsheets or code files.';
  }
  for (const path of files) {
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return 'An attachment is no longer available.';
    if (info.size > MAX_ATTACHMENT_BYTES) return `${basename(path)} is larger than 32 MB.`;
  }
  return null;
}

async function steerActiveChat(session, message, fromVoice, model, attachments, effort, skill) {
  const fileError = await attachmentError(attachments);
  if (fileError) throw Error(fileError);
  const provider = session.provider || providerForModel(model || session.model);
  if (provider === 'opencode' && session.sessionId) {
    if (attachments.length) throw Error('Attachments cannot be added while OpenCode is working. Send them with the next turn.');
    await deliverOpenCodeInput(session, message, 'steer');
  } else if (provider === 'codex' && session.threadId) {
    let turnId = session.turnId;
    if (!turnId) {
      const resumed = await rpc('thread/read', {threadId: session.threadId, includeTurns: true}).catch(() => null);
      turnId = [...(resumed?.thread?.turns || [])].reverse().find(turn => turn.status === 'inProgress')?.id || null;
    }
    if (!turnId) throw Error('Could not find the active Codex turn. Your message was not queued; refresh and try again.');
    await rpc('turn/steer', {
      threadId: session.threadId,
      expectedTurnId: turnId,
      input: codexTurnInput(skillPrompt(skill, message), attachments),
    });
    session.turnId = turnId;
  } else {
    throw Error('This provider cannot accept an update while it is working. Your message was not queued.');
  }
  const messageId = randomUUID();
  const images = provider === 'codex' ? attachments.filter(path => /\.(png|jpe?g|gif|webp)$/i.test(path)).map((path, index) => ({
    provider: 'local', messageId, index, name: basename(path), localPath: path,
  })) : [];
  session.messages.push({
    id: messageId, role: 'user',
    text: [message, ...attachments.map(path => basename(path))].filter(Boolean).join('\n'),
    at: new Date().toISOString(), ...(images.length ? {attachments: images} : {}),
  });
  session.state = 'working';
  session.error = null;
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);
  if (fromVoice) voiceSession = session;
  return session;
}

function skillPrompt(skill, message) {
  const skills = (Array.isArray(skill) ? skill : skill ? [skill] : []).filter(item => item?.name);
  if (!skills.length) return message;
  const instructions = skills.map(item => `- ${item.name}${item.path ? `: read and follow ${item.path} before you begin` : ''}`).join('\n');
  return `Use all selected skills for this task:\n${instructions}\n\n${message}`;
}

async function sendChat(message, fromVoice = false, cwd = null, model = null, attachments = [], effort = null, session = chat, skill = null, displayMessage = null) {
  if (session.state === 'working') {
    if (!message?.trim() && !attachments.length) throw Error('Enter a message before sending.');
    return steerActiveChat(session, message.trim(), fromVoice, model, attachments, effort, skill);
  }
  cwd ||= session.cwd;

  const provider = model ? providerForModel(model) : session.provider || providerForModel(session.model);
  if (effort && provider === 'claude' && !CLAUDE_EFFORTS.includes(effort)) {
    throw Error('Choose a reasoning level supported by this Claude model.');
  }
  if (session.threadId) {
    if (session.provider && session.provider !== provider) {
      throw Error('This conversation cannot switch providers. Start a new chat to use another provider.');
    }
    if (session.model && model && session.model.toLowerCase() !== model.toLowerCase()) {
      throw Error('This conversation cannot switch models. Start a new chat to use another model.');
    }
    const normalizeFolder = value => resolve(value).replace(/[\\/]+$/, '').toLowerCase();
    if (session.cwd && cwd && normalizeFolder(session.cwd) !== normalizeFolder(cwd)) {
      throw Error('This conversation keeps its original working folder. Start a new chat to use another folder.');
    }
    cwd = session.cwd || null;
  }
  if (!session.threadId && !cwd) {
    throw Error('Choose a working folder before starting a new chat.');
  }
  const existingModel = session.threadId ? session.model : null;

  session.state = 'working';
  session.error = null;
  session.updatedAt = new Date().toISOString();
  // Persist the effort attached to this Codex/OpenCode turn so the chat header
  // can report the setting that was actually sent with the request.
  session.reasoningEffort = ['codex', 'opencode', 'claude'].includes(provider) ? (effort || 'default') : null;
  session.reasoningEffortAt = session.reasoningEffort ? session.updatedAt : null;
  if (fromVoice) voiceSession = session;
  session.provider = provider;
  // OpenCode reads the folder from the session when it creates its own
  // session; Claude and Codex record it in their own start paths.
  if (cwd && !session.cwd) session.cwd = cwd;
  if (provider !== 'codex' && !session.threadId) {
    session.threadId = randomUUID();
    ownedChats.set(session.threadId, session);
  }
  if (model) session.model = model;
  const messageIndex = session.messages.length;
  const messageId = randomUUID();
  const recordedImages = provider === 'codex'
    ? attachments.filter(path => /\.(png|jpe?g|gif|webp)$/i.test(path)).map((path, index) => ({
      provider: 'local', messageId, index, name: basename(path), localPath: path,
    }))
    : [];
  session.messages.push({
    id: messageId,
    role: 'user',
    text: [displayMessage || message, ...attachments.map(path => basename(path))].filter(Boolean).join('\n'),
    at: new Date().toISOString(),
    ...(recordedImages.length ? { attachments: recordedImages } : {}),
  });
  emitSelectedChat(session);

  const prompt = skillPrompt(skill, message);

  try {
    if (provider === 'claude') {
      return await sendClaude(prompt, model || session.model, cwd, session, { attachments, effort });
    }

    if (provider === 'opencode') {
      void completeOpenCodeTurn(session, prompt, model || session.model, effort, attachments).catch(error => {
        session.state = 'failed';
        session.error = error.message;
        session.updatedAt = new Date().toISOString();
        emitSelectedChat(session);
        finishVoiceTurn(session, null);
      });
      return session;
    }

    // Codex (ChatGPT) route
    const permissions = codexPermissionSettings(codexPermissionMode(await readLibraryConfig()));
    if (effort) {
      const models = await codexModels();
      const target = models.find(entry => entry.id === (existingModel || model || session.model));
      if (!target?.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === effort)) {
        throw Error('Choose a reasoning effort supported by the current Codex model.');
      }
    }
    if (!session.threadId) {
      const opts = {};
      if (cwd && isAbsolute(cwd)) opts.cwd = cwd;
      const models = await rpc('model/list', {});
      const availableModelIds = (models?.data || [])
        .map(item => item?.id)
        .filter(id => typeof id === 'string' && id.length <= 200);
      const selectedModel = typeof model === 'string' && availableModelIds.includes(model)
        ? model
        : availableModelIds[0];
      if (selectedModel) opts.model = selectedModel;
      const instructions = await readAgentInstructions();
      if (instructions.trim()) opts.developerInstructions = instructions;
      opts.approvalPolicy = permissions.approvalPolicy;
      opts.approvalsReviewer = permissions.approvalsReviewer;
      opts.sandbox = permissions.sandbox;
      const started = await rpc('thread/start', opts);
      session.threadId = started.thread.id;
      ownedChats.set(session.threadId, session);
      session.model = started.model || selectedModel;
      session.cwd = cwd || started.thread?.cwd || null;
      emitSelectedChat(session);
    }
    // Register the workspace's skill folders before every turn so a skill
    // installed in this project is available to the agent immediately.
    await syncSkillsRoots(cwd || session.cwd).catch(() => {});
    try {
      await ensureCodexThreadLoaded(session.threadId);
    } catch (error) {
      if (!WRITER_LOCKED.test(error.message)) throw error;
      await continueInCodexCopy(session, permissions);
    }
    await rpc('turn/start', {
      threadId: session.threadId,
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(effort ? { effort } : {}),
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandboxPolicy: permissions.sandboxPolicy,
      input: codexTurnInput(prompt, attachments),
    });
    return session;
  } catch (error) {
    session.state = 'failed';
    session.error = error.message;
    session.messages.splice(messageIndex);
    emitSelectedChat(session);
    finishVoiceTurn(session, null);
    throw error;
  }
}

function teamPrompt(team) {
  const assignments = team.members.map(member => [
    `Name this subagent ${member.name}.`,
    `Assignment: ${member.task}`,
    `Model preference: ${member.model ? member.model : 'Lead chooses (omit the model override)'}.`,
    `Reasoning preference: ${member.effort ? member.effort : 'Lead chooses (omit the reasoning override)'}.`,
  ].join('\n')).join('\n\n');
  const rosterInstructions = team.workerMode === 'lead'
    ? [
      'You are responsible for planning the team. Choose the smallest useful team of one to four subagents, split the shared goal into clear, non-duplicated assignments, and create the named subagents with the native multi-agent tools. For simple work, keep the team small. Choose an appropriate model and reasoning level for each task, using lower reasoning for routine, bounded work and higher reasoning for complex work when available.',
      'Before spawning anyone, send a brief progress update in this parent chat that lists each short display name and assignment. Start every subagent prompt with exactly two lines: `Agent name: <one or two words>` and `Task: <clear assignment>`. Do not create separate user-visible chats, Codex sessions, browser windows, or CLI agent runs.',
    ]
    : [
      'Run this as an agent team inside this one parent conversation. Use the native multi-agent tools to spawn exactly one subagent for each assignment. Do not create separate user-visible chats, Codex sessions, browser windows, or CLI agent runs.',
      'Keep all agents in the same project working context. Use the short display name shown for each assignment; if it is generic, infer a clearer one- or two-word name from the task and report the chosen name to the parent chat. When a model or reasoning preference is specified, pass it to the native spawn tool; when it says Lead chooses, omit that override so the lead can select an appropriate value.',
    ];
  return [
    ...rosterInstructions,
    'The subagents must communicate with you, the lead: each should send an early status, report findings as they arrive, and send a completion summary with changed files or artifacts, checks performed, and any blockers. Keep the parent chat updated as work progresses, reconcile every assignment, and return a final report attributed by the requested display names.',
    'For any web search, report the exact query and useful sources. For every MCP call, report the server, tool, and what it did. For browser work, reuse the already-open browser session if one exists; do not open duplicate Chrome sessions or repeatedly ask the user to authorize the same browser access. If the existing browser session is unavailable, say so and use source or HTTP checks where possible.',
    `Shared goal: ${team.goal}`,
    `Project folder: ${team.cwd}`,
    team.workerMode === 'manual' ? 'User assignments:' : 'You will create the assignments from the shared goal.',
    team.workerMode === 'manual' ? assignments : '',
  ].join('\n\n');
}

async function startTeamChat(input) {
  if (typeof input.goal !== 'string' || !input.goal.trim() || input.goal.length > 4000) throw Error('Enter a shared goal under 4,000 characters.');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw Error('Choose an existing project folder.');
  let cwd;
  try {
    cwd = await realpath(input.cwd);
    if (!(await stat(cwd)).isDirectory()) throw Error('Not a folder.');
    await access(cwd, constants.R_OK | constants.W_OK);
  } catch {
    throw Error('The selected project folder is unavailable or not readable and writable. Choose the folder again.');
  }
  const workerMode = input.workerMode == null
    ? (Array.isArray(input.workers) && input.workers.length ? 'manual' : 'lead')
    : input.workerMode;
  if (!['lead', 'manual'].includes(workerMode)) throw Error('Choose who will plan the team.');
  const rawWorkers = workerMode === 'manual' ? input.workers : [];
  if (workerMode === 'manual' && (!Array.isArray(rawWorkers) || rawWorkers.length < 1 || rawWorkers.length > 4)) throw Error('Choose one to four teammates.');
  const workers = (rawWorkers || []).map(member => ({
    name: typeof member?.name === 'string' ? member.name.trim().slice(0, 48) : '',
    task: typeof member?.task === 'string' ? member.task.trim().slice(0, 1500) : '',
    model: typeof member?.model === 'string' && member.model.trim() ? member.model.trim() : null,
    effort: typeof member?.effort === 'string' && member.effort.trim() ? member.effort.trim() : null,
  }));
  if (workers.some(member => !member.name || !member.task)) throw Error('Give every subagent a name and assignment.');
  if (new Set(workers.map(member => member.name.toLowerCase())).size !== workers.length) throw Error('Give each subagent a different display name.');
  const leadModel = typeof input.leadModel === 'string' && input.leadModel.trim() ? input.leadModel.trim() : null;
  const leadEffort = typeof input.leadEffort === 'string' && input.leadEffort.trim() ? input.leadEffort.trim() : null;
  const provider = ['codex', 'claude', 'opencode'].includes(input.provider)
    ? input.provider
    : providerForModel(leadModel);
  const providerName = provider === 'codex' ? 'ChatGPT / Codex' : provider === 'claude' ? 'Claude' : 'OpenCode';
  const models = await modelsForProvider(provider);
  if (!models.length) {
    if (provider === 'codex') throw Error(codexExit || 'Connect ChatGPT / Codex and wait for its models to load before starting a team.');
    if (provider === 'claude' && !(await claudeAuthStatus()).signedIn) throw Error('Connect Claude in Settings before starting a Claude team.');
    if (provider === 'opencode') throw Error('OpenCode has no available models yet. Start OpenCode and wait for its models to load.');
    throw Error(`No ${provider} models are available.`);
  }
  if (provider === 'claude' && !(await claudeAuthStatus()).signedIn) throw Error('Connect Claude in Settings before starting a Claude team.');
  if (provider === 'claude' && !claudePath) throw Error('Install Claude Code to run a team with local project access.');
  // Subagents on another provider make this a relayed team: the lead plans
  // and reviews, Intelli-Link runs each assignment on the subagent provider.
  const requestedWorkerProvider = ['codex', 'claude', 'opencode'].includes(input.workerProvider) ? input.workerProvider
    : workers.map(member => member.model && providerForModel(member.model)).find(value => value && value !== provider) || provider;
  if (requestedWorkerProvider !== provider) {
    return startRelayTeam({ input, cwd, workerMode, workers, provider, providerName, models, leadModel, leadEffort, workerProvider: requestedWorkerProvider });
  }
  const defaultLeadModel = models[0]?.id || null;
  const selectedLeadModel = leadModel || defaultLeadModel;
  const validateChoice = (modelId, effort) => {
    if (modelId && !models.some(model => model.id === modelId)) throw Error(`The selected ${providerName} model is unavailable: ${modelId}`);
    if (modelId && providerForModel(modelId) !== provider) throw Error(`Choose a model from the selected ${providerName} provider.`);
    if (effort) {
      const effectiveModelId = modelId || selectedLeadModel;
      const model = models.find(item => item.id === effectiveModelId);
      if (!model?.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === effort)) {
        throw Error(`Choose a reasoning level supported by ${effectiveModelId || 'the lead model'}.`);
      }
    }
  };
  validateChoice(selectedLeadModel, leadEffort);
  for (const member of workers) validateChoice(member.model, member.effort);

  const admissionGroup = runAdmission.reserve(workerMode === 'manual' ? workers.length + 1 : 5);
  const admissionRunId = `team:${randomUUID()}`;
  admissionGroup.take().activate(admissionRunId);

  const palette = ['#a7e163', '#7ec8ff', '#d7a7ff', '#ffb36b', '#71dbc6', '#ff8fb2'];
  for (let index = palette.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [palette[index], palette[swap]] = [palette[swap], palette[index]];
  }
  const team = {
    id: randomUUID(), goal: input.goal.trim(), cwd, state: 'starting', createdAt: new Date().toISOString(),
    provider, model: selectedLeadModel, workerMode, colorPalette: palette,
    members: workers.map((member, index) => ({ ...member, color: palette[index], state: 'ready', agentThreadId: null })),
  };
  const now = new Date().toISOString();
  chat = {
    provider, threadId: null, sessionId: null, model: selectedLeadModel, state: 'idle', messages: [], usage: null,
    error: null, cwd: team.cwd, workType: 'team', teamMembers: team.members, createdAt: now, updatedAt: now, team,
    admissionRunId, admissionGroup,
  };
  try {
    stateStore?.save(chat, 'owned');
    stateStore?.setSelectedChatId(canonicalId(chat));
    emit('chat', publicChat(chat));
    await sendChat(teamPrompt(team), false, team.cwd, selectedLeadModel, [], leadEffort, chat, null, `Agent team: ${team.goal}`);
    team.state = chat.state === 'working' ? 'working' : chat.state;
    team.parentThreadId = chat.threadId;
    team.updatedAt = new Date().toISOString();
    emitSelectedChat(chat);
    return { threadId: chat.threadId, team: chat.team };
  } catch (error) {
    team.state = 'failed';
    team.error = error.message;
    team.updatedAt = new Date().toISOString();
    runAdmission.finish(admissionRunId);
    admissionGroup.release();
    chat.admissionRunId = null;
    emitSelectedChat(chat);
    throw error;
  }
}

async function startRelayTeam({ input, cwd, workerMode, workers, provider, providerName, models, leadModel, leadEffort, workerProvider }) {
  const workerName = workerProvider === 'codex' ? 'ChatGPT / Codex' : workerProvider === 'claude' ? 'Claude' : 'OpenCode';
  if (workerProvider === 'claude' && !(await claudeAuthStatus()).signedIn) throw Error('Connect Claude in Settings before using Claude subagents.');
  if (workerProvider === 'claude' && !claudePath) throw Error('Install Claude Code so Claude subagents can work in the project folder.');
  const rawWorkerModels = await modelsForProvider(workerProvider);
  if (!rawWorkerModels.length) throw Error(`No ${workerName} models are available for the subagents yet.`);
  const selectedLeadModel = leadModel || models[0]?.id || null;
  if (selectedLeadModel && !models.some(model => model.id === selectedLeadModel)) throw Error(`The selected ${providerName} model is unavailable: ${selectedLeadModel}`);
  if (leadEffort && !models.find(model => model.id === selectedLeadModel)?.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === leadEffort)) {
    throw Error(`Choose a reasoning level supported by ${selectedLeadModel}.`);
  }
  const workerModels = rawWorkerModels.map(model => ({
    id: model.id, displayName: model.displayName || model.id,
    efforts: (model.raw?.supportedReasoningEfforts || model.supportedReasoningEfforts || []).map(option => option.reasoningEffort).filter(Boolean),
  }));
  for (const member of workers) {
    if (member.model && !workerModels.some(model => model.id === member.model)) throw Error(`Choose a ${workerName} model for ${member.name}.`);
    if (member.effort && !workerModels.find(model => model.id === (member.model || workerModels[0].id))?.efforts.includes(member.effort)) {
      throw Error(`Choose a reasoning level supported by ${member.name}'s model.`);
    }
  }
  const admissionGroup = runAdmission.reserve(1);
  const admissionRunId = `team:${randomUUID()}`;
  admissionGroup.take().activate(admissionRunId);
  const palette = ['#a7e163', '#7ec8ff', '#d7a7ff', '#ffb36b', '#71dbc6', '#ff8fb2'];
  const team = {
    id: randomUUID(), goal: input.goal.trim(), cwd, state: 'starting', createdAt: new Date().toISOString(),
    provider, model: selectedLeadModel, workerProvider, workerMode, mode: 'relay', colorPalette: palette,
    members: workers.map((member, index) => ({ ...member, color: palette[index], state: 'ready', agentThreadId: null })),
  };
  const now = new Date().toISOString();
  const session = chat = {
    provider, threadId: null, sessionId: null, model: selectedLeadModel, state: 'idle', messages: [], usage: null,
    error: null, cwd, workType: 'team', teamMembers: team.members, createdAt: now, updatedAt: now, team,
    admissionRunId, admissionGroup,
  };
  let first = true;
  const relay = createTeamRelay({
    team, workerModels,
    sendLead: async text => {
      const display = first ? `Agent team: ${team.goal}`
        : text.startsWith('## Subagent reports') ? `Subagent reports, round ${team.relay.round}`
        : 'Asked the lead to resend the assignments';
      first = false;
      await sendChat(text, false, cwd, selectedLeadModel, [], leadEffort, session, null, display);
      team.parentThreadId = session.threadId;
      emitSelectedChat(session);
    },
    launchWorker: async ({ member, prompt, model, effort }) => {
      const snapshot = await launchProviderRun({ task: prompt, cwd, model, effort, worktree: false }, workerProvider);
      const entry = providerRuns.get(snapshot.id);
      if (snapshot.state === 'failed') throw Error(snapshot.error || `${member.name} could not start.`);
      member.color ||= palette[team.members.indexOf(member) % palette.length];
      entry.session.title = `${member.name}: ${member.task}`.slice(0, 120);
      entry.session.teamParentId = team.id;
      relayRuns.set(snapshot.id, team.id);
      // A run that already finished before it was registered settles now.
      if (SETTLED.has(String(entry.session.state || '').toLowerCase())) relayAfterSettle(entry.session);
      return { runId: snapshot.id, threadId: entry.session.threadId };
    },
  });
  teamRelays.set(team.id, { relay, session, handledLength: 0 });
  try {
    stateStore?.save(session, 'owned');
    stateStore?.setSelectedChatId(canonicalId(session));
    emit('chat', publicChat(session));
    await relay.start();
    return { threadId: session.threadId, team: session.team };
  } catch (error) {
    teamRelays.delete(team.id);
    team.state = 'failed';
    team.error = error.message;
    runAdmission.finish(admissionRunId);
    admissionGroup.release();
    session.admissionRunId = null;
    emitSelectedChat(session);
    throw error;
  }
}

function providerRunSnapshot(entry) {
  const { run, session } = entry;
  const answer = [...session.messages].reverse().find(message => message.role === 'assistant' && message.text)?.text || '';
  return {
    ...run,
    provider: session.provider,
    model: session.model || run.model,
    cwd: session.cwd || run.cwd,
    state: session.state || run.state,
    answer,
    error: session.error || null,
    commands: [],
  };
}

async function launchProviderRun(input, provider) {
  const reservation = runAdmission.reserve(1).take();
  let activeRunId = null;
  try {
  if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 16000) throw Error('Enter a task under 16,000 characters.');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw Error('Choose the project folder with the folder picker.');
  const cwd = await realpath(input.cwd);
  if (!(await stat(cwd)).isDirectory()) throw Error('Choose an existing project folder.');
  await access(cwd, constants.R_OK | constants.W_OK).catch(() => { throw Error('The selected project folder is not readable and writable. Choose another folder.'); });
  if (provider === 'claude') {
    if (!(await claudeAuthStatus()).signedIn) throw Error('Connect Claude in Settings before launching an agent.');
    if (!claudePath) throw Error('Install Claude Code to run an agent with local project access.');
  }
  const models = await modelsForProvider(provider);
  if (!models.length) throw Error(provider === 'opencode' ? 'OpenCode has no available models yet. Start OpenCode and wait for its models to load.' : `No ${provider} models are available.`);
  // With no model chosen, the default is the first model that still has usage.
  const selectedModel = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : (models.find(item => !usageGate.check({ provider, model: item.id })) || models[0]).id;
  const blocked = usageGate.check({ provider, model: selectedModel });
  if (blocked) throw Object.assign(new Error(blocked.error), { status: 429, code: 'usage-limit' });
  const model = models.find(item => item.id === selectedModel);
  if (!model || providerForModel(selectedModel) !== provider) throw Error(`Choose an available model from ${provider === 'codex' ? 'ChatGPT / Codex' : provider === 'claude' ? 'Claude' : 'OpenCode'}.`);
  if (input.effort && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === input.effort)) {
    throw Error(`Choose a reasoning level supported by ${model.displayName || model.id}.`);
  }
  const id = randomUUID();
  let runCwd = cwd;
  let branch = null;
  if (input.worktree === true) {
    let root;
    try {
      const result = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { windowsHide: true, timeout: 10000 });
      root = result.stdout.trim();
      if (!root) throw Error('Git root was not returned.');
    } catch {
      throw Error('A separate branch needs a Git project. Choose a folder inside a Git repository or turn off the separate-branch option.');
    }
    branch = `intelli-link/${id}`;
    runCwd = join(dirname(root), `${basename(root)}-agent-${id.slice(0, 8)}`);
    try {
      await execFileAsync('git', ['-C', root, 'worktree', 'add', '-b', branch, runCwd, 'HEAD'], { windowsHide: true, timeout: 60000 });
    } catch (error) {
      throw Error(`Could not create the separate branch: ${String(error.stderr || error.message).trim()}`);
    }
  }

  const run = {
    id, title: input.task.trim(), cwd: runCwd, branch, state: 'starting',
    provider, model: model.displayName || model.id, effort: input.effort || null, startedAt: new Date().toISOString(), answer: '', error: null, commands: [],
  };
  const session = {
    provider, threadId: null, sessionId: null, model: selectedModel, state: 'idle', messages: [], usage: null,
    error: null, cwd: runCwd, title: input.task.trim(), workType: 'agent', runId: id,
    createdAt: run.startedAt, updatedAt: run.startedAt,
  };
  // A run that used the default model is retried once on the next model with
  // usage if the default turns out to be out of usage.
  const entry = { run, session, input: { ...input }, defaultModel: !(typeof input.model === 'string' && input.model.trim()), provider };
  providerRuns.set(id, entry);
  queueRunEvent(id);
  reservation.activate(id);
  activeRunId = id;
  try {
    await sendChat(input.task.trim(), false, runCwd, selectedModel, [], input.effort || null, session, null, input.task.trim());
    run.state = session.state;
  } catch (error) {
    session.state = 'failed';
    session.error = error.message;
    run.state = 'failed';
    run.error = error.message;
    runAdmission.finish(id);
  }
  queueRunEvent(id);
  return providerRunSnapshot(entry);
  } catch (error) {
    if (activeRunId) runAdmission.finish(activeRunId);
    else reservation.release();
    throw error;
  }
}

async function interruptProviderRun(id) {
  const entry = providerRuns.get(id);
  if (!entry) return null;
  const { session } = entry;
  if (!['starting', 'working', 'responding', 'running'].includes(String(session.state || '').toLowerCase())) {
    throw Error('This agent has already finished.');
  }
  if (session.provider === 'opencode' && session.sessionId) {
    const result = await opencodeFetch('/api/session/' + encodeURIComponent(session.sessionId) + '/interrupt', { method: 'POST' });
    finishOpenCodeTurn(session, 'interrupted');
    return { ok: true, interrupted: Boolean(result?.data?.interrupted) };
  }
  if (session.provider === 'claude') {
    const process = providerRunProcesses.get(id);
    if (!process || process.killed) throw Error('Claude did not expose a running process to stop. Refresh the task status and try again.');
    session.interruptRequested = true;
    process.kill('SIGTERM');
    return { ok: true, interrupted: true };
  }
  throw Error('This provider does not have an active task to stop.');
}

function openCodeModelTarget(models, model) {
  const cleanModelId = String(model || '').replace(/^opencode\//, '').replace(/^opencode-agent\//, '');
  return models.find(entry => entry.id === model || entry.rawId === cleanModelId || (entry.isAgent && entry.agentId === cleanModelId)) || null;
}

async function completeOpenCodeTurn(session, message, model, effort = null, attachments = []) {
  if (!await getOpenCodeService()) throw Error('OpenCode is not running. Launch OpenCode or choose ChatGPT/Claude.');
  const models = await getOpenCodeModels();
  const target = openCodeModelTarget(models, model);
  const variant = typeof effort === 'string' && effort ? effort : null;
  if (target?.raw?.context_window) session.contextWindow = target.raw.context_window;

  if (!session.sessionId) {
    const sessionBody = {
      title: session.title || 'Intelli-Link Session',
      location: session.cwd && isAbsolute(session.cwd) ? { directory: resolve(session.cwd) } : undefined,
    };
    if (!sessionBody.location) throw Error('Choose a working folder before creating an OpenCode session.');
    if (target?.isAgent) {
      sessionBody.agent = target.agentId;
    }
    if (target?.raw?.modelID) {
      sessionBody.model = { id: target.raw.modelID, providerID: target.raw.providerID, ...(variant ? { variant } : {}) };
    }
    const result = await opencodeFetch('/api/session', {
      method: 'POST',
      body: JSON.stringify(sessionBody),
    });
    session.sessionId = result?.data?.id;
    if (!session.sessionId) throw Error('Could not create an OpenCode session.');
    openCodeSessions.set(session.sessionId, session);
  } else if (target?.raw?.modelID) {
    // A variant applies to the next provider turn, so switch it before
    // prompting. The session keeps its history.
    await opencodeFetch('/api/session/' + encodeURIComponent(session.sessionId) + '/model', {
      method: 'POST',
      body: JSON.stringify({
        model: { id: target.raw.modelID, providerID: target.raw.providerID, ...(variant ? { variant } : {}) },
      }),
    }).catch(() => null);
  }

  const endpoint = '/api/session/' + encodeURIComponent(session.sessionId);
  session.state = 'working';
  session.error = null;
  session.updatedAt = new Date().toISOString();
  emitSelectedChat(session);

  // Images, PDFs and text go as file parts; other formats are named by path so
  // the agent opens them with its own tools.
  const direct = attachments.filter(path => /\.(png|jpe?g|gif|webp|pdf)$/i.test(path) || TEXT_ATTACHMENT.test(path));
  const byPath = attachments.filter(path => !direct.includes(path));
  const files = direct.map(path => ({
    uri: pathToFileURL(resolve(path)).href,
    name: basename(path),
  }));
  const text = byPath.length ? [message, '', 'Attached files (open each one before answering):', ...byPath.map(path => `- ${path}`)].join('\n') : message;
  await opencodeFetch(endpoint + '/prompt', {
    method: 'POST',
    body: JSON.stringify({ text, ...(files.length ? { files } : {}) }),
  });
  void startOpenCodeEvents();
  scheduleOpenCodeSync(session, 250);

  // The event stream drives the UI. This loop is the safety net when the
  // stream is unavailable, and it finalises the turn once the server is idle.
  const started = Date.now();
  while (session.state === 'working' && Date.now() - started < 30 * 60 * 1000) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    if (session.state !== 'working') break;
    await syncOpenCodeSession(session).catch(() => {});
    const active = await opencodeFetch('/api/session/active').catch(() => null);
    if (Date.now() - started > 2500 && active?.data && !active.data[session.sessionId]) {
      finishOpenCodeTurn(session, 'completed');
      break;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Live session log                                                    */
/* ------------------------------------------------------------------ */

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  appendLog('node:sqlite is unavailable. Use Node 22+ for live session logs.');
}

let dbPathCache = { at: 0, path: null };
async function findStateDb() {
  if (Date.now() - dbPathCache.at < 15000 && dbPathCache.path) return dbPathCache.path;
  let best = null;
  let bestNumber = -1;
  try {
    for (const entry of await readdir(CODEX_HOME)) {
      const match = /^state_(\d+)\.sqlite$/i.exec(entry);
      if (!match) continue;
      const number = Number(match[1]);
      if (number > bestNumber) { bestNumber = number; best = join(CODEX_HOME, entry); }
    }
  } catch {}
  dbPathCache = { at: Date.now(), path: best };
  return best;
}

// The local CLI index remains readable while the provider is initializing or offline.
async function indexedCodexThreads() {
  const path = await findStateDb();
  if (!DatabaseSync || !path) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (!columns.has('id') || !columns.has('archived') || !columns.has('source')) return [];
    const fields = ['id','name','title','preview','cwd','model','created_at','updated_at','source'].filter(key => columns.has(key));
    const rows = db.prepare(`SELECT ${fields.join(',')} FROM threads WHERE archived = 0 AND source IN ('cli','vscode','appServer','exec')`).all();
    return rows.map(row => ({
      id: row.id, provider: 'codex', name: row.name || row.title || row.preview,
      cwd: row.cwd, model: row.model, source: row.source,
      updatedAt: row.updated_at, createdAt: row.created_at,
    }));
  } finally { db.close(); }
}

// Codex records a running token total per thread, not per message, so its
// windows count the threads active in each window. OpenAI publishes no price
// list the app can rely on here, so Codex cost is left unknown.
async function codexUsageEntries(days = 31) {
  const path = await findStateDb();
  if (!DatabaseSync || !path) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (!columns.has('tokens_used') || !columns.has('updated_at')) return [];
    const rows = db.prepare('SELECT updated_at, tokens_used, model FROM threads WHERE tokens_used > 0').all();
    const since = Date.now() - days * 86_400_000;
    return rows.map(row => {
      const raw = Number(row.updated_at);
      return { at: raw < 1e12 ? raw * 1000 : raw, model: row.model || null, usage: { inputTokens: Number(row.tokens_used) || 0 } };
    }).filter(entry => entry.at >= since);
  } catch { return []; } finally { db.close(); }
}

let usageSummaryCache = { at: 0, data: null };
async function usageSummary() {
  if (Date.now() - usageSummaryCache.at < 60_000 && usageSummaryCache.data) return usageSummaryCache.data;
  const claude = (await claudeUsageEntries().catch(() => [])).map(entry => ({
    at: entry.at, model: entry.model,
    usage: { inputTokens: entry.raw.input_tokens, outputTokens: entry.raw.output_tokens, cacheReadTokens: entry.raw.cache_read_input_tokens, cacheWriteTokens: entry.raw.cache_creation_input_tokens },
    raw: entry.raw,
  }));
  const claudePrice = (model, usage, entry) => (model && isClaudeModel(model) ? anthropicCostUsd(model, entry?.raw || {}) : null);
  const data = {
    claude: summarizeUsage(claude.filter(entry => entry.model !== '<synthetic>'), Date.now(), claudePrice),
    codex: summarizeUsage(await codexUsageEntries().catch(() => []), Date.now(), () => null),
    note: 'Cost is an estimate at Anthropic API prices. Subscription plans are billed by plan, not per token.',
  };
  usageSummaryCache = { at: Date.now(), data };
  return data;
}

async function sessionRecord(id) {
  if (!DatabaseSync) throw new Error('Live session logs need Node 22+ (node:sqlite).');
  const dbPath = await findStateDb();
  if (!dbPath) throw new Error('No Codex session database was found in ~/.codex.');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const columns = db.prepare('PRAGMA table_info(threads)').all().map(column => column.name);
    const tokenColumn = columns.includes('tokens_used') ? 'tokens_used' : 'NULL AS tokens_used';
    const statement = db.prepare(`SELECT rollout_path, ${tokenColumn} FROM threads WHERE id = ?`);
    return statement.get(id);
  } finally {
    db.close();
  }
}

// A rollout is parsed again only when it has changed; the chat view polls
// this while a conversation is open, and the tail read can be 16 MB.
const recentConversationCache = new Map();
async function recentConversation(id) {
  const record = await sessionRecord(id);
  if (!record) throw new Error('Session not found');
  const handle = await open(record.rollout_path, 'r');
  try {
    const info = await handle.stat();
    const cached = recentConversationCache.get(record.rollout_path);
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return { ...cached.result, messages: cached.result.messages.slice(), observedAt: new Date().toISOString(), unchanged: true };
    }
    const size = Math.min(info.size, 16_000_000);
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, info.size - size);
    const data = buffer.subarray(0, bytesRead);
    const start = size < info.size ? data.indexOf(10) + 1 : 0;
    const lines = data.toString('utf8', start).split('\n');
    let offset = info.size - size + start;
    const messages = [];
    const commands = new Map();
    let observedState = 'unknown';
    let usage = null;
    let activeTurn = null;
    for (const line of lines) {
      const lineOffset = offset;
      offset += Buffer.byteLength(line) + 1;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const payload = entry.payload;
      if (entry.type === 'event_msg' && payload?.type === 'task_started') observedState = 'active';
      if (entry.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(payload?.type)) observedState = 'idle';
      if (entry.type === 'event_msg' && payload?.type === 'token_count' && payload.info) usage = payload.info;
      if (entry.type === 'event_msg' && payload?.type === 'turn_started' && payload.turn_id) activeTurn = payload.turn_id;
      const shellEvent = entry.type === 'event_msg' && ['exec_command_begin','exec_command_end'].includes(payload?.type);
      const toolCall = entry.type === 'response_item' && ['function_call','custom_tool_call'].includes(payload?.type);
      const toolResult = entry.type === 'response_item' && ['function_call_output','custom_tool_call_output'].includes(payload?.type) && commands.has(payload.call_id);
      if ((shellEvent || toolCall || toolResult) && payload.call_id) {
        let command = commands.get(payload.call_id);
        if (!command) {
          command = {id:payload.call_id, role:'tool', text:recordedToolLabel(payload), at:entry.timestamp, status:'Started'};
          commands.set(payload.call_id, command);
          messages.push(command);
        }
        if (toolCall) {
          command.text = recordedToolLabel(payload);
          command.command = recordedToolInput(payload) || command.command || '';
        }
        if (payload.command) command.command = Array.isArray(payload.command) ? payload.command.join(' ') : payload.command;
        if (toolResult || payload.type === 'exec_command_end') {
          const output = recordedProcessText(payload);
          if (output) command.outputOffset = lineOffset;
          command.exitCode = payload.exit_code ?? command.exitCode ?? output.match(/Process exited with code (-?\d+)/i)?.[1];
          command.status = command.exitCode != null ? Number(command.exitCode) === 0 ? 'Completed' : 'Failed'
            : /Process running with session ID/i.test(output) ? 'Background process started' : 'Completed';
          command.completedAt = entry.timestamp;
        }
      }
      if (entry.type !== 'response_item' || payload?.type !== 'message' || !['user', 'assistant'].includes(payload.role)) continue;
      if (payload.role === 'assistant' && payload.phase === 'analysis') continue;
      const text = (payload.content || [])
        .filter(part => ['input_text', 'output_text', 'text'].includes(part.type))
        .map(part => part.text || '')
        .join('\n');
      let visibleText = payload.role === 'user' ? displayUserText(text) : text;
      const attachments = payload.role === 'user'
        ? (payload.content || []).flatMap((part, index) =>
          part.type === 'input_image' && recordedImageData(part.image_url)
            ? [{ threadId: id, offset: lineOffset, index }]
            : [])
        : [];
      if (payload.role === 'user' && visibleText.includes('<image ')) {
        let matched = 0;
        visibleText = visibleText.replace(/<image\b[^>]*>[\s\S]*?<\/image>/g, () => matched++ < attachments.length ? '' : '[Image unavailable]').trim();
      }
      if (visibleText || attachments.length) {
        messages.push({ role: payload.role, text: visibleText.slice(0, 8000), time: entry.timestamp, attachments });
      }
    }
    const result = {
      messages: messages.slice(-2000),
      tokensUsed: record.tokens_used,
      usage,
      observedState,
      activeTurn,
      source: 'local session log',
      observedAt: new Date().toISOString(),
    };
    recentConversationCache.set(record.rollout_path, { size: info.size, mtimeMs: info.mtimeMs, result });
    if (recentConversationCache.size > 8) recentConversationCache.delete(recentConversationCache.keys().next().value);
    return { ...result, messages: result.messages.slice() };
  } finally {
    await handle.close();
  }
}

function recordedImageData(url) {
  return typeof url === 'string' && url.length <= 2_000_000 && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url);
}

function recordedToolLabel(payload) {
  if (/exec_command/.test(payload.type) || /^(?:functions\.)?exec_command$/.test(payload.name)) return 'Terminal command';
  if (payload.name === 'exec') {
    const input = recordedToolInput(payload);
    if (/\btools\.exec_command\b/.test(input)) return 'Terminal operation';
    if (/\btools\.apply_patch\b/.test(input)) return 'File edit';
    return 'Workspace operation';
  }
  if (payload.name === 'wait') return 'Wait for operation';
  return String(payload.name || 'Tool operation').replace(/_/g, ' ').slice(0, 80);
}

function recordedToolInput(payload) {
  const raw = payload?.arguments ?? payload?.input ?? payload?.command ?? payload?.cmd;
  if (raw == null) return '';
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return raw.slice(0, 32000); }
  }
  if (Array.isArray(value)) return value.map(item => String(item)).join(' ').slice(0, 32000);
  if (value && typeof value === 'object') {
    const command = value.cmd ?? value.command ?? value.script;
    if (typeof command === 'string') return command.slice(0, 32000);
    try { return JSON.stringify(value, null, 2).slice(0, 32000); } catch { return ''; }
  }
  return String(value).slice(0, 32000);
}

function recordedProcessText(payload) {
  const visit = (value, depth = 0) => {
    if (depth > 4 || value == null) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(part => visit(part, depth + 1)).filter(Boolean).join('\n');
    if (typeof value !== 'object') return '';
    for (const key of ['aggregated_output', 'output', 'stdout', 'stderr', 'result', 'content', 'text', 'message', 'value']) {
      const text = visit(value[key], depth + 1);
      if (text) return text;
    }
    try { return JSON.stringify(value).slice(0, 32000); } catch { return ''; }
  };
  return visit(payload);
}

async function readRecordedEntry(threadId, offset) {
  const record = await sessionRecord(threadId);
  if (!record) return null;
  const handle = await open(record.rollout_path, 'r');
  try {
    const buffer = Buffer.alloc(2_000_000);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const line = buffer.subarray(0, bytesRead).toString('utf8').split('\n', 1)[0];
    try { return JSON.parse(line); } catch { return null; }
  } finally { await handle.close(); }
}

async function observedThreadState(id) {
  try {
    const record = await sessionRecord(id);
    if (!record) return 'unknown';
    const handle = await open(record.rollout_path, 'r');
    try {
      const info = await handle.stat();
      const size = Math.min(info.size, 200_000);
      const buffer = Buffer.alloc(size);
      await handle.read(buffer, 0, size, info.size - size);
      const lines = buffer.toString('utf8').split('\n');
      if (size < info.size) lines.shift();
      for (let index = lines.length - 1; index >= 0; index--) {
        let event;
        try { event = JSON.parse(lines[index]); } catch { continue; }
        if (event.type !== 'event_msg') continue;
        if (event.payload?.type === 'task_started') return 'active';
        if (['task_complete', 'turn_aborted'].includes(event.payload?.type)) return 'idle';
      }
      return 'unknown';
    } finally {
      await handle.close();
    }
  } catch {
    return 'unknown';
  }
}

/* ------------------------------------------------------------------ */
/* Voice                                                               */
/* ------------------------------------------------------------------ */

let dictationBuffer = '';
let dictationTimer = null;
function whisperAvailable() {
  return existsSync(join(ROOT, '.venv', 'Scripts', 'python.exe'));
}
// Phrases arrive one at a time; send them as one message after a pause.
function sendDictation() {
  clearTimeout(dictationTimer);
  const text = dictationBuffer.trim();
  dictationBuffer = '';
  if (!text) return;
  sendChat(text, true).catch(error => { voiceError = readableError(error.message); });
}

function startVoiceCapture() {
  if (voiceCapture) return;
  const python = join(ROOT, '.venv', 'Scripts', 'python.exe');
  if (!existsSync(python)) {
    voiceError = 'Speech capture is optional. Run setup-voice.cmd once to install it.';
    conversationActive = false;
    return;
  }
  voiceCapture = spawn(python, [join(ROOT, 'voice_capture.py')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  readline.createInterface({ input: voiceCapture.stdout }).on('line', async line => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'transcript') {
      transcript = `${transcript} ${event.text}`.trim().slice(-4000);
      if (voiceCapture) voiceCapture.kill();
  terminals.disposeAll();
      try { await sendChat(event.text, true); } catch (error) { voiceError = error.message; }
    }
    if (event.type === 'error') voiceError = `Speech capture: ${event.message}`;
    if (event.type === 'idle') {
      conversationActive = false;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(New-Object Media.SoundPlayer 'C:\\Windows\\Media\\Windows Hardware Remove.wav').PlaySync()"], { windowsHide: true }, () => {});
    }
    emit('voice.updated', {});
  });
  voiceCapture.stderr.on('data', chunk => {
    const text = String(chunk || '').trim();
    if (text) voiceError = `Speech capture: ${text.slice(0, 240)}`;
    emit('voice.updated', {});
  });
  voiceCapture.on('error', () => {
    voiceError = 'Local speech capture could not start. Run setup-voice.cmd.';
    voiceCapture = null;
    conversationActive = false;
    emit('voice.updated', {});
  });
  voiceCapture.on('exit', () => {
    voiceCapture = null;
    if (!voiceSession && chat.state !== 'working') conversationActive = false;
    emit('voice.updated', {});
  });
}

/* ------------------------------------------------------------------ */
/* Real libraries: skills, plugins, tools                              */
/* ------------------------------------------------------------------ */

const DEFAULT_SOURCES = {
  skills: join(CODEX_HOME, 'skills'),
  plugins: join(CODEX_HOME, 'plugins'),
  tools: join(LIBRARY_DIR, 'tools'),
};

// Skill folders that live beside the project the agent is working in. The
// project-level `.agents/skills` convention is used by the skills CLI, so the
// app can see the same skills the user installed for the repo.
const WORKSPACE_SKILL_FOLDERS = ['.agents/skills', '.opencode/skills', '.claude/skills'];

async function workspaceSkillRoots(cwd = null) {
  const bases = new Set();
  for (const candidate of [cwd, chat?.cwd, process.env.INTELLI_LINK_WORKSPACE, process.cwd(), resolve(ROOT, '..')]) {
    if (candidate && isAbsolute(candidate)) bases.add(resolve(candidate));
  }
  // The desktop process can start inside src-tauri, so walk up a few levels to
  // find a project that keeps its skills in `.agents/skills`.
  for (const base of [...bases]) {
    let dir = base;
    for (let depth = 0; depth < 4; depth++) {
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
      bases.add(dir);
    }
  }
  const roots = [];
  for (const base of bases) {
    for (const folder of WORKSPACE_SKILL_FOLDERS) {
      const root = join(base, folder);
      if (await safeDir(root)) roots.push(root);
    }
  }
  return [...new Set(roots)];
}

let libraryCache = null;
async function readLibraryConfig() {
  if (libraryCache) return libraryCache;
  let parsed = {};
  try { parsed = JSON.parse(await readFile(SOURCES_FILE, 'utf8')); } catch {}
  const extra = { skills: '', plugins: '', tools: '' };
  for (const key of Object.keys(extra)) {
    if (typeof parsed?.extra?.[key] === 'string') extra[key] = parsed.extra[key];
  }
  libraryCache = { ...parsed, extra };
  return libraryCache;
}

function codexPermissionSettings(mode = 'ask') {
  if (mode === 'full') return {
    approvalPolicy: 'never', approvalsReviewer: 'user',
    sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' },
  };
  return {
    approvalPolicy: 'on-request', approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
    sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite', networkAccess: false },
  };
}

function codexPermissionMode(config) {
  return ['ask', 'auto', 'full'].includes(config?.codexPermissionMode) ? config.codexPermissionMode : 'ask';
}

async function writeLibraryConfig(patch) {
  const current = await readLibraryConfig();
  const next = { ...current, ...patch, extra: { ...current.extra, ...(patch.extra || {}) }, updatedAt: new Date().toISOString() };
  await mkdir(LIBRARY_DIR, { recursive: true });
  await writeFile(SOURCES_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  libraryCache = next;
  return next;
}

async function readSources() {
  const config = await readLibraryConfig();
  return { extra: config.extra };
}

async function writeSources(extra) {
  const clean = {};
  for (const key of Object.keys(DEFAULT_SOURCES)) {
    const value = String(extra?.[key] || '').trim();
    clean[key] = value && isAbsolute(value) ? resolve(value) : '';
  }
  await writeLibraryConfig({ extra: clean });
  return clean;
}

async function activeRoots(cwd = null) {
  const { extra } = await readSources();
  const roots = {};
  for (const key of Object.keys(DEFAULT_SOURCES)) {
    roots[key] = [DEFAULT_SOURCES[key]];
    if (extra[key] && resolve(extra[key]) !== resolve(DEFAULT_SOURCES[key])) roots[key].push(resolve(extra[key]));
  }
  for (const root of await workspaceSkillRoots(cwd)) {
    if (!roots.skills.some(existing => resolve(existing) === resolve(root))) roots.skills.push(root);
  }
  const mattSkills = process.env.INTELLI_LINK_MATT_SKILLS;
  if (mattSkills && await safeDir(mattSkills) && !roots.skills.includes(mattSkills)) roots.skills.unshift(mattSkills);
  return roots;
}

function inside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

function capabilitySlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function createCapability(input) {
  const type = String(input?.type || '').toLowerCase();
  const name = String(input?.name || '').trim().slice(0, 80);
  const slug = capabilitySlug(name);
  if (!['tool', 'skill'].includes(type)) throw new Error('Choose Tool or Skill.');
  if (!slug) throw new Error('Enter a name using letters or numbers.');
  const root = type === 'skill' ? DEFAULT_SOURCES.skills : DEFAULT_SOURCES.tools;
  const file = type === 'skill' ? join(root, slug, 'SKILL.md') : join(root, `${slug}.json`);
  if (existsSync(file)) throw new Error(`A ${type} named "${name}" already exists.`);
  await mkdir(dirname(file), { recursive: true });
  const content = type === 'skill'
    ? `---\nname: ${slug}\ndescription: ${name} local skill.\n---\n\n# ${name}\n\nDescribe when and how the agent should use this skill.\n`
    : `${JSON.stringify({ id: slug, name, type: 'tool', description: `${name} local tool.`, enabled: true }, null, 2)}\n`;
  await writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
  capabilityCache = { at: 0, key: '', items: null };
  const items = await scanCapabilities(true);
  return items.find(item => resolve(item.path || '') === resolve(file)) || null;
}

// Library files only. Symlinks and junctions are resolved first, so a link
// inside a library folder cannot expose a file elsewhere on the PC.
async function allowedPath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || !isAbsolute(path) || path.includes('\0')) return false;
  const real = await realpath(path).catch(() => null);
  if (!real) return false;
  if (real === await realpath(CONFIG_FILE).catch(() => resolve(CONFIG_FILE))) return true;
  if (inside(real, LIBRARY_DIR) && !inside(real, DEFAULT_SOURCES.tools)) return false;
  const roots = await activeRoots();
  for (const list of Object.values(roots)) {
    for (const root of list) {
      const realRoot = await realpath(root).catch(() => null);
      if (realRoot && inside(real, realRoot)) return true;
    }
  }
  return false;
}

async function safeDir(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function frontmatter(text) {
  const result = {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return result;
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!pair) continue;
    if (/^[>|][+-]?$/.test(pair[2].trim())) {
      const block = [];
      while (index + 1 < lines.length && /^(\s+|$)/.test(lines[index + 1])) {
        block.push(lines[++index].trim());
      }
      result[pair[1]] = block.filter(Boolean).join(' ');
      continue;
    }
    result[pair[1]] = pair[2].replace(/^["']|["']$/g, '').replace(/\\(["'])/g, '$1').trim();
  }
  return result;
}

function firstParagraph(text) {
  const clean = String(text || '')
    .replace(/^---[\s\S]*?---/, '')
    .replace(/^#.*$/gm, '')
    .trim();
  const first = clean.split(/\r?\n\r?\n/).find(Boolean) || '';
  return first.replace(/\s+/g, ' ').slice(0, 240);
}

async function scanSkills(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return items; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(root, entry.name);
    const candidates = ['SKILL.md', 'SKILL.json', 'skill.md'];
    let file = null;
    for (const name of candidates) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) { file = candidate; break; }
    }
    if (!file) continue;
    let text = '';
    try { text = await readFile(file, 'utf8'); } catch {}
    let meta = frontmatter(text);
    if (file.endsWith('.json')) {
      try { meta = { ...meta, ...JSON.parse(text) }; } catch {}
    }
    let updatedAt = null;
    try { updatedAt = (await stat(file)).mtime.toISOString(); } catch {}
    items.push({
      id: `skill:${resolve(file)}`,
      name: meta.name || entry.name,
      type: 'skill',
      description: meta.description || meta.short_description || firstParagraph(text) || 'Installed Codex skill.',
      source: sourceLabel,
      path: file,
      folder: dir,
      editable: true,
      format: file.endsWith('.json') ? 'json' : 'markdown',
      scope: 'user',
      active: true,
      // Skills that opt out of model invocation stay available in the picker,
      // but the app never offers them automatically.
      modelInvocable: String(meta['disable-model-invocation'] || '').toLowerCase() !== 'true',
      updatedAt,
    });
  }
  return items;
}

async function findManifest(dir) {
  const candidates = ['plugin.json', 'codex-plugin.json', join('.codex-plugin', 'plugin.json'), 'manifest.json'];
  for (const name of candidates) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function scanPlugins(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return items; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(root, entry.name);
    const manifest = await findManifest(dir);
    if (!manifest) continue;
    let meta = {};
    try { meta = JSON.parse(await readFile(manifest, 'utf8')); } catch {}
    let updatedAt = null;
    try { updatedAt = (await stat(manifest)).mtime.toISOString(); } catch {}
    items.push({
      id: `plugin:${resolve(manifest)}`,
      name: meta.name || meta.displayName || entry.name,
      type: 'plugin',
      description: meta.description || meta.summary || 'Installed Codex plugin.',
      source: sourceLabel,
      path: manifest,
      folder: dir,
      editable: true,
      format: extname(manifest).toLowerCase() === '.json' ? 'json' : 'text',
      version: meta.version || '',
      active: meta.enabled !== false,
      updatedAt,
    });
  }
  return items;
}

async function scanToolManifests(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return items; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isFile()) continue;
    const file = join(root, entry.name);
    const format = extname(entry.name).toLowerCase();
    if (!['.json', '.md', '.toml', '.yaml', '.yml'].includes(format)) continue;
    let text = '';
    try { text = await readFile(file, 'utf8'); } catch {}
    let meta = {};
    if (format === '.json') {
      try { meta = JSON.parse(text); } catch {}
    } else {
      meta = frontmatter(text);
    }
    let updatedAt = null;
    try { updatedAt = (await stat(file)).mtime.toISOString(); } catch {}
    items.push({
      id: `tool:${resolve(file)}`,
      name: meta.name || basename(entry.name, format),
      type: 'tool',
      description: meta.description || firstParagraph(text) || 'Local tool definition.',
      source: sourceLabel,
      path: file,
      folder: root,
      editable: true,
      format: format === '.json' ? 'json' : format.replace('.', '') || 'text',
      active: meta.enabled !== false,
      updatedAt,
    });
  }
  return items;
}

function parseMcpServers(text) {
  const servers = [];
  const lines = String(text || '').split(/\r?\n/);
  let current = null;
  for (const line of lines) {
    const section = /^\s*\[mcp_servers\.([^\]]+)\]\s*$/.exec(line);
    if (section) {
      current = { name: section[1].replace(/^["']|["']$/g, ''), lines: [] };
      servers.push(current);
      continue;
    }
    if (/^\s*\[/.test(line)) { current = null; continue; }
    if (current) current.lines.push(line);
  }
  return servers.map(server => {
    const body = server.lines.join('\n');
    const command = /^\s*command\s*=\s*["'](.+?)["']/m.exec(body)?.[1] || '';
    const url = /^\s*url\s*=\s*["'](.+?)["']/m.exec(body)?.[1] || '';
    const enabled = !/^\s*enabled\s*=\s*false/m.test(body);
    return {
      id: `mcp:${server.name}`,
      name: server.name,
      type: 'tool',
      description: command ? `MCP server · ${command}` : url ? `MCP server · ${url}` : 'MCP server from config.toml.',
      source: 'config.toml',
      path: CONFIG_FILE,
      folder: CODEX_HOME,
      editable: true,
      format: 'toml',
      configFile: true,
      active: enabled,
    };
  });
}

let capabilityCache = { at: 0, key: '', items: null };
async function scanCapabilities(force = false, cwd = null) {
  const roots = await activeRoots(cwd);
  const key = JSON.stringify(roots);
  if (!force && capabilityCache.items && capabilityCache.key === key && Date.now() - capabilityCache.at < 2500) {
    return capabilityCache.items;
  }
  const items = [];
  for (const root of roots.skills) {
    const mattPack = root === process.env.INTELLI_LINK_MATT_SKILLS || resolve(root) === resolve(ROOT, '../.agents/skills');
    items.push(...await scanSkills(root, mattPack ? 'Matt Pocock skills' : root === DEFAULT_SOURCES.skills ? 'Codex skills' : root));
  }
  for (const root of roots.plugins) items.push(...await scanPlugins(root, root === DEFAULT_SOURCES.plugins ? 'Codex plugins' : root));
  for (const root of roots.tools) items.push(...await scanToolManifests(root, root === DEFAULT_SOURCES.tools ? 'Intelli-Link tools' : root));
  try {
    const config = await readFile(CONFIG_FILE, 'utf8');
    items.push(...parseMcpServers(config));
  } catch {}
  const seen = new Set();
  const unique = items.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  capabilityCache = { at: Date.now(), key, items: unique };
  return unique;
}

async function sourceSummary() {
  const roots = await activeRoots();
  const { extra } = await readSources();
  const summary = { defaults: DEFAULT_SOURCES, extra, active: roots, exists: {}, counts: {} };
  for (const key of Object.keys(roots)) {
    summary.exists[key] = [];
    summary.counts[key] = 0;
    for (const root of roots[key]) {
      summary.exists[key].push({ path: root, exists: await safeDir(root) });
    }
  }
  const items = await scanCapabilities(true);
  for (const item of items) summary.counts[item.type] = (summary.counts[item.type] || 0) + 1;
  return summary;
}

async function syncSkillsRoots(cwd = null) {
  if (!child) return;
  const roots = await activeRoots(cwd);
  const extraRoots = roots.skills.filter(root => resolve(root) !== resolve(DEFAULT_SOURCES.skills));
  if (!extraRoots.length) return;
  try {
    await rpc('skills/extraRoots/set', { extraRoots });
  } catch (error) {
    appendLog(`Could not register the extra skills folders with Codex: ${error.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Route handling (shared by IPC and HTTP)                             */
/* ------------------------------------------------------------------ */

const DEV_PAIRING = process.env.INTELLI_LINK_DEV_PAIRING === '1';
const requestGate = createRequestGate({ token, port: PORT, devPairing: DEV_PAIRING });

// Request bodies are plain data. Keys that could reach Object.prototype when
// merged with Object.assign or spread are dropped, and only objects are accepted.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// The Terminal pane's shells (terminal.mjs).
const changedTerminalIds = new Set();
let terminalChangeTimer = null;
function queueTerminalEvent(id) {
  changedTerminalIds.add(id);
  if (terminalChangeTimer) return;
  terminalChangeTimer = setTimeout(() => {
    terminalChangeTimer = null;
    emit('terminal.updated', { ids: [...changedTerminalIds] });
    changedTerminalIds.clear();
  }, 100);
  terminalChangeTimer.unref?.();
}
const terminals = createTerminals({ persistDir: join(LIBRARY_DIR, 'terminals'), onChange: queueTerminalEvent });

async function terminalRoute(method, pathname, searchParams, bodyText) {
  const input = method === 'POST' ? parseBody(bodyText) : {};
  try {
    if (method === 'POST' && pathname === '/terminal/open') {
      return { status: 200, data: await terminals.open({ cwd: input.cwd, chatId: input.chatId }) };
    }
    if (method === 'GET' && pathname === '/terminal') {
      const read = terminals.read(searchParams.get('id') || '', searchParams.get('since') || 0);
      return read ? { status: 200, data: read } : { status: 404, data: { error: 'This terminal is no longer open.' } };
    }
    if (method === 'POST' && pathname === '/terminal/run') {
      return { status: 200, data: { entry: await terminals.run(String(input.id || ''), input.command) } };
    }
    if (method === 'POST' && pathname === '/terminal/stop') return { status: 200, data: { stopped: terminals.stop(String(input.id || '')) } };
    if (method === 'POST' && pathname === '/terminal/clear') { terminals.clear(String(input.id || '')); return { status: 200, data: { cleared: true } }; }
    if (method === 'POST' && pathname === '/terminal/close') return { status: 200, data: { closed: terminals.close(String(input.id || '')) } };
  } catch (error) {
    return { status: error.status || 500, data: { error: error.message } };
  }
  return null;
}

function parseBody(bodyText) {
  if (!bodyText) return {};
  let value;
  try {
    const text = typeof bodyText === 'object' ? JSON.stringify(bodyText) : String(bodyText);
    value = JSON.parse(text, (key, item) => (FORBIDDEN_KEYS.has(key) ? undefined : item));
  } catch { throw new Error('Request body must be valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Request body must be a JSON object.');
  for (const key of FORBIDDEN_KEYS) delete value[key];
  return value;
}

// The session list and provider summary each take over a second to build
// (several providers, databases and transcripts). The window gets the last
// result at once while a fresh one is built in the background.
const routeCache = new Map();
function cachedRoute(key, maxAgeMs, build) {
  const entry = routeCache.get(key) || {};
  routeCache.set(key, entry);
  const refresh = () => {
    entry.pending ??= build().then(result => {
      if (result?.status === 200) Object.assign(entry, { at: Date.now(), result });
      return result;
    }).finally(() => { entry.pending = null; });
    return entry.pending;
  };
  if (!entry.result) return refresh();
  if (Date.now() - entry.at > maxAgeMs) void refresh().catch(() => {});
  return entry.result;
}

// Loads a chat by id (Codex thread, Claude transcript or OpenCode session) and
// keeps it in ownedChats, without changing which chat is selected.
async function loadChatThread(input) {
  const cached = stateStore?.findThread(input.threadId, input.provider);
  let selected = ownedChats.get(input.threadId) || (cached?.threadId && ownedChats.get(cached.threadId));
  const nativeId = selected?.sessionId || cached?.sessionId || input.threadId;
  if (input.provider === 'claude' || cached?.provider === 'claude' || selected?.provider === 'claude') {
    if (!selected || selected.state !== 'working') {
      const transcript = await readClaudeTranscript({ sessionId: nativeId }).catch(() => null);
      if (!selected && !transcript && !cached?.messages?.length) return { error: { status: 404, data: { error: 'This Claude transcript is unavailable on this computer.' } } };
      if (!selected) selected = { ...cached, provider: 'claude', threadId: cached?.threadId || input.threadId, sessionId: nativeId, state: 'idle', messages: [], usage: null };
      if (transcript && (!selected.messages?.length || selected.externalTranscript)) {
        selected.messages = transcript.messages;
        selected.externalTranscript = true;
      }
      ownedChats.set(selected.threadId, selected);
    }
  }
  if (String(nativeId).startsWith('ses_')) {
    if (!selected) {
      selected = {
        provider: 'opencode',
        threadId: input.threadId,
        sessionId: nativeId,
        model: null,
        state: 'idle',
        messages: [],
        usage: null,
        error: null,
        cwd: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      ownedChats.set(input.threadId, selected);
    }
    const info = await openCodeSessionInfo(nativeId).catch(() => null);
    applyOpenCodeSessionInfo(selected, info);
    if (info) {
      const activeIds = await listOpenCodeActiveSessionIds().catch(() => null);
      selected.state = activeIds
        ? activeIds.has(String(nativeId)) ? 'working' : 'idle'
        : openCodeSessionBusy(info) ? 'working' : 'idle';
      if (selected.state === 'idle') selected.error = null;
    }
    openCodeSessions.set(nativeId, selected);
    void openForms.recover(input.threadId).catch(() => {});
    await syncOpenCodeSession(selected).catch(() => {});
    await syncOpenCodeInbox(selected).catch(() => {});
  }
  if (!selected) {
    const history = await recentConversation(input.threadId).catch(() => ({ messages: [], usage: null }));
    let resumed = null;
    if (child) {
      resumed = await rpc('thread/resume', { threadId: input.threadId }).catch(() => null);
    }
    selected = {
      ...cached,
      provider: 'codex',
      threadId: input.threadId,
      sessionId: null,
      model: resumed?.model || history?.model || cached?.model || null,
      state: 'idle',
      messages: history?.messages || [],
      usage: history?.usage || null,
      error: null,
      cwd: resumed?.thread?.cwd || history?.cwd || cached?.cwd || null,
      createdAt: resumed?.thread?.createdAt || history?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    ownedChats.set(input.threadId, selected);
  }
  return { selected };
}

async function handleRoute(method, pathname, searchParams, bodyText, fresh = false) {
  if (!fresh && method === 'GET' && pathname === '/threads') {
    const result = await cachedRoute('threads', 3000, () => handleRoute(method, pathname, searchParams, bodyText, true));
    // Provider history can be cached, but running turns must reflect this instant.
    const activeIds = [...ownedChats.values()]
      .filter(session => ['working', 'responding', 'running'].includes(session.state))
      .map(session => session.threadId);
    return { ...result, data: { ...result.data, workingThreadIds: activeIds } };
  }
  if (!fresh && method === 'GET' && pathname === '/providers') {
    if (searchParams.get('refresh') !== 'true') return cachedRoute('providers', 10000, () => handleRoute(method, pathname, searchParams, bodyText, true));
    const result = await handleRoute(method, pathname, searchParams, bodyText, true);
    if (result?.status === 200) routeCache.set('providers', { at: Date.now(), result });
    return result;
  }
  // A change may alter both lists; the next read starts a rebuild.
  if (method !== 'GET') for (const entry of routeCache.values()) entry.at = 0;
  // Pairing and health checks must remain available while Codex initializes.
  if (method === 'GET' && pathname === '/health') {
    return {
      status: 200,
      data: {
        ok: true,
        service: 'intelli-link-companion',
        version: VERSION,
        mode: IPC ? 'ipc' : 'http',
        features: ['ipc', 'codex-account', 'codex-login', 'codex-approvals', 'claude-cli', 'providers', 'agent-instructions', 'feedback-resume', 'shutdown-restart'],
        startedAt,
        pid: process.pid,
        tokenRequired: !IPC,
        codexStarting: Boolean(child) && !codexExit,
      },
    };
  }

  if (method === 'GET' && (pathname === '/pair-token' || pathname === '/token')) {
    return { status: 200, data: { ok: true, token, service: 'intelli-link-companion' } };
  }

  if (method === 'GET' && pathname === '/sources') return { status: 200, data: await sourceSummary() };

  if (method === 'GET' && pathname === '/events') {
    return { status: 200, data: { transport: IPC ? 'ipc-push' : 'http-sse', eventCursor: eventSequence, snapshotRequired: true } };
  }

  if (method === 'POST' && pathname === '/sources') {
    const input = parseBody(bodyText);
    const extra = input.extra || input;
    for (const type of ['skills', 'plugins', 'tools']) {
      const path = String(extra[type] || '').trim();
      if (path && (!isAbsolute(path) || !(await safeDir(path)))) {
        return { status: 400, data: { error: `Choose an existing absolute ${type} folder.` } };
      }
    }
    const clean = await writeSources(extra);
    capabilityCache = { at: 0, key: '', items: null };
    await syncSkillsRoots();
    return { status: 200, data: { saved: true, extra: clean, ...(await sourceSummary()) } };
  }

  if (method === 'GET' && pathname === '/capabilities') {
    const items = await scanCapabilities(true);
    return { status: 200, data: { data: items, roots: await activeRoots(), scannedAt: new Date().toISOString() } };
  }

  if (method === 'GET' && pathname === '/skills') {
    const cwd = searchParams.get('cwd');
    const items = (await scanCapabilities(true, cwd)).filter(item => item.type === 'skill');
    return { status: 200, data: { skills: items, roots: await activeRoots(cwd), scannedAt: new Date().toISOString() } };
  }

  if (method === 'GET' && pathname === '/capability') {
    const path = searchParams.get('path');
    if (!(await allowedPath(path))) return { status: 403, data: { error: 'That file is outside the allowed library folders.' } };
    const info = await stat(path);
    if (!info.isFile()) return { status: 400, data: { error: 'Not a file' } };
    if (info.size > MAX_EDIT) return { status: 413, data: { error: 'File is larger than 512 KB.' } };
    const content = await readFile(path, 'utf8');
    return {
      status: 200,
      data: {
        path,
        content,
        size: info.size,
        updatedAt: info.mtime.toISOString(),
        editable: true,
        format: extname(path).toLowerCase() === '.json' ? 'json' : extname(path).toLowerCase() === '.toml' ? 'toml' : extname(path).toLowerCase() === '.md' ? 'markdown' : 'text',
      },
    };
  }

  if (method === 'POST' && pathname === '/capability') {
    const capability = await createCapability(parseBody(bodyText));
    return { status: 201, data: { created: true, capability } };
  }

  if (method === 'PUT' && pathname === '/capability') {
    const input = parseBody(bodyText);
    if (!(await allowedPath(input.path))) return { status: 403, data: { error: 'That file is outside the allowed library folders.' } };
    if (typeof input.content !== 'string') return { status: 400, data: { error: 'Content must be text' } };
    if (Buffer.byteLength(input.content, 'utf8') > MAX_EDIT) return { status: 413, data: { error: 'File is larger than 512 KB.' } };
    const info = await stat(input.path);
    if (!info.isFile()) return { status: 400, data: { error: 'Not a file' } };
    if (resolve(input.path) === resolve(CONFIG_FILE)) {
      try { await writeFile(`${CONFIG_FILE}.intelli-link.bak`, await readFile(CONFIG_FILE)); } catch {}
    }
    if (typeof input.original === 'string' && await readFile(input.path,'utf8') !== input.original) return {status:409,data:{error:'This file changed on disk. Reopen it before saving.'}};
    const temp = `${input.path}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temp, input.content, 'utf8');
    await rename(temp, input.path);
    capabilityCache = { at: 0, key: '', items: null };
    return {
      status: 200,
      data: {
        saved: true,
        path: input.path,
        bytes: Buffer.byteLength(input.content, 'utf8'),
        updatedAt: (await stat(input.path)).mtime.toISOString(),
        backup: resolve(input.path) === resolve(CONFIG_FILE) ? `${CONFIG_FILE}.intelli-link.bak` : null,
      },
    };
  }

  if (method === 'GET' && pathname === '/state') {
    let refreshError = null;
    try {
      await handleRoute('GET', '/threads', searchParams, '');
    } catch (error) {
      refreshError = error.message || 'Provider thread refresh failed.';
    }
    const selectedChatId = stateStore?.selectedChatId() || null;
    const chats = stateStore?.list() || [];
    const selectedChat = chats.find(item => item.id === selectedChatId)?.chat || null;
    return {
      status: 200,
      data: {
        schemaVersion: 1,
        eventCursor: eventSequence,
        snapshotAt: new Date().toISOString(),
        refreshError,
        selectedChatId,
        chats: chats.map(item => ({ ...item, chat: { ...item.chat, messages: [] } })),
        selectedChat: selectedChat ? publicChat(selectedChat) : null,
      },
    };
  }

  if (method === 'GET' && pathname === '/threads') {
    // Live provider lists are the freshest view, but they can be partial: a
    // provider may only return recent threads, a service may be down, or the
    // app-server may not be running. Merge them over the durable SQLite cache
    // so a partial refresh never makes a chat vanish from the sidebar.
    const live = [];
    let codexResult = { data: [] };
    let codexRefreshSucceeded = false;
    if (child && codexInitialized) {
      try {
        codexResult = await listCodexThreads();
        codexRefreshSucceeded = true;
        live.push(...(Array.isArray(codexResult?.data) ? codexResult.data : []));
      } catch (error) {
        appendLog(`[threads] Codex history refresh failed: ${error.message}`);
      }
    }
    live.push(...await indexedCodexThreads().catch(() => []));
    let openCodePresentIds = null;
    try {
      if (opencodeServiceRunning()) {
        const [ocSessions, activeIds] = await Promise.all([
          listOpenCodeSessions().catch(() => null),
          listOpenCodeActiveSessionIds().catch(() => null),
        ]);
        if (Array.isArray(ocSessions)) {
          openCodePresentIds = new Set(ocSessions.filter(s => s?.id).map(s => String(s.id)));
          for (const s of ocSessions) {
            if (!s?.id) continue;
            live.push({
              id: s.id,
              sessionId: s.id,
              provider: 'opencode',
              model: s.model?.id ? `opencode/${s.model.id}` : (s.agent ? `opencode-agent/${s.agent}` : 'opencode'),
              cwd: s.directory || s.location?.directory || s.cwd || s.project?.directory || s.workspace?.directory || '',
              name: s.title || (s.agent ? `OpenCode ${s.agent}` : 'OpenCode Session'),
              updatedAt: s.time?.updated ? new Date(s.time.updated).toISOString() : new Date().toISOString(),
              lastActivityAt: s.time?.idle || s.time?.updated
                ? new Date(s.time.idle || s.time.updated).toISOString() : null,
              createdAt: s.time?.created ? new Date(s.time.created).toISOString() : new Date().toISOString(),
              localObservedState: activeIds
                ? activeIds.has(String(s.id)) ? 'active' : 'idle'
                : s.time?.busy && (!s.time.idle || s.time.busy > s.time.idle) ? 'active' : 'idle',
            });
          }
        }
      }
    } catch {}
    let claudePresentIds = null;
    try {
      const claudeThreads = await listClaudeThreads();
      claudePresentIds = new Set(claudeThreads.map(thread => String(thread.id)));
      live.push(...claudeThreads);
    } catch (error) {
      appendLog(`[threads] Claude history refresh failed: ${error.message}`);
    }
    // Owned chats are the ones this app created or resumed. Include Codex too:
    // they must stay visible even when the Codex app-server is not running.
    for (const session of ownedChats.values()) {
      live.push({
        id: session.threadId, sessionId: session.sessionId, provider: session.provider, model: session.model, cwd: session.cwd,
        name: session.title || session.messages.find(item => item.role === 'user')?.text.replace(/\s+/g, ' ').slice(0, 90) || session.provider,
        updatedAt: session.updatedAt, createdAt: session.createdAt,
        workType: session.workType || (session.team ? 'team' : undefined),
        teamMembers: session.team?.members || session.teamMembers || [],
        agentNickname: session.agentNickname || '', agentRole: session.agentRole || '',
        localObservedState: session.state === 'working' ? 'active' : 'idle',
      });
    }
    const ownersBySession = new Map();
    for (const session of ownedChats.values()) {
      if (session.sessionId) ownersBySession.set(`${session.provider}:${session.sessionId}`, session);
    }
    for (const thread of live) {
      const owner = ownersBySession.get(`${thread.provider}:${thread.id}`);
      if (owner && owner.threadId !== thread.id) {
        thread.sessionId = thread.id;
        thread.id = owner.threadId;
      }
    }
    const data = mergeThreadHistory(live, stateStore?.list() || []);
    for (const thread of data) {
      const provider = String(thread?.provider || 'codex').toLowerCase();
      const owner = thread?.id ? ownedChats.get(thread.id) : null;
      if (owner && String(owner.provider || 'codex').toLowerCase() === provider) {
        thread.workType = owner.workType || (owner.team ? 'team' : undefined);
        thread.teamMembers = owner.team?.members || owner.teamMembers || [];
        thread.agentNickname = owner.agentNickname || '';
        thread.agentRole = owner.agentRole || '';
      }
      if (thread?.id && !thread.cached && (!owner || String(owner.provider || 'codex').toLowerCase() !== provider)) {
        stateStore?.saveImportedThread(thread);
      }
    }
    if (codexRefreshSucceeded) {
      const codexIds = new Set(live
        .filter(thread => String(thread.provider || 'codex').toLowerCase() === 'codex')
        .map(thread => String(thread.id)));
      stateStore?.markUnlistedImports('codex', codexIds);
    }
    if (openCodePresentIds) stateStore?.markUnlistedImports('opencode', openCodePresentIds);
    if (claudePresentIds) stateStore?.markUnlistedImports('claude', claudePresentIds);
    return { status: 200, data: { ...codexResult, data } };
  }

  if (method === 'GET' && pathname === '/chat') {
    const tail = searchParams.get('tail');
    const limit = Number(tail);
    const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 250 ? limit : 160;
    const requestedBefore = searchParams.get('before');
    const before = requestedBefore !== null && /^\d+$/.test(requestedBefore) ? Number(requestedBefore) : null;
    const hasRequestedThread = searchParams.has('threadId');
    const requestedThreadId = searchParams.get('threadId') || '';
    const requestedChat = hasRequestedThread
      ? requestedThreadId ? ownedChats.get(requestedThreadId) : null
      : chat;
    if (hasRequestedThread && requestedThreadId && !requestedChat) {
      return { status: 404, data: { error: 'The selected chat is no longer available. Refresh the chat list and select it again.' } };
    }
    // A Claude chat imported from its transcript is re-read (cached until the
    // file changes) so it always shows the transcript as Claude Code wrote it.
    if (requestedChat?.provider === 'claude' && requestedChat.externalTranscript && requestedChat.state !== 'working' && requestedChat.sessionId) {
      const transcript = await readClaudeTranscript({ sessionId: requestedChat.sessionId, limit: 2000 }).catch(() => null);
      if (transcript?.messages?.length) requestedChat.messages = transcript.messages;
    }
    if (requestedChat?.provider === 'codex' && requestedThreadId) {
      const history = await recentConversation(requestedThreadId).catch(() => null);
      if (history && (!hasRequestedThread || ownedChats.get(requestedThreadId) === requestedChat)) {
        requestedChat.messages = history.messages;
        requestedChat.usage = history.usage;
        requestedChat.state = history.observedState === 'active' ? 'working' : 'idle';
        requestedChat.error = null;
        if (!history.unchanged) stateStore?.save(requestedChat, 'owned');
      }
    }
    if (requestedChat?.provider === 'opencode' && requestedChat.sessionId) {
      await syncOpenCodeInbox(requestedChat).catch(() => {});
    }
    if (requestedChat?.pendingQueue?.length && requestedChat.state !== 'working') void processPendingQueue(requestedChat);
    if (!requestedChat) {
      const now = new Date().toISOString();
      return { status: 200, data: { provider: null, threadId: null, model: null, state: 'idle', messages: [], usage: null, cwd: null, createdAt: now, updatedAt: now } };
    }
    return { status: 200, data: publicChat(requestedChat, safeLimit, before) };
  }
  if (method === 'GET' && pathname === '/live/image') {
    const provider = searchParams.get('provider') || 'codex';
    const id = searchParams.get('id') || '';
    const offset = searchParams.get('offset') || '';
    const index = searchParams.get('index') || '';
    if (provider === 'local') {
      const messageId = searchParams.get('messageId') || '';
      if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(messageId) || !/^\d{1,2}$/.test(index)) {
        return { status: 400, data: { error: 'Invalid local image reference.' } };
      }
      const session = ownedChats.get(id) || (chat.threadId === id ? chat : null);
      const message = session?.messages?.find(item => item.id === messageId && item.role === 'user');
      const attachment = message?.attachments?.find(item => item.provider === 'local' && item.messageId === messageId && item.index === Number(index));
      const path = attachment?.localPath;
      const mime = OPEN_CODE_IMAGE_MIME.get(extname(path || '').toLowerCase());
      if (!path || !mime || !isAbsolute(path)) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
      try {
        const info = await stat(path);
        if (!info.isFile()) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
        if (info.size > 10 * 1024 * 1024) return { status: 413, data: { error: 'The recorded image is too large to preview.' } };
        const bytes = await readFile(path);
        return { status: 200, data: { image: `data:${mime};base64,${bytes.toString('base64')}` } };
      } catch {
        return { status: 404, data: { error: 'The recorded image is no longer available.' } };
      }
    }
    if (provider === 'opencode') {
      const messageId = searchParams.get('messageId') || '';
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId) || !/^\d{1,2}$/.test(index)) {
        return { status: 400, data: { error: 'Invalid OpenCode image reference.' } };
      }
      const session = ownedChats.get(id) || openCodeSessions.get(id);
      if (!session || session.provider !== 'opencode' || !session.sessionId) {
        return { status: 404, data: { error: 'The OpenCode session is not available in this workspace.' } };
      }
      try {
        const result = await opencodeFetch('/api/session/' + encodeURIComponent(session.sessionId) + '/message');
        const row = (Array.isArray(result?.data) ? result.data : []).find(item => {
          const info = openCodeMessageInfo(item);
          return (item.id || info.id || info.messageID || info.messageId) === messageId && openCodeMessageType(item) === 'user';
        });
        const file = openCodeMessageFiles(row)[Number(index)];
        const uriValue = file?.uri || file?.url;
        if (!uriValue) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
        const name = openCodeAttachmentName(file);
        const extensionMime = OPEN_CODE_IMAGE_MIME.get(extname(name).toLowerCase());
        const mime = typeof file.mime === 'string' && file.mime.startsWith('image/') ? file.mime
          : typeof file.mediaType === 'string' && file.mediaType.startsWith('image/') ? file.mediaType : extensionMime;
        if (!mime || ![...OPEN_CODE_IMAGE_MIME.values()].includes(mime)) {
          return { status: 415, data: { error: 'This attachment format cannot be previewed as an image.' } };
        }
        const uri = new URL(uriValue);
        let bytes;
        if (uri.protocol === 'file:') {
          bytes = await readFile(fileURLToPath(uri));
        } else if (uri.protocol === 'data:') {
          const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(uriValue);
          if (!match || match[1] !== mime) return { status: 415, data: { error: 'The recorded image format cannot be previewed.' } };
          bytes = Buffer.from(match[2], 'base64');
        } else if (uri.protocol === 'media:') {
          const hash = (uri.hostname + uri.pathname).replace(/^\/+/, '');
          if (!/^[a-f0-9]{64}$/i.test(hash)) return { status: 415, data: { error: 'The recorded image reference is invalid.' } };
          const service = await getOpenCodeService();
          const auth = 'Basic ' + Buffer.from('opencode:' + service.password).toString('base64');
          const media = await fetch(`${service.url.replace(/\/+$/, '')}/api/experimental/media/${hash}`, {
            headers: { Authorization: auth }, signal: AbortSignal.timeout(5000),
          });
          if (!media.ok) return { status: 404, data: { error: 'The recorded image is no longer available.' } };
          bytes = Buffer.from(await media.arrayBuffer());
        } else {
          return { status: 415, data: { error: 'This OpenCode image reference cannot be previewed.' } };
        }
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) {
          return { status: 413, data: { error: 'The recorded image is too large to preview.' } };
        }
        return { status: 200, data: { image: `data:${mime};base64,${bytes.toString('base64')}` } };
      } catch (error) {
        return { status: 404, data: { error: 'The recorded image is no longer available.', detail: error.message } };
      }
    }
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{1,12}$/.test(offset) || !/^\d{1,3}$/.test(index)) {
      return { status: 400, data: { error: 'Invalid image reference.' } };
    }
    const entry = await readRecordedEntry(id, Number(offset));
    const part = entry?.payload?.content?.[Number(index)];
    const image = entry?.type === 'response_item' && entry.payload?.role === 'user' &&
      part?.type === 'input_image' && recordedImageData(part.image_url) ? part.image_url : null;
    return image ? { status: 200, data: { image } } : { status: 404, data: { error: 'The recorded image is unavailable.' } };
  }
  if (method === 'GET' && pathname === '/live/process') {
    const id = searchParams.get('id') || '';
    const offset = searchParams.get('offset') || '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{1,12}$/.test(offset)) {
      return { status: 400, data: { error: 'Invalid process reference.' } };
    }
    const entry = await readRecordedEntry(id, Number(offset));
    const type = entry?.payload?.type;
    if (!['function_call_output','custom_tool_call_output','exec_command_end'].includes(type)) {
      return { status: 404, data: { error: 'Recorded process output unavailable.' } };
    }
    const output = recordedProcessText(entry.payload);
    return { status: 200, data: { output: output.length > 32000 ? '… Output trimmed to the last 32,000 characters.\n' + output.slice(-32000) : output } };
  }

  if (method === 'GET' && pathname === '/codex-account') {
    const result = await codexAccount(searchParams.get('refresh') === 'true');
    const models = [...await codexModels(searchParams.get('refresh') === 'true')];
    const claude = await claudeAuthStatus();
    for (const m of claude.models) {
      if (!models.some(existing => existing.id === m.id)) models.push(m);
    }
    return {
      status: 200,
      data: {
        type: result?.account?.type || null,
        plan: result?.account?.planType || null,
        email: result?.account?.email || null,
        models,
        claude: {
          installed: Boolean(claudePath),
          signedIn: claude.signedIn,
          authMethod: claude.authMethod,
          detail: claude.detail,
        },
      },
    };
  }

  if (method === 'GET' && pathname === '/rate-limits') {
    if (!child) return { status: 200, data: null };
    const result = await rpc('account/rateLimits/read', {}, 15000).catch(() => null);
    return { status: 200, data: result };
  }

  if (method === 'POST' && pathname === '/set-key') {
    const body = parseBody(bodyText);
    if (body?.provider === 'anthropic' && typeof body?.key === 'string') {
      await saveAnthropicKey(body.key);
      return { status: 200, data: { ok: true, message: 'Anthropic API key saved' } };
    }
    return { status: 400, data: { error: 'Unknown provider or missing key' } };
  }

  if (method === 'GET' && pathname === '/providers') {
    return { status: 200, data: { ...(await providerSummary(searchParams.get('refresh') === 'true')), usageBlocks: usageGate.list() } };
  }

  if (method === 'GET' && pathname === '/opencode/status') {
    return { status: 200, data: { running: opencodeServiceRunning() } };
  }

  if (method === 'POST' && pathname === '/opencode/start') {
    try {
      const result = await ensureOpenCodeService();
      if (result.ok) void startOpenCodeEvents();
      return { status: result.ok ? 200 : 500, data: result };
    } catch (error) {
      return { status: 500, data: { error: String(error.message || error) } };
    }
  }

  if (method === 'POST' && pathname === '/codex-login') {
    if (!child) return { status: 503, data: { error: codexExit || 'Codex app-server is not running.' } };
    await snapshotCodexAccount().catch(() => {});
    const result = await rpc('account/login/start', { type: 'chatgptDeviceCode' }, 30000);
    if (!result?.loginId || typeof result.verificationUrl !== 'string' || typeof result.userCode !== 'string' || !result.userCode.trim()) {
      return { status: 502, data: { error: 'Intelli-Link could not start browser sign-in. Restart the local service and try again.' } };
    }
    accountCache = { at: 0, data: null };
    if (!codexLogins.has(result.loginId)) recordCodexLogin(result.loginId, 'pending');
    return { status: 200, data: { loginId: result.loginId, verificationUrl: result.verificationUrl, userCode: result.userCode } };
  }

  if (method === 'GET' && pathname === '/codex-login/status') {
    const loginId = searchParams.get('id');
    return { status: 200, data: codexLogins.get(loginId) || { loginId, status: 'unknown' } };
  }
  if (method === 'POST' && pathname === '/codex-login/cancel') {
    const { loginId } = parseBody(bodyText);
    if (codexLogins.get(loginId)?.status === 'pending') {
      await rpc('account/login/cancel', { loginId }, 10000);
      recordCodexLogin(loginId, 'failed', 'Sign-in canceled.');
    }
    return { status: 200, data: { ok: true } };
  }

  if (method === 'POST' && pathname === '/codex-logout') {
    if (!child) return { status: 503, data: { error: 'Codex app-server is not running.' } };
    await rpc('account/logout', {}, 20000).catch(() => null);
    accountCache = { at: 0, data: null };
    modelsCache = { at: 0, data: null };
    return { status: 200, data: { ok: true } };
  }

  if (method === 'GET' && pathname === '/usage/summary') {
    return { status: 200, data: await usageSummary() };
  }
  if (method === 'GET' && pathname === '/accounts') {
    await claudeAuthStatus().catch(() => null);
    // A slow usage lookup must not hold the account list; the next request shows it.
    await Promise.race([refreshClaudeUsage(), new Promise(resolve => setTimeout(resolve, 2500).unref())]);
    const accounts = await accountStore.list();
    const activeClaude = accounts.find(account => account.provider === 'claude' && account.active);
    return { status: 200, data: { accounts, palette: accountStore.palette, claudeLimits: currentClaudeUsage(claudeRateLimits, activeClaude?.id) } };
  }
  if (method === 'POST' && pathname === '/accounts/update') {
    const body = parseBody(bodyText);
    const account = await accountStore.update(body.id, { label: body.label, color: body.color });
    claudeStatusCache = { at: 0, data: null };
    return { status: 200, data: account };
  }
  if (method === 'POST' && pathname === '/accounts/remove') {
    const body = parseBody(bodyText);
    const account = await accountStore.get(body.id);
    if (account?.provider === 'codex' && account.active && codexBusy()) return { status: 409, data: { error: 'A ChatGPT / Codex turn is running. Remove this account when it finishes.' } };
    if (account?.kind === 'cli' && claudePath) await runProcess(claudePath, ['auth', 'logout'], { timeout: 12000, env: claudeEnv(null, null, true) });
    await accountStore.remove(body.id);
    accountSecrets.delete(body.id);
    claudeStatusCache = { at: 0, data: null };
    if (account?.provider === 'claude') clearClaudeUsage();
    if (account?.provider === 'codex' && account.active) {
      const next = await accountStore.active('codex');
      if (next) await switchCodexAccount(next.id);
      else { await rpc('account/logout', {}, 20000).catch(() => null); accountCache = { at: 0, data: null }; }
    }
    return { status: 200, data: { removed: true } };
  }
  if (method === 'POST' && pathname === '/accounts/activate') {
    const body = parseBody(bodyText);
    const account = await accountStore.get(body.id);
    if (!account) return { status: 404, data: { error: 'This account no longer exists.' } };
    const session = body.threadId ? ownedChats.get(body.threadId) : null;
    if (session?.state === 'working') return { status: 409, data: { error: 'Switch accounts when this chat finishes its turn.' } };
    if (account.provider === 'codex') await switchCodexAccount(account.id);
    else { await accountStore.setActive('claude', account.id); clearClaudeUsage(); }
    // The chat keeps its thread or session: the next turn runs as this account.
    if (session) { session.accountId = account.id; stateStore?.save(session, 'owned'); emitSelectedChat(session); }
    claudeStatusCache = { at: 0, data: null };
    return { status: 200, data: await accountStore.get(account.id) };
  }
  if (method === 'POST' && pathname === '/accounts/openai-key') {
    const body = parseBody(bodyText);
    const key = String(body.key || '').trim();
    if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) return { status: 400, data: { error: 'Paste an OpenAI API key that starts with sk-.' } };
    if (codexBusy()) return { status: 409, data: { error: 'A ChatGPT / Codex turn is running. Add the key when it finishes.' } };
    const fingerprint = createHash('sha256').update(key).digest('hex').slice(0, 16);
    const account = await accountStore.add({ provider: 'codex', kind: 'api_key', secret: JSON.stringify({ OPENAI_API_KEY: key }), fingerprint, label: body.label || null });
    return { status: 200, data: await switchCodexAccount(account.id) };
  }

  if (method === 'GET' && pathname === '/claude/status') {
    return { status: 200, data: await claudeAuthStatus(searchParams.get('refresh') === 'true') };
  }

  if (method === 'POST' && pathname === '/claude/login') {
    const body = parseBody(bodyText);
    return { status: 200, data: await startClaudeLogin(body.mode === 'console' ? 'console' : 'claudeai') };
  }

  if (method === 'POST' && pathname === '/claude/setup-token') {
    return { status: 200, data: await startClaudeSetupToken() };
  }

  if (method === 'POST' && pathname === '/claude/token') {
    const body = parseBody(bodyText);
    return { status: 200, data: await saveClaudeToken(body.token, body.label) };
  }

  if (method === 'POST' && pathname === '/claude/key') {
    const body = parseBody(bodyText);
    return { status: 200, data: await saveAnthropicKey(body.key, body.label) };
  }

  if (method === 'POST' && pathname === '/claude/logout') {
    return { status: 200, data: await clearClaudeAuth() };
  }

  if (method === 'GET' && pathname === '/codex/config') {
    return { status: 200, data: { permissionMode: codexPermissionMode(await readLibraryConfig()) } };
  }

  if (method === 'POST' && pathname === '/codex/config') {
    const mode = String(parseBody(bodyText).permissionMode || '');
    if (!['ask', 'auto', 'full'].includes(mode)) {
      return { status: 400, data: { error: 'Choose Ask for approval, Approve for me, or Full access.' } };
    }
    await writeLibraryConfig({ codexPermissionMode: mode });
    return { status: 200, data: { saved: true, permissionMode: mode } };
  }

  if (method === 'POST' && pathname === '/claude/config') {
    const body = parseBody(bodyText);
    const mode = String(body.permissionMode || '');
    if (!['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'].includes(mode)) {
      return { status: 400, data: { error: 'Unknown Claude permission mode.' } };
    }
    await writeLibraryConfig({ claudePermissionMode: mode });
    claudeStatusCache = { at: 0, data: null };
    return { status: 200, data: { saved: true, permissionMode: mode } };
  }

  if (method === 'POST' && pathname === '/approval') {
    const body = parseBody(bodyText);
    if (body?.id === undefined) return { status: 400, data: { error: 'Missing approval id.' } };
    const result = String(body.id).startsWith('opencode:')
      ? await openForms.resolve(body.id, body)
      : resolveApproval(body.id, body);
    return { status: 200, data: { ok: true, result } };
  }

  if (method === 'GET' && pathname === '/approvals') {
    return {
      status: 200,
      data: {
        data: [...approvals.values()].map(entry => ({ id: entry.id, method: entry.method, params: entry.params })).concat(openForms.list()),
      },
    };
  }

  if (pathname === '/agent-instructions' && method === 'GET') {
    return { status: 200, data: { content: await readAgentInstructions(), defaults: MAIN_BRAIN } };
  }

  if (pathname === '/agent-instructions' && method === 'PUT') {
    const input = parseBody(bodyText);
    if (typeof input.content !== 'string' || Buffer.byteLength(input.content, 'utf8') > 50000) {
      return { status: 400, data: { error: 'Instructions must be text under 50 KB.' } };
    }
    await mkdir(LIBRARY_DIR, { recursive: true });
    const temp = INSTRUCTIONS_FILE + '.' + randomBytes(8).toString('hex') + '.tmp';
    await writeFile(temp, input.content, 'utf8');
    await rename(temp,INSTRUCTIONS_FILE);
    return { status: 200, data: { saved: true } };
  }

  if (method === 'POST' && pathname === '/pick-folder') {
    const input = parseBody(bodyText);
    const title = typeof input.title === 'string' ? input.title.replace(/['\r\n]/g, '').slice(0, 100) : 'Select project folder';
    const encodedTitle = Buffer.from(title, 'utf16le').toString('base64');
    const psCmd = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $title=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + encodedTitle + "')); Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = $title; $f.ShowNewFolderButton = $true; if($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){ [Console]::WriteLine($f.SelectedPath) }";
    const selected = await new Promise(resolvePromise => {
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', psCmd], { windowsHide: false, timeout: 120000 }, (err, stdout, stderr) => {
        if (err) resolvePromise({ error: 'Could not open the Windows folder picker: ' + String(stderr || err.message).trim() });
        else resolvePromise({ ok: true, path: stdout?.trim() || null });
      });
    });
    if (selected.error) return { status: 500, data: { error: selected.error } };
    return { status: 200, data: selected };
  }

  if (pathname === '/terminal' || pathname.startsWith('/terminal/')) {
    const result = await terminalRoute(method, pathname, searchParams, bodyText);
    if (result) return result;
  }
  if (method === 'POST' && pathname === '/folder/verify') {
    const input = parseBody(bodyText);
    if (typeof input.path !== 'string' || !isAbsolute(input.path)) return { status: 400, data: { error: 'Choose a folder in the project picker first.' } };
    let verifiedPath;
    try {
      verifiedPath = await realpath(input.path);
      const info = await stat(verifiedPath);
      if (!info.isDirectory()) throw new Error('The selected path is not a folder.');
      await access(verifiedPath, constants.R_OK | constants.W_OK);
    } catch (error) {
      return { status: 400, data: { error: 'The selected folder is unavailable or cannot be used: ' + error.message } };
    }
    return { status: 200, data: { path: verifiedPath, verified: true } };
  }

  if (method === 'GET' && pathname === '/teams') return {status:200,data:listTeams()};
  if (method === 'POST' && pathname === '/teams') {
    return {status:200,data:await startTeamChat(parseBody(bodyText))};
  }
  if (method === 'POST' && pathname === '/teams/view') return {status:200,data:teamSnapshot(parseBody(bodyText).id)};
  if (method === 'POST' && pathname === '/teams/message') return {status:200,data:await teamMessage(parseBody(bodyText),rpc)};
  if (pathname === '/schedules' && method === 'GET') {
    const schedules = stateStore.listSchedules({ includeArchived: true }).map(schedule => ({
      ...schedule,
      lastOutcome: stateStore.getScheduleHistory(schedule.id, { limit: 1 })[0] || null,
      active: stateStore.hasActiveScheduleOccurrence(schedule.id),
    }));
    return { status: 200, data: { schedules, paused: stateStore.schedulesPaused(), uptimeOnly: true, available: scheduleService.isAvailable(), policyVerified: scheduleService.isPolicyVerified() } };
  }
  if (pathname === '/schedules' && method === 'POST') {
    const input = parseBody(bodyText);
    if (!scheduleService.isPolicyVerified()) return { status: 503, data: { error: 'Scheduled runs are unavailable until the installed Codex read-only sandbox passes disposable-repository verification.' } };
    if (!child || !codexInitialized) return { status: 503, data: { error: codexExit || 'ChatGPT / Codex is offline.' } };
    if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) return { status: 400, data: { error: 'Choose a project folder first.' } };
    let cwd;
    try {
      cwd = await realpath(input.cwd);
      if (!(await stat(cwd)).isDirectory()) throw new Error('Choose an existing folder.');
      await access(cwd, constants.R_OK);
    } catch (error) { return { status: 400, data: { error: `The read-only project folder is unavailable: ${error.message}` } }; }
    const models = await codexModels();
    const model = models.find(entry => entry.id === input.model);
    if (!model || (input.effort && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === input.effort))) {
      return { status: 400, data: { error: 'Choose an available Codex model and supported reasoning effort.' } };
    }
    return { status: 200, data: scheduleService.createSchedule({ ...input, cwd, provider: 'codex', enabled: false }) };
  }
  if (pathname === '/schedules/update' && method === 'POST') {
    const input = parseBody(bodyText);
    if (typeof input.id !== 'string' || !input.patch || typeof input.patch !== 'object') return { status: 400, data: { error: 'Choose a schedule and enter its updated details.' } };
    if (input.patch.model || input.patch.effort || input.patch.provider) {
      if (input.patch.provider && input.patch.provider !== 'codex') return { status: 400, data: { error: 'Scheduled runs currently support Codex only.' } };
      const existing = stateStore.getSchedule(input.id);
      const modelId = input.patch.model || existing?.model;
      const effort = Object.hasOwn(input.patch, 'effort') ? input.patch.effort : existing?.effort;
      const models = await codexModels();
      const model = models.find(entry => entry.id === modelId);
      if (!model || (effort && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === effort))) {
        return { status: 400, data: { error: 'Choose an available Codex model and supported reasoning effort.' } };
      }
    }
    if (input.patch.cwd) {
      try {
        const cwd = await realpath(input.patch.cwd);
        if (!(await stat(cwd)).isDirectory()) throw new Error('Choose an existing folder.');
        await access(cwd, constants.R_OK);
        input.patch.cwd = cwd;
      } catch (error) { return { status: 400, data: { error: `The read-only project folder is unavailable: ${error.message}` } }; }
    }
    return { status: 200, data: scheduleService.updateSchedule(input.id, input.patch) };
  }
  if (pathname === '/schedules/archive' && method === 'POST') {
    const input = parseBody(bodyText);
    return { status: 200, data: scheduleService.archiveSchedule(input.id) };
  }
  if (pathname === '/schedules/toggle' && method === 'POST') {
    const input = parseBody(bodyText);
    if (typeof input.enabled !== 'boolean') return { status: 400, data: { error: 'Choose whether this schedule should run.' } };
    if (input.enabled && input.confirmed !== true) return { status: 400, data: { error: 'Review the schedule details and explicitly confirm before enabling it.' } };
    if (input.enabled && (!child || !codexInitialized)) return { status: 503, data: { error: codexExit || 'ChatGPT / Codex is offline.' } };
    if (input.enabled && !scheduleService.isAvailable()) return { status: 503, data: { error: 'Scheduled runs are unavailable because Windows sleep detection is not active.' } };
    if (input.enabled) {
      const schedule = stateStore.getSchedule(input.id);
      const models = await codexModels();
      const model = models.find(entry => entry.id === schedule?.model);
      if (!model || (schedule.effort && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === schedule.effort))) {
        return { status: 400, data: { error: 'The saved Codex model or reasoning level is no longer available.' } };
      }
    }
    return { status: 200, data: scheduleService.toggleSchedule(input.id, input.enabled) };
  }
  if (pathname === '/schedules/pause-all' && method === 'POST') {
    const input = parseBody(bodyText);
    if (typeof input.paused !== 'boolean') return { status: 400, data: { error: 'Choose whether to pause all scheduled runs.' } };
    return { status: 200, data: { paused: await scheduleService.pauseAll(input.paused) } };
  }
  if (pathname === '/schedules/run' && method === 'POST') {
    if (!scheduleService.isAvailable()) return { status: 503, data: { error: 'Scheduled runs are unavailable because Windows sleep detection is not active.' } };
    const input = parseBody(bodyText);
    return { status: 200, data: await scheduleService.runNow(input.id, input.requestId) };
  }
  if (pathname === '/schedules/history' && method === 'GET') {
    const id = searchParams.get('id');
    if (!id || !stateStore.getSchedule(id)) return { status: 404, data: { error: 'Schedule history is unavailable.' } };
    const limitValue = Number(searchParams.get('limit'));
    const limit = Number.isInteger(limitValue) && limitValue >= 1 && limitValue <= 100 ? limitValue : 50;
    let cursor = null;
    const rawCursor = searchParams.get('cursor');
    if (rawCursor) {
      try {
        const value = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8'));
        if (typeof value.claimedAt === 'string' && typeof value.id === 'string') cursor = value;
      } catch { return { status: 400, data: { error: 'History cursor is invalid. Refresh the list and try again.' } }; }
    }
    const page = stateStore.getScheduleHistory(id, { cursor, limit: limit + 1 });
    const history = page.slice(0, limit);
    const last = history.at(-1);
    const nextCursor = page.length > limit && last
      ? Buffer.from(JSON.stringify({ claimedAt: last.claimedAt, id: last.id }), 'utf8').toString('base64url')
      : null;
    return { status: 200, data: { history, nextCursor } };
  }
  if (method === 'GET' && pathname === '/runs') {
    const runs = [...listRuns(), ...[...providerRuns.values()].map(providerRunSnapshot)]
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    return { status: 200, data: { runs } };
  }
  if (method === 'POST' && pathname === '/runs') {
    const input = parseBody(bodyText);
    const provider = ['codex', 'claude', 'opencode'].includes(input.provider) ? input.provider : providerForModel(input.model);
    const fullAccess = provider === 'codex'
      ? codexPermissionMode(await readLibraryConfig()) === 'full'
      : provider === 'claude' && await readClaudePermissionMode() === 'bypassPermissions';
    if (fullAccess && input.confirmedFullAccess !== true) {
      return { status: 409, data: { error: FULL_ACCESS_UNCONFIRMED, code: 'full-access-confirmation' } };
    }
    if (provider !== 'codex') {
      const runModels = await modelsForProvider(provider).catch(() => []);
      const runModel = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : (runModels.find(item => !usageGate.check({ provider, model: item.id })) || runModels[0])?.id;
      const providerBlocked = usageBlocked(provider, runModel);
      if (providerBlocked) return providerBlocked;
      return { status: 200, data: await launchProviderRun(input, provider) };
    }
    if (!child) return {status:503,data:{error:codexExit || 'ChatGPT / Codex is offline.'}};
    await refreshCodexUsage();
    const codexBlocked = usageBlocked('codex', input.model);
    if (codexBlocked) return codexBlocked;
    if (input.model != null || input.effort != null) {
      const model = (await codexModels()).find(entry => entry.id === input.model);
      if (!model || (input.effort != null && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === input.effort))) {
        return {status:400,data:{error:'Choose a Codex model and a supported reasoning effort.'}};
      }
    }
    input.permissionMode = codexPermissionMode(await readLibraryConfig());
    const instructions = await readAgentInstructions();
    const run = await launchRun(input,rpc,instructions);
    persistRuns();
    return {status:200,data:run};
  }
  if (method === 'POST' && pathname === '/runs/clear') {
    const result = clearFinishedRuns();
    persistRuns();
    return { status: 200, data: result };
  }
  if (method === 'POST' && pathname === '/runs/remove-worktree') {
    const { id } = parseBody(bodyText);
    // Codex keeps a finished thread loaded and watches its folder; unload it
    // first or Windows refuses to delete the folder.
    const threadId = listRuns().find(run => run.id === id)?.threadId;
    if (threadId && child) {
      await rpc('thread/unsubscribe', { threadId }, 10000).catch(() => null);
      loadedCodexThreads.delete(threadId);
    }
    const result = await removeRunWorktree(id);
    persistRuns();
    return { status: 200, data: result };
  }
  if (method === 'POST' && pathname === '/runs/interrupt') {
    const id = parseBody(bodyText).id;
    const providerResult = await interruptProviderRun(id);
    return {status:200,data:providerResult || await interruptRun(id,rpc)};
  }

  if (method === 'POST' && pathname === '/chat/new') {
    chatSelectionRevision += 1;
    const input = parseBody(bodyText);
    const cwd = input.cwd && isAbsolute(input.cwd) ? resolve(input.cwd) : null;
    if (input.cwd && (!cwd || !(await safeDir(cwd)))) return { status: 400, data: { error: 'Choose an existing absolute working folder.' } };
    const model = typeof input.model === 'string' && input.model ? input.model : null;
    const now = new Date().toISOString();
    chat = { provider: model ? providerForModel(model) : null, threadId: null, sessionId: null, model, state: 'idle', messages: [], usage: null, error: null, cwd, createdAt: now, updatedAt: now };
    const id = canonicalId(chat);
    stateStore?.save(chat, 'owned');
    stateStore?.setSelectedChatId(id);
    emit('chat', publicChat(chat));
    return { status: 200, data: { ok: true, cwd, provider: chat.provider, model } };
  }

  // Continue a chat with another provider: a new chat in the same folder
  // whose first message carries the recent conversation.
  if (method === 'POST' && pathname === '/chat/fork') {
    const input = parseBody(bodyText);
    const model = typeof input.model === 'string' && input.model ? input.model : null;
    if (!model) return { status: 400, data: { error: 'Choose the model to continue with.' } };
    const source = input.threadId && chat?.threadId === input.threadId ? chat : ownedChats.get(input.threadId);
    if (!source) return { status: 404, data: { error: 'Open the chat you want to fork first.' } };
    if (source.state === 'working') return { status: 409, data: { error: 'Wait for this chat to finish, or stop it, before forking it.' } };
    if (!source.cwd || !(await safeDir(source.cwd))) return { status: 400, data: { error: 'The project folder of this chat is unavailable, so it cannot be forked.' } };
    const labels = { codex: 'ChatGPT / Codex', claude: 'Claude', opencode: 'OpenCode' };
    const context = forkContextFrom(source.messages, { providerLabel: labels[source.provider] || 'another provider', cwd: source.cwd });
    if (!context) return { status: 400, data: { error: 'This chat has no messages to carry over yet.' } };
    chatSelectionRevision += 1;
    const now = new Date().toISOString();
    chat = {
      provider: providerForModel(model), threadId: null, sessionId: null, model, state: 'idle', messages: [], usage: null, error: null,
      cwd: source.cwd, createdAt: now, updatedAt: now, forkContext: context,
      forkedFrom: { threadId: source.threadId, provider: source.provider, model: source.model },
    };
    stateStore?.save(chat, 'owned');
    stateStore?.setSelectedChatId(canonicalId(chat));
    emit('chat', publicChat(chat));
    return { status: 200, data: publicChat(chat) };
  }

  // Open a chat in a side pane: load it, leave the main view's chat selected.
  if (method === 'POST' && pathname === '/chat/open') {
    const input = parseBody(bodyText);
    const requestedTail = Number(input.tail);
    const messageLimit = Number.isInteger(requestedTail) && requestedTail > 0 && requestedTail <= 250 ? requestedTail : 160;
    const isValidId = ownedChats.has(input.threadId) || /^[0-9a-f-]{36}$/i.test(input.threadId || '') || /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
    if (!isValidId) return { status: 400, data: { error: 'Invalid session.' } };
    const loaded = await loadChatThread(input);
    if (loaded.error) return loaded.error;
    stateStore?.save(loaded.selected, 'owned');
    return { status: 200, data: publicChat(loaded.selected, messageLimit) };
  }

  if (method === 'POST' && pathname === '/chat/select') {
    const selectionRevision = ++chatSelectionRevision;
    const input = parseBody(bodyText);
    const requestedTail = Number(input.tail);
    const messageLimit = Number.isInteger(requestedTail) && requestedTail > 0 && requestedTail <= 250 ? requestedTail : 160;
    const isValidId = /^[0-9a-f-]{36}$/i.test(input.threadId || '') || /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
    if (!isValidId) return { status: 400, data: { error: 'Invalid session.' } };
    const loaded = await loadChatThread(input);
    if (loaded.error) return loaded.error;
    const selected = loaded.selected;
    if (selectionRevision === chatSelectionRevision) {
      chat = selected;
      const id = stateStore?.save(selected, 'owned') || canonicalId(selected);
      stateStore?.setSelectedChatId(id);
      emit('chat', publicChat(chat, messageLimit));
    }
    return { status: 200, data: publicChat(selected, messageLimit) };
  }

  if (method === 'POST' && pathname === '/chat/attachment') {
    const {name,data} = parseBody(bodyText);
    // The name is used as a file name only: no folders, no shell characters.
    if (typeof name !== 'string' || !/^[^<>:"/\\|?*%^&!\x00-\x1f]{1,180}$/.test(name) || name.startsWith('.') ||
        !(TEXT_ATTACHMENT.test(name) || ATTACHMENT_EXTENSIONS.test(name)) ||
        typeof data !== 'string' || !data.length || data.length > 44_000_000 || !/^[A-Za-z0-9+/]+=*$/.test(data)) {
      return {status:400,data:{error:'Choose an image, document, spreadsheet or code file under 32 MB.'}};
    }
    const dir = await mkdtemp(join(tmpdir(),'intelli-link-paste-'));
    const path = join(dir,name);
    await writeFile(path,Buffer.from(data,'base64'),{flag:'wx'});
    return {status:200,data:{path}};
  }

  if (method === 'POST' && pathname === '/chat') {
    const input = parseBody(bodyText);
    // newChat: a side pane starts another chat in a folder. It is not selected,
    // so the main view keeps its chat; the reply names the new thread.
    if (input.newChat && !(typeof input.cwd === 'string' && input.cwd)) {
      return { status: 400, data: { error: 'Choose a working folder before starting a new chat.' } };
    }
    const now = new Date().toISOString();
    const target = input.newChat
      ? { provider: null, threadId: null, sessionId: null, model: null, state: 'idle', messages: [], usage: null, error: null, cwd: null, createdAt: now, updatedAt: now }
      : input.threadId ? ownedChats.get(input.threadId) : chat;
    if (input.threadId && !target) return { status: 404, data: { error: 'The selected chat is no longer available. Refresh the chat list before sending.' } };
    const files = input.attachments ?? [];
    const fileError = await attachmentError(files);
    if (fileError) return { status: 400, data: { error: fileError } };
    if (typeof input.message !== 'string' || (!input.message.trim() && !files.length) || input.message.length > 16000) {
      return { status: 400, data: { error: 'Enter a message under 16,000 characters.' } };
    }
    {
      const turnModel = typeof input.model === 'string' && input.model ? input.model : target.model;
      const turnProvider = target.provider || (turnModel ? providerForModel(turnModel) : null);
      const chatBlocked = usageBlocked(turnProvider, turnModel);
      if (chatBlocked) return chatBlocked;
    }
    if (target.state === 'working') {
      if (target.provider === 'opencode' && target.sessionId) {
        if (files.length) return { status: 400, data: { error: 'Attachments cannot be added mid-turn. Send them with the next message.' } };
        const delivery = input.delivery === 'queue' ? 'queue' : 'steer';
        try {
          await deliverOpenCodeInput(target, input.message.trim(), delivery);
        } catch (error) {
          return { status: 502, data: { error: error.message } };
        }
        return { status: 200, data: { accepted: true, delivery, threadId: target.threadId, sessionId: target.sessionId, provider: target.provider, cwd: target.cwd } };
      }
      if (input.delivery === 'queue') {
        if (files.length) return { status: 400, data: { error: 'Attachments cannot be added to a queued message. Send them after this turn.' } };
        const pendingQueue = Array.isArray(target.pendingQueue) ? target.pendingQueue : [];
        const queued = {
          id: randomUUID(), message: input.message.trim(), at: new Date().toISOString(),
          cwd: target.cwd, model: target.model, effort: input.effort || null,
          skill: Array.isArray(input.skills) ? input.skills : input.skill || null,
        };
        pendingQueue.push(queued);
        target.pendingQueue = pendingQueue;
        target.queued = pendingQueue.length;
        target.updatedAt = new Date().toISOString();
        emitSelectedChat(target);
        return { status: 200, data: { accepted: true, status: 'queued', delivery: 'queue', threadId: target.threadId, provider: target.provider, cwd: target.cwd } };
      }
      if (target.provider !== 'codex' || !target.threadId) {
        return { status: 409, data: { error: 'This provider cannot accept a message during its current turn. Your message was not queued; send it again after the turn finishes.' } };
      }
      let expectedTurnId = target.turnId;
      if (!expectedTurnId) {
        const resumed = await rpc('thread/read', { threadId: target.threadId, includeTurns: true }).catch(() => null);
        expectedTurnId = [...(resumed?.thread?.turns || [])].reverse().find(turn => turn.status === 'inProgress')?.id || null;
      }
      if (!expectedTurnId) {
        return { status: 409, data: { error: 'The active Codex turn could not be located. Your message was not queued; refresh and try again.' } };
      }
      try {
        await rpc('turn/steer', {
          threadId: target.threadId,
          expectedTurnId,
          input: codexTurnInput(input.message.trim(), files),
        });
      } catch (error) {
        return { status: 409, data: { error: `Codex could not steer the active turn. Your message was not queued: ${error.message}` } };
      }
      const messageId = typeof input.messageId === 'string' && /^[0-9a-f-]{36}$/i.test(input.messageId) ? input.messageId : randomUUID();
      const images = target.provider === 'codex' ? files.filter(path => /\.(png|jpe?g|gif|webp)$/i.test(path)).map((path, index) => ({
        provider: 'local', messageId, index, name: basename(path), localPath: path,
      })) : [];
      target.messages.push({
        id: messageId, role: 'user',
        text: [input.message.trim(), ...files.map(file => basename(file))].filter(Boolean).join('\n'),
        at: new Date().toISOString(), ...(images.length ? { attachments: images } : {}),
      });
      target.turnId = expectedTurnId;
      target.updatedAt = new Date().toISOString();
      emitSelectedChat(target);
      return { status: 200, data: { accepted: true, delivery: 'steer', threadId: target.threadId, provider: target.provider, cwd: target.cwd } };
    }
    const requestedFolder = input.cwd || target.cwd;
    const cwd = typeof requestedFolder === 'string' && isAbsolute(requestedFolder) ? resolve(requestedFolder) : null;
    if (requestedFolder && (!cwd || !(await safeDir(cwd)))) {
      return { status: 400, data: { error: 'Choose an existing absolute working folder.' } };
    }
    const model = typeof input.model === 'string' && input.model ? input.model : null;
    if (input.effort != null && (typeof input.effort !== 'string' || !/^[a-z]{1,20}$/.test(input.effort))) {
      return { status: 400, data: { error: 'Invalid reasoning effort.' } };
    }
    const rawSkills = Array.isArray(input.skills) ? input.skills : input.skill ? [input.skill] : [];
    const skills = rawSkills.filter(skill => skill && typeof skill.name === 'string' && skill.name.trim()).slice(0, 12).map(skill => ({
      name: skill.name.trim().slice(0, 120),
      path: typeof skill.path === 'string' && isAbsolute(skill.path) ? skill.path : null,
    }));
    const forkContext = !target.threadId ? target.forkContext : null;
    const session = await sendChat(forkContext ? withForkContext(forkContext, input.message) : input.message, false, cwd, model, files, input.effort, target, skills, forkContext ? input.message : null);
    if (forkContext) { delete target.forkContext; stateStore?.save(target, 'owned'); }
    return { status: 200, data: { accepted: true, threadId: session.threadId, sessionId: session.sessionId, provider: session.provider, cwd: session.cwd } };
  }

  if (method === 'POST' && pathname === '/chat/queue/cancel') {
    const input = parseBody(bodyText);
    const target = input.threadId ? ownedChats.get(input.threadId) : chat;
    const messageId = String(input.messageId || '');
    if (!/^[A-Za-z0-9_-]{4,120}$/.test(messageId)) {
      return { status: 400, data: { error: 'Invalid queued message.' } };
    }
    if (!target) return { status: 404, data: { error: 'Chat not found.' } };
    const pendingQueue = Array.isArray(target.pendingQueue) ? target.pendingQueue : [];
    if (pendingQueue.some(item => item.id === messageId)) {
      target.pendingQueue = pendingQueue.filter(item => item.id !== messageId);
      target.queued = target.pendingQueue.length;
    } else if (target.provider === 'opencode' && target.sessionId) {
      try {
        await opencodeFetch(
          '/api/session/' + encodeURIComponent(target.sessionId) + '/inbox/' + encodeURIComponent(messageId),
          { method: 'DELETE' },
        );
        if (Array.isArray(target.inbox)) {
          target.inbox = target.inbox.filter(item => item.id !== messageId);
          target.queued = target.inbox.filter(item => item.delivery === 'queue').length;
        }
      } catch (error) {
        return { status: 502, data: { error: error.message } };
      }
    } else {
      return { status: 409, data: { error: 'That queued message is no longer available.' } };
    }
    target.updatedAt = new Date().toISOString();
    emitSelectedChat(target);
    return { status: 200, data: { cancelled: true, queued: Number(target.queued || 0) } };
  }

  if (method === 'POST' && pathname === '/chat/queue/retry') {
    if (!chat.pendingQueue?.length) return { status: 200, data: { accepted: true, queued: 0 } };
    if (chat.state === 'working') return { status: 409, data: { error: 'The chat is still working. The pending message will be retried when the turn finishes.' } };
    void processPendingQueue(chat);
    return { status: 200, data: { accepted: true, queued: chat.pendingQueue.length } };
  }

  if (method === 'POST' && pathname === '/chat/interrupt') {
    const {threadId = chat.threadId} = parseBody(bodyText);
    const owned = threadId ? ownedChats.get(threadId) : null;
    if (owned?.provider === 'opencode' && owned.sessionId) {
      try {
        const result = await opencodeFetch('/api/session/' + encodeURIComponent(owned.sessionId) + '/interrupt', { method: 'POST' });
        finishOpenCodeTurn(owned, 'interrupted');
        return { status: 200, data: { ok: true, interrupted: Boolean(result?.data?.interrupted) } };
      } catch (error) {
        return { status: 502, data: { error: error.message } };
      }
    }
    if (!child || !/^[0-9a-f-]{36}$/i.test(threadId || '')) {
      return { status: 409, data: { error: 'No active Codex turn is available to stop.' } };
    }
    const result = await rpc('thread/read', {threadId, includeTurns: true});
    const turn = result.thread?.turns?.findLast(item => item.status === 'inProgress');
    if (!turn) return { status: 200, data: { ok: true, interrupted: false, alreadyFinished: true } };
    await rpc('turn/interrupt', {threadId, turnId: turn.id}, 15000);
    return { status: 200, data: { ok: true, interrupted: true } };
  }

  if (method === 'POST' && pathname === '/process/stop') {
    const input = parseBody(bodyText);
    const session = typeof input.threadId === 'string' ? ownedChats.get(input.threadId) : null;
    const entry = session?.messages?.find(item => item.id === `activity:${input.itemId}`);
    if (!entry?.persistent || !/^(running|in.?progress|background process started)$/i.test(entry.status || '')) {
      return { status: 409, data: { error: 'This process is no longer running.' } };
    }
    const pid = String(entry.processId || '');
    if (!/^\d+$/.test(pid)) return { status: 409, data: { error: 'The runtime did not expose a stoppable process ID.' } };
    try {
      if (process.platform === 'win32') {
        await new Promise((resolvePromise, reject) => execFile('taskkill.exe', ['/PID', pid, '/T', '/F'], { windowsHide: true, timeout: 15000 }, error => error ? reject(error) : resolvePromise()));
      } else {
        process.kill(Number(pid), 'SIGTERM');
      }
    } catch (error) {
      return { status: 502, data: { error: `Could not stop the process: ${error.message}` } };
    }
    entry.persistent = false;
    entry.status = 'Stopped';
    entry.completedAt = new Date().toISOString();
    session.updatedAt = entry.completedAt;
    emitSelectedChat(session);
    return { status: 200, data: { ok: true } };
  }

  // One control for everything the agent can be doing: a chat turn (including
  // its terminal commands), background agent runs, voice, pending approvals,
  // and an in-flight sign-in. The UI's global Stop button calls this.
  if (method === 'POST' && pathname === '/stop') {
    const input = parseBody(bodyText);
    const scope = ['chat', 'runs', 'voice', 'all'].includes(input?.scope) ? input.scope : 'all';
    const stopped = { chats: 0, runs: 0, voice: false, approvals: 0, login: false };
    if (scope === 'all' || scope === 'chat') {
      const sessions = new Set([chat, ...ownedChats.values()]);
      for (const session of sessions) {
        if (!session) continue;
        if (session.provider === 'codex' && session.threadId && child) {
          await rpc('turn/interrupt', { threadId: session.threadId }, 15000).catch(() => null);
        }
        if (['working', 'responding', 'running'].includes(String(session.state || '').toLowerCase())) {
          session.state = 'idle';
          session.updatedAt = new Date().toISOString();
          stopped.chats++;
          emitSelectedChat(session);
        }
      }
      for (const entry of [...approvals.values()]) {
        try { resolveApproval(entry.id, { decision: 'cancel' }); stopped.approvals++; } catch {}
      }
    }
    if (scope === 'all' || scope === 'runs') {
      for (const run of listRuns()) {
        if (!['starting', 'working'].includes(run.state) || !run.turnId) continue;
        await interruptRun(run.id, rpc).catch(() => null);
        stopped.runs++;
      }
    }
    if (scope === 'all' || scope === 'voice') {
      if (listener) { try { listener.kill(); stopped.voice = true; } catch {} }
      if (voiceCapture) { try { voiceCapture.kill(); stopped.voice = true; } catch {} }
    }
    if (scope === 'all' && claudeLoginProcess) {
      try { claudeLoginProcess.kill(); stopped.login = true; } catch {}
    }
    return { status: 200, data: { ok: true, stopped } };
  }

  if (method === 'GET' && pathname === '/thread') {
    const id = searchParams.get('id');
    if (!/^[0-9a-f-]{36}$/i.test(id || '')) return { status: 400, data: { error: 'Invalid session' } };
    if (!child) return { status: 503, data: { error: codexExit || 'Codex app-server is not running.' } };
    return { status: 200, data: await rpc('thread/read', { threadId: id, includeTurns: true }) };
  }

  if (method === 'GET' && pathname === '/live') {
    const id = searchParams.get('id');
    if (!/^[0-9a-f-]{36}$/i.test(id || '') && !/^ses_[a-zA-Z0-9_-]+$/.test(id || '')) {
      return { status: 400, data: { error: 'Invalid session' } };
    }
    const owned = ownedChats.get(id);
    if (owned) {
      return {
        status: 200,
        data: {
          messages: owned.messages.slice(-160),
          observedState: owned.state === 'working' ? 'active' : 'idle',
          usage: owned.usage,
          observedAt: new Date().toISOString(),
          source: 'companion events',
        },
      };
    }
    const cached = stateStore?.findThread(id);
    if (cached?.provider === 'claude') {
      const transcript = await readClaudeTranscript({ sessionId: cached.sessionId || id });
      if (!transcript) return { status: 404, data: { error: 'This Claude transcript is unavailable on this computer.' } };
      return { status: 200, data: { ...transcript, provider: 'claude', model: cached.model, observedState: 'unknown', source: 'Claude Code transcript' } };
    }
    if (String(id).startsWith('ses_')) {
      try {
        const ses = await openCodeSessionInfo(id);
        const msgList = await listOpenCodeMessages(id);
        let inTok = Number(ses?.tokens?.input || ses?.tokens_in || ses?.input_tokens || ses?.usage?.input_tokens || 0);
        let outTok = Number(ses?.tokens?.output || ses?.tokens_out || ses?.output_tokens || ses?.usage?.output_tokens || 0);
        let totTok = Number(ses?.tokens?.total || ses?.total_tokens || ses?.usage?.total_tokens || (inTok + outTok));
        if (!totTok && msgList.length) {
          for (const m of msgList) {
            const type = openCodeMessageType(m);
            const txt = openCodeMessageText(m);
            const tCount = Number(openCodeMessageInfo(m).tokens?.total || m.tokens?.total || m.tokens || Math.max(1, Math.ceil(txt.length / 3.8)));
            if (type === 'user' || type === 'synthetic') inTok += tCount;
            else outTok += tCount;
          }
          totTok = inTok + outTok;
        }
        return {
          status: 200,
          data: {
            threadId: id,
            model: ses?.model?.id ? `opencode/${ses.model.providerID || ses.model.providerId || 'provider'}/${ses.model.id}` : ses?.model || 'opencode',
            provider: 'opencode',
            messages: msgList.flatMap(m => {
              const type = openCodeMessageType(m);
              const info = openCodeMessageInfo(m);
              const time = openCodeMessageTime(m);
              if (type === 'user') {
                const text = openCodeUserText(m);
                return text === null ? [] : [{ role: 'user', text, time: openCodeIsoTime(time.created) }];
              }
              if (type === 'assistant') {
                const parts = openCodeMessageParts(m);
                const text = parts.filter(part => part.type === 'text').map(part => part.text || '').join('') || openCodeMessageText(m);
                const reasoning = parts.filter(part => part.type === 'reasoning').map(part => part.text || '').join('');
                return text || reasoning ? [{ role: 'assistant', text, reasoning, time: openCodeIsoTime(time.created), model: info.model?.id || '' }] : [];
              }
              return [];
            }).slice(-160),
            usage: {
              total_tokens: totTok,
              input_tokens: inTok,
              output_tokens: outTok,
              totalTokens: totTok,
              total: totTok,
            },
            observedState: (await listOpenCodeActiveSessionIds().catch(() => null))?.has(String(id)) ? 'active' : 'idle',
            observedAt: new Date().toISOString(),
            source: 'opencode',
          },
        };
      } catch {
        return { status: 200, data: { messages: [], observedState: 'idle', observedAt: new Date().toISOString() } };
      }
    }
    const conversation = await recentConversation(id);
    if (conversation.observedState === 'active') conversation.observedState = 'recorded';
    return { status: 200, data: conversation };
  }

  if (method === 'GET' && pathname === '/voice') {
    return { status: 200, data: { listening, error: voiceError, wakeCount, conversationActive, transcript, capture: Boolean(voiceCapture), engine: whisperAvailable() ? 'whisper' : 'windows' } };
  }

  if (method === 'GET' && pathname === '/activity') {
    let records = [];
    try {
      records = (await readFile(join(CODEX_HOME, 'intelli-link', 'activity.jsonl'), 'utf8'))
        .trim().split('\n').filter(Boolean).slice(-50).map(line => JSON.parse(line));
    } catch {}
    return { status: 200, data: { records } };
  }

  // Chat dictation: the composer's microphone. Text is collected here and
  // read by the window while it records.
  if (method === 'POST' && pathname === '/voice/dictate/start') {
    if (!dictator) {
      dictationQueue = ''; dictationError = null; dictationReady = false;
      dictator = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(ROOT, 'dictate.ps1')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const proc = dictator;
      readline.createInterface({ input: proc.stdout }).on('line', line => {
        if (line === 'READY') dictationReady = true;
        if (line.startsWith('TRANSCRIPT:')) dictationQueue = `${dictationQueue} ${Buffer.from(line.slice(11), 'base64').toString('utf8').trim()}`.trim().slice(-8000);
        if (line === 'READY' || line.startsWith('TRANSCRIPT:')) emit('voice.dictation.available', {});
      });
      let stderr = '';
      proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
      proc.on('exit', code => {
        if (dictator === proc) { dictator = null; dictationReady = false; }
        if (code && !proc.stoppedByUser) dictationError = /recognizer/i.test(stderr) ? 'Windows speech recognition is not installed. Add an English speech pack in Windows Settings > Time & language > Speech.' : 'Dictation stopped. Check that a microphone is connected and allowed for desktop apps.';
        emit('voice.dictation.available', {});
      });
      clearTimeout(chatDictationTimer);
      chatDictationTimer = setTimeout(() => { if (dictator === proc) { proc.stoppedByUser = true; proc.kill(); } }, 180000);
    }
    return { status: 200, data: { listening: true, ready: dictationReady } };
  }
  if (method === 'POST' && pathname === '/voice/dictate/stop') {
    if (dictator) { dictator.stoppedByUser = true; dictator.kill(); dictator = null; }
    clearTimeout(chatDictationTimer);
    const text = dictationQueue; dictationQueue = '';
    return { status: 200, data: { listening: false, text } };
  }
  if (method === 'GET' && pathname === '/voice/dictate') {
    const text = dictationQueue; dictationQueue = '';
    const error = dictationError; dictationError = null;
    return { status: 200, data: { listening: Boolean(dictator), ready: dictationReady, text, error } };
  }
  if (method === 'POST' && pathname === '/voice/start') {
    if (listener) return { status: 200, data: { listening, state: listening ? 'listening' : 'starting' } };
    voiceError = null;
    const body = parseBody(bodyText);
    // The window offers browser voice names; the listener knows only the
    // Windows desktop voices, so anything else uses the default voice.
    const voices = ['Microsoft Zira Desktop', 'Microsoft David Desktop', 'Microsoft Mark'];
    const voice = voices.find(name => String(body.voice || '').startsWith(name.replace(' Desktop', ''))) || voices[0];
    listener = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(ROOT, 'wake-listener.ps1'), '-Voice', voice], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    readline.createInterface({ input: listener.stdout }).on('line', line => {
      if (line === 'LISTENING') listening = true;
      if (line === 'WAKE') {
        wakeCount += 1;
        conversationActive = true;
        transcript = '';
        dictationBuffer = '';
        // Whisper capture is optional; without it, Windows dictation from the
        // wake listener carries the request.
        if (whisperAvailable()) setTimeout(startVoiceCapture, 1200);
      }
      if (line.startsWith('TRANSCRIPT:') && !voiceCapture && !whisperAvailable()) {
        const text = Buffer.from(line.slice(11), 'base64').toString('utf8').trim();
        if (text) {
          dictationBuffer = `${dictationBuffer} ${text}`.trim().slice(-4000);
          transcript = dictationBuffer;
          clearTimeout(dictationTimer);
          dictationTimer = setTimeout(sendDictation, 1600);
        }
      }
      if (line === 'IDLE' && !voiceCapture) {
        if (dictationBuffer) sendDictation();
        conversationActive = false;
      }
      emit('voice.updated', {});
    });
    listener.stderr.on('data', () => {
      voiceError = 'Windows speech recognition could not start. Check microphone and speech permissions.';
      emit('voice.updated', {});
    });
    listener.on('error', () => {
      voiceError = 'Unable to launch Windows speech recognition.';
      listening = false;
      listener = null;
      emit('voice.updated', {});
    });
    listener.on('exit', code => {
      if (code && voiceError === null) voiceError = 'Wake listener stopped unexpectedly. Restart it from Voice.';
      listening = false;
      listener = null;
      emit('voice.updated', {});
    });
    return { status: 200, data: { listening: false, state: 'starting' } };
  }

  if (method === 'POST' && pathname === '/voice/stop') {
    if (listener) listener.kill();
    if (voiceCapture) voiceCapture.kill();
    listening = false;
    conversationActive = false;
    return { status: 200, data: { listening: false } };
  }

  // Product feedback to the Intelli-Link team (Figma v2 "Feedback").
  if (method === 'GET' && pathname === '/product-feedback') {
    return { status: 200, data: { configured: Boolean(productFeedbackForm()) } };
  }

  if (method === 'POST' && pathname === '/product-feedback') {
    const input = parseBody(bodyText);
    const files = Array.isArray(input?.attachments) ? input.attachments : [];
    const fileError = await attachmentError(files);
    if (fileError) return { status: 400, data: { error: fileError } };
    return sendProductFeedback({ ...input, attachments: files }, {
      endpoint: productFeedbackForm(),
      fetch,
      readAttachment: path => readFile(path),
      diagnostics: async () => ({
        version: VERSION,
        os: `${osVersion()} (${osRelease()})`,
        log: await readFile(LOG_FILE, 'utf8').catch(() => ''),
      }),
    });
  }

  if (method === 'POST' && pathname === '/feedback') {
    const input = parseBody(bodyText);
    const files = input.attachments ?? [];
    const fileError = await attachmentError(files);
    if (fileError) return { status: 400, data: { error: fileError } };
    const validId = /^[0-9a-f-]{36}$/i.test(input.threadId || '') || /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
    if (!validId || typeof input.message !== 'string' || (!input.message.trim() && !files.length) || input.message.length > 16000) {
      return { status: 400, data: { error: 'Invalid feedback' } };
    }
    let session = ownedChats.get(input.threadId);
    // Claude and OpenCode sessions found in history are adopted before their
    // next turn; sending them to Codex would fail with "thread not found".
    const knownProvider = input.provider || stateStore?.findThread(input.threadId, input.provider)?.provider
      || (input.threadId.startsWith('ses_') ? 'opencode' : null);
    if (!session && ['claude', 'opencode'].includes(knownProvider)) {
      const adopted = await handleRoute('POST', '/chat/select', new URLSearchParams(), { threadId: input.threadId, provider: knownProvider });
      if (adopted.status !== 200) return adopted;
      session = ownedChats.get(input.threadId) || ownedChats.get(adopted.data?.threadId);
    }
    if (session && session.provider !== 'codex') {
      if (session.state === 'working') {
        if (session.provider === 'opencode' && session.sessionId && !files.length) {
          const delivery = input.delivery === 'queue' ? 'queue' : 'steer';
          try {
            await deliverOpenCodeInput(session, input.message.trim(), delivery);
          } catch (error) {
            return { status: 502, data: { error: error.message } };
          }
          return { status: 200, data: { status: delivery === 'queue' ? 'queued' : 'steered', delivery, detail: delivery === 'queue' ? 'Queued for after the current turn.' : 'Added to the running turn.' } };
        }
        return { status: 409, data: { error: 'This provider cannot steer an active turn. Wait for it to finish.' } };
      }
      await sendChat(input.message.trim(), false, session.cwd, input.model || session.model, files, input.effort, session);
      return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
    }
    if (!child) return { status: 503, data: { error: codexExit || 'Codex app-server is not running.' } };
    if (input.model != null || input.effort != null) {
      const models = await codexModels();
      const model = models.find(entry => entry.id === input.model);
      if (!model || (input.effort != null && !model.raw?.supportedReasoningEfforts?.some(option => option.reasoningEffort === input.effort))) {
        return { status: 400, data: { error: 'Choose a Codex model and a supported reasoning effort.' } };
      }
    }
    const rawSkills = Array.isArray(input.skills) ? input.skills : input.skill ? [input.skill] : [];
    const skills = rawSkills.filter(skill => skill && typeof skill.name === 'string' && skill.name.trim()).slice(0, 12).map(skill => ({
      name: skill.name.trim().slice(0, 120),
      path: typeof skill.path === 'string' && isAbsolute(skill.path) ? skill.path : null,
    }));
    const userInput = codexTurnInput(skillPrompt(skills, input.message.trim()), files);
    const permissions = codexPermissionSettings(codexPermissionMode(await readLibraryConfig()));
    const turn = {
      threadId: input.threadId, input: userInput,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandboxPolicy: permissions.sandboxPolicy,
    };
    const sentMessage = session ? {
      id: typeof input.messageId === 'string' && /^[0-9a-f-]{36}$/i.test(input.messageId) ? input.messageId : randomUUID(),
      role: 'user',
      text: [input.message.trim(), ...files.map(file => basename(file))].filter(Boolean).join('\n'),
      at: new Date().toISOString(),
    } : null;
    if (sentMessage) {
      session.messages.push(sentMessage);
      emitSelectedChat(session);
    }
    let accepted = false;
    try {
      await rpc('turn/start', turn);
      accepted = true;
      return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
    } catch (startError) {
      const message = String(startError.message || '');
      if (/thread not found/i.test(message)) {
        const observed = await observedThreadState(input.threadId);
        if (observed !== 'idle') {
          return { status: 409, data: { error: 'This session may be active in another Codex process. Continue there or retry once it is idle.' } };
        }
        try {
          await rpc('thread/resume', { threadId: input.threadId });
        } catch (resumeError) {
          if (WRITER_LOCKED.test(resumeError.message) && session) {
            turn.threadId = await continueInCodexCopy(session, permissions);
            await rpc('turn/start', turn);
            accepted = true;
            return { status: 200, data: { status: 'started', detail: COPY_NOTICE, threadId: turn.threadId } };
          }
          if (WRITER_LOCKED.test(resumeError.message)) return { status: 409, data: { error: externalSessionMessage } };
          throw new Error(`Could not resume this session. It may be unavailable to this Codex process. Check the original Codex chat before retrying. (${resumeError.message})`);
        }
        await rpc('turn/start', turn);
        accepted = true;
        return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
      }
      if (!/active|progress|steer|busy/i.test(message)) throw startError;
      let turnId = null;
      try {
        const resumed = await rpc('thread/resume', { threadId: input.threadId });
        const turns = resumed?.thread?.turns || [];
        const active = [...turns].reverse().find(turn => turn.status === 'inProgress');
        turnId = active?.id || null;
      } catch {}
      if (!turnId) throw startError;
      await rpc('turn/steer', { threadId: input.threadId, expectedTurnId: turnId, input: userInput });
      accepted = true;
      const detail = input.model || input.effort
        ? 'Message sent. The active turn kept its model and reasoning settings.'
        : 'Steered the active turn in the selected chat.';
      return { status: 200, data: { status: 'steered', detail } };
    } finally {
      if (sentMessage && !accepted) {
        const index = session.messages.indexOf(sentMessage);
        if (index >= 0) session.messages.splice(index, 1);
        emitSelectedChat(session);
      }
    }
  }

  if (method === 'POST' && pathname === '/shutdown') {
    setTimeout(shutdown, 240);
    return { status: 200, data: { stopping: true } };
  }

  return { status: 404, data: { error: 'Not found' } };
}

/* ------------------------------------------------------------------ */
/* IPC transport                                                       */
/* ------------------------------------------------------------------ */

function ipcWrite(payload) {
  try {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } catch {}
}

function startIpc() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async line => {
    const text = line.trim();
    if (!text) return;
    let request;
    try { request = JSON.parse(text); } catch {
      ipcWrite({ type: 'res', id: null, status: 400, body: { error: 'Invalid IPC request' } });
      return;
    }
    if (request.type !== 'req') return;
    const id = request.id ?? null;
    const method = String(request.method || 'GET').toUpperCase();
    let pathname = '/';
    let searchParams = new URLSearchParams();
    try {
      const url = new URL(String(request.path || '/'), 'http://localhost');
      pathname = url.pathname;
      searchParams = url.searchParams;
    } catch {
      ipcWrite({ type: 'res', id, status: 400, body: { error: 'Invalid path' } });
      return;
    }
    try {
      const result = await handleRoute(method, pathname, searchParams, request.body ?? null);
      ipcWrite({ type: 'res', id, status: result.status, body: result.data });
    } catch (error) {
      appendLog(`IPC ${method} ${pathname} failed: ${error.message}`);
      ipcWrite({ type: 'res', id, status: 502, body: { error: redactSecrets(readableError(error.message)) || 'Companion request failed' } });
    }
  });
  rl.on('close', () => {
    appendLog('IPC stdin closed. Shutting down.');
    shutdown();
  });
  process.stdin.on('end', () => shutdown());
  log(`Intelli-Link companion ${VERSION} · IPC`);
}

/* ------------------------------------------------------------------ */
/* HTTP transport (development / browser preview only)                 */
/* ------------------------------------------------------------------ */

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function openHttpEventStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  httpEventClients.add(res);
  res.write(`event: snapshot-required\ndata: ${JSON.stringify({ eventCursor: eventSequence })}\n\n`);
  const keepAlive = setInterval(() => res.write(': keepalive\n\n'), 20000);
  keepAlive.unref?.();
  res.on('close', () => {
    clearInterval(keepAlive);
    httpEventClients.delete(res);
  });
}

function tokenPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Intelli-Link companion token</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:"Segoe UI",system-ui,sans-serif;background:#070b09;color:#e9f2e7;padding:28px}
body:before{content:"";position:fixed;inset:0;background:radial-gradient(600px 380px at 50% 20%,rgba(198,244,124,.13),transparent 65%),radial-gradient(700px 500px at 90% 100%,rgba(74,145,123,.12),transparent 60%);pointer-events:none}
main{position:relative;width:min(620px,100%);padding:30px;border-radius:22px;border:1px solid rgba(255,255,255,.11);background:linear-gradient(160deg,rgba(28,37,30,.96),rgba(11,17,13,.98));box-shadow:0 40px 100px rgba(0,0,0,.65)}
.brand{display:flex;align-items:center;gap:10px;font-size:12px;letter-spacing:.18em;color:#93a095;text-transform:uppercase}
.brand img{width:34px;height:34px;object-fit:contain}
h1{font-size:28px;letter-spacing:-.035em;margin:22px 0 6px}
p{font-size:13px;line-height:1.6;color:#9eac9f;margin:0 0 16px}
.token{display:flex;gap:8px;align-items:stretch;padding:8px;border-radius:12px;background:#050806;border:1px solid rgba(198,244,124,.2)}
.token code{flex:1;padding:12px;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.5;color:#d8ffa8;overflow-wrap:anywhere;user-select:all}
button{border:0;border-radius:9px;padding:12px 18px;font:inherit;font-size:12px;font-weight:650;cursor:pointer;background:#c6f47c;color:#10160d}
button.copied{background:#8fd85e}
ol{margin:18px 0 0;padding-left:20px;color:#9eac9f;font-size:12.5px;line-height:1.8}
li b{color:#e9f2e7}
.note{margin-top:18px;padding:12px 14px;border-radius:10px;background:rgba(198,244,124,.06);border:1px solid rgba(198,244,124,.14);font-size:11.5px;color:#b8c9b6}
</style></head>
<body><main>
<div class="brand"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='13' fill='%23c6f47c'/%3E%3Ccircle cx='16' cy='16' r='8' fill='%23101712'/%3E%3Ccircle cx='16' cy='16' r='3' fill='%23c6f47c'/%3E%3C/svg%3E" alt="">Intelli-Link companion</div>
<h1>Your access token</h1>
<p>Paste this into the browser preview. The packaged desktop app connects privately over stdio and does not need a token.</p>
<div class="token"><code id="token">${token}</code><button id="copy">Copy</button></div>
<ol>
<li>Keep this companion console window open.</li>
<li>Open <b>Intelli-Link</b> and choose <b>Connect companion</b>.</li>
<li>Paste the token and connect. Nothing leaves this PC.</li>
</ol>
<div class="note">The token is local access only. If you close the companion, the token stops working and a new one is printed next launch.</div>
</main>
<script>
const button = document.getElementById('copy');
button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById('token').textContent.trim());
    button.textContent = 'Copied';
    button.classList.add('copied');
    setTimeout(() => { button.textContent = 'Copy'; button.classList.remove('copied'); }, 2200);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('token'));
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = 'Selected';
  }
});
</script>
</body></html>`;
}

function startHttp() {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const requestUrl = new URL(req.url, `http://${HOST}`);
    const pathname = requestUrl.pathname;
    const gate = requestGate.check({ pathname, host: req.headers.host, origin, token: req.headers['x-factory-token'] });

    if (gate.status === 403) {
      res.writeHead(403).end();
      return;
    }

    if (gate.allow && req.method === 'GET' && pathname === '/pair' && !origin) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
      });
      res.end(tokenPage());
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Factory-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

    if (!origin && !['GET', 'POST'].includes(req.method)) { res.writeHead(405).end(); return; }

    if (!gate.allow) {
      json(res, gate.status, { error: gate.status === 401 ? 'Access token rejected' : 'Not found' });
      return;
    }

    let bodyText = '';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      for await (const part of req) {
        bodyText += part;
        if (bodyText.length > (pathname === '/chat/attachment' ? 44_001_000 : MAX_BODY)) { json(res, 413, { error: 'Request body is too large' }); return; }
      }
    }

    if (req.method === 'GET' && pathname === '/events') {
      openHttpEventStream(res);
      return;
    }

    try {
      const result = await handleRoute(req.method, pathname, requestUrl.searchParams, bodyText);
      json(res, result.status, result.data);
    } catch (error) {
      json(res, 502, { error: redactSecrets(readableError(error.message)) || 'Companion request failed' });
    }
  });

  server.listen(PORT, HOST, () => {
    log('');
    log('  Intelli-Link companion');
    log('  ----------------------');
    log(`  Bridge:      http://${HOST}:${PORT}`);
    if (DEV_PAIRING) log(`  Token page:  http://${HOST}:${PORT}/pair  (development pairing is on)`);
    log(`  Libraries:   ${LIBRARY_DIR}`);
    log(`  Codex:       ${codexPath || 'not found'}`);
    log(`  Claude:      ${claudePath || 'not found'}`);
    log('');
    // Printed on purpose for manual pairing; every other line is redacted.
    console.log(`  Session token: ${token}`);
    log('');
    log('  The packaged desktop app uses private stdio and needs no token.');
    log('  Keep this window open while you use the browser preview. Ctrl+C stops it.');
    log('');
  });

  return server;
}

/* ------------------------------------------------------------------ */
/* Startup                                                             */
/* ------------------------------------------------------------------ */

spawnCodex();
void ensureOpenCodeService().then(result => {
  if (result?.ok) void startOpenCodeEvents();
}).catch(() => {});

async function initializeCodex() {
  if (!child) return;
  try {
    await rpc('initialize', {
      clientInfo: { name: 'intelli-link-companion', title: 'Intelli-Link', version: VERSION },
    }, 30000);
    child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
    codexInitialized = true;
    await syncSkillsRoots();
    await snapshotCodexAccount().catch(() => {});
  } catch (error) {
    codexExit = error.message;
    appendLog(`Codex did not initialize: ${error.message}`);
  }
}
const ready = initializeCodex();
// Build the session list and provider summary early so the first screen is quick.
void ready.then(() => Promise.all([
  handleRoute('GET', '/threads', new URLSearchParams(), null),
  handleRoute('GET', '/providers', new URLSearchParams(), null),
])).catch(() => {});
await migrateLegacyClaudeCredentials().catch(() => {});

async function ensureLibrary() {
  try { await mkdir(DEFAULT_SOURCES.tools, { recursive: true }); } catch {}
  try {
    if (!existsSync(SOURCES_FILE)) {
      await writeFile(SOURCES_FILE, `${JSON.stringify({ extra: { skills: '', plugins: '', tools: '' }, createdAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    }
  } catch {}
}

await ensureLibrary();

stateStore = openStateStore(join(LIBRARY_DIR, 'intelli-link.sqlite'));
restoreRuns(stateStore.agentRuns());
removePendingFolders().catch(() => {});
scheduleService = createScheduleService({
  store: stateStore,
  policyVerified: true,
  dispatch: async (definition, occurrence) => {
    if (!child || !codexInitialized) throw new Error(codexExit || 'ChatGPT / Codex is offline.');
    return launchRun({
      task: definition.task, cwd: definition.cwd, model: definition.model, effort: definition.effort,
      unattendedPolicyVersion: 'codex-workspace-write-v1', origin: `schedule:${definition.id}`,
    }, rpc, '');
  },
  getRun: id => listRuns().find(run => run.id === id) || null,
});
const powerMonitorReady = await new Promise(resolvePromise => {
  let resolved = false;
  let timeout = null;
  const complete = ready => {
    if (resolved) return;
    resolved = true;
    if (timeout) clearTimeout(timeout);
    resolvePromise(ready);
  };
  try {
    powerMonitor = spawn('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'power-events.ps1'),
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    readline.createInterface({ input: powerMonitor.stdout }).on('line', line => {
      if (line === 'READY') complete(true);
      else if (line === 'SUSPEND') scheduleService?.suspend();
      else if (line === 'RESUME') void scheduleService?.resume().catch(error => appendLog(`Could not skip suspended scheduled work: ${error.message}`));
    });
    powerMonitor.once('error', () => complete(false));
    powerMonitor.once('exit', code => {
      if (!shuttingDown) {
        scheduleService?.setAvailable(false);
        appendLog(`Scheduled runs paused because Windows sleep detection stopped (${code ?? 'unknown'}).`);
      }
      complete(false);
    });
    timeout = setTimeout(() => complete(false), 5000);
  } catch { complete(false); }
});
scheduleService.setAvailable(powerMonitorReady);
if (!powerMonitorReady) appendLog('Scheduled runs are unavailable because Windows sleep detection could not start.');
await scheduleService.start().catch(error => appendLog(`Scheduled runs are unavailable: ${error.message}`));
const restoredChats = stateStore.restoreOwnedChats();
for (const session of restoredChats) {
  if (session.threadId) ownedChats.set(session.threadId, session);
  if (session.provider === 'opencode' && session.sessionId) openCodeSessions.set(session.sessionId, session);
}
const selectedId = stateStore.selectedChatId();
if (selectedId) chat = restoredChats.find(session => canonicalId(session) === selectedId) || chat;

let httpServer = null;
if (IPC) {
  startIpc();
} else {
  httpServer = startHttp();
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(runSaveTimer);
  try { stateStore?.saveAgentRuns(listRuns()); } catch {}
  const scheduleShutdown = scheduleService?.stop();
  for (const client of httpEventClients) client.end();
  httpEventClients.clear();
  if (listener) listener.kill();
  if (voiceCapture) voiceCapture.kill();
  if (powerMonitor) powerMonitor.kill();
  if (claudeLoginProcess) {
    try { claudeLoginProcess.kill(); } catch {}
  }
  if (child) {
    try { child.kill(); } catch {}
  }
  if (scheduleShutdown) await Promise.race([scheduleShutdown, new Promise(resolvePromise => setTimeout(resolvePromise, 1500))]);
  if (stateStore) {
    stateStore.close();
    stateStore = null;
  }
  if (httpServer) {
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1200);
  } else {
    setTimeout(() => process.exit(0), 120);
  }
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
process.on('uncaughtException', error => {
  appendLog(`Companion error: ${error.stack || error.message}`);
});
process.on('unhandledRejection', error => {
  appendLog(`Companion rejection: ${error?.stack || error?.message || String(error)}`);
});
process.on('exit', () => {
  try {
    if (claudeLoginProcess) claudeLoginProcess.kill();
    if (powerMonitor) powerMonitor.kill();
    if (child) child.kill();
  } catch {}
});
