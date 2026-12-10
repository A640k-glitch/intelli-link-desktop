import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createChatDictation } from './chat-dictation.mjs';

function setup() {
  const spawned = [];
  const events = [];
  const lines = [];
  const dictation = createChatDictation({
    script: 'dictate.ps1',
    emit: (name) => events.push(name),
    readLines: (_stream, onLine) => lines.push(onLine),
    spawn: (command, args) => {
      const proc = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdout = {};
      proc.kill = () => {
        proc.killed = true;
      };
      spawned.push({ command, args, proc });
      return proc;
    },
  });
  const call = (method, path) => dictation.handle(method, path).data;
  return { dictation, call, spawned, events, line: (text) => lines.at(-1)(text) };
}
const base64 = (text) => Buffer.from(text).toString('base64');

test('only the three dictation routes are handled', () => {
  const { dictation } = setup();
  assert.equal(dictation.handle('GET', '/voice'), null);
  assert.equal(dictation.handle('GET', '/voice/dictate/start'), null);
});

test('start runs one recogniser with an argument array, and a second start reuses it', () => {
  const { call, spawned, dictation } = setup();
  assert.deepEqual(call('POST', '/voice/dictate/start'), { listening: true, ready: false });
  call('POST', '/voice/dictate/start');
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['-NoProfile', '-NonInteractive', '-File', 'dictate.ps1']);
  call('POST', '/voice/dictate/stop');
  dictation.kill();
});

test('READY and transcripts reach the window, which reads and clears the text', () => {
  const { call, line, events } = setup();
  call('POST', '/voice/dictate/start');
  line('READY');
  line(`TRANSCRIPT:${base64('hello')}`);
  line(`TRANSCRIPT:${base64('world')}`);
  assert.deepEqual(events, ['voice.dictation.available', 'voice.dictation.available', 'voice.dictation.available']);
  assert.deepEqual(call('GET', '/voice/dictate'), { listening: true, ready: true, text: 'hello world', error: null });
  assert.equal(call('GET', '/voice/dictate').text, '');
  call('POST', '/voice/dictate/stop');
});

test('stop kills the recogniser and returns what is left; a crash reports why once', () => {
  const { call, spawned, line } = setup();
  call('POST', '/voice/dictate/start');
  line(`TRANSCRIPT:${base64('left over')}`);
  assert.deepEqual(call('POST', '/voice/dictate/stop'), { listening: false, text: 'left over' });
  assert.equal(spawned[0].proc.killed, true);
  call('POST', '/voice/dictate/start');
  const crashed = spawned[1].proc;
  crashed.stderr.emit('data', 'No recognizer is installed');
  crashed.emit('exit', 1);
  assert.match(call('GET', '/voice/dictate').error, /speech recognition is not installed/);
  assert.equal(call('GET', '/voice/dictate').error, null);
});
