import { describe, expect, it } from 'vitest';
import { SPLIT_BLOCKS_READ, paragraphsOf, partsOfProposal, splitBlocksOf, wordsOfBlocks } from '../../../src/domain/split.js';

/**
 * L1: an Item's words, Additions and files read as blocks ("Brainstorming: a
 * note holding several ideas can't be taken apart", issue 1828), the same way
 * on the API and in the dialog, so a block id means the same text on both.
 */

describe('Triage', () => {
  describe('an Item is read as blocks in their own order', () => {
    it('cuts the description at blank lines, then lists Additions oldest first, then files', () => {
      const blocks = splitBlocksOf(
        { description: 'One idea.\n\n\n  Another idea.\nOn two lines.\n\n' },
        [
          { id: 'b', message: 'Later', createdAt: '2026-11-02T10:00:00.000Z' },
          { id: 'a', message: 'Earlier', createdAt: '2026-11-01T10:00:00.000Z' },
          { id: 'c', message: '   ', createdAt: '2026-11-03T10:00:00.000Z' },
        ],
        [{ id: 'f', filename: 'quote.pdf', contentType: 'application/pdf' }],
      );

      expect(blocks.map((block) => [block.id, block.text])).toEqual([
        ['b0', 'One idea.'],
        ['b1', 'Another idea.\nOn two lines.'],
        ['a-a', 'Earlier'],
        ['a-b', 'Later'],
        ['f-f', 'quote.pdf'],
      ]);
    });

    it.each([
      ['three paragraphs a blank line apart', 'One.\n\nTwo.\n\nThree.', ['One.', 'Two.', 'Three.']],
      ['a bullet list, one block per line', '- a\n- b\n- c', ['- a', '- b', '- c']],
      ['a numbered list', '1. x\n2. y', ['1. x', '2. y']],
      ['an intro then two bullets with no blank line', 'Intro:\n- a\n- b', ['Intro:', '- a', '- b']],
      ['a bullet wrapped onto an indented line', '- long one\n  carries on\n- next', ['- long one\n  carries on', '- next']],
      ['star and plus bullets', '* a\n+ b', ['* a', '+ b']],
      ['a hyphen that starts no entry', '-5 degrees\n\n-- done', ['-5 degrees', '-- done']],
      ['only blank lines', '\n \n\n', []],
    ])('cuts a note into one block per paragraph and one per list line: %s', (_situation, description, expected) => {
      expect(paragraphsOf(description)).toEqual(expected);
    });

    it('names a paragraph block b0, b1, so a Split drawn from the cut before list lines were cut (p0, p1) finds none', () => {
      const ids = splitBlocksOf({ description: '- a\n- b' }, [], []).map((block) => block.id);

      expect(ids).toEqual(['b0', 'b1']);
    });

    it('keeps a list tight and its nesting where the blocks left behind were neighbours', () => {
      const blocks = splitBlocksOf({ description: '- Parent\n  - child 1\n  - child 2\n- Other' }, [], []);

      expect(wordsOfBlocks(blocks.filter((block) => block.id !== 'b3'))).toBe('- Parent\n  - child 1\n  - child 2');
      expect(wordsOfBlocks(blocks.filter((block) => block.id !== 'b1'))).toBe('- Parent\n\n- child 2\n- Other');
    });

    it('dedents a run of indented siblings together, and a lone nested line after a blank line', () => {
      const nested = splitBlocksOf({ description: '- Parent\n  - child 1\n  - child 2\n- Other' }, [], []);
      expect(wordsOfBlocks(nested.filter((block) => block.id === 'b1' || block.id === 'b2'))).toBe('- child 1\n- child 2');

      const deep = splitBlocksOf({ description: 'Intro\n\n- Parent\n    - child' }, [], []);
      expect(wordsOfBlocks(deep.filter((block) => block.id !== 'b1'))).toBe('Intro\n\n- child');
    });

    it('cuts at a line of two markers, which is an entry, not a rule', () => {
      expect(paragraphsOf('- a\n- -\n- b')).toEqual(['- a', '- -', '- b']);
    });

    it('does not cut at a line of repeated markers', () => {
      expect(paragraphsOf('Intro\n* * *\nSecond part')).toEqual(['Intro\n* * *\nSecond part']);
      expect(paragraphsOf('- a\n- - -\n- b')).toEqual(['- a\n- - -', '- b']);
    });

    it('holds nothing for an Item with no description, Addition or file', () => {
      expect(splitBlocksOf({ description: null }, [], [])).toEqual([]);
      expect(paragraphsOf('')).toEqual([]);
    });

    it('writes a new Item’s description from its paragraphs alone, a blank line apart', () => {
      const blocks = splitBlocksOf({ description: 'A\n\nB' }, [{ id: 'x', message: 'Added', createdAt: '2026-11-01T10:00:00.000Z' }], []);

      expect(wordsOfBlocks(blocks)).toBe('A\n\nB');
    });
  });

  describe('a proposed cut is used only where its parts are whole consecutive runs, at most 20', () => {
    const ids = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5'];
    const part = (...blockIds: string[]) => ({ title: blockIds.join('+'), blockIds });

    it('keeps three consecutive runs that hold every block once, in order', () => {
      expect(partsOfProposal(ids, [part('b0', 'b1'), part('b2', 'b3'), part('b4', 'b5')])).toEqual([part('b0', 'b1'), part('b2', 'b3'), part('b4', 'b5')]);
    });

    it.each([
      ['a part holding blocks 2 and 5 only', [part('b0', 'b1'), part('b2', 'b5'), part('b3', 'b4')]],
      ['a block left out between two parts', [part('b0', 'b1'), part('b3', 'b4', 'b5')]],
      ['a block in two parts', [part('b0', 'b1', 'b2'), part('b2', 'b3', 'b4', 'b5')]],
      ['parts out of order', [part('b3', 'b4', 'b5'), part('b0', 'b1', 'b2')]],
      ['a block id the note does not have', [part('b0', 'b1', 'b2'), part('b3', 'b4', 'b9')]],
      ['a part with no block', [part('b0', 'b1', 'b2'), part(), part('b3', 'b4', 'b5')]],
      ['parts that stop before the last block', [part('b0', 'b1'), part('b2', 'b3')]],
      ['no part at all', []],
    ])('discards %s, as it is never repaired', (_situation, cards) => {
      expect(partsOfProposal(ids, cards)).toBeNull();
    });

    it('keeps 20 parts and discards 21', () => {
      const many = Array.from({ length: 21 }, (_, n) => `b${n}`);

      expect(partsOfProposal(many, [...many.slice(0, 19).map((id) => part(id)), part(...many.slice(19))])).toHaveLength(20);
      expect(partsOfProposal(many, many.map((id) => part(id)))).toBeNull();
    });

    it('puts the blocks past the ones Claude was shown in the last part it proposed', () => {
      const long = Array.from({ length: SPLIT_BLOCKS_READ + 5 }, (_, n) => `b${n}`);
      const shown = long.slice(0, SPLIT_BLOCKS_READ);

      const parts = partsOfProposal(long, [part(...shown.slice(0, 10)), part(...shown.slice(10))]);

      expect(parts?.map((one) => one.blockIds.length)).toEqual([10, SPLIT_BLOCKS_READ - 10 + 5]);
      expect(parts?.[1]?.blockIds.at(-1)).toBe(`b${SPLIT_BLOCKS_READ + 4}`);
      // Parts that stop short of what was shown are still discarded, however many blocks follow.
      expect(partsOfProposal(long, [part(...shown.slice(0, 10))])).toBeNull();
    });
  });
});
