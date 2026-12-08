import { dayOf } from '@cockpit/shared';
import { dayLabel, shortDayLabel } from './dateFormat';

/**
 * How near a due date is, as the pill a row wears for it. Replaces the row's
 * own colour ("Colour an action's own deadline as it approaches, and mark it
 * red once passed", issue 473), which read as unclear across a whole list: the
 * row stays ordinary and only the pill says how near the deadline is.
 *
 * Pure, and given `now` rather than reading a clock, so it is provable without
 * one (the testing skill's L1/F1 restriction, the same reason `waited.ts` is).
 */
export type DeadlineLevel = 'week' | 'near' | 'today' | 'over';

export interface Deadline {
  level: DeadlineLevel;
  /** What the pill says: "Due in 5d", "Due tomorrow", "Due today", "Overdue 2d". */
  label: string;
}

/** How many days ahead a deadline starts to show at all: further out, the date on the meta line is all there is. */
export const DEADLINE_SHOWS_WITHIN_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * What each stage of a deadline's pill looks like: a quiet outline within a
 * week, a soft fill within two days, solid amber on the day, red once passed.
 * The colours are `--color-due-*` and `--color-over-deep` (styles.css); the red
 * is the one the swipe reveal already writes white on.
 */
export const DEADLINE_PILLS: Record<DeadlineLevel, string> = {
  week: 'border border-due text-due-ink',
  near: 'bg-due-soft text-due-ink',
  today: 'bg-due text-due-deep',
  over: 'bg-over-deep text-white',
};

/**
 * The pill for a due date, or `null` while it is further off than a week, for
 * no due date, and for anything that is not really a date. Counted in the
 * viewer's own calendar days, the way the Filter's own due-date windows are
 * (`packages/shared/src/domain/filters.ts`'s `holdsFor`): a date-only string is UTC midnight, and so is
 * what `dayOf` answers for today, so their difference is a whole number of
 * days.
 *
 * Calm at a distance and louder as it closes: a quiet outline within a week, a
 * soft fill within two days, solid on the day, red once passed - and no further
 * escalation however long past it is, only the count.
 */
export function deadlineOf(dueDate: string | null, now: number): Deadline | null {
  if (dueDate === null) return null;
  const days = Math.round((Date.parse(dueDate) - Date.parse(dayOf(new Date(now)))) / DAY_MS);
  if (Number.isNaN(days)) return null;
  if (days < 0) return { level: 'over', label: `Overdue ${-days}d` };
  if (days === 0) return { level: 'today', label: 'Due today' };
  if (days === 1) return { level: 'near', label: 'Due tomorrow' };
  if (days === 2) return { level: 'near', label: 'Due in 2d' };
  if (days <= DEADLINE_SHOWS_WITHIN_DAYS) return { level: 'week', label: `Due in ${days}d` };
  return null;
}

/**
 * What a due date reads as on the row, or `null` for none and for anything
 * that is not really a date. Defensive the same way `usableInstant`
 * (`AdminPage.tsx`) is: `dueDate` is store-validated, but a row does not
 * crash on a value it did not itself write.
 *
 * A day with no time attached: the same day in every zone, in the order of the
 * viewer's region (`dateFormat.ts`).
 */
export function dueDateLabel(dueDate: string | null): string | null {
  return dueDate === null ? null : dayLabel(dueDate);
}

/**
 * A due date as a phone's narrow strip shows it: day and month ("29 Oct", in
 * the viewer's own order), with a two-digit year only when the date is not in
 * `now`'s year ("29 Dec 27"). `null` for none and for anything that is not
 * really a date, as `dueDateLabel` is. Given `now` rather than reading a clock.
 */
export function shortDueDateLabel(dueDate: string | null, now: Date): string | null {
  return dueDate === null ? null : shortDayLabel(dueDate, now);
}

/** How far off a due date is: red once passed, amber within a week, plain beyond it. */
export type DueWordTone = 'late' | 'soon' | 'later';

/**
 * A due date as the one coloured word at the right end of a row: *9 days late*,
 * *Yesterday*, *Today*, *Tomorrow*, *In 3 days* up to a week off, and the date
 * ("1 Jan", `shortDueDateLabel`) beyond it. `null` for none and for anything
 * that is not really a date. Counted in the viewer's own calendar days, as
 * `deadlineOf` does, and given `now` rather than reading a clock.
 */
export function dueWordOf(dueDate: string | null, now: number): { text: string; tone: DueWordTone } | null {
  if (dueDate === null) return null;
  const days = Math.round((Date.parse(dueDate) - Date.parse(dayOf(new Date(now)))) / DAY_MS);
  if (Number.isNaN(days)) return null;
  if (days < -1) return { text: `${-days} days late`, tone: 'late' };
  if (days === -1) return { text: 'Yesterday', tone: 'late' };
  if (days === 0) return { text: 'Today', tone: 'soon' };
  if (days === 1) return { text: 'Tomorrow', tone: 'soon' };
  if (days <= DEADLINE_SHOWS_WITHIN_DAYS) return { text: `In ${days} days`, tone: 'soon' };
  return { text: shortDueDateLabel(dueDate, new Date(now)) ?? '', tone: 'later' };
}

/** What each tone of a row's due word is written in (`--color-over-deep-ink`, `--color-due-ink`, `--color-ink-faint`; styles.css). */
export const DUE_WORD_INKS: Record<DueWordTone, string> = {
  late: 'text-over-deep-ink',
  soon: 'text-due-ink',
  later: 'text-ink-faint',
};
