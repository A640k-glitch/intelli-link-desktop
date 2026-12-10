---
paths:
  - "src/**"
---

# UI rules

- `app.js` (12k lines) and `v2.css`/`style.css`/`design.css` are legacy monoliths: new UI goes in new modules and new scoped CSS, not appended to them.
- Render untrusted text with `textContent`; HTML only through DOMPurify (already a dependency).
- Match the Figma frames exactly; selected states are neutral backgrounds (no accent stripes); no focus rings anywhere in the app.
- UI changes need the layout gate or a screenshot as evidence, not just passing unit tests.
