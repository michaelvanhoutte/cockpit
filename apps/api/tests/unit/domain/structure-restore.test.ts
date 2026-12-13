import { describe, expect, it } from 'vitest';
import { comesOffTheRestored, deletedPlaceFrom, restoredRows, stageComesBack, type StoredRow } from '../../../src/domain/structure-restore.js';

/**
 * L1: what a restore of a deleted Panel decides ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be
 * put back…", issue 2317): where it goes back in its Dashboard, whether an Item gets the stage its delete cleared, and
 * whether an Item filed since comes off it. That the store reads these facts and writes the answer in one transaction
 * is tests/integration/http/mcp-delete-restore.test.ts.
 */

const row = (rowIndex: number, ...cells: string[]): StoredRow => ({ rowIndex, height: null, title: null, cells: cells.map((panelId) => ({ panelId, span: 12 })) });
const section = (rowIndex: number, title: string): StoredRow => ({ rowIndex, height: null, title, cells: [] });
const panelsOf = (rows: readonly { cells?: { panelId: string }[]; title?: string | null | undefined }[]) => rows.map((one) => (one.title ? `§${one.title}` : (one.cells ?? []).map((cell) => cell.panelId).join('+')));

describe('Panels', () => {
  describe('a restored Panel goes back where it sat, unless the person has changed that row since', () => {
    it('goes back into its row, at its place along it and its width', () => {
      const answer = restoredRows([row(0, 'a'), row(1, 'b')], { row: 0, position: 0, span: 8, beside: ['a'] }, 'x');

      expect(answer.place).toBe('row');
      expect(panelsOf(answer.rows)).toEqual(['x+a', 'b']);
      expect(answer.rows[0]!.cells[0]).toEqual({ panelId: 'x', span: 8 });
    });

    it('finds its row by a Panel that shared it, after a save of the Layout has numbered the rows afresh', () => {
      const answer = restoredRows([row(0, 'c'), row(1, 'a')], { row: 0, position: 1, span: 12, beside: ['a'] }, 'x');

      expect(answer.place).toBe('row');
      expect(panelsOf(answer.rows)).toEqual(['c', 'a+x']);
    });

    it('takes a row of its own where its row was, when every Panel that shared it has gone', () => {
      expect(panelsOf(restoredRows([row(0, 'c'), row(1, 'd')], { row: 1, position: 1, span: 12, beside: ['a'] }, 'x').rows)).toEqual(['c', 'x', 'd']);
    });

    it('goes last in its row where fewer Panels are left than its place', () => {
      expect(panelsOf(restoredRows([row(0, 'a')], { row: 0, position: 3, span: 12, beside: ['a'] }, 'x').rows)).toEqual(['a+x']);
    });

    it('takes a row of its own just below its row once that row holds four', () => {
      const answer = restoredRows([row(0, 'a', 'b', 'c', 'd'), row(1, 'e')], { row: 0, position: 1, span: 12, beside: ['a', 'b', 'c'] }, 'x');

      expect(answer.place).toBe('own_row');
      expect(panelsOf(answer.rows)).toEqual(['a+b+c+d', 'x', 'e']);
    });

    it('takes a row of its own where its row was, when that row has gone', () => {
      const answer = restoredRows([row(0, 'a'), row(2, 'c')], { row: 1, position: 0, span: 12, beside: [] }, 'x');

      expect(answer.place).toBe('own_row');
      expect(panelsOf(answer.rows)).toEqual(['a', 'x', 'c']);
    });

    it('takes a row of its own where its row was, never joining the row a save has since numbered as its, when it sat alone', () => {
      const answer = restoredRows([row(0, 'a', 'b'), row(1, 'c')], { row: 1, position: 0, span: 12, beside: [] }, 'x');

      expect(answer.place).toBe('own_row');
      expect(panelsOf(answer.rows)).toEqual(['a+b', 'x', 'c']);
    });

    it('takes a row of its own above a Section that now stands where its row was', () => {
      expect(panelsOf(restoredRows([row(0, 'a'), section(1, 'Later'), row(2, 'c')], { row: 1, position: 0, span: 12, beside: [] }, 'x').rows)).toEqual(['a', 'x', '§Later', 'c']);
    });

    it('takes a row of its own at the foot where its row was the last and has gone', () => {
      expect(panelsOf(restoredRows([row(0, 'a')], { row: 4, position: 0, span: 12, beside: [] }, 'x').rows)).toEqual(['a', 'x']);
    });

    it('goes to the foot, in a row of its own, when its place was never recorded', () => {
      const answer = restoredRows([row(0, 'a')], null, 'x');

      expect(answer.place).toBe('foot');
      expect(panelsOf(answer.rows)).toEqual(['a', 'x']);
    });

    it('keeps every other row as it is, its height and widths included, and drops rows left empty', () => {
      const stored: StoredRow[] = [{ rowIndex: 0, height: 320, title: null, cells: [{ panelId: 'a', span: 4 }, { panelId: 'b', span: 8 }] }, row(1)];

      expect(restoredRows(stored, null, 'x').rows).toEqual([
        { height: 320, cells: [{ panelId: 'a', span: 4 }, { panelId: 'b', span: 8 }] },
        { height: null, cells: [{ panelId: 'x', span: 12 }] },
      ]);
    });
  });

  describe('a recorded place is read only where it is whole', () => {
    it.each([
      { stored: null, place: null },
      { stored: 'not json', place: null },
      { stored: '{"row":1,"position":0}', place: null },
      { stored: '{"row":-1,"position":0,"span":6}', place: null },
      { stored: '{"row":1,"position":0,"span":0}', place: null },
      { stored: '{"row":1,"position":2,"span":6}', place: { row: 1, position: 2, span: 6, beside: [] } },
      { stored: '{"row":1,"position":2,"span":6,"beside":["a",3]}', place: { row: 1, position: 2, span: 6, beside: ['a'] } },
    ])('reads $stored as $place', ({ stored, place }) => {
      expect(deletedPlaceFrom(stored)).toEqual(place);
    });
  });

  describe('a restore puts back a stage its delete cleared only where the person has not changed the Item since', () => {
    const asCleared = { stageId: null, dismissed: false, closed: false, started: true, ruleAllows: true };

    it.each([
      { situation: 'left as the delete left it', item: asCleared, back: true },
      { situation: 'given another stage', item: { ...asCleared, stageId: 's-other' }, back: false },
      { situation: 'dismissed', item: { ...asCleared, dismissed: true }, back: false },
      { situation: 'closed', item: { ...asCleared, closed: true }, back: false },
      { situation: 'put back to To do', item: { ...asCleared, started: false }, back: false },
      { situation: 'filed meanwhile on a Panel of other stages, or put inside another Item', item: { ...asCleared, ruleAllows: false }, back: false },
    ])('$situation: back is $back', ({ item, back }) => {
      expect(stageComesBack(item)).toBe(back);
    });
  });

  describe('an Item filed since on a Panel of other stages stays there and comes off the restored Panel', () => {
    it.each([
      { situation: 'on a Panel of other stages', restored: 'list-a', on: ['list-b'], off: true },
      { situation: 'on Panels of the same stages', restored: 'list-a', on: ['list-a'], off: false },
      { situation: 'on Panels with no stages', restored: 'list-a', on: [null], off: false },
      { situation: 'when the restored Panel has no stages', restored: null, on: ['list-b'], off: false },
    ])('$situation: comes off is $off', ({ restored, on, off }) => {
      expect(comesOffTheRestored(restored, on)).toBe(off);
    });
  });
});
