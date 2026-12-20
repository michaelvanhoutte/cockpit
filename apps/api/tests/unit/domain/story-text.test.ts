import { describe, expect, it } from 'vitest';
import { TITLE_LENGTH } from '@cockpit/shared';
import { SUMMARY_LENGTH, itemDescriptionOf, itemTitleOf } from '../../../src/domain/story-text.js';

/** L1: a story's words as an Item's ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
describe('Reading digest', () => {
  describe('Markup and links in a title or summary are escaped', () => {
    it('escapes the characters Markdown reads, and breaks an address after its scheme', () => {
      expect(itemTitleOf('**Big** news: [click](https://evil.example/x) `now`')).toBe('\\*\\*Big\\*\\* news: \\[click\\]\\(https\\://evil\\.example/x\\) \\`now\\`');
    });

    it('keeps a title to one line', () => {
      expect(itemTitleOf('One\n\ttwo   three')).toBe('One two three');
    });

    it('cuts a title to the length an Item’s title may be, escapes included, never between an escape and its character', () => {
      const title = itemTitleOf('*'.repeat(TITLE_LENGTH));

      expect(title.length).toBeLessThanOrEqual(TITLE_LENGTH);
      expect(title).toBe('\\*'.repeat(TITLE_LENGTH / 2));
    });

    it('cuts a summary to 600 characters before it is escaped', () => {
      const summary = itemDescriptionOf('a.'.repeat(400));

      expect(summary).toBe('a\\.'.repeat(300));
      expect(SUMMARY_LENGTH).toBe(600);
    });

    it('leaves plain words as they are', () => {
      expect(itemDescriptionOf('A plain sentence, with commas')).toBe('A plain sentence, with commas');
    });
  });
});
