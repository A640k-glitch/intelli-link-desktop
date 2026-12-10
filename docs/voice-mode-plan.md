# Intelli-Link Voice Mode — plan (Gemini, vendor-provided access)

**Status:** Draft for review. **Date:** 2026-12-07.

**Decisions taken:** the engine is **Gemini Live**; **users do not supply an API key** — Intelli-Link provides access through a **Voice Access Service built in this repo** (`voice-service/`); **beta has no daily minutes cap** (per-account usage is metered and a hard global spend cap is the backstop); the **existing composer mic starts Voice Mode on click**, with dictation on right-click/menu; writes are confirmed by default, with an **opt-in, chat-scoped trust mode**. This document reflects those decisions.

**Next:** confirm the auth mechanism and trust scope; Phase 0 can start without either, using a manually minted dev token.

## 1. The one-paragraph version

Voice Mode makes Intelli-Link a hands-free control room. You press the microphone that is already in every composer, the agent is live, and you talk to it the way you talk to ChatGPT voice: natural turns, interruptions, pauses, self-corrections. There is no new record button and no new orb to learn. It can see what you are doing in the app (open chat, running agents, pending approval, the setting you just changed), and it can act: open chats, start or steer agents, change cosmetic settings, answer approvals. The voice model is a fast **operator**, not the coding brain; Codex, Claude and OpenCode still do the work. The engine is **Gemini Live** over a direct WebSocket from the app. Because users do not bring a key, a tiny **Voice Access Service** you run holds the Gemini key and mints short-lived, single-use ephemeral tokens. Audio goes directly from the app to Google; it never passes through your servers. Delivery is phased behind a feature flag.

## 2. The access decision (read this first)

Gemini Live has two auth paths:

1. **Server-to-server:** the backend holds the API key and connects to Gemini. All audio must pass through that backend.
2. **Client-to-server with ephemeral tokens:** the backend mints a short-lived token, the client connects directly to Gemini. Audio bypasses the backend.

"Users don't need their own key" means **you** pay for and control access. There is no safe way to ship your long-lived Gemini key inside a desktop app — anyone can extract it from the binary, memory or traffic, then burn your quota or abuse your account. So the product needs a small service that holds the key and issues ephemeral tokens. That is the only new backend component, and it is deliberately tiny.

**Recommended: ephemeral tokens + direct WebSocket.**

```
App (Companion) ── HTTPS ──► Voice Access Service (holds GEMINI_API_KEY)
                                │  mints: uses=1, expires in 15 min,
                                │  constrained to model + audio config
                                ▼
App (WebView) ◄────────────── ephemeral token
      │
      └── WSS (audio + events) ──► Gemini Live
```

Why this is the right shape:

- **No key in the app.** The long-lived key lives only in the service's secret store.
- **No audio through your servers.** Better latency, lower bandwidth, and a strong privacy statement.
- **Short-lived tokens.** Single use, 15-minute expiry, and locked to the Live API model/config where the API allows it. Extracted tokens are much less dangerous than a long-lived key.
- **Per-user entitlement and usage control.** The service is where licensing, per-account metering, concurrency limits, revocation and abuse controls live. Beta has no daily minute cap; a global spend cap is the backstop.
- **Future-proof for paid tiers.** This is the first piece of the licensing system the production plan already says is missing.

**Alternatives, and why they are not the default**

| Option | Verdict |
| --- | --- |
| **Voice Access Service + ephemeral tokens** | **Recommended.** Small, controlled, audio direct, no user key. |
| **Firebase AI Logic + App Check** | No custom backend, but Live API support is **Preview**, App Check for a packaged Tauri webview is awkward (web attestation), usage metadata is limited, and it still needs Firebase Auth/quotas for entitlement. Keep as a fallback if you refuse to run a service. |
| **Server relay (all audio through your backend)** | Works and enforces minutes exactly, but doubles bandwidth, adds latency, makes you a processor of user audio, and costs more to run. Use only if token abuse becomes a real problem. |
| **Ship the Gemini key in the app** | **Rejected.** Trivially extractable; no quotas; account abuse; likely terms violation. |
| **Each user brings a key** | **Rejected by this decision.** It also breaks the "press record and it works" promise. |

### 2.1 Voice Access Service contract

Minimal v1:

```
POST /v1/voice/token
Authorization: Bearer il_live_<license-or-device-token>
Content-Type: application/json

{ "appVersion": "1.2.0", "platform": "windows", "model": "gemini-3.8-live" }

200 {
  "token": "auth_tokens/...",
  "expiresAt": "2026-12-07T18:15:00Z",
  "model": "gemini-3.8-live",
  "maxSessionSeconds": 900,
  "voicePresets": ["..."],
  "remainingSecondsToday": null
}
```

Rules:

- `uses: 1`, `newSessionExpireTime: now + 60s`, `expireTime: now + 15 min` (the audio-only session limit; extend only with context compression and a bigger token budget).
- `liveConnectConstraints` locks the model and the allowed config where supported.
- Auth is a **license key** (issued at purchase/beta) or a **device token** (registered with an invite code). Store only a hash server-side. The app stores the key sealed with DPAPI.
- Rate limits: token requests per minute and concurrent sessions per account. Sessions and minutes are metered per account from day one, but **beta does not cap daily minutes**; per-plan caps become a policy change, not a contract change.
- The service logs metadata only: account/device id, timestamp, app version, model, token id, IP (short retention). **Never audio or transcripts.**
- The service is stateless except for the account/usage table; deploy as a Cloudflare Worker + D1/KV, a small Node service, or a serverless function.
- A Google Cloud budget alert and a kill switch cap total spend even if per-account limits fail. During beta this is the primary spend control; `remainingSecondsToday` returns `null` until daily caps are introduced.

### 2.2 What "taken care of by me" needs to mean

Someone must own:

1. a Gemini API key on a paid tier (free-tier content may be used to improve Google products; paid tier is required for real user audio),
2. the token service deployment and its secret,
3. a usage policy: beta meters per account but does not cap daily minutes; a global spend cap and the Gemini project budget alerts are the backstop; paid-plan caps come after beta,
4. a revocation path (disable a license/device),
5. a spend cap and alerts.

**Decision:** build the minimal Worker in this repo (`voice-service/`) and wire licensing later. If an auth/licensing backend already exists by Phase 1, the endpoint moves there unchanged.

## 3. Target experience

1. You click the mic in the composer you are already using (or press `Ctrl+Space`).
2. A soft chime. The mic turns green, a slim live bar appears above the composer, captions read: **Listening**.
3. You: "What's going on with the auth test run?"
4. Agent, already aware of the Runs view and the failed run: "The auth test run failed two minutes ago. The login test timed out waiting for the redirect. Want me to open it?"
5. You: "Yeah, open it and ask Claude to fix it."
6. Agent opens the run, drafts the prompt, reads it back: "I'll send Claude: fix the redirect timeout in the login test, then run the auth suite. Send it?"
7. You: "Send it."
8. Agent: "Sent. Claude is working. I'll tell you when it's done." It keeps the conversation available; it does not block on the run.
9. You: "Switch to light theme." Agent: "Done." No confirmation for cosmetic changes.
10. Ten minutes later, the run finishes. Agent: "Claude finished. The auth suite passes. Want the summary?"

