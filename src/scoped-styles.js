// Lets copies made by scoped-markup.js wear the original's styles.
//
// Much of the chat's CSS targets ids (#chat-form, #chat-send…). A docked chat's
// copy has prefixed ids and keeps the old name as data-ref, so every rule that
// names a shared id is widened to :is(#id,[data-ref="id"]). :is() takes the
// specificity of its strongest part and each rule stays where it was, so the
// cascade is unchanged for the original. Rules that use :has() test the whole
// page (the window's layout while the chat view is open), so they are left to
// the original.

export function scopeSelector(selector, ids) {
  if (selector.includes(':has(')) return selector;
  return selector.replace(/#([A-Za-z][\w-]*)/g, (token, id) => (ids.has(id) ? `:is(#${id},[data-ref="${id}"])` : token));
}

const done = new WeakSet();

function rewrite(rules, ids) {
  for (const rule of rules) {
    if (done.has(rule)) continue;
    done.add(rule);
    if (typeof rule.selectorText === 'string' && rule.selectorText.includes('#')) {
      const next = scopeSelector(rule.selectorText, ids);
      if (next !== rule.selectorText) rule.selectorText = next;
    }
    if (rule.cssRules) rewrite(rule.cssRules, ids);
  }
}

export function shareIdStyles(doc, ids) {
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    if (rules) rewrite(rules, ids);
  }
}
