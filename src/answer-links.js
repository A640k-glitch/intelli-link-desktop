// Links in model answers come from model output. Web links go to the in-app browser and mail links to the mail
// app. Anything else (relative, "#hash", "//host", tel:, ftp:, file:, custom schemes) has no place to go and could
// navigate the app's own window, so the click handler swallows it.
const KEPT_SCHEME = /^(?:https?|mailto):/i;

export function isInPageLink(href) {
  if (typeof href !== 'string') return false;
  const value = href.trim();
  if (!value) return false;
  return !KEPT_SCHEME.test(value);
}
