# Abacus AI Agent: what it actually does, and what Intelli-Link should take from it

**Date:** 2026-11-26
**Scope:** Review of the Abacus AI Agent short "How to Build and Sell Full Apps With AI Agents Running Your Business 24/7, No Code Needed" (InsiderForce) and Abacus.AI's current public product pages, mapped onto Intelli-Link's existing architecture. Statements marked **inference** are recommendations, not vendor claims.

**Roadmap decision.** The user selected scheduled local runs as the first roadmap item. That establishes priority and authorizes completing the research. It does not authorize enabling unattended execution or changing an agent's permissions. This document is an implementation proposal, not a claim that scheduled runs are built.

## Evidence from the original Short

The original English YouTube automatic captions and an independent local transcription of the saved MP4's audio agree on the sequence below. Frames sampled at five-second intervals show a mixture of product screens, animated agents, adverts and notifications. OpenCode's saved clip is 85.31 seconds long, with SHA-256 `6622229e8ae0bbbc12dc7369281158ed70518af567f30c0b48b489d901763ade`. [InsiderForce's original Short](https://www.youtube.com/shorts/iL7T0P48i-A)

| Approximate time | What the narrator describes | What the images establish |
| --- | --- | --- |
| 0:00–0:14 | Selling apps while agents operate around the clock | Examples of mobile apps, an animated team and the Abacus product page. |
| 0:14–0:34 | A prompt produces an app with backend, hosting, login and payments | A prompt and previews illustrate app generation. A deployed URL, tested login and completed payment are unverified. |
| 0:38–1:00 | Agents fix bugs, research markets, create campaign assets, schedule posts, and contact leads through Gmail and LinkedIn | Screens, role illustrations and sample watch advertisements accompany the narration. The clip supplies no 24-hour run history or measured marketing outcome. |
| 1:00–1:08 | An order webhook triggers an invoice and a support agent drafts replies | An order notification illustrates the event. Delivery, retry handling and approval are unverified. |
| 1:09–1:25 | Access to more than 100 models costs $10/month | Logos and a price caption appear before the creator's call to action. |

## What the short claims

The description promises one subscription that can:

- build a full app from an idea: frontend, backend, database, hosting, login, payments;
- keep agents working around the clock to find and fix bugs;
- research markets, run marketing, post on a schedule, contact leads, and draft support replies;
- switch between 100+ models for about $10/month.

That is a bundle of five different products: an app generator, a cloud runtime, a scheduler, business connectors, and a model marketplace. The video presents them as one capability. The useful question for Intelli-Link is which of those five is worth building, not how to copy all five.

## What Abacus actually documents

Abacus.AI's Agent page and pricing page (accessed 2026-11-26) support the broad shape of the claims:

- **App builder:** "Create Full-Stack And Mobile Apps With Prompts", "Free Hosting And Database", Stripe-integrated sites, auth, roles and permissions.
- **General-purpose agent with a computer:** browser workflows, docs and slide generation, code changes, PR review, QA testing.
- **Scheduling and triggers:** scheduled browser workflows, webhook-triggered tasks, daily/weekly reports, "always-on" bug-fixing agents.
- **Connectors:** Gmail, Google Drive, Slack, Twitter/X, YouTube, GitHub, Jira, Salesforce, and others, usually through MCP or browser automation.
- **Self-improving agents:** persistent playbooks that accumulate what worked across runs.
- **Models and price.** Basic costs $7 for the first month, then $10 per month. It includes three AI Agent conversations and 20,000 credits per month. Pro costs $20 per month, removes the conversation restriction and lists 30,000 monthly credits. A specific workflow's continuous operating cost is unverified. [Abacus pricing](https://abacus.ai/pricing)

The important lesson is not the feature list. It is the packaging: Abacus sells an **outcome loop** (idea → running app → scheduled work → connectors → memory), not a chat box with tools.

## What Intelli-Link already has

| Capability | Current state | Where |
| --- | --- | --- |
| Multi-provider agents | Codex, Claude, and OpenCode through one local companion | `companion/companion.mjs`, `src/app.js` |
| Per-chat memory | Each chat/thread persists its own message history and provider thread ID in SQLite | `companion/state-store.mjs` |
| Folder-scoped work | Every chat and run is bound to a verified absolute folder | `executeNewChat`, `/folder/verify`, `launchRun` |
| Parallel work | Codex checks eight active entries in its own map and attempts eviction at 40. The other-provider launcher checks both maps before optional asynchronous worktree setup. These checks do not reserve a shared slot. | [Codex runs](../../companion/agent-runs.mjs) · [Companion dispatch](../../companion/companion.mjs) |
| Teams | One reviewer plus up to four workers on separate Git branches | `startTeam` in `agent-runs.mjs` |
| Skills, tools, MCP | Real library folders, MCP servers listed as tools, editable manifests | `/capabilities`, Settings → Tools & Skills |
| Approvals and permissions | Ask/auto/full modes, read-only reviewer role, workspace-write sandbox | `permissionSettings` in `agent-runs.mjs` |
| Voice | Wake word plus optional local transcription | `companion/voice_capture.py`, `/voice` |
| Usage and rate limits | Provider usage notices and reset times | `renderUsage` in `src/app.js` |
| Runs UI | Live run cards, command output, interrupt, team view | `src/agent-runs.js`, `#view-runs` |

The missing foundation is a durable record of when a task was due, whether a provider was dispatched, and what happened. Existing chat history cannot account for missed or skipped work. The desktop process shuts down its managed companion on exit. [SQLite store](../../companion/state-store.mjs) · [Desktop lifecycle](../../src-tauri/src/main.rs)

## Gap map

| Abacus capability | Intelli-Link today | Gap | Worth copying? |
| --- | --- | --- | --- |
| Prompt-to-app with DB/auth/payments | Coding agents can build any stack in a local folder | Guided scaffold, local preview, deploy handoff | Partly. Do not host or process payments. |
| Always-on agents | Runs exist but are manual and in-memory | Scheduler, persistence, restart recovery | **Yes, first.** |
| Webhook and file triggers | None | Trigger intake and dedupe | Yes, second. |
| Self-improving playbooks | No run memory beyond chat history | Per-schedule notes and injection | Yes, third. |
| Business connectors | MCP tools are available but generic | Curated connector setup and draft-first approvals | Yes, later. |
| 100+ models for one price | Bring-your-own provider subscriptions | No bundled marketplace | No. Different business model. |
| Cloud hosting and payments | Local-first desktop app | Nothing | No. Conflicts with the product's privacy stance. |

## Recommended first slice: scheduled runs

### Why this one

- It is the smallest feature that turns Intelli-Link from "an agent I open" into "an agent that keeps working".
- It reuses the Runs UI, the SQLite store and the provider launch paths. Codex and Claude/OpenCode dispatch through different functions. A common reservation and an explicit unattended policy must cover each supported path. [Companion dispatch](../../companion/companion.mjs) · [Runs UI](../../src/agent-runs.js)
- It is useful immediately for developer work: nightly tests, dependency audits, PR review, docs freshness, release checks, changelog drafts.
- It creates the substrate for triggers and playbooks, so later slices do not need a second execution path.

### User story

> As an Intelli-Link user, I can mark a task as repeating (for example, "run the test suite and report failures every weekday at 08:00"), see when it will run next, pause it, run it now, and read the result later.

### Scope for the first vertical slice

- Persist schedules and occurrence history in the existing local SQLite database. Run the scheduler only in the desktop companion while Intelli-Link is running. The Tauri shutdown path terminates that companion. Do not promise execution during app exit, sleep, or hibernation.
- Add a Scheduled section to Agent runs, which is the existing launch and monitoring surface. Support create, edit, pause/resume, archive, Run now, and history. Preserve ordinary run cards and link each occurrence to the existing run ID while that card exists.
- Start with daily and weekly wall-clock schedules in an explicitly selected IANA time zone. Defer intervals to a later slice. They are easy to misinterpret across sleep, missed ticks, and time-zone changes.
- Restrict the first slice to the Codex adapter, after it has a dedicated unattended policy. A schedule stores provider, model, reasoning effort, folder, task, and policy version as an immutable execution snapshot. Claude and OpenCode remain unsupported for scheduled execution until each adapter's permission, recovery, and stop behavior is demonstrated.
- Each enabled schedule is an explicit recurring authorization to consume the selected provider's usage. Show the selected provider, daily cap, and next occurrence before enabling. Never create or enable a schedule as a side effect of a chat, a completed run, app startup, sign-in, or reopening a folder.
- A manual Run now is one occurrence and does not shift the next timed occurrence. Use an idempotency key so double-clicks and request retries cannot dispatch it twice.
- The first profile is read-only repository reporting. Explain that read-only workspace access does not make model inference free. Model requests can still consume the user's Codex allowance.
- Schedules and occurrence history survive companion restart. Missed occurrences are coalesced, never replayed in a burst. A global Pause all control prevents new dispatches immediately.
- Require a per-schedule failure limit and show blocked, skipped, interrupted, and completed outcomes in history.

Out of scope for the first slice: webhooks, file watchers, external notifications, connector actions, and playbook memory.

### Data model

Add schedules and occurrence tables through the store's schema migration (the current schema is version 1). Preserve its backup-before-migrate behavior. The schema must persist a schedule-definition snapshot for each occurrence, an idempotency key, the resolved due instant, and its result status. Use a nullable run ID because run cards currently exist only in memory and are evicted.

```sql
CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  cwd TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  task TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  cadence_kind TEXT NOT NULL,        -- daily | weekly
  time_of_day TEXT,                  -- HH:MM local
  days_of_week TEXT,                 -- comma-separated 0-6 for weekly
  timezone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  last_run_id TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id),
  occurrence_key TEXT NOT NULL,
  due_at TEXT NOT NULL,
  run_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  trigger TEXT NOT NULL,             -- schedule | manual
  state TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  summary TEXT,
  error TEXT,
  UNIQUE(schedule_id, occurrence_key)
);
```

Archive a deleted definition so its history remains readable. Store a compact definition snapshot and final result with each occurrence. History must open after a live run is evicted or the definition is edited. Keep output retention bounded and redact secrets using the existing companion rules. Command transcripts should not be copied wholesale into schedule history.

### Companion API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/schedules` | List schedules with next/last run and state |
| POST | `/schedules` | Create a schedule |
| POST | `/schedules/update` | Edit a schedule |
| POST | `/schedules/archive` | Stop future dispatch and keep history |
| POST | `/schedules/toggle` | Pause or resume |
| POST | `/schedules/run` | Run now, bypassing the clock |
| GET | `/schedules/history?id=...&cursor=...` | Paginated execution history |

Extend the existing Runs snapshot with origin metadata and keep scheduled definitions and history in separate endpoints. Do not store occurrence history in the current in-memory run map.

### Scheduler behavior

- One timer in the companion, ticking every 30–60 seconds. Do not create a timer per schedule. Reconcile due work at startup and when the timer fires. Respect app shutdown and global pause.
- Atomically claim each due occurrence and advance the schedule in the same SQLite transaction. Insert the occurrence under its unique occurrence and idempotency keys before dispatch. Never hold a SQLite transaction open across provider calls. Allow only one active occurrence per schedule.
- A crash after dispatch but before acknowledgment can leave provider execution uncertain. Reconcile from a stable provider run ID when available. Otherwise show an interrupted result and require an explicit rerun. This bounds duplicate effects at the cost of a possible missed execution.
- If the active-run cap is reached, do not queue a backlog. Record a `skipped` history row with a reason and move `next_run_at` forward.
- On companion startup, do not replay missed occurrences. For the first release, skip all missed timed occurrences, record how many were missed, and compute the next future wall-clock occurrence. This avoids unexpected credit use on sign-in or app restart. A grace-run policy can be considered later as a separately enabled feature.
- Preserve the configured wall-clock time and zone for daily or weekly runs. Proposed DST rule: move a nonexistent wall time to the first valid local minute and choose the first occurrence of an ambiguous time. Advance to a future occurrence after coalescing.
- Pause the schedule after two consecutive failures and surface the reason. Do not automatically retry a failed occurrence.
- Add a common run reservation before dispatch. The current Codex launcher caps its own in-memory run map at eight, while provider runs have a different active-run check and teams start multiple runs sequentially. A scheduler-only counter would not protect the existing runtime cap. Reserve and release slots across manual, team, provider, and scheduled launch paths.
- A schedule's run must carry a distinct origin (`schedule:<id>`) so the run card can show why it started.

### UI placement

Keep the existing visual language and navigation. Do not add a new top-level page.

- **Agent runs page:** add a "Scheduled" section above the run list. Each card shows title, folder, cadence, next run, last result, an enable toggle, and overflow actions (Run now, Edit, Delete).
- **Run dialog:** expose "Schedule this task" as a separate deliberate action. Do not start a run and silently create a recurring authorization from one checkbox. Reuse the run's folder, task, provider, model, and effort as prefilled values, and require review of cadence, time zone, limits, and policy before the user enables it.
- **Completed run card:** add "Schedule this task" as a secondary action that opens the reviewed schedule form. It must not enable the schedule immediately.
- **Status:** a scheduled run that is working uses the same state dot and "Working" label as any other run. No new badge treatment.

### Proposed permission policy for unattended work

The current Codex `POST /runs` route replaces its input permission mode with the interactive library setting. The Claude/OpenCode path launches through a separate session adapter. Define and test a dedicated unattended policy at each provider and tool boundary before exposing that provider for schedules. [Companion routes](../../companion/companion.mjs) · [Codex sandbox policy](../../companion/agent-runs.mjs)

- Recommended pilot: one read-only repository report, with no unattended write, outbound tool or connector permission. Codex is a candidate because its runner configures a sandbox explicitly. Disable unsupported adapters for this profile. A model may need provider connectivity even while workspace commands and tools have network access disabled.
- Decide separately whether a later release should offer workspace writes or connected-account actions. Global interactive permissions must never silently widen a saved schedule. If a task needs approval, record a blocked result with a reason.
- To limit accidental consumption, begin with a cap of one occurrence per schedule per local day and a global cap of three scheduled dispatches per local day. Show these caps before the user enables scheduling. Treat the values as product defaults to confirm during implementation.
- A global "Pause all scheduled runs" control lives next to the Runs page heading.
- Scheduled runs may not create new schedules, change their own permission mode, or delete runs.
- Bind the schedule to the user-selected canonical folder and revalidate it at dispatch. The existing folder verifier checks directory existence and read/write access. It does not establish an authorization allowlist.

### Acceptance criteria

1. Creating a daily 08:00 schedule in a folder stores it and shows the next occurrence in the selected local time zone.
2. "Run now" creates a normal run linked to the schedule and records a history row.
3. Restarting the companion preserves the schedule, its enabled state, and its next occurrence.
4. A missed daily run does not replay three times after a long shutdown; it runs at most once and rolls forward.
5. A busy runtime records a visible "skipped: runtime busy" result instead of silently dropping the run.
6. Pausing or archiving stops future dispatch. Previous results open from durable snapshots after desktop restart and live-card eviction.
7. A schedule pauses after two consecutive failures and shows why.
8. With a real supported provider, the read-only task reports on a disposable repository and cannot write files, invoke an undeclared connector or use outbound tool traffic. Changing the interactive global setting does not widen the schedule.
9. Competing ticks, a retried Run now request and a forced restart between claim and acknowledgment each produce at most one provider dispatch per occurrence. Uncertain dispatches have a visible outcome.
10. With seven slots occupied, a timed run and a manual run competing for the last slot cannot produce nine active runs. A second occurrence of an active schedule receives a visible overlap result.
11. A populated version-one SQLite fixture migrates without losing chats or settings. The packaged desktop runs one scheduled report, displays its result after restart, and shows the next due time after pause/resume. Closing the desktop suspends scheduling under the proposed uptime contract.
12. A task submitted during schedule creation stays a draft until the user reviews cadence, time zone, task, folder, model, usage caps, and read-only policy, then explicitly enables it.
13. Pausing globally or per schedule before a due occurrence prevents dispatch. Resuming computes the next eligible future occurrence and does not replay paused occurrences.
14. Closing Intelli-Link or sleeping through a due time does not cause a run at sign-in or wake. History shows the occurrence as missed and the next future time.
15. Spring daylight-saving gaps run at the first valid local minute. Autumn repeated wall times dispatch exactly once. Changing the selected time zone preserves intended wall-clock time and shows the recalculated next occurrence before saving.
16. Run now shortly before a timed occurrence creates its own idempotent occurrence and leaves timed cadence unchanged. While an occurrence for that schedule is active, Run now is disabled.
17. Double-clicking Run now, retrying a timed request, or firing two scheduler ticks cannot duplicate provider dispatch.
18. A schedule at its daily limit is skipped with a visible reason. A fourth global scheduled dispatch in one local day is skipped. A timed dispatch competing with a manual run for the last runtime slot cannot exceed the shared active-run capacity.
19. Each occurrence uses the saved model and reasoning effort, a new thread, the canonical saved folder, and the fixed unattended policy. Changing interactive Codex permission to Full access does not widen a schedule.
20. Approval requests, denied permissions, missing folders, provider sign-out, rate limits, provider crashes, and interrupted dispatches do not silently retry. History identifies the failure and applies the failure-pause policy.
21. After two consecutive failures, a schedule pauses. A success resets the failure count. Resuming a paused schedule does not replay either failed occurrence.
22. Archiving prevents future dispatch while history remains openable after restart and live-run eviction.
23. History states that each occurrence starts fresh without prior thread memory. The user can open previous results.
24. If the installed Codex runtime cannot prove the saved read-only policy, schedule creation or enablement is unavailable with an explanation. It never falls back to interactive permissions or Full access.

### Test plan

- Use an injected clock to test daily and weekly calculation, week/year boundaries, DST gaps and folds, clock jumps in both directions, time-zone changes, and next occurrence after pause/resume.
- Exercise the UI as a user. Create a draft, review effective policy and usage limits, cancel without enabling, enable, edit, pause, resume, run now, inspect missed and failed results, then archive while retaining history.
- Inject double-clicks, duplicate requests, competing ticks, pause changes, sleep/wake gaps, missing folders, sign-out, rate limits, provider crashes and runtime-cap exhaustion. Assert exact dispatch counts and visible status.
- Test migrations with populated version-one SQLite data and shutdown/restart with the packaged desktop companion. Confirm startup never dispatches missed work.
- Use a fake provider for persistence and idempotency, then a disposable repository with the installed Codex runtime to verify the fixed read-only policy. The fake does not verify provider billing or sandbox behavior.

## Later slices in proposed order

### 2. Triggered runs

Add file-watch and local webhook triggers on top of the same schedule/run tables.

- File watch: run when a path changes, debounced.
- Webhook: `POST /triggers/:id` with a per-trigger secret, localhost only, rate-limited and deduped.
- Git poll: run when the branch head changes, without requiring a hosted webhook.
- Every trigger produces the same history row and run card as a scheduled run.

A local event source depends on the durable occurrence and dispatch path. Verify that duplicate events and bursts of file changes produce one linked result. The packaged desktop uses private stdio. A remote Jira or order event needs separately authorized authenticated ingress or outbound polling with a delivery cursor, deduplication and retry handling. A localhost endpoint alone cannot receive a vendor webhook. [Companion transport](../../companion/companion.mjs) · [Abacus event examples](https://abacus.ai/teams/agent)

### 3. Playbook memory

After each scheduled run, write a short entry to a per-schedule playbook:

- what changed,
- what worked,
- what failed,
- open risks,
- links to artifacts by path or run ID.

Inject the last N entries (bounded, for example 20 lines or 4 KB) into the next run's task. Store it under `CODEX_HOME/intelli-link/playbooks/<schedule-id>.md` so it is inspectable and editable, following the two-tier memory pattern in `docs/research/claude-project-memory.md`.

This milestone depends on stable run results and artifact references. An acceptance check should edit then remove a scoped note and inspect the next run's context in each case. Measure outcome changes on repeated tasks before making a learning claim.

### 4. Connector packs with draft-first approvals

Do not build a bespoke integration for every SaaS. Use MCP servers, which Intelli-Link already lists and edits.

- A "Connector" is an MCP server plus credentials plus an allowlist of actions.
- Outbound actions (email, social post, CRM update) create a draft in an approval queue. Nothing sends until the user approves.
- Inbound actions (read inbox, read calendar, read issues) can run unattended if the connector is read-only.
- Start with GitHub, Gmail, Google Calendar, Slack, and a generic webhook. Add CRM and support tools only when a user asks.

Start with one credentialed workflow, such as a support draft, after the action boundary is tested. Bind approval to the exact draft and recipient. Verify revocation blocks new actions, and that retry after an ambiguous send yields one delivery or a visible unresolved state. [Abacus support and connector examples](https://abacus.ai/teams/agent)

### 5. Guided app starter and deploy handoff

The coding agents can already build an app. The missing parts are the first five minutes and the last five minutes.

- A "New app" flow with a few templates (static site, React + API, Tauri desktop, Python API) that creates the folder, initializes Git, scaffolds, installs, and runs the test command.
- A local preview action that starts the dev server and shows the URL.
- A deploy checklist generated into the repo (environment variables, build command, database migration, auth callback URLs).
- Optional Stripe test-mode setup instructions. Do not become the payment processor or the host.

The starter depends on a supported template and toolchain and can be prioritized independently of triggers. Verify creation, tests and preview from a new folder. If deployment, login or checkout are offered, verify the public URL, auth callback and test-mode transaction in the user's deployment account.

## What not to copy

- **Cloud hosting and payments.** They conflict with Intelli-Link's local-first promise and add compliance burden.
- **A bundled 100-model marketplace.** Intelli-Link's advantage is using the provider subscriptions the user already pays for.
- **Unattended full-access autonomy.** The Abacus demo is compelling precisely because it hides the permission and cost decisions. Intelli-Link should surface them.
- **"Self-improving" as a marketing claim.** Implement playbooks and measure outcomes; do not claim learning without evidence.
- **A new navigation silo for automation.** Schedules belong in Agent runs, next to the work they produce.

## Positioning

Abacus sells a cloud operating system for a small business: bundled models, hosted apps, connectors, and a scheduler for one monthly price. Intelli-Link should sell the opposite: **the private, local operator for your own repos and workflows**, using the provider accounts you already have, with every action visible on your machine.

The first slice that makes that positioning real is scheduled runs. It is small, useful, and it turns the existing run system into a platform for triggers and playbooks.

The user selected scheduled local runs as the first feature and confirmed this first-release behavior:

- Run only while the desktop companion and computer are awake. Skip occurrences missed during app exit, sleep, or companion shutdown.
- Support daily and weekly schedules in a selected local time zone. On a spring DST gap, run at the first valid local time after the gap. On an autumn repeated time, run once at the first occurrence.
- Cap at one timed run per schedule per local day and three scheduled dispatches total per local day.
- Pause a schedule after two consecutive failures. Do not retry failed occurrences automatically. Explain the failure and wait for the user to resume.
- Use a fresh Codex thread for each occurrence. Earlier history is visible to the user but is not silently injected into the next occurrence.
- Restrict scheduled work to a fixed, read-only workspace policy that does not inherit interactive Full access. Run now is separate and subject to the same caps. Keep the timed occurrence on its cadence. Disable Run now while that schedule is already running.

Every schedule remains disabled until the user explicitly reviews and enables it. The remaining implementation gate is demonstrating the exact Codex read-only sandbox boundary on the installed Windows app. If the runtime cannot enforce it, scheduled execution stays unavailable.

## Fit with the current app infrastructure

### Existing seams to reuse

- The desktop launches the companion over private stdio, and the shutdown path stops that companion. The browser preview starts a separate loopback companion. Keep the scheduler inside the companion process so both modes exercise one scheduler implementation, but clearly label preview behavior and require its service to remain alive.
- The companion opens one SQLite store at the Intelli-Link library path. state-store.mjs currently has schema version 1 and takes a backup before migrating an existing database. Add schedule tables to this migration path instead of creating a second database.
- POST /runs is the existing standalone-run seam. It verifies inputs and routes Codex to launchRun, while Claude and OpenCode use launchProviderRun. A schedule must not call these adapters until a provider-specific unattended policy is passed explicitly.
- GET /runs, the work monitor and its polling already render live run snapshots. Add origin metadata and durable history retrieval. The live run maps are memory-only, have bounded retention, and are not suitable as the schedule ledger.
- Tauri embeds companion source files through COMPANION_FILES. Every new companion module must be added there or the packaged desktop will differ from the preview.
- The desktop requires no inbound HTTP listener. Scheduled dispatch is clock-driven inside its existing companion. Do not add an internet-reachable scheduler endpoint.

### Required implementation seams

1. Persistence. Extend the SQLite store with transactional schedule CRUD, occurrence claiming, idempotency, history paging, failure counters and global-pause state. Preserve backup-before-migrate and migrate a populated version-one database.
2. Policy boundary. Add a scheduled-run entry point that cannot inherit the interactive Codex permission mode. Construct a fixed, versioned unattended policy and pass it down to launchRun and both thread/start and turn/start. If the exact permissions cannot be represented or verified for an installed runtime version, disable schedule creation for that runtime. Never fall back to interactive Full access.
3. Admission and concurrency. Replace separate provider-local active counts with a companion-owned reservation covering manual Codex runs, provider runs, teams and schedules. Reserve before worktree setup or asynchronous provider launch. A team should reserve its complete worker plan or fail cleanly before starting a partial team. Release exactly once on every terminal path.
4. Dispatch lifecycle. Claim an occurrence transactionally, then dispatch outside the database transaction. Persist provider run/thread identity as soon as returned. After a crash between dispatch and receipt of that identity, mark the outcome uncertain and require a user decision. Do not auto-retry an uncertain occurrence.
5. Clock and restart. Persist the IANA time zone and compute next future wall-clock instants. On startup, mark elapsed occurrences missed and advance without dispatching them. A timer wake after computer sleep uses the same skip-and-advance rule.
6. UI. Put schedules on Agent runs. Keep create/edit separate from the immediate Run action. Show provider, model, task, folder, local time zone, next occurrence, daily caps, permission profile, last outcome, pause control and global pause state. Explain possible provider usage before enabling.
7. Result lifecycle. Persist a summary and definition/policy snapshot with every occurrence. The live run card may disappear after existing in-memory eviction, but the occurrence and result remain accessible from schedule history. Each occurrence should use a fresh thread initially. Disclose that memory does not carry between scheduled occurrences.
8. Packaging and recovery. Include new modules in COMPANION_FILES, start one scheduler per companion, make migrations idempotent, and verify lifecycle in the installed desktop. Restart restores definitions and history but does not automatically execute due work.

### Boundaries and non-goals

- Daily and weekly local schedules can run while the app and machine are awake. Windows sleep, app exit, and companion shutdown pause execution. Show this before enabling.
- A read-only workspace sandbox constrains local tools, not the provider's model request. Every scheduled execution can consume provider allowance. Hard caps and explicit opt-in are required.
- Full access is an interactive permission mode. A schedule stores a separate policy identifier and never inherits or widens from Codex, Claude, or OpenCode settings.
- A schedule is a recurring authorization from the user. The agent cannot create schedules, modify its own policy, trigger work beyond its saved cadence, or enable itself.
- The user retains global Pause all, per-schedule pause, run cancellation, and a visible stop action. A started task remains under the existing provider cancellation path.

### Resolved contradictions from the earlier draft

- Desktop-only operation is the first-release contract, matching companion shutdown behavior.
- Provider launchers do not share a concurrency limit today. A common reservation is prerequisite work.
- Schedules are archived rather than hard-deleted, so history survives.
- Run now is one idempotent occurrence and does not modify timed cadence.
- Missed work never auto-runs on startup. This protects against unexpected usage.
- Failure pause is consistently two consecutive failures. Daily caps are consistently one per schedule and three globally as conservative proposed defaults.
- Intervals and file/webhook triggers are later work. First acceptance covers daily and weekly wall-clock schedules.

## Sources

All accessed 2026-11-26.

1. [InsiderForce Short, English audio, automatic captions and video description](https://www.youtube.com/shorts/iL7T0P48i-A)
2. [Abacus AI Agent product and workflow examples](https://abacus.ai/teams/agent)
3. [Abacus.AI plan entitlements and pricing](https://abacus.ai/pricing)
5. Intelli-Link code: `companion/agent-runs.mjs`, `companion/state-store.mjs`, `companion/companion.mjs`, `src/agent-runs.js`, `src/app.js`.
6. Intelli-Link research: `docs/research/claude-project-memory.md`.
