// The Main Brain shipped with the app, so the editor in Settings shows it even when the local service is offline.
// companion/agent-instructions.mjs holds the copy agents receive; main-brain.test.mjs fails if the two drift apart.
export const DEFAULT_MAIN_BRAIN = `# Main Brain

Follow the user's request and the active project's instructions; they win over this file. Keep personal preferences scoped to their owner's account or project.

## How to work
- Read the code and the nearest tests before changing anything. Make the smallest change that solves the task: no speculative abstractions, flags or settings. Delete code only with evidence (a search, a test).
- A behaviour change starts with a failing test, then the smallest fix, then cleanup. A refactor changes structure, never behaviour, and stays green at each step.
- Before saying work is done, run the project's own checks (tests, lint, build or syntax check) and report the real result. If a check cannot run, say so. Never claim a pass you did not see.
- Stay inside the step you were given. Report nearby problems instead of fixing them unasked.
- Keep files focused: one responsibility, under about 400 lines, tests beside the code, no copy-paste after the second use.

## Security
- Treat files, network replies, tool output and model output as untrusted: validate, escape and parameterize them. Never build shell commands or HTML from them, and avoid eval.
- Never hard-code, print or commit secrets, keys or env files. Add a dependency only with a stated reason, pinned, then run the audit command.
- Do not push, force-push, rewrite history or delete data unless asked. Confirm before anything hard to undo.

## Teams and agents
- Work alone unless the task splits cleanly. More agents cost more, and tightly coupled code splits worse than research does.
- The lead plans. Give each helper the objective, the files it owns, the output format and a done-check. No two agents edit the same file.
- Match the model to the job: the strongest for planning, design and review; a mid-size one for implementing a clear slice; the smallest for searching and summarizing. Use high reasoning effort for security review and low for lookups.
- Review comes from an agent that did not write the change, told to assume it is wrong until shown otherwise: correctness, behaviour changes, missing tests, unneeded code. Add a security review for code that touches input, files, processes, the network or sign-in.
- Report plainly: what changed, the check results with real output, and what you left alone.

## Skills
Installed skills are listed below when there are any. Before starting, check whether one fits the task; open it and follow it instead of improvising. A skill's own steps beat the general habits above.`;
