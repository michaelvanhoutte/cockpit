import { describe, expect, it } from 'vitest';
import { TITLE_LENGTH } from '@cockpit/shared';
import { SUMMARY_LENGTH, itemDescriptionOf, itemTitleOf } from '../../../src/domain/story-text.js';

/** L1: a story's words as an Item's ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
describe('Reading digest', () => {
  describe('A story’s words become an Item’s: the summary escaped, the title plain', () => {
    it('escapes the characters Markdown reads in a summary, and breaks an address after its scheme', () => {
      expect(itemDescriptionOf('**Big** news: [click](https://evil.example/x) `now`')).toBe('\\*\\*Big\\*\\* news: \\[click\\]\\(https\\://evil\\.example/x\\) \\`now\\`');
    });

    it('leaves a title as plain text, which no card or form reads as Markdown', () => {
      expect(itemTitleOf('Open-source **toolkit** 2.0: see https://example.com')).toBe('Open-source **toolkit** 2.0: see https://example.com');
    });

    it('keeps a title to one line', () => {
      expect(itemTitleOf('One\n\ttwo   three')).toBe('One two three');
    });

    it('cuts a title to the length an Item’s title may be', () => {
      expect(itemTitleOf('a'.repeat(TITLE_LENGTH + 50))).toBe('a'.repeat(TITLE_LENGTH));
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
