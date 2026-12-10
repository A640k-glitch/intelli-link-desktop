---
paths:
  - "companion/**"
---

# Companion service rules

- It is a local HTTP service reachable by any local process and any web page the user opens: bind 127.0.0.1, require the bearer token, check `Origin`/`Host`, validate every body and query value.
- Terminal and agent-run code spawns processes: pass argument arrays, never shell strings built from request data; resolve and contain every path.
- `companion.mjs` is oversized. Put new logic in a new module with a `.test.mjs` beside it and import it; move code out of `companion.mjs` only in a dedicated, behavior-preserving refactor commit.
- Persisted state goes through `state-store.mjs`; do not write files elsewhere.
