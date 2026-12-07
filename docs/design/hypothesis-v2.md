# Intelli-Link v2: Sessions control room, team chats, project memory

**Status:** Working hypothesis for Goldfish review. Not an agreed design.
**Date:** 2026-11-23
**Review target:** This file.
**Supporting research:** `docs/research/claude-project-memory.md`

## 1. Purpose

Intelli-Link Desktop should become a control room for local coding agents. Sessions is the main surface. Chat is the workspace where a single agent or a team runs. Projects give work an isolated, persistent memory. The current app has pieces of this, but its state, hierarchy, and capacity rules contradict each other.

This document states the intended model, the current implementation facts that constrain it, the non-goals, and a draft delivery plan. The Goldfish review should attack the model before any implementation starts.

## 2. What the app does today

These are observed facts from the current code, not proposals.

### 2.1 Navigation and surfaces

- The sidebar order is Home, Chat, Agent runs, Sessions, then harness pages (`src/index.html`, nav block around line 309). Sessions is not the default surface.
- Sessions lists every thread returned by the companion's `GET /threads`, plus locally owned non-Codex chats and OpenCode sessions (`companion/companion.mjs`, `/threads` handler).
- Sessions groups threads by provider, then by raw `cwd` folder. Folder identity is a normalized path string, not a project (`src/app.js`, `sessionFolderKey`).
- Folders are collapsed unless the user previously expanded them (`expandedSessionFolders`). Active work inside a collapsed folder is only represented by a small count badge.
- The Sessions "new" button opens a dialog, calls `/chat/new`, and switches the user to Chat (`src/app.js`, `openNewChatDialog`). Sessions cannot create or launch a team.
- Chat renders `state.chat`, a single transcript with one composer (`src/app.js`, `renderChat`). It does not render agent cards, teams, or subagents.
- Agent runs is a separate page with its own run console (`src/agent-runs.js`). It is another place to look for work.

### 2.2 State holders

At least five holders describe the same work:

1. `state.threads` in `src/app.js` from `/threads`. Drives Sessions, search, counts, and the `isActive` badge.
2. `state.chat` in `src/app.js` from `/chat`. Drives the Chat transcript and composer.
3. `state.activity` in `src/app.js`, the watched thread detail from `/live`.
4. `runs` in `companion/agent-runs.mjs`, an in-memory map used by the runs console.
5. `teams` in `companion/agent-runs.mjs`, an in-memory map of team sessions.

The Chat working state is derived from `state.chat` and `chatBusy`; the Sessions working state is derived from `state.threads` and `isActive`. They can disagree. This is the direct cause of "Sessions says working, Chat is empty."

### 2.3 Team runs

- `startTeam` accepts one to four worker names plus a goal. It always creates a Reviewer run and one run per worker (`companion/agent-runs.mjs`).
- Every team member is an ordinary Codex thread created through `launchRun`. Team threads therefore appear in `/threads` and leak into Sessions as normal sessions.
- Teams live in an in-memory `Map`. They vanish when the companion restarts.
- There are no subagents. Every worker is a top-level thread.
- The global active run cap is eight (`if (... active).length >= 8`). There is no concept of a team slot, a queue, or a two-agent exception.
- The team UI replaces the chat with a plain transcript and a member selector. Only one member is visible at a time.
- Team roles are parsed from text. There is no structured role manifest, model per agent, effort per agent, or start snapshot.

### 2.4 Consequences

- Sessions can report active work that Chat cannot show, and Chat can show work that Sessions does not count.
- Finished work is hard to find because folders collapse and there is no pinned cluster.
- Team members pollute the individual session list.
- Restarting the companion destroys team state.
- Capacity is a blunt global number, not an explanation.
- There is no project boundary and no persistent memory.
- There is no single identifier model for chats, teams, runs, agents, subagents, and projects.

## 3. Hypothesis

Intelli-Link is a control room built on chats as containers. A chat runs one agent or a team of main agents with optional subagents. A team is a reusable roster, not a transcript. Sessions lists pinned team-run clusters, queued teams, projects, and individual chats. Chat is the active container with inline agent cards, per-agent composers, and visible capacity. Projects are isolated hubs with shared instructions, capped rules, an on-demand memory index, and approved artifacts. Raw chat transcripts are searchable but never loaded automatically. Prebuilt agents are manifests over installed skills, with per-agent model, effort, and subagent permissions.

