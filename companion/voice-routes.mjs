// Voice routes: /voice (state), /voice/start (the Windows wake-word listener) and /voice/stop. The listener's state
// is shared with the dictation and capture code that stays in companion.mjs, so it comes in as getters and setters
// on deps(). Kept apart from handleRoute.

import { dirname, join } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createVoiceRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, bodyText) {
    const d = deps();
    const { emit, parseBody, sendDictation, spawn, startVoiceCapture, whisperAvailable } = d;
    if (method === 'GET' && pathname === '/voice') {
      return {
        status: 200,
        data: {
          listening: d.listening,
          error: d.voiceError,
          wakeCount: d.wakeCount,
          conversationActive: d.conversationActive,
          transcript: d.transcript,
          capture: Boolean(d.voiceCapture),
          engine: whisperAvailable() ? 'whisper' : 'windows',
        },
      };
    }

    if (method === 'POST' && pathname === '/voice/start') {
      if (d.listener)
        return { status: 200, data: { listening: d.listening, state: d.listening ? 'listening' : 'starting' } };
      d.voiceError = null;
      const body = parseBody(bodyText);
      // The window offers browser voice names; the d.listener knows only the
      // Windows desktop voices, so anything else uses the default voice.
      const voices = ['Microsoft Zira Desktop', 'Microsoft David Desktop', 'Microsoft Mark'];
      const voice =
        voices.find((name) => String(body.voice || '').startsWith(name.replace(' Desktop', ''))) || voices[0];
      d.listener = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-File', join(ROOT, 'wake-listener.ps1'), '-Voice', voice],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      readline.createInterface({ input: d.listener.stdout }).on('line', (line) => {
        if (line === 'LISTENING') d.listening = true;
        if (line === 'WAKE') {
          d.wakeCount += 1;
          d.conversationActive = true;
          d.transcript = '';
          d.dictationBuffer = '';
          // Whisper capture is optional; without it, Windows dictation from the
          // wake d.listener carries the request.
          if (whisperAvailable()) setTimeout(startVoiceCapture, 1200);
        }
        if (line.startsWith('TRANSCRIPT:') && !d.voiceCapture && !whisperAvailable()) {
          const text = Buffer.from(line.slice(11), 'base64').toString('utf8').trim();
          if (text) {
            d.dictationBuffer = `${d.dictationBuffer} ${text}`.trim().slice(-4000);
            d.transcript = d.dictationBuffer;
            clearTimeout(d.dictationTimer);
            d.dictationTimer = setTimeout(sendDictation, 1600);
          }
        }
        if (line === 'IDLE' && !d.voiceCapture) {
          if (d.dictationBuffer) sendDictation();
          d.conversationActive = false;
        }
        emit('voice.updated', {});
      });
      d.listener.stderr.on('data', () => {
        d.voiceError = 'Windows speech recognition could not start. Check microphone and speech permissions.';
        emit('voice.updated', {});
      });
      d.listener.on('error', () => {
        d.voiceError = 'Unable to launch Windows speech recognition.';
        d.listening = false;
        d.listener = null;
        emit('voice.updated', {});
      });
      d.listener.on('exit', (code) => {
        if (code && d.voiceError === null)
          d.voiceError = 'Wake d.listener stopped unexpectedly. Restart it from Voice.';
        d.listening = false;
        d.listener = null;
        emit('voice.updated', {});
      });
      return { status: 200, data: { listening: false, state: 'starting' } };
    }

    if (method === 'POST' && pathname === '/voice/stop') {
      if (d.listener) d.listener.kill();
      if (d.voiceCapture) d.voiceCapture.kill();
      d.listening = false;
      d.conversationActive = false;
      return { status: 200, data: { listening: false } };
    }

    return null;
  }

  return { handle };
}
