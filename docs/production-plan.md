# Intelli-Link: production readiness review and plan

Date: 2026-12-07. Based on the code in this repository as it stands today. All figures below were measured in this repo.

## 1. The verdict

**The foundation is right. The frontend and the release pipeline are not ready to sell.**

| Layer | Today | Verdict |
| --- | --- | --- |
| Desktop shell | Tauri 2 (Rust) on WebView2, 7 MB exe, LTO release profile | **Keep.** This is the right choice for a fast, small, sellable desktop app. |
| Companion | Node 22 sidecar, newline-delimited JSON over stdio, `node:sqlite` state | **Keep the design, restructure the code.** Stdio IPC with request multiplexing is correct. The 6,036-line `companion.mjs` is not. |
| Agent engines | Codex app-server, Claude Code CLI, OpenCode service | **Keep the adapter idea, harden the contract.** Wrapping official engines is the right bet. The licensing of subscription sign-ins is a business risk (section 5). |
| Frontend | Vanilla JS: `app.js` is 11,670 lines; 3 stacked CSS files, 14,480 lines, 4,418 `!important`, selectors like `html:not(#_):not(#__)…` | **This is the main problem.** It is why fixes keep breaking other things. |
| Design system | Tokens exist in `v2.css`, but three generations of styles override each other | **Rebuild as one layer.** The look is good; the CSS that produces it is not maintainable. |
| Tests | node:test over pure modules, 126 frontend tests plus companion tests | **Good habit, wrong coverage.** Logic is tested; layout, IPC and run lifecycle are not. |
| Release | One git commit, unsigned 221 MB MSI, no updater, no CI, no crash reports, no licensing | **Not sellable yet.** Every one of these is a blocker for paying users. |

Short version: do not switch to Electron, do not rewrite in another language, do not move to the cloud. Do restructure the frontend around one state store with components, collapse the CSS, turn the companion into a supervised run engine, and build the release pipeline. That is about 10 to 14 weeks of focused solo work, sequenced below so the app stays usable throughout.

## 2. What is good, and should not be touched

1. **Tauri + WebView2.** Electron would add 150 MB and 200+ MB RAM per window for nothing you need. Tauri's sidecar model, small binary and Rust process control are the right base.
2. **Stdio IPC with ids** (`call_companion` in `src-tauri/src/main.rs`). Requests are multiplexed through a pending map, events are pushed as `companion-event`. No open port in desktop mode. This is better than most competitors.
3. **SQLite for state** (`companion/state-store.mjs`). Correct choice for local durable state.
4. **Git worktrees per run** (`companion/agent-runs.mjs`). This is how parallel agents avoid trampling each other. Keep it and build on it.
5. **DPAPI-encrypted secrets** (`companion/secret-file.mjs`). Right protection on Windows.
6. **Pure, tested modules** such as `pane-layout.js`, `run-admission.mjs`, `schedule-clock.mjs`. These are the pattern the rest of the code should follow.

## 3. What is wrong, in order of damage

### 3.1 The frontend has no single source of truth (critical)

`app.js` mixes state, DOM building, polling, layout and event wiring in 11,670 lines with 866 DOM queries and 75 `innerHTML` writes. State lives in three places at once: the `state` object, `localStorage`, and the DOM itself (classes, `aria-pressed`, select values).

That is the root cause of the bugs this week:
- Density: the boot code applied `compact` after the buttons had already rendered `comfortable`.
- Settings selects: code set `select.value` directly, which fires no event, so the custom dropdown label kept showing the old choice.
- Pane resizing: the drag code read the *preferred* orientation while the layout used the *fitted* one.

Each fix was local and correct, and each was a symptom. In a component model where the view is a function of state, none of these bugs can exist. Without that, every new feature adds more of them.

### 3.2 The CSS fights itself (critical)

