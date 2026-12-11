# Production work sequence

This checklist maps the proposals in `production-plan.md` into finishable steps. Work on one numbered step at a time. Do not start the next step until the current step's checks pass and its remaining risks are recorded. The plan is a reference, not an instruction to adopt every technology or commercial recommendation without verification.

**Build rule:** Keep the existing 1.0.0 MSI as the latest build. Source changes may be checked without producing a new installer. A later build requires the owner's explicit authorization.

## Ordered steps

| # | Work | Completion check | State |
| --- | --- | --- | --- |
| 1 | Preserve the current build; move generated screenshots, logs, one-off root scripts and the older root executable out of the repo; ignore new root screenshots. | MSI hash matches its archive copy; moved files are present; build has not run. | Complete locally |
| 2 | Review the existing staged deletions and finish Git cleanup in small, scoped commits. | Only intended generated files leave tracking; source and installed artifacts remain available. | Complete locally |
| 3 | Add Windows CI for tests, syntax, and Rust checks. Keep installer creation for the later release step, subject to explicit build authorization. | Workflow passes on the remote runner without producing an installer. | Complete |
| 4 | Add a repeatable performance harness and record current baselines. | Cold start, theme/density, long transcript, stream frames, and memory results are reproducible. | Complete |
| 5 | Add automated layout coverage across the current pages and pane/window states. | Screenshot suite runs in under five minutes and catches a known layout defect. | Pending |
| 6 | Replace short UI polling with pushed events and one safety refresh. | Event contract and live behavior pass; no UI interval under 60 seconds remains. | Complete locally |
| 7 | Virtualize long transcripts and lists. | 2,000-message transcript meets the measured target without losing scroll or accessibility behavior. | Complete locally |
| 8 | Move Markdown parsing/sanitizing off the main thread, then reduce off-screen rendering cost. | Content safety and rendering tests pass; measured frame cost improves. | Pending |
| 9 | Consolidate theme and density state, then migrate styles page by page. | Existing themes and layout pass the visual suite; cascade debt falls without regressions. | Pending |
| 10 | Add component/state tooling and migrate one view at a time, starting with Settings. | Each migrated view passes behavior and layout checks before the next view starts. | Pending |
| 11 | Split companion responsibilities and define provider contracts. | Existing provider paths pass contract and integration checks. | Pending |
| 12 | Make run state durable, then add provider-aware scheduling and process-tree supervision. | Crash/restart and cancellation soak tests leave no lost, orphaned, or stuck runs. | Pending |
| 13 | Add worktree lifecycle and a serialized merge queue. | Parallel runs integrate in order with project checks. | Pending |
| 14 | Add swarm coordination and its view. | A representative multi-agent task completes through review and merge with cost reported. | Pending |
| 15 | Prepare signing, updates, distribution, privacy, licensing, onboarding, and platform support as separately reviewable release steps. | Each release gate is verified before the next is started; final release meets the product targets. | Pending |

## Step 1 evidence — 2026-12-07

- Existing installer: `src-tauri/target/release/bundle/msi/Intelli-Link_1.0.0_x64_en-US.msi` (230,716,487 bytes; SHA-256 `1D421321AC8933945952D20E424B7C4C3C077B3B94AD3F9542A25945E1F5B791`).
- Matching preserved copy: `C:/Users/USER/Downloads/Intelli-Link-project-artifacts/2026-12-07-repo-cleanup/current-build/Intelli-Link_1.0.0_x64_en-US.msi`.
- Other archived artifacts are under that archive's `screenshots/`, `logs/`, `one-off-scripts/`, and `older-build/` folders. The current MSI remains in its original location.
- Before step 2, the working tree had thousands of staged generated-file deletions and unrelated source edits. The staged paths were reviewed before either cleanup commit; source edits were excluded.

## Step 2 evidence — 2026-12-07

- Independent standards and plan reviews found that all 13,849 pre-existing staged deletions were generated build output, Playwright captures, logs, an old executable, or a transient lock. No source file was staged for deletion.
- Git cleanup is split into one commit for Tauri build output and ignore rules, and one commit for other generated artifacts plus this work map. The current MSI remains on disk and matches the archived copy.
- Pre-existing modified and untracked source files remain outside the cleanup commits. No installer build was run.

## Step 3 progress — 2026-12-07

