import { describe, expect, it } from 'vitest';
import { readChoice, readSplit } from '../../../src/ai/digest-answers.js';

/** L1: what Claude's two answers come to once read ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
describe('Reading digest', () => {
  describe('Claude’s answers are read, never trusted', () => {
    it('reads the stories of a split, with a link number outside the list taken for no article', () => {
      const raw = JSON.stringify({
        stories: [
          { title: ' A  story ', summary: 'It\nsays', link: 2, advertisement: false },
          { title: 'Another', summary: 'x', link: 9, advertisement: true },
          { title: 'Third', summary: 'x', link: null, advertisement: false },
          { title: '   ', summary: 'no title', link: 1, advertisement: false },
          { nonsense: true },
        ],
      });

      expect(readSplit(raw, 3)).toEqual({
        stories: [
          { title: 'A story', summary: 'It says', link: 2, advertisement: false },
          { title: 'Another', summary: 'x', link: null, advertisement: true },
          { title: 'Third', summary: 'x', link: null, advertisement: false },
        ],
      });
    });

    it('discards an answer that is not JSON, or not a list of stories', () => {
      expect(readSplit(undefined, 1)).toEqual({ discarded: 'the answer carried no text' });
      expect(readSplit('nope', 1)).toEqual({ discarded: 'the answer was not JSON' });
      expect(readSplit('{"stories": 3}', 1)).toEqual({ discarded: 'the answer was not a list of stories' });
      expect(readChoice('{"x": 1}')).toEqual({ discarded: 'the answer was not a list of choices' });
    });

    it('reads the entries of a choice and leaves out one that is not the shape asked for', () => {
      const raw = JSON.stringify({
        stories: [
          { story: 1, sameAs: null, category: 'Security', pick: 'fits' },
          { story: 2, sameAs: 1, category: null, pick: 'maybe' },
          { story: 'x', sameAs: null, category: null, pick: 'no' },
        ],
      });

      expect(readChoice(raw)).toEqual({ entries: [{ story: 1, sameAs: null, category: 'Security', pick: 'fits' }] });
    });
  });
});
