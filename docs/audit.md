# Audit (2026-12-10)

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

| S11 | `HEAD~1` | MCP field regexes moved to `mcpServerFields()` using `[ \t]*`. | Timing test on 60,000 blank lines (was about 0.9 s per regex). |
| S3 | earlier | Development pairing answers `/pair`, `/pair-token`, `/token` only for no Origin, the preview origin (port 8899) or the companion's own origin; any other local origin gets 403. | 1 test covering allowed and refused origins. |
| S7, S8 | this phase | Skill, plugin and tool manifests are read only when 256 KB or smaller, and only string fields (and a boolean `enabled`) are kept from the JSON; anything else falls back to the folder or file name. | 4 tests in `skill-library.test.mjs`. |
| S9 | this phase | `companion/path-guard.mjs` resolves the library and tools folders before comparing, so a junction or 8.3 name no longer defeats the secrets-folder block. | 3 tests including a junction. |
| S10 | this phase | `src/answer-links.js`: clicks on relative, `#hash` and `//host` links inside answers and chat messages are swallowed instead of navigating the app window. | 3 unit tests; click check in the preview. |
| S13 | this phase | Removed the leftover team labels in `src/agent-runs.js` (Worker/Reviewer rows, `startTeam` title parsing, the Reviewer read-only label); nothing creates those titles any more. | Syntax sweep, preview check of the Agent runs list. |
| Review follow-ups | this phase | `allowedPath` returns the resolved path and `/capability` reads and writes only that; hardlinked files are refused; linked manifests are not followed; manifests are read from an open handle capped at 256 KB. | Tests for the manifest cap; link test skips where the account cannot create links. |
| Library roots | this phase | `companion/root-guard.mjs`: an extra skills, plugins or tools folder may not be a drive root, the home folder or a parent of it, the Codex home or a parent of it, or the private library folder. Checked when saving and again when roots are read. | 3 unit tests, 1 route test. |
| OpenCode history | this phase | `companion/opencode-rows.mjs`: rows are read newest first (the API caps `limit` at 200 and returns older rows through `cursor.next`), kept per session, and a later read fetches only the newest 30 and joins them to the cached older rows. A cold open stops after about 40 rows and reads the rest in the background. The earlier page size of 400 was refused by the API (HTTP 400) and was reverted. | 10 unit tests; live: cold open 0.9-1.4 s to 0.14-0.43 s, repeat reads about 0.11 s, same 160 messages as a full read. |
| Capability routes | this phase | `/capability` GET, PUT and POST moved from `handleRoute` into `companion/capability-routes.mjs` (injected access check); `handleRoute` is 130 lines shorter. | 6 unit tests with injected deps, 1 test through the real companion. |

Remaining: none from this list. Not changed on purpose: dev pairing, which only works with `INTELLI_LINK_DEV_PAIRING=1`, answers no-Origin requests only when they carry `Sec-Fetch-Site: same-origin` or `none`; that keeps web pages out, but a local program can send the header (accepted for development). `/threads` stays whole at boot (333 KB, about 3 ms to parse; the 93 KB of previews are not what is slow).

## Follow-up status — 2026-12-12

| Item | Status |
| --- | --- |
| Stray `terminals.disposeAll()` | Removed; source-guard test `voice-terminals.test.mjs`. |
| `/api/session/active` shape | Fixed in `opencode-active.mjs`; the live server answers `{ data: { <sessionID>: state } }`. |
| `chatIsWorking` x3 | One predicate, `isChatWorking` in `work-state.js`; `side-chat.js` re-exports it. |
| Split/dock width constants | `app.js` reads `MIN_PANE_WIDTH` and `MIN_MAIN_WIDTH` from `pane-layout.js`. |
| Model-menu duplication | Main and docked chats already share `modelMenuMarkup`; the row-writing block is now `setModelRows`. The home menu is a separate design and stays. |
| `src/mascot.png` | Already gone; nothing references it. `src/vendor/three` is used by `pixel-logo.js` and stays. |
| `handleRoute` if-chain | Already delegated to route modules (124 lines now). Duplicated UUID, auth-header and effort checks collapsed into `session-ids.mjs`, `opencode-auth.mjs`, `model-efforts.mjs`. |
| `app.js` size, `wire()`, chat render duplicate of `chat-pane.js`, CSS `!important` and dead CSS | Not done. These need the layout gate re-baselined by the owner first; a move without it cannot be shown to preserve the layout. |
