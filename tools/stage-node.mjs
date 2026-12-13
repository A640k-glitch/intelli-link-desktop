import './vendor-notices.mjs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const folder = new URL('../src-tauri/target/bundled-node/', import.meta.url);
await mkdir(folder, { recursive: true });
await copyFile(process.execPath, new URL('node.exe', folder));
const license = new URL('LICENSE-' + process.version + '.txt', folder);
try {
  await readFile(license);
} catch {
  const response = await fetch('https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE');
  if (!response.ok) throw Error('Could not load the license for Node.js ' + process.version);
  await writeFile(license, await response.text());
}
