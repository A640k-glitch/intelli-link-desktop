# Claude project memory and long-context management

**Date:** 2026-11-23
**Scope:** Primary-source review of how Anthropic's products store project context, carry memory across conversations, and manage long contexts. Covers the current version of Claude Projects, chat memory, Claude Code memory/compaction, and API memory/context tools. All sources accessed 2026-11-23. Statements marked **inference** are analysis for Intelli-Link, not Anthropic guidance.

## What Claude Projects do (documented)

The current version of Projects describes them as "self-contained workspaces with their own chat histories and knowledge bases" [1]. Each holds **project knowledge** (uploaded documents, text, code, or other files) used across all chats in the project, and **project instructions** that tailor behavior for every chat [1][2]. Chats do not share conversation context: "Context is not shared across chats within a project unless the information is added into the project knowledge base" [2].

On paid plans, when knowledge approaches the context limit, Claude automatically enables RAG (up to 10x capacity) and uses a "project knowledge search tool" to retrieve only relevant information; it can revert to in-context processing below the threshold [3]. Chunking, embeddings, ranking, and the exact threshold are not documented.

Each project has its own memory. Claude uses project memory plus account memory from outside projects, but "not memory from other projects"; new memory is saved to the project [4]. "To keep a project's memory fully separate, turn off 'Use account memory'" [4]. Memory can be disabled per chat before the first message; incognito chats neither use nor feed memory [4]. Deleting a project deletes its memory [4].

In the new Projects beta, a project is one coordinating conversation that starts parallel threads, each a separate session with its own context window beginning with the project's files, instructions, and memory [9]. Memory is files indexed by `MEMORY.md`: every cloud thread reads the index at start and opens other files when needed [9]. Instructions are capped at 16,000 characters [9]. "Threads compact automatically, and the conversation works from recent messages, recent threads, and project memory rather than its full history" [9].

## Claude chat memory (documented)

Claude "saves memory as a set of individual topics as you chat, rather than summarizing conversations after they end" [4]. Topics cover role, projects, professional context, people and places, communication and technical preferences, and ongoing work [4]. Each project has separate memory [4].

Users can read, edit, or delete topics in Settings > Your Claude; changes apply to every conversation, and users can also ask Claude to remember or forget [4]. **Pause** keeps existing memory but stops using or creating it; **Reset** permanently deletes all memories, including project memories [4]. Memory can be turned off for one chat only before its first message; the chat remains in history and searchable [4]. Incognito chats are excluded from history and memory [4]. Some data is never saved, including government ID numbers, criminal history, financial account numbers, and immigration status; sensitive topics require an opt-in [4]. Deleting a conversation does not delete memory entries generated from it [4].

## Claude Code memory and compaction (documented)

CLAUDE.md loads in four scopes, broadest first: managed policy, user (`~/.claude/CLAUDE.md`), project (`./CLAUDE.md` or `./.claude/CLAUDE.md`), and local (`./CLAUDE.local.md`) [5]. Files are concatenated, not overriding; root-to-cwd ordering applies, and subdirectory files load on demand when Claude touches a file there [5]. `@path` imports expand inline, resolve relative to the importing file, recurse up to four hops, and do not reduce context cost [5]. External imports in project files trigger a one-time approval [5]. Anthropic recommends under ~200 lines per file and skips files over 4 MiB; HTML comments are stripped [5]. CLAUDE.md is delivered as a user message after the system prompt, so compliance is not guaranteed [5].

`/memory` lists and opens these files and toggles auto memory [5]. Auto memory is Claude-written (`user`, `feedback`, `project`, `reference` notes), skips what the code or CLAUDE.md already covers, and lives per repository at `~/.claude/projects/<project>/memory/` [5]. At start, only the first 200 lines or 25KB of `MEMORY.md` load; topic files are read on demand [5]. Main-conversation auto memory is not loaded into subagents, except forks [5].

Every session starts fresh; Claude Code compacts automatically near the limit [5][7]. `/compact` accepts a focus, `/autocompact <tokens>` changes the trigger, `/clear` resets between tasks, and `/rewind` summarizes part of the conversation [6]. After compaction, Claude Code re-injects the system prompt/output style, project-root CLAUDE.md and unscoped rules, auto memory, skill descriptions, the plan, and git status, and re-reads up to five recently modified files (over 5,000 tokens becomes a path reference) [6]. Early instructions can still be lost, so persistent rules belong in CLAUDE.md or a "Compact Instructions" section [7]. `--continue`/`--resume` appends to a session; `--fork-session` copies its history [7].

Subagents run in their own context window with custom prompts, tools, and permissions; the main conversation gets only a summary [8]. Built-in Explore and Plan skip CLAUDE.md and the git snapshot; forks inherit the parent conversation [8]. Frontmatter supports `omitClaudeMd`, `autoCompactWindow`, and a `memory` scope [8].

## API memory/context tools (documented)

