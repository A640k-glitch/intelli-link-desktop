# Intelli-Link Desktop — agent instructions

## Default engineering workflow

This repo uses Matt Pocock's engineering skills, installed in `.agents/skills/`. They are the default process for coding work here: load the matching skill before starting, and follow it instead of improvising. Trivial copy, formatting, and config edits don't need one.

| Work | Skill to load first |
| --- | --- |
| Build a feature or fix a bug | `tdd` |
| Diagnose something broken, failing, throwing, or slow | `diagnosing-bugs` |
| Design or reshape a module, interface, or seam | `codebase-design` |
| Name domain concepts; edit `GLOSSARY.md` or an ADR | `domain-modeling` |
| Review a diff before commit or PR | `code-review` |
| Write a PR body | `pr` |
| Settle a design question with throwaway code | `prototype` |
| Research a question against primary sources | `research` |
| Stress-test a plan or design | `grilling` |
| Edit a skill, `AGENTS.md`, or `CLAUDE.md` | `writing-for-agents` |

Build in vertical slices: a failing test, the smallest implementation that passes it, then refactor. Run `code-review` over the diff before committing.

Continue approved work in small, verifiable phases across sessions. Record the remaining risks and ask only when a decision changes scope or authority.

For UI changes inspect the rendered result at the reported pane width, including splits, long labels, zoom and live updates. Check nested scroll regions and control hit areas. Verify settings through persistence and provider dispatch. Distinguish simulated routes from live account checks. List any proposed feature or page removals before removing them.
