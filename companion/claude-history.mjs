// Reads Claude Code's local session transcripts so chats created in the
// Claude CLI stay visible in Intelli-Link. Claude stores one JSONL file per
// session under ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl.

import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { forkedMessageText } from './chat-fork.mjs';

const MODEL_SEARCH_CHARS = 3_000_000;
const transcriptCache = new Map();
const metaCache = new Map();

function projectsDir(home) {
  const config = home ? join(home, '.claude') : process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(config, 'projects');
}

// The Claude harness writes its own notes into user turns. They are context
// for the model, not something the person typed.
function withoutHarnessText(text) {
  const command = text.match(/<command-name>\s*([^<]+?)\s*<\/command-name>/);
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    return [command[1].startsWith('/') ? command[1] : `/${command[1]}`, args].filter(Boolean).join(' ');
  }
  const clean = text
    .replace(
      /<(system-reminder|task-notification|local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?<\/\1>/g,
      '',
    )
    .trim();
  return forkedMessageText(clean);
}

function messageText(entry) {
  if (entry?.isMeta || entry?.isCompactSummary || entry?.isSidechain) return '';
  const content = entry?.message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter((part) => part?.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text)
            .join('')
        : '';
  return entry?.type === 'user' || entry?.message?.role === 'user' ? withoutHarnessText(text) : text.trim();
}

