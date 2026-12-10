import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTerminals, parseDirectoryChange, stripAnsi, shellCommand } from './terminal.mjs';

function fakeSpawner() {
  const spawned = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.pid = 1000 + spawned.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    spawned.push({ file, args, options, child });
    return child;
  };
  return { spawn, spawned };
}

async function withFolder(fn) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'il-term-')));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test('cd, chdir and Set-Location are understood on their own, but not inside a longer command line', () => {
  assert.deepEqual(parseDirectoryChange('cd src'), { target: 'src' });
  assert.deepEqual(parseDirectoryChange('  Set-Location  "My Folder" '), { target: 'My Folder' });
  assert.deepEqual(parseDirectoryChange("chdir '..'"), { target: '..' });
  assert.deepEqual(parseDirectoryChange('cd'), { target: '' });
  assert.deepEqual(parseDirectoryChange('cd /d D:\\work'), { target: 'D:\\work' });
  assert.equal(parseDirectoryChange('cd src; npm test'), null);
  assert.equal(parseDirectoryChange('cd src && ls'), null);
  assert.equal(parseDirectoryChange('cdk deploy'), null);
  assert.equal(parseDirectoryChange('npm test'), null);
});

test('colour and cursor escapes are removed from output, and Windows line endings become plain newlines', () => {
  assert.equal(stripAnsi('\u001b[32mok\u001b[0m 3 passed\r\n\u001b]0;title\u0007done\r\n'), 'ok 3 passed\ndone\n');
});

test('the shell is PowerShell on Windows, with UTF-8 output, and sh elsewhere', () => {
  const win = shellCommand('win32', 'npm test');
  assert.equal(win.file, 'powershell.exe');
  assert.ok(win.args.includes('-NoProfile') && win.args.includes('-NonInteractive'));
  assert.match(win.args.at(-1), /UTF8.*npm test$/s);
  assert.deepEqual(shellCommand('linux', 'ls'), { file: '/bin/sh', args: ['-c', 'ls'] });
});

test('a command runs in the terminal folder, and its output and exit code reach the reader in order', async () => {
  await withFolder(async root => {
    const { spawn, spawned } = fakeSpawner();
    const terminals = createTerminals({ spawn, platform: 'linux', kill: () => {} });
    const term = await terminals.open({ cwd: root });
    assert.equal(term.cwd, root);
    const entry = await terminals.run(term.id, 'npm test');
    assert.equal(entry.status, 'running');
    assert.equal(spawned[0].options.cwd, root);
    assert.deepEqual(spawned[0].args, ['-c', 'npm test']);

    const child = spawned[0].child;
    child.stdout.emit('data', Buffer.from('one\n'));
    const first = terminals.read(term.id, 0);
    assert.equal(first.entries[0].output, 'one\n');
    assert.equal(first.running, true);

    child.stderr.emit('data', Buffer.from('\u001b[31mtwo\u001b[0m\n'));
    child.emit('close', 3);
    const second = terminals.read(term.id, first.version);
    assert.equal(second.entries.length, 1);
    assert.equal(second.entries[0].output, 'two\n', 'only the new output is sent');
    assert.equal(second.entries[0].status, 'failed');
    assert.equal(second.entries[0].exitCode, 3);
    assert.equal(second.running, false);
    assert.deepEqual(terminals.read(term.id, second.version).entries, [], 'nothing changed since');
  });
});

test('only one command runs at a time per terminal, and Stop ends it as stopped', async () => {
  await withFolder(async root => {
    const { spawn, spawned } = fakeSpawner();
    const killed = [];
    const terminals = createTerminals({ spawn, platform: 'linux', kill: pid => killed.push(pid) });
    const term = await terminals.open({ cwd: root });
    await terminals.run(term.id, 'sleep 100');
    await assert.rejects(terminals.run(term.id, 'ls'), /still running/);
    assert.equal(terminals.stop(term.id), true);
    assert.deepEqual(killed, [spawned[0].child.pid]);
    spawned[0].child.emit('close', null);
    const read = terminals.read(term.id, 0);
    assert.equal(read.entries[0].status, 'stopped');
    assert.equal(terminals.stop(term.id), false, 'nothing left to stop');
  });
});

test('cd moves the terminal to a folder that exists and refuses one that does not, without starting a process', async () => {
  await withFolder(async root => {
    await mkdir(join(root, 'src'));
    const { spawn, spawned } = fakeSpawner();
    const terminals = createTerminals({ spawn, platform: 'linux', kill: () => {} });
    const term = await terminals.open({ cwd: root });
    const moved = await terminals.run(term.id, 'cd src');
    assert.equal(moved.status, 'done');
    assert.equal(terminals.read(term.id, 0).cwd, join(root, 'src'));
    const missing = await terminals.run(term.id, 'cd nowhere');
    assert.equal(missing.status, 'failed');
    assert.match(missing.output, /No such folder/);
    assert.equal(terminals.read(term.id, 0).cwd, join(root, 'src'));
    await terminals.run(term.id, 'cd ..');
    assert.equal(terminals.read(term.id, 0).cwd, root);
    assert.equal(spawned.length, 0);
  });
});

test('a terminal opened on a missing folder starts in the home folder instead', async () => {
  const terminals = createTerminals({ spawn: fakeSpawner().spawn, platform: 'linux', kill: () => {}, home: tmpdir() });
  const term = await terminals.open({ cwd: join(tmpdir(), 'definitely-not-here-' + Date.now()) });
  assert.equal(term.cwd, await realpath(tmpdir()));
  const relative = await terminals.open({ cwd: 'relative/path' });
  assert.equal(relative.cwd, await realpath(tmpdir()));
});

