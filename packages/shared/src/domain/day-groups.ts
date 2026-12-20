import type { Item } from './item.js';

/**
 * Which rows of a Panel grouped by date stand under which heading ("Reading digest: a Panel can't show which day its
 * Items came in…", issue 2444): a decision over rows already in the Panel's order, so the list and every board column
 * draw the same headings, as `groupedByCategory` does for categories.
 *
 * **The day is the device's**, and so is the clock that says which is today: the caller passes the time zone it draws
 * in (the runtime's own where none is given) and the moment it calls now.
 */

/** One heading of a Panel grouped by date, and the rows under it. */
export interface DayGroup {
  /** The calendar day in the time zone drawn in, `YYYY-MM-DD`. Days sort as these strings do. */
  key: string;
  /** What the heading says: "Today, Friday 18 December", "Yesterday, Thursday 17 December", then "Wednesday 16 December", with the year where it is not this one. */
  heading: string;
  /** In the order the Panel holds them, whatever its sort: days need none, and Manual keeps its hand-set order. */
  items: Item[];
}

const parts = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (timeZone: string | undefined) => {
  const held = parts.get(timeZone ?? '');
  if (held) return held;
  const made = new Intl.DateTimeFormat('en-GB', {
    ...(timeZone ? { timeZone } : {}),
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  parts.set(timeZone ?? '', made);
  return made;
};

/** One instant as the day, weekday, month and year it falls on in `timeZone`, or null for a moment that is not one. */
function calendarOf(instant: string | number | Date, timeZone: string | undefined) {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return null;
  const found: Record<string, string> = {};
  for (const part of formatterFor(timeZone).formatToParts(at)) found[part.type] = part.value;
  const { weekday, day, month, year } = found;
  if (!weekday || !day || !month || !year) return null;
  return { weekday, day: Number(day), month, year: Number(year) };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The `YYYY-MM-DD` of an instant in `timeZone`, or null for a moment that is not one. */
export function dayKeyOf(instant: string | number | Date, timeZone?: string): string | null {
  const calendar = calendarOf(instant, timeZone);
  if (!calendar) return null;
  const month = MONTHS.indexOf(calendar.month) + 1;
  if (month === 0) return null;
  return `${String(calendar.year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(calendar.day).padStart(2, '0')}`;
}

/** The day before `key`, which is a calendar day and so does not depend on a time zone. */
function dayBefore(key: string): string {
  const before = new Date(Date.parse(`${key}T00:00:00Z`) - 86_400_000);
  return before.toISOString().slice(0, 10);
}

/** What a heading says for a day: the weekday, day and month, with the year where it is not the year of `now`. */
function headingFor(instant: string, now: Date, timeZone: string | undefined, key: string): string {
  const calendar = calendarOf(instant, timeZone)!;
  const thisYear = calendarOf(now, timeZone)?.year;
  const name = `${calendar.weekday} ${calendar.day} ${calendar.month}${calendar.year === thisYear ? '' : ` ${calendar.year}`}`;
  const today = dayKeyOf(now, timeZone);
  if (key === today) return `Today, ${name}`;
  if (today !== null && key === dayBefore(today)) return `Yesterday, ${name}`;
  return name;
}

/**
 * The day a row line names where its Panel is not grouped by day ("Reading digest: a story does not show its article or
 * newsletters…", issue 2447): a heading's own words without *Today* or *Yesterday*, so "Friday 18 December", with the year where it
 * is not this one. Empty for a moment that is not one.
 */
export function dayNameOf(instant: string, timeZone?: string, now: Date = new Date()): string {
  const calendar = calendarOf(instant, timeZone);
  if (!calendar) return '';
  const thisYear = calendarOf(now, timeZone)?.year;
  return `${calendar.weekday} ${calendar.day} ${calendar.month}${calendar.year === thisYear ? '' : ` ${calendar.year}`}`;
}

/**
 * The rows under a heading per day they were created, **newest day first**, the rows inside a day in the order they
 * came. A row whose creation time is not a moment (none is, the contract says it is one) stands last under *No date* rather
 * than being left out. No rows gives no headings.
 */
export function groupedByDay(rows: readonly Item[], now: Date, timeZone?: string): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const item of rows) {
    const key = dayKeyOf(item.createdAt, timeZone) ?? '';
    const held = groups.get(key);
    if (held) held.items.push(item);
    else groups.set(key, { key, heading: key === '' ? 'No date' : headingFor(item.createdAt, now, timeZone, key), items: [item] });
  }
  return [...groups.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

/** The rows in the order their headings draw them: newest day first, each day's rows as they came. */
export function inDayOrder(rows: readonly Item[], now: Date, timeZone?: string): Item[] {
  return groupedByDay(rows, now, timeZone).flatMap((group) => group.items);
}
