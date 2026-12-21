import { describe, expect, it } from 'vitest';
import { takeTurns } from '../../../src/domain/digest-turns.js';

/** L1: which stories the choice is shown where more wait than it can take ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452). */
const story = (id: string, sourceId: string) => ({ id, sourceId });
const ids = (stories: readonly { id: string }[]) => stories.map((one) => one.id).join(' ');

describe('Reading digest', () => {
  describe('Where more stories wait than the choice can take, the sources take turns', () => {
    it('shows everything, in the order given, where it fits', () => {
      const all = [story('a1', 'A'), story('b1', 'B'), story('a2', 'A')];

      expect(ids(takeTurns(all, 3))).toBe('a1 b1 a2');
    });

    it('lets a source that posts a lot take no more than its turn, so another’s one story is shown', () => {
      const all = [story('a1', 'A'), story('a2', 'A'), story('a3', 'A'), story('a4', 'A'), story('n1', 'N')];

      expect(ids(takeTurns(all, 3))).toBe('a1 a2 n1');
    });

    it('takes the newest of each source first, and shows them newest first', () => {
      const all = [story('a1', 'A'), story('b1', 'B'), story('a2', 'A'), story('b2', 'B'), story('c1', 'C')];

      expect(ids(takeTurns(all, 4))).toBe('a1 b1 a2 c1');
    });

    it('takes nothing where there is no room', () => {
      expect(takeTurns([story('a1', 'A')], 0)).toEqual([]);
    });
  });
});