### 3.1 Principles

1. **One canonical state per chat.** Sessions and Chat render the same state. Any working indicator comes from the same source.
2. **Chat is the container.** A normal chat is one agent. A team chat is several main agents plus their subagents. The transcript belongs to the chat.
3. **A team is a roster.** The roster is reusable and is not tied to a chat or transcript. Each run uses a start snapshot.
4. **Delegation is inline and non-blocking.** Spawning a subagent creates a card in the parent's card. The parent keeps working. The user does not change pages.
5. **Context is scoped.** Agents get the task and the relevant project references, not the whole conversation or the whole project. Subagents return summaries.
6. **Memory is approved, not accumulated.** Rules and artifacts become reusable only after user approval. Everything else is reference material that must be re-verified.
7. **Capacity is explained inline.** When a team cannot start, the UI says what is running, what is queued, and what is available. It does not fail silently and does not use a modal.
8. **Prebuilt roles point at real skills.** A role manifest lists actual `SKILL.md` files and validates missing dependencies. It does not invent instructions.

## 4. Object model and identifiers

Every object has a stable ID and a kind. IDs are generated by the companion and never reused.

| Object | ID | Owner | Purpose |
| --- | --- | --- | --- |
| Project | `projectId` | Companion | Isolated hub: instructions, sources, folders, tools, memory. |
| Chat | `chatId` | Companion | Container for one agent or one team run. |
| Team | `teamId` | Companion | Reusable roster of main-agent templates. Not a transcript. |
| Team run / cluster | `runId` | Companion | One execution of a team in a chat. Sessions pins this. |
| Main agent run | `agentRunId` | Companion | One main agent inside a team run. |
| Subagent run | `subRunId` | Companion | One child of a main agent run. Cannot be promoted. |
| Message | `messageId` | Companion | A chat message, optionally attributed to an agent run. |
| Rule | `ruleId` | Companion | A short project instruction with provenance and status. |
| Artifact | `artifactId` | Companion | A file or result with status `proposed`, `approved`, or `superseded`. |
| Memory index entry | `memoryId` | Companion | Pointer to a topic file, decision, fact, or artifact manifest. |
| Role manifest | `roleId` | Companion | Mission, skills, permissions, output contract, defaults. |

### 4.1 Kinds and states

- `chat.kind`: `single` or `team`.
- `chat.state`: `idle`, `queued`, `starting`, `working`, `waiting`, `done`, `failed`, `stopped`. Derived from its active run.
- `teamRun.state`: `queued`, `starting`, `working`, `waiting`, `done`, `failed`, `stopped`.
- `agentRun.state`: `queued`, `starting`, `working`, `waiting`, `done`, `failed`, `stopped`.
- `agentRun.parent`: `null` for a main agent, `agentRunId` for a subagent.
- `agentRun.waitingOn`: `user`, `tool`, `subagent`, `capacity`, or `null`.
- `rule.state`: `proposed`, `active`, `retired`.
- `artifact.state`: `proposed`, `approved`, `superseded`.

`waiting` is distinct from `working`. A parent waiting on a subagent is visible as waiting, not as busy. A queued team is not counted as working.

## 5. Sessions: the control room

Sessions is the default view after launch. It is organized around what is running and what the user can resume, not around provider folders.

### 5.1 Pinned clusters

- A cluster card represents one team run. It is created when the run starts and remains pinned until the user removes it.
- Clusters are ordered by start time, newest first.
- A completed cluster stays in place. Its agents stop running but keep their cards, results, and artifact links.
- Removing a cluster deletes the card, not the chat or its transcript. The chat remains available in the project or chat list.
- A cluster card shows: team name, goal, state, start time, elapsed time, main-agent count, subagent count, project name and color, and a capacity badge if queued.
- Expanding a cluster shows its main agents and their subagents. Opening it goes to the chat at that run.
- Active clusters are never hidden inside a collapsed folder. Project filters do not hide active clusters.

