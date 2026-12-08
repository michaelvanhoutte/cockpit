import { describe, expect, it } from 'vitest';
import {
  firstDayAfter,
  nextRepeatDay,
  recurringTitle,
  repeatOf,
  rowRuleOf,
  repeatRuleSchema,
  ruleLabel,
  type RepeatFrequency,
  type RepeatRule,
} from '../../../src/domain/series.js';

/**
 * L1: how a schedule is said - a row's hover and the chip's label - and the day
 * the next Item is due. Pure: the days are given, never read.
 */

const weekly: RepeatRule = { frequency: 'weekly', nextOn: '2026-11-02', dueAfterDays: 5 };

describe('Item editing', () => {
  describe('a repeating Item comes back on the next day its rule counts from, never on one already passed', () => {
    it.each<{ situation: string; frequency: RepeatRule['frequency']; from: string; after: string; next: string }>([
      { situation: 'weekly, the day after it came back', frequency: 'weekly', from: '2026-11-02', after: '2026-11-02', next: '2026-11-09' },
      { situation: 'daily', frequency: 'daily', from: '2026-11-02', after: '2026-11-02', next: '2026-11-03' },
      { situation: 'quarterly', frequency: 'quarterly', from: '2027-01-01', after: '2027-01-01', next: '2027-04-01' },
      { situation: 'yearly', frequency: 'yearly', from: '2026-11-02', after: '2026-11-02', next: '2027-11-02' },
      { situation: 'monthly on the 31st, in a month of 30 days', frequency: 'monthly', from: '2027-03-31', after: '2027-03-31', next: '2027-04-30' },
      { situation: 'monthly on the 31st, back on the 31st the month after', frequency: 'monthly', from: '2027-03-31', after: '2027-04-30', next: '2027-05-31' },
      { situation: 'quarterly on the 31st, through a short quarter', frequency: 'quarterly', from: '2027-01-31', after: '2027-04-30', next: '2027-07-31' },
      { situation: 'yearly on 29 February, in a year without one', frequency: 'yearly', from: '2028-02-29', after: '2028-02-29', next: '2029-02-28' },
      { situation: 'yearly on 29 February, back on it in the next leap year', frequency: 'yearly', from: '2028-02-29', after: '2031-02-28', next: '2032-02-29' },
      { situation: 'weekly, three weeks after a day missed', frequency: 'weekly', from: '2026-11-02', after: '2026-11-25', next: '2026-11-30' },
      { situation: 'weekly, on a day it comes round on', frequency: 'weekly', from: '2026-11-02', after: '2026-11-16', next: '2026-11-23' },
      { situation: 'monthly, years after the day it counts from', frequency: 'monthly', from: '2026-01-31', after: '2030-02-27', next: '2030-02-28' },
      { situation: 'daily, from a day still to come', frequency: 'daily', from: '2026-12-01', after: '2026-11-02', next: '2026-12-01' },
    ])('$situation', ({ frequency, from, after, next }) => {
      expect(firstDayAfter(from, frequency, after)).toBe(next);
    });
  });

  describe("a repeating Item's row hover names how often it recurs", () => {
    it.each<{ situation: string; rule: RepeatRule; says: string }>([
      { situation: 'weekly from a Monday', rule: weekly, says: 'Recurring weekly on Monday' },
      { situation: 'daily', rule: { ...weekly, frequency: 'daily' }, says: 'Recurring daily' },
      { situation: 'yearly', rule: { ...weekly, frequency: 'yearly' }, says: 'Recurring yearly on 2 November' },
    ])('$situation', ({ rule, says }) => {
      expect(recurringTitle(rule)).toBe(says);
      expect(ruleLabel(rule)).toBe(says.replace(/^Recurring (.)/u, (_all, first: string) => first.toUpperCase()));
    });
  });

  describe('a rule that cannot be set is turned away', () => {
    it.each<{ situation: string; rule: unknown; takes: boolean }>([
      { situation: 'a frequency outside the list', rule: { ...weekly, frequency: 'fortnightly' }, takes: false },
      { situation: 'a negative due gap', rule: { ...weekly, dueAfterDays: -1 }, takes: false },
      { situation: 'a due gap over 366 days', rule: { ...weekly, dueAfterDays: 367 }, takes: false },
      { situation: 'a due gap that is not whole days', rule: { ...weekly, dueAfterDays: 1.5 }, takes: false },
      { situation: 'a Next on that is not a calendar day', rule: { ...weekly, nextOn: 'next monday' }, takes: false },
      { situation: 'a due gap of 0 days', rule: { ...weekly, dueAfterDays: 0 }, takes: true },
      { situation: 'a due gap of 366 days', rule: { ...weekly, dueAfterDays: 366 }, takes: true },
      { situation: 'no due gap', rule: { ...weekly, dueAfterDays: null }, takes: true },
    ])('$situation', ({ rule, takes }) => {
      expect(repeatRuleSchema.safeParse(rule).success).toBe(takes);
    });
  });

  describe('the next Item is due one period after the day the schedule counts from, and never before today', () => {
    const on = (frequency: RepeatFrequency, anchorOn: string) => ({ frequency, anchorOn });

    it.each<{ situation: string; schedule: { frequency: RepeatFrequency; anchorOn: string }; dueDate: string | null; today: string; next: string }>([
      { situation: 'weekly, due Mon 21 Dec, finished that day', schedule: on('weekly', '2026-12-21'), dueDate: '2026-12-21', today: '2026-12-21', next: '2026-12-28' },
      { situation: 'weekly, finished a week early', schedule: on('weekly', '2026-12-21'), dueDate: '2026-12-21', today: '2026-12-14', next: '2026-12-28' },
      { situation: 'monthly counted from 31 Jan, the first one', schedule: on('monthly', '2027-01-31'), dueDate: '2027-01-31', today: '2027-01-31', next: '2027-02-28' },
      { situation: 'monthly counted from 31 Jan, the one after it', schedule: on('monthly', '2027-01-31'), dueDate: '2027-02-28', today: '2027-02-28', next: '2027-03-31' },
      { situation: 'quarterly across a year end', schedule: on('quarterly', '2026-12-15'), dueDate: '2026-12-15', today: '2026-12-15', next: '2027-03-15' },
      { situation: 'yearly across a year end', schedule: on('yearly', '2026-12-15'), dueDate: '2026-12-15', today: '2026-12-15', next: '2027-12-15' },
      { situation: 'daily', schedule: on('daily', '2026-12-31'), dueDate: '2026-12-31', today: '2026-12-31', next: '2027-01-01' },
      { situation: 'weekly, finished three weeks late', schedule: on('weekly', '2026-12-21'), dueDate: '2026-12-21', today: '2027-01-11', next: '2027-01-11' },
      { situation: 'weekly, finished three weeks late and a day', schedule: on('weekly', '2026-12-21'), dueDate: '2026-12-21', today: '2027-01-12', next: '2027-01-18' },
      { situation: 'no due date, counted from the day it was made to repeat', schedule: on('weekly', '2026-12-21'), dueDate: null, today: '2026-12-21', next: '2026-12-28' },
      { situation: 'no due date, finished long after', schedule: on('monthly', '2026-12-21'), dueDate: null, today: '2027-03-02', next: '2027-03-21' },
    ])('$situation', ({ schedule, dueDate, today, next }) => {
      expect(nextRepeatDay(schedule, dueDate, today)).toBe(next);
    });
  });

  describe('a row shows an Item’s own schedule where it has one', () => {
    it.each([
      { situation: 'a schedule', item: { repeatFrequency: 'weekly' as const, repeatAnchorOn: '2026-12-21' }, schedule: { frequency: 'weekly', anchorOn: '2026-12-21' } },
      { situation: 'no schedule', item: { repeatFrequency: null, repeatAnchorOn: null }, schedule: null },
      { situation: 'a saved read from before schedules', item: {}, schedule: null },
    ])('reads $situation', ({ item, schedule }) => {
      expect(repeatOf(item)).toEqual(schedule);
    });

    it.each([
      {
        situation: 'an Item with its own schedule',
        item: { repeatFrequency: 'monthly' as const, repeatAnchorOn: '2027-01-31' },
        hover: 'Recurring monthly on the 31st',
      },
      {
        situation: 'an Item carried over from a recurring item of the old kind, by the schedule it was given',
        item: { seriesId: '018f0000-0000-7000-8000-0000000000aa', repeatFrequency: 'daily' as const, repeatAnchorOn: '2026-11-02' },
        hover: 'Recurring daily',
      },
      { situation: 'an Item that repeats no way', item: { repeatFrequency: null, repeatAnchorOn: null }, hover: null },
    ])('hovers $situation as its schedule says', ({ item, hover }) => {
      const rule = rowRuleOf(item);
      expect(rule === null ? null : recurringTitle(rule)).toBe(hover);
    });
  });
});
