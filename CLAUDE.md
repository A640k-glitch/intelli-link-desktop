# Intelli-Link Desktop

Windows desktop app (Tauri shell, vanilla JS UI, local Node "companion" service).

@AGENTS.md

## Commands (run before calling work done)

- `npm test` runs all unit tests (`node --test companion/ src/`), ~10 s.
- Syntax sweep: `node --check <file>` over `src/`, `companion/`, `tools/`, `checks/` (CI does this).
- `npm run lint` runs Biome on files under the lint gate (see `biome.json`).
- `npm run layout:check` needs the preview server first: `node tools/serve.mjs` (serves `src/` on :8899 and a fixture companion on :4174). ~4 min. Do not run it per edit.
- Never run `npm run build` or `tauri build`; the 1.0.0 MSI stays the latest build unless the owner says otherwise.

## Layout

- `src/`: UI (static files served by Tauri). `app.js` and `v2.css` are large legacy files; add new code in new modules, don't grow them.
- `companion/`: local Node service (`companion.mjs` is the oversized entry; state, terminal, agent runs live beside it).
- `src-tauri/`: Rust shell, `tauri.conf.json`, capabilities.
- `checks/`: Playwright-based regression scripts and layout baselines. `tools/`: dev utilities. `docs/`: plans, `production-progress.md`, audit.

## Working rules

- Follow `docs/production-progress.md`: one numbered step at a time; record evidence there only when a check really passed.
- Tests beside source (`x.mjs` + `x.test.mjs`); test first for behavior changes. Refactors keep behavior identical and stay green at every commit.
- New or split files must pass `npm run lint`. Legacy files are exempt via the `!` entries in `biome.json` (`app.js`, `companion.mjs`, `agent-runs.js`, `checks/chat-regressions.mjs`, `src/pane-dock.js`, `src/terminal-view.js`, `tools/serve.mjs`); do not mass-reformat them, and remove the entry when a file is split or cleaned.
- Run `npm run lint` after committing, not before: it only sees committed changes.
- Treat the companion service as an attack surface: localhost only, token required, validate every request body and path.
- No new dependency without a stated reason; pin exact versions.
- Commits: small, one concern each, ending with the Co-Authored-By trailer given in the session. Never push.
- Known state: the layout gate is red against stale baselines from earlier uncommitted UI work (see `docs/audit.md`); don't "fix" it by regenerating baselines without the owner's visual review.
