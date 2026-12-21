import { describe, expect, it } from 'vitest';
import { readChoice, readProposals, readSplit } from '../../../src/ai/digest-answers.js';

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

    it('reads the places proposed, with whitespace folded and what is too long cut, and leaves out one with no name or no address', () => {
      const raw = JSON.stringify({
        places: [
          { name: ' Hacker  News ', feed: '', site: 'https://news.ycombinator.com/', why: 'What\ndevelopers share' },
          { name: 'Secnotes', feed: 'https://secnotes.example/feed.xml', site: '', why: 'x'.repeat(500) },
          { name: '', feed: 'https://a.example/feed', site: '', why: 'no name' },
          { name: 'No address', feed: ' ', site: '', why: 'nothing to read' },
          { nonsense: true },
        ],
      });

      expect(readProposals(raw)).toEqual({
        places: [
          { name: 'Hacker News', feed: '', site: 'https://news.ycombinator.com/', why: 'What developers share' },
          { name: 'Secnotes', feed: 'https://secnotes.example/feed.xml', site: '', why: 'x'.repeat(300) },
        ],
      });
    });

    it('reads no more than 12 places, and discards an answer that is not JSON or not a list of places', () => {
      const many = Array.from({ length: 20 }, (_, at) => ({ name: `Site ${at}`, feed: `https://s${at}.example/feed`, site: '', why: 'fits' }));

      expect(readProposals(JSON.stringify({ places: many }))).toMatchObject({ places: expect.any(Array) });
      expect((readProposals(JSON.stringify({ places: many })) as { places: unknown[] }).places).toHaveLength(12);
      expect(readProposals(undefined)).toEqual({ discarded: 'the answer carried no text' });
      expect(readProposals('nope')).toEqual({ discarded: 'the answer was not JSON' });
      expect(readProposals('{"places": 3}')).toEqual({ discarded: 'the answer was not a list of places' });
    });
  });
});
