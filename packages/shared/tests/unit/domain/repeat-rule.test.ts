import { describe, expect, it } from 'vitest';
import {
  anchorFor,
  choiceOf,
  dueDayFor,
  nextRepeatDay,
  scheduleRefusal,
  type MonthDay,
  type RepeatChoice,
  type RepeatFrequency,
} from '../../../src/domain/series.js';

/**
 * L1: the Repeats box's arithmetic ("Repeats: its box sets the whole schedule, so a schedule can say the last day of
 * the month", issue 2287): the due date a rule gives, the day a schedule counts from so today's count lands where the
 * rule says, and the rule read back from a stored day. Pure: the days are given, never read.
 */

/** Wed 9 Dec 2026. */
const TODAY = '2026-12-09';

const choice = (frequency: RepeatFrequency, over: Partial<RepeatChoice> = {}): RepeatChoice => ({
  frequency,
  weekday: 4,
  monthDay: 1,
  quarterMonth: 0,
  month: 1,
  ...over,
});

/** The next three days the existing count gives from the day this one is due on, with the day the schedule counts from. */
function nextThree(rule: RepeatChoice, due: string): string[] {
  const anchorOn = anchorFor(rule, due);
  const days: string[] = [];
  let from = due;
  for (let at = 0; at < 3; at += 1) {
    from = nextRepeatDay({ frequency: rule.frequency, anchorOn }, from, TODAY);
    days.push(from);
  }
  return days;
}

