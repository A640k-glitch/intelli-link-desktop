# Engineering workspace plan: speed, history, code review and editing

Status as of 2026-12-11. Phases 1–5 are implemented in source. See `production-progress.md` for the verification record and deployment status.

## What the app is for

A place where an engineer runs tasks with the models they already use, with their skill library at hand, then reviews and ships the code those agents wrote. It is not a chat archive. Everything below is judged against that: less stored, less shown, faster to the diff.

## Findings (measured 2026-12-11 on the owner's machine)

| Where | Cost | Cause |
| --- | --- | --- |
| Companion, every `/threads` refresh | ~560 ms | `saveImportedThread` rewrites all 191 imported rows each time, one fsync'd write per row (WAL, `synchronous = FULL`), even when nothing changed. |
| Companion, every `/threads` and `/state` | ~120 ms each (`/state` pays it twice) | `stateStore.list()` reads and `JSON.parse`s every stored chat body: 17 MB across 368 rows, one row 2.4 MB, though callers drop the messages. |
| UI page switch, 30 vs 400 sessions (mocked companion) | 25–90 ms | Not the bottleneck. |
| Claude history scan | 413 ms cold, 6 ms warm | Cached by file time; fine. |

The UI waits on those refreshes, which run on connect, on returning to the window, on every new chat and on every OpenCode list change, so the slowdown grows with history and is worst while sessions are running.

## On keeping history

Codex, Claude Code and OpenCode already keep every transcript in their own stores (1.7 GB, 0.9 GB and 0.7 GB here). The app does not need a second copy. It needs an index: id, provider, title, folder, model, state and times. Message bodies are read from the provider when a chat is opened, already paged 160 rows at a time.

So: keep the index, stop copying message bodies, show recent work by default and load older sessions on demand. Never delete the providers' own history; that belongs to the user and their other tools.

## Foundations chosen, and why

- **Editor and diff: CodeMirror 6 with `@codemirror/merge`.** Modular, about 50–200 kB for what we need against Monaco's 2–5 MB; Sourcegraph and Replit both moved from Monaco to CodeMirror for size and control. Its unified merge view shows a diff inside one editor; it falls back to a coarser diff on very large files, so large files get a size cap and a plain "too large to diff" state. Vendored as pinned ESM in `src/vendor/` like `marked`, loaded only when the review pane opens. Themed from the existing CSS variables, so all four themes, strong contrast and compact density follow without new palettes. No focus rings, per the app rules.
- **Review unit: one git worktree and branch per agent task.** The pattern used by Conductor, Crystal, Superset and others. The app already creates and removes run worktrees (`companion/agent-runs.mjs`); what is missing is reading their changes.
- **Git, not a file watcher, is the source of truth for "what changed".** `git status --porcelain=v2 -z`, `git diff --numstat` and `git diff` per file, run by the companion with argument arrays (no shell), timeouts and output caps.
- **File access only through the companion.** The webview keeps no fs or shell permission. New routes accept only registered project folders and run worktrees, resolve real paths, refuse anything outside them, and reuse the `/capability` save rules: size cap, temp file plus rename, 409 when the file changed on disk.

## Phases

Each phase is one numbered step in `production-progress.md`, finished and checked before the next starts.

1. **Refresh cost (now).** Skip unchanged imported rows and write the rest in one transaction; list stored chats without parsing message bodies. Target: store work under 50 ms per `/threads` on this machine's data. No behaviour change.
2. **History as an index.** Stop writing message bodies for owned chats (keep what crash recovery needs), compact the existing rows behind the existing backup, and show sessions from the last 30 days with "Show older" on demand. Check: chat open, restart recovery and paging still pass.
3. **Changes pane, read-only.** A new built pane `changes` beside the chat, like Terminal: changed files with +/− counts for the chat's folder or run worktree, and a per-file unified diff. Companion routes `GET /workspace/changes` and `GET /workspace/diff` with the guards above. Check: route tests for traversal, symlinks, non-repos and huge files; layout check in all four themes and both densities.
4. **Per-agent review.** For a run on its own worktree, diff its branch against its base. Actions: discard (existing worktree removal), send a review note back as the agent's next prompt, and merge, which waits for step 13's serialized merge queue.
5. **Edit.** A project file tree and an editable CodeMirror view with the same save guards. Editing a worktree while its agent is working is refused, not raced.

## Phase 2 execution plan

1. Trace the readers of stored messages through the state snapshot, chat selection, docked chats, and transcript paging.
2. Store titles and session metadata. Keep messages needed for recovery and for chats owned only by this app. Read other transcripts from their providers when a chat opens.
3. Test the SQLite migration on a disposable database. Verify the backup can still read the old messages, the migration can run again safely, and the compacted database retains chat metadata.
4. Limit the Sessions and Chat history lists to 30 days by default. Keep active work and the open chat visible. Keep search across the full index and add “Show older” to browse older matches.
5. Verify restart, reopen, and paging through the existing store and route interfaces and the browser preview. Record the results in `production-progress.md`.

## Execution checklist for phases 3–5

| Phase | Scope | Acceptance check |
| --- | --- | --- |
| 3 | Add a Workspace pane to Chat and Agent runs. Read Git changes and compare both file versions in CodeMirror. | Scoped project and run diffs cover committed, staged, unstaged, and new files. Deleted, renamed, binary, and oversized files have readable states. |
| 4 | Send review feedback to the run, discard its worktree, and serialize integration by repository. | Two compatible runs integrate in order. Dirty target folders and conflicts leave the project unchanged. Confirming uncommitted changes creates a checkpoint on the run branch before attempting integration. |
| 5 | Browse and edit verified project folders and run worktrees. Detect changes on disk before saving. | Real companion tests verify registration after restart and an edited file on disk. Browser tests verify diff, file navigation, editing, dirty-close, and resuming after a save conflict. |

The pane inherits Intelli-Link’s existing workspace design. Review and editor services are tested with temporary Git repositories. The merge action verifies Git state and ancestry. Running a project's build and tests remains a separate action.

The Workspace pane is available from Split view and Chat options. A run’s **Review changes** button opens the same pane against its worktree. The Project tab opens UTF-8 text and code in the editor and previews common image formats and PDFs locally. Text editing is capped at 512 KiB per file. Image and PDF previews are capped at 8 MiB per file.

## Sources

- [Migrating from Monaco Editor to CodeMirror (Sourcegraph)](https://sourcegraph.com/blog/migrating-monaco-codemirror)
- [Betting on CodeMirror (Replit)](https://replit.com/blog/codemirror)
- [@codemirror/merge](https://github.com/codemirror/merge) and its [changelog](https://cdn.jsdelivr.net/npm/@codemirror/merge@6.12.1/CHANGELOG.md)
- [Conductor: git worktrees](https://conductor.build/docs/concepts/git-worktrees)
- [Best git worktree tools for AI coding in 2026 (Nimbalyst)](https://nimbalyst.com/blog/best-git-worktree-tools-ai-coding-2026/)
