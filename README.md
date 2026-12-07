# Intelli-Link Desktop

## GitHub checks and releases

Pushes and pull requests run the Windows checks in `.github/workflows/ci.yml`: dependency install, JavaScript tests and syntax, and strict Rust Clippy. This workflow does not create an installer.

The release workflow in `.github/workflows/release.yml` starts only when someone runs it manually, supplies a new version tag, and confirms a new MSI build. It runs checks, builds an MSI, and creates a **draft** GitHub Release. Review, signing, and publication remain separate release decisions. The existing local 1.0.0 MSI is not regenerated or uploaded by setting up these workflows.

Robust Windows desktop agent workspace. Built with **Tauri (Rust)** + your existing HTML/CSS/JS frontend. Small binary, low memory, WebView2-backed, fast startup.

## What's included
- **Splash screen** with your mascot logo (fades out on launch)
- **Collapsible sidebar** — full labels expanded, icon-only rail when collapsed (Cursor-style)
- **Capabilities / Tools & Skills panel** — shows active tools, plugins, and skills with status dots
- **Robust connection** — auto-reconnect with exponential backoff, offline pills, reconnecting state
- **Overview, Sessions, Chat, Feedback, Voice, Settings** views
- **Windows `.msi` installer** output

## File layout
```
intelli-link-desktop/
├── src/
│   ├── index.html        # App shell (splash + sidebar + panels)
│   ├── style.css         # Dark theme — your exact colors + mascot
│   ├── app.js            # Robust frontend logic (reconnect, polling, rendering)
│   └── mascot.png        # <-- COPY YOUR LOGO HERE
├── src-tauri/
│   ├── Cargo.toml
│   └── src/main.rs
├── tauri.conf.json
├── package.json
└── README.md
```

## 1. Add your logo
Copy your existing mascot into the frontend folder:

```powershell
copy "C:\Users\USER\Documents\Codex\2026-11-15\for-the-x20\work\factory-control\dist\mascot.png" src\mascot.png
```

## 2. Install prerequisites (Windows)

```powershell
# Node.js LTS
winget install OpenJS.NodeJS.LTS

# Rust
winget install Rustlang.Rustup

# C++ build tools (for Tauri native build)
winget install Microsoft.VisualStudio.2022.BuildTools
# In the installer, select: Desktop development with C++
```

Restart your terminal after installing Rust.

## 3. Install & run

```powershell
cd intelli-link-desktop
npm install
npm run dev        # dev mode with hot reload
```

A window opens loading `src/index.html`. The app tries to connect to your companion at `http://127.0.0.1:4174`. Make sure your Python companion is running on 4174 first.

## 4. Build the Windows installer

```powershell
npm run build
```

The `.msi` installer appears in:

```
src-tauri/target/release/bundle/msi/
```

Distribute that `.msi` — no Node/Rust required on the target machine.

## 5. Companion notes
Your frontend talks to `http://127.0.0.1:4174` (the Python companion from your `factory-control` setup). The app shows:
- **ONLINE** / **OFFLINE** pill in the header
- **RECONNECTING…** with exponential backoff if the companion drops
- Auto-reconnect toggle in Settings

If your companion exposes a `/capabilities` endpoint, the Tools & Skills panel populates live. If not, it gracefully shows a placeholder set so the UI never breaks.

## Colors & brand kept
- Background: `#0b100f` (your dark)
- Accent: `#c6f47c` / `#bce76b` (green)
- Fonts: DM Sans + Manrope
- Logo: `mascot.png` in sidebar + hero + splash + listening bubble
