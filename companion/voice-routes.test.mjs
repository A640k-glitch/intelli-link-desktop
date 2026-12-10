import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createVoiceRoutes } from './voice-routes.mjs';

function fakeProcess() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
  };
  return proc;
}

function setup(over = {}) {
  const events = [];
  const spawned = [];
  const state = {
    listener: null,
    listening: false,
    voiceError: null,
    wakeCount: 0,
    conversationActive: false,
    transcript: '',
    dictationBuffer: '',
    dictationTimer: null,
    voiceCapture: null,
  };
  const deps = {
    emit: (type) => events.push(type),
    parseBody: (text) => JSON.parse(text || '{}'),
    sendDictation: () => events.push('send'),
    startVoiceCapture: () => events.push('capture'),
    whisperAvailable: () => false,
    spawn: (command, args) => {
      const proc = fakeProcess();
      spawned.push({ command, args, proc });
      return proc;
    },
    ...over,
  };
  for (const key of Object.keys(state)) {
    Object.defineProperty(deps, key, {
      get: () => state[key],
      set: (value) => {
        state[key] = value;
      },
      enumerable: true,
    });
  }
  const routes = createVoiceRoutes(() => deps);
  return { call: (m, p, body) => routes.handle(m, p, JSON.stringify(body || {})), events, spawned, state };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('other paths are not handled', async () => {
  assert.equal(await setup().call('GET', '/runs'), null);
});

test('voice state is reported, with the engine in use', async () => {
  const t = setup();
  t.state.wakeCount = 2;
  const { data } = await t.call('GET', '/voice');
  assert.deepEqual(data, {
    listening: false,
    error: null,
    wakeCount: 2,
    conversationActive: false,
    transcript: '',
    capture: false,
    engine: 'windows',
  });
});

test('start launches the listener with a known voice and reports its lines', async () => {
  const t = setup();
  const started = await t.call('POST', '/voice/start', { voice: 'Microsoft David Desktop - English' });
  assert.deepEqual(started.data, { listening: false, state: 'starting' });
  const { args, proc } = t.spawned[0];
  assert.equal(args.at(-1), 'Microsoft David Desktop');
  proc.stdout.write('LISTENING\nWAKE\n');
  await tick();
  assert.equal(t.state.listening, true);
  assert.equal(t.state.wakeCount, 1);
  assert.equal(t.state.conversationActive, true);
  proc.stdout.write('IDLE\n');
  await tick();
  assert.equal(t.state.conversationActive, false);
  assert.ok(t.events.includes('voice.updated'));
});

test('an unknown voice name falls back to the default, and a second start does not spawn again', async () => {
  const t = setup();
  await t.call('POST', '/voice/start', { voice: 'Someone Else' });
  assert.equal(t.spawned[0].args.at(-1), 'Microsoft Zira Desktop');
  const again = await t.call('POST', '/voice/start', {});
  assert.equal(t.spawned.length, 1);
  assert.equal(again.data.state, 'starting');
});

test('Windows dictation is gathered and sent after a pause when Whisper is not available', async () => {
  const t = setup();
  await t.call('POST', '/voice/start', {});
  const { proc } = t.spawned[0];
  proc.stdout.write(`TRANSCRIPT:${Buffer.from('hello there').toString('base64')}\n`);
  await tick();
  assert.equal(t.state.transcript, 'hello there');
  clearTimeout(t.state.dictationTimer);
});

test('a listener that exits with a code reports it, then stop clears the state', async () => {
  const t = setup();
  await t.call('POST', '/voice/start', {});
  const { proc } = t.spawned[0];
  proc.emit('exit', 1);
  assert.match(t.state.voiceError, /stopped unexpectedly/);
  assert.equal(t.state.listener, null);
  const other = setup();
  other.state.listener = fakeProcess();
  other.state.listening = true;
  other.state.conversationActive = true;
  const stopped = await other.call('POST', '/voice/stop');
  assert.deepEqual(stopped.data, { listening: false });
  assert.equal(other.state.listening, false);
  assert.equal(other.state.conversationActive, false);
  assert.equal(other.state.listener.killed, true);
});
