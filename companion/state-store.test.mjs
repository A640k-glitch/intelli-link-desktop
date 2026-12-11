import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStateStore } from './state-store.mjs';

function withStore(run) {
  const directory = mkdtempSync(join(tmpdir(), 'intelli-link-store-'));
  const store = openStateStore(join(directory, 'state.sqlite'));
  try {
    return run(store);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const thread = (id, extra = {}) => ({
  id,
  provider: 'codex',
  name: `Task ${id}`,
  cwd: 'C:\\Projects\\Demo',
  model: 'gpt-5',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  ...extra,
});

test('a refresh with nothing new writes no imported rows', () => {
  withStore((store) => {
    const threads = [thread('t1'), thread('t2'), thread('t3')];
    assert.equal(store.saveImportedThreads(threads), 3);
    assert.equal(store.saveImportedThreads(threads.map((item) => ({ ...item }))), 0);
  });
});

test('only the imported threads that changed are written', () => {
  withStore((store) => {
    store.saveImportedThreads([thread('t1'), thread('t2')]);
    const written = store.saveImportedThreads([thread('t1', { name: 'Renamed' }), thread('t2'), thread('t3')]);
    assert.equal(written, 2);
    const names = Object.fromEntries(store.list().map((row) => [row.threadId, row.name]));
    assert.deepEqual(names, { t1: 'Renamed', t2: 'Task t2', t3: 'Task t3' });
  });
});

test('a thread with no times keeps the times it was first saved with', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T00:00:00.000Z') });
  withStore((store) => {
    const bare = { id: 't1', provider: 'opencode', name: 'No times' };
    assert.equal(store.saveImportedThreads([bare]), 1);
    t.mock.timers.tick(60_000);
    assert.equal(store.saveImportedThreads([{ ...bare }]), 0);
    assert.equal(store.list()[0].updatedAt, '2026-12-01T00:00:00.000Z');
  });
});

test('the selected chat is read whole, with its messages', () => {
  withStore((store) => {
    const id = store.save({
      provider: 'codex',
      threadId: 't1',
      state: 'idle',
      messages: [{ role: 'user', text: 'hi' }],
    });
    assert.deepEqual(store.getChat(id).messages, [{ role: 'user', text: 'hi' }]);
    assert.equal(store.getChat('codex:missing'), null);
  });
});

test('an import never overwrites a chat the app owns', () => {
  withStore((store) => {
    store.save({ provider: 'codex', threadId: 't1', messages: [], state: 'idle', title: 'Mine' }, 'owned', 'Mine');
    assert.equal(store.saveImportedThreads([thread('t1', { name: 'Theirs' })]), 0);
    const [row] = store.list();
    assert.equal(row.source, 'owned');
    assert.equal(row.name, 'Mine');
  });
});

test('listing stored chats leaves out message bodies but keeps the rest', () => {
  withStore((store) => {
    store.save(
      {
        provider: 'claude',
        threadId: 't9',
        cwd: 'C:\\Projects\\Demo',
        model: 'claude-sonnet-4-6',
        state: 'idle',
        teamMembers: [{ name: 'Reviewer' }],
        messages: [{ role: 'user', text: 'x'.repeat(10_000) }],
      },
      'owned',
      'Big chat',
    );
    const [row] = store.list();
    assert.equal(row.chat.messages, undefined);
    assert.equal(row.chat.cwd, 'C:\\Projects\\Demo');
    assert.equal(row.chat.model, 'claude-sonnet-4-6');
    assert.deepEqual(row.chat.teamMembers, [{ name: 'Reviewer' }]);
    assert.equal(row.name, 'Big chat');
  });
});