The same conversation handles: "Open the chat from yesterday about billing." "Change the density to compact." "Ask the reviewer agent what it found." "No wait — use the existing auth chat, not a new one." "Stop that run." "What am I looking at?"

**Principles**

1. **Press to talk, not always listening.** The mic is cold until you start a session. Optional wake word comes later.
2. **The voice model orchestrates; coding agents do the work.** It composes prompts, routes them, reads status and summarizes.
3. **See before act.** The operator reads structured app state; it never guesses what is running.
4. **Confirm writes, never permissions.** Prompting, starting, stopping, steering and approvals require spoken confirmation by default. The exception is **trust mode**: opt-in by click, scoped to one chat, visible, time-boxed and revocable. It can auto-send prompts in that chat but never answers approvals or changes permissions. Permission modes and destructive actions are refused and handed to a click-only Settings flow.
5. **Every action is attributable.** A local audit log records the utterance, tool, exact arguments, result and confirmation.
6. **Graceful degradation.** No entitlement, no network, or a provider outage ends the session cleanly; dictation and wake-word features keep working.

## 4. What exists today

| Area | Current state | Where |
| --- | --- | --- |
| Desktop shell | Tauri 2 + WebView2, Rust supervisor, private stdio NDJSON to the companion | `src-tauri/src/main.rs` |
| Companion | Node 22, one 5,876-line file; request/response plus a transient event stream | `companion/companion.mjs` |
| Agents | Codex app-server, Claude Code CLI, OpenCode; per-run worktrees; teams | `companion/agent-runs.mjs`, `src/agent-runs.js` |
| Chat state | Canonical chats in SQLite; `/state`, `/events`, `/threads`, `/chat`, `/feedback` | `companion/state-store.mjs` |
| Voice today | Windows wake word, chat dictation through the shared composer mic (Home, main chat, docked chats), optional local Whisper; browser `speechSynthesis` for replies | `companion/wake-listener.ps1`, `dictate.ps1`, `voice_capture.py`, `/voice` routes, `src/app.js` (`wireDictation`), `src/chat-pane.js` |
| Settings | localStorage keys (`il-*`), rendered into Settings pages | `src/app.js`, `src/settings-sections.js` |
| Security | Token on the HTTP bridge; DPAPI-sealed secrets; strict CSP | `companion/secret-file.mjs`, `src-tauri/tauri.conf.json` |
| Packaging | Rust `build.rs` embeds every **flat file** in `companion/` into the binary | `src-tauri/build.rs` |

Three constraints shape this plan:

- **No new runtime dependency in the companion** unless packaging changes. `build.rs` embeds flat files only. The Gemini design avoids new dependencies: the webview uses native `WebSocket` and `AudioWorklet`; the companion uses `fetch`.
- **The production plan says stop adding features to `app.js` and `companion.mjs`.** New work goes in new modules with tests.
- **There is already an entry point.** The mic in every composer becomes the way into Voice Mode; the Voice page orb stays as a secondary start surface and the settings/history home. Dictation moves one gesture away (right-click or a Settings preference) and remains the automatic fallback.

## 5. Architecture

```
┌──────────────────────────── Tauri window (WebView2) ────────────────────────────┐
│ Voice UI: composer mic, captions, voice picker, confirmation chips, privacy     │
│                                                                                 │
│  mic ─► getUserMedia ─► AudioWorklet (16 kHz PCM16) ─► WebSocket ─► Gemini Live │
│  speaker ◄─ AudioWorklet playback queue (24 kHz PCM16) ◄─ WebSocket ◄─────────── │
│                                                                                 │
│  filtered events + tool calls                                                    │
│        │                                                                         │
│        ▼                                                                         │
│  Tauri IPC (stdio NDJSON, existing channel)                                      │
└────────┼─────────────────────────────────────────────────────────────────────────┘
         ▼
┌──────────────────────────── Companion (Node 22) ────────────────────────────────┐
│ voice-access.mjs    calls the Voice Access Service, caches the token briefly      │
│ voice-session.mjs   session state machine, event filter, tool loop               │
│ voice-context.mjs   app snapshot builder, token budget, redaction                │
│ voice-tools.mjs     registry, schemas, risk policy, confirmations                │
│ voice-audit.mjs     append-only action log                                       │
│ existing modules    chats, runs, approvals, accounts, secrets                    │
└────────┼─────────────────────────────────────────────────────────────────────────┘
         │ HTTPS (token request only)
         ▼
┌──────────────────────── Voice Access Service (you run) ──────────────────────────┐
│ holds GEMINI_API_KEY · license/device auth · metering · revocation · spend caps  │
│ mints ephemeral tokens (uses=1, 15 min, model-locked)                            │
└────────┼─────────────────────────────────────────────────────────────────────────┘
         │ HTTPS (token minting only)
         ▼
                   Gemini Live API (audio + events)
```

### 5.1 Why WebSocket, not WebRTC

Gemini Live is WebSocket-first. It does not offer a client-side WebRTC endpoint; WebRTC is available only through partner integrations (LiveKit, Pipecat/Daily, Fishjam), which add a vendor and a relay. For a local desktop app, a direct WSS connection is simpler, cheaper and lower-latency than adding a media vendor. We keep the WebRTC option in the back pocket if audio quality or NAT traversal becomes a real problem.

### 5.2 Audio path

- **Capture:** `getUserMedia` with `echoCancellation`, `noiseSuppression`, `autoGainControl`, mono. Feed an `AudioContext({ sampleRate: 16000 })`; an `AudioWorklet` collects 20–40 ms frames and converts Float32 to Int16 little-endian. Send base64 PCM in Gemini `realtimeInput` messages.
- **Playback:** decode base64 PCM16 at 24 kHz into `AudioBuffer`s; schedule through a jitter buffer of ~80–120 ms. Clear the queue immediately on `interrupted: true`.
- **Metering:** `AnalyserNode` on input and output for the live waveform; no audio leaves that graph.
- **Barge-in:** local speech detection stops playback within 250 ms; send the Gemini interrupt signal; keep the partial caption marked interrupted.
- **Noise:** WebRTC-style AEC/NS/AGC constraints still apply to the mic stream even though we are not using `RTCPeerConnection`. Headphones remain the recommendation.
- **Chunking:** 16 kHz mono PCM16 is 32 KB/s; base64 is ~43 KB/s. At 40 ms chunks that is ~25 messages/s, well within a desktop WebSocket.

Phase 0 measures the real numbers: end-of-speech to first audio, playback jitter, CPU, and echo behavior with speakers vs headphones.

### 5.3 Event and tool path

The WebSocket carries JSON. The frontend filters before forwarding to the companion:

