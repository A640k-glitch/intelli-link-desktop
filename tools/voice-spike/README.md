# Voice Spike (Phase 0)

Throwaway harness for the Intelli-Link Voice Mode plan. It answers one question:
**does the Gemini Live pipe feel good enough to build on?**

It is not the app and it has no real app access. App state is simulated.

## What it does

- Mints a short-lived Gemini ephemeral token on a local Node server. The Gemini
  key never reaches the browser.
- Connects the browser directly to Gemini Live over WSS.
- Captures the mic, resamples to 16 kHz PCM16 in an AudioWorklet, and plays
  24 kHz PCM16 through a small jitter buffer.
- Shows live input/output transcripts, mic/output meters, session duration,
  token/setup timings, end-of-speech-to-first-audio latency, barge-in timing,
  and token usage.
- Exercises the tool loop with a fake app: `get_app_state`, `open_chat`,
  `send_prompt` → confirmation → `resolve_confirmation`, and `set_cosmetic`.
- Supports hands-free VAD, push-to-talk, and proactive audio, plus model and
  voice switching between sessions.

## Setup

Requires Node 22+ and a **paid-tier** Gemini API key.

```powershell
copy tools\voice-spike\.env.example tools\voice-spike\.env
# edit tools\voice-spike\.env and set GEMINI_API_KEY=...
npm run voice:spike
```

Then open <http://127.0.0.1:8901>.

You can also set the key in the environment for one run:

```powershell
$env:GEMINI_API_KEY = "..."
npm run voice:spike
```

Do not commit `.env`. It is gitignored.

## Phase 0 script

Use headphones. Run each item once with `gemini-3.8-live` and once with
`gemini-4-live`, then compare.

1. **Hello.** Connect with `Puck`, Balanced, hands-free, proactive off. Say
   "Hey, can you hear me?" Check the reply, the meters, and the transcripts.
2. **Voice audition.** Reconnect with a female-leaning voice (`Kore`, `Aoede`,
   `Leda`) and a male-leaning one (`Puck`, `Charon`, `Fenrir`). Use *Say test
   line* for a consistent sample. Note which sounds clean at speed.
3. **See state.** Ask "What am I looking at?" and "What happened with the auth
   run?" It should call `get_app_state` and describe Runs / `auth-fix` / failed.
4. **Navigate.** "Open the billing chat." It should call `open_chat` and the
   mock active chat should change.
5. **Write + confirm.** "Ask Claude to fix the redirect timeout in the login
   test." It should call `send_prompt`, read the exact prompt back, and wait.
   Say "Send it." It should call `resolve_confirmation`. Say no on a second run
   and confirm nothing is sent.
6. **Cosmetic, no confirm.** "Switch to light theme." It should call
   `set_cosmetic` without asking.
7. **Self-correction.** "Send it to Claude — no wait, use OpenCode and tell it
   to fix the login test." The final target must be OpenCode; Claude must not
   receive anything.
8. **Pause.** Say a sentence with a two-second pause in the middle. It should
   not cut in. Then switch patience to Snappy and repeat; note the difference.
9. **Barge-in.** While it is speaking, start talking. Playback should stop
   immediately, and the log should show `interrupted`.
10. **Background speech.** With proactive audio on, play a video or have
    someone talk nearby for 30 seconds. Count how often it responds unprompted.
11. **Long session.** Stay connected for 10 minutes with several turns. Watch
    for compression latency, `goAway`, and the 15-minute session limit.
12. **Accents.** Repeat 1, 5, and 7 with the accents you care about. Note
    failures verbatim.

## What to record

For each model, copy the metrics JSON and note:

- p50/p95 end-of-speech to first audio
- barge-in stop feel (immediate / sluggish)
- false cut-ins and misfires
- command success out of 10
- accent notes
- proactive-audio responses per 30 s of background speech
- any tool/confirmation failures
- anything that sounded robotic or clipped

Put the results in `docs/research/voice-spike.md`. A 60-second screen recording
of the best and worst turns is enough.

## Deliberate shortcuts

- The token is **not model-locked** in this spike, so you can switch models and
  voices without changing the token. Production will lock it.
- Fake app state; no SQLite, no real chats or runs.
- No reconnect UI. If the socket drops, reconnect manually.
- No persistence, no transcript storage, no audio recording.
- One page, no build step, no tests. This is a spike.

## Safety

- The API key lives only in the server process (`serve.mjs`) and is never sent
  to the browser.
- Audio goes directly from the browser to Google. The local server only sees
  the token request.
- The token is single-use and expires after 30 minutes; a new session needs a
  new token.
- Do not paste the key into chat, code, or a commit.