### 5.2 Queue

- Queued teams appear in a visible queue section with their position, the blocking run, and the reason they cannot start.
- A queued team starts automatically when a slot frees, unless the user cancels it.
- The queue is ordered by enqueue time. The user can cancel or move a team to the front; the default is first in, first out.
- Queue messages are specific: "2 of 6 main-agent slots in use. This 4-agent team needs an exclusive slot. Waiting for Codebase Review to finish."
- A queued team is not shown as working. Its chat is in `queued` state.

### 5.3 Projects and individual chats

- Projects appear as hubs with a color, instruction summary, memory counts, and recent chats. Opening a project filters the chat list to that project.
- Individual chats appear as their own list, separate from clusters. A single-agent chat is never presented as a one-person team.
- Existing sessions remain single chats. They are not auto-assigned to projects.
- A project filter narrows the chat list but does not hide active clusters or the queue.

### 5.4 Creating work from Sessions

Sessions must be able to start both kinds of work:

- **New chat:** opens a chat container with one agent and a composer.
- **New team run:** opens a chat container with team formation inline: choose a saved team or a blank roster, choose project, edit roles, models, effort, subagent toggles, then start.

Neither action should bounce the user to a separate admin page. The chat tab appears immediately, and formation happens inside it.

## 6. Chat: the workspace

### 6.1 Pages and tabs

- Every chat has its own page or tab. Opening a team chat does not replace an individual chat.
- The tab strip shows the chat title, project color, and a state dot. Closing a tab does not stop the run.
- Individual chats remain usable while a team runs. Switching tabs never cancels or pauses work.
- A chat can be reopened from Sessions, a project, or the tab strip.

### 6.2 Single-agent chat

- One agent, one transcript, one composer.
- The composer has a model selector and an effort selector.
- The agent can use skills and plugins according to its permissions. Skills are mainly an individual-chat concern; team roles use their manifests.
- A single agent can run a task in a chat without creating a team.

### 6.3 Team chat

- The chat header shows the team name, goal, project, run state, capacity, and elapsed time.
- Main agents appear as cards in the transcript or in a board above it. Each card shows role, state, model, effort, subagent count, current task, and result summary.
- Each card has its own composer. Messaging one agent does not interrupt the others.
- A subagent appears inside its parent's card, not as a top-level session. The card shows the subagent's task, state, model, and summary.
- The parent keeps working while a subagent runs. A parent waiting on a subagent is marked `waiting`, not `working`.
- Completed agents keep their cards and results. The cluster stays pinned in Sessions.
- The team transcript is the chat's transcript. There is no separate team page with a different transcript.

### 6.4 Formation

- The user types a goal in a chat and either picks a saved team or asks the lead to propose a roster.
- The lead's proposal is a structured roster: main agents, roles, models, effort, subagent toggles, and the project. The user edits before starting.
- The user can also start from a blank roster. Maximum six main agents.
- On start, the roster is saved as the run's snapshot. Future runs of the same team load the saved snapshot, not the current chat.
- Roster edits are locked while that team has an active run. The user can edit after the run finishes or revert to the previous snapshot.
- Per-agent model and effort are selected at formation and can be changed between runs. Changing them mid-run requires a stop and restart of that agent, not a silent swap.

### 6.5 Roles

- Roles start from a default manifest at team formation.
- The user can edit the mission, instructions, permissions, model, effort, and subagent toggle.
- User edits are saved as the team snapshot and loaded on future runs.
- Edits and revert are allowed after a run. They are locked while the team is active.
- A role manifest never invents instructions. It composes real installed skills and adds only mission, permissions, output contract, and handoff rules.

## 7. Subagents

