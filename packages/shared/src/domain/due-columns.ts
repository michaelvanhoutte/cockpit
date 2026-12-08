import { daysAfter, weekContaining } from './filters.js';
import type { Day } from './filters.js';

/**
 * The columns of a Panel drawn as a board by due date ("Panels: tasks can't be
 * seen or planned by when they are due…", issue 2220), worked out on the device
 * from the Items it holds and the day it is there.
 *
 * | Column | Holds |
 * |---|---|
 * | Overdue | before today |
 * | Today | today |
 * | Tomorrow | the day after |
 * | This week | the rest of this week, Monday to Sunday, after tomorrow |
 * | Next week | next Monday to next Sunday, after tomorrow |
 * | Later | after next Sunday |
 * | No date | no due date |
 *
 * **The week is the one a Filter's *this week* reads** (`weekContaining`).
 * **A column with no day left is not drawn**: *This week* on a Saturday or a
 * Sunday has only days that Today and Tomorrow already hold. Inside a column the
 * cards go soonest first, and the order they were handed in breaks a tie.
 *
 * **Where seven columns do not fit the Panel's width, columns fold into their
 * neighbour** ("Due-date board: seven columns leave titles unreadable on a
 * narrow Panel…", issue 2223), in this order while there are more drawn than fit:
 *
 * | Fits | Folds |
 * |---|---|
 * | 6 | *Next week* into *Later* |
 * | 5 | *Tomorrow* into *This week* |
 * | 4 | *Overdue* into *Today*, which is then named *Overdue and today* |
 *
 * A folded column takes the days of both. **Four columns are drawn at every
 * width**, a phone's too, each narrower than `DUE_COLUMN_MIN_WIDTH` where four do
 * not fit: the board never goes to tabs. Worked out from the width each time,
 * stored nowhere.
 *
 * **At a weekend the *Tomorrow* fold does not apply**, since there is no *This
 * week* to fold into: *Tomorrow* stays, and the next fold runs in its place.
 * *Later*, once *Next week* is folded into it, starts after the days still
 * drawn: Monday on a Saturday, Tuesday on a Sunday (Monday is *Tomorrow*).
 */

/** The least a column is drawn at, in pixels, so a title stays readable. */
export const DUE_COLUMN_MIN_WIDTH = 220;
/** The board's gap between columns and its padding, in pixels. */
export const DUE_BOARD_GAP = 12;
export const DUE_BOARD_PADDING = 12;
/** The fewest columns drawn, whatever the width: the board folds this far and no further. */
export const DUE_COLUMNS_FEWEST = 4;

/** How many columns of at least `DUE_COLUMN_MIN_WIDTH` a board of this width holds, from `DUE_COLUMNS_FEWEST` to seven; every one where the width is not known yet. */
export function dueColumnsThatFit(width: number | null): number {
  if (width === null) return 7;
  return Math.max(DUE_COLUMNS_FEWEST, Math.min(7, Math.floor((width - 2 * DUE_BOARD_PADDING + DUE_BOARD_GAP) / (DUE_COLUMN_MIN_WIDTH + DUE_BOARD_GAP))));
}

export type DueColumnKey = 'overdue' | 'today' | 'tomorrow' | 'week' | 'next' | 'later' | 'none';

export interface DueColumn<T> {
  key: DueColumnKey;
  name: string;
  /** The days this column covers; none for the columns that are not a run of days. */
  days: Day[];
  /** *Later* only: the first day it covers, any day from then on being its own. */
  from?: Day;
  cards: T[];
}

const NAMES: Record<DueColumnKey, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'This week',
  next: 'Next week',
  later: 'Later',
  none: 'No date',
};

function daysFrom(from: Day, to: Day): Day[] {
  const days: Day[] = [];
  for (let day = from; day <= to; day = daysAfter(day, 1)) days.push(day);
  return days;
}

/**
 * The column a due date falls in, measured from `today`. A date the columns
 * cannot place (not a day at all) is read as the last day it could be: Later.
 */
export function dueColumnOf(dueDate: string | null, today: Day): DueColumnKey {
  if (dueDate === null) return 'none';
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'today';
  if (dueDate === daysAfter(today, 1)) return 'tomorrow';
  const { to: thisSunday } = weekContaining(today);
  if (dueDate <= thisSunday) return 'week';
  if (dueDate <= daysAfter(thisSunday, 7)) return 'next';
  return 'later';
}

/**
 * The columns a board by due date draws, in order, each with the rows that fall in it. `fit` is how many columns the
 * width holds (`dueColumnsThatFit`): fewer than are drawn folds them in the order above.
 */
export function dueColumns<T extends { dueDate: string | null }>(rows: readonly T[], today: Day, fit = 7): DueColumn<T>[] {
  const tomorrow = daysAfter(today, 1);
  const { to: sunday } = weekContaining(today);
  const afterTomorrow = (day: Day) => day > tomorrow;
  const spans: Record<DueColumnKey, Day[]> = {
    overdue: [],
    today: [today],
    tomorrow: [tomorrow],
    week: daysFrom(tomorrow, sunday).filter(afterTomorrow),
    next: daysFrom(daysAfter(sunday, 1), daysAfter(sunday, 7)).filter(afterTomorrow),
    later: [],
    none: [],
  };
  let columns = (Object.keys(NAMES) as DueColumnKey[])
    // *This week* with no day left is not a column.
    .filter((key) => key !== 'week' || spans.week.length > 0)
    .map((key): DueColumn<T> => ({ key, name: NAMES[key], days: spans[key], ...(key === 'later' && { from: daysAfter(sunday, 8) }), cards: [] }));
  // Where a folded column's cards go instead.
  const into: Partial<Record<DueColumnKey, DueColumnKey>> = {};
  const edit = (key: DueColumnKey, change: Partial<DueColumn<T>>) => {
    columns = columns.map((column) => (column.key === key ? { ...column, ...change } : column));
  };
  const folds: (() => void)[] = [
    // Next week into Later, which then takes any day after this week; on a Sunday Tomorrow (Monday) is still drawn, so from Tuesday.
    () => {
      columns = columns.filter((column) => column.key !== 'next');
      into.next = 'later';
      edit('later', { from: daysAfter(tomorrow > sunday ? tomorrow : sunday, 1) });
    },
    // Tomorrow into This week. At a weekend there is no This week to fold into, so nothing is folded and the next fold runs.
    () => {
      if (!columns.some((column) => column.key === 'week')) return;
      columns = columns.flatMap((column) =>
        column.key === 'tomorrow' ? [{ ...column, key: 'week' as const, name: NAMES.week, days: daysFrom(tomorrow, sunday) }] : column.key === 'week' ? [] : [column],
      );
      into.tomorrow = 'week';
    },
    // Overdue into Today.
    () => {
      columns = columns.filter((column) => column.key !== 'overdue');
      into.overdue = 'today';
      edit('today', { name: 'Overdue and today' });
    },
  ];
  for (const fold of folds) if (columns.length > fit) fold();
  const at = new Map(columns.map((column) => [column.key, column]));
  const placeOf = (key: DueColumnKey): DueColumnKey => (into[key] === undefined ? key : placeOf(into[key]!));
  for (const row of rows) at.get(placeOf(dueColumnOf(row.dueDate, today)))!.cards.push(row);
  // Soonest first; `sort` is stable, so the order the rows came in breaks a tie.
  for (const column of columns) column.cards.sort((a, b) => ((a.dueDate ?? '') < (b.dueDate ?? '') ? -1 : (a.dueDate ?? '') > (b.dueDate ?? '') ? 1 : 0));
  return columns;
}
