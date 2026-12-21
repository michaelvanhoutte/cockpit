import { describe, expect, it } from 'vitest';
import { calendarDaysBetween, nextDigestStart } from '../../../src/domain/digest-time.js';

/** L1: when the morning digest starts, from the stored zone ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
const at = (iso: string, zone: string) => nextDigestStart(new Date(iso), zone).toISOString();

describe('Reading digest', () => {
  describe('A digest starts at 05:00 where you are', () => {
    it('starts today at 05:00 just before it and tomorrow just after it', () => {
      expect(at('2026-12-20T04:59:59.000Z', 'UTC')).toBe('2026-12-20T05:00:00.000Z');
      expect(at('2026-12-20T05:00:00.000Z', 'UTC')).toBe('2026-12-21T05:00:00.000Z');
      expect(at('2026-12-20T05:00:01.000Z', 'UTC')).toBe('2026-12-21T05:00:00.000Z');
    });

    it('counts the morning in the zone the device sent', () => {
      // 05:00 in Brussels (winter, UTC+1) is 04:00 UTC; in New York (UTC-5) it is 10:00 UTC.
      expect(at('2026-12-20T00:00:00.000Z', 'Europe/Brussels')).toBe('2026-12-20T04:00:00.000Z');
      expect(at('2026-12-20T00:00:00.000Z', 'America/New_York')).toBe('2026-12-20T10:00:00.000Z');
      expect(at('2026-12-20T04:30:00.000Z', 'Europe/Brussels')).toBe('2026-12-21T04:00:00.000Z');
    });

    it('starts at 05:00 local on the night the clocks go forward', () => {
      // Brussels 2026-03-29: 02:00 CET becomes 03:00 CEST, so 05:00 that day is 03:00 UTC.
      expect(at('2026-03-28T12:00:00.000Z', 'Europe/Brussels')).toBe('2026-03-29T03:00:00.000Z');
      // The morning after, it is 05:00 CEST = 03:00 UTC again.
      expect(at('2026-03-29T04:00:00.000Z', 'Europe/Brussels')).toBe('2026-03-30T03:00:00.000Z');
    });

    it('starts at 05:00 local on the night the clocks go back', () => {
      // Brussels 2026-10-25: 03:00 CEST becomes 02:00 CET, so 05:00 that day is 04:00 UTC.
      expect(at('2026-10-24T12:00:00.000Z', 'Europe/Brussels')).toBe('2026-10-25T04:00:00.000Z');
      expect(at('2026-10-25T04:00:00.000Z', 'Europe/Brussels')).toBe('2026-10-26T04:00:00.000Z');
    });

    it('follows a zone that changes its clocks on another night', () => {
      // New York 2026-03-08: 05:00 EDT (UTC-4) is 09:00 UTC; the day before it is 05:00 EST (UTC-5), 10:00 UTC.
      expect(at('2026-03-07T11:00:00.000Z', 'America/New_York')).toBe('2026-03-08T09:00:00.000Z');
      expect(at('2026-03-07T00:00:00.000Z', 'America/New_York')).toBe('2026-03-07T10:00:00.000Z');
    });

    it('treats a zone this runtime does not know as UTC', () => {
      expect(at('2026-12-20T04:00:00.000Z', 'Mars/Olympus')).toBe('2026-12-20T05:00:00.000Z');
    });

    it('counts the day at the date line, not where the server is', () => {
      // Auckland is UTC+13 in December: 05:00 on the 21st there is 16:00 UTC on the 20th.
      expect(at('2026-12-20T12:00:00.000Z', 'Pacific/Auckland')).toBe('2026-12-20T16:00:00.000Z');
    });
  });

  describe('A story is as old as the calendar days since the day it was made, where you are', () => {
    const between = (from: string, to: string, zone: string) => calendarDaysBetween(new Date(from), new Date(to), zone);

    it('counts days, not hours: made on Monday it is 5 days old on Saturday, at any hour of either', () => {
      // 2026-12-14 is a Monday.
      expect(between('2026-12-14T23:59:00.000Z', '2026-12-19T00:01:00.000Z', 'UTC')).toBe(5);
      expect(between('2026-12-14T00:01:00.000Z', '2026-12-19T23:59:00.000Z', 'UTC')).toBe(5);
      expect(between('2026-12-14T00:01:00.000Z', '2026-12-18T23:59:00.000Z', 'UTC')).toBe(4);
    });

    it('counts a story made just before midnight where you are as made that day', () => {
      // 22:30 UTC on the 14th is 23:30 in Brussels, still the 14th; 04:00 UTC on the 19th is 05:00 there: 5 days.
      expect(between('2026-12-14T22:30:00.000Z', '2026-12-19T04:00:00.000Z', 'Europe/Brussels')).toBe(5);
      // 23:30 UTC on the 14th is already 00:30 on the 15th in Brussels: 4 days there, though 5 on the UTC calendar.
      expect(between('2026-12-14T23:30:00.000Z', '2026-12-19T04:00:00.000Z', 'Europe/Brussels')).toBe(4);
      expect(between('2026-12-14T23:30:00.000Z', '2026-12-19T04:00:00.000Z', 'UTC')).toBe(5);
    });

    it('counts across the night the clocks change', () => {
      // Brussels 2026-03-29: made on the 25th, the morning of the 30th is 5 days on.
      expect(between('2026-03-25T22:30:00.000Z', '2026-03-30T03:00:00.000Z', 'Europe/Brussels')).toBe(5);
    });

    it('treats a zone this runtime does not know as UTC', () => {
      expect(between('2026-12-14T12:00:00.000Z', '2026-12-19T12:00:00.000Z', 'Mars/Olympus')).toBe(5);
    });
  });
});
