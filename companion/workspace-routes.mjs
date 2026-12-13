// Workspace routes: /pick-folder (Windows folder picker), /folder/verify, /teams and /activity. Kept apart from
// handleRoute so they can be tested with fakes.

import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createWorkspaceRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, bodyText) {
    const d = deps();
    const { CODEX_HOME, parseBody, startTeamChat } = d;
    if (method === 'POST' && pathname === '/pick-folder') {
      const input = parseBody(bodyText);
      const title =
        typeof input.title === 'string' ? input.title.replace(/['\r\n]/g, '').slice(0, 100) : 'Select project folder';
      const encodedTitle = Buffer.from(title, 'utf16le').toString('base64');
      const psCmd =
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $title=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
        encodedTitle +
        "')); Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = $title; $f.ShowNewFolderButton = $true; if($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){ [Console]::WriteLine($f.SelectedPath) }";
      const selected = await new Promise((resolvePromise) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-STA', '-Command', psCmd],
          { windowsHide: false, timeout: 120000 },
          (err, stdout, stderr) => {
            if (err)
              resolvePromise({
                error: `Could not open the Windows folder picker: ${String(stderr || err.message).trim()}`,
              });
            else resolvePromise({ ok: true, path: stdout?.trim() || null });
          },
        );
      });
      if (selected.error) return { status: 500, data: { error: selected.error } };
      return { status: 200, data: selected };
    }

    if (method === 'POST' && pathname === '/folder/verify') {
      const input = parseBody(bodyText);
      if (typeof input.path !== 'string' || !isAbsolute(input.path))
        return { status: 400, data: { error: 'Choose a folder in the project picker first.' } };
      let verifiedPath;
      try {
        verifiedPath = await realpath(input.path);
        const info = await stat(verifiedPath);
        if (!info.isDirectory()) throw new Error('The selected path is not a folder.');
        await access(verifiedPath, constants.R_OK | constants.W_OK);
      } catch (error) {
        return {
          status: 400,
          data: { error: `The selected folder is unavailable or cannot be used: ${error.message}` },
        };
      }
      d.rememberWorkspaceRoot?.(verifiedPath);
      return { status: 200, data: { path: verifiedPath, verified: true } };
    }

    if (method === 'POST' && pathname === '/teams') {
      return { status: 200, data: await startTeamChat(parseBody(bodyText)) };
    }
    if (method === 'POST' && pathname === '/teams/control') {
      return { status: 200, data: await d.controlRelayTeam(parseBody(bodyText)) };
    }

    if (method === 'GET' && pathname === '/activity') {
      let records = [];
      try {
        records = (await readFile(join(CODEX_HOME, 'intelli-link', 'activity.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
          .slice(-50)
          .map((line) => JSON.parse(line));
      } catch {}
      return { status: 200, data: { records } };
    }

    return null;
  }

  return { handle };
}
