import { describe, expect, it } from 'vitest';
import type { LayoutRow, Panel } from '@cockpit/shared';
import { editedRows, rowsAsDrawn, type LayoutEdit } from '../../../src/domain/layout-edit.js';

/**
 * L1: the Layout a Section placed before or after a Panel or Section comes to
 * ("MCP structure tools: a connected app can't add, rename or reorder a Dashboard
 * or its Sections", issue 2314): the rows the app itself would save for the same
 * move. That the store builds it from the Layout it holds when the change applies
 * is tests/integration/http/mcp-edit-dashboards.test.ts.
 */

const panel = (id: string, name: string) => ({ id, name }) as Panel;
const PANELS = [panel('a', 'Admin'), panel('b', 'Bills'), panel('c', 'Calls'), panel('d', 'Dues')];
const cells = (...ids: string[]): LayoutRow => ({ height: null, cells: ids.map((panelId) => ({ panelId, span: ids.length === 1 ? 12 : 6 })) });
const section = (title: string): LayoutRow => ({ height: null, title, cells: [] });
/** Rows as a line each: Panels joined with +, a Section as [Title]. */
const drawn = (rows: { title?: string | undefined; cells: { panelId: string }[] }[]) => rows.map((row) => (row.title !== undefined ? `[${row.title}]` : row.cells.map((cell) => cell.panelId).join('+')));

const STORED: LayoutRow[] = [cells('a', 'b'), section('Later'), cells('c'), section('Later'), cells('d')];

function edit(rows: readonly LayoutRow[], change: LayoutEdit, panels: readonly Panel[] = PANELS): string[] {
  const answer = editedRows(rows, change, panels);
  if (!answer.ok) throw new Error(answer.refusal);
  return drawn(answer.rows);
}
function refusal(rows: readonly LayoutRow[], change: LayoutEdit, panels: readonly Panel[] = PANELS): string {
  const answer = editedRows(rows, change, panels);
  if (answer.ok) throw new Error('edited');
  return answer.refusal;
}

