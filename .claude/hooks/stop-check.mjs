// Stop hook: when source files changed, run the unit tests; failing tests block the stop (exit 2)
// and stderr goes back to Claude so it keeps working. Read-only apart from running tests.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}
if (input.stop_hook_active) process.exit(0); // avoid loops; Claude Code also caps repeated blocks

const git = spawnSync('git', ['status', '--porcelain', '--', 'src', 'companion', 'tools', 'checks', 'package.json'], {
  encoding: 'utf8',
});
if (git.status !== 0 || git.stdout.trim() === '') process.exit(0); // nothing relevant changed

const tests = spawnSync('npm', ['test', '--silent'], { encoding: 'utf8', shell: true, timeout: 120_000 });
if (tests.status === 0) process.exit(0);

const tail = `${tests.stdout}\n${tests.stderr}`.trim().split('\n').slice(-40).join('\n');
process.stderr.write(`npm test failed (exit ${tests.status}). Fix before finishing:\n${tail}\n`);
process.exit(2);
