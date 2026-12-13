# Intelli-Link Desktop 1.0.3 · Harness audit and delivery plan

12 December 2026 · `main` at `2829ecc8` · Windows · Audit only

**Make Intelli-Link the place where a developer can direct several providers and trust what happened.** Today the most expensive mistakes occur when the app tells the user that work has stopped, waited, finished or been reviewed. Each of those claims can diverge from the underlying work. Fix those first. Then put the existing file review, team controls and approvals where people make decisions.

Keep the compact V2 shell, current type, established theme tokens, explicit agent and team folder pickers, side-by-side editor, stale-save protection and Git conflict checks. The editor already checks file revisions. Extend that principle to the entire change set.

## What to measure against

| Developer question | Reference behavior | Intelli-Link target |
| --- | --- | --- |
| Will my message change the work in progress? | [T3 Code distinguishes queue and steer](https://t3.codes/docs/composer). [Claude Desktop explains when corrections take effect](https://code.claude.com/docs/en/desktop#use-the-prompt-box). | Show the exact available actions before sending and the actual outcome afterward. |
| What did each agent do? | [T3 distinguishes native and delegated children](https://t3.codes/docs/subagents). [Claude Desktop supports separate worktrees](https://code.claude.com/docs/en/desktop#run-a-session-in-its-own-worktree). | Record the requested and actual worker, permissions, assignment, folder, branch, result and evidence together, even across providers. |
| Can I approve this revision? | [T3 supports batched line comments](https://t3.codes/docs/diffs). [Claude Desktop offers verification](https://code.claude.com/docs/en/desktop#auto-verify-changes) and [review findings](https://code.claude.com/docs/en/desktop#review-your-code). | Take a user from a changed line to a correction, its revised diff, fresh test evidence and a merge of that exact revision. |

See the [source comparison](harness-benchmarks-2026-12-12.md) for limits, recovery behavior and distinctions between Desktop and CLI. These are documentation comparisons. No head-to-head performance claim is implied.

## Five functionality findings

P0 means fix before relying on the affected control for unattended work. P1 means fix before expanding multi-agent use. Each entry distinguishes reproduced behavior from risk.

### F1 · P0 · Merge can include a file added after the confirmation prompt

**Reproduced with the real review route and Git.** In a disposable project I created a run worktree, added `reviewed.txt` and requested Merge. The route returned `run_changes`. I added `later.txt` before submitting the same confirmation as the UI. The route returned HTTP 200 and both files appeared on main. The original working project was untouched.

**Why.** [The client](../src/workspace-pane.js#L1051) confirms the branch, then sends a boolean authorizing all saved changes. The second prompt explicitly mentions untracked files. [The checkpoint](../companion/workspace-review.mjs#L154) runs `git add --all` against the current directory. [The merge](../companion/workspace-review.mjs#L171) checks branches, ancestry and conflicts but has no identity for the specific contents reviewed. The gap is between seeing the diff and approving it.

**Build.** Have the server issue a review ID bound to the run, source and destination refs and commit IDs, and a content fingerprint covering staged, unstaged, deleted, renamed and untracked files. Display the file list. Prepare an immutable candidate from that snapshot without disturbing the user's index. Revalidate under the existing mutation guard and merge only the approved candidate. If anything relevant changed, return a stale-review response with the changed paths, preserve edits and open the updated diff. Keep the existing conflict and retry protections.

**Acceptance.** Repeat the above sequence with a late addition, removal, same-size edit, branch move and new target commit. Each requires review again before the target changes. Confirming an unchanged candidate twice must be safe. A failed or cancelled attempt must preserve staged work.

### F2 · P0 · Stop does not consistently reach the owner of the turn

**Reproduced at the real route with simulated providers.** An owned Claude chat with a UUID and the Codex service available sent `thread/read` to Codex. With the fixture returning an active turn it sent `turn/interrupt` there too. This demonstrates misrouting, not a real unrelated turn being killed. An OpenCode response of `interrupted: false` still invoked the local interrupted transition.

**Why.** [Chat and Sessions](../src/app.js#L8466) share a Stop button. [Side chat](../src/side-chat.js#L97) uses the same endpoint. [The route](../companion/chat-routes.mjs#L553) handles OpenCode then assumes Codex. [Standalone Claude runs](../companion/companion.mjs#L3220) already have a separate process-based path. The Sessions error handler can also turn a 409 into local idle without confirming the outcome.

**Build.** Resolve the owning provider, session, current turn and transport before dispatch. Register cancellation handles for owned Claude CLI and API turns. If a session is external or no handle exists, explain where to stop it. Distinguish requested, confirmed, already ended, unavailable and unknown. Reconcile a negative response or timeout against provider state. Keep Stop reachable while drafting. For teams offer Stop lead and Stop team, reporting each child independently.

**Acceptance.** Exercise all three providers in Chat, Sessions, side chat and Runs, including delayed acknowledgments, a completed turn, a switched session and a disconnected provider. No request reaches another provider. No confirmed label appears without evidence. A new turn cannot receive a stale Stop.

### F3 · P0 · Queue feedback can change the current turn, and opening a chat can trigger delivery

**Reproduced in the browser and route tests.** Feedback → A session promises next-turn delivery. The submitted body omitted `delivery`. With a simulated steering receipt the page simultaneously said the active turn was steered and saved the item as Queued. In separate route probes, busy Codex fell back to steering, OpenCode chose steering and busy Claude returned 409. Reading an interrupted session with pending work called the queue processor. The test intercepted that call before any real message went out.

![The same note is described as steered and queued in a synthetic active session](screenshots/audit-1212-feedback.png)

**Why.** [The form](../src/app.js#L3506) passes no delivery choice and stores no receipt status. [History](../src/feedback-history.js#L7) supplies Queued. [Feedback delivery](../companion/chat-routes.mjs#L585) and [the ordinary chat queue](../companion/chat-routes.mjs#L337) follow different rules. [GET chat](../companion/chat-routes.mjs#L125) can start [queue processing](../companion/companion.mjs#L2635) whenever state differs from working.

**Build.** Give the composer and Feedback one delivery service with explicit Send now, Steer and Queue next actions. Retain per-provider capability differences. Persist message ID, target, sequence, status and acknowledgment. Use a local queue where native steering is unavailable. Keep reads passive. Advance only after confirmed success or deliberate Resume. Pause on stop, restart, failure or ambiguous delivery. Let users edit or cancel waiting items and inspect uncertain sends before retrying.

**Acceptance.** Queue A and B, stop, close, restart and read the thread twice. Expect no sends. Resume and expect A then B once each. Simulate a lost acknowledgment and ensure the app does not blindly resend. Confirm that a second open thread cannot receive the retry. The history label, timeline and provider result must agree.

### F4 · P1 · Mixed-provider teams can override a manual model choice and share a writable checkout

**Reproduced in the relay.** I selected model B for a named manual worker. The lead returned a valid assignment for that worker but omitted the model. The launch callback received model A, the first available model. **Source-confirmed risk.** Mixed-provider workers receive the same directory with `worktree: false`. Overlapping edits are possible. This audit did not cause a file collision.

**Why.** [The team form](../src/agent-runs.js#L792) sends the user's choices. [The relay](../companion/team-relay.mjs#L91) resolves the lead's output with a catalog fallback and overwrites the member. [The launcher](../companion/companion.mjs#L3073) bypasses the separate worktree option already available to standalone runs. This finding concerns the mixed-provider relay. Native teams have a different path.

**Build.** Keep manual settings in an immutable assignment identified by ID. Allow the lead to choose only unset fields. Reject mismatched workers or unavailable explicit models with a clear recovery action. Show requested versus actual model and effort. Offer isolated worktrees for writers, a single writer for shared folders and read-only reviewers where enforceable. Show the resolved working folder before work starts. Keep the original repository selection explicit. Never silently fall back to another directory.

**Acceptance.** Omit or contradict a pinned model, rename a worker and remove a provider from the catalog. The launch must honor the selection or wait for a decision. Launch two writers against the same path in a fixture repo. Their edits must remain separately reviewable. Test a non-Git folder and failure to create a worktree.

### F5 · P1 · A finished conversation can be mistaken for successful work

**Reproduced in the relay and rendered board.** The only worker failed. The lead replied that no review could run, without another assignment block. Team state became completed while the worker remained failed. In a separate browser fixture, one interrupted and one cancelled task produced **2 Done today**, with no successful tasks. A working run flagged for approval remained Running in the grouping function.

![A synthetic board counts an interrupted and a cancelled run under Done](screenshots/audit-1212-runs.png)

**Why.** [The relay](../companion/team-relay.mjs#L132) treats a final lead reply or round limit as completion. [The board](../src/runs-board.js#L13) tests active state before pending approval, defaults unrecognized outcomes to done and uses start date for Done today. [The row](../src/agent-runs.js#L551) special-cases the word Stopped without changing the totals.

**Build.** Separate lifecycle, user action required, outcome and verification evidence. Track completed time independently. Derive the board, sidebar and team summary from one mapping. A failed required assignment means partial or failed until explicitly resolved. A successful turn can still be unverified. Preserve the original provider status for diagnostics.

**Acceptance.** Replay waiting, pending approval while working, stopped, cancelled, unknown, interrupted by restart, failed worker, exhausted rounds and successful completion across midnight. All surfaces and counts must agree. Only successful work completed today increments Done today. Show failed or missing checks explicitly.

## Five UI findings

### U1 · P1 · The most important destination is the easiest detail to lose

Home displays a model name and permission mode. The provider is clearer inside the picker than beside Send. [Home](../src/app.js#L270) can use the current or most recent folder when no saved choice exists. [At composer widths up to 420 px](../src/v2.css#L3154), the folder text disappears while the model stays visible. I saw this at 390 px. At the supported 560 px window minimum the Home folder remained visible.

**Change.** Keep project, branch or local folder, provider and permission visible beside Send. With limited room, shorten model detail first and wrap the target onto a second line. Show the full path on focus. Treat an inferred path as a suggestion until selected. Make the provider label open handoff options with a summary of what context transfers.

**Pass when** two projects with the same folder name and two providers offering similar models can be distinguished before sending, including in a narrow dock. No surprise folder selection after changing projects.

### U2 · P1 · Chat history competes with the task for screen space

At 1280 px the main rail and Chats occupied 472 px, about 37% of the window, before opening files. The preview showed 225 chats and 325 sessions. [Chat history](../src/app.js#L5499) deliberately hides most child threads and applies a date window. The different totals make sense in code, but the screen leaves users to infer the distinction. Similar titles truncate before their distinguishing words.

**Change.** Use one collapsible project tree with recent threads beneath each project. Keep Sessions as the cross-project activity view with clear scope labels and parent-child links. Retain search, older history, keyboard shortcuts and existing routes. Collapse secondary navigation when review opens, restoring the last layout afterward.

**Pass when** a user with 300 threads can distinguish three identically titled tasks, reopen the correct child and return to its parent without losing a draft, scroll position or diff. Test search and keyboard navigation at 1280 and 560 px.

### U3 · P1 · The code review workflow is hidden behind generic chat actions

The globe has a dedicated top-bar control. [Review and edit files](../src/index.html#L751), Continue with another provider and Start an agent team share the overflow menu with Refresh. The existing Changes and Project pane is useful once discovered. The user has to seek it out to find out what the agent changed.

**Change.** Put a visible Changes action with a file count beside the conversation title. Open the current Workspace pane directly. Show the source branch, target, last verified revision and unresolved findings. Add line comments that can be sent together. Keep the reviewed line visible when the worker replies. Put team creation and handoff on the agent selector.

**Pass when** a user opens the current diff in one action, sends comments on two files together, finds each resulting edit and sees old verification marked stale after further changes. At 560 px the same flow can use a full-width pane with Back.

### U4 · P1 · Agent runs tells you how many tasks are waiting without taking you to them

[Needs input](../src/index.html#L569) is a statistic. The filters are All, Running, Done and Failed. [Waiting is folded into Running](../src/runs-board.js#L39). [Row rendering](../src/agent-runs.js#L541) leaves the project in details. A team lead has to search through healthy work to find the decision blocking a worker.

**Change.** Make Needs input a real filter and keyboard destination. Show project, worker, exact reason, age and the next action. Open the existing approval or reply control with the actual scope visible. Put launch guidance and the animated example below active work, collapsed once real runs exist.

**Pass when** two blocked children among eight workers can be located directly. Resolving one keeps focus on the next decision. A stale approval cannot act on a different turn. The filter count matches visible unresolved items.

### U5 · P1 · Keyboard search changes selection visually without exposing the active result

At 560 × 460 in Compact, Arrow Down changed the highlighted row while focus stayed on the search input. [The dialog](../src/index.html#L2422) lacks its own accessible name. [Rows](../src/app.js#L8796) and [arrow navigation](../src/app.js#L8823) do not expose the active selection to the input. Escape correctly returned focus. Selected 12.5 px descriptions measured about 3.60 to 1 in Glass and 3.51 to 1 in Pitch Black using computed colors from [the selected row and text tokens](../src/v2.css#L1588).

**Change.** Name the dialog. Use a [combobox with a listbox and stable active option IDs](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) or move actual focus to the selected result. Use a stronger existing text token for selected descriptions and verify the [4.5 to 1 minimum for normal text](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

**Pass when** NVDA announces the selected result, project and position as arrow keys move, Enter invokes that result, Escape restores focus and selection stays visible under zoom. Verify idle, hover and active colors in every theme.

## Delivery plan

The estimates below are planning ranges for one engineer familiar with this repository. Re-estimate after the first provider tests. Each slice should start with a failing behavior test, land behind a reversible switch when stored state or execution changes, and include a focused review before integration.

| Order | Work and dependency | Exit condition | Estimate |
| --- | --- | --- | --- |
| 0 · Capture failures | Convert the probes below into permanent companion and browser regressions. Define provider capability and outcome tables. Instrument decisions with local IDs and timings, excluding prompts, file contents and secrets. | Each reported failure can be reproduced independently on the baseline. | 2–3 days |
| 1 · Protect current work | F1 and F2. Bind merge approvals to content and dispatch Stop only to the owner. Make unsupported operations explicit immediately. | No unreviewed file lands in the test repository. No false stop confirmation or cross-provider dispatch in the matrix. | 5–8 days |
| 2 · Make delivery predictable | F3 and the shared outcome mapping in F5. Add durable ordered messages to the existing store, passive reads and explicit resume. Wire actual receipts to the UI. | Restart, disconnect, refusal and late-reply tests preserve order, scope and truthful history. | 5–8 days |
| 3 · Make teams accountable | F4 and the team portion of F5. Bind assignments, isolate writers, link child approvals and persist required results. Use the controls from steps 1–2. | Run a mixed team with two writers and one reviewer. Fail one worker and restart the companion. Every child remains attributable and unresolved work stays visible. | 6–10 days |
| 4 · Put decisions in the workspace | Prototype U1–U5 in the existing V2 Figma system before rewriting the UI. Validate the small-window layout early. Implement the target summary, project navigation, Changes action, Needs input filter and palette fixes. | All five UI acceptance scenarios pass in the preview and packaged WebView2. | 6–10 days |
| 5 · Close the review cycle | Extend U3 using F1. Batch line comments, compare revisions and attach checks, optional screenshots and CI results to the exact revision. Add a recovery preview for isolated worktrees. | A user can review, request changes, verify, merge or safely abandon a change without losing unrelated edits. | 5–9 days |

**Total planning range** is 29–48 engineering days, roughly 6–10 working weeks for one engineer. Steps 0–2 are the first release candidate. Figma exploration and keyboard work can run earlier. The time range excludes new providers, a framework migration, distribution signing and a general-purpose cloud service.

### Release and rollback

1. **Keep changes local and additive.** Extend the existing JavaScript modules and SQLite store. Preserve provider-specific fields and existing session IDs. Version new records, back up the fixture database before migration, then test migration twice. Never resend legacy pending work during migration.
2. **Fail safely.** An older companion without the new capabilities should show unavailable actions and a recovery path. Disable merge or delivery when the requested guarantee cannot be met. Keep drafts, branches, manual edits and queued items intact on downgrade. Never fall back to automatic replay.
3. **Test real integrations separately.** With disposable projects, verify a real Codex, Claude and OpenCode turn where available. Record provider versions, transport and supported controls. Exercise owned, imported, disconnected, background and already-finished sessions. Confirm child state after restart using runtime evidence. Mark unknown ownership explicitly.
4. **Review the native build.** Check that any new companion modules are included in the packaged runtime. Test a clean installation and upgrade in an isolated Windows environment, preserving the existing installer. Keep the preview and native results separate.
5. **Run a usability trial.** Give five developers the same tasks without a walkthrough. Ask them to locate a project, steer or queue, handle an approval and review a change. Proposed targets are at least four of five completing each task, median under ten seconds to find a blocker, one action to open Changes and zero wrong-target actions. These are proposed targets, not measured scores.

### End-to-end release scenario

Select a fixture repo with a pre-existing personal edit. Start a lead with two assigned writers and one reviewer. Confirm the real paths and models. Queue a follow-up and stop one worker while another waits for approval. Reopen after a companion restart. Confirm no replay and no unexplained success. Resume deliberately, review both diffs and send two line comments. Run checks. Change a file after review and ensure merge pauses. Review the new snapshot and merge only that content. Verify the personal edit is preserved or the merge is safely blocked until it is set aside. Confirm the timeline identifies each action and the tested revision.

**Defer** more provider logos, a new visual theme, a replacement editor and broad automation expansion until this scenario passes. A future rewind should show its exact file coverage, preserve manual edits and explain external actions that cannot be undone.

## Evidence and limits

| Check | Result |
| --- | --- |
| `npm.cmd test` | 640 discovered, 639 passed, 0 failed, 1 skipped. The filesystem link test reported that this account may not create file links. |
| `npm.cmd run lint` | 180 files checked successfully. [Biome exclusions](../biome.json#L11) include the large app, companion and agent-runs entry points. Separate `node --check` passed for those three. These are JavaScript modules with no project-wide TypeScript strict check. Add focused type checking for the provider and outcome contracts as they change. |
| Additional probes | Temporary `node probe.mjs` exercised the real chat routes, relay and grouping functions with controlled dependencies. Ten assertions against the proposed guarantees failed. Several describe the same root cause. These probes are separate from the repository test results. |
| Git integration | Temporary `node --test merge.test.mjs` reused the project's workspace review fixture and real Git operations. Expected a stale-review rejection, received 200 with both files. The disposable fixture was cleaned up. |
| Browser | Preview and isolated companion health returned 200. The default preview can still display locally discovered provider history. The two saved screenshots use synthetic data. Browser checks covered Home, Chat, Workspace, Runs, Sessions, connections, tools, voice, feedback, guide, settings, profile and the command palette with varied depth. |
| Layout and accessibility | Sampled 1440 × 900, 1360 × 880, 1280 × 900, the [560 × 460 native minimum](../src-tauri/tauri.conf.json#L17) and 390 × 844 as a browser stress test. Sampled Glass, Pitch Black and White, including Compact. Full theme, density, zoom and overlay coverage remains for release. The automated Impeccable URL scan timed out. Browser inspection and computed styles supplied the reported findings. No NVDA session was run. |
| Boundaries | No live paid provider jobs, real interruptions, external messages, production merges, native MSI installation or code changes. No performance ranking, security certification or independent Goldfish sign-off. The [Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md) informed the interaction review. |