**Memory tool.** Claude creates, reads, updates, and deletes files under `/memories` via `{"type": "memory_20250818", "name": "memory"}` [10]. It is client-side: Claude requests operations and the application executes them against storage it controls [10]. Claude checks memory before a task; the API adds a system instruction to view memory first and record progress because "your context window might be reset at any moment" [10]. Retrieval is just-in-time [10]. Recommended safeguards include blocking path traversal, capping file sizes, and expiring old entries [10]. The documented multi-session pattern uses an initializer session for a progress log and feature checklist, later sessions that read them, and end-of-session updates; completion requires end-to-end verification [10].

**Context editing (beta).** Server-side strategies clear the oldest tool results (optionally tool calls) or earlier thinking blocks, replacing them with placeholders; the client keeps the full history [11]. Clearing invalidates the cached prefix, which `clear_at_least` amortizes [11].

**Compaction (beta).** Server-side compaction replaces older turns with a model-written summary, with no client summarization code [12]. On-demand compaction lets the app choose when to summarize and optionally keep recent turns or run in the background; threshold compaction triggers at a configured token count [12].

**Prompt caching.** Caching is prefix-based in `tools` → `system` → `messages` order [13]. Default TTL is 5 minutes, with a 1-hour option; writes cost 1.25x or 2x base input and reads 0.1x with model exceptions [13]. Changing a cached block invalidates that level and everything after it; the lookback window is 20 blocks [13].

Anthropic's context-engineering guidance: treat context as finite, expect "context rot," seek "the smallest possible set of high-signal tokens," retrieve just-in-time via lightweight identifiers, and use compaction, note-taking, and subagents for long-horizon work [14]. Claude Code is a hybrid: CLAUDE.md up front, glob/grep on demand [14].

## Patterns worth adopting for Intelli-Link (**inference**)

1. **Two-tier memory.** Keep small human rules always loaded; keep agent notes in an index plus on-demand topic files, as CLAUDE.md/auto memory and the new Projects `MEMORY.md` do [5][9].
2. **Cap the always-on layer.** Anthropic caps `MEMORY.md` at 200 lines/25KB and puts detail in topic files [5]; Intelli-Link should enforce an equivalent budget.
3. **Store decisions and pointers, not transcripts.** Compaction preserves decisions and drops redundant tool output [14]; project memory is for requirements, decisions, and pitfalls [9]. Reopen artifacts by path/ID instead of pasting old copies.
4. **Switch to retrieval at a threshold.** Mirror Projects' move to a search tool when the corpus outgrows the context budget [3].
5. **Isolate by storage key.** Scope every lookup by project ID. Account memory crosses project boundaries by default [4], so choose the stricter default deliberately.
6. **Isolate workers.** Give each task a clean context and take back a summary [8]; keep raw tool output out of the orchestrator.
7. **Re-inject durable state after compaction.** Keep rules, index, plan, and an artifact manifest outside the transcript [6][9]; timestamp entries and verify artifacts before declaring done [5][15].

## What is NOT documented / open questions

Not documented in the primary sources reviewed:

- Projects RAG internals: chunking, embeddings, ranking, citation guarantees, exact threshold.
- How chat-memory topics are ranked or budgeted per conversation.
- Whether project knowledge is versioned, deduplicated, or conflict-resolved.
- An artifact approval/status model. Team/Enterprise documents view/edit permissions [1], and new Projects uses pull-request review [9], but no artifact approval workflow is documented.
- A general "never reuse stale outputs" rule. Anthropic documents verification-before-completion and reading current state (progress file, git log, tests) [15], and warns compaction can lose early instructions [7], but states no such general rule.
- Per-item cross-project memory sharing; only account-level crossing is documented [4].
- The auto-compaction prompt and exact thresholds, which vary by model and configuration [6].
- A public API for auditing memory outside the UI.

## Sources

All accessed 2026-11-23.

1. "What are projects?" Claude Help Center — https://support.claude.com/en/articles/9517075-what-are-projects
2. "How can I create and manage projects?" Claude Help Center — https://support.claude.com/en/articles/9519177-how-can-i-create-and-manage-projects
3. "Retrieval augmented generation (RAG) for projects" Claude Help Center — https://support.claude.com/en/articles/11473015-retrieval-augmented-generation-rag-for-projects
4. "Use Claude's chat search and memory to build on previous context" Claude Help Center — https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context
5. "How Claude remembers your project" Claude Code Docs — https://code.claude.com/docs/en/memory
6. "Explore the context window" Claude Code Docs — https://code.claude.com/docs/en/context-window
7. "How Claude Code works" Claude Code Docs — https://code.claude.com/docs/en/how-claude-code-works
8. "Create custom subagents" Claude Code Docs — https://code.claude.com/docs/en/sub-agents
9. "Let Claude coordinate ongoing work with Projects" Claude Code Docs — https://code.claude.com/docs/en/claude-projects
10. "Memory tool" Claude Platform Docs — https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
11. "Context editing" Claude Platform Docs — https://platform.claude.com/docs/en/build-with-claude/context-editing
12. "Compaction overview" Claude Platform Docs — https://platform.claude.com/docs/en/build-with-claude/compaction
13. "Prompt caching" Claude Platform Docs — https://platform.claude.com/docs/en/build-with-claude/prompt-caching
14. "Effective context engineering for AI agents" Anthropic Engineering, Sep 29, 2025 — https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
15. "Effective harnesses for long-running agents" Anthropic Engineering, Nov 26, 2025 — https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
