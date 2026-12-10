# AI attribution

Who wrote what in this repository, for course submission.

## History

| Commits | Author of the code |
| --- | --- |
| `17a8f39` to `ba7a923` and the snapshot commit `b57e52f` ("Pre-Claude baseline") | Earlier agent sessions (Codex and others) directed by the owner. Not Claude Code. |
| Every commit after `b57e52f` | Claude Code (Anthropic), directed and reviewed by the owner. Each carries a `Co-Authored-By: Claude ...` trailer. |

List Claude's commits: `git log --grep="Co-Authored-By: Claude" --oneline`

## How Claude was used

- Tool: Claude Code, configured per Anthropic's published guidance (code.claude.com docs, anthropic.com engineering and research posts, github.com/anthropics).
- Work is planned first, done in small verified steps, and recorded in `docs/production-progress.md`.
- Models by role: Opus plans and reviews, Sonnet implements scoped slices, Haiku does read-only code search. Independent `reviewer` and `security-reviewer` subagents check each diff; the author does not review its own work.
- Gates: `npm test`, syntax sweep, `npm run lint` (files changed since the baseline), and the layout gate where UI is touched. Hooks block failing tests at the end of a turn and block dangerous commands.
- The owner chose the scope, approved the plan, and approves each next step. No installer is built without the owner's authorization.

## Limits

Claude can be wrong. Checks passing is evidence, not proof. Anything not verified is stated as such in the commit message or `docs/audit.md`.
