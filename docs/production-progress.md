# Production work sequence

This checklist maps the proposals in `production-plan.md` into finishable steps. Work on one numbered step at a time. Do not start the next step until the current step's checks pass and its remaining risks are recorded. The plan is a reference, not an instruction to adopt every technology or commercial recommendation without verification.

**Build rule:** Keep the existing 1.0.0 MSI as the latest build. Source changes may be checked without producing a new installer. A later build requires the owner's explicit authorization.

## Ordered steps

| # | Work | Completion check | State |
| --- | --- | --- | --- |
| 1 | Preserve the current build; move generated screenshots, logs, one-off root scripts and the older root executable out of the repo; ignore new root screenshots. | MSI hash matches its archive copy; moved files are present; build has not run. | Complete locally |
| 2 | Review the existing staged deletions and finish Git cleanup in small, scoped commits. | Only intended generated files leave tracking; source and installed artifacts remain available. | Complete locally |
| 3 | Add Windows CI for tests, syntax, and Rust checks. Keep installer creation for the later release step, subject to explicit build authorization. | Workflow passes on the remote runner without producing an installer. | In progress |
| 4 | Add a repeatable performance harness and record current baselines. | Cold start, theme/density, long transcript, stream frames, and memory results are reproducible. | Pending |
| 5 | Add automated layout coverage across the current pages and pane/window states. | Screenshot suite runs in under five minutes and catches a known layout defect. | Pending |
| 6 | Replace short UI polling with pushed events and one safety refresh. | Event contract and live behavior pass; no UI interval under 60 seconds remains. | Pending |
| 7 | Virtualize long transcripts and lists. | 2,000-message transcript meets the measured target without losing scroll or accessibility behavior. | Pending |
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
- Step 3 remains open until the Windows workflow runs successfully from the published source snapshot. The release workflow is manual, requires an explicit new-build confirmation, and creates a draft release; it has not run, so the existing MSI remains the latest build.
