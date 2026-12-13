import { DEFAULT_CELL_SPAN, MOST_ACROSS, type RowInput } from '@cockpit/shared';

/**
 * What a restore of a deleted Panel or Dashboard decides ("MCP structure tools: a Panel or Dashboard deleted over MCP
 * can't be put back…", issue 2317), on facts the account's store reads inside the restore's own transaction
 * (`accounts/structure-restore.ts`): where the Panel goes back in its Dashboard's Layout, whether an Item gets the stage
 * its delete cleared, and whether an Item filed since on a Panel of another stage list comes off the restored one.
 * **What the person changed since the delete wins** each time. Pure, and proved at L1
 * (tests/unit/domain/structure-restore.test.ts).
 */

/**
 * Where a deleted Panel sat: its row's index in the stored Layout, its place along that row, its span, and the Panels
 * that shared the row, which find the row again after a save of the Layout has numbered its rows afresh.
 */
export interface DeletedPlace {
  row: number;
  position: number;
  span: number;
  beside: string[];
}

/** `panels.deleted_place` read defensively: a shape this release cannot read is no place, which restores at the foot. */
export function deletedPlaceFrom(stored: string | null): DeletedPlace | null {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored) as Partial<DeletedPlace>;
    const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
    if (!(whole(value.row) && whole(value.position) && whole(value.span) && value.span >= 1)) return null;
    const beside = Array.isArray(value.beside) ? value.beside.filter((id): id is string => typeof id === 'string') : [];
    return { row: value.row, position: value.position, span: value.span, beside };
  } catch {
    return null;
  }
}

/** One row of a stored Layout, under the index it is stored at (which a delete can leave a gap at). */
export interface StoredRow {
  rowIndex: number;
  height: number | null;
  title: string | null;
  cells: { panelId: string; span: number }[];
}

export type RestoredPlace = 'row' | 'own_row' | 'foot';

/**
 * The rows a Dashboard's Layout is saved with once a deleted Panel is back, and where it went:
 *
 * The row the Panel sat in is the one holding a Panel that shared it; where it shared it with none, that row went with it.
 *
 * | That row | Goes |
 * |---|---|
 * | still there, holding Panels, with room | `row`: back in it, at its place along it (or last where fewer are left) and its span |
 * | still there but full, four across | `own_row`: a row of its own just below it |
 * | gone, or it shared its row with none | `own_row`: a row of its own where that row was, above the next |
 * | never recorded (`place` null) | `foot`: a row of its own at the foot, as *Add Panel* puts a Panel |
 *
 * Every other row is kept as it is, with its height and its Panels' spans.
 */
export function restoredRows(stored: readonly StoredRow[], place: DeletedPlace | null, panelId: string): { rows: RowInput[]; place: RestoredPlace } {
  const rows = [...stored]
    .sort((a, b) => a.rowIndex - b.rowIndex)
    .map((row) => ({ ...row, cells: row.cells.filter((cell) => cell.panelId !== panelId) }))
    .filter((row) => row.title !== null || row.cells.length > 0);
  const ownRow = (): StoredRow => ({ rowIndex: -1, height: null, title: null, cells: [{ panelId, span: DEFAULT_CELL_SPAN }] });
  let went: RestoredPlace;
  if (place === null) {
    rows.push(ownRow());
    went = 'foot';
  } else {
    // A Panel alone in its row left no row behind, and a save since may have given its index to another row.
    const at = place.beside.length > 0 ? rows.findIndex((row) => row.cells.some((cell) => place.beside.includes(cell.panelId))) : -1;
    const there = at >= 0 ? rows[at]! : null;
    if (there && there.title === null && there.cells.length < MOST_ACROSS) {
      const cells = [...there.cells];
      cells.splice(Math.min(place.position, cells.length), 0, { panelId, span: place.span });
      rows[at] = { ...there, cells };
      went = 'row';
    } else if (there && there.title === null) {
      rows.splice(at + 1, 0, ownRow());
      went = 'own_row';
    } else {
      const next = rows.findIndex((row) => row.rowIndex >= place.row);
      rows.splice(next < 0 ? rows.length : next, 0, ownRow());
      went = 'own_row';
    }
  }
  return {
    rows: rows.map((row) => (row.title !== null ? { height: null, title: row.title, cells: [] } : { height: row.height, cells: row.cells.map((cell) => ({ panelId: cell.panelId, span: cell.span })) })),
    place: went,
  };
}

/** An Item a delete cleared a stage from, as it stands when the restore applies. */
export interface ClearedItem {
  /** Its stage now; one given since is kept. */
  stageId: string | null;
  dismissed: boolean;
  closed: boolean;
  /** Whether it is In progress, which a stage is a step of; one put back to To do since stays there. */
  started: boolean;
  /** Whether the one-flow rule lets it hold the stage its delete cleared, with the Panel back: offered by a Panel it is on, and inside no other Item. */
  ruleAllows: boolean;
}

/** Whether a restore puts back the stage its delete cleared: only where nothing the person did since says otherwise. */
export function stageComesBack(item: ClearedItem): boolean {
  return item.stageId === null && !item.dismissed && !item.closed && item.started && item.ruleAllows;
}

/**
 * Whether an Item filed on a restored Panel comes off it: where, since the delete, it was filed on a Panel following
 * another stage list than the restored Panel's, which it stays on ("One flow per Item"). A Panel with no stages is no flow.
 */
export function comesOffTheRestored(restoredList: string | null, listsItIsOn: readonly (string | null)[]): boolean {
  return restoredList !== null && listsItIsOn.some((list) => list !== null && list !== restoredList);
}
