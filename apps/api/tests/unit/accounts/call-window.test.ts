import { describe, expect, it } from 'vitest';
import {
  APP_CAPTURES_PER_MINUTE,
  FINDS_PER_DAY,
  FINDS_PER_MINUTE,
  GUEST_MODEL_CALLS_PER_DAY,
  TRANSCRIPTIONS_PER_MINUTE,
  admittedCalls,
  admittedFind,
  admittedGuestCall,
  givenBackGuestCall,
  countedCalls,
  type FindCalls,
} from '../../../src/accounts/call-window.js';

/**
 * L1: how often one caller is heard in a minute - a connected app's captures,
 * and an account's transcriptions - and how often a connected app may find. That
 * a refusal reaches the app in words is tests/integration/http/find-items.test.ts.
 */

describe('Connector management', () => {
  describe('one connected app is heard a limited number of times a minute', () => {
    const NOW = Date.parse('2026-09-29T10:00:00.000Z');
    const full = Array.from({ length: APP_CAPTURES_PER_MINUTE }, (_, i) => NOW - 59_000 + i);

    it.each([
      { situation: 'the first call', earlier: [], admitted: true },
      { situation: 'a call past the limit', earlier: full, admitted: false },
      { situation: 'a call once the oldest have aged out', earlier: full.map((at) => at - 2_000), admitted: true },
    ])('$situation', ({ earlier, admitted }) => {
      expect(admittedCalls(earlier, NOW, APP_CAPTURES_PER_MINUTE) !== null).toBe(admitted);
    });
  });

  describe('an account is held to a limited number of transcriptions a minute, refused ones included', () => {
    const NOW = Date.parse('2026-09-29T10:00:00.000Z');
    const full = Array.from({ length: TRANSCRIPTIONS_PER_MINUTE }, (_, i) => NOW - 30_000 + i);

    it('admits up to the limit and then refuses, counting the refused one', () => {
      expect(TRANSCRIPTIONS_PER_MINUTE).toBe(20);
      const refused = countedCalls(full, NOW, TRANSCRIPTIONS_PER_MINUTE);

      expect(refused.admitted).toBe(false);
      expect(refused.calls).toContain(NOW);
    });

    it('keeps no more than the limit, however many are refused', () => {
      const flood = Array.from({ length: 1000 }, (_, i) => NOW + i);

      expect(countedCalls(flood, NOW + 1000, TRANSCRIPTIONS_PER_MINUTE).calls).toHaveLength(TRANSCRIPTIONS_PER_MINUTE);
    });

    it('stays refused while the account keeps asking, even once the admitted ones have aged out', () => {
      const keptAsking = Array.from({ length: TRANSCRIPTIONS_PER_MINUTE }, (_, i) => NOW + 20_000 + i);
      const later = NOW + 45_000;

      expect(countedCalls([...full, ...keptAsking], later, TRANSCRIPTIONS_PER_MINUTE).admitted).toBe(false);
      expect(countedCalls(full, later, TRANSCRIPTIONS_PER_MINUTE).admitted).toBe(true);
    });
  });

  describe('a connected app may find 10 times a minute and 500 times a day, apart from its captures', () => {
    const NOW = Date.parse('2026-10-19T10:00:00.000Z');
    const callsAt = (...times: number[]): FindCalls => ({ minute: times, day: '2026-10-19', today: times.length });

    /** Calls, one after another, as the account keeps count of them. */
    function findingTimes(times: number[], from?: FindCalls) {
      let held = from;
      const answers: string[] = [];
      for (const at of times) {
        const { answer, calls } = admittedFind(held, at);
        answers.push(answer);
        held = calls;
      }
      return { answers, held };
    }

    it('admits the first call, and 10 in a minute, and refuses the 11th saying it is the minute', () => {
      expect([FINDS_PER_MINUTE, FINDS_PER_DAY]).toEqual([10, 500]);
      const { answers } = findingTimes(Array.from({ length: 11 }, (_, n) => NOW + n * 1000));

      expect(answers.slice(0, 10)).toEqual(Array(10).fill('admitted'));
      expect(answers[10]).toBe('too-many-this-minute');
    });

    it('admits a call again once the minute has gone by', () => {
      const full = findingTimes(Array.from({ length: 10 }, (_, n) => NOW + n * 1000)).held;

      expect(admittedFind(full, NOW + 61_000).answer).toBe('admitted');
      expect(admittedFind(full, NOW + 30_000).answer).toBe('too-many-this-minute');
    });

    it('refuses the 501st in a day saying it is the day, though the minute is clear', () => {
      const spent: FindCalls = { minute: [], day: '2026-10-19', today: FINDS_PER_DAY };

      expect(admittedFind(spent, NOW).answer).toBe('too-many-today');
      expect(admittedFind({ ...spent, today: FINDS_PER_DAY - 1 }, NOW).answer).toBe('admitted');
    });

    it('says the day, not the minute, where both are spent, since waiting a minute would not help', () => {
      const spent: FindCalls = callsAt(...Array.from({ length: 10 }, (_, n) => NOW - n * 1000));

      expect(admittedFind({ ...spent, today: FINDS_PER_DAY }, NOW).answer).toBe('too-many-today');
    });

    it('starts the count again on the next UTC day', () => {
      const spent: FindCalls = { minute: [], day: '2026-10-19', today: FINDS_PER_DAY };

      expect(admittedFind(spent, Date.parse('2026-10-20T00:00:01.000Z')).answer).toBe('admitted');
      expect(admittedFind(spent, Date.parse('2026-10-19T23:59:59.000Z')).answer).toBe('too-many-today');
    });

    it('does not count a refused call against the day', () => {
      const full = findingTimes(Array.from({ length: 10 }, (_, n) => NOW + n * 1000)).held!;

      const refused = admittedFind(full, NOW + 20_000);

      expect(refused.answer).toBe('too-many-this-minute');
      expect(refused.calls.today).toBe(10);
    });

    it('is not spent by captures, which are counted apart', () => {
      const captures = Array.from({ length: APP_CAPTURES_PER_MINUTE }, (_, n) => NOW - 59_000 + n);

      expect(admittedCalls(captures, NOW, APP_CAPTURES_PER_MINUTE)).toBeNull();
      expect(admittedFind(undefined, NOW).answer).toBe('admitted');
    });
  });
});