`style.css` (10,179 lines), `design.css` (1,521) and `v2.css` (2,780) are all loaded. The newest layer wins by specificity escalation (`html:not(#_):not(#__):not(#___):not(#____):not(#_____):not(#______)`) and 4,418 `!important`. Consequences:
- Any change can be silently overridden by an older rule, or silently override a newer one.
- Style recalculation costs 170 to 200 ms each time an attribute changes on `<html>` (measured earlier this session, about 10,000 DOM nodes). That is the density and theme "lag".
- No one, human or agent, can predict what a rule will do. This is why layout work keeps regressing.

### 3.3 Polling on top of events (high)

The app has a push channel (`companion-event`) but still runs at least 9 timers: approvals every 1.5 s, chat every 5 s, a general poll every 15 s, plus activity, voice, limits, providers and clock timers. With several agents running, this multiplies IPC traffic, re-renders and SQLite reads for no new information, and it is a real source of jank and battery drain.

### 3.4 The companion is one 6,000-line file (high)

Provider adapters, HTTP routes, run lifecycle, history import, accounts, terminals and voice all live in `companion.mjs`. The run engine needs to be the most reliable part of the product, and it is the hardest to reason about.

Specific risks for parallel and swarm runs:
- **One global limit of 8 runs** (`run-admission.mjs`), not per provider. Claude and OpenAI rate-limit separately; one limit is wrong for both.
- **No process-tree supervision.** A killed agent can leave child processes behind (shells, test runners, dev servers). On Windows this needs Job Objects.
- **No durable run state machine.** Runs are restored on start, but there is no single persisted lifecycle with heartbeats, retries and a clear "interrupted by crash" state.
- **DPAPI through PowerShell.** Each secret read or write starts PowerShell (300 ms or more). Fine once, slow under load.
- **`node:sqlite` is still marked experimental** in Node 22. It works, but pin the bundled Node version and test on every upgrade.

### 3.5 Shipping (blocker for selling)

- **221 MB MSI.** Bundled Node is 96 MB; the Codex binary and skills make up most of the rest. Large downloads lower conversion and make updates painful.
- **Unsigned.** SmartScreen will warn "Windows protected your PC" on every install. Many users stop there. Enterprise users cannot install it at all.
- **No auto-update.** You cannot fix a shipped bug without every user reinstalling by hand.
- **No crash or error reporting.** You will not know the app is broken until someone emails you.
- **No licensing or payments.**
- **Windows only.** Voice and some helpers are PowerShell. A large share of paying developer-tool users are on macOS.
- **Repository hygiene.** One commit holds everything, and the repo root contains about 50 screenshots, an `.exe`, logs and one-off scripts. No CI exists. The publisher field is a personal name.

## 4. Target architecture

```
┌──────────────────────── Tauri shell (Rust) ───────────────────────┐
│ window, updater, signing, crash reporter, Job Object supervisor   │
│ secrets via Windows Credential Manager / macOS Keychain (keyring) │
└───────────────┬───────────────────────────────────────────────────┘
                │ stdio NDJSON (keep), plus a binary event stream
┌───────────────▼──────────── Companion (Node, TypeScript) ─────────┐
│ api/        thin routes, schema-validated (zod)                   │
│ runs/       durable run engine: state machine in SQLite (WAL),    │
│             scheduler with per-provider limits and budgets,       │
│             heartbeats, retries, worktree manager, merge queue    │
│ providers/  one adapter per engine behind one interface:          │
│             codex-app-server, claude-agent-sdk, opencode, api-key │
│ swarm/      task graph, file ownership, coordinator/worker roles  │
│ events/     append-only event log, coalesced push to the UI       │
└───────────────┬───────────────────────────────────────────────────┘
                │ events (push only, no polling)
┌───────────────▼──────────── Frontend (Svelte 5 + Vite + TS) ──────┐
│ one store per domain (layout, chats, runs, settings)              │
│ components; virtualized transcripts and lists                     │
│ one CSS layer: tokens + @layer base, components, utilities        │
│ markdown + sanitize in a Web Worker                               │
└───────────────────────────────────────────────────────────────────┘
```