async function readSessionMeta(path, fallbackId, modifiedMs = 0) {
  const cached = metaCache.get(path);
  if (cached && cached.modifiedMs === modifiedMs) return cached.meta;
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let sessionId = null;
  let cwd = null;
  let title = '';
  let createdAt = null;
  let model = null;
  let read = 0;
  try {
    for await (const line of lines) {
      read += line.length;
      // The model is a label. Once the title is known, do not read megabytes more just to find it.
      if (title && read > MODEL_SEARCH_CHARS) break;
      // Big attachment and tool lines (100 KB and more) are not user or assistant turns: skip parsing them.
      if (line.length > 50_000 && !/"type":"(?:user|assistant)"/.test(line.slice(0, 2000))) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      sessionId ||= typeof entry.sessionId === 'string' ? entry.sessionId : null;
      if (entry.type === 'assistant' && typeof entry.message?.model === 'string') model ||= entry.message.model;
      if (entry.type !== 'user' || entry.isSidechain || title) continue;
      const text = messageText(entry);
      if (!text) continue;
      title = text.replace(/\s+/g, ' ').slice(0, 90);
      cwd = typeof entry.cwd === 'string' ? entry.cwd : null;
      createdAt = entry.timestamp || null;
      if (sessionId && cwd && model) break;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  const meta = { sessionId: sessionId || fallbackId, cwd, title, createdAt, model };
  metaCache.set(path, { modifiedMs, meta });
  return meta;
}

async function sessionFiles(home) {
  const root = projectsDir(home);
  let directories;
  try {
    directories = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    const folder = join(root, directory.name);
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const path = join(folder, entry.name);
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      files.push({
        path,
        sessionId: entry.name.slice(0, -'.jsonl'.length),
        modifiedAt: info.mtime.toISOString(),
        modifiedMs: info.mtimeMs,
      });
    }
  }
  return files.sort((a, b) => b.modifiedMs - a.modifiedMs);
}

export async function listClaudeThreads({ home, limit = Infinity } = {}) {
  const files = (await sessionFiles(home)).slice(0, Math.max(1, limit));
  const threads = [];
  for (const file of files) {
    const meta = await readSessionMeta(file.path, file.sessionId, file.modifiedMs).catch(() => null);
    if (!meta?.cwd) continue;
    transcriptCache.set(join(projectsDir(home), meta.sessionId), { path: file.path, at: Date.now() });
    threads.push({
      id: meta.sessionId,
      sessionId: meta.sessionId,
      provider: 'claude',
      name: meta.title || 'Claude Code chat',
      cwd: meta.cwd,
      model: meta.model,
      createdAt: meta.createdAt || file.modifiedAt,
      updatedAt: file.modifiedAt,
      localObservedState: 'idle',
    });
  }
  return threads;
}

export async function findClaudeTranscript({ home, sessionId } = {}) {
  const key = join(projectsDir(home), sessionId);
  const cached = transcriptCache.get(key);
  if (cached) {
    const info = await stat(cached.path).catch(() => null);
    if (info?.isFile()) return cached.path;
    transcriptCache.delete(key);
  }
  const files = await sessionFiles(home);
  const match = files.find((file) => file.sessionId === sessionId);
  if (!match) return null;
  transcriptCache.set(key, { path: match.path, at: Date.now() });
  return match.path;
}

// Long transcripts are read once; after that only the lines appended since
// the last read are parsed, so reopening a big chat stays fast.
const parsedTranscripts = new Map();
const KEEP_MESSAGES = 2000;
const KEEP_TRANSCRIPTS = 8; // most recently read transcripts stay parsed

function transcriptMessage(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (entry.isSidechain || (entry.type !== 'user' && entry.type !== 'assistant')) return null;
  const text = messageText(entry);
  if (!text) return null;
  return {
    id: typeof entry.uuid === 'string' ? entry.uuid : undefined,
    role: entry.type,
    text,
    at: entry.timestamp || null,
  };
}

export async function readClaudeTranscript({ home, sessionId, limit = 2000 } = {}) {
  const path = await findClaudeTranscript({ home, sessionId });
  if (!path) return null;
  const info = await stat(path).catch(() => null);
  if (!info) return null;
  let cached = parsedTranscripts.get(path);
  if (!cached || info.size < cached.offset) cached = { offset: 0, messages: [], historyTruncated: false };
  let tail = null;
  if (info.size > cached.offset) {
    const handle = await open(path, 'r');
    try {
      const length = info.size - cached.offset;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, cached.offset);
      // Whole lines are kept in the cache. A last line with no newline yet is
      // shown if it is already complete JSON, and read again next time.
      const end = buffer.lastIndexOf(10);
      if (end >= 0) {
        for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
          const message = line.trim() && transcriptMessage(line);
          if (message) cached.messages.push(message);
        }
        if (cached.messages.length > KEEP_MESSAGES) {
          cached.messages = cached.messages.slice(-KEEP_MESSAGES);
          cached.historyTruncated = true;
        }
        cached.offset += end + 1;
      }
      const rest = buffer
        .subarray(end + 1)
        .toString('utf8')
        .trim();
      if (rest) tail = transcriptMessage(rest);
    } finally {
      await handle.close();
    }
  }
  parsedTranscripts.delete(path);
  parsedTranscripts.set(path, cached);
  if (parsedTranscripts.size > KEEP_TRANSCRIPTS) parsedTranscripts.delete(parsedTranscripts.keys().next().value);
  const messages = [...cached.messages, ...(tail ? [tail] : [])];
  return {
    messages: messages.slice(-Math.max(1, limit)),
    historyTruncated: cached.historyTruncated || messages.length > limit,
  };
}

// Assistant token use from transcripts changed in the last `days` days, for
// the usage summary. Each file is read once per change.
const usageCache = new Map();
export async function claudeUsageEntries({ home, days = 31 } = {}) {
  const since = Date.now() - days * 86_400_000;
  const entries = [];
  for (const file of await sessionFiles(home)) {
    if (file.modifiedMs < since) break;
    let cached = usageCache.get(file.path);
    if (!cached || cached.modifiedMs !== file.modifiedMs) {
      const found = [];
      const lines = createInterface({ input: createReadStream(file.path, { encoding: 'utf8' }), crlfDelay: Infinity });
      const seen = new Set();
      for await (const line of lines) {
        if (!line.includes('"usage"')) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const usage = entry?.message?.usage;
        if (entry?.type !== 'assistant' || !usage) continue;
        // Streaming writes one line per content block with the same message id.
        const id = entry.message.id || entry.uuid;
        if (seen.has(id)) continue;
        seen.add(id);
        found.push({ at: Date.parse(entry.timestamp), model: entry.message.model || null, raw: usage });
      }
      cached = { modifiedMs: file.modifiedMs, found };
      usageCache.set(file.path, cached);
    }
    entries.push(...cached.found);
  }
  return entries;
}
