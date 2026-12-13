// The script of the "Agent account" preview in onboarding: a short chat with
// each provider, three questions and answers apiece. Data and the beat order
// only; onboard-visuals.js draws it.
export const AGENT_CHATS = [
  {
    id: 'codex',
    name: 'Codex',
    logo: 'vendor/brands/openai.svg',
    messages: [
      { from: 'me', text: 'Why is the upload test flaky?' },
      { from: 'agent', text: 'The retry wraps post(), but the test stubs fetch(), so a slow first try slips through.' },
      { from: 'me', text: 'Fix it without touching the client.' },
      { from: 'agent', text: 'Stubbed post() in the test and forced one failure. Ran it 50 times: all green.' },
      { from: 'me', text: 'Open a branch for review.' },
      { from: 'agent', text: 'Pushed fix/upload-retry-test with one commit. 2 files changed, +14 −3.' },
    ],
  },
  {
    id: 'claude',
    name: 'Claude',
    logo: 'vendor/brands/claude.svg',
    messages: [
      { from: 'me', text: 'Plan the move from REST polling to websockets.' },
      {
        from: 'agent',
        text: 'Three steps: add a socket server beside the API, mirror the poll events, then retire polling.',
      },
      { from: 'me', text: 'Start with step one.' },
      { from: 'agent', text: 'Added server/socket.mjs and a token check on connect. Tests for auth pass.' },
      { from: 'me', text: 'Anything risky?' },
      { from: 'agent', text: 'Reconnects. I kept polling as a fallback until the client handles them.' },
    ],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    logo: '#i-brand-antigravity',
    messages: [
      { from: 'me', text: 'Audit the checkout flow and catch any layout regressions.' },
      { from: 'agent', text: 'Checked mobile and desktop: the coupon row wraps over the total below 420px.' },
      { from: 'me', text: 'Fix the wrap and verify it live in the browser.' },
      { from: 'agent', text: 'Updated the grid template and verified at 390px and 1280px. Zero overlap.' },
      { from: 'me', text: 'Ready to ship?' },
      { from: 'agent', text: 'All 42 unit tests and browser checks are green. Diff is ready for review.' },
    ],
  },
];

// One beat reveals the next message; after an agent's last answer the next
// agent starts over from its first question, and the last loops to the first.
export function nextBeat({ agent, shown }) {
  if (shown < AGENT_CHATS[agent].messages.length) return { agent, shown: shown + 1 };
  return { agent: (agent + 1) % AGENT_CHATS.length, shown: 1 };
}