describe('MCP connections', () => {
  describe('a Section an app places relative to a Panel or Section comes out as the app would save it', () => {
    it.each([
      { situation: 'before a Panel sharing a row, above that whole row', rows: [cells('a', 'b'), cells('c')], place: { side: 'before' as const, anchor: { panelId: 'b' } }, expected: ['[New]', 'a+b', 'c'] },
      { situation: 'after a Panel sharing a row, below that whole row', rows: [cells('a', 'b'), cells('c')], place: { side: 'after' as const, anchor: { panelId: 'a' } }, expected: ['a+b', '[New]', 'c'] },
      { situation: 'after the last row, at the foot', rows: [cells('a'), cells('b')], place: { side: 'after' as const, anchor: { panelId: 'b' } }, expected: ['a', 'b', '[New]'] },
      { situation: 'with no place, at the foot', rows: [cells('a'), cells('b')], place: null, expected: ['a', 'b', '[New]'] },
      { situation: 'before a Section', rows: STORED, place: { side: 'before' as const, anchor: { section: { title: 'Later', nth: 2 } } }, expected: ['a+b', '[Later]', 'c', '[New]', '[Later]', 'd'] },
    ])('puts a Section $situation', ({ rows, place, expected }) => {
      expect(edit(rows, { kind: 'add_section', title: 'New', place })).toEqual(expected);
    });

    it('moves a Section before another Section, changing the order of the rows and nothing else', () => {
      const rows: LayoutRow[] = [cells('a', 'b'), section('One'), cells('c'), section('Two'), cells('d')];
      const moved = editedRows(rows, { kind: 'move_section', section: { title: 'Two' }, place: { side: 'before', anchor: { section: { title: 'One' } } } }, PANELS);

      expect(moved.ok && drawn(moved.rows)).toEqual(['a+b', '[Two]', '[One]', 'c', 'd']);
      expect(moved.ok && moved.rows.filter((row) => !row.title)).toEqual([
        { height: null, cells: [{ panelId: 'a', span: 6 }, { panelId: 'b', span: 6 }] },
        { height: null, cells: [{ panelId: 'c', span: 12 }] },
        { height: null, cells: [{ panelId: 'd', span: 12 }] },
      ]);
    });

    it('moves a Section down past rows, landing where it was told rather than one place early', () => {
      const rows: LayoutRow[] = [section('One'), cells('a'), cells('b'), cells('c')];

      expect(edit(rows, { kind: 'move_section', section: { title: 'One' }, place: { side: 'after', anchor: { panelId: 'b' } } })).toEqual(['a', 'b', '[One]', 'c']);
      expect(edit(rows, { kind: 'move_section', section: { title: 'One' }, place: null })).toEqual(['a', 'b', 'c', '[One]']);
    });

    it('deletes a Section, taking its row and leaving the rows around it as they were', () => {
      expect(edit([cells('a', 'b'), section('One'), cells('c')], { kind: 'delete_section', section: { title: 'one' } })).toEqual(['a+b', 'c']);
    });

    it('renames a Section in place', () => {
      expect(edit([cells('a'), section('One'), cells('c')], { kind: 'rename_section', section: { title: 'One' }, title: 'Uno' })).toEqual(['a', '[Uno]', 'c']);
    });

    it('keeps each row\'s height and each Panel\'s width as they were stored', () => {
      const rows: LayoutRow[] = [{ height: 300, cells: [{ panelId: 'a', span: 4 }, { panelId: 'b', span: 8 }] }];
      const answer = editedRows(rows, { kind: 'add_section', title: 'New', place: { side: 'before', anchor: { panelId: 'a' } } }, PANELS);

      expect(answer.ok && answer.rows[1]).toEqual({ height: 300, cells: [{ panelId: 'a', span: 4 }, { panelId: 'b', span: 8 }] });
    });
  });

  describe('a Dashboard the Layout has never heard of a Panel of, or nobody has arranged, is arranged as the board draws it first', () => {
    it('gives a Dashboard never arranged its Panels one to a row in the order drawn, then places the Section', () => {
      const rows = rowsAsDrawn(null, PANELS);

      expect(drawn(rows)).toEqual(['a', 'b', 'c', 'd']);
      expect(edit(rows, { kind: 'add_section', title: 'New', place: { side: 'before', anchor: { panelId: 'c' } } })).toEqual(['a', 'b', '[New]', 'c', 'd']);
    });

    it('puts a Panel the stored Layout does not name in a row of its own at the foot, and drops one no longer there', () => {
      const rows = rowsAsDrawn([cells('a', 'gone'), cells('b')], PANELS);

      expect(drawn(rows)).toEqual(['a', 'b', 'c', 'd']);
    });
  });

  describe('a place or Section that matches nothing is refused naming what the Dashboard holds', () => {
    it.each([
      { situation: 'a Panel not on this Dashboard', change: { kind: 'add_section', title: 'N', place: { side: 'after', anchor: { panelId: 'elsewhere' } } } as LayoutEdit, said: 'the Panel "elsewhere" is not on this Dashboard. Its Panels are "Admin", "Bills", "Calls", "Dues"; its Sections are "Later", "Later".' },
      { situation: 'a Section that is not there', change: { kind: 'delete_section', section: { title: 'Nope' } } as LayoutEdit, said: 'no Section is called "Nope" on this Dashboard.' },
      { situation: 'two Sections of one title with no number', change: { kind: 'rename_section', section: { title: 'later' }, title: 'X' } as LayoutEdit, said: '2 Sections are called "later". Say which with nth' },
      { situation: 'a number past the last Section of that title', change: { kind: 'rename_section', section: { title: 'Later', nth: 3 }, title: 'X' } as LayoutEdit, said: 'there are 2 Sections called "Later", so there is no number 3.' },
      { situation: 'a Section placed before itself', change: { kind: 'move_section', section: { title: 'Later', nth: 1 }, place: { side: 'before', anchor: { section: { title: 'Later', nth: 1 } } } } as LayoutEdit, said: 'cannot be placed before or after itself' },
    ])('refuses $situation', ({ change, said }) => {
      expect(refusal(STORED, change)).toContain(said);
    });
  });
});
