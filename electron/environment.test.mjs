import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildEnvironmentProbe, findStateDatabase, mapPlatform, parseNodeMajor } from './environment.mjs';

describe('mapPlatform', () => {
  it('maps Node platform names to Rust std::env::consts::OS values', () => {
    assert.equal(mapPlatform('win32'), 'windows');
    assert.equal(mapPlatform('darwin'), 'macos');
    assert.equal(mapPlatform('linux'), 'linux');
  });
});

describe('parseNodeMajor', () => {
  it('extracts major version from v-prefixed and bare semver strings', () => {
    assert.equal(parseNodeMajor('v22.14.0'), 22);
    assert.equal(parseNodeMajor('24.1.2'), 24);
    assert.equal(parseNodeMajor(''), null);
    assert.equal(parseNodeMajor(null), null);
  });
});

describe('findStateDatabase', () => {
  it('picks the highest-numbered state_<n>.sqlite file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'il-codex-state-'));
    try {
      writeFileSync(join(dir, 'state_2.sqlite'), '');
      writeFileSync(join(dir, 'state_11.sqlite'), '');
      writeFileSync(join(dir, 'state_9.sqlite'), '');
      writeFileSync(join(dir, 'state_bad.sqlite'), '');
      writeFileSync(join(dir, 'other.sqlite'), '');
      assert.equal(findStateDatabase(dir), join(dir, 'state_11.sqlite'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when directory does not exist or has no state sqlite files', () => {
    assert.equal(findStateDatabase(join(tmpdir(), 'definitely-missing-codex-dir-99999')), null);
  });
});

describe('buildEnvironmentProbe', () => {
  it('matches main.rs probe_environment payload shape with bundled Electron Node ready', () => {
    const result = buildEnvironmentProbe({
      platform: 'win32',
      nodeVersion: '22.16.0',
      nodePath: 'C:\\Program Files\\Intelli-Link\\electron.exe',
      codexPath: 'C:\\codex\\codex.exe',
      codexVersion: 'codex-cli 0.177.1',
      claudePath: null,
      claudeVersion: null,
      stateDb: 'C:\\Users\\demo\\.codex\\state_5.sqlite',
      companionStatus: {
        running: true,
        pid: 4242,
        error: null,
        log: ['Started companion'],
        node: 'C:\\Program Files\\Intelli-Link\\electron.exe',
        folder: 'C:\\app\\companion',
      },
    });

    assert.deepEqual(result, {
      platform: 'windows',
      folder: 'C:\\app\\companion',
      node: {
        ok: true,
        found: true,
        version: 'v22.16.0',
        path: 'C:\\Program Files\\Intelli-Link\\electron.exe',
        detail: 'Private runtime ready',
      },
      codex: {
        ok: true,
        found: true,
        version: 'codex-cli 0.177.1',
        path: 'C:\\codex\\codex.exe',
        detail: 'Official Codex app-server detected',
      },
      claude: {
        ok: false,
        found: false,
        version: null,
        path: null,
        detail: 'Install with npm install -g @anthropic-ai/claude-code',
      },
      state: {
        ok: true,
        path: 'C:\\Users\\demo\\.codex\\state_5.sqlite',
        detail: 'Local Codex session log found',
      },
      companion: {
        running: true,
        pid: 4242,
        error: null,
        log: ['Started companion'],
        node: 'C:\\Program Files\\Intelli-Link\\electron.exe',
      },
    });
  });

  it('marks codex ok false when binary found but version check failed', () => {
    const result = buildEnvironmentProbe({
      platform: 'win32',
      nodeVersion: 'v24.0.0',
      nodePath: 'C:\\electron.exe',
      codexPath: 'C:\\codex.exe',
      codexVersion: null,
      claudePath: 'C:\\claude.exe',
      claudeVersion: null,
      stateDb: null,
      companionStatus: { running: false, pid: null, error: null, log: [], node: null, folder: '' },
    });

    assert.equal(result.codex.ok, false);
    assert.equal(result.codex.found, true);
    assert.equal(result.claude.ok, true);
    assert.equal(result.claude.found, true);
    assert.equal(result.state.ok, false);
    assert.equal(result.state.detail, 'No state_*.sqlite in ~/.codex');
  });
});
