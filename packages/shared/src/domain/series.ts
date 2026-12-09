import { z } from 'zod';

/**
 * How an Item repeats, and the calendar its next day is counted on ("Recurring
 * items: there is no way to make an Item repeat from the Item itself", issue
 * 2234): the schedule is the Item's own, and the day each next Item is due is
 * worked out here, the same for the store and the tab.
 */

/** How often, in the order the Repeats chip offers them. */
export const REPEAT_FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;
export const repeatFrequencySchema = z.enum(REPEAT_FREQUENCIES);
export type RepeatFrequency = z.infer<typeof repeatFrequencySchema>;

/** The longest gap from the day an occurrence appears to its due date: a year and a leap day. */
export const MOST_DUE_AFTER_DAYS = 366;

/**
 * A rule as the Recurring items window sent it: how often, its *Next on* and how
 * many days after appearing a copy fell due. Only the shape of that window's
 * commands, which are refused (`recurringItemContentSchema`); `RepeatRule` is
 * also what a row's ↻ reads.
 */
export const repeatRuleSchema = z.object({
  frequency: repeatFrequencySchema,
  nextOn: z.iso.date(),
  dueAfterDays: z.number().int().min(0).max(MOST_DUE_AFTER_DAYS).nullable(),
});
export type RepeatRule = z.infer<typeof repeatRuleSchema>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** A `YYYY-MM-DD` day as numbers; the calendar is the day's own, never a time zone's. */
function partsOf(day: string): { year: number; month: number; date: number } {
  const [year, month, date] = day.split('-').map(Number);
  return { year: year!, month: month!, date: date! };
}

function dayFrom(year: number, month: number, date: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}

/**
 * A day as a UTC instant. `Date.UTC` reads years 0 to 99 as 1900 to 1999, so a half-typed
 * year would name the wrong weekday; `setUTCFullYear` does not.
 */
function utcDay(year: number, month: number, date: number): Date {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, date);
  return at;
}

const daysInMonth = (year: number, month: number) => utcDay(year, month + 1, 0).getUTCDate();

/** The day `count` calendar days on. Built from the day's parts, as `toISOString` is no `YYYY-MM-DD` past the year 9999. */
export function daysOnFrom(day: string, count: number): string {
  const { year, month, date } = partsOf(day);
  const on = utcDay(year, month, date + count);
  return dayFrom(on.getUTCFullYear(), on.getUTCMonth() + 1, on.getUTCDate());
}

/** The day `count` months on, or the last day of that month where it is shorter (31 Jan + 1 month is 28 or 29 Feb). */
function monthsOnFrom(day: string, count: number): string {
  const { year, month, date } = partsOf(day);
  const index = year * 12 + (month - 1) + count;
  const [toYear, toMonth] = [Math.floor(index / 12), (index % 12) + 1];
  return dayFrom(toYear, toMonth, Math.min(date, daysInMonth(toYear, toMonth)));
}

/**
 * The day `count` periods after `day`, every period counted from `day` itself: so
 * monthly from the 31st falls on the last day of a shorter month and is the 31st
 * again the month after, and yearly from 29 February is 28 February between leap years.
 */
export function periodsAfter(day: string, frequency: RepeatFrequency, count: number): string {
  switch (frequency) {
    case 'daily':
      return daysOnFrom(day, count);
    case 'weekly':
      return daysOnFrom(day, 7 * count);
    case 'monthly':
      return monthsOnFrom(day, count);
    case 'quarterly':
      return monthsOnFrom(day, 3 * count);
    case 'yearly':
      return monthsOnFrom(day, 12 * count);
  }
}

/** The day one period after `day`. */
export function onePeriodAfter(day: string, frequency: RepeatFrequency): string {
  return periodsAfter(day, frequency, 1);
}

/** About how many whole periods lie from `from` to `to`: a start for the count, never past it by more than one. */
function periodsBetween(from: string, to: string, frequency: RepeatFrequency): number {
  const a = partsOf(from);
  const b = partsOf(to);
  if (frequency === 'daily' || frequency === 'weekly') {
    const days = Math.floor((utcDay(b.year, b.month, b.date).getTime() - utcDay(a.year, a.month, a.date).getTime()) / 86_400_000);
    return Math.floor(days / (frequency === 'daily' ? 1 : 7));
  }
  const months = b.year * 12 + b.month - (a.year * 12 + a.month);
  return Math.floor(months / { monthly: 1, quarterly: 3, yearly: 12 }[frequency]);
}

/**
 * The first day a series anchored on `anchor` comes round after `after`, and
 * `anchor` itself where that is later ("Bring a repeating Item back on its day",
 * issue 1407). Never `after` or a day before it, which is what keeps an
 * occurrence off a day already passed.
 */
export function firstDayAfter(anchor: string, frequency: RepeatFrequency, after: string): string {
  if (anchor > after) return anchor;
  let count = Math.max(1, periodsBetween(anchor, after, frequency));
  while (count > 1 && periodsAfter(anchor, frequency, count - 1) > after) count -= 1;
  while (periodsAfter(anchor, frequency, count) <= after) count += 1;
  return periodsAfter(anchor, frequency, count);
}

