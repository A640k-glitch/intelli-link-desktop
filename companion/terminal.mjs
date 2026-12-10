// Terminals for the Terminal pane: one shell command at a time per terminal,
// run in the terminal's folder, with output kept for a polling reader.
//
// There is no pty: each command is its own process (PowerShell on Windows,
// sh elsewhere), so prompts that wait for typed input do not work and are
// ended with Stop. `cd` is handled here so the folder carries over between
// commands, as it does in a real shell.
//
// Readers poll with the last `version` they saw and get only what changed:
// new entries, and for each changed entry only the output added since.

import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const MAX_OUTPUT = 256 * 1024;
const MAX_ENTRIES = 200;
const MAX_TERMINALS = 8;

export function parseDirectoryChange(command) {
  const match = /^\s*(?:cd|chdir|set-location|sl)(?:\s+(?:\/d\s+)?(.*?))?\s*$/i.exec(command);
  if (!match) return null;
  const target = (match[1] || '').trim();
  // A longer command line is the shell's job.
  if (/[;&|<>`]/.test(target)) return null;
  return { target: target.replace(/^(['"])(.*)\1$/, '$2') };
}

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function stripAnsi(text) {
  return String(text).replace(ANSI, '').replace(/\r\n/g, '\n');
}

export function shellCommand(platform, command) {
  if (platform === 'win32') {
    const utf8 = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;';
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', utf8 + command] };
  }
  return { file: '/bin/sh', args: ['-c', command] };
}

function defaultKill(platform) {
  return pid => {
    if (!pid) return;
    if (platform === 'win32') execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    else try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  };
}

async function directoryOrNull(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  try {
    const real = await realpath(path);
    return (await stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export function createTerminals({
  spawn = nodeSpawn,
  platform = process.platform,
  kill = defaultKill(platform),
  home = homedir(),
  maxOutput = MAX_OUTPUT,
  env = process.env,
  onChange = () => {},
  persistDir = '',
} = {}) {
  const terminals = new Map();
  const byChat = new Map();
  const validId = id => /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id);
  const termDir = id => join(persistDir, id);
  const statePath = id => join(termDir(id), 'state.json');
  const outputPath = (id, entryId) => join(termDir(id), `${entryId}.txt`);
  if (persistDir) {
    mkdirSync(persistDir, { recursive: true });
    for (const id of readdirSync(persistDir)) {
      if (!validId(id) || !existsSync(statePath(id))) continue;
      try {
        const saved = JSON.parse(readFileSync(statePath(id), 'utf8'));
        if (saved.chatId && typeof saved.chatId === 'string') byChat.set(saved.chatId, id);
      } catch { /* A damaged session does not hide the others. */ }
    }
  }

  function persistState(term) {
    if (!persistDir) return;
    mkdirSync(termDir(term.id), { recursive: true });
    const state = {
      id: term.id, chatId: term.chatId, cwd: term.cwd, version: term.version,
      entries: term.entries.map(({ id, command, status, exitCode, startedAt, endedAt, cwd, truncated }) =>
        ({ id, command, status, exitCode, startedAt, endedAt, cwd, truncated })),
    };
    const temp = join(termDir(term.id), 'state.tmp');
    writeFileSync(temp, JSON.stringify(state));
    renameSync(temp, statePath(term.id));
  }

  function restore(id) {
    if (!persistDir || !validId(id) || !existsSync(statePath(id))) return null;
    try {
      const saved = JSON.parse(readFileSync(statePath(id), 'utf8'));
      const version = Math.max(0, Number(saved.version) || 0) + 1;
      const entries = (Array.isArray(saved.entries) ? saved.entries : []).filter(e => validId(e.id)).map(e => {
        const output = existsSync(outputPath(id, e.id)) ? readFileSync(outputPath(id, e.id), 'utf8') : '';
        return { ...e, status: e.status === 'running' ? 'stopped' : e.status, endedAt: e.status === 'running' ? Date.now() : e.endedAt,
          chunks: output ? [{ v: version, text: output }] : [], size: output.length, updated: version };
      });
      const term = { id, chatId: saved.chatId || '', cwd: saved.cwd, version, resetAt: version, entries, running: null };
      terminals.set(id, term);
      persistState(term);
      return term;
    } catch { return null; }
  }

  function archive(term) {
    if (term.running) return false;
    persistState(term);
    terminals.delete(term.id);
    return true;
  }

  function makeRoom() {
    if (terminals.size < MAX_TERMINALS) return;
    const idle = [...terminals.values()].find(term => !term.running);
    if (!idle) throw Object.assign(new Error('Too many terminals are running. Stop one first.'), { status: 409 });
    archive(idle);
  }

  function bump(term) {
    term.version += 1;
    try { onChange(term.id); } catch {}
    return term.version;
  }

  function publicEntry(entry, since = 0) {
    return {
      id: entry.id,
      command: entry.command,
      status: entry.status,
      exitCode: entry.exitCode,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      cwd: entry.cwd,
      truncated: entry.truncated,
      output: entry.chunks.filter(chunk => chunk.v > since).map(chunk => chunk.text).join(''),
    };
  }

  function append(term, entry, text) {
    if (!text) return;
    entry.chunks.push({ v: bump(term), text });
    entry.size += text.length;
    while (entry.size > maxOutput && entry.chunks.length > 1) {
      entry.size -= entry.chunks.shift().text.length;
      entry.truncated = true;
    }
    entry.updated = term.version;
    if (persistDir) {
      mkdirSync(termDir(term.id), { recursive: true });
      if (entry.truncated) writeFileSync(outputPath(term.id, entry.id), entry.chunks.map(chunk => chunk.text).join(''));
      else appendFileSync(outputPath(term.id, entry.id), text);
      persistState(term);
    }
  }

  function finish(term, entry, status, exitCode = null) {
    entry.status = status;
    entry.exitCode = exitCode;
    entry.endedAt = Date.now();
    entry.child = null;
    if (term.running === entry) term.running = null;
    entry.updated = bump(term);
    persistState(term);
  }

  function addEntry(term, command) {
    const entry = { id: randomUUID(), command, status: 'running', exitCode: null, startedAt: Date.now(), endedAt: null, cwd: term.cwd, chunks: [], size: 0, truncated: false, updated: 0 };
    term.entries.push(entry);
    while (term.entries.length > MAX_ENTRIES) term.entries.shift();
    entry.updated = bump(term);
    persistState(term);
    return entry;
  }

  function get(id) {
    const term = terminals.get(id) || restore(id);
    if (!term) throw Object.assign(new Error('This terminal is no longer open.'), { status: 404 });
    return term;
  }

  async function open({ cwd, chatId = '' } = {}) {
    const key = typeof chatId === 'string' ? chatId.slice(0, 256) : '';
    const existing = key && byChat.get(key);
    if (existing) {
      const term = terminals.get(existing) || (makeRoom(), restore(existing));
      if (term) return { id: term.id, cwd: term.cwd };
      byChat.delete(key);
    }
    makeRoom();
    const folder = (await directoryOrNull(cwd)) || (await directoryOrNull(home)) || home;
    const term = { id: randomUUID(), chatId: key, cwd: folder, entries: [], version: 0, resetAt: 0, running: null };
    terminals.set(term.id, term);
    if (key) byChat.set(key, term.id);
    persistState(term);
    return { id: term.id, cwd: term.cwd };
  }

  async function changeDirectory(term, entry, target) {
    if (!target) {
      append(term, entry, `${term.cwd}\n`);
      return finish(term, entry, 'done', 0);
    }
    const expanded = target === '~' || target.startsWith('~/') || target.startsWith('~\\') ? home + target.slice(1) : target;
    const next = await directoryOrNull(resolve(term.cwd, expanded));
    if (!next) {
      append(term, entry, `No such folder: ${target}\n`);
      return finish(term, entry, 'failed', 1);
    }
    term.cwd = next;
    persistState(term);
    return finish(term, entry, 'done', 0);
  }

  async function run(id, command) {
    const term = get(id);
    const text = String(command ?? '').trim();
    if (!text) throw Object.assign(new Error('Type a command to run.'), { status: 400 });
    if (term.running) throw Object.assign(new Error('A command is still running. Stop it first.'), { status: 409 });
    const entry = addEntry(term, text);

    const cd = parseDirectoryChange(text);
    if (cd) {
      await changeDirectory(term, entry, cd.target);
      return publicEntry(entry);
    }

    term.running = entry;
    const { file, args } = shellCommand(platform, text);
    let child;
    try {
      child = spawn(file, args, {
        cwd: term.cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' },
      });
    } catch (error) {
      append(term, entry, `The command could not start: ${error.message}\n`);
      finish(term, entry, 'failed', null);
      return publicEntry(entry);
    }
    entry.child = child;
    const onData = data => { if (terminals.get(id) === term) append(term, entry, stripAnsi(data.toString('utf8'))); };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', error => {
      if (entry.status !== 'running') return;
      append(term, entry, `The command could not start: ${error.message}\n`);
      finish(term, entry, 'failed', null);
    });
    child.on('close', code => {
      if (entry.status !== 'running') return;
      if (entry.stopping) finish(term, entry, 'stopped', code);
      else finish(term, entry, code === 0 ? 'done' : 'failed', code);
    });
    return publicEntry(entry);
  }

  function stop(id) {
    const term = terminals.get(id);
    const entry = term?.running;
    if (!entry?.child) return false;
    entry.stopping = true;
    kill(entry.child.pid);
    entry.updated = bump(term);
    return true;
  }

  function read(id, since = 0) {
    const term = terminals.get(id) || restore(id);
    if (!term) return null;
    const after = Number.isFinite(Number(since)) ? Number(since) : 0;
    const reset = after < term.resetAt;
    const from = reset ? 0 : after;
    return {
      id: term.id,
      cwd: term.cwd,
      version: term.version,
      reset,
      running: Boolean(term.running),
      entries: term.entries.filter(entry => entry.updated > from).map(entry => publicEntry(entry, from)),
    };
  }

  function clear(id) {
    const term = get(id);
    term.entries = term.running ? [term.running] : [];
    term.resetAt = bump(term);
    for (const entry of term.entries) entry.updated = term.version;
    if (persistDir) {
      for (const filename of readdirSync(termDir(id))) if (filename.endsWith('.txt') && !term.entries.some(entry => `${entry.id}.txt` === filename)) rmSync(join(termDir(id), filename));
    }
    persistState(term);
  }

  function close(id) {
    const term = terminals.get(id);
    if (!term) return false;
    if (term.running?.child) kill(term.running.child.pid);
    terminals.delete(id);
    if (term.chatId) byChat.delete(term.chatId);
    if (persistDir) rmSync(termDir(id), { recursive: true, force: true });
    return true;
  }

  function disposeAll() {
    for (const term of terminals.values()) {
      if (term.running?.child) kill(term.running.child.pid);
      if (term.running) finish(term, term.running, 'stopped');
      persistState(term);
    }
    terminals.clear();
  }

  return { open, run, stop, read, clear, close, disposeAll };
}
