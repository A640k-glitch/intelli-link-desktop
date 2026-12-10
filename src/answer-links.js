// Links in model answers come from model output. An absolute web link goes to the in-app browser; a relative or
// "#hash" link has nowhere to go and would navigate the app's own window, so the click handler swallows it.
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function isInPageLink(href) {
  if (typeof href !== 'string') return false;
  const value = href.trim();
  if (!value) return false;
  if (value.startsWith('//')) return true;
  return !HAS_SCHEME.test(value);
}