### Frontend framework recommendation: Svelte 5

- Compiles to small, fast DOM code with fine-grained reactivity. That suits streaming transcripts and many live run cards.
- Migration can be gradual: mount one component into the existing page, then the next. Your tested pure modules (`pane-layout.js` and the others) drop in unchanged.
- Smaller learning curve than React for one person. Agents also write it well.
- Choose React instead only if you plan to hire a team soon. Its hiring pool and ecosystem are larger, at the cost of more runtime and more re-render tuning.
- Do not choose a heavy UI kit. Your visual identity is a selling point; keep your own components on your own tokens.

### Companion: stay on Node, move to TypeScript

The official agent SDKs (Claude Agent SDK, Codex SDK) are JavaScript/TypeScript first. Rewriting the companion in Rust would cost months and put you behind each SDK release. Do move it to TypeScript and split it into modules. Rust should own only what Rust is better at: process supervision, secrets, updates and the window.

## 5. Business risks to settle before selling

1. **Subscription sign-ins.** The app drives Claude Code with a Claude subscription token and Codex with a ChatGPT sign-in. Provider terms on using consumer subscriptions inside third-party products change, and they have been tightened before. Before you charge money, read the current Anthropic and OpenAI terms for this exact use. Then make **API key** and **official SDK** paths first-class, and treat subscription sign-in as "use your own installed CLI". Get written confirmation from each provider if the product depends on it.
2. **Competition.** Claude Code desktop, the Codex app, Cursor, Conductor and others already run parallel agents. "A nicer UI over the same CLIs" is not enough to sell. Pick a wedge you can defend. Candidates from what you have already built:
   - multi-provider swarms in one view, with a merge queue,
   - local-first and private (no cloud, encrypted secrets),
   - scheduled and voice-triggered agents.
   Make one of them excellent before adding more.
3. **Liability.** "Full access" mode lets agents change and delete files. You need clear consent screens (you have some), a terms of service and an EULA that cover it, and default-safe settings.
4. **Brand and publisher.** Sign and publish as a company, not a personal name. This affects SmartScreen reputation, enterprise trust and liability.

## 6. The plan

Each phase ends with something that ships. Never break the running app: every phase uses strangler-style replacement behind the existing UI.

### Phase 0: Ground truth (week 1)

- Clean the repository: move screenshots, logs, one-off scripts and the `.exe` out; fix `.gitignore`; commit in small, meaningful steps from now on.
- Add CI (GitHub Actions, `windows-latest`): `npm test`, `node --check`, `cargo clippy`, a Tauri build on every push.
- Add a **performance harness**, scripted with Playwright against the preview server:
  - cold start to interactive,
  - theme and density switch time,
  - time to render a 2,000-message transcript,
  - frame time while 8 agents stream,
  - memory after 1 hour.
  Record baselines. Every later phase must improve them or hold them.
- Add a **layout regression suite**: the sweep this session ran by hand (every page × panel count × orientation × browser × sidebar × 4 window sizes) becomes an automated test with screenshot diffs. This alone would have caught every layout regression this week.

Exit: CI green, baseline numbers written down, layout suite runs in under 5 minutes.

### Phase 1: Stop the bleeding in the frontend (weeks 2 to 3)

- Replace polling with events. The companion pushes `run.*`, `chat.*`, `approval.*`, `provider.*` and `limits.*` events; the UI subscribes. Keep one slow 60 s safety poll only. Coalesce events per animation frame.
- Virtualize the chat transcript, the sessions list and the runs list. Only visible rows exist in the DOM.
- Move markdown parsing and sanitizing (`marked` + `DOMPurify`) into a Web Worker.
- Put `content-visibility: auto` on hidden views and off-screen cards.
- Stop toggling global attributes on `<html>` for density and theme. Switch CSS variables on one container instead, which removes the 170 to 200 ms recalculation.