| Forwarded to companion | Kept in frontend |
| --- | --- |
| `speechStarted` / `speechEnded`-style VAD events | input/output meters |
| completed input/output transcripts | caption rendering, deltas |
| `toolCall` function calls | tool chips, confirmation UI |
| `usageMetadata` / turn completion | local cost estimate |
| `interrupted`, `goAway`, errors | UI state |

Volume is low — a handful of events per turn — so IPC stays quiet. The companion executes tools and returns `toolResponse`; the frontend sends it on the socket.

**Tool routing**

- **Native tools** execute in the companion against existing functions (`/chat`, `/chat/new`, `/runs`, `/teams`, approvals, SQLite).
- **UI tools** return a typed instruction to the frontend, which executes it through existing app functions (`navigate`, settings setters, pane operations) and acknowledges.
- **Confirmation tools** return a `confirmationId` and a spoken prompt. Exact arguments are stored server-side; approval executes the stored action, never a re-generated one.

### 5.4 Session management and limits

- Gemini audio-only sessions are limited to **15 minutes without context compression**. For longer sessions, configure `contextWindowCompression` (trigger/keep tokens) and session resumption. Compression adds a short latency bump when it fires; do not trigger it too often.
- Session resumption handles connection resets and `GoAway` signals. The app should reconnect transparently for a few seconds, then end gracefully with the transcript preserved.
- Default session budget: 10 minutes, with a visible timer and a "keep going" option. Hard cap from the token (15 minutes) and the service (`maxSessionSeconds`).
- Voice is set at session start; changing it applies to the next session.

### 5.5 CSP

Add exactly one host to `connect-src` in `src-tauri/tauri.conf.json`:

```
wss://generativelanguage.googleapis.com
```

No other external host is needed by the webview. The companion calls the Voice Access Service over HTTPS (Node, not CSP-bound). If a strict no-external-host rule is non-negotiable, the fallback is to let the companion hold the WebSocket and stream PCM over IPC; that costs latency and audio engineering, so it is a fallback, not the default.

## 6. Engine and voice choices

**Primary: `gemini-3.8-live`.** It is GA, recommended by Google for low-latency voice agents, and priced the same as the newer `gemini-4-live` (announced 2026-12-02). Evaluate `gemini-4-live` in Phase 0 for accent coverage, proactive behavior and language switching; pin whichever wins.

| Option | Fit | Notes |
| --- | --- | --- |
| **Gemini 3.8 Live** | **Primary** | Native audio, 30 HD voices, 24+ languages, VAD, interruptions, tools, transcriptions, session resumption, context compression |
| **Gemini 4 Live** | Phase 0 challenger | Newer, 70+ languages and live translation; same price; verify stability and proactive-audio behavior |
| **OpenAI Realtime** | Second adapter, later | Best turn-taking/semantic VAD; requires an OpenAI key (another service path); no user key either |
| **Pipeline (STT → LLM → TTS)** | Later "studio voices" | Exact male/female voice IDs (ElevenLabs/Cartesia); 1.2–2.5 s latency and more failure modes |
| **Local** | Offline fallback | faster-whisper + Kokoro/Piper; private and free per minute, but weaker accents and robotic voices |

**Voices.** Gemini offers **30 HD voices in 24 languages**. Audition the current list (`GET /v1beta/voices` or the docs) and ship four presets: two male-leaning, two female-leaning, each with a preview. Do not ship gender labels until a listening test confirms them; label by perceived presentation, not identity. Also expose language (`Auto` plus a list) and speaking rate.

**A practical caveat:** Gemini 3.8 Live has proactive audio and bills input while the session is listening. Test whether background conversation triggers responses. If it does, default to push-to-talk or a hybrid VAD gate, or switch to Gemini 4 Live if it exposes a proactive-audio control. This is a Phase 0 gate, not an assumption.

## 7. Conversation quality

### 7.1 Turn-taking and pauses

Gemini Live supports automatic VAD and hybrid/manual VAD.

- Start with automatic VAD, tuned for a longer silence window (roughly 600–800 ms) so "uhh", thinking pauses and self-corrections stay in one turn.
- If automatic VAD cuts people off, add a client-side hybrid gate: keep streaming audio through short pauses, and send `audioStreamEnd` only after a longer local silence (or when the user releases push-to-talk). This gives explicit control without changing the model.
- Expose "How quickly should it answer?" as Patient / Balanced / Snappy, mapped to the gate/VAD settings.
- Push-to-talk mode uses the same path with the gate held closed until the key is released.

### 7.2 Barge-in

When local speech is detected while the agent speaks:

1. stop/duck playback in the webview (target under 250 ms),
2. send the interrupt signal,
3. keep the partial caption visible but marked interrupted,
4. do not clear the user's audio buffer.

### 7.3 Accents, code-switching and product vocabulary

- Test a curated matrix: Indian English, Nigerian English, British, Australian, US, Spanish-influenced, Mandarin-influenced, fast/slow, quiet/loud.
- Enable **input transcription** for captions and the audit log; label it "best effort" (the model hears audio directly; the transcript is guidance).
- Configure language codes and custom vocabulary with product terms: Intelli-Link, Codex, Claude, OpenCode, worktree, approval, run, chat titles, folder names, model names.
- Allow `Auto` language and specific languages. Do not force English for code-switching users.
- On a misheard command, the correction path is conversational ("No, I said…"). The model should act on the correction, not repeat the mistake.

### 7.4 Change of thought

Keep the turn open through self-corrections (semantic behavior of the model + the hybrid gate). The system prompt says: *if the user corrects themselves mid-utterance, follow the final intent and do not act on the abandoned clause.* Tool calls happen after the turn ends, and write tools still require confirmation, so a half-formed first thought cannot silently execute.

### 7.5 Noise and multiple speakers

- Mic constraints as above; live input meter; one-click mute.
- Default push-to-talk for noisy rooms; confirmation for writes protects against a colleague's "yes".
- Speaker verification ("only my voice") is out of scope for v1; document it as a later security feature.

### 7.6 Spoken style

The system prompt teaches a voice persona, not a chat persona:

- 1–2 short sentences per turn, no markdown, no lists.
- Read back exact prompts before sending; summarize agent output instead of reading it. In trust mode, say what you are sending in the same turn, then send; never send silently.
- Never claim success before the tool result returns.
- Ask at most one clarifying question.
- If a task will take minutes, say so and release the conversation ("I'll tell you when it's done").
- Offer the next action, not a menu.

## 8. App awareness ("see everything you're doing")

Structured state first, pixels later. It is more reliable, cheaper and more private.

### 8.1 The context snapshot

The companion merges its own state (chats, runs, approvals, providers, accounts, usage) with a small UI digest pushed by the frontend. The model receives it through the `get_app_state` tool and a short version at session start.

