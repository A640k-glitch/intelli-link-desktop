// Use the notices shipped with the pinned artifacts, never a network request
// or another application's license screen.
import { readdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = async (path) => (await readFile(new URL(path, root), 'utf8')).trim();
const voice = 'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex-resources/voice/';
const sections = [
  'Intelli-Link · Selected third-party notices',
  'CodeMirror and editor dependencies\n' + (await read('src/vendor/workspace-editor.LICENSES.txt')),
  'Three.js\n' + (await read('src/vendor/three/LICENSE')),
  'Marked\n' + (await read('node_modules/marked/LICENSE.md')),
  'PDF.js and OpenAI Codex · Apache License 2.0\n' + (await read('src/vendor/workspace-pdf/LICENSE')),
  'DOMPurify · Cure53 and contributors\n' +
    (await read('node_modules/dompurify/LICENSE')) +
    '\n\n' +
    (await read('node_modules/dompurify/LICENSE-MPL')),
  'Codex voice\n' + (await read(voice + 'NOTICE.md')),
];
for (const name of (await readdir(new URL(voice + 'licenses/', root))).sort()) {
  if (/\.(md|txt)$/i.test(name)) sections.push(name + '\n' + (await read(voice + 'licenses/' + name)));
}
sections.push(
  'The Windows installation includes Node.js notices in runtime/node and native voice notices and source details in runtime/codex/codex-resources/voice.',
);
const body = sections
  .join('\n\n────────────────────\n\n')
  .replace(/\r/g, '')
  .replace(/[ \t]+$/gm, '');
await writeFile(new URL('src/vendor/third-party-notices.txt', root), body + '\n');
