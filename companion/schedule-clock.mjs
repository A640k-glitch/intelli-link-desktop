const minuteMs = 60_000;
const searchMinutes = 8 * 24 * 60;

function localParts(formatter, instant) {
  const values = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  const hour = Number(values.hour);
  const minute = Number(values.minute);
  return {
    year, month, day, hour, minute,
    minuteIndex: Date.UTC(year, month - 1, day, hour, minute),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

function matchesDay(schedule, weekday) {
  return schedule.cadenceKind === 'daily' || schedule.daysOfWeek.includes(weekday);
}

function matchesLocalTime(parts, hour, minute) {
  return parts.hour === hour && parts.minute === minute;
}

export function localDayFor(instant, timezone) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const values = Object.fromEntries(formatter.formatToParts(instant instanceof Date ? instant : new Date(instant)).map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isFirstAmbiguousOccurrence(formatter, parts, instant) {
  for (let delta = minuteMs; delta <= 4 * 60 * minuteMs; delta += minuteMs) {
    const earlier = localParts(formatter, new Date(instant.getTime() - delta));
    if (earlier.minuteIndex === parts.minuteIndex) return false;
  }
  return true;
}

/** Resolve the next future daily or weekly wall-clock occurrence. */
export function nextOccurrence(schedule, after) {
  const time = /^(\d{2}):(\d{2})$/.exec(schedule.timeOfDay || '');
  if (!time) throw new Error('Choose a valid local time in HH:MM format.');
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (hour > 23 || minute > 59) throw new Error('Choose a valid local time in HH:MM format.');
  if (!['daily', 'weekly'].includes(schedule.cadenceKind)) throw new Error('Choose a daily or weekly cadence.');
  if (schedule.cadenceKind === 'weekly' && (!Array.isArray(schedule.daysOfWeek) || !schedule.daysOfWeek.length
    || schedule.daysOfWeek.some(day => !Number.isInteger(day) || day < 0 || day > 6))) {
    throw new Error('Choose at least one valid weekday for a weekly schedule.');
  }

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: schedule.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const afterInstant = after instanceof Date ? after : new Date(after);
  if (!Number.isFinite(afterInstant.getTime())) throw new Error('Choose a valid reference instant.');
  let previous = null;

  for (let offset = 1; offset <= searchMinutes; offset += 1) {
    const instant = new Date(Math.floor(afterInstant.getTime() / minuteMs) * minuteMs + offset * minuteMs);
    const parts = localParts(formatter, instant);
    if (matchesDay(schedule, parts.weekday) && matchesLocalTime(parts, hour, minute)
      && isFirstAmbiguousOccurrence(formatter, parts, instant)) {
      return instant;
    }

    // A forward clock jump means the requested local minute did not exist.
    // The first real minute after the gap represents that day's occurrence.
    if (previous && parts.minuteIndex - previous.minuteIndex > minuteMs) {
      const requested = Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute);
      if (requested > previous.minuteIndex && requested < parts.minuteIndex
        && matchesDay(schedule, new Date(requested).getUTCDay())) return instant;
    }
    previous = parts;
  }
  throw new Error('Could not find a future occurrence within eight days.');
}
