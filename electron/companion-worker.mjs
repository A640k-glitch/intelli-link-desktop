import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';

// Electron's utilityProcess configures stdio[0] as 'ignore' and marks
// process.stdin non-configurable + already at EOF. Bridge parentPort messages
// into a fresh PassThrough stream and redirect readline.createInterface and
// process.stdin end/close listeners to it so companion.mjs runs unmodified.
const stdinBridge = new PassThrough();
const rawStdin = process.stdin;

const originalCreateInterface = readline.createInterface.bind(readline);
readline.createInterface = function createInterfacePatched(options, ...rest) {
  if (options && typeof options === 'object' && options.input === rawStdin) {
    return originalCreateInterface({ ...options, input: stdinBridge }, ...rest);
  }
  return originalCreateInterface(options, ...rest);
};

if (rawStdin && typeof rawStdin.on === 'function') {
  const originalOn = rawStdin.on.bind(rawStdin);
  rawStdin.on = function onPatched(event, listener) {
    if (event === 'end' || event === 'close') {
      stdinBridge.on(event, listener);
      return rawStdin;
    }
    return originalOn(event, listener);
  };
}

const parentPort = process.parentPort;
if (parentPort) {
  parentPort.on('message', (event) => {
    const data = event?.data ?? event;
    if (data?.type === 'stdin' && typeof data.line === 'string') {
      stdinBridge.write(data.line);
    } else if (data?.type === 'shutdown') {
      stdinBridge.end();
    }
  });
  parentPort.start?.();
}

const scriptPath = process.env.INTELLI_LINK_COMPANION_SCRIPT;
if (!scriptPath) {
  process.stderr.write('Missing INTELLI_LINK_COMPANION_SCRIPT environment variable.\n');
  process.exit(1);
}

try {
  await import(pathToFileURL(scriptPath).href);
} catch (error) {
  process.stderr.write(`Companion worker failed to load: ${error?.stack || error?.message || String(error)}\n`);
  process.exit(1);
}
