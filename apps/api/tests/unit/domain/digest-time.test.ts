import { describe, expect, it } from 'vitest';
import { nextDigestStart } from '../../../src/domain/digest-time.js';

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
});
