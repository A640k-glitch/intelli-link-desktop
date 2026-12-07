// Providers often return their error as a JSON body, sometimes after a status
// line. People should see the message inside, never the raw JSON.
// Copy of companion/error-text.mjs for the window; keep the two in step.

function messageIn(value, depth = 0) {
  if (!value || depth > 4) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value !== 'object') return '';
  for (const key of ['message', 'error_description', 'detail', 'error', 'reason', 'title']) {
    const found = messageIn(value[key], depth + 1);
    if (found) return found;
  }
  return '';
}

export function readableError(input) {
  const text = String(input ?? '').trim();
  if (/Unexpected token '?<'?|is not valid JSON|<!DOCTYPE/i.test(text)) {
    return 'The local service address answered with a web page instead of data. Check the address in Settings › Local service, or open the desktop app.';
  }
  const start = text.indexOf('{');
  if (start < 0) return text;
  let parsed;
  try { parsed = JSON.parse(text.slice(start)); } catch { return text; }
  const message = messageIn(parsed);
  const status = text.slice(0, start).match(/(\d{3})(?:\s+([A-Za-z][A-Za-z ]+?))?\s*:?\s*$/);
  const suffix = status ? ` (${[status[1], status[2]].filter(Boolean).join(' ')})` : '';
  if (message) return message + suffix;
  const prefix = text.slice(0, start).replace(/[:\s]+$/, '');
  if (prefix) return prefix;
  return parsed?.code != null ? `The agent reported an error (code ${parsed.code}).` : 'The agent reported an error.';
}