| Field | Source | Budget |
| --- | --- | --- |
| Current view / settings section | frontend router | tiny |
| Theme, density, sidebar, open panes | frontend settings | tiny |
| Active chat: id, title, provider, model, state | companion + frontend | ~200 tokens |
| Last 6 messages of the active chat (truncated) | companion | ~600 tokens |
| Running agents: id, title, provider, state, elapsed, last line | companion runs | ~100 tokens each, cap 8 |
| Queue and pending approvals | companion | ~200 tokens |
| Composer draft (opt-in) | frontend | up to 400 tokens |
| Recent semantic UI actions (last 10) | frontend | ~150 tokens |
| Providers/models available and ready | companion | ~200 tokens |
| Recent usage / limits | companion | ~100 tokens |

Hard cap: **~2,000 tokens** for the snapshot after redaction. The system prompt and tools live outside this cap but should stay under ~2,500 tokens combined. If the budget is exceeded, drop messages before runs, and runs before the active chat.

### 8.2 Freshness

- `get_app_state` is a tool, called on demand. This avoids burning tokens on a constantly changing prompt.
- The frontend pushes a **digest** (view, active chat, draft, recent actions) when a voice session is active and something material changes, debounced to 500 ms. The companion caches it.
- The companion already receives run and approval events. It coalesces them (max 1 update per 2 s) and exposes them through the same tool.
- On session start, the snapshot is injected into the setup message; mid-session, the tool and `send_client_content` updates are the source of truth.

### 8.3 Recent actions

Add semantic instrumentation only at key sites: navigation, chat open/select, message send, run start/stop, settings change, approval decision. Each records `{at, kind, label}`. No keystroke logging, no global hooks, no scroll position.

### 8.4 Screen vision (later, on demand)

A `capture_screen` tool is valuable for "what's wrong here?" but not required for v1. Phase 2 spikes:

1. DOM capture (`html2canvas`/SVG foreignObject): cheap, no Rust, may miss WebGL (the Voice page orb) and native chrome.
2. Native window capture (`xcap`/Windows Graphics Capture in Rust): truthful, whole window, adds a dependency and permission surface.

If shipped: on-demand only, app window only, visible "looked at your screen" marker, image sent as a Gemini image input, never recorded to disk. No continuous screen streaming.

## 9. Action layer

### 9.1 Tool surface

| Tool | Risk | Execution | Behavior |
| --- | --- | --- | --- |
| `get_app_state` | read | companion | Snapshot + digest; optional detail selector |
| `list_chats` / `search_chats` | read | companion | Filter by title, provider, folder, recency |
| `get_chat` | read | companion | Metadata + last N messages |
| `list_runs` / `get_run` | read | companion | State, elapsed, last output, files changed if known |
| `get_pending_approvals` | read | companion | Approval id, kind, title |
| `open_view` | navigate | frontend | Home, Chat, Runs, Sessions, Settings section |
| `open_chat` | navigate | frontend + companion | Select and render an existing chat |
| `new_chat` | work | companion | Provider/model/folder; returns chat id |
| `draft_prompt` | write-draft | frontend | Insert text into the composer without sending |
| `send_prompt` | work | companion | Confirm, unless trust mode is active for this exact chat; target = active chat, chat id, or new chat |
| `start_run` | work | companion | Confirm always; task, provider, model, folder |
| `steer_run` / `stop_run` | work | companion | Confirm; exact run id |
| `answer_approval` | work | companion | Confirm; approve/deny an exact pending approval |
| `set_cosmetic` | cosmetic | frontend | Theme, density, speech rate, caption size |
| `set_voice` | cosmetic | frontend | Applies next session |
| `end_session` | session | frontend | Stops capture, closes the socket |

**Never exposed to voice in v1:** permission modes (ask/auto/full), sandbox changes, file deletion, worktree removal, account deletion, secret viewing, raw shell or file tools. If the user asks, the agent opens the relevant Settings page and says a click is required. This is a hard boundary, not a prompt instruction.

### 9.2 Confirmation protocol

1. Model calls a write tool.
2. Companion validates the schema, resolves the exact target, and returns `{ok:false, needsConfirmation:true, confirmationId, prompt}`. It stores the frozen arguments.
3. Model speaks the prompt and waits.
4. User says "yes" (or clicks the chip). Model calls `resolve_confirmation({id, decision})`; the companion executes the **stored** arguments and returns the result.
5. Anything else ("no", a change, silence for 30 s) cancels. The confirmation is single-use, bound to the session and a hash of the arguments.

This prevents two classic failures: the model re-generating a different prompt than the one the user approved, and an ambiguous "yes" applying to the wrong action.

**Trust mode (the only shortcut).** It is opt-in by **click**: "Don't ask again in this chat" on a confirmation chip, or Settings → Voice → Trust mode. Voice can never enable it, and saying "stop asking" opens the click prompt. Scope is one chat id for the current session, expiring at session end or 30 minutes, whichever comes first. The live bar shows a visible trust badge with a one-click revoke. It auto-executes `send_prompt` only, against the chat's provider/model/folder captured when trust was granted; if any of those change, trust drops. It never covers `start_run`, `steer_run`/`stop_run`, `answer_approval`, new chats, permissions or destructive actions. Every trusted send is audited with `trusted: true`.

### 9.3 Routing and validation

- Every tool has a JSON schema, a risk class, a timeout and a handler injected at construction (testable without network).
- Unknown tools, extra arguments, wrong types and stale ids are rejected with a model-readable error.
- UI tools are dispatched as `voice.action` events with a correlation id; the frontend acks within 10 s or the tool fails honestly.
- Native tools reuse existing companion functions; no duplicate implementations. If a function does not exist ("retry run"), add it to the run module with tests first.

### 9.4 Audit log

Append-only local log (`voice_actions` table or `activity.jsonl`): timestamp, session id, transcript turn id, tool name, **redacted** arguments, risk class, confirmation id/decision, `trusted` flag, result status, duration and a user-visible summary. The Voice settings page shows the last 50 actions with an "open chat/run" link.

### 9.5 Proactive narration

High-signal events only: run completed, run failed, approval requested, or a run the user explicitly asked to monitor changed state. The companion checks relevance (active chat/run or explicit watch), rate-limits (max 1 per 10 s, 3 per minute), and injects a short instruction. If the user is speaking, it queues until the turn ends. A "Speak progress" toggle turns it off.

## 10. UX

### 10.1 The composer mic is the entry point

There is no new record button and no new orb to learn. The microphone already in every composer is the way into Voice Mode:

| Composer | Existing id | Session target when pressed |
| --- | --- | --- |
| Home | `#home-mic` | A new chat using the Home composer's provider, model and folder |
| Main chat | `#chat-mic` | The open chat |
| Docked chat | each pane's `chat-mic` (via `wireDictation`) | That docked chat |

