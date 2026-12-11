// The script of the workspace simulation: a made-up run that asks, plans,
// edits three files, tests and lands for review. Data only; the drawing lives
// in workspace-sim.js.

export const STEPS = [
  { id: 'ask', label: 'Ask' },
  { id: 'plan', label: 'Plan' },
  { id: 'edit', label: 'Edit' },
  { id: 'test', label: 'Test' },
  { id: 'review', label: 'Review' },
];

export const PROMPT = 'Add retries to the upload client';

export const PLAN = ['Wrap the upload in a small retry helper', 'Cover a failed first attempt with a test'];

// Each line: [mark, text], where mark is ' ' (context), '+' or '-'.
export const SIM_FILES = [
  {
    name: 'upload-client.js',
    state: 'M',
    lines: [
      [' ', "import { post } from './http.js';"],
      ['+', "import { retry } from './retry.js';"],
      [' ', ''],
      [' ', 'export function upload(file) {'],
      ['-', '  return post(url, file);'],
      ['+', '  return retry(() => post(url, file), 3);'],
      [' ', '}'],
    ],
  },
  {
    name: 'retry.js',
    state: 'A',
    lines: [
      ['+', 'export async function retry(task, times) {'],
      ['+', '  for (let n = 1; ; n++) {'],
      ['+', '    try { return await task(); }'],
      ['+', '    catch (error) { if (n >= times) throw error; }'],
      ['+', '  }'],
      ['+', '}'],
    ],
  },
  {
    name: 'upload-client.test.js',
    state: 'M',
    lines: [
      [' ', "test('uploads a file', async () => { … });"],
      ['+', "test('retries a failed upload', async () => {"],
      ['+', '  failOnce(post);'],
      ['+', '  assert.ok(await upload(file));'],
      ['+', '});'],
    ],
  },
];

// One frame per tick. `lines` counts plan lines shown, `files` files edited,
// `test` the terminal state.
export const FRAMES = [
  { step: 'ask', sent: false, lines: 0, files: 0, test: '' },
  { step: 'ask', sent: true, lines: 0, files: 0, test: '' },
  { step: 'plan', sent: true, lines: 1, files: 0, test: '' },
  { step: 'plan', sent: true, lines: 2, files: 0, test: '' },
  { step: 'edit', sent: true, lines: 2, files: 1, test: '' },
  { step: 'edit', sent: true, lines: 2, files: 2, test: '' },
  { step: 'edit', sent: true, lines: 2, files: 3, test: '' },
  { step: 'test', sent: true, lines: 2, files: 3, test: 'running' },
  { step: 'test', sent: true, lines: 2, files: 3, test: 'passed' },
  { step: 'review', sent: true, lines: 2, files: 3, test: 'passed' },
];

export function firstFrameOf(stepId) {
  return Math.max(
    0,
    FRAMES.findIndex((frame) => frame.step === stepId),
  );
}

export function nextFrame(index) {
  return (index + 1) % FRAMES.length;
}

// A file's mock lines as a unified patch, for the change dots.
export function patchOf(file) {
  const before = file.lines.filter(([mark]) => mark !== '+').length;
  const after = file.lines.filter(([mark]) => mark !== '-').length;
  const body = file.lines.map(([mark, text]) => `${mark}${text}`);
  return [`@@ -1,${before} +1,${after} @@`, ...body].join('\n');
}
