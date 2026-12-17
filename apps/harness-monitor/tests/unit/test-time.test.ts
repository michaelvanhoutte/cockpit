import { describe, expect, it } from 'vitest';
import { testTimeOf, type TestRound } from '../../src/test-time';

const LIMIT = { typicalMinutes: 10, maximumMinutes: 10, rounds: 10, countFrom: '2026-12-17T08:28:37Z' };
const MIN = 60_000;
const START = Date.parse('2026-12-17T09:00:00Z');

/** A round of its own pull request, pushed `n` hours after the start and `minutes` long, that ran tests. */
const round = (n: number, minutes: number, over: Partial<TestRound> = {}): TestRound => ({
  pull: 100 + n,
  pushedAt: START + n * 60 * MIN,
  endedAt: START + n * 60 * MIN + minutes * MIN,
  ms: minutes * MIN,
  testMs: 400_000,
  ...over,
});
const rounds = (minutes: number[]) => minutes.map((m, n) => round(n, m));

describe('Harness Monitor', () => {
  describe('test time against the limit', () => {
    it('gives no figure with nine rounds, and says how many it counted', () => {
      const t = testTimeOf(rounds([5, 5, 5, 5, 5, 5, 5, 5, 5]), LIMIT);

      expect(t).toMatchObject({ counted: 9, middleMs: null, slowestButOneMs: null, middleOver: false, slowestButOneOver: false, lastUnder: null, oldestPushedAt: null });
    });

    it('takes the middle value of ten rounds as the middle pair averaged, and the second slowest', () => {
      const t = testTimeOf(rounds([1, 2, 3, 4, 5, 7, 8, 9, 10, 12]), LIMIT);

      expect(t.middleMs).toBe(6 * MIN);
      expect(t.slowestButOneMs).toBe(10 * MIN);
      expect(t).toMatchObject({ middleOver: false, slowestButOneOver: false });
      expect(t.oldestPushedAt).toBe(new Date(START).toISOString());
    });

    it('is not over for one round of 14 minutes among rounds of 5', () => {
      const t = testTimeOf(rounds([5, 5, 5, 5, 5, 5, 5, 5, 5, 14]), LIMIT);

      expect(t.slowestButOneMs).toBe(5 * MIN);
      expect(t).toMatchObject({ middleOver: false, slowestButOneOver: false });
    });

    it('is over its maximum when two rounds are over it', () => {
      const t = testTimeOf(rounds([5, 5, 5, 5, 5, 5, 5, 5, 11, 14]), LIMIT);

      expect(t).toMatchObject({ middleOver: false, slowestButOneOver: true });
    });

    it('is over its typical when the middle value is', () => {
      const t = testTimeOf(rounds([11, 11, 11, 11, 11, 11, 11, 11, 11, 11]), LIMIT);

      expect(t.middleOver).toBe(true);
    });

    it('leaves out rounds pushed before the day counting starts', () => {
      const before = Array.from({ length: 10 }, (_, n) => round(n, 5, { pushedAt: Date.parse('2026-12-17T08:28:36Z') - n * 1000, pull: 900 + n }));

      expect(testTimeOf(before, LIMIT).counted).toBe(0);
      expect(testTimeOf([...before, ...rounds([5])], LIMIT).counted).toBe(1);
    });

    it('leaves out a round a newer push of the same pull request replaced, before it ended or within 30 seconds after', () => {
      const first = round(0, 8, { pull: 7 });
      const beforeEnd = round(0, 5, { pull: 7, pushedAt: first.pushedAt + 4 * MIN });
      const soon = round(1, 5, { pull: 8 });
      const justAfter = round(1, 5, { pull: 8, pushedAt: soon.endedAt + 29_000 });
      const later = round(2, 5, { pull: 9 });
      const afterThirty = round(2, 5, { pull: 9, pushedAt: later.endedAt + 31_000 });

      const t = testTimeOf([first, beforeEnd, soon, justAfter, later, afterThirty], LIMIT);

      expect(t.counted).toBe(4);
    });

    it('leaves out a round that ran no tests, but counts one whose test time was not recorded', () => {
      const docs = round(0, 2, { testMs: 115_000 });
      const small = round(1, 7, { testMs: 428_000 });
      const unknown = round(2, 7, { testMs: null });

      expect(testTimeOf([docs, small, unknown], LIMIT).counted).toBe(2);
    });

    it('counts red rounds', () => {
      expect(testTimeOf(rounds([5, 5, 5, 5, 5, 5, 5, 5, 5, 5]), LIMIT).counted).toBe(10);
    });

    it('says when the newest window within both limits ended', () => {
      const slow = Array.from({ length: 10 }, () => 12);
      const t = testTimeOf(rounds([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, ...slow.slice(0, 6)]), LIMIT);

      // Windows ending at round 10 (index 9) are within; adding six slow rounds pushes the last ten over.
      expect(t.middleOver || t.slowestButOneOver).toBe(true);
      expect(t.lastUnder).not.toBeNull();
      expect(Date.parse(t.lastUnder!)).toBeLessThan(START + 16 * 60 * MIN);
    });

    it('has no lastUnder when no window was within the limit', () => {
      expect(testTimeOf(rounds(Array.from({ length: 12 }, () => 12)), LIMIT).lastUnder).toBeNull();
    });
  });
});
