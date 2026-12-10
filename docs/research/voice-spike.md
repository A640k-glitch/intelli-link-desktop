# Voice spike — Phase 0 findings

**Status:** harness built 2026-12-07; measurements pending.
**Harness:** `tools/voice-spike/` (`npm run voice:spike`).
**Plan:** `docs/voice-mode-plan.md` §16, Phase 0.

This file is the record of what the spike proved, not a design doc. Fill it in
after running the script in the harness README.

## Environment

| | |
| --- | --- |
| Machine / CPU | |
| Windows / WebView2 or browser | |
| Audio device | |
| Headphones / speakers | |
| Network | |
| Date | |
| Gemini key tier | paid |

## Results

### Model comparison

| Metric | `gemini-3.8-live` | `gemini-4-live` | Notes |
| --- | --- | --- | --- |
| Setup time, ms | | | |
| p50 end-of-speech → first audio, ms | | | |
| p95 end-of-speech → first audio, ms | | | |
| Barge-in feel | | | |
| False cut-ins | | | |
| Command success / 10 | | | |
| Proactive responses / 30 s background | | | |
| Accent notes | | | |
| Tool/confirmation failures | | | |
| 10-min session issues | | | |

Gate: p50 < 1.2 s, 10-minute call, barge-in works, pauses and self-corrections
survive, key absent from the page.

### Voice audition

| Voice | Presentation | Clean? | Notes |
| --- | --- | --- | --- |
| Puck | | | |
| Charon | | | |
| Kore | | | |
| Aoede | | | |
| Leda | | | |
| Fenrir | | | |

Pick four presets after this, with two male-leaning and two female-leaning
options. Do not ship labels until the listening test agrees.

### Conversation behavior

| Case | Result | Notes |
| --- | --- | --- |
| Two-second pause mid-sentence | | |
| Self-correction ("no wait…") | | |
| Interrupt while speaking | | |
| Noisy room / nearby speech | | |
| Code-switching / accent | | |
| Long answer resistance (1–2 sentences) | | |
| Exact prompt read-back | | |
| Confirmation deny | | |

### Cost sample

| | |
| --- | --- |
| Session length | |
| Turns | |
| `usageMetadata.totalTokenCount` | |
| Estimated cost at published rates | |
| Notes on compression (`contextWindowCompression`) | |

## Verdict

- Model: **TBD**
- VAD mode / patience default: **TBD**
- Proactive audio default: **TBD**
- Context compression settings: **TBD**
- Voice presets: **TBD**
- Transport risks: **TBD**

## Surprises / follow-ups

- 

## Artifacts

- Screen recording: 
- Metrics JSON: 
- Event log excerpts: 