- Each main agent can have up to five subagents at a time.
- The subagent toggle is set per main agent at team formation. If it is off, the agent can request access. The request appears as an inline card; the user approves or denies.
- A subagent gets a clean context: its task, the relevant project references, and the parent's instruction. It does not inherit the full parent transcript or the whole project memory.
- A subagent returns a summary and artifact references. It does not write directly to the user-facing transcript.
- Subagents cannot be promoted to main agents. A subagent's work can be accepted, retried, or discarded.
- Messages to a subagent route through the parent. The parent keeps working, assesses the message, and returns findings for the user to decide. The user does not get a hidden direct channel.
- Subagents count toward the token and CPU budget, not toward the six main-agent slots.
- Subagent state is visible: `queued`, `starting`, `working`, `waiting`, `done`, `failed`, `stopped`.
- The interaction matches the harness benchmark: spawn is a card, not a dialog; the parent keeps working; the card has a follow-up composer; the subagent can run in the background.

## 8. Capacity, queue, and budgets

### 8.1 Main-agent capacity

- The maximum is six main agents across team runs.
- A team of three or more main agents runs exclusively among teams. No other team runs while it is active.
- A two-agent team can run up to three at once, for six main agents total.
- A one-agent team is a normal chat, not a team run.
- Individual chats are not blocked by the team stage. They continue to run and are not counted against the six main-agent slots.
- The six-slot rule applies to team main agents. Subagents do not consume slots.

### 8.2 Queue behavior

- A team that cannot start enters the queue. It does not fail.
- The queue shows position, blocking run, required slots, and available slots.
- A queued team starts automatically when capacity frees.
- The user can cancel, reorder, or start a queued team manually when it becomes eligible.
- A team is never silently downgraded, split, or started with fewer agents.

### 8.3 Subagent and token budgets

- Each main agent can run up to five subagents, but the system also enforces a global concurrency cap so six main agents cannot spawn thirty child processes without limit.
- Each run has a token budget and a usage display. When the budget is reached, new subagents are refused with an explanation; running agents are allowed to finish or are stopped according to the user's policy.
- Model and effort choices are visible per agent and affect the budget. The UI shows usage at the agent and run level.
- Capacity messages name the limit that was hit: main-agent slots, subagent slots, process concurrency, or token budget.
- The UI never reports a generic "too many agents" error.

## 9. Projects and memory

### 9.1 Project creation

A project is explicit. The create flow collects:

- Name and color.
- Custom instructions.
- Uploaded information: documents, text, code, and other files.
- Multiple folders.
- Tool and web access toggles.

A chat belongs to zero or one project. A project chat uses only that project's context, not outside chats. Existing sessions remain single chats and are not auto-assigned.

### 9.2 Memory layers

**Always loaded, capped:**

- The project instruction.
- The active rules list.
- The memory index: short pointers to topic files, decisions, facts, and approved artifacts.

The always-on layer has a hard budget. The initial default is 200 lines or 25 KB, whichever is reached first, configurable per project. The exact number is a design decision; the invariant is that it is capped and visible.

**On demand:**

- Topic files, decisions, facts, and artifact manifests.
- Approved artifacts, opened by path or ID.
- The agent retrieves these when the task needs them.

**Searchable, never auto-loaded:**

- Raw chat transcripts.
- Old tool output.
- Superseded artifacts.

### 9.3 Rules

- A repeated instruction can become a project rule.
- The agent proposes the rule with its source and a short rationale. The user approves, edits, or rejects it.
- Only active rules enter the always-loaded layer.
- Rules are short, dated, and attributable. Conflicting rules are shown to the user; the newer rule does not silently win.
- Repeated instructions do not become rules without approval. This prevents memory from filling with noise.

### 9.4 Approved artifacts and "agreed working things"

- An "agreed working thing" is a user-approved artifact or decision.
- Only approved items are reusable as-is.
- Everything else is reference-only and must be re-verified before use.
- An artifact has a path, a hash, a status, and timestamps. If the file changes, the approval is stale and the artifact must be re-approved.
- This approval layer is an Intelli-Link design choice, not documented Claude behavior. It must be labeled as such in user-facing explanations.

### 9.5 Compaction

- When a chat approaches its context limit, the app summarizes it.
- After compaction, the app re-injects the project instruction, active rules, memory index, current plan, and artifact manifest.
- The full transcript remains stored and searchable. It is not deleted.
- The agent must verify current state before declaring work done. A summary is not proof that a file, test, or artifact is still current.

### 9.6 Isolation