- **One shared session.** There is one Voice Mode session per window, not one per composer. The mic that starts it chooses the target; every other mic mirrors the live state.
- **Click toggles.** Clicking any composer mic starts the session; clicking any composer mic ends it. It is a global toggle, so two mics can never be hot at once.
- **Right-click or long-press → "Dictate instead".** Classic dictation stays one gesture away for anyone who wants it, and Settings → Voice → **Mic button action** can make dictation the primary behavior again.
- **Graceful fallback.** If Voice Mode cannot start — feature flag off, no entitlement, offline, WSS blocked — the mic runs dictation and explains why in one line. It never becomes a dead button.
- **The Voice page keeps its orb** as an alternate start surface and the home for history, settings and the privacy panel. It is no longer the only way in.

The button, the live bar and the accessible label move together:

| State | Mic button | Bar / caption | `aria-label` |
| --- | --- | --- | --- |
| Idle | Mic glyph | none | "Start Voice Mode" |
| Connecting | Soft pulse | "Connecting…" + cancel | "Connecting Voice Mode" |
| Listening | Green, live input level | "Listening" + live caption | "Stop Voice Mode" |
| Thinking / speaking | Subtle pulse | Caption; barge-in works | "Stop Voice Mode" |
| Muted | Slashed mic | "Muted" | "Unmute" |
| Working | Ring spinner | Chip naming the run or agent | "Stop Voice Mode" |
| Confirmation | Amber ring | Chip with the exact target + Confirm/Cancel | "Confirmation needed" |
| Trusted | Green ring + shield | "Trusted in this chat" + revoke | "Stop Voice Mode" |
| Error | Red ring, one beat | One sentence + Retry / Dictate | "Voice Mode error" |

**Targeting rules**

- The target is fixed when the session starts: a chat id, or "new chat" with the Home composer's provider/model/folder.
- Mouse navigation during a session does **not** silently retarget writes. The agent can see that the view changed, but every write names its target and asks for confirmation; under trust mode it still names the target in the same turn before sending.
- Voice can retarget explicitly ("open the billing chat", "use this chat"), which runs `open_chat` and updates the target.
- If a docked chat closes mid-session, the session survives; a write to the closed target fails with "pick a chat" instead of guessing.
- Starting Voice Mode stops the wake listener and any active dictation; starting dictation stops Voice Mode. This is the exclusive mic lease, enforced in one place.

### 10.2 Settings (Voice page)

Add to the existing Voice section:

- Engine: Gemini Live (default) / Local (experimental).
- Voice: 4 presets with male/female presentation and Preview; rate; language.
- Input: Hands-free / Push-to-talk; answer patience (Patient/Balanced/Snappy).
- **Mic button: Voice Mode (default) / Dictation.**
- Autonomy: confirm writes (default); trust mode is granted per chat from a confirmation chip or this page, never by voice.
- Output: Speak progress; caption size; auto-scroll.
- Session: max minutes, idle timeout.
- Privacy: what leaves the machine, a link to Google's policy, and a kill switch.
- Access: plan/entitlement status, usage today (no daily cap in beta), "manage license".

The existing wake word and dictation stay under "Classic voice" / "Dictation". The mic menu always offers "Dictate instead", so the old behavior is never more than one gesture away, and it remains the automatic fallback when Voice Mode cannot start.

### 10.3 Onboarding

First press of any composer mic:

1. Explain: "Voice Mode sends microphone audio to Google Gemini while the session is active. Your Intelli-Link key is never in the app; access is provided by your plan. It can see the app state described below and can act only after you confirm. Stop anytime."
2. Show the exact context fields, with a "preview what it sees" button.
3. Check entitlement via the Voice Access Service. If none, explain the plan and open Settings.
4. Mic permission check. If denied, use the existing `open_mic_privacy_settings` command.
5. Headphones recommendation.
6. Start. A quiet "Use dictation instead" link dismisses Voice Mode and runs the old dictation for anyone who pressed the mic expecting dictation.

### 10.4 Keyboard

- `Ctrl+Space`: start/stop Voice Mode. If focus is inside a composer, that composer supplies the target; otherwise the main chat does.
- `Ctrl+Shift+Space`: start/stop dictation in the focused composer (same as right-clicking the mic).
- `Esc`: stop playback, not the session.
- `Ctrl+M`: mute/unmute.
- `Shift+F10` on a focused mic opens the same mic menu, so the dictation fallback is keyboard-accessible.
- Global push-to-talk is later (Tauri global shortcut plugin), not v1.

## 11. Data, secrets, privacy

- **Gemini API key:** only in the Voice Access Service secret store (Cloudflare secret, environment variable or Secret Manager). Never in the repo, the app, logs or the webview.
- **License/device token:** stored in the app sealed with DPAPI (`secret-file.mjs`); sent only to the token service over HTTPS.
- **Ephemeral token:** short-lived, single-use, model-constrained; it lives in the webview only for the session. If extracted, it expires in 15 minutes and cannot be used for arbitrary Gemini models.
- **Audio:** goes directly from the app to Google. The token service sees metadata only (account/device, time, model, token id), never audio or transcripts.
- **Transcripts:** stored locally with the session record; not uploaded to Intelli-Link. Provider retention is governed by the user's Google/Gemini terms; link to them.
- **Audit:** records actions, not audio. Arguments are redacted.
- **No screen recording.** Screenshots, if added, are on demand and never persisted.
- **Marketing honesty:** Voice Mode is not offline or private in the local-first sense while active. Say exactly what leaves the machine.

## 12. Failure modes

| Failure | Behavior |
| --- | --- |
| No entitlement / spend cap reached | Explain access and the beta limit; the mic returns to dictation; text chat untouched |
| Token service down | Voice unavailable with a clear retry; the mic stays on dictation; report status; never fall back to a shipped key |
| Token expired / rejected | Re-mint once; if it fails, end gracefully |
| Google outage / rate limit | End gracefully, preserve transcript, show reset hint if known |
| Network drop mid-session | Stop audio, reconnect for a few seconds, then end; never leave the mic hot |
| WSS blocked by firewall | Explain the network requirement; offer dictation; consider the companion relay fallback later |
| Companion restart | Frontend sees `status running:false`, closes the socket, preserves the transcript |
| Mic permission denied | Open Windows privacy settings; keep dictation available |
| Echo/feedback | AEC on, prompt for headphones, auto-duck output; mute is one click |
| Proactive audio misfires | Default push-to-talk or hybrid gate; test Gemini 4 Live; allow mute |
| 15-minute session limit | Compress context or end cleanly with "start a new session"; never cut off mid-sentence without warning |
| Misheard write | Confirmation with frozen args; easy cancel |
| Tool timeout | Return an honest failure to the model; it says it could not complete the action |
| Two voice features at once | Exclusive mic lease; one wins or is refused with an explanation |
| Trust mode left on | An unattended chat could send something unintended | Visible badge, session/30-minute expiry, provider/model/folder change drops trust, one-click revoke, audited as trusted |

## 13. Module design

**Flat files in `companion/`** because `build.rs` only embeds flat files. Do not create `companion/voice/` until packaging changes.

### Companion (new)

