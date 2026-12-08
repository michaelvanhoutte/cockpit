import { captureDay } from './capture-day.js';

/** A schedule or a wait refused because the device's time zone cannot be read, in the words the person is told. */
export const UNKNOWN_TIME_ZONE = 'Cockpit does not know the time zone this device is in, so it cannot say when a day starts.';

/**
 * The instant `day` starts on the calendar of `timeZone` - its first moment there,
 * which is midnight on every day but one whose clocks jump over it - or null for
 * a zone this runtime cannot read ("Bring a repeating Item back on its day",
 * issue 1407). Searched for rather than worked out from an offset, so a day a
 * clock change shortens or lengthens is right without a rule for each.
 */
export function dayStartsAt(day: string, timeZone: string): number | null {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const utcMidnight = new Date(0);
  utcMidnight.setUTCFullYear(year, month - 1, date);
  // In whole minutes, as every zone's offset is today. Every zone is within
  // fourteen hours of UTC, so the day starts inside this window.
  const MINUTE = 60_000;
  let before = utcMidnight.getTime() / MINUTE - 15 * 60;
  let from = utcMidnight.getTime() / MINUTE + 15 * 60;
  const dayAt = (minute: number) => captureDay(new Date(minute * MINUTE).toISOString(), timeZone)?.date ?? null;
  if (dayAt(before) === null) return null;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (dayAt(middle)! < day) before = middle;
    else from = middle;
  }
  return from * MINUTE;
}