Exit: no `setInterval` under 60 s in the UI; theme switch under 16 ms; 2,000-message transcript opens in under 150 ms.

### Phase 2: One design system (weeks 3 to 5, overlaps Phase 3)

- Write `tokens.css`: color, space, radius, type and motion tokens for Chalk, Graphite and Ink, plus density as token values.
- Use cascade layers: `@layer reset, tokens, base, components, utilities, overrides;`. Specificity hacks and `!important` are banned by a stylelint rule in CI.
- Port page by page into the new layer. Delete the matching rules from `style.css`, `design.css` and `v2.css` as each page moves, then delete the files.
- Container queries on every panel (you already use `v2-content-pane`). Every component has a documented minimum width that the pane layout respects.
- A component gallery page (you have `_design-preview.html`; formalize it) showing every component in every theme, density and minimum width. The layout suite screenshots it.

Exit: one CSS layer, zero `!important`, under 4,000 lines total.

### Phase 3: Frontend on components (weeks 4 to 8)

- Add Vite + Svelte 5 + TypeScript. Vite builds into `src-tauri`'s frontend dist.
- Build the stores first: `layoutStore` (panes, browser, sidebar), `settingsStore` (one persisted source for density, theme, startup view, permissions), `chatStore`, `runStore`, `providerStore`. Settings controls bind to the store. The desync bugs become impossible.
- Migrate in this order, each behind the existing shell:
  1. Settings (smallest, most state bugs),
  2. pane dock and browser layout (reuse `pane-layout.js` as is),
  3. runs board and run cards,
  4. chat transcript and composer,
  5. home, sessions, tools, voice, guide.
- Delete code from `app.js` as each part moves. Target: `app.js` gone by the end of the phase.

Exit: no file over 800 lines; every page is a component; the layout suite passes at every step.

### Phase 4: Reliable run engine (weeks 5 to 9, in parallel with Phase 3)

This is the core of "reliable agent runs, swarms, parallel sessions".

1. **Split `companion.mjs`** into `api/`, `runs/`, `providers/`, `history/`, `accounts/`, `terminals/`, `voice/`. Move to TypeScript as you go. Validate every IPC request and event with schemas.
2. **Provider adapter interface.** Every engine implements the same contract: `start`, `send`, `interrupt`, `resume`, `events`, `usage`, `limits`, `health`. Add a contract test suite that every adapter must pass, with a fake engine for CI.
3. **Durable run state machine in SQLite (WAL mode):** `queued → starting → running ⇄ waiting_input → finishing → done | failed | cancelled | interrupted`. Every transition is a row in an append-only `run_events` table. After a crash, the companion restores every run to a known state; nothing stays "running" forever.
4. **Scheduler.**
   - Per-provider concurrency limits, set from each provider's real rate limits and the user's plan.
   - Global CPU and memory budget, because each agent runs builds and tests.
   - Priority queue: interactive chats first, background runs next, scheduled runs last.
   - Token and cost budgets per run and per swarm, with a hard stop.
   - Exponential backoff with jitter on 429 and 5xx errors; switch to another account when one hits its limit (you already track accounts and limits).
5. **Process supervision in Rust.** Launch each agent inside a Windows Job Object (process groups on macOS), so cancel or crash kills the whole tree. Heartbeats every 5 s; a run with no heartbeat for 60 s is marked `interrupted` and offered a resume.
6. **Worktree manager.** One worktree per run (you have this), a cap on disk use, automatic cleanup of finished worktrees, and a **merge queue**: finished runs rebase onto the target branch one at a time, run the project's tests, and only then merge or open a PR.
7. **Secrets** through the OS store (Rust `keyring` crate: Windows Credential Manager, macOS Keychain). This removes the PowerShell call per secret.

Exit: a soak test that runs 20 agents across 3 providers for 2 hours, kills the companion twice and the app once, and ends with zero lost runs, zero orphan processes, and zero stuck `running` states.

