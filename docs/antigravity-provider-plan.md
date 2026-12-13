# Antigravity Provider Integration Plan

12 December 2026

## Goal

Add **Google Antigravity (`agy`)** as a fourth first-class provider alongside ChatGPT / Codex, Claude Code, and OpenCode so users can sign in with their Antigravity subscription, browse their live Antigravity model catalog, chat with session resume and streaming output, fork to/from Antigravity, and launch standalone agent runs.

## Verified CLI Interface (`agy` v1.5.16)

- **Binary discovery**: `agy` on `PATH`, plus standard install locations (`%USERPROFILE%\.gemini\bin\agy.exe` on Windows, `~/.gemini/bin/agy` on macOS/Linux).
- **Version**: `agy --version` (prints e.g. `1.5.16`).
- **Live catalog & auth probe**: `agy models` prints tab-separated `<model-id>\t<display-name>` lines when the user is signed in to an Antigravity subscription (e.g. `gemini-4-neon-high\tGemini 4 Neon (High)`, `claude-opus-5-5-high\tClaude Opus 5.5 (High)`). When not signed in, it exits non-zero or returns an auth prompt.
- **Model namespacing**: Prefix every Antigravity model ID with `antigravity/` inside Intelli-Link (e.g. `antigravity/gemini-4-neon-medium`, `antigravity/claude-opus-5-5-high`) so `providerForModel()` never collides with Claude Code or Codex model IDs. Strip `antigravity/` when passing `--model` to `agy`.
- **Non-interactive streaming turn**:
  `agy --output-format stream-json --model <rawModel> [--effort <level>] [--mode <mode> | --dangerously-skip-permissions] [--resume <conversationId>] -p <prompt>`
  - Emits NDJSON lines:
    - `{"event":"init","conversation_id":"<uuid>","init":{...}}`
    - `{"event":"step_update","step_update":{"conversation_id":"...","state":"ACTIVE|DONE","step_type":"agent_response|...","text_delta":"...","usage":{...}}}`
    - `{"event":"result","result":{"conversation_id":"...","status":"SUCCESS|...","response":"...","usage":{...}}}`
- **Sign-in flow**: `POST /antigravity/login` launches `agy` in an interactive terminal window (same pattern as Claude subscription login) so the user completes Google / Antigravity sign-in in their browser and returns to Intelli-Link, where Refresh / `GET /antigravity/status?refresh=true` picks up the subscription and live models.
- **Permission modes**:
  - `ask` -> default (`request-review`)
  - `auto` -> `--mode accept-edits`
  - `full` -> `--dangerously-skip-permissions`
- **Cancellation**: Register the spawned `agy` child process with the existing cancellation handle map so Stop interrupts only the owned turn.

## Architecture & Vertical Slices

1. **`companion/antigravity.mjs` + `companion/antigravity.test.mjs` (TDD)**
   - `parseAntigravityModels(stdout)`: parses tab-separated `agy models` output into normalized `antigravity/<id>` catalog entries with provider `'antigravity'`, display name, and supported effort levels.
   - `antigravityArgs({ prompt, model, sessionId, effort, permissionMode })`: builds exact `agy` CLI args safely without shell interpolation.
   - `parseAntigravityEvent(line)`: parses NDJSON `init`, `step_update`, and `result` lines into `{ conversationId, delta, response, usage, error, done }`.
   - `createAntigravityRoutes(...)`: handles `GET /antigravity/status`, `POST /antigravity/login`, and `POST /antigravity/config`.
2. **Companion wiring (`companion/companion.mjs`, `companion/runs-routes.mjs`, `companion/chat-routes.mjs`)**
   - Discover `agy` (`PATH` + `~/.gemini/bin/agy[.exe]`), expose `antigravity` in `providerSummary()` and `modelsForProvider('antigravity')`.
   - Map `antigravity/*` in `providerForModel()`.
   - Implement `sendAntigravityChat()` using `spawn(agyPath, antigravityArgs(...))` with streaming `text_delta`, `conversation_id` persistence for `--resume`, live `usage` updates, and `turn-control` cancellation.
   - Support Antigravity in standalone Agent runs and `/chat/fork`.
3. **Frontend wiring (`src/index.html`, `src/agent-cards.js`, `src/chat-start.js`, `src/app.js`, `src/agent-runs.js`, `src/design.css`)**
   - Add `#i-brand-antigravity` SVG symbol and provider logo/tag/label (`Antigravity`).
   - Add Antigravity card to Agent connections (`Sign in` / `Check account` / `Configure`) and wire `antigravity-login` & `antigravity-refresh` actions.
   - Include `antigravity` in Home, Chat start cards, Fork dialog, and Agent runs provider/model pickers.
4. **Verification**
   - Unit tests for `companion/antigravity.test.mjs`, `src/agent-cards.test.mjs`, `src/chat-start.test.mjs`, and `companion/chat-routes.test.mjs`.
   - Live preview verification showing Antigravity connected with live subscription models and working in Agent connections, Home, Chat, and Fork.