- Added a Windows GitHub Actions workflow for `npm ci`, JavaScript tests, JavaScript syntax checks, and strict Rust Clippy checks. It has no installer build step, preserving the current MSI as the latest build.
- Local checks: 245 JavaScript tests passed; 122 JavaScript files passed `node --check`; `npm ci --dry-run` and Cargo locked metadata passed. Clippy passed after replacing one nested field type with a named alias.
- The [Windows CI run](https://github.com/A640k-glitch/intelli-link-desktop/actions/runs/47725897586) passed on the published `main` snapshot. The release workflow is manual, requires an explicit new-build confirmation, and creates a draft release; it has not run, so the existing MSI remains the latest build.

## Step 4 progress — 2026-12-07

- Harness: `tools/perf-baseline.mjs` (`npm run perf:baseline`, optional `--soak-minutes=N`) drives the preview server in headless Chrome with an in-page companion stub, so no provider process, real service call, or installer is involved. Each run writes `checks/perf-results/baseline-<time>.json` (ignored by Git).
- Measured on the current source (three consecutive runs, 1440×900, Chrome headless, idle machine). Ranges span the three runs:

| Metric | Result |
| --- | --- |
| Cold start to main window visible (3 loads per run) | median 409–516 ms, p95 489–622 ms |
| Theme switch, click to two painted frames (10 per run) | median 34–35 ms, p95 36–48 ms |
| Density switch, click to two painted frames (10 per run) | median 24–25 ms, p95 41–46 ms |
| 2,000-message transcript, nav click to pager visible | 865–872 ms, of which rendering the 160 visible rows 619–629 ms |
| Frame interval with 8 changing run cards (12 s, ~576 frames) | median 20.8 ms, p95 21.1 ms |
| 60-minute preview JavaScript heap soak (one run, 61 samples) | 8.8 MiB at minute 1, 9.1 MiB at minute 60; completed with exit code 0 |

- The 160-row visible page is a bound the harness asserts; the companion now serves `/chat?before=N` pages, and the UI keeps the page being read when newer output arrives. `node checks/chat-history-paging.mjs` covers paging, scroll follow, and restore after reload.
- A scroll-follow race was fixed while finishing this step: after returning to the bottom, removing the oldest row shifted scroll position, and the scroll handler took that for a user scroll-up and re-froze the page. The scroll handler now ignores that shift while a follow is pending. The paging check passed three times in a row afterwards; 245 JavaScript tests pass.
- Reproducibility risks: seven earlier runs taken while other work was running on the same machine showed transcript open at 2.8–4.5 s and cold start medians of 559–1009 ms, so baselines must be taken on an idle machine and compared as ranges. The frame interval sits at the headless vsync cadence in every run, so it shows no dropped frames rather than true per-frame cost; a real display is needed for that.
- The harness is local-only: it needs Google Chrome and the preview server, so it is not part of the Windows CI job.
- The completed soak is saved in `checks/perf-results/soak-60min.log` and `baseline-2026-12-07T02-09-40-881Z.json` (both ignored generated results). It started before the final code-review fixes. It establishes a preview heap baseline, not a final-source leak test or native app memory measurement; future performance changes should compare a fresh run under the same conditions.
- After seven review findings were fixed, the final checks reported 250 JavaScript tests passed, syntax checks passed, and the history paging, docked chat follow, split-width and split-drag browser checks passed. The current source was committed and pushed to `main` as `adddfb0`; no installer build was run. Live Claude account usage remains unverified because the real OAuth response was not exercised.

## Step 5 pending evidence — 2026-12-07

- The layout suite at `checks/layout-regression.mjs` covers 11 pages across 0–4 panes, two orientations, browser open/closed, sidebar expanded/collapsed, and four window sizes: 1,760 screenshot states. An injected collapsed pane failed the geometry check (0–1 px widths) and differed from its visual baseline by 4.5%. The local full comparison passed in 239.0 seconds.
- The source and baselines were pushed to `main` as `ba7a923`. [Windows CI run 47792822524](https://github.com/A640k-glitch/intelli-link-desktop/actions/runs/47792822524) failed: 1,738 states completed in 637.6 seconds, two scenario navigations timed out, and the five-minute limit was missed. Step 5 remains pending; the owner asked to defer further layout work and proceed to Step 6 after this CI result.

## Step 6 evidence — 2026-12-07

- The only UI interval left is the 60-second safety refresh in `startPolling`. Runs, docked chats (`chat.updated`), Sessions activity, voice, dictation and the Terminal pane (`terminal.updated`) now refresh from pushed companion events. Browser previews use the authenticated `/events` stream; the desktop app uses the existing IPC events.
- A ChatGPT sign-in finishes through its `codex-login` event. Its re-check runs at most once a minute and also lands when the sign-in expires, so the expiry is reported on time; a reconnect re-checks a pending sign-in in case its event was missed.
- A run or Sessions refresh asked for while one is loading now runs once more afterwards, and a stale voice read no longer overwrites a newer one, so the final event of a turn is not lost.
- 255 JavaScript tests pass. With a new companion, a three-second counting command streamed into the Terminal pane line by line, and `terminal.updated` events arrived on the `/events` stream. A live agent run and a docked chat following a real turn were not exercised.

## OpenCode accounts, route splits and fixes (2026-12-11)

- OpenCode is an account in Settings: its own card (name and colour, stored in `accounts.json`, works offline), its Console/Go sign-in when present, and the providers added to OpenCode in a separate group. OpenAI and Anthropic sign-ins saved in OpenCode are not repeated, because they are the ChatGPT / Codex and Claude accounts. A live round trip against the real OpenCode service (add, rename, recolour, activate and remove a throwaway key, bad id and bad colour rejected) left the one existing credential untouched.
- The OpenCode context meter shows the latest reply's input and cache tokens instead of a running sum (`companion/opencode-usage.mjs`, 3 unit tests). It was not exercised against a live OpenCode chat.
- `companion.mjs` (5,697 → 4,716 lines) shrank by splitting every route group into a module with tests: schedules, accounts (list, update, remove, activate, OpenAI key), Claude sign-in and permissions, chat dictation, runs, live (recorded sessions), Codex account and login, providers and usage, product feedback, chat (`/chat*`, `/thread`, `/feedback`), Stop and approvals, folders/teams/activity, library (sources, skills), threads and state, agent instructions, and voice. Only the server core stays in `handleRoute` (`/health`, `/pair-token`, `/events`, the thread and provider caches, `/terminal`, `/shutdown`). Each module takes `deps()` read per request, so live state crosses as getters (and small setters where the old code assigned it).
- Fixed in source: window controls while the browser pane is open (`cargo check` passes), Main Brain shown offline, composer width, one-line Settings tabs, a fixed favicon. UI checks used the preview server and Playwright screenshots, not the layout gate (still red against stale baselines, left alone).
- Checks at the last commit: 491 JavaScript tests, 490 pass, 1 skipped, 0 fail; `npm run lint` clean; every route group answered on the real companion through the preview server (shape and status checks).


## Session-list refresh cost — 2026-12-11

Phase 1 of `docs/engineering-workspace-plan.md`; not one of the numbered steps above.

- Cause, measured on a copy of the owner's database (368 stored chats, 191 imported, 17 MB of chat bodies): every `/threads` refresh rewrote all imported rows one commit at a time (~560–860 ms), and `stateStore.list()` parsed every chat body (~120 ms, twice for `/state`).
- Change: unchanged imported rows are skipped and changed ones are written in one transaction; the list drops message bodies in SQLite before parsing; `/state` reads only the selected chat whole.
- Result on the same copy: list 124 → 36–50 ms; imported saves 859 → 2–4 ms when nothing changed, 14–33 ms when all 191 changed. 512 JavaScript tests: 511 pass, 1 skipped (file-link permission).

## Session history as an index — 2026-12-11

Phase 2 of `docs/engineering-workspace-plan.md`.

- Intelli-Link stores provider IDs, titles and operational metadata. Completed provider-backed chats reopen from the provider transcript. App-only chats, chats awaiting recovery, and transcripts beyond the readers' supported bounds keep their messages. Older sessions remain searchable and can be shown in Sessions or Chat history. Active work, sessions needing attention, and the open chat stay visible.
- On a copy of the pre-migration database, the upgrade kept all 368 chat rows and shrank the database from 18.38 MB to 1.87 MB. The backup held all 368 original rows and their original messages. Opening the upgraded copy again created no additional backup. The app can read a chat from the migration backup when the provider transcript is unavailable.
- 528 JavaScript tests ran, 527 passed, and the existing Windows file-link test was skipped. A fresh companion reopened a Codex chat with no stored messages and paged its rollout. The browser check covered older-session disclosure, fixed-size transcript pages, scroll and selection after reload, and opening a chat from docked Sessions. A separate visual pass exercised Sessions at 1,360, 560, and 390 pixels across the four themes and both densities.
- Preview startup also advanced the live Intelli-Link database to version 4 and created a pre-migration backup. No installer was built. Claude and OpenCode history reads were checked with fixtures. The two existing scheduling lint warnings are outside this change.

## Engineering workspace phases 3–5 — 2026-12-11

### Bugs found during integration

| Finding | Fix |
| --- | --- |
| Opening Workspace from Split view left the menu over the file list. | Opening Workspace closes the menu, so the first file click reaches the pane. |
| The renderer treated every HTTP 403 as an invalid token. | Project authorization and review errors preserve the companion's message and structured error code. |
| Worktree metadata was incomplete for Claude and OpenCode, and shutdown saved only Codex runs. | All providers record a pinned launch commit and base branch. Shutdown keeps provider runs and startup restores them with their worktrees. |
| OpenCode reattachment could run before the known sessions were restored. | Restore the saved sessions before starting the stream and keep previously active run worktrees protected until OpenCode reports their state. |
| Saved editor text could be corrupted when the HTTP connection split a UTF-8 character between chunks. | The HTTP reader decodes UTF-8 across chunk boundaries and accepts escaped saves within the editor's file limit. |
| A merge, save, or new turn could start competing work in the same repository. | Use a shared lock keyed by the real Git common directory, recheck active work before a merge, and create the temporary save file under the lock. |
| Review feedback could inherit a changed Claude permissions setting. | Claude review turns use manual approval. |
| A provider reporting responding or in-progress could fall into finished runs. | The board groups those states with active runs. |
| Docked pages applied text zoom at two levels. | Main and docked content each apply text zoom once. Dock widths and resize handles remain in the workspace scale. |
| Narrow pane gutters reserved room for inactive scrollbars, including an extra gutter on both sides of chat transcripts. | Remove the standing gutters and keep the slim scrollbar on content that scrolls. |
| The connection map could outgrow a narrow pane, and the heading scrolled away while the map stayed behind. | Pin the requested heading and map together and scale the same horizontal diagram inside narrow panes. Keep the heading pinned in shallow layouts so the details remain reachable. |
| A version-only diff could build the editor, throw while parsing absent patch markers, and replace it with an error. | Treat the patch as optional when the two file versions are available. |
| Reloading a restored run could show “Worktree removed” even though its diff still loaded through the API. | Restore the correct run ID, retain the target through an incomplete run inventory, and resolve its availability with the workspace service. Clear previously cached removal flags on reload. |
| The isolated test preview used the same “Online” caption as the regular preview. | Mark the isolated preview as “Test preview” and identify the regular indicator as local service status. |

### Verification

- Browser checks exercised opening both versions of a diff, the project tree, read-only and stale saves, dirty navigation, image and PDF rendering, unsupported files, review feedback, and the merge checkpoint confirmation. The Workspace pane was inspected in all four themes and both densities. The browser suite also rechecked chat-history paging.
- The panel audit measured the dock at the 360 px minimum in side-by-side and stacked layouts. Main-view checks covered standard and narrow windows across the four themes and two densities. The Agent connections check exercised combinations of 90%, 100%, 115%, and 125% workspace zoom with default and 115% text zoom. The horizontal topology fit the measured panels, and the provider action remained reachable beneath the pinned header in short panes.
- 562 JavaScript tests ran. 561 passed and the existing Windows file-link test was skipped. Biome, source syntax and `cargo check --locked` passed. Merge and discard tests used temporary repositories. The isolated browser preview uses a sample run and a separate database. The Windows installer has not been rebuilt.

## Provider approvals, audit fixes and steps 7–8 — 2026-12-12

- Claude now starts with `--permission-prompts host --permission-prompt-tool stdio` and stream-json input. `companion/claude-permissions.mjs` turns each `can_use_tool` control request into the shared approval card (Allow once, Allow for session, Deny) and answers over stdin; checked against Claude Code 2.1.335 with a real run that asked, was allowed, and wrote its file.
- OpenCode: `companion/opencode-permissions.mjs` reads `permission.asked` / `permission.replied` events and `GET /api/permission/request`, and answers with `POST /api/session/{id}/permission/{id}/reply` (`once`, `always`, `reject`). Codex already used the same card.
- Fixed `listOpenCodeActiveSessionIds`: `/api/session/active` returns a map keyed by session id, the old reader expected an array and saw every OpenCode chat as idle. Removed a stray `terminals.disposeAll()` that ran on every voice transcript.
- Shared helpers replace duplicates: `isChatWorking` (`work-state.js`), pane minimum widths (`pane-layout.js`), `setModelRows`, `session-ids.mjs`, `opencode-auth.mjs`, `model-efforts.mjs`.
- Step 7 evidence: `npm run perf:baseline -- --soak-minutes=0`, three runs, 2,000-message transcript opens in 358–393 ms (earlier baseline 865–872 ms) with the DOM bounded to 160 rows by paging; `node checks/chat-history-paging.mjs` passes (paging, selected chat, scroll follow, restore).
- Step 8 measurement, not done: of 161 ms to render 160 rows, Markdown is 25 ms; 99 ms is the first forced layout of the page (user-message height check) and 39 ms is row setup. Moving Markdown to a worker would save under 15% and make the synchronous row render asynchronous, so it stays Pending; reducing the forced layout needs `content-visibility` and a visual check against a re-baselined layout gate.
- Harness fixes: `tools/perf-baseline.mjs` no longer requires run-card polls (step 6 removed them) and prints the transcript timing. `checks/chat-pane-follow.mjs` still waits on a polling interval that step 6 removed, so it fails before and after this work; it needs an event-driven rewrite.