### Phase 5: Swarms (weeks 9 to 11)

- **Task graph.** A swarm is a directed graph of tasks with dependencies, each assigned to a provider and model by role (planner, worker, reviewer, tester).
- **File ownership.** Before a worker starts, it declares the paths it will touch. The coordinator refuses overlapping writers or puts them in sequence. This is the main cause of swarm failure in practice.
- **Shared context** through a swarm scratchpad, not through each agent re-reading the repository.
- **Review gate.** Worker output goes to a reviewer agent (ideally another provider) and the test suite before the merge queue.
- **Swarm view.** Graph, per-task status, cost so far, and one button to stop everything.

Exit: a 6-agent swarm completes a real multi-file feature on a sample repo end to end, merged through the queue, with cost reported.

### Phase 6: Ship and sell (weeks 10 to 14, starting early)

Start Phase 6 items 1 to 3 in week 2; they take time to get approved.

1. **Code signing.** Azure Trusted Signing (cheapest current route for individuals and small companies) or an OV/EV certificate. Register a company as publisher.
2. **Installer and updates.** Switch the bundle from MSI to NSIS (per-user install, no admin prompt) and add the Tauri updater plugin with signed update manifests and staged rollout. Keep MSI as an extra target for enterprise.
3. **Download size.** Do not ship the Codex binary; detect the user's installed CLIs or download engines on first run, with checksums. Ship Node as a compressed sidecar or build the companion as a Node single executable. Target an installer under 60 MB.
4. **Crash and error reporting.** Sentry (Rust and JS SDKs), opt-in, with secrets and file paths scrubbed.
5. **Product analytics.** Opt-in and minimal: activation, first successful run, runs per week, swarm usage. Nothing about code or prompts.
6. **Licensing and payments.** A merchant of record (Paddle or Lemon Squeezy) handles global tax. Licence keys through Keygen or the merchant's own system. Offer a 14-day trial with an offline grace period, since the app is local-first.
7. **macOS build.** Tauri supports it. Replace PowerShell helpers (voice, power events, wake listener, secrets) behind small platform interfaces. Notarize with Apple.
8. **Legal.** Terms of service, EULA, privacy policy, and a clear agent safety statement for full-access mode.
9. **Docs and onboarding.** A website, a quick-start that reaches the first successful run in under 3 minutes, and troubleshooting for each provider.

Exit: a signed, auto-updating, paid build that a stranger can download, buy and run without talking to you.

## 7. Targets to hold the build to

| Metric | Target |
| --- | --- |
| Cold start to interactive | under 1.0 s |
| Settings change (theme, density) | under 16 ms, one frame |
| Transcript of 2,000 messages | opens under 150 ms, scrolls at 60 fps |
| UI frame time with 8 agents streaming | p95 under 16 ms |
| Idle CPU, app in background | under 1% |
| Memory after 1 hour, 8 agents | under 400 MB for the app (agents excluded) |
| Runs lost after a crash | 0 |
| Orphan processes after cancel | 0 |
| Installer size | under 60 MB |
| Layout regressions reaching users | 0 (layout suite in CI) |

## 8. What to stop doing now

- Stop fixing layout bugs by adding rules to `v2.css`. Each patch adds specificity debt. Until Phase 2 starts, every layout fix should come with a case in the layout suite.
- Stop adding features to `app.js` and `companion.mjs`. New features go in new modules with tests, even before the framework arrives.
- Stop committing screenshots and build output to the repository.
- Stop judging fixes by screenshots after the fact. The automated sweep should prove a fix before it reaches you.

## 9. Order of work if time is short

If only four weeks are available, do these, in this order:
1. CI with the layout suite and performance baselines.
2. Events instead of polling, plus a virtualized transcript.
3. Durable run state machine, Job Object supervision, per-provider limits.
4. Signing and auto-update.

Those four fix most of what users would feel (jank, stuck runs, orphan processes, scary installs) without the full frontend migration.