/**
 * The day the Item that follows a finished or dismissed repeating Item is due
 * ("Recurring items: there is no way to make an Item repeat from the Item
 * itself", issue 2234): the first day the schedule comes round after the Item's
 * own due date, and never before `today`. **Every day is counted from `anchorOn`
 * itself**, so a monthly 31st falls on a shorter month's last day and is the
 * 31st again the month after; an Item with no due date counts from `anchorOn`.
 */
export function nextRepeatDay(
  schedule: { frequency: RepeatFrequency; anchorOn: string },
  dueDate: string | null,
  today: string,
): string {
  const after = dueDate !== null && dueDate > schedule.anchorOn ? dueDate : schedule.anchorOn;
  const yesterday = daysOnFrom(today, -1);
  return firstDayAfter(schedule.anchorOn, schedule.frequency, after > yesterday ? after : yesterday);
}

/** An Item's own schedule as the row's mark and the form's chip read it, or null for one that does not repeat. */
export function repeatOf(item: {
  repeatFrequency?: RepeatFrequency | null | undefined;
  repeatAnchorOn?: string | null | undefined;
}): { frequency: RepeatFrequency; anchorOn: string } | null {
  // A frequency outside the five (written by a later release, then rolled back) is an Item that does not repeat.
  return item.repeatFrequency && REPEAT_FREQUENCIES.includes(item.repeatFrequency) && item.repeatAnchorOn ? { frequency: item.repeatFrequency, anchorOn: item.repeatAnchorOn } : null;
}

