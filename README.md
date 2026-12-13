# Intelli-Link Desktop

A local-first Windows desktop workspace that unifies your AI coding agents—including Codex, Claude Code, OpenCode, Antigravity, and more—in a single private interface. Everything runs directly on your machine through your existing local runtimes and accounts.

- **Multi-pane split workspace**: chat, live workspace changes and unified diffs, file/PDF reader, and persistent in-app browser views side by side.
- **Background runs & teams**: launch isolated agent runs across project folders and Git worktrees, steer or fork sessions across providers, and schedule recurring tasks.
- **Unified sessions & accounts**: search and resume sessions across providers, monitor live usage limits and quotas, and manage tools, skills, and shared agent instructions.
- **Voice & native controls**: local voice dictation, command palette, customizable themes (Graphite, Chalk, Ink, Kryptonite), and Windows system tray integration.

Built with an **Electron** desktop shell (with **Tauri 2** kept as an optional fallback), a vanilla JavaScript UI, and a local Node **companion** service.

## Run it

Requires Node.js LTS (Electron bundles its own Node runtime for the companion service).

```powershell
npm install
npm run dev           # run the Electron app in development
npm run pack          # build unpacked Windows app (dist-electron/win-unpacked/)
npm run build         # build Windows NSIS installer (dist-electron/Intelli-Link Setup <version>.exe)
npm test              # unit tests (companion/, src/, electron/)
npm run test:electron # Electron shell unit tests
npm run lint          # Biome
```

### Optional Tauri 2 fallback

Tauri 2 remains intact in `src-tauri/` via `src/host-bridge.js` (requires Rust and Visual Studio C++ build tools):

```powershell
npm run dev:tauri     # run the Tauri 2 app in development
npm run build:tauri   # build Windows .msi installer in src-tauri/target/release/bundle/msi/
```

## Screenshots

### Agent connections, chat and workspace

![Split view with Agent connections, Chat, and Workspace diff](docs/screenshots/agent-connections-chat-workspace.png)

### Agent runs and sessions

![Split view with Agent runs and multi-provider Sessions](docs/screenshots/agent-runs-sessions.png)

### Agent account settings

![Agent settings showing connected accounts and their usage limits](docs/screenshots/agent-account-settings.png)

## Layout

| Folder | What it holds |
| --- | --- |
| `electron/` | The default Electron shell (preload bridge, companion host, embedded browser views, tray) |
| `build/` | Windows application and tray icons for Electron packaging |
| `src/` | The UI (static files served by Electron or Tauri via `src/host-bridge.js`) |
| `companion/` | The local Node service: chat, accounts, runs, schedules, voice |
| `src-tauri/` | Optional Tauri 2 (Rust) fallback shell, config and capabilities |
| `checks/`, `tools/` | Regression checks and dev utilities |
| `docs/` | Plans, progress log and audit |

## Contributors

- [A640k-glitch](https://github.com/A640k-glitch): owner and maintainer.
- [Claude](https://claude.com/claude-code) (Anthropic): used as an AI coding assistant on this project, for example to:
  - refactor large files into smaller modules with tests
  - add features and fix bugs in the UI and the companion service
  - review code and audit security
  - write documentation