- Every memory lookup is scoped by `projectId`.
- There is no cross-project memory by default. Account-level memory is off unless the user explicitly enables it.
- Deleting a project deletes its memory, rules, and artifact approvals. The confirmation says so.
- Subagents get a clean context and only the references the parent passes. They do not load the whole project memory.

### 9.7 Retrieval threshold

- If the project corpus outgrows the context budget, the app switches to retrieval. It does not stuff the corpus into the prompt.
- Retrieval returns cited snippets and paths. The agent must open the source before relying on it.
- The UI shows when a project is in retrieval mode and why.

## 10. Teams and prebuilt rosters

### 10.1 Roster clusters

Prebuilt roles are grouped into six clusters:

- Engineering
- Design
- Security
- Research and Content
- Video
- Cloud

### 10.2 Prebuilt teams

- Codebase Review
- Feature Delivery
- UI/UX
- Security Audit
- Research/Content
- Instagram Research
- Video Production

### 10.3 Role manifests

Each role manifest contains:

- ID, name, and cluster.
- Mission.
- Skill references: actual `SKILL.md` paths and their source root.
- Permissions: file read/write scope, shell, web, tools, project folders.
- Output contract: what the agent returns and in what format.
- Handoff rules: when it passes work to another agent or back to the user.
- Default model, effort, and subagent toggle.

At load, the app validates that every referenced skill exists. A role with a missing skill is disabled and shows the missing path. The app never invents a role's instructions.

### 10.4 Team edits

- A prebuilt team can be duplicated and edited.
- Edits are saved to the team, not to the prebuilt source.
- Each run uses the team snapshot at its start.
- The user can revert a team to its previous snapshot or to the prebuilt default.
- Team edits are locked while that team has an active run.

## 11. Interaction speed benchmark

The app should feel as direct as the harness's inline agent and subagent flow.

- **Spawn is one action.** A card appears immediately with the task and model. No page change and no multi-step dialog.
- **The parent keeps working.** Delegation is non-blocking.
- **Hierarchy is visible.** A subagent sits under its parent. The parent card shows the subagent count.
- **Every agent has a composer.** Follow-up does not require switching tabs.
- **Capacity is inline.** A refusal explains the limit and the next available action.
- **State is optimistic, then reconciled.** The card appears before the runtime confirms; if the start fails, the card shows the error and a retry.
- **No full-page reloads.** State updates stream into the open chat.
- **The user can leave.** Switching tabs or opening another chat does not stop a run.

Perceived latency targets:

- A click or send is acknowledged in under 100 ms with an optimistic card or message.
- A run start is confirmed or rejected within 2 seconds under normal local conditions; if slower, the card says "starting" and remains actionable.
- Sessions and Chat update from the same event stream, so a state change appears in both without a refresh.

## 12. Architecture direction

This is the proposed direction for review, not a settled implementation.

### 12.1 Canonical store

- The companion's existing SQLite access is read-only and points at Codex's database. Intelli-Link state uses a separate database at `CODEX_HOME/intelli-link/intelli-link.sqlite` and never writes to the provider database.
- The first migration creates only `chats` and `companion_state`. Add project, roster, run, rule, artifact, and memory tables when those phases consume them.
- Companion-owned chat records store their current message snapshots. Imported Codex and OpenCode records store metadata and provider IDs; transcripts remain provider-owned and load through the existing selection and live-session routes.
- `GET /state` returns the persisted chat list and the selected chat's full snapshot. HTTP `GET /events` is transient SSE; desktop IPC already pushes transient events. A client attaches to events before fetching `/state`, buffers events while loading, ignores events at or below the returned `eventCursor`, then applies later events. Reconnect repeats this sequence; the stream does not replay durable events.
- Existing endpoints `/threads`, `/chat`, `/live`, `/runs`, and `/teams` remain compatibility interfaces while later phases migrate consumers.

### 12.2 Runtime reconciliation

