import { describe, expect, it } from 'vitest';
import { TASTE_MOST, tasteOf, type Move, type Thumb } from '../../../src/domain/digest-taste.js';

/**
 * L1: what the choice is told of a person's thumbs and moves is a decision over values ("Reading digest: a story does not show its
 * article or newsletters and teaches nothing…", issue 2447). Which Items count as moved is the store's, and is the backend case's.
 */

const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
const thumb = (title: string, rating: 'up' | 'down', n: number): Thumb => ({ title, rating, ratedAt: at(n) });
const move = (title: string, n: number, hasAThumb = false): Move => ({ title, movedAt: at(n), hasAThumb });

describe('Reading digest', () => {
  describe('the choice is told what you liked', () => {
    it('says up is interesting, down is not, and a move is', () => {
      expect(tasteOf([thumb('Up', 'up', 2), thumb('Down', 'down', 1)], [move('Moved', 3)])).toEqual([
        { title: 'Up', interesting: true },
        { title: 'Down', interesting: false },
        { title: 'Moved', interesting: true },
      ]);
    });

    it('lets a thumb win over a move, so a moved story with a thumb is told once, by the thumb', () => {
      expect(tasteOf([thumb('Both', 'down', 1)], [move('Both', 2, true)])).toEqual([{ title: 'Both', interesting: false }]);
    });

    it('says nothing when there is neither a thumb nor a move', () => {
      expect(tasteOf([], [])).toEqual([]);
    });

    it('keeps the newest sixty thumbs and the newest sixty moves, each newest first', () => {
      const thumbs = Array.from({ length: TASTE_MOST + 5 }, (_, n) => thumb(`T${n}`, n % 2 === 0 ? 'up' : 'down', n));
      const moves = Array.from({ length: TASTE_MOST + 5 }, (_, n) => move(`M${n}`, n));

      const told = tasteOf(thumbs, moves);

      expect(told).toHaveLength(2 * TASTE_MOST);
      expect(told[0]!.title).toBe(`T${TASTE_MOST + 4}`);
      expect(told[TASTE_MOST - 1]!.title).toBe('T5');
      expect(told[TASTE_MOST]!.title).toBe(`M${TASTE_MOST + 4}`);
      expect(told.at(-1)!.title).toBe('M5');
    });

    it('leaves a move out for good when its story has a thumb older than the newest sixty, rather than turning it into interesting', () => {
      const thumbs = [thumb('Old down', 'down', 0), ...Array.from({ length: TASTE_MOST }, (_, n) => thumb(`T${n}`, 'up', n + 1))];

      const told = tasteOf(thumbs, [move('Old down', 200, true)]);

      expect(told.map((one) => one.title)).not.toContain('Old down');
    });
  });
});
