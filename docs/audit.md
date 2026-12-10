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

## Slice 1 result (companion split)

Three pure moves out of `companion/companion.mjs` (6,215 to 5,750 lines): `claude-models.mjs`, `codex-activity.mjs`, `skill-library.mjs`, with 38 new tests, plus removal of three unused functions. Independent review confirmed behavior is unchanged; the layout gate fails the same 1601 states before and after. Tests 297/297. Quirk kept as is: `vite --host` is not matched by `persistentCommandPattern`.

## Further security findings (from the review of `skill-library.mjs`; all pre-existing, none fixed)

| ID | Severity | Where | Issue | Smallest fix |
| --- | --- | --- | --- | --- |
| S5 | Medium on shared PCs | `companion.mjs` `workspaceSkillRoots` | Skill discovery walks up to four parent folders including drive roots, so another local account can plant `C:\.agents\skills\x\SKILL.md` that the agent then sees and trusts (same pattern as Git CVE-2022-24765). | Stop the walk before a filesystem root; better, stop at the folder holding `.git`. |
| S6 | Low-Medium (availability) | `skill-library.mjs` `frontmatter` regex `^([A-Za-z0-9_-]+):\s*(.*)$` | Quadratic backtracking on a line with long spaces and a lone CR; runs synchronously on every 60 s capability poll. Reasoned, not run. | Drop the trailing `$`. |
| S7 | Low | `skill-library.mjs` scanners | Manifest JSON fields are not type-checked; one bad `SKILL.json` can break the scan or the UI render. | Accept plain objects and string fields only. |
| S8 | Low | `skill-library.mjs` scanners | Manifests are read with no size limit before `stat`. | `stat` first; skip above ~256 KB. |
| S9 | Low | `companion.mjs` `allowedPath` | Secrets-folder block compares unresolved paths against resolved ones, so a junction or 8.3 name can defeat it. | `realpath` `LIBRARY_DIR` and the tools folder before comparing. |
| S10 | Low (found in review, pre-existing) | `src/app.js:10996-11004` | Relative and `#hash` links in run answers and chat messages survive sanitizing and are not intercepted, so clicking one can navigate the main webview. | `preventDefault` on same-origin and relative links inside `.run-answer` and `.message-prose`. |
| S11 | Low (found in review) | `companion.mjs` `parseMcpServers` (~3642-3644) | The `command`, `url` and `enabled` regexes use `^\s*` with the `m` flag, which is quadratic over long blank runs in `%CODEX_HOME%\config.toml` (about 0.9 s per regex at 40k blank lines, three regexes per capability scan). The input is the user's own file. | Use `[ \t]*` instead of `\s*`, or test each line without the `m` flag. |

## Fixed

| ID | Commit | What changed | Evidence |
| --- | --- | --- | --- |
| S1 | `997b9b2` | Run answers use the allowlist in `src/markdown-safe.js` (reading markup plus `href`, `title`, `start`). | `npm run sanitize:check` runs the vendored DOMPurify in Chrome: the old default profile kept the overlay, form and input; the new one drops them. A source-guard test fails if the options are removed. |
| S5 | `7ef9c41`, then tightened | `workspaceBases()` in `skill-library.mjs` never includes a filesystem root and stops at the enclosing git project. Review showed folders directly under `C:\` are writable by every local account, so stopping only at the root was not enough. | 5 unit tests on temp folders plus a source-guard test on `companion.mjs`. |
| S4 | `36f6263` | DOMPurify 3.5.1 pinned, in `package.json` and the vendored copy (byte-identical to the npm dist file). `release.yml` and `ci.yml` actions pinned to commit SHAs (checkout v7.0.1, setup-node v7.2.0). | `npm audit`: 0 vulnerabilities. |

Accepted side effect of S1, same as the chat path: GFM task-list checkboxes, images and table alignment are dropped from run answers.
| S6 | `380c18b` | Dropped the trailing `$` from the frontmatter key regex, which backtracked quadratically on a long whitespace run followed by a lone CR. | Timing test: 4.8 s before, under 250 ms after (100,000 spaces). Ordinary lines parse identically. |
| S2 | `2445e36` | `continueRun` attachments are opt-in; only `teamMessage` passes `{ attachments: true }`, the Reviewer's `reviewTeams` turn stays text-only. | 3 tests; the guard was mutation-checked (opting in from `reviewTeams` fails it). **Caveat from review: that path was unreachable, so S2 had no live exploit; the whole path was then deleted (S12, below).** |

| S12 | `5356304` | Deleted the unreachable legacy team path: `startTeam`, `continueRun`, `teamMessage`, `reviewTeams`, `teamSnapshot`, `listTeams`, `teamInput`, the `teams` map, the `GET /teams`, `/teams/view` and `/teams/message` routes, the `reviewTeams` call on `turn/completed`, and `launchRun`'s `role` and `reservationGroup` parameters. `POST /teams` (`startTeamChat`, used by the UI) is untouched. | grep showed no caller outside `companion.mjs` routing; `src/` only calls `POST /teams`. 264 lines removed, 15 added; `npm test` 306/306 (the S2 tests went with the code). |

| S13 | Cleanup (UI, found in S12 review) | `src/agent-runs.js:517-520, 557, 573` | Leftover labels for the deleted team path: the `run.role === 'Reviewer'` branch and the parsing of old `startTeam` titles ("Review this shared goal:", "Your assignment:") that sets Worker/Reviewer rows. Nothing creates those any more. | Delete; a UI change, so verify with the layout gate or a screenshot. |

Remaining, in suggested order: S3, S10, S11, S7-S9, S13.
