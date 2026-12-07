import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// Prefer per-user Windows DPAPI. Some service contexts have no loaded user
// profile; machine DPAPI then keeps the file encrypted, with access governed by
// the file's Windows permissions. Other platforms keep an owner-only plain file.
const PREFIX = 'dpapi:v1:';
const MACHINE_PREFIX = 'dpapi:machine:v1:';
const windows = process.platform === 'win32';

function dpapi(operation, input, scope = 'CurrentUser') {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$text = [Console]::In.ReadToEnd()
$scope = [Security.Cryptography.DataProtectionScope]::${scope}
if ('${operation}' -eq 'protect') {
  $bytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($text), $null, $scope)
  [Console]::Out.Write([Convert]::ToBase64String($bytes))
} else {
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($text.Trim()), $null, $scope)
  [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))
}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 15000, maxBuffer: 1 << 20 }, (error, stdout) => {
        if (error) reject(new Error('Windows could not unlock the saved credential.'));
        else resolve(stdout);
      });
    child.stdin.end(input);
  });
}

export async function writeSecret(path, value) {
  await mkdir(dirname(path), { recursive: true });
  let content = value;
  if (windows) {
    try {
      content = PREFIX + await dpapi('protect', value);
    } catch {
      content = MACHINE_PREFIX + await dpapi('protect', value, 'LocalMachine');
    }
  }
  await writeFile(path, `${content}\n`, { encoding: 'utf8', mode: 0o600 });
  if (!windows) await chmod(path, 0o600);
}

export async function readSecret(path) {
  let stored;
  try { stored = (await readFile(path, 'utf8')).trim(); } catch { return null; }
  if (!stored) return null;
  if (stored.startsWith(PREFIX)) return (await dpapi('unprotect', stored.slice(PREFIX.length))).trim() || null;
  if (stored.startsWith(MACHINE_PREFIX)) return (await dpapi('unprotect', stored.slice(MACHINE_PREFIX.length), 'LocalMachine')).trim() || null;
  // Sealing an older plain-text file is best effort; the credential still works if it fails.
  if (windows) await writeSecret(path, stored).catch(() => {});
  return stored;
}
