// Chat dictation: the composer's microphone. A PowerShell recogniser runs while the window records; its text is
// collected here and read by the window. Routes: POST /voice/dictate/start and /stop, GET /voice/dictate.
// `spawn`, `readLines` and `emit` are injected so the routes can be tested with a fake process.

const MAX_QUEUE = 8000;
const MAX_STDERR = 2000;
const STOP_AFTER_MS = 180_000;
const NO_RECOGNIZER =
  'Windows speech recognition is not installed. Add an English speech pack in Windows Settings > Time & language > Speech.';
const STOPPED = 'Dictation stopped. Check that a microphone is connected and allowed for desktop apps.';

export function createChatDictation({ spawn, readLines, emit, script }) {
  let dictator = null;
  let queue = '';
  let error = null;
  let ready = false;
  let timer = null;

  function start() {
    if (!dictator) {
      queue = '';
      error = null;
      ready = false;
      const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      dictator = proc;
      readLines(proc.stdout, (line) => {
        if (line === 'READY') ready = true;
        if (line.startsWith('TRANSCRIPT:'))
          queue = `${queue} ${Buffer.from(line.slice(11), 'base64').toString('utf8').trim()}`.trim().slice(-MAX_QUEUE);
        if (line === 'READY' || line.startsWith('TRANSCRIPT:')) emit('voice.dictation.available', {});
      });
      let stderr = '';
      proc.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-MAX_STDERR);
      });
      proc.on('exit', (code) => {
        if (dictator === proc) {
          dictator = null;
          ready = false;
        }
        if (code && !proc.stoppedByUser) error = /recognizer/i.test(stderr) ? NO_RECOGNIZER : STOPPED;
        emit('voice.dictation.available', {});
      });
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (dictator === proc) {
          proc.stoppedByUser = true;
          proc.kill();
        }
      }, STOP_AFTER_MS);
      timer.unref?.();
    }
    return { listening: true, ready };
  }

  function stop() {
    if (dictator) {
      dictator.stoppedByUser = true;
      dictator.kill();
      dictator = null;
    }
    clearTimeout(timer);
    const text = queue;
    queue = '';
    return { listening: false, text };
  }

  function read() {
    const text = queue;
    queue = '';
    const failure = error;
    error = null;
    return { listening: Boolean(dictator), ready, text, error: failure };
  }

  // Returns { status, data }, or null when the path is not a dictation route.
  function handle(method, pathname) {
    if (method === 'POST' && pathname === '/voice/dictate/start') return { status: 200, data: start() };
    if (method === 'POST' && pathname === '/voice/dictate/stop') return { status: 200, data: stop() };
    if (method === 'GET' && pathname === '/voice/dictate') return { status: 200, data: read() };
    return null;
  }

  // Called when the companion exits, so no recogniser is left running.
  function kill() {
    try {
      dictator?.kill();
    } catch {}
  }

  return { handle, kill };
}