- Codex `thread/list` and the current OpenCode session list remain external sources. Imported records use provider-scoped IDs and are upserted idempotently. The current Codex request returns at most 100 threads.
- Imported records are a history cache: items omitted from a provider's current list are retained. A successful refresh marks an active cached item absent from that listing `unknown`; a record active at companion shutdown is initially `interrupted` until a runtime refresh reports its current state.
- Team agent threads are tagged with `runId` and `agentRunId`. The general Sessions list filters them out and shows them only inside their cluster.
- A reconciliation pass on boot and on reconnect detects threads that exist in Codex but not in the store, and runs that the store thinks are active but the runtime has lost.
- A run that was active at shutdown is marked `interrupted`, not silently resumed. The user can retry it.

### 12.3 Persistence and restart

- Team rosters, runs, agent cards, rules, artifacts, and project memory survive restart.
- In-flight turns do not automatically resume. The app shows the last known state and offers retry.
- The queue survives restart. Queued teams are re-evaluated against actual capacity.

### 12.4 Migration

- The repo is not a git repository. There is no branch, diff, or rollback history. Migration must be code- and data-based.
- Existing threads are imported as single chats. No project is auto-created.
- Existing in-memory teams have no durable snapshot. They cannot be migrated; the app should not pretend they can.
- Schema changes use numbered migrations. Before changing a persistent journal mode or migrating an existing database, the companion creates a timestamped `.bak` beside it; a failed backup prevents the change from proceeding.

### 12.5 Testability

- The state machine is a pure module with unit tests for transitions: queued to starting to working to waiting to done, failure, stop, cancel, retry.
- Capacity and queue logic has table-driven tests for one-, two-, three-, and six-agent teams.
- A fake runtime emits fixture events so the UI can be tested without Codex.
- Memory tests cover the always-on cap, project isolation, rule approval, artifact staleness, and compaction re-injection.
- UI smoke tests cover Sessions and Chat showing the same state for the same run.

## 13. Non-goals

- Cloud sync or multi-user collaboration.
- Promoting a subagent to a main agent.
- Cross-project memory by default.
- Auto-loading full transcripts or old tool output.
- More than six main agents in a team.
- Replacing Codex or another provider runtime. Intelli-Link orchestrates; it does not reimplement the model runtime.
- A marketplace for teams or roles.
- Mobile layout parity in this phase.
- Inventing prebuilt role instructions that are not backed by installed skills.
- A billing system. Usage is displayed; charging is out of scope.

## 14. Success measures

- Sessions and Chat never disagree about whether a chat is working in the scripted state matrix.
- Every active run is visible in Sessions within two seconds of starting.
- Every completed cluster survives a companion restart with its cards and results.
- A team can be started from a chat in three user actions after the goal is typed.
- A queued team's message names the blocking run, required slots, and available slots in every capacity state.
- The always-on memory layer stays within its configured cap; an audit shows no automatic transcript load.
- Only approved artifacts are reused as-is; a changed file invalidates its approval.
- After a forced restart, no run remains stuck in `working`.
- A role with a missing skill is disabled with a visible reason; no role runs with invented instructions.
- Six main agents plus subagents can run without the UI blocking or misreporting state.

## 15. Draft delivery phases

Each phase ends with a gate. The next phase does not start until the gate passes.

### Phase 0: Canonical model and persistence

- Add the app-owned SQLite database and first `chats` / `companion_state` migration.
- Persist selected and companion-owned chats; import the current Codex and OpenCode thread listings idempotently as provider-scoped chat records.
- Add `/state` and transient `/events`; keep old endpoints as compatibility interfaces.
- No visible behavior change.

**Gate:** state-machine tests pass; existing chat and thread data load; restart preserves imported chats.

### Phase 1: One Sessions/Chat truth

- Make Sessions and Chat render from the canonical state.
- Add chat tabs/pages and the tab strip.
- Replace the provider-folder tree as the primary list with clusters, queue, projects, and chats.
- Show pinned completed clusters using the current team runs.
- Remove the split `state.chat` / `state.threads` working indicators.

**Gate:** the scripted state matrix shows identical state in both surfaces; opening a chat from Sessions does not lose the list; restart preserves the list.

### Phase 2: Teams as rosters

