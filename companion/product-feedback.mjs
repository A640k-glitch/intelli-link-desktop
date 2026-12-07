// Product feedback (Figma v2 "Feedback"): a note to the Intelli-Link team,
// delivered through a Formspree form. The form forwards to the team's inbox,
// so the recipient address never ships in the app.

// Paste the form's address (https://formspree.io/f/…) here, or set
// INTELLI_LINK_FEEDBACK_FORM. Until then Send feedback says it is not set up.
export const FEEDBACK_FORM = '';

// Only a Formspree form address is accepted, so a typo or a tampered
// setting can never send a note anywhere else.
export function formEndpoint(value) {
  const text = String(value ?? '').trim();
  return /^https:\/\/formspree\.io\/f\/[A-Za-z0-9]+$/.test(text) ? text : '';
}

const TYPES ={ bug: 'Bug', idea: 'Idea', praise: 'Praise', other: 'Other' };
const MAX_TITLE = 200;
const MAX_DETAILS = 8000;

function invalid(input) {
  if (!input || !TYPES[input.type]) return 'Choose Bug, Idea, Praise or Other.';
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const details = typeof input.details === 'string' ? input.details.trim() : '';
  if (!title || title.length > MAX_TITLE) return `Give the note a title of up to ${MAX_TITLE} characters.`;
  if (!details || details.length > MAX_DETAILS) return `Add details of up to ${MAX_DETAILS} characters.`;
  return '';
}

async function formError(response) {
  const data = await response.json().catch(() => null);
  return data?.errors?.map(error => error.message).filter(Boolean).join(' ') || data?.error || `The feedback form answered ${response.status}.`;
}

// Lines that carry agent output (Codex stderr, unparsed Claude output) can
// hold chat content, so they never leave the device.
const AGENT_OUTPUT = /^\S+ \[(codex|claude)\] /;
const LOG_LINES = 200;

function diagnosticsText({ version, os, log }) {
  const lines = String(log || '').split(/\r?\n/).filter(line => line && !AGENT_OUTPUT.test(line)).slice(-LOG_LINES);
  return [`Intelli-Link ${version}`, os, '', ...lines].join('\n');
}

const fileName = path => String(path).split(/[\\/]/).pop();

export async function sendProductFeedback(input, { endpoint, fetch, diagnostics, readAttachment }) {
  if (!endpoint) return { status: 503, data: { error: 'Product feedback is not set up yet.' } };
  const problem = invalid(input);
  if (problem) return { status: 400, data: { error: problem } };
  const title = input.title.trim();
  const body = new FormData();
  body.set('_subject', `Intelli-Link ${input.type}: ${title}`);
  body.set('type', TYPES[input.type]);
  body.set('title', title);
  body.set('message', input.details.trim());
  if (input.diagnostics === true && diagnostics) body.set('diagnostics', diagnosticsText(await diagnostics()));
  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  for (const [index, path] of attachments.entries()) {
    body.set(`attachment-${index + 1}`, new Blob([await readAttachment(path)]), fileName(path));
  }
  let response;
  try {
    response = await fetch(endpoint, { method: 'POST', headers: { Accept: 'application/json' }, body });
  } catch {
    return { status: 502, data: { error: 'Could not reach the feedback service. Check your connection and try again.' } };
  }
  if (!response.ok) return { status: 502, data: { error: await formError(response) } };
  return { status: 200, data: { status: 'sent' } };
}