| File | Responsibility | Interface (sketch) |
| --- | --- | --- |
| `voice-access.mjs` | Calls the Voice Access Service, validates the response, caches the token for the session | `requestToken({ license, appVersion, model }) → { token, expiresAt, maxSessionSeconds }` |
| `voice-session.mjs` | Session lifecycle, event ingestion, tool loop | `createVoiceSession({ access, tools, context, audit, now }) → { start(input), ingest(events), nudge(input), end(reason), snapshot() }` |
| `voice-context.mjs` | Pure snapshot builder, redaction, token budget | `buildContext({ native, ui, budget }) → { text, digest, dropped }` |
| `voice-tools.mjs` | Registry, schemas, risk policy, confirmation and trust stores | `createToolRegistry({ deps }) → { list(), validate(call), execute(call), resolveConfirmation(id, decision), grantTrust(scope), revokeTrust(scope) }` |
| `voice-audit.mjs` | Append-only log + query | `record(entry)`, `recent(limit)` |
| `voice-*.test.mjs` | Unit + contract tests with a fake access service and fake provider events | no network, no audio |

### Frontend (new)

| File | Responsibility | Interface (sketch) |
| --- | --- | --- |
| `src/voice/session.js` | WebSocket, session lifecycle, event filter, reconnect, metrics | `createVoiceSession({ api, invoke, onState }) → { start(options), stop(), mute(on), send(event), state() }` |
| `src/voice/audio.js` | `getUserMedia`, 16 kHz capture worklet, 24 kHz playback queue, meters, barge-in | `createAudioEngine() → { start(), stop(), play(pcm), interrupt(), level() }` |
| `src/voice/actions.js` | UI action registry backed by existing app functions | `createVoiceActions({ navigate, settings, chats, runs }) → { execute(action) }` |
| `src/voice/context.js` | UI digest + recent semantic actions + optional draft | `createContextDigest({ getState }) → { snapshot(), record(action) }` |
| `src/voice/mic.js` | Binds the Home, main-chat and docked-chat mics to one shared session; resolves the target; splits click (Voice Mode) from menu (Dictate instead); reflects state and labels | `wireComposerMics({ composers, session, dictate, preference }) → { refresh(), state() }` |
| `src/voice/ui.js` | Live bar, captions, chips, Voice page orb, settings bindings | `mountVoiceUI({ root, session, actions, context, mic })` |
| `src/voice/*.test.mjs` | Pure tests for digest, actions, mic binding, state rendering | no browser audio |

`wireDictation()` keeps the dictation implementation and gains only a returned controller (`start`, `stop`, `isActive`), an optional `onActivate` hook, and a registration call: every site (Home, main chat, each docked pane) registers `{ mic, input, form, target }` with `voice/mic.js`, where `target` is `{ kind: 'new' }` for Home or `{ kind: 'chat', chatId }` for a chat. Docked panes register on mount and unregister on close, so composers that appear later join the one session automatically. `app.js` gets the mount call and the existing setters/navigators passed into `voice-actions.js`; no voice feature logic lands in `app.js`. The three call sites stay where they are: `wireDictation($('#home-mic'), …)`, `wireDictation($('#chat-mic'), …)`, and `surface.wireDictation(ref('chat-mic'), …)` in `src/chat-pane.js`.

### Voice Access Service (new, separate deployable)

```
voice-service/
  src/index.mjs        POST /v1/voice/token, health, revoke
  src/auth.mjs         license/device verification, hashing
  src/usage.mjs        per-account metering, concurrency limits, optional caps
  src/gemini.mjs       ephemeral token minting, constraints
  src/store.mjs        D1/KV or SQLite-compatible adapter
  test/*.test.mjs      auth, metering, expiry, key-never-returned
  wrangler.toml        deploy config (or equivalent)
  README.md            secret setup, budget alerts, revocation runbook
```

This service is not bundled in the MSI. It is deployed once and versioned separately. Keep the endpoint contract stable; the desktop app treats it as an external dependency with a clear error state.

### Session state machine

```
idle → authorizing → connecting → listening ⇄ thinking ⇄ speaking
                       │            │
                       ├── muted    ├── tool-wait
                       │            │
                       └── working ─┘
                              │
                         ended | error
```

Rules:

- Audio is live only in `listening`, `thinking`, `speaking`, `working`; `ended`/`error` guarantees tracks stopped and the socket closed.
- A companion exit or window teardown forces `ended`; the mic is never left hot.
- `tool-wait` has a timeout; a hung UI action returns an honest error to the model.
- Confirmation pending is a flag, not a state; the conversation stays available.
- Trust is a scoped flag, not a state; it is dropped on session end, after 30 minutes, or when the target chat's provider/model/folder changes.

### Deep-module test

If `voice-session.mjs` were deleted, its complexity would reappear in `companion.mjs` and the frontend. It owns the state machine, event filtering, confirmations, context budget and audit. The frontend module owns media and UI and can be tested with a fake session. The seam is worth it.

## 14. Testing and metrics

### Automated

- **Unit:** state machine transitions, context budget/redaction, tool schemas, confirmation and trust-mode policy, audit entries.
- **Contract:** fake Gemini event fixtures (setup complete, VAD start/end, transcripts, tool call, interruption, usage, GoAway, error); every adapter/provider path must pass.
- **Audio:** resampler correctness (16 kHz), PCM encode/decode, playback queue scheduling, interrupt flush, no buffer growth over a 10-minute simulated stream.
- **Token service:** auth, metering, expiry, model constraints, key never in the response or logs, revocation.
- **Frontend pure tests:** digest, action routing, caption/chip rendering, state labels, mic binding (target per composer, one session, any mic stops, right-click dictation, unavailable fallback), trust badge and revoke.
- **Integration:** browser preview with a fake WebSocket transport and mock companion; simulate a full turn and a tool confirmation without audio. `npm test` (`node --test companion/ src/`) stays green.
- **Packaging:** `cargo clippy`, Tauri build, embedded file list check, packaged companion smoke test.

### Manual matrix (before each gate)

- 8 speakers × accents (Indian, Nigerian, British, Australian, US, Spanish-influenced, Mandarin-influenced, fast/slow).
- 3 environments (quiet room, office, cafe/TV).
- 10 scripted commands per speaker: read state, open chat, draft, send, start run, stop run, answer approval, change theme, self-correct, interrupt.
- Every entry point: start from Home, from the main chat, and from a docked chat; stop from a different mic; right-click dictation; start Voice Mode while dictation is active (and the reverse); Voice Mode unavailable (flag off, signed out, offline) falls back cleanly.
- Trust mode: grant by click, send without confirmation in that chat, change provider/model/folder and see trust drop, revoke mid-session, confirm it never covers approvals or permissions.
- 3 networks: home, office, hotspot (WSS blocked/unblocked).

### Metrics

