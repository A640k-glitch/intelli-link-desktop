// Reads Claude Code's local session transcripts so chats created in the
// Claude CLI stay visible in Intelli-Link. Claude stores one JSONL file per
// session under ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl.

import { createReadStream } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { forkedMessageText } from './chat-fork.mjs';
import { createClaudeContext } from './claude-context.mjs';

const MODEL_SEARCH_CHARS = 3_000_000;
const HEAD_READ_BYTES = 65_536;
const SMALL_USAGE_FILE_BYTES = 512 * 1024;
const transcriptCache = new Map();
const metaCache = new Map();
const listPending = new Map();
const usagePending = new Map();

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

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

function applyMetaLine(line, state) {
  if (!line) return false;
  state.read += line.length;
  // The model is a label. Once the title is known, do not read megabytes more just to find it.
  if (state.title && state.read > MODEL_SEARCH_CHARS) return true;
  // Big attachment and tool lines (100 KB and more) are not user or assistant turns: skip parsing them.
  if (line.length > 50_000 && !/"type":"(?:user|assistant)"/.test(line.slice(0, 2000))) return false;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return false;
  }
  state.sessionId ||= typeof entry.sessionId === 'string' ? entry.sessionId : null;
  if (entry.type === 'assistant' && typeof entry.message?.model === 'string') state.model ||= entry.message.model;
  if (entry.type !== 'user' || entry.isSidechain || state.title)
    return Boolean(state.sessionId && state.cwd && state.title && state.model);
  const text = messageText(entry);
  if (!text) return false;
  state.title = text.replace(/\s+/g, ' ').slice(0, 90);
  state.cwd = typeof entry.cwd === 'string' ? entry.cwd : null;
  state.createdAt = entry.timestamp || null;
  return Boolean(state.sessionId && state.cwd && state.model);
}

async function readSessionMeta(path, fallbackId, modifiedMs = 0, size = -1) {
  const cached = metaCache.get(path);
  if (cached && cached.modifiedMs === modifiedMs && (size < 0 || cached.size === size)) return cached.meta;

  const state = { sessionId: null, cwd: null, title: '', createdAt: null, model: null, read: 0 };
  let done = false;
  let headBytes = 0;

  // Fast bounded head read avoids ReadStream + readline overhead for the vast majority of sessions.
  const handle = await open(path, 'r');
  try {
    const chunkSize = size > 0 ? Math.min(size, HEAD_READ_BYTES) : HEAD_READ_BYTES;
    const buf = Buffer.allocUnsafe(chunkSize);
    const res = await handle.read(buf, 0, chunkSize, 0);
    headBytes = res.bytesRead;
    const isEof = size >= 0 ? headBytes >= size : headBytes < chunkSize;
    const slice = buf.subarray(0, headBytes);
    const lastNewline = isEof ? headBytes : slice.lastIndexOf(10);
    const text = slice.subarray(0, lastNewline >= 0 ? lastNewline : headBytes).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (applyMetaLine(line, state)) {
        done = true;
        break;
      }
    }
    if (isEof) done = true;
  } finally {
    await handle.close();
  }

  if (!done) {
    // Fallback to streaming from byte 0 only when the first 64 KB didn't contain both title and model.
    state.sessionId = null;
    state.cwd = null;
    state.title = '';
    state.createdAt = null;
    state.model = null;
    state.read = 0;
    const stream = createReadStream(path, { encoding: 'utf8' });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (applyMetaLine(line, state)) break;
      }
    } finally {
      lines.close();
      stream.destroy();
    }
  }

  const meta = {
    sessionId: state.sessionId || fallbackId,
    cwd: state.cwd,
    title: state.title,
    createdAt: state.createdAt,
    model: state.model,
  };
  metaCache.set(path, { modifiedMs, size, meta });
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
  const dirEntries = await Promise.all(
    directories
      .filter((directory) => directory.isDirectory())
      .map(async (directory) => {
        const folder = join(root, directory.name);
        const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        return entries
          .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
          .map((entry) => ({
            path: join(folder, entry.name),
            sessionId: entry.name.slice(0, -'.jsonl'.length),
          }));
      }),
  );
  const candidates = dirEntries.flat();
  const statted = await mapConcurrent(candidates, 32, async (item) => {
    const info = await stat(item.path).catch(() => null);
    if (!info) return null;
    return {
      path: item.path,
      sessionId: item.sessionId,
      modifiedAt: info.mtime.toISOString(),
      modifiedMs: info.mtimeMs,
      size: info.size,
    };
  });
  return statted.filter(Boolean).sort((a, b) => b.modifiedMs - a.modifiedMs);
}

