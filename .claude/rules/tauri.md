---
paths:
  - "src-tauri/**"
---

# Tauri rules

- Keep the CSP in `tauri.conf.json` strict (no `unsafe-eval`; justify each remote origin) and `capabilities/` to the minimum permissions each window needs.
- Do not add Tauri commands that accept paths or shell strings from the webview without validating and containing them.
- Never build or bundle here without the owner's explicit authorization.