- Persist teams and team snapshots.
- Add inline formation in a chat.
- Enforce the six-main-agent rule, the 3+ exclusive rule, and the 2-agent three-team rule.
- Add the visible queue and automatic start.
- Add per-agent model and effort.
- Lock roster edits during an active run.

**Gate:** capacity tests pass for all team sizes; a queued team starts automatically; a roster edit during a run is refused with an explanation; restart preserves rosters and queue.

### Phase 3: Inline agents and subagents

- Render main-agent cards and nested subagent cards in the chat.
- Add per-agent composers and follow-up routing.
- Add subagent permissions, requests, and the five-per-agent limit.
- Add waiting states and parent-child summaries.
- Add budget display and subagent concurrency limits.

**Gate:** a parent can spawn a subagent and keep working; a message to a subagent routes through the parent; a completed cluster keeps its cards; no team member leaks into the individual session list.

### Phase 4: Projects and memory v1

- Add the project creation flow: name, color, instructions, uploads, folders, tools/web.
- Add the always-on instruction, rules, and memory index with the cap.
- Add on-demand topic files, decisions, facts, and artifact manifests.
- Add rule approval and artifact approval/staleness.
- Add compaction re-injection and transcript search.
- Enforce project isolation.

**Gate:** a project chat never reads another project's memory; the always-on layer stays under cap; an unapproved artifact is not reused as-is; a changed artifact loses approval; compaction keeps rules and the artifact manifest.

### Phase 5: Prebuilt rosters

- Add the six role clusters and seven prebuilt teams as manifests over installed skills.
- Validate skill paths at load and disable incomplete roles with a reason.
- Add duplicate/edit/revert.
- Add per-role default model, effort, and subagent toggle.

**Gate:** every enabled role resolves to real skills; a missing skill disables the role; a duplicated team does not modify the prebuilt source; a run uses its start snapshot.

### Phase 6: Hardening

- Restart recovery and interrupted-run handling.
- Event-stream reconnect and resync.
- Performance: large session lists, many events, long transcripts.
- Observability: run timeline, error surface, diagnostic export.
- Remove compatibility shims that are no longer needed.

**Gate:** forced-restart tests show no stuck runs; reconnect resyncs without duplicate cards; a 500-chat fixture renders Sessions without blocking; diagnostics identify a failed run without reading the source.

## 16. Known risks and questions for the review

These are the points most likely to break the model. The review should take a position on each.

1. **Too many nouns.** Chat, team, run, cluster, main agent, subagent, project, role. Can any be collapsed without losing the model?
2. **Persistence scope.** Is SQLite plus an event stream justified, or is a smaller persisted JSON store enough for a local desktop app?
3. **Resource blowup.** Six main agents times five subagents is thirty-six concurrent children. What is the real process and token ceiling on a local machine?
4. **Queue fairness.** Is first-in, first-out correct when a six-agent team can block three two-agent teams? Should the queue optimize for throughput or for the user's current task?
5. **"Individual chats are not blocked."** Does this conflict with a six-slot cap? Are chats truly outside the cap, or only outside the team queue?
6. **Memory noise.** Rule proposals and artifact approvals can become approval fatigue. What is the minimum viable approval surface?
7. **Stale artifacts.** Hash-based approval is correct but may be annoying for generated files that change constantly. Which artifact types deserve approval?
8. **Codex ownership.** Imported threads, team threads, and external edits can drift. What is the source of truth for a thread the user edits outside Intelli-Link?
9. **Migration without git.** A bad schema migration has no code rollback. Is a backup plus a forward-only migration enough?
10. **UX density.** Agent cards, subagent cards, composers, queue, tabs, and project context can overwhelm a small window. What collapses first?
11. **Prebuilt skill drift.** Skills move or change. How often is validation run, and what does the user see when a skill changes after a team is saved?
12. **Security.** Project folders, shell access, web access, and uploaded documents expand the attack surface. What is enforced server-side, and what is only hidden in the UI?
13. **Latency.** A local companion, SQLite, and an event stream add hops. What is the budget for a card appearing, a run starting, and a state update?
14. **Scope.** The draft has seven phases. Is there a smaller first release that proves the control-room model before project memory and prebuilt rosters?
