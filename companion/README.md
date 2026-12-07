# Intelli-Link companion

The companion is the local bridge between the **Intelli-Link** desktop window and the Codex installation on this PC. It listens only on `127.0.0.1` and requires a token that is printed on every launch.

## What you need

| Requirement | Why |
| --- | --- |
| Windows 10/11 | The app and the wake listener are Windows-first. |
| Node.js 22 or newer | The companion uses the built-in `node:sqlite` reader to show live session logs. No database driver is installed. |
| Codex CLI, signed in | The companion starts `codex app-server`, reads chats and starts turns. Run `codex login` once. |
| Python 3.11+ (optional) | Only for microphone transcription. Wake-word listening uses Windows speech and needs no Python. |

## Start

Double-click **`start-companion.cmd`**, or in PowerShell:

```powershell
cd companion
node companion.mjs
```

The console prints:

```
Bridge:       http://127.0.0.1:4174
Session token: <64-character token>
```

Paste the token into Intelli-Link. The token changes every time the companion restarts.

## What the token is

The token is a random 32-byte secret generated when the companion starts. Every HTTP endpoint except `/health` requires the `X-Factory-Token` header, including requests from this PC: a loopback address is not treated as proof of trust. Requests whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` on the companion port, or whose `Origin` is not local, are refused. The token is stored only in the browser tab's session storage and is never sent anywhere except `127.0.0.1`.

The packaged desktop app talks to the companion over private stdio and does not use HTTP or the token.

The companion does not hand out its token over HTTP. `npm run preview` starts it with `INTELLI_LINK_DEV_PAIRING=1`, which turns on `/pair` and `/pair-token` so the preview can pair itself. Any local process can read the token while that is on, so use it only for development.

## Saved Claude credentials

A Claude setup token or Anthropic API key saved from the app is sealed with Windows DPAPI for the current Windows user (`claude.token`, `anthropic.key` in `%USERPROFILE%\.codex\intelli-link`). A copied file cannot be read by another account or PC. Plain-text files saved by older versions are sealed the first time they are read.

## Library folders

Intelli-Link reads the real folders on this PC:

| Type | Default folder |
| --- | --- |
| Skills | `%USERPROFILE%\.codex\skills` |
| Plugins | `%USERPROFILE%\.codex\plugins` |
| Tools | `%USERPROFILE%\.codex\intelli-link\tools` |

Open **Tools & Skills → Sources** in the app to add a second folder for any type. The extra folder is saved in `%USERPROFILE%\.codex\intelli-link\library.json`. Skills from the extra folder are also registered with Codex through `skills/extraRoots/set`.

Editing a capability in the app writes the real file (`SKILL.md`, plugin manifest, tool manifest or `config.toml`). External edits appear after a rescan. `config.toml` edits create `config.toml.intelli-link.bak` first.

MCP servers found in `config.toml` are listed as tools. Editing one opens the real config file in the app editor, so the change applies to every Codex window.

## Endpoints

All endpoints except `/health` require `X-Factory-Token`. `/pair` and `/pair-token` exist only with `INTELLI_LINK_DEV_PAIRING=1`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Reachability and Codex status. No token. |
| GET | `/pair` | Human-readable token page (development pairing only). |
| GET | `/state` | Canonical persisted chat snapshot and current event cursor. |
| GET | `/events` | Transient event stream; reconnecting clients must fetch `/state` again. |
| GET | `/threads` | Codex session list with observed local state. |
| GET | `/live?id=...` | Recent messages, tokens and observed state from the session log. |
| GET | `/capabilities` | Real skills, plugins, tools and MCP servers. |
| GET | `/sources` | Default and extra library folders. |
| POST | `/sources` | Save extra folders and rescan. |
| GET | `/capability?path=...` | Read a file inside a library folder. |
| PUT | `/capability` | Write a file inside a library folder. |
| GET/POST | `/chat` | Chat state and a new turn. |
| POST | `/feedback` | Start or steer a turn in an existing chat. |
| GET/POST | `/voice`, `/voice/start`, `/voice/stop` | Wake word and microphone state. |
| POST | `/shutdown` | Stop the companion. The app asks first. |

The companion keeps its own SQLite database at `CODEX_HOME/intelli-link/intelli-link.sqlite`; it never writes to Codex's database. Imported Codex and OpenCode thread metadata is upserted by provider and thread ID. These records are a history cache: threads omitted from a provider's current listing are retained, and the Codex listing currently returns at most 100 threads. An active imported record omitted from a successful listing is marked `unknown`, not deleted. Companion-owned chats and their current message snapshots survive restart. A chat that was active during shutdown restores as `interrupted` until the runtime reports its current state. Before changing the journal mode or migrating an existing database, the companion creates a timestamped `.bak` beside it.

Events are transient. To avoid a missed-update window, clients subscribe to `/events` (or the desktop IPC event channel) before fetching `/state`. They buffer events while loading the snapshot, discard buffered events whose `sequence` is at or below the snapshot's `eventCursor`, then apply later events. On reconnect, they repeat the same sequence. The HTTP stream begins with `snapshot-required`; the desktop app receives event messages over IPC and should use `/state` after attaching its event listener.

## Feedback is real

`POST /feedback` calls the Codex app-server `turn/start` method for the selected thread. If the thread already has an active turn, the companion resumes the thread, finds the active turn id and calls `turn/steer`. The response says `started` or `steered`; a queued message is never reported as completed work.

## Optional voice capture

Double-click **`setup-voice.cmd`** once. It creates `companion\.venv`, installs `faster-whisper`, `sounddevice` and `numpy`, and downloads the `base.en` model. Restart the companion afterwards.

Wake-word recognition uses Windows `System.Speech`, so it works without Python. If the Python environment is missing, the app explains that voice capture is optional instead of pretending the microphone is live.

## Troubleshooting

- **`node` is not recognized** — install Node 22+ from <https://nodejs.org/> and reopen the companion.
- **Codex not found** — `npm install -g @openai/codex`, then `codex login`. If Codex is in a custom location, set `FACTORY_CODEX_PATH` before launching.
- **Token rejected** — copy the newest token; restarting the companion invalidates the old one.
- **Bridge unreachable** — confirm the console window is still open and `http://127.0.0.1:4174/health` responds.
- **No live messages** — the session log needs Node 22+. `/health` reports whether SQLite is available.
- **Port already in use** — another companion is already running. Close it or set `INTELLI_LINK_PORT` and update the bridge address in Settings.

## Development check

```powershell
node --check companion.mjs
```
