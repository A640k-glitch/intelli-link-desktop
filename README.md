# Intelli-Link Desktop

A Windows desktop workspace for running AI coding agents in one place. Chat with Claude, ChatGPT / Codex and OpenCode, watch background agent runs, manage tools and skills, schedule work and talk to your agents by voice. Everything runs locally and privately on your machine.

Built with a **Tauri** (Rust) shell, a vanilla JavaScript UI and a local Node **companion** service that talks to the agent runtimes.

## Run it

Requires Node.js LTS, Rust and the Visual Studio C++ build tools.

```powershell
npm install
npm run dev      # run the app in development
npm test         # unit tests
npm run lint     # Biome
```

`npm run build` produces the Windows `.msi` installer in `src-tauri/target/release/bundle/msi/`.

## Screenshots

### Agent connections

![Agent connections showing Codex, Claude Code and OpenCode connected to Intelli-Link](docs/screenshots/agent-connections.png)

### Agent account settings

![Agent settings showing connected accounts and their usage limits](docs/screenshots/agent-account-settings.png)

### Workspace code review

![A chat beside the Workspace changes list and unified code diff](docs/screenshots/workspace-code-review.png)

## Layout

| Folder | What it holds |
| --- | --- |
| `src/` | The UI (static files served by Tauri) |
| `companion/` | The local Node service: chat, accounts, runs, schedules, voice |
| `src-tauri/` | The Rust shell, config and capabilities |
| `checks/`, `tools/` | Regression checks and dev utilities |
| `docs/` | Plans, progress log and audit |

## Contributors

- [A640k-glitch](https://github.com/A640k-glitch): owner and maintainer.
- [Claude](https://claude.com/claude-code) (Anthropic): used as an AI coding assistant on this project, for example to:
  - refactor large files into smaller modules with tests
  - add features and fix bugs in the UI and the companion service
  - review code and audit security
  - write documentation
