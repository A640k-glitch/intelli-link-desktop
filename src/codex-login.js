// A pending ChatGPT sign-in ends through the companion's codex-login event.
// The app also re-checks it now and then, in case that event was missed, and
// at the moment it expires, so an expired sign-in is reported on time.
export function codexLoginRecheckDelay(startedAt, now, timeout, safety = 60_000) {
  return Math.max(0, Math.min(safety, startedAt + timeout - now));
}