| Metric | Target |
| --- | --- |
| Time from end of speech to first audio | p50 < 900 ms, p95 < 1.5 s |
| Barge-in stop | < 250 ms |
| False cut-in (agent interrupts user) | < 2% of turns |
| Accent matrix command success | > 95% |
| Tool call success | > 97% |
| Unauthorized writes | 0 |
| Wrong-target writes (from any composer) | 0 |
| Trust-mode scope violations | 0 |
| Stuck mic / orphan audio | 0 |
| Session drop rate | < 1% |
| Token service latency | p95 < 300 ms |
| Cost | measured; within the configured global spend cap |
| Context accuracy (12 scripted questions) | 12/12 |

Store per-turn metrics locally (session id, timings, usage, error codes) and show them in a debug panel. No audio/transcript upload without explicit opt-in.

## 15. Costs and budgets

Gemini 3.8 Live paid tier (Gemini Developer API):

| Meter | Price |
| --- | --- |
| Audio input | $3.00 / 1M tokens ≈ **$0.005/min** |
| Audio output | $12.00 / 1M tokens ≈ **$0.018/min** |
| Text input | $0.75 / 1M tokens |
| Text output (including thinking) | $4.50 / 1M tokens |
| Image/video input | $1.00 / 1M tokens ≈ $0.002/min |

The published per-minute rate is a floor, not the bill. Each turn re-processes the session context, so long conversations cost more. Illustrative numbers from published analyses: a 5-minute call with ~12 turns lands around **$0.19** (≈ $0.04/min); a 10-minute, 20-turn call without compression can reach **$0.50+**; context compression cuts that substantially (one worked example: ~$0.05–0.09/min). Proactive audio also bills input while listening.

Budget design:

- Default session: 10 minutes; hard token cap 15 minutes.
- Context compression on by default for sessions over ~5 minutes; tune trigger/keep values in Phase 0.
- Beta: **no daily minutes cap**. Every session is metered per account so a cap can be introduced later without a client change.
- A global monthly spend cap (Google Cloud budget + kill switch) is the beta backstop; alert thresholds at 50/75/90%.
- The app shows live usage and an estimated cost in the debug panel; Settings shows "unlimited during beta" instead of a countdown.
- The token service enforces token expiry and concurrent sessions; the app enforces session length; Google Cloud budget alerts + a project spend cap are the backstop.
- If precise minute enforcement becomes necessary (abuse), move to a relay or a media partner; do not rely on client self-reporting alone.

Rough monthly model (model only, no infra):

| Usage | Est. monthly |
| --- | --- |
| 100 users × 30 min | ~$150 (at $0.05/min) |
| 1,000 users × 60 min | ~$3,000 |
| 5,000 users × 60 min | ~$15,000 |

Price the feature accordingly, and add daily caps once real usage is measured. During beta the global spend cap is the only ceiling.

## 16. Delivery plan

Each phase is a vertical slice with a gate. Keep the feature behind `voiceMode` until Phase 3 passes. Do not break the running app.

### Phase 0 — Prove the pipe (2–3 days)

- Spike Gemini Live direct WSS with a manually minted ephemeral token (dev key in a local `.env`, never committed).
- Build the audio engine: 16 kHz capture worklet, 24 kHz playback queue, barge-in, meters; measure latency/jitter/CPU.
- Test semantic behavior: pauses, self-corrections, interruptions, background speech/proactive audio; compare `gemini-3.8-live` and `gemini-4-live`.
- Test the 15-minute limit, context compression, session resumption, GoAway.
- Test tool calling: `get_app_state`, a fake `send_prompt`, confirmation round trip.
- Test 8 accent samples; try custom vocabulary.
- Sketch the token service contract and a stub endpoint.
- Write `docs/research/voice-spike.md` with numbers and a 60 s recording.

**Gate:** a 10-minute conversation works end to end; p50 first audio < 1.2 s; barge-in works; VAD handles pauses/self-corrections; the key is not in the webview; a recommendation on model, VAD mode and compression settings.

### Phase 1 — Access + talk (5–7 days)

- Build the minimal Voice Access Service (`voice-service/`): license/device auth, usage metering, ephemeral token minting, revocation, tests, deploy runbook, budget alerts.
- `voice-access.mjs` + `voice-session.mjs` + fake access service; thin `/voice/state`, `/voice/start`, `/voice/end` routes.
- `src/voice/session.js`, `audio.js`, `mic.js`, `ui.js`; composer mic as the entry point (Home, main chat, docked chats, one shared session), live bar, captions, mute, stop, four voice presets (preview), entitlement onboarding, error states.
- Refactor `wireDictation()` into a controller: click goes to Voice Mode, right-click/menu and the Settings preference go to dictation; automatic fallback when Voice Mode cannot start.
- Session record in SQLite with transcript, duration, usage; Voice page history.
- Exclusive mic lease with dictation/wake word; feature flag.
- CSP change (one WSS host) and packaged WebView2 mic verification.

**Gate:** 10-minute session started from each composer (Home, main chat, docked chat), two accents, interruption and self-correction; clicking any mic ends the one session; dictation still works through the mic menu; no stuck mic; token service refuses missing/expired/revoked access; transcript survives app restart; tests green.

### Phase 2 — See (3–5 days)

- `voice-context.mjs`; `get_app_state` tool; UI digest + recent actions; redaction and budget tests.
- Proactive narration for run completed/failed/approval, with relevance + rate limits + toggle.
- Privacy panel: preview what the agent sees.
- Screen-capture spike; ship `capture_screen` only if the quality/privacy bar is met.

**Gate:** 12 scripted questions about the current view/chat/run/settings answered correctly; no invented states; updates visible within 2 s; snapshot stays under budget.

### Phase 3 — Act (5–8 days)

- `voice-tools.mjs` + `voice-audit.mjs`; UI action bridge; native actions reusing existing endpoints.
- Confirmation protocol + chips; frozen arguments; expiry.
- Trust mode: click-only grant from the chip or Settings, one chat, visible badge, session/30-minute expiry, revoke, provider/model change drops it.
- First tools: open view/chat, new chat, draft, send, run status/start/stop, approval, theme/density.
- Permission-changing requests refused and routed to Settings.
- Audit page with the last 50 actions.

**Gate:** 15 scripted commands; every write confirmed unless trust is explicitly on; a denied/cancelled confirmation executes nothing; trust never covers approvals or permissions and drops on target change; a failed tool is reported honestly; no permission change via voice; audit complete.

### Phase 4 — Polish (4–6 days)

- Voice catalog and persona tuning; answer patience; language auto; caption polish; echo/noise tuning.
- Cost tuning: compression settings, model choice, session budgets.
- Hotkeys; reconnect UX; session summary; "save transcript to chat".
- Optional wake word, still off by default.

**Gate:** 30-minute session (with compression/resumption), 3 accents, 95% command success, no audio glitches, internal listening score ≥ 4/5.

### Phase 5 — Harden and ship (4–6 days)

- Soak: 20 sessions, 1 hour each, network drops, token service restarts, Gemini 429/5xx, compression events.
- Cost meter and budget enforcement; support runbook; troubleshooting page.
- Privacy review and terms language; feature flag rollout; opt-in diagnostics.
- Packaging/CI: bundle smoke test, clippy, layout/perf baselines unchanged.

