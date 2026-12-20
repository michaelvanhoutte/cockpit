import { describe, expect, it } from 'vitest';
import type { Item } from '../../../src/domain/item.js';
import { dayKeyOf, dayNameOf, groupedByDay, inDayOrder } from '../../../src/domain/day-groups.js';

/**
 * L1: which day an Item stands under, and what the heading says, are decisions over a value. That a Panel keeps its
 * grouping is apps/api/tests/integration/http/panel-settings.test.ts, and that the board draws these headings is
 * apps/web/tests/unit/components/PanelBoard.test.tsx.
 */

const anItem = (id: string, createdAt: string) => ({ id, createdAt }) as Item;
const ids = (items: readonly Item[]) => items.map((item) => item.id);
/** Friday 18 December 2026, 10:00 in Brussels. */
const NOW = new Date('2026-12-18T09:00:00.000Z');
const BRUSSELS = 'Europe/Brussels';

describe('Panels', () => {
  describe('a Panel grouped by date shows its Items under the day they were created, newest day first', () => {
    it('heads today and yesterday by name, then the weekday and date, with the year where it is not this one', () => {
      const groups = groupedByDay(
        [
          anItem('last-year', '2025-12-18T09:00:00.000Z'),
          anItem('earlier', '2026-12-16T09:00:00.000Z'),
          anItem('yesterday', '2026-12-17T09:00:00.000Z'),
          anItem('today', '2026-12-18T07:00:00.000Z'),
        ],
        NOW,
        BRUSSELS,
      );
      expect(groups.map((group) => group.heading)).toEqual([
        'Today, Friday 18 December',
        'Yesterday, Thursday 17 December',
        'Wednesday 16 December',
        'Thursday 18 December 2025',
      ]);
      expect(groups.map((group) => ids(group.items))).toEqual([['today'], ['yesterday'], ['earlier'], ['last-year']]);
    });

    it('keeps the order the rows came in inside a day, whatever time of day each was created', () => {
      const rows = [anItem('b', '2026-12-17T20:00:00.000Z'), anItem('a', '2026-12-17T06:00:00.000Z'), anItem('c', '2026-12-17T12:00:00.000Z')];
      expect(ids(groupedByDay(rows, NOW, BRUSSELS)[0]!.items)).toEqual(['b', 'a', 'c']);
    });

    it('puts the days in order even where the rows came in another one', () => {
      const rows = [anItem('old', '2026-12-10T09:00:00.000Z'), anItem('new', '2026-12-18T09:00:00.000Z'), anItem('mid', '2026-12-14T09:00:00.000Z')];
      expect(ids(inDayOrder(rows, NOW, BRUSSELS))).toEqual(['new', 'mid', 'old']);
    });

    it('draws no headings for no Items', () => {
      expect(groupedByDay([], NOW, BRUSSELS)).toEqual([]);
    });

    it.each([
      { situation: 'in Brussels (UTC+1), where it is already the 18th', zone: 'Europe/Brussels', day: ['2026-12-17T23:30:00.000Z'], heading: 'Today, Friday 18 December' },
      { situation: 'in London (UTC), where it is still the 17th', zone: 'Europe/London', day: ['2026-12-17T23:30:00.000Z'], heading: 'Yesterday, Thursday 17 December' },
    ])('puts a row either side of midnight under the device’s own day $situation', ({ zone, day, heading }) => {
      const groups = groupedByDay([anItem('late', day[0]!)], new Date('2026-12-18T09:00:00.000Z'), zone);
      expect(groups.map((group) => group.heading)).toEqual([heading]);
    });

    it('counts a day by the device’s clock on both sides of midnight, in two time zones', () => {
      const rows = [anItem('before', '2026-12-17T22:59:00.000Z'), anItem('after', '2026-12-17T23:01:00.000Z')];
      expect(groupedByDay(rows, NOW, 'Europe/Brussels').map((group) => ids(group.items))).toEqual([['after'], ['before']]);
      expect(groupedByDay(rows, NOW, 'Europe/London').map((group) => ids(group.items))).toEqual([['before', 'after']]);
    });

    it('reads a day as the year-month-day it falls on in the zone', () => {
      expect(dayKeyOf('2026-12-17T23:30:00.000Z', 'Europe/Brussels')).toBe('2026-12-18');
      expect(dayKeyOf('2026-12-17T23:30:00.000Z', 'America/New_York')).toBe('2026-12-17');
      expect(dayKeyOf('not a time', BRUSSELS)).toBeNull();
    });

    it('keeps a row whose time cannot be read, last, rather than losing it', () => {
      const groups = groupedByDay([anItem('odd', 'not a time'), anItem('ok', '2026-12-18T09:00:00.000Z')], NOW, BRUSSELS);
      expect(groups.map((group) => group.heading)).toEqual(['Today, Friday 18 December', 'No date']);
    });
  });

  describe('a row of a Panel not grouped by date names its day', () => {
    it('says the weekday, day and month without Today or Yesterday, and the year where it is not this one', () => {
      expect(dayNameOf('2026-12-18T07:00:00.000Z', BRUSSELS, NOW)).toBe('Friday 18 December');
      expect(dayNameOf('2026-12-17T09:00:00.000Z', BRUSSELS, NOW)).toBe('Thursday 17 December');
      expect(dayNameOf('2025-12-18T09:00:00.000Z', BRUSSELS, NOW)).toBe('Thursday 18 December 2025');
    });

    it('says the day of the device’s zone, either side of midnight', () => {
      expect(dayNameOf('2026-12-17T23:30:00.000Z', 'Europe/Brussels', NOW)).toBe('Friday 18 December');
      expect(dayNameOf('2026-12-17T23:30:00.000Z', 'Europe/London', NOW)).toBe('Thursday 17 December');
    });

    it('says nothing for a moment that is not one', () => {
      expect(dayNameOf('not a time', BRUSSELS, NOW)).toBe('');
    });
  });
});
