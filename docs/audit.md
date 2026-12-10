# Audit (Claude Code, 2026-12-10)

Method: three read-only subagents (structure of `companion.mjs`, structure of `app.js`/CSS, security) plus the preflight checks. Findings are from reading code, not from running exploits. Baseline: commit `b57e52f`.

## Preflight state

| Check | Result |
| --- | --- |
| `npm test` | 272/272 pass |
| `node --check` sweep | clean |
| `npm run layout:check` | **red**: 1601 of 1760 states differ 1-6% from committed baselines. Clean `ba7a923` passes. Cause: earlier UI work (`v2.css`, `index.html`, ...) was never re-baselined. Needs the owner's visual review, then `--update`. |
| `npm run lint` (Biome, files changed since baseline) | clean |
| Repo-wide Biome, for scale | 117 errors, 320 warnings, 349 infos in the legacy code; not gated |

## Security findings (no critical or high)

| ID | Severity | Where | Issue | Fix |
| --- | --- | --- | --- | --- |
| S1 | Medium | `src/agent-runs.js:622` + CSP `style-src 'unsafe-inline'` | Agent answer rendered with default DOMPurify keeps `style`, `form`, `input`, `button`; a prompt-injected run can draw a fake full-window dialog (UI redress). Scripts, form posts and beacons are blocked by the CSP. | Use the allowlist already used at `app.js:4486`, or forbid `style` and form tags. |
| S2 | Low | `companion/agent-runs.js:68-76`, `agent-runs.mjs:309,331` | Worker answers are fed to the Reviewer through `teamInput`, which turns `Attached file: "C:\...png"` lines into local image uploads. | Parse attachments only from user-typed text. |
| S3 | Low (dev flag only) | `companion/request-gate.mjs:7-18,39`, `companion.mjs:4383` | With `INTELLI_LINK_DEV_PAIRING=1`, any localhost origin can read the session token. | Answer `/pair-token` only for the exact preview origin. |
| S4 | Low | deps and CI | `dompurify` 3.4.18 has a high advisory (GHSA-hrxw-jjj6-2g2j, SAFE_FOR_TEMPLATES, unused here); the shipped copy is vendored at `src/vendor/purify.es.js`, so `npm audit fix` alone will not update it. `release.yml` pins actions by tag, not SHA, in a job with `contents: write`. | Bump both copies; pin actions to SHAs. |

Checked and fine: loopback bind, token and Host gate before every route, constant-time compare, minimal Tauri capability, local-only IPC commands, strict CSP scripts, `esc()` on sampled `innerHTML` sinks, array-based process spawning, path containment, DPAPI secret storage.

None were fixed in this pass (nothing critical). Suggested order: S1, S4, S2, S3.

## Structure backlog

`companion/companion.mjs` (6,215 lines; no exports; import-time side effects; only black-box tests):
1. Pure extractions (slice 1, done in this pass): Claude model/pricing, Codex activity mapping, skill library scanning.
2. Share state through a `ctx` object before moving anything that touches `chat`, `stateStore`, the Codex process or voice state.
3. `handleRoute` is a 1,500-line `if` chain (4348-5849): split into route tables per domain once `ctx` exists.
4. Duplicates worth collapsing (behavior-preserving): folder check x5, effort-support check x9, UUID regexes x10+, Codex steer lookup x3, team setup x2, OpenCode auth header x4.
5. Suspicious code to fix separately, with tests: stray `terminals.disposeAll();` at `3756`; `/api/session/active` shape mismatch (`3432` vs `1911`).

`src/app.js` (12,083 lines): `wire()` alone is 1,298 lines; chat render/submit (5132-6330) duplicates `chat-pane.js`; `chatIsWorking` exists in three versions (`app.js:1232`, `side-chat.js:9`, `work-state.js`); split/dock constants duplicate `pane-layout.js:34-35`; model-menu logic exists in three places.

CSS: `style.css` 465 KB, `v2.css` 440 KB, `design.css` 129 KB, loaded in that order with 4,600+ `!important`. `v2.css` overrides the others, so parts of `style.css` are likely dead, but proof needs rendered checks against the layout gate (blocked until it is re-baselined).

Assets: `src/mascot.png` (1.1 MB) is referenced by no source file. `vendor/three` is 2.1 MB; usage not checked.