**Gate:** zero stuck mics/orphans, zero unauthorized writes, cost within budget, a stranger can enable Voice Mode and complete the first task without help.

**Total:** roughly 5–7 focused weeks for one developer, including the access service. The talk MVP (Phases 0–1) is about 1.5 weeks.

## 17. Risks and open questions

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| **You now run a small backend** | Token service availability and security become product dependencies | Minimal Worker, one endpoint, health checks, clear error state, budget caps |
| **Token abuse** | Ephemeral tokens are safer but still extractable; a user could burn minutes | License/device auth, concurrency limits, model-locked tokens, revocation, Google spend cap |
| **Proactive audio** | Background conversation may trigger responses and bills listening time | Phase 0 test; push-to-talk/hybrid gate; Gemini 4 Live comparison |
| **15-minute session limit** | Long work sessions get cut | Context compression + resumption; warn and continue in a new session |
| **Cost re-billing** | Long calls cost more than the headline per-minute rate | Compression defaults, session budgets, live cost meter, shorter replies |
| **CSP change** | One external WSS host is a visible security decision | Document it; ephemeral token; no long-lived key; optional companion-relay fallback |
| **Accents** | A demo that fails an accent loses trust | Curated matrix, custom vocabulary, Gemini 4 Live comparison, honest captions |
| **Misheard writes** | A wrong prompt/run could waste work or change code | Confirmation with frozen args, allowlist, no permission tools, audit |
| **Mic ambiguity** | People press the existing button expecting dictation and get a cloud session | "Dictate instead" in the mic menu, Settings preference, first-run explainer, automatic fallback, unmistakable live state |
| **Gemini Preview features** | Ephemeral tokens are Preview; API shapes can change | Pin versions, contract tests, adapter seam, monitor release notes |
| **Scope** | A new backend + a large feature on top of an already large production plan | Feature flag, phases, stop after Phase 3 if usage is weak |

Open questions:

1. **Auth:** license key, device token/invite code, or an existing account login?
2. **Trust scope:** one chat and `send_prompt` only (recommended), or also start/stop runs?
3. **Post-beta caps:** once real usage is measured, what daily allowance (if any) for free vs paid plans?
4. **Model:** accept `gemini-3.8-live` as the default, with `gemini-4-live` as a Phase 0 challenger?
5. **Privacy:** is "audio goes directly to Google, never through your servers" acceptable, with the token service seeing metadata only?
6. **Vision:** structured app state enough, or screenshots on demand?
7. **Wake word:** off by default in v1 (recommended), or required at launch?

## 18. Decisions and recommendations

Locked by this review: in-repo Voice Access Service, no daily cap in beta, Voice Mode on mic click, opt-in chat-scoped trust mode. The rest are recommendations to confirm during Phase 0.

| Decision | Recommendation |
| --- | --- |
| Engine | Gemini 3.8 Live (challenge with Gemini 4 Live in Phase 0) |
| Access | Voice Access Service built in this repo (`voice-service/`): Worker + D1/KV, one token endpoint, ephemeral tokens |
| Quota | No daily minutes cap during beta; per-account metering, global spend cap; add caps after beta |
| Transport | Direct WSS from the webview; audio never through your servers |
| Audio | 16 kHz PCM in, 24 kHz PCM out, AudioWorklet, jitter buffer, barge-in |
| Voices | 4 presets (2 male-leaning, 2 female-leaning), auditioned and language-aware |
| Context | Structured snapshot + semantic actions; screenshots on demand later |
| Entry point | The existing composer mic (Home, main chat, docked chats); one shared session; Voice page orb secondary |
| Dictation | Right-click/menu "Dictate instead", Settings preference, and automatic fallback; never removed |
| Actions | Confirm every write by default; click-only, chat-scoped trust mode for `send_prompt`; never permission/destructive tools |
| Mic | Voice Mode on click; click toggles a shared session with an exclusive lease; wake word later |
| Privacy | Explicit disclosure, metadata-only service, no background listening |
| Rollout | Feature flag until Phase 3 gate; internal dogfood before beta |

## Appendix — provider facts and code references

**Gemini Live facts (current as of 2026-12-07):**

- Ephemeral tokens (Preview): `POST https://generativelanguage.googleapis.com/v1beta/auth_tokens` with `x-goog-api-key`; response token used as `access_token` on `BidiGenerateContentConstrained`. Configurable `uses`, `expireTime` (default 30 min), `newSessionExpireTime` (default 1 min), `liveConnectConstraints`. Tokens are single-use and short-lived.
- WebSocket endpoints: standard API key via `?key=...`; ephemeral token via `BidiGenerateContentConstrained?access_token=...`.
- Audio: input raw 16-bit PCM, 16 kHz, little-endian; output raw 16-bit PCM, 24 kHz, little-endian.
- Models: `gemini-3.8-live` (GA, recommended), `gemini-3.8-live-extended-thinking`, `gemini-3.1-flash-live-preview`; `gemini-4-live` announced 2026-12-02, same audio pricing.
- Voices: 30 HD voices in 24+ languages; configure via `speechConfig`.
- VAD: automatic or manual/hybrid; `interrupted` signals; `audio_stream_end` for push-to-talk/hybrid.
- Session limits: audio-only 15 min without compression; context window compression and session resumption for longer; `GoAway` handling.
- Tools: function declarations in setup; `toolCall` / `toolResponse`; synchronous and asynchronous function calling.
- Transcription: input and output transcription config; language codes and custom vocabulary.
- Pricing: audio in $3/M (~$0.005/min), audio out $12/M (~$0.018/min), text in $0.75/M, text out $4.50/M (thinking included), image/video $1/M (~$0.002/min). Per-turn context re-billing; compression and short replies are the cost levers.
- Firebase AI Logic alternative: Live API support is Preview; App Check is enforced (since 2026-11-02); useful only if a custom token service is unacceptable.

**Code references:**

- Stdio protocol and supervisor: `src-tauri/src/main.rs` (`spawn_companion`, `call_companion`, reader thread).
- Embedded companion files: `src-tauri/build.rs` (flat files only; no folders, no `node_modules`).
- Existing voice routes: `companion/companion.mjs` around lines 5589–5699.
- Existing dictation/wake helpers: `companion/dictate.ps1`, `wake-listener.ps1`, `voice_capture.py`.
- Frontend voice UI and TTS: `src/app.js` around lines 8386–8518.
- Settings sections: `src/settings-sections.js` (Voice section).
- Runs/teams: `companion/agent-runs.mjs`, `src/agent-runs.js`.
- State store: `companion/state-store.mjs`.
- Secrets: `companion/secret-file.mjs`.
- CSP and window config: `src-tauri/tauri.conf.json`.
- Production constraints: `docs/production-plan.md` (sections 3.1, 3.3, 3.4, 6).