export async function listClaudeThreads({ home, limit = Infinity } = {}) {
  const key = `${projectsDir(home)}\0${limit}`;
  const pending = listPending.get(key);
  if (pending) return pending;
  const task = (async () => {
    const files = (await sessionFiles(home)).slice(0, Math.max(1, limit));
    const rootKey = projectsDir(home);
    const metas = await mapConcurrent(files, 16, (file) =>
      readSessionMeta(file.path, file.sessionId, file.modifiedMs, file.size).catch(() => null),
    );
    const threads = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const meta = metas[i];
      if (!meta?.cwd) continue;
      transcriptCache.set(join(rootKey, meta.sessionId), { path: file.path, at: Date.now() });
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
  })().finally(() => {
    if (listPending.get(key) === task) listPending.delete(key);
  });
  listPending.set(key, task);
  return task;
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

const CLAUDE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_TOOL_OUTPUT = 4000;

function toolResultText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function claudeToolFallbackOutput(name, input) {
  if (name === 'Edit' && (input.old_string || input.new_string)) {
    const parts = [];
    if (input.file_path) parts.push(`File: ${input.file_path}`);
    if (input.old_string) parts.push(`--- before\n${String(input.old_string).slice(0, 1200)}`);
    if (input.new_string) parts.push(`+++ after\n${String(input.new_string).slice(0, 1200)}`);
    return parts.join('\n');
  }
  if (name === 'Write' && input.file_path) {
    return `File: ${input.file_path}\n${String(input.content || '').slice(0, 1600)}`;
  }
  if (name === 'Read' && input.file_path) {
    const range = input.offset ? ` (lines ${input.offset}${input.limit ? `–${input.offset + input.limit}` : '+'})` : '';
    return `Read ${input.file_path}${range}`;
  }
  if (name === 'Bash' && input.command) return String(input.command);
  const summary = Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== '')
    .slice(0, 6)
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === 'string' ? value.slice(0, 300) : JSON.stringify(value).slice(0, 300)}`,
    )
    .join('\n');
  return summary;
}

function claudeToolEntry(block, entry, index) {
  const name = String(block?.name || 'Tool').trim();
  const input = block?.input && typeof block.input === 'object' ? block.input : {};
  const filePath = input.file_path || input.path || input.notebook_path || '';
  const command = name === 'Bash' && typeof input.command === 'string' ? input.command : '';
  const pattern = input.pattern || input.query || '';
  const label = command
    ? command.split(/\r?\n/, 1)[0].trim()
    : filePath
      ? `${name} ${filePath}`
      : pattern
        ? `${name} ${pattern}`
        : name;
  const hasSteps = Array.isArray(input.todos) || Array.isArray(input.plan) || Array.isArray(input.steps);
  return {
    id: typeof block.id === 'string' ? `tool:${block.id}` : `${entry.uuid || 'claude'}:tool:${index}`,
    toolUseId: typeof block.id === 'string' ? block.id : '',
    role: 'tool',
    outputType: 'tool',
    text: label,
    command,
    output: hasSteps ? JSON.stringify(input) : claudeToolFallbackOutput(name, input),
    status: 'Completed',
    at: entry.timestamp || null,
  };
}

function claudeAttachments(entry, sessionId) {
  const content = entry?.message?.content;
  if (!Array.isArray(content)) return [];
  const messageId = typeof entry.uuid === 'string' ? entry.uuid : '';
  if (!messageId) return [];
  const attachments = [];
  let imageIndex = 0;
  for (const block of content) {
    if (block?.type !== 'image' || block.source?.type !== 'base64') continue;
    const mime = String(block.source.media_type || '').toLowerCase();
    if (!CLAUDE_IMAGE_MIMES.has(mime) || typeof block.source.data !== 'string' || !block.source.data.length) continue;
    const ext = mime.split('/')[1] || 'png';
    attachments.push({
      provider: 'claude',
      threadId: sessionId,
      messageId,
      index: imageIndex++,
      name: `Image ${imageIndex}.${ext}`,
      mime,
    });
  }
  return attachments;
}

function applyTranscriptLine(line, messages, toolById, sessionId, context) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  context?.add(entry);
  if (entry.isSidechain || (entry.type !== 'user' && entry.type !== 'assistant')) return [];
  const out = [];
  if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
    for (const block of entry.message.content) {
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const target = toolById.get(block.tool_use_id);
      if (!target) continue;
      const resultText = toolResultText(block.content);
      if (resultText && !target.output?.startsWith('{"todos"')) {
        target.output = resultText.length > MAX_TOOL_OUTPUT ? `${resultText.slice(0, MAX_TOOL_OUTPUT)}…` : resultText;
      }
      if (block.is_error) target.status = 'Failed';
      if (entry.timestamp) target.completedAt = entry.timestamp;
    }
  }
  if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
    entry.message.content.forEach((block, index) => {
      if (block?.type !== 'tool_use') return;
      const toolMsg = claudeToolEntry(block, entry, index);
      if (toolMsg.toolUseId) toolById.set(toolMsg.toolUseId, toolMsg);
      out.push(toolMsg);
    });
  }
  const text = messageText(entry);
  const attachments = claudeAttachments(entry, sessionId);
  if (text || attachments.length) {
    out.push({
      id: typeof entry.uuid === 'string' ? entry.uuid : undefined,
      role: entry.type,
      text,
      ...(attachments.length ? { attachments } : {}),
      at: entry.timestamp || null,
    });
  }
  if (out.length) messages.push(...out);
  return out;
}

export async function readClaudeTranscript({ home, sessionId, limit = 2000 } = {}) {
  const path = await findClaudeTranscript({ home, sessionId });
  if (!path) return null;
  const info = await stat(path).catch(() => null);
  if (!info) return null;
  let cached = parsedTranscripts.get(path);
  if (!cached || info.size < cached.offset) {
    cached = { offset: 0, messages: [], toolById: new Map(), historyTruncated: false, context: createClaudeContext() };
  }
  const tail = [];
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
          if (!line.trim()) continue;
          applyTranscriptLine(line, cached.messages, cached.toolById, sessionId, cached.context);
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
      if (rest) applyTranscriptLine(rest, tail, new Map(cached.toolById), sessionId);
    } finally {
      await handle.close();
    }
  }
  parsedTranscripts.delete(path);
  parsedTranscripts.set(path, cached);
  if (parsedTranscripts.size > KEEP_TRANSCRIPTS) parsedTranscripts.delete(parsedTranscripts.keys().next().value);
  const messages = [...cached.messages, ...tail];
  return {
    messages: messages.slice(-Math.max(1, limit)),
    historyTruncated: cached.historyTruncated || messages.length > limit,
    usage: cached.context.snapshot(),
  };
}

export async function readClaudeImage({ home, sessionId, messageId, index } = {}) {
  const path = await findClaudeTranscript({ home, sessionId });
  if (!path) return null;
  const raw = await readFile(path, 'utf8').catch(() => '');
  if (!raw) return null;
  const targetIndex = Number(index);
  for (const line of raw.split('\n')) {
    if (!line.includes(messageId)) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.uuid !== messageId || !Array.isArray(entry.message?.content)) continue;
    let seen = 0;
    for (const block of entry.message.content) {
      if (block?.type !== 'image' || block.source?.type !== 'base64') continue;
      const mime = String(block.source.media_type || '').toLowerCase();
      if (!CLAUDE_IMAGE_MIMES.has(mime) || typeof block.source.data !== 'string') continue;
      if (seen++ === targetIndex) {
        if (block.source.data.length > 14_000_000) return { tooLarge: true };
        return { image: `data:${mime};base64,${block.source.data}` };
      }
    }
  }
  return null;
}

// Assistant token use from transcripts changed in the last `days` days, for
// the usage summary. Each file is read once per (mtimeMs, size) change.
const usageCache = new Map();

function collectUsageLine(line, seen, found) {
  if (!line.includes('"usage"')) return;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const usage = entry?.message?.usage;
  if (entry?.type !== 'assistant' || !usage) return;
  // Streaming writes one line per content block with the same message id.
  const id = entry.message.id || entry.uuid;
  if (seen.has(id)) return;
  seen.add(id);
  found.push({ at: Date.parse(entry.timestamp), model: entry.message.model || null, raw: usage });
}

async function readUsageFile(file) {
  const cached = usageCache.get(file.path);
  if (cached && cached.modifiedMs === file.modifiedMs && cached.size === file.size) return cached.found;
  const found = [];
  const seen = new Set();
  try {
    if (file.size <= SMALL_USAGE_FILE_BYTES) {
      const raw = await readFile(file.path, 'utf8');
      for (const line of raw.split(/\r?\n/)) collectUsageLine(line, seen, found);
    } else {
      const stream = createReadStream(file.path, { encoding: 'utf8' });
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      try {
        for await (const line of lines) collectUsageLine(line, seen, found);
      } finally {
        lines.close();
        stream.destroy();
      }
    }
  } catch {
    return cached?.found || [];
  }
  usageCache.set(file.path, { modifiedMs: file.modifiedMs, size: file.size, found });
  return found;
}

export async function claudeUsageEntries({ home, days = 31 } = {}) {
  const key = `${projectsDir(home)}\0${days}`;
  const pending = usagePending.get(key);
  if (pending) return pending;
  const task = (async () => {
    const since = Date.now() - days * 86_400_000;
    const recent = [];
    for (const file of await sessionFiles(home)) {
      if (file.modifiedMs < since) break;
      recent.push(file);
    }
    const batches = await mapConcurrent(recent, 16, readUsageFile);
    return batches.flat();
  })().finally(() => {
    if (usagePending.get(key) === task) usagePending.delete(key);
  });
  usagePending.set(key, task);
  return task;
}
