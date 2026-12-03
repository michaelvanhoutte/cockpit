import { describe, expect, it } from 'vitest';
import { mergedBlock, withBlockTakenOut } from '../../../src/domain/merged-words.js';

/**
 * L1: the words one merged Item gives the description of the Item it is merged into ("Merge into an Item: the merged
 * words show only on the Details tab…", issue 2159). A pure rule over one Item; that the merge writes it at the end of
 * the description and Undo takes it back out is apps/api's merge-into-an-item test.
 */

const LISTS = '## Who\n\n- Dana\n- Bart\n\n1. Call\n2. Write';

describe('Triage', () => {
  describe('a merged Item gives its description, or its captured text where it had none, under its title unless the text already says it', () => {
    it.each([
      {
        situation: 'a description of its own',
        item: { title: 'How to tell my story', description: 'Start from the underdog feeling.', capturedMessage: 'story idea' },
        block: '## How to tell my story\n\nStart from the underdog feeling.',
      },
      {
        situation: 'no description, a captured text',
        item: { title: 'Story', description: null, capturedMessage: 'Start from the underdog feeling.' },
        block: '## Story\n\nStart from the underdog feeling.',
      },
      {
        situation: 'a description that is its captured text, never tidied',
        item: { title: 'Call Dana about the', description: 'Call Dana about the roof\nand the gutter', capturedMessage: 'Call Dana about the roof\nand the gutter' },
        block: 'Call Dana about the roof\nand the gutter',
      },
      {
        situation: "the title's words already in the text",
        item: { title: 'Fix gutter', description: 'Before winter, **fix gutter** at the back.', capturedMessage: null },
        block: 'Before winter, **fix gutter** at the back.',
      },
      {
        situation: "the title's letters inside a longer word of the text, which does not say it",
        item: { title: 'Tax', description: 'Taxi to the airport at six.', capturedMessage: null },
        block: '## Tax\n\nTaxi to the airport at six.',
      },
      { situation: 'a title and no words at all', item: { title: 'Fix gutter', description: null, capturedMessage: null }, block: 'Fix gutter' },
      { situation: 'a description of blank lines only, and no captured text', item: { title: 'Fix gutter', description: '\n\n', capturedMessage: null }, block: 'Fix gutter' },
      { situation: 'a description holding Markdown headings and lists', item: { title: 'Plan', description: LISTS, capturedMessage: null }, block: `## Plan\n\n${LISTS}` },
      { situation: 'a description whose lines end the Windows way, as the form saves it', item: { title: 'Plan', description: 'Line one\r\nLine two', capturedMessage: null }, block: '## Plan\n\nLine one\nLine two' },
      {
        situation: 'a description with blank lines around it',
        item: { title: 'Plan', description: '\n\n    indented code\n\nmore\n\n', capturedMessage: null },
        block: '## Plan\n\n    indented code\n\nmore',
      },
    ])('$situation', ({ item, block }) => {
      expect(mergedBlock(item)).toBe(block);
    });
  });

  describe('Undo takes the merged words back out of a description whose lines end the Windows way, leaving no stray line ending', () => {
    it.each([
      { situation: 'the words at the end', description: 'Roof\r\n\r\nWindows\n\nFix gutter', left: 'Roof\r\n\r\nWindows' },
      { situation: 'the words moved between two paragraphs', description: 'Roof\r\n\r\nFix gutter\r\n\r\nWindows', left: 'Roof\n\nWindows' },
    ])('$situation', ({ description, left }) => {
      expect(withBlockTakenOut(description, 'Fix gutter')).toBe(left);
    });

    it('finds words of several lines whose lines were saved the Windows way since', () => {
      expect(withBlockTakenOut('Roof\r\n\r\n## Story\r\n\r\nThe underdog angle.', '## Story\n\nThe underdog angle.')).toBe('Roof');
    });
  });

  describe('Undo takes the merged words out only where they stand as paragraphs of their own, never a line of yours that reads the same', () => {
    it.each([
      {
        situation: 'a line inside a paragraph of yours, below the merged words',
        description: 'Roof\n\nCall Dana\n\nTo do:\nCall Dana\nCall Bart',
        left: 'Roof\n\nTo do:\nCall Dana\nCall Bart',
      },
      { situation: 'the merged words with a line of yours typed straight under them', description: 'Roof\n\nCall Dana\nabout the gutter', left: 'Roof\n\nCall Dana\nabout the gutter' },
      { situation: 'the merged words straight under a line of yours', description: 'Roof\nCall Dana', left: 'Roof\nCall Dana' },
    ])('$situation', ({ description, left }) => {
      expect(withBlockTakenOut(description, 'Call Dana')).toBe(left);
    });
  });
});