describe('Item editing', () => {
  describe('a rule gives this one its due date: the first day it falls on from the start of the period this one is due in, never before today', () => {
    it.each<{ situation: string; rule: RepeatChoice; dueDate: string | null; gives: string }>([
      { situation: 'weekly on Friday, this one due Thursday 17 Dec', rule: choice('weekly', { weekday: 5 }), dueDate: '2026-12-17', gives: '2026-12-18' },
      { situation: 'weekly on Monday, this one due Thursday 17 Dec', rule: choice('weekly', { weekday: 1 }), dueDate: '2026-12-17', gives: '2026-12-14' },
      { situation: 'weekly on Monday, this one due Thursday 10 Dec (the week\'s Monday has passed)', rule: choice('weekly', { weekday: 1 }), dueDate: '2026-12-10', gives: '2026-12-14' },
      { situation: 'monthly on the last day, due 17 Dec', rule: choice('monthly', { monthDay: 'last' }), dueDate: '2026-12-17', gives: '2026-12-31' },
      { situation: 'quarterly on the last day of the 3rd month, due 17 Dec', rule: choice('quarterly', { monthDay: 'last', quarterMonth: 2 }), dueDate: '2026-12-17', gives: '2026-12-31' },
      { situation: 'quarterly on the last day of the 1st month, due 17 Dec', rule: choice('quarterly', { monthDay: 'last', quarterMonth: 0 }), dueDate: '2026-12-17', gives: '2027-01-31' },
      { situation: 'yearly on the 15th of March, due 17 Dec', rule: choice('yearly', { monthDay: 15, month: 3 }), dueDate: '2026-12-17', gives: '2027-03-15' },
      { situation: 'daily, due 17 Dec', rule: choice('daily'), dueDate: '2026-12-17', gives: '2026-12-17' },
      { situation: 'weekly on Thursday, with no due date (counted from today)', rule: choice('weekly', { weekday: 4 }), dueDate: null, gives: '2026-12-10' },
      { situation: 'monthly on the 30th, with February next', rule: choice('monthly', { monthDay: 30 }), dueDate: '2027-02-10', gives: '2027-02-28' },
    ])('$situation', ({ rule, dueDate, gives }) => {
      expect(dueDayFor(rule, dueDate, TODAY)).toBe(gives);
    });
  });

  describe('the day a schedule counts from carries its rule, so the count lands where the rule says', () => {
    it.each<{ situation: string; rule: RepeatChoice; due: string; then: string[] }>([
      { situation: 'monthly on the last day', rule: choice('monthly', { monthDay: 'last' }), due: '2026-12-31', then: ['2027-01-31', '2027-02-28', '2027-03-31'] },
      { situation: 'quarterly on the last day of the 3rd month', rule: choice('quarterly', { monthDay: 'last', quarterMonth: 2 }), due: '2026-12-31', then: ['2027-03-31', '2027-06-30', '2027-09-30'] },
      { situation: 'quarterly on the last day of the 2nd month', rule: choice('quarterly', { monthDay: 'last', quarterMonth: 1 }), due: '2027-02-28', then: ['2027-05-31', '2027-08-31', '2027-11-30'] },
      { situation: 'monthly on the 28th, this one in February', rule: choice('monthly', { monthDay: 28 }), due: '2027-02-28', then: ['2027-03-28', '2027-04-28', '2027-05-28'] },
      { situation: 'monthly on the 30th', rule: choice('monthly', { monthDay: 30 }), due: '2026-12-30', then: ['2027-01-30', '2027-02-28', '2027-03-30'] },
      { situation: 'monthly on the 29th, across a leap year', rule: choice('monthly', { monthDay: 29 }), due: '2027-12-29', then: ['2028-01-29', '2028-02-29', '2028-03-29'] },
      { situation: 'yearly on the last day of February', rule: choice('yearly', { monthDay: 'last', month: 2 }), due: '2027-02-28', then: ['2028-02-29', '2029-02-28', '2030-02-28'] },
    ])('$situation', ({ rule, due, then }) => {
      expect(nextThree(rule, due)).toEqual(then);
    });

    it.each<{ situation: string; rule: RepeatChoice; due: string }>([
      { situation: 'monthly on the last day, this one in a 30-day month', rule: choice('monthly', { monthDay: 'last' }), due: '2027-04-30' },
      { situation: 'monthly on the 30th, this one in February', rule: choice('monthly', { monthDay: 30 }), due: '2027-02-28' },
      { situation: 'quarterly on the last day of the 2nd month, this one in February', rule: choice('quarterly', { monthDay: 'last', quarterMonth: 1 }), due: '2027-02-28' },
      { situation: 'yearly on the last day of February, this one in a year without a 29th', rule: choice('yearly', { monthDay: 'last', month: 2 }), due: '2027-02-28' },
      { situation: 'weekly', rule: choice('weekly'), due: '2026-12-17' },
      { situation: 'daily', rule: choice('daily'), due: '2026-12-17' },
    ])('is never after this one is due, and this one is on it: $situation', ({ rule, due }) => {
      const anchorOn = anchorFor(rule, due);
      expect(anchorOn <= due).toBe(true);
      expect(scheduleRefusal(rule.frequency, anchorOn, due)).toBeNull();
    });
  });

  describe('the box opens on the rule a stored schedule carries', () => {
    it.each<{ situation: string; frequency: RepeatFrequency; counts: string; opens: Partial<RepeatChoice> }>([
      { situation: 'monthly, counting from a 31st', frequency: 'monthly', counts: '2026-12-31', opens: { monthDay: 'last' } },
      { situation: 'monthly, counting from 30 November (made with the old box)', frequency: 'monthly', counts: '2026-11-30', opens: { monthDay: 30 } },
      { situation: 'yearly, counting from 29 February', frequency: 'yearly', counts: '2028-02-29', opens: { monthDay: 'last', month: 2 } },
      { situation: 'quarterly, counting from 31 January', frequency: 'quarterly', counts: '2027-01-31', opens: { monthDay: 'last', quarterMonth: 0 } },
      { situation: 'weekly, counting from a Thursday', frequency: 'weekly', counts: '2026-12-17', opens: { weekday: 4 } },
      { situation: 'monthly, counting from 29 February', frequency: 'monthly', counts: '2028-02-29', opens: { monthDay: 29 } satisfies { monthDay: MonthDay } },
    ])('$situation', ({ frequency, counts, opens }) => {
      expect(choiceOf(frequency, counts)).toMatchObject({ frequency, ...opens });
    });

    it('an Item that does not repeat opens weekly on its due date\'s weekday', () => {
      expect(choiceOf('weekly', '2026-12-17')).toMatchObject({ frequency: 'weekly', weekday: 4 });
    });
  });

  describe('a due date off its schedule, or a day it counts from after it, is turned away with a reason', () => {
    it.each<{ situation: string; anchorOn: string; dueDate: string; refused: boolean }>([
      { situation: 'a due date the schedule falls on', anchorOn: '2026-12-31', dueDate: '2027-03-31', refused: false },
      { situation: 'a due date that is not a day the schedule falls on', anchorOn: '2026-12-31', dueDate: '2027-03-30', refused: true },
      { situation: 'a day it counts from after this one is due', anchorOn: '2027-03-31', dueDate: '2026-12-31', refused: true },
    ])('$situation', ({ anchorOn, dueDate, refused }) => {
      expect(scheduleRefusal('quarterly', anchorOn, dueDate) !== null).toBe(refused);
    });
  });
});
