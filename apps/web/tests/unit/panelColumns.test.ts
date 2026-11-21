import { afterEach, describe, expect, it } from 'vitest';
import { PANEL_COLUMN_WIDTHS } from '@cockpit/shared';
import { columnsThatFit, dealt, drawnWidthOf, landingAmongColumns, landingOnRow, type RowBox } from '../../src/panelColumns';

/**
 * F1, and pure, for the reason tests/unit/dropAt.test.ts is: jsdom lays
 * nothing out, so the count of columns and the place a dropped row lands are
 * proved here as arithmetic over a width and over rows' boxes. That the grid
 * draws the count promised, with each column stacking on its own, and that a
 * row dragged between columns lands where it was dropped, is tests/e2e/panels.test.ts.
 */

describe('Panels', () => {
  describe('the number of columns is as many of the minimum width, with their gaps, as the Panel holds', () => {
    it.each([
      { situation: '1532 wide at Wide', width: 1532, minimum: PANEL_COLUMN_WIDTHS.wide, columns: 2 },
      { situation: '1532 wide at Medium', width: 1532, minimum: PANEL_COLUMN_WIDTHS.medium, columns: 3 },
      { situation: '1532 wide at Narrow', width: 1532, minimum: PANEL_COLUMN_WIDTHS.narrow, columns: 4 },
      { situation: 'exactly two Medium columns and the gap between them', width: 2 * PANEL_COLUMN_WIDTHS.medium + 24, minimum: PANEL_COLUMN_WIDTHS.medium, columns: 2 },
      { situation: 'one pixel less than that', width: 2 * PANEL_COLUMN_WIDTHS.medium + 23, minimum: PANEL_COLUMN_WIDTHS.medium, columns: 1 },
      { situation: 'a 700px Panel at Narrow', width: 700, minimum: PANEL_COLUMN_WIDTHS.narrow, columns: 1 },
      { situation: 'a 900px Panel at Medium', width: 900, minimum: PANEL_COLUMN_WIDTHS.medium, columns: 1 },
      { situation: 'a 1200px Panel at Wide', width: 1200, minimum: PANEL_COLUMN_WIDTHS.wide, columns: 1 },
      { situation: '744px at Narrow, exactly two and the gap between them', width: 744, minimum: PANEL_COLUMN_WIDTHS.narrow, columns: 2 },
      { situation: 'a phone at Narrow', width: 375, minimum: PANEL_COLUMN_WIDTHS.narrow, columns: 1 },
      { situation: 'a Panel narrower than one column', width: 200, minimum: PANEL_COLUMN_WIDTHS.wide, columns: 1 },
      { situation: 'a Panel with no width yet', width: 0, minimum: PANEL_COLUMN_WIDTHS.medium, columns: 1 },
    ])('$situation', ({ width, minimum, columns }) => {
      expect(columnsThatFit(width, minimum)).toBe(columns);
    });
  });

  describe('a Panel with no width to measure says none, so the form does not promise one column', () => {
    afterEach(() => {
      document.body.innerHTML = '';
    });

    it('is none for a Panel that is not on the screen', () => {
      expect(drawnWidthOf('nowhere')).toBeNull();
    });

    it('is none for a Panel drawn at no width, as a collapsed one is', () => {
      document.body.innerHTML = '<section data-panel-cell="falcon"><div data-drag-scroll="panel"></div></section>';

      expect(drawnWidthOf('falcon')).toBeNull();
    });
  });

  describe('rows are dealt across the columns by position, never by height', () => {
    const named = (count: number) => Array.from({ length: count }, (_, at) => String(at + 1));
    const ids = (stacks: ReturnType<typeof dealt<string>>) => stacks.map((stack) => stack.map(({ row }) => row));

    it.each([
      { situation: '5 Items in 2 columns', count: 5, columns: 2, stacks: [['1', '3', '5'], ['2', '4']] },
      { situation: '7 Items in 3 columns', count: 7, columns: 3, stacks: [['1', '4', '7'], ['2', '5'], ['3', '6']] },
      { situation: 'a width that holds one column', count: 4, columns: 1, stacks: [['1', '2', '3', '4']] },
      { situation: 'fewer Items than columns', count: 2, columns: 3, stacks: [['1'], ['2'], []] },
      { situation: 'no Items', count: 0, columns: 2, stacks: [[], []] },
    ])('$situation', ({ count, columns, stacks }) => {
      expect(ids(dealt(named(count), columns))).toEqual(stacks);
    });

    it('keeps every Item in its column however tall a parent above it is drawn, because only the list and the count deal', () => {
      // Heights are no input: the same list dealt the same way is the same stacks, whatever is unfolded.
      expect(dealt(named(7), 2)).toEqual(dealt(named(7), 2));
      expect(dealt(named(7), 2)[0]!.map(({ row }) => row)).toEqual(['1', '3', '5', '7']);
    });

    it('says the place of each Item in reading order, which is what keys, selection and a drop read', () => {
      expect(dealt(named(5), 2).map((stack) => stack.map(({ at }) => at))).toEqual([[0, 2, 4], [1, 3]]);
    });
  });

  describe('a dragged row lands within the column under the pointer', () => {
    /**
     * Seven rows in reading order across three columns 400 wide with 24
     * between them. Column 0 holds rows 0, 3 and 6; the parent at row 1 in
     * column 1 is unfolded, so its children stand where its column's next row
     * would, and that column's second row (4) sits 100 lower than a line away.
     */
    const left = (column: number) => column * 424;
    const rows: RowBox[] = [
      { left: left(0), top: 0, width: 400, height: 40 },
      { left: left(1), top: 0, width: 400, height: 40 },
      { left: left(2), top: 0, width: 400, height: 40 },
      { left: left(0), top: 48, width: 400, height: 40 },
      { left: left(1), top: 148, width: 400, height: 40 },
      { left: left(2), top: 48, width: 400, height: 40 },
      { left: left(0), top: 96, width: 400, height: 40 },
    ];

    it.each([
      { situation: 'the left half of a row', x: left(1) + 50, y: 20, lands: 1, after: false },
      { situation: 'the right half of a row, after it', x: left(1) + 350, y: 20, lands: 2, after: true },
      { situation: 'the right half of the last row of a column', x: left(0) + 350, y: 96 + 20, lands: 7, after: true },
      { situation: 'the gap between two rows of one column, by height, beside the other column’s unfolded children', x: left(0) + 50, y: 90, lands: 6, after: false },
      { situation: 'the gap beside an unfolded parent’s children, in the column of the parent, before its next row', x: left(1) + 50, y: 100, lands: 4, after: false },
      { situation: 'the gap in the other column at that height, between its own two rows', x: left(2) + 50, y: 44, lands: 5, after: false },
      { situation: 'below a short column, after its last row', x: left(2) + 50, y: 400, lands: 6, after: true },
      { situation: 'below the longest column, after its last row', x: left(1) + 50, y: 400, lands: 5, after: true },
      { situation: 'above every row of a column, before its first', x: left(2) + 50, y: -30, lands: 2, after: false },
      { situation: 'the gutter between two columns, beside a row, before the next row in reading order', x: 412, y: 20, lands: 1, after: true },
      { situation: 'the gutter between two columns, beside none, by height in the column to the left', x: 412 + 424, y: 44, lands: 4, after: false },
    ])('$situation', ({ x, y, lands, after }) => {
      expect(landingOnRow(rows, 3, x, y)).toEqual({ gap: lands, after });
      expect(landingAmongColumns(rows, 3, x, y)).toBe(lands);
    });

    it('lands at the only place there is in an empty list', () => {
      expect(landingAmongColumns([], 3, 10, 10)).toBe(0);
    });

    it('reads one list when the width holds one column', () => {
      const one: RowBox[] = [0, 1, 2].map((at) => ({ left: 0, top: at * 48, width: 400, height: 40 }));

      expect(landingAmongColumns(one, 1, 350, 48 + 20)).toBe(2);
      expect(landingAmongColumns(one, 1, 50, 48 + 20)).toBe(1);
      expect(landingAmongColumns(one, 1, 50, 44)).toBe(1);
    });
  });
});
