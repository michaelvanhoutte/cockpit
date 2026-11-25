import { describe, expect, it } from 'vitest';
import { aimAmongHeadings, whatAHeadingDropDecides, type HeadedRows } from '../../src/categoryDrop';

/**
 * F1, and this is where the arithmetic lives rather than in the handler that
 * uses it, for the reason tests/unit/dropAt.test.ts gives: jsdom lays nothing out.
 * That the drag works in a browser is tests/e2e/item-categories.test.ts.
 */

/** Wiskunde (two rows) under Natuur (two rows) under No category (one), each heading 30 tall and each row 40. */
const HEADINGS = [
  { key: 'wiskunde', top: 0 },
  { key: 'natuur', top: 110 },
  { key: null, top: 220 },
];
const ROWS = [
  { id: 'w1', key: 'wiskunde', middle: 50 },
  { id: 'w2', key: 'wiskunde', middle: 90 },
  { id: 'n1', key: 'natuur', middle: 160 },
  { id: 'n2', key: 'natuur', middle: 200 },
  { id: 'x1', key: null, middle: 270 },
];

describe('Panels', () => {
  describe('a row let go among the headings lands under the heading the pointer is in', () => {
    it.each([
      { situation: 'above every heading', y: -5, moving: 'x1', aim: { key: 'wiskunde', gap: 0 } },
      { situation: 'between the two rows of the first heading', y: 70, moving: 'x1', aim: { key: 'wiskunde', gap: 1 } },
      // Below the last row of Wiskunde but above Natuur's heading is still Wiskunde's, so it can be the last of them.
      { situation: 'below the last row of a heading, above the next heading', y: 105, moving: 'x1', aim: { key: 'wiskunde', gap: 2 } },
      { situation: 'on the next heading', y: 115, moving: 'x1', aim: { key: 'natuur', gap: 0 } },
      { situation: 'under No category', y: 300, moving: 'w1', aim: { key: null, gap: 1 } },
      { situation: 'among its own heading, not counting itself', y: 95, moving: 'w1', aim: { key: 'wiskunde', gap: 1 } },
    ])('$situation', ({ y, moving, aim }) => {
      expect(aimAmongHeadings(HEADINGS, ROWS, y, moving)).toEqual(aim);
    });

    it('aims at nothing where no heading is drawn', () => {
      expect(aimAmongHeadings([], ROWS, 50, 'w1')).toBeNull();
    });
  });

  describe('a drop among the headings gives the Item the heading’s category and the place it was aimed at', () => {
    const HEADED: HeadedRows[] = [
      { key: 'wiskunde', name: 'Wiskunde', ids: ['w1', 'w2'] },
      { key: 'natuur', name: 'Natuur', ids: ['n1', 'n2'] },
      { key: null, name: null, ids: ['x1'] },
    ];
    /** The order you set, which is not the order the headings draw: Natuur's rows are among Wiskunde's. */
    const HELD = ['n1', 'w1', 'x1', 'w2', 'n2'];

    it.each([
      {
        situation: 'among its own heading’s rows: reordered, the category left alone',
        moving: { id: 'w2', key: 'wiskunde' },
        aim: { key: 'wiskunde', gap: 0 },
        category: undefined,
        order: ['n1', 'w2', 'w1', 'x1', 'n2'],
      },
      {
        situation: 'above Natuur’s second row: it becomes Natuur, placed before that row',
        moving: { id: 'w1', key: 'wiskunde' },
        aim: { key: 'natuur', gap: 1 },
        category: 'Natuur',
        order: ['n1', 'x1', 'w2', 'w1', 'n2'],
      },
      {
        situation: 'below Natuur’s last row: it becomes Natuur, placed after the last of them',
        moving: { id: 'x1', key: null },
        aim: { key: 'natuur', gap: 2 },
        category: 'Natuur',
        order: ['n1', 'w1', 'w2', 'n2', 'x1'],
      },
      {
        situation: 'under No category: its category is cleared',
        moving: { id: 'n1', key: 'natuur' },
        aim: { key: null, gap: 0 },
        category: null,
        order: ['w1', 'n1', 'x1', 'w2', 'n2'],
      },
    ])('$situation', ({ moving, aim, category, order }) => {
      expect(whatAHeadingDropDecides(HELD, HEADED, moving, aim)).toEqual({ category, order });
    });

    it('keeps the category of an Item let go under the heading it spells differently', () => {
      // “natuur” and “Natuur” are one heading, so a drop on it is not a change.
      expect(whatAHeadingDropDecides(HELD, HEADED, { id: 'n1', key: 'natuur' }, { key: 'natuur', gap: 1 }).category).toBeUndefined();
    });

    it('leaves the order alone for the only Item under a heading', () => {
      const alone: HeadedRows[] = [{ key: 'wiskunde', name: 'Wiskunde', ids: ['w1'] }];
      expect(whatAHeadingDropDecides(['a', 'w1', 'b'], alone, { id: 'w1', key: 'wiskunde' }, { key: 'wiskunde', gap: 0 }).order).toEqual(['a', 'w1', 'b']);
    });
  });
});
