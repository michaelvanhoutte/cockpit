import { describe, expect, it } from 'vitest';
import { TASTE_MOST, tasteOf, type Thumb } from '../../../src/domain/digest-taste.js';

/**
 * L1: what the choice is told of a person's thumbs is a decision over values ("Reading digest: thumbs up is the only quick way to
 * mark a story read, and it teaches too much", issue 2501). Which thumbs are read is the store's, and is the backend case's.
 */

const thumb = (title: string, rating: 'up' | 'down'): Thumb => ({ title, rating });

describe('Reading digest', () => {
  describe('only your thumbs reach the next choice', () => {
    it('lists what was liked apart from what was disliked, each newest first', () => {
      expect(tasteOf([thumb('New up', 'up'), thumb('Down', 'down'), thumb('Old up', 'up')])).toEqual({ liked: ['New up', 'Old up'], disliked: ['Down'] });
    });

    it('says nothing when there is no thumb', () => {
      expect(tasteOf([])).toEqual({ liked: [], disliked: [] });
    });

    it('keeps the newest sixty liked and the newest sixty disliked', () => {
      const thumbs = Array.from({ length: TASTE_MOST + 1 }, (_, n) => [thumb(`U${n}`, 'up'), thumb(`D${n}`, 'down')]).flat();

      const told = tasteOf(thumbs);

      expect(told.liked).toHaveLength(TASTE_MOST);
      expect(told.disliked).toHaveLength(TASTE_MOST);
      expect([told.liked.at(-1), told.disliked.at(-1)]).toEqual([`U${TASTE_MOST - 1}`, `D${TASTE_MOST - 1}`]);
    });
  });
});
