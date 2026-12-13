import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function mapPlatform(nodePlatform = process.platform) {
  if (nodePlatform === 'win32') return 'windows';
  if (nodePlatform === 'darwin') return 'macos';
  return nodePlatform;
}

export function parseNodeMajor(version) {
  if (typeof version !== 'string' || !version.trim()) return null;
  const cleaned = version.trim().replace(/^v/i, '');
  const major = Number.parseInt(cleaned.split('.')[0], 10);
  return Number.isFinite(major) ? major : null;
}

export function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || homedir() || '.';
}

export function findStateDatabase(codexDir = join(homeDir(), '.codex')) {
  let entries;
  try {
    entries = readdirSync(codexDir);
  } catch {
    return null;
  }
  let best = null;
  for (const name of entries) {
    if (!name.startsWith('state_') || !name.endsWith('.sqlite')) continue;
    const rawNumber = name.slice('state_'.length, -'.sqlite'.length);
    if (!/^\d+$/.test(rawNumber)) continue;
    const value = BigInt(rawNumber);
    if (!best || value > best.value) {
      best = { value, path: join(codexDir, name) };
    }
  }
  return best ? best.path : null;
}

async function findOnPath(name) {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [name], {
      windowsHide: true,
      timeout: 5000,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

export async function versionOf(program) {
  if (!program) return null;
  try {
    const ext = extname(program).toLowerCase();
    const isBatch = process.platform === 'win32' && (ext === '.cmd' || ext === '.bat');
    const { stdout } = isBatch
      ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', `"${program}" --version`], {
          windowsHide: true,
          timeout: 8000,
        })
      : await execFileAsync(program, ['--version'], {
          windowsHide: true,
          timeout: 8000,
        });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export async function findCodex({ resourcesPath = null, appRoot = null } = {}) {
  const exeDir = dirname(process.execPath);
  const bundledCandidates = [
    join(exeDir, 'runtime', 'codex', 'bin', 'codex.exe'),
    ...(resourcesPath ? [join(resourcesPath, 'runtime', 'codex', 'bin', 'codex.exe')] : []),
    ...(appRoot
      ? [
          join(
            appRoot,
            'node_modules',
            '@openai',
            'codex-win32-x64',
            'vendor',
            'x86_64-pc-windows-msvc',
            'codex',
            'codex.exe',
          ),
        ]
      : []),
  ];
  for (const candidate of bundledCandidates) {
    if (isFile(candidate)) return candidate;
  }
  if (process.env.FACTORY_CODEX_PATH && existsSync(process.env.FACTORY_CODEX_PATH)) {
    return process.env.FACTORY_CODEX_PATH;
  }
  const onPath = await findOnPath('codex');
  if (onPath) return onPath;
  const home = homeDir();
  const candidates = [
    join(home, '.codex', '.sandbox-bin', 'codex.exe'),
    join(home, '.codex', 'bin', 'codex.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'codex', 'codex.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'codex.exe'),
    join(home, 'AppData', 'Roaming', 'npm', 'codex.cmd'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export async function findClaude() {
  for (const key of ['INTELLI_LINK_CLAUDE', 'CLAUDE_PATH', 'CLAUDE_CODE_PATH']) {
    const value = process.env[key];
    if (value && existsSync(value)) return value;
  }
  const onPath = await findOnPath('claude');
  if (onPath) return onPath;
  const home = homeDir();
  const candidates = [
    join(
      home,
      '.codex',
      'intelli-link',
      'runtime',
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'bin',
      'claude.exe',
    ),
    join(home, '.claude', 'local', 'claude.exe'),
    join(home, '.local', 'bin', 'claude.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'claude', 'claude.exe'),
    join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function buildEnvironmentProbe({
  platform = process.platform,
  nodeVersion = process.versions.node,
  nodePath = process.execPath,
  codexPath = null,
  codexVersion = null,
  claudePath = null,
  claudeVersion = null,
  stateDb = null,
  companionStatus = {},
} = {}) {
  const formattedNodeVersion = nodeVersion ? (nodeVersion.startsWith('v') ? nodeVersion : `v${nodeVersion}`) : null;
  const nodeMajor = parseNodeMajor(formattedNodeVersion);
  const nodeFound = Boolean(nodePath && formattedNodeVersion);
  const nodeOk = nodeFound && nodeMajor !== null && nodeMajor >= 22;

  return {
    platform: mapPlatform(platform),
    folder: companionStatus?.folder ?? null,
    node: {
      ok: nodeOk,
      found: nodeFound,
      version: formattedNodeVersion,
      path: nodePath ?? null,
      detail: nodeOk ? 'Private runtime ready' : 'Node 22+ is missing',
    },
    codex: {
      ok: Boolean(codexPath && codexVersion),
      found: Boolean(codexPath),
      version: codexVersion ?? null,
      path: codexPath ?? null,
      detail: codexPath ? 'Official Codex app-server detected' : 'Install with npm install -g @openai/codex',
    },
    claude: {
      ok: Boolean(claudePath),
      found: Boolean(claudePath),
      version: claudeVersion ?? null,
      path: claudePath ?? null,
      detail: claudePath ? 'Claude Code CLI detected' : 'Install with npm install -g @anthropic-ai/claude-code',
    },
    state: {
      ok: Boolean(stateDb),
      path: stateDb ?? null,
      detail: stateDb ? 'Local Codex session log found' : 'No state_*.sqlite in ~/.codex',
    },
    companion: {
      running: Boolean(companionStatus?.running),
      pid: companionStatus?.pid ?? null,
      error: companionStatus?.error ?? null,
      log: companionStatus?.log ?? null,
      node: companionStatus?.node ?? null,
    },
  };
}