describe('Capture', () => {
  describe('the guest account may make 300 calls to the model a UTC day, across every guest', () => {
    const NOON = Date.parse('2026-11-23T12:00:00.000Z');
    const DAY = '2026-11-23';

    it.each([
      { situation: 'the first call of the day', earlier: undefined, now: NOON, admitted: true, kept: 1 },
      { situation: 'the 300th call', earlier: { day: DAY, count: 299 }, now: NOON, admitted: true, kept: 300 },
      { situation: 'the 301st call', earlier: { day: DAY, count: 300 }, now: NOON, admitted: false, kept: 300 },
      { situation: 'the first call after UTC midnight, with the day before spent', earlier: { day: DAY, count: 300 }, now: Date.parse('2026-11-24T00:00:00.000Z'), admitted: true, kept: 1 },
      { situation: 'the last second before UTC midnight, with the day spent', earlier: { day: DAY, count: 300 }, now: Date.parse('2026-11-23T23:59:59.000Z'), admitted: false, kept: 300 },
    ])('$situation', ({ earlier, now, admitted, kept }) => {
      const answer = admittedGuestCall(earlier, now);

      expect(GUEST_MODEL_CALLS_PER_DAY).toBe(300);
      expect(answer.admitted).toBe(admitted);
      expect(answer.calls.count).toBe(kept);
    });
  });

  describe('a guest call that failed is given back only to the day it was counted on, and never below none', () => {
    const NOON = Date.parse('2026-11-23T12:00:00.000Z');

    it.each([
      { situation: 'a call spent today', earlier: { day: '2026-11-23', count: 5 }, expected: { day: '2026-11-23', count: 4 } },
      { situation: 'the only call of the day', earlier: { day: '2026-11-23', count: 1 }, expected: { day: '2026-11-23', count: 0 } },
      { situation: 'a day with none spent', earlier: { day: '2026-11-23', count: 0 }, expected: null },
      { situation: 'a count of the day before, which a new day has already dropped', earlier: { day: '2026-11-22', count: 300 }, expected: null },
      { situation: 'no count kept', earlier: undefined, expected: null },
    ])('$situation', ({ earlier, expected }) => {
      expect(givenBackGuestCall(earlier, NOON)).toEqual(expected);
    });

    it('does not lower the new day’s count for a call admitted the evening before', () => {
      const evening = Date.parse('2026-11-23T23:59:59.000Z');

      expect(givenBackGuestCall({ day: '2026-11-24', count: 7 }, evening)).toBeNull();
    });
  });

  describe('the guest’s stored day never moves backwards, so the cap stays exact', () => {
    const NOON = Date.parse('2026-11-23T12:00:00.000Z');

    it('counts a call stamped before the stored day against the stored day', () => {
      const answer = admittedGuestCall({ day: '2026-11-24', count: 7 }, NOON);

      expect(answer).toEqual({ admitted: true, calls: { day: '2026-11-24', count: 8 } });
    });

    it('refuses a call stamped before the stored day once that day is spent', () => {
      const answer = admittedGuestCall({ day: '2026-11-24', count: GUEST_MODEL_CALLS_PER_DAY }, NOON);

      expect(answer.admitted).toBe(false);
      expect(answer.calls).toEqual({ day: '2026-11-24', count: GUEST_MODEL_CALLS_PER_DAY });
    });
  });
});