/** The rule a row's ↻ and its hover say: the Item's own schedule, counted from the day it counts from, or none. */
export function rowRuleOf(item: {
  repeatFrequency?: RepeatFrequency | null | undefined;
  repeatAnchorOn?: string | null | undefined;
}): RepeatRule | null {
  const own = repeatOf(item);
  return own ? { frequency: own.frequency, nextOn: own.anchorOn, dueAfterDays: null } : null;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/** *Weekly on Monday* - the rule alone, which is also what the row's ↻ says on hover after "Recurring". */
export function ruleLabel(rule: Pick<RepeatRule, 'frequency' | 'nextOn'>): string {
  const { year, month, date } = partsOf(rule.nextOn);
  switch (rule.frequency) {
    case 'daily':
      return 'Daily';
    case 'weekly':
      return `Weekly on ${WEEKDAYS[utcDay(year, month, date).getUTCDay()]}`;
    case 'monthly':
      return `Monthly on the ${ordinal(date)}`;
    case 'quarterly': {
      const months = [0, 3, 6, 9].map((step) => MONTHS[(month - 1 + step) % 12]);
      return `Quarterly on the ${ordinal(date)} of ${months.join(', ')}`;
    }
    case 'yearly':
      return `Yearly on ${date} ${MONTHS_LONG[month - 1]}`;
  }
}

/** The row's hover: *Recurring weekly on Monday*. */
export function recurringTitle(rule: Pick<RepeatRule, 'frequency' | 'nextOn'>): string {
  return `Recurring ${ruleLabel(rule).replace(/^./u, (first) => first.toLowerCase())}`;
}

// --- A schedule as the Repeats box says it: how often, and the day within that period ("Repeats: its box sets the
// --- whole schedule, so a schedule can say the last day of the month", issue 2287). The rule is chosen in the box and
// --- stored as one day the schedule counts from (`repeatAnchorOn`); the count above is unchanged, so every rule has to
// --- be carried by choosing that day well.

/** A day of the month the box offers: the 1st to the 30th, or the last day. */
export type MonthDay = number | 'last';

/** How many days of the month the box offers by number; the 31st is *the last day*. */
export const MOST_MONTH_DAY = 30;

/** What the Repeats box holds: how often, and the day within that period. Only the fields of `frequency` count. */
export interface RepeatChoice {
  frequency: RepeatFrequency;
  /** Weekly: 0 Sunday to 6 Saturday. */
  weekday: number;
  /** Monthly, quarterly and yearly. */
  monthDay: MonthDay;
  /** Quarterly: which month of the quarter, 0 to 2. */
  quarterMonth: number;
  /** Yearly: 1 to 12. */
  month: number;
}

const weekdayOf = (day: string): number => {
  const { year, month, date } = partsOf(day);
  return utcDay(year, month, date).getUTCDay();
};

/** A day in a month, or the month's last day where it is shorter (`monthDay` over its length). */
function onMonthDay(year: number, month: number, monthDay: MonthDay): string {
  const last = daysInMonth(year, month);
  return dayFrom(year, month, monthDay === 'last' ? last : Math.min(monthDay, last));
}

/**
 * The rule a day carries, which is where the box opens: a stored schedule reads its rule back from the day it counts
 * from, and an Item that does not repeat from its own due date. A 31st is *the last day*, and so is 29 February for a
 * yearly schedule; any other day is that day, so a schedule that counts from 30 November opens on *the 30th*.
 */
export function choiceOf(frequency: RepeatFrequency, day: string): RepeatChoice {
  const { month, date } = partsOf(day);
  const last = date === 31 || (frequency === 'yearly' && month === 2 && date === 29);
  return { frequency, weekday: weekdayOf(day), monthDay: last ? 'last' : date, quarterMonth: (month - 1) % 3, month };
}

/** Whether two choices are the same rule, judged on the fields their frequency uses. */
export function sameChoice(a: RepeatChoice, b: RepeatChoice): boolean {
  if (a.frequency !== b.frequency) return false;
  switch (a.frequency) {
    case 'daily':
      return true;
    case 'weekly':
      return a.weekday === b.weekday;
    case 'monthly':
      return a.monthDay === b.monthDay;
    case 'quarterly':
      return a.monthDay === b.monthDay && a.quarterMonth === b.quarterMonth;
    case 'yearly':
      return a.monthDay === b.monthDay && a.month === b.month;
  }
}

/** Whether `month` (1 to 12) is one the choice falls in. */
function inChoiceMonth(choice: RepeatChoice, month: number): boolean {
  if (choice.frequency === 'quarterly') return (month - 1) % 3 === choice.quarterMonth;
  if (choice.frequency === 'yearly') return month === choice.month;
  return true;
}

/** The first day on or after `from` the choice falls on. */
function firstDayOnFrom(choice: RepeatChoice, from: string): string {
  if (choice.frequency === 'daily') return from;
  if (choice.frequency === 'weekly') return daysOnFrom(from, (choice.weekday - weekdayOf(from) + 7) % 7);
  const { year, month } = partsOf(from);
  for (let step = 0; step < 25; step += 1) {
    const index = year * 12 + (month - 1) + step;
    const [onYear, onMonth] = [Math.floor(index / 12), (index % 12) + 1];
    if (!inChoiceMonth(choice, onMonth)) continue;
    const candidate = onMonthDay(onYear, onMonth, choice.monthDay);
    if (candidate >= from) return candidate;
  }
  return from;
}

/** The first day of the period `day` is in: its week (Monday first), month, quarter or year; a day for daily. */
function periodStart(frequency: RepeatFrequency, day: string): string {
  const { year, month } = partsOf(day);
  switch (frequency) {
    case 'daily':
      return day;
    case 'weekly':
      return daysOnFrom(day, -((weekdayOf(day) + 6) % 7));
    case 'monthly':
      return dayFrom(year, month, 1);
    case 'quarterly':
      return dayFrom(year, month - ((month - 1) % 3), 1);
    case 'yearly':
      return dayFrom(year, 1, 1);
  }
}

/**
 * The day this one is due, worked out from the choice: the first day it falls on, counted from the start of the period
 * `dueDate` is already in, and never before `today`. An Item with no due date counts from `today`. So Thursday 17
 * December changed to Friday becomes Friday 18 December, in the same week.
 */
export function dueDayFor(choice: RepeatChoice, dueDate: string | null, today: string): string {
  const start = dueDate === null ? today : periodStart(choice.frequency, dueDate);
  return firstDayOnFrom(choice, start > today ? start : today);
}

/**
 * The day a schedule counts from that makes today's count (`periodsAfter`, every period counted from this day itself)
 * fall where the choice says, never after `dueDay`: the latest day on or before it that carries the rule. *The last
 * day* is carried by a 31st in a matching month, so a shorter month falls on its last day; for a yearly February it is
 * 29 February of a leap year; *the 29th* and *the 30th* by that day, which a shorter month clamps.
 */
export function anchorFor(choice: RepeatChoice, dueDay: string): string {
  if (choice.frequency === 'daily' || choice.frequency === 'weekly') return dueDay;
  const { year, month } = partsOf(dueDay);
  for (let back = 0; back < 12 * 9; back += 1) {
    const index = year * 12 + (month - 1) - back;
    const [onYear, onMonth] = [Math.floor(index / 12), (index % 12) + 1];
    if (!inChoiceMonth(choice, onMonth)) continue;
    const length = daysInMonth(onYear, onMonth);
    let date: number;
    if (choice.monthDay !== 'last') date = choice.monthDay;
    else if (choice.frequency === 'yearly') date = onMonth === 2 ? 29 : length;
    else date = 31;
    if (date > length) continue;
    const candidate = dayFrom(onYear, onMonth, date);
    if (candidate <= dueDay) return candidate;
  }
  return dueDay;
}

/**
 * Why a schedule counting from `anchorOn` cannot have `dueDate` as this one's day, or null where it can: the due date
 * has to be a day the schedule falls on, and the day it counts from cannot come after it.
 */
export function scheduleRefusal(frequency: RepeatFrequency, anchorOn: string, dueDate: string): string | null {
  if (anchorOn > dueDate) return 'A schedule cannot count from a day after the day this one is due.';
  if (firstDayAfter(anchorOn, frequency, daysOnFrom(dueDate, -1)) !== dueDate) return 'That due date is not a day this schedule falls on.';
  return null;
}