test('long output keeps its newest part, and the reader is told the start was cut', async () => {
  await withFolder(async root => {
    const { spawn, spawned } = fakeSpawner();
    const terminals = createTerminals({ spawn, platform: 'linux', kill: () => {}, maxOutput: 10 });
    const term = await terminals.open({ cwd: root });
    await terminals.run(term.id, 'yes');
    for (const text of ['aaaa', 'bbbb', 'cccc', 'dddd']) spawned[0].child.stdout.emit('data', Buffer.from(text));
    const read = terminals.read(term.id, 0);
    assert.equal(read.entries[0].output, 'ccccdddd');
    assert.equal(read.entries[0].truncated, true);
  });
});

test('clear empties the history and tells readers to start over; close ends the terminal and its command', async () => {
  await withFolder(async root => {
    const { spawn, spawned } = fakeSpawner();
    const killed = [];
    const terminals = createTerminals({ spawn, platform: 'linux', kill: pid => killed.push(pid) });
    const term = await terminals.open({ cwd: root });
    await terminals.run(term.id, 'echo hi');
    spawned[0].child.emit('close', 0);
    const before = terminals.read(term.id, 0);
    terminals.clear(term.id);
    const after = terminals.read(term.id, before.version);
    assert.equal(after.reset, true);
    assert.deepEqual(after.entries, []);
    await terminals.run(term.id, 'sleep 9');
    terminals.close(term.id);
    assert.equal(killed.length, 1);
    assert.equal(terminals.read(term.id, 0), null);
    await assert.rejects(terminals.run(term.id, 'ls'), /no longer open/);
  });
});

test('empty commands are refused and a failed start is reported in the entry', async () => {
  await withFolder(async root => {
    const terminals = createTerminals({ spawn: () => { throw new Error('ENOENT powershell'); }, platform: 'linux', kill: () => {} });
    const term = await terminals.open({ cwd: root });
    await assert.rejects(terminals.run(term.id, '   '), /Type a command/);
    const entry = await terminals.run(term.id, 'ls');
    assert.equal(entry.status, 'failed');
    assert.match(entry.output, /could not start/i);
    assert.equal(terminals.read(term.id, 0).running, false);
  });
});

test('the real shell runs a command and returns its output', { timeout: 30000 }, async () => {
  await withFolder(async root => {
    const terminals = createTerminals({});
    const term = await terminals.open({ cwd: root });
    await terminals.run(term.id, 'echo intelli-link');
    let read;
    for (let i = 0; i < 200; i += 1) {
      read = terminals.read(term.id, 0);
      if (!read.running) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(read.entries[0].status, 'done');
    assert.match(read.entries[0].output, /intelli-link/);
    terminals.disposeAll();
  });
});

test('each chat reopens its terminal commands after a companion restart', async () => {
  await withFolder(async root => {
    const persistDir = join(root, 'saved-terminals');
    const firstSpawn = fakeSpawner();
    const first = createTerminals({ spawn: firstSpawn.spawn, platform: 'linux', kill: () => {}, persistDir });
    const a = await first.open({ cwd: root, chatId: 'chat-a' });
    await first.run(a.id, 'echo first');
    firstSpawn.spawned[0].child.stdout.emit('data', Buffer.from('first output\n'));
    firstSpawn.spawned[0].child.emit('close', 0);
    const b = await first.open({ cwd: root, chatId: 'chat-b' });
    assert.notEqual(b.id, a.id);

    const restarted = createTerminals({ spawn: fakeSpawner().spawn, platform: 'linux', kill: () => {}, persistDir });
    const restoredA = await restarted.open({ cwd: root, chatId: 'chat-a' });
    assert.equal(restoredA.id, a.id);
    const read = restarted.read(a.id, 0);
    assert.equal(read.reset, true);
    assert.equal(read.entries[0].command, 'echo first');
    assert.equal(read.entries[0].output, 'first output\n');
    assert.equal(read.entries[0].status, 'done');
    assert.equal((await restarted.open({ cwd: root, chatId: 'chat-b' })).id, b.id);
  });
});

test('a command interrupted by a restart keeps its output and shows stopped', async () => {
  await withFolder(async root => {
    const persistDir = join(root, 'saved-terminals');
    const spawned = fakeSpawner();
    const first = createTerminals({ spawn: spawned.spawn, platform: 'linux', kill: () => {}, persistDir });
    const term = await first.open({ cwd: root, chatId: 'chat-running' });
    await first.run(term.id, 'long job');
    spawned.spawned[0].child.stdout.emit('data', Buffer.from('partial result\n'));
    const restarted = createTerminals({ spawn: fakeSpawner().spawn, platform: 'linux', kill: () => {}, persistDir });
    const read = restarted.read(term.id, 0);
    assert.equal(read.entries[0].status, 'stopped');
    assert.equal(read.entries[0].output, 'partial result\n');
  });
});

test('every change to a terminal is announced with its id, so readers need not poll', async () => {
  await withFolder(async root => {
    const { spawn, spawned } = fakeSpawner();
    const changed = [];
    const terminals = createTerminals({ spawn, platform: 'linux', home: root, onChange: id => changed.push(id) });
    const term = await terminals.open({ cwd: root });
    await terminals.run(term.id, 'npm test');
    const before = changed.length;
    assert.ok(before > 0);
    spawned[0].child.stdout.emit('data', Buffer.from('ok\n'));
    assert.ok(changed.length > before);
    assert.ok(changed.every(id => id === term.id));
  });
});
