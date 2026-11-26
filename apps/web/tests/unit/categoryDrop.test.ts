import { describe, expect, it } from 'vitest';
import { categoryOfDrop, headingUnder, type HeadingDrawn } from '../../src/categoryDrop';

/**
 * F1, and this is where the arithmetic lives rather than in the handler that
 * uses it, for the reason tests/unit/dropAt.test.ts gives: jsdom lays nothing out.
 * That the drag works in a browser is tests/e2e/panels.test.ts.
 */

/** Wiskunde (two rows) under Natuur (two rows) under No category (one), each heading 30 tall and each row 40: a group runs from its heading to its last row. */
const HEADINGS = [
  { key: 'wiskunde', top: 0, bottom: 110 },
  { key: 'natuur', top: 110, bottom: 220 },
  { key: null, top: 220, bottom: 290 },
];

describe('Panels', () => {
  describe('a row let go over the headings is over the heading whose room the pointer is in', () => {
    it.each([
      { situation: 'on the first heading', y: 10, aim: { key: 'wiskunde' } },
      { situation: 'among the rows of the first heading', y: 70, aim: { key: 'wiskunde' } },
      // Below the last row of Wiskunde but above Natuur's heading is still Wiskunde's.
      { situation: 'below the last row of a heading, above the next heading', y: 105, aim: { key: 'wiskunde' } },
      { situation: 'on the next heading', y: 115, aim: { key: 'natuur' } },
      { situation: 'among the rows of the last heading', y: 270, aim: { key: null } },
      { situation: 'on the last row of the last heading', y: 290, aim: { key: null } },
    ])('$situation', ({ y, aim }) => {
      expect(headingUnder(HEADINGS, y)).toEqual(aim);
    });

    it.each([
      { situation: 'above every heading, which is where a column has its title', y: -5 },
      { situation: 'below the last heading’s last row, which is the room left under a column’s cards', y: 291 },
    ])('is over none $situation', ({ y }) => {
      expect(headingUnder(HEADINGS, y)).toBeNull();
    });

    it('is over none where no heading is drawn', () => {
      expect(headingUnder([], 50)).toBeNull();
    });
  });

  describe('a row let go over a heading takes that heading’s category', () => {
    const DRAWN: HeadingDrawn[] = [
      { key: 'natuur', name: 'Natuur' },
      { key: 'wiskunde', name: 'Wiskunde' },
      { key: null, name: null },
    ];

    it.each([
      { situation: 'another category: it becomes that one, in the heading’s own spelling', moving: 'wiskunde', aim: { key: 'natuur' }, category: 'Natuur' },
      { situation: 'No category: its category is cleared', moving: 'natuur', aim: { key: null }, category: null },
      { situation: 'a category, from none', moving: null, aim: { key: 'wiskunde' }, category: 'Wiskunde' },
      { situation: 'its own heading: no change', moving: 'natuur', aim: { key: 'natuur' }, category: undefined },
      { situation: 'No category, with none: no change', moving: null, aim: { key: null }, category: undefined },
    ])('$situation', ({ moving, aim, category }) => {
      expect(categoryOfDrop(DRAWN, moving, aim)).toBe(category);
    });
  });
});
