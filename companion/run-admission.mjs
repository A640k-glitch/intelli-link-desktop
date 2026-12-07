const capacityError = 'Eight agents are already running. Wait for one to finish before starting another.';

export function createRunAdmission(limit = 8) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('The active-run limit must be a positive integer.');
  const active = new Set();
  let pending = 0;

  function reserve(count = 1) {
    if (!Number.isInteger(count) || count < 1) throw new Error('Reserve at least one run slot.');
    if (active.size + pending + count > limit) throw new Error(capacityError);
    pending += count;
    let remaining = count;
    let released = false;
    return {
      take() {
        if (released || remaining < 1) throw new Error('No reserved run slots remain.');
        remaining -= 1;
        let held = true;
        return {
          activate(id) {
            if (!held || typeof id !== 'string' || !id) throw new Error('The run slot is unavailable.');
            if (active.has(id)) throw new Error('This run already holds an active slot.');
            held = false;
            pending -= 1;
            active.add(id);
          },
          release() {
            if (!held) return;
            held = false;
            pending -= 1;
          },
        };
      },
      release() {
        if (released) return;
        released = true;
        pending -= remaining;
        remaining = 0;
      },
    };
  }

  function finish(id) { active.delete(id); }
  function snapshot() { return { limit, active: active.size, pending }; }
  return { reserve, finish, snapshot };
}

export const runAdmission = createRunAdmission();
