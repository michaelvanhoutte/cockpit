import { describe, expect, it } from 'vitest';
import type { SplitBlock } from '@cockpit/shared';
import { readSplit } from '../../../src/ai/split-cards.js';

/**
 * L1: reading what the model proposed as the cuts of a note ("Brainstorming: a
 * note holding several ideas can't be taken apart", issue 1828; "Split: the
 * window shows every paragraph twice…", issue 2118): held to the blocks it was
 * shown, and used only as whole consecutive runs of them, never repaired.
 */

const blocks: SplitBlock[] = Array.from({ length: 50 }, (_, n) => ({ id: `b${n}`, kind: 'paragraph', text: `Paragraph ${n}` }));
const answer = (items: unknown) => JSON.stringify({ language: 'English', items });
/** A part holding blocks `from` to `to` by their numbers, which are one more than their position. */
const run = (title: string, from: number, to: number) => ({ title, blocks: Array.from({ length: to - from + 1 }, (_, n) => from + n) });

describe('Triage', () => {
  describe('a proposed cut is read as the parts it names, from the blocks it was shown', () => {
    it('maps numbers to block ids, parts that run over the first 40 blocks in order', () => {
      expect(readSplit(answer([run('Rent', 1, 3), run('Ferry', 4, 40)]), blocks)).toEqual({
        cards: [
          { title: 'Rent', blockIds: ['b0', 'b1', 'b2'] },
          { title: 'Ferry', blockIds: Array.from({ length: 37 }, (_, n) => `b${n + 3}`) },
        ],
      });
    });

    it('makes a title one line of at most 200 characters', () => {
      const read = readSplit(answer([run(`Two\nlines ${'x'.repeat(300)}`, 1, 40)]), blocks) as { cards: { title: string }[] };

      expect(read.cards[0]!.title).not.toMatch(/\n/);
      expect(read.cards[0]!.title.length).toBeLessThanOrEqual(200);
    });

    it('keeps a part with no title, which the dialog names from its words', () => {
      expect(readSplit(answer([run('Rent', 1, 20), run('  ', 21, 40)]), blocks)).toMatchObject({ cards: [{ title: 'Rent' }, { title: '' }] });
    });

    it.each([
      ['text that is not JSON', 'nope'],
      ['JSON that is not a language and items', JSON.stringify({ items: 'x' })],
      ['nothing at all', undefined],
      ['no part', answer([])],
      ['a part with no block', answer([run('One', 1, 40), { title: 'Empty', blocks: [] }])],
      ['a part that skips a block', answer([run('One', 1, 10), run('Two', 12, 40)])],
      ['a block in two parts', answer([run('One', 1, 10), run('Two', 10, 40)])],
      ['a part holding blocks 2 and 5 only', answer([{ title: 'One', blocks: [1, 3, 4] }, { title: 'Two', blocks: [2, 5] }, run('Three', 6, 40)])],
      ['parts that stop before the 40th block', answer([run('One', 1, 10), run('Two', 11, 39)])],
      ['a block number the answer was not shown', answer([run('One', 1, 20), run('Two', 21, 41)])],
      ['a block number that is not whole', answer([{ title: 'One', blocks: [1, 2.5] }])],
      ['21 parts', answer(Array.from({ length: 21 }, (_, n) => run(`Part ${n}`, n < 20 ? n + 1 : 21, n < 20 ? n + 1 : 40)))],
    ])('discards %s, which leaves the note uncut in the dialog', (_what, raw) => {
      expect(readSplit(raw, blocks)).toHaveProperty('discarded');
    });
  });
});
