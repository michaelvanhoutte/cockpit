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
 */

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

/** The columns a board by due date draws, in order, each with the rows that fall in it. */
export function dueColumns<T extends { dueDate: string | null }>(rows: readonly T[], today: Day): DueColumn<T>[] {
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
  const columns = (Object.keys(NAMES) as DueColumnKey[])
    // *This week* with no day left is not a column.
    .filter((key) => key !== 'week' || spans.week.length > 0)
    .map((key): DueColumn<T> => ({ key, name: NAMES[key], days: spans[key], ...(key === 'later' && { from: daysAfter(sunday, 8) }), cards: [] }));
  const at = new Map(columns.map((column) => [column.key, column]));
  for (const row of rows) at.get(dueColumnOf(row.dueDate, today))!.cards.push(row);
  // Soonest first; `sort` is stable, so the order the rows came in breaks a tie.
  for (const column of columns) column.cards.sort((a, b) => ((a.dueDate ?? '') < (b.dueDate ?? '') ? -1 : (a.dueDate ?? '') > (b.dueDate ?? '') ? 1 : 0));
  return columns;
}
