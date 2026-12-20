import { describe, expect, it } from 'vitest';
import { isWebAddress, newsletterNames, siteOf, storiesByItem, storyOf, type DigestStory } from '../../../src/domain/digest-story.js';

/**
 * L1: what a story's row and form say, as decisions over values ("Reading digest: a story does not show its article or newsletters
 * and teaches nothing…", issue 2447). That the Workspace's read carries them is apps/api/tests/integration/digest/rating-a-story.test.ts.
 */

const mail = (name: string) => ({ name, subject: 'S', receivedAt: '2026-12-16T15:04:00.000Z', link: null, connectorId: 'gmail', sourceRef: 'm1' });
const story = (itemId: string, names: string[]): DigestStory => ({ itemId, rating: null, link: null, mails: names.map(mail) });

describe('Reading digest', () => {
  describe('a story names its article’s site by the link’s host', () => {
    it('drops www and looks nothing up', () => {
      expect(siteOf('https://www.example.com/a/b?c=d')).toBe('example.com');
      expect(siteOf('https://blog.example.co.uk/x')).toBe('blog.example.co.uk');
      expect(siteOf('http://example.com')).toBe('example.com');
    });

    it('names no site for no link, a link that is not a web address, or text that is no address at all', () => {
      expect(siteOf(null)).toBeNull();
      expect(siteOf('javascript:alert(1)')).toBeNull();
      expect(siteOf('mailto:a@b.example')).toBeNull();
      expect(siteOf('not an address')).toBeNull();
      expect(isWebAddress('https://example.com')).toBe(true);
      expect(isWebAddress('ftp://example.com')).toBe(false);
    });
  });

  describe('a row names the newsletters a story came in', () => {
    it('says each name once, in the order told, joined by a comma', () => {
      expect(newsletterNames(story('a', ['Data Notes', 'Weekly', 'Data Notes']))).toBe('Data Notes, Weekly');
    });

    it('says nothing for no emails', () => {
      expect(newsletterNames(story('a', []))).toBe('');
    });
  });

  describe('a story is found by its Item', () => {
    it('finds one, and none for an Item that is no story', () => {
      const stories = [story('a', ['X']), story('b', ['Y'])];
      expect(storyOf(stories, 'b')?.itemId).toBe('b');
      expect(storyOf(stories, 'c')).toBeUndefined();
      expect(storyOf(undefined, 'a')).toBeUndefined();
      expect(storiesByItem(stories).get('a')?.mails[0]?.name).toBe('X');
      expect(storiesByItem(undefined).size).toBe(0);
    });
  });
});
