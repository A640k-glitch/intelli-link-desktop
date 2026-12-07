import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const roots = [
  path.join(os.homedir(), '.codex', 'sessions'),
  path.join(os.homedir(), '.codex', 'archived_sessions'),
];
const files = [];
function walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.jsonl')) files.push(full);
  }
}
roots.forEach(walk);
files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
let found = 0;
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const index = text.indexOf('"token_count"');
  if (index < 0) continue;
  console.log('FILE', file);
  console.log(text.slice(Math.max(0, index - 250), index + 1600));
  console.log('---');
  if (++found >= 3) break;
}
console.log('scanned', files.length, 'found', found);
