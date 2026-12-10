import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  attachOpenCodeBrain,
  claudeInstructionArgs,
  OPENCODE_ENTRY_KEY,
  writeInstructionsFile,
} from './brain-delivery.mjs';

test('the instructions file holds the text and older files are removed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brain-'));
  try {
    const first = await writeInstructionsFile(dir, 'one');
    assert.equal(await readFile(first, 'utf8'), 'one');
    await writeFile(join(dir, 'notes.txt'), 'keep');
    const second = await writeInstructionsFile(dir, 'two');
    assert.notEqual(first, second);
    assert.deepEqual((await readdir(dir)).sort(), [second.split(/[\\/]/).at(-1), 'notes.txt'].sort());
    assert.equal(await writeInstructionsFile(dir, 'two'), second);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Claude gets the file as an appended system prompt, or nothing without one', () => {
  assert.deepEqual(claudeInstructionArgs('C:/x/brain.md'), ['--append-system-prompt-file', 'C:/x/brain.md']);
  assert.deepEqual(claudeInstructionArgs(null), []);
});

test('an OpenCode session receives the instructions once per text', async () => {
  const calls = [];
  const put = async (key, value) => calls.push([key, value]);
  const delivered = new Map();
  assert.equal(await attachOpenCodeBrain(put, 's1', 'rules', delivered), true);
  assert.equal(await attachOpenCodeBrain(put, 's1', 'rules', delivered), true);
  assert.deepEqual(calls, [[OPENCODE_ENTRY_KEY, 'rules']]);
  await attachOpenCodeBrain(put, 's1', 'new rules', delivered);
  assert.equal(calls.length, 2);
  assert.equal(await attachOpenCodeBrain(put, 's2', '  ', delivered), false);
});

test('a failed delivery is not remembered, so the next send tries again', async () => {
  const delivered = new Map();
  let fail = true;
  const put = async () => {
    if (fail) throw new Error('service busy');
  };
  await assert.rejects(attachOpenCodeBrain(put, 's1', 'rules', delivered), /service busy/);
  fail = false;
  assert.equal(await attachOpenCodeBrain(put, 's1', 'rules', delivered), true);
  assert.equal(delivered.size, 1);
});
