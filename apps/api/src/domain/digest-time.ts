import { DIGEST_START_HOUR } from '@cockpit/shared/digest';

/**
 * When the morning digest starts ("Reading digest: nothing reads the newsletters you added…", issue 2446): 05:00 on the clock of
 * the zone the device last sent, which leaves two hours before 07:00 for a step to be tried again. Pure, so the nights the clocks
 * change are proved without a store.
 */

/** What a zone's wall clock reads at an instant, as the same numbers on the UTC clock, in milliseconds. */
function wallClockAsUtc(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(at));
  const of = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(of('year'), of('month') - 1, of('day'), of('hour'), of('minute'), of('second'));
}

/** The instant a zone's wall clock reads `hour:00` on a calendar day, where that hour exists on it; otherwise the first instant after it. */
function instantAtHour(year: number, month: number, day: number, hour: number, zone: string): number {
  const wanted = Date.UTC(year, month, day, hour, 0, 0);
  // The offset is looked up at the guess, and again at the first answer, which settles it across a change of clocks.
  let guess = wanted;
  for (let round = 0; round < 3; round += 1) {
    const offset = wallClockAsUtc(guess, zone) - guess;
    guess = wanted - offset;
  }
  return guess;
}

/** Whether a name is a time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The next 05:00 in `zone` that is after `now`. A zone this runtime does not know counts as UTC, so a stored name that stops
 * being understood still has a morning.
 */
export function nextDigestStart(now: Date, zone: string): Date {
  const known = isTimeZone(zone) ? zone : 'UTC';
  const local = new Date(wallClockAsUtc(now.getTime(), known));
  for (let ahead = 0; ahead <= 2; ahead += 1) {
    const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + ahead));
    const start = instantAtHour(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), DIGEST_START_HOUR, known);
    if (start > now.getTime()) return new Date(start);
  }
  // Unreachable: a day later always has a 05:00 after `now`.
  return new Date(now.getTime() + 24 * 3_600_000);
}

/** How many calendar days a story the digest made stays where it was put, unless it was changed or moved. A guess, and not a setting. */
export const STORY_KEPT_DAYS = 5;

/**
 * How many calendar days lie between the day `from` fell on and the day `to` falls on, on the clock of `zone` (one made on Monday is 5
 * days old on Saturday, at any hour of either). A zone this runtime does not know counts as UTC.
 */
export function calendarDaysBetween(from: Date, to: Date, zone: string): number {
  const known = isTimeZone(zone) ? zone : 'UTC';
  const dayOf = (at: Date) => Math.floor(wallClockAsUtc(at.getTime(), known) / 86_400_000);
  return dayOf(to) - dayOf(from);
}
