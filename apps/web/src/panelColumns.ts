import { PANEL_COLUMN_GAP } from '@cockpit/shared';
import { whereItWouldLand } from './dropAt';

/**
 * How a Panel's rows split into columns ("Split a wide Panel's rows into
 * columns, at a minimum width set in its settings", issue 1207).
 *
 * **Pure, for the reason `dropAt.ts` is**: jsdom lays nothing out, so the part
 * that can be proved without a browser is the arithmetic over a width and over
 * the rows' boxes. The Panel measures its width, says how many columns it holds
 * (`columnsThatFit`), deals its rows across them (`dealt`) and draws each as a
 * stack of its own; these say the same count, the same stacks and the same
 * landing place in words and numbers.
 */

/**
 * As many columns of at least `minimum` pixels, with a gap between each, as
 * `width` holds - and one when not even two fit. It is the count the form
 * promises, so the Panel draws what its settings line says.
 */
export function columnsThatFit(width: number, minimum: number): number {
  return Math.max(1, Math.floor((width + PANEL_COLUMN_GAP) / (minimum + PANEL_COLUMN_GAP)));
}

/**
 * The rows of a Panel in `count` columns, each its own stack: the first row to
 * the first column, the second to the next, and so on round again, **by position
 * and never by height**, so a row stays in its column when a parent above it
 * folds or unfolds ("Panels in columns: unfolding a parent leaves an empty
 * block beside its children", issue 1892). Each row comes with its place in the
 * whole, which is the order keys, selection and a drop read.
 */
export function dealt<T>(rows: readonly T[], count: number): { row: T; at: number }[][] {
  const stacks: { row: T; at: number }[][] = Array.from({ length: Math.max(1, count) }, () => []);
  rows.forEach((row, at) => stacks[at % stacks.length]!.push({ row, at }));
  return stacks;
}

/** The stacks side by side, each as tall as its own rows. */
export const STACKS_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  columnGap: PANEL_COLUMN_GAP,
};

/** One stack: an equal share of what the gaps leave, however long its rows run. */
export const STACK_STYLE: React.CSSProperties = { flex: '1 1 0', minWidth: 0 };

/**
 * How wide a Panel draws its list, in pixels, or null when it is not on the
 * screen or draws at no width (a collapsed one) - measured, because a Panel's width is a share of its row and no
 * number the app holds.
 */
export function drawnWidthOf(panelId: string): number | null {
  const well = document.querySelector<HTMLElement>(`[data-panel-cell="${panelId}"] [data-drag-scroll="panel"]`);
  return well && well.clientWidth > 0 ? well.clientWidth : null;
}

/** A row's box on the screen. */
export interface RowBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Which gap a dragged row is over when the rows are in columns: 0 before the
 * first row, and the number of rows to land after all of them. `rows` are the
 * boxes in reading order, which is how they are dealt across `count` columns.
 */
export function landingAmongColumns(rows: readonly RowBox[], count: number, x: number, y: number): number {
  return landingOnRow(rows, count, x, y).gap;
}

/**
 * The same landing place, and whether it is drawn as the trailing edge of the
 * row before it: true wherever the pointer lands after a row, which is that
 * row's right half and the foot of its column.
 *
 * **Within the column under the pointer**, each column being a stack of its
 * own: over a row, by which half it is over - before it on the left, after it
 * on the right; between two rows of that column, or above or below them, by
 * height, as in one list. Between two columns it is after the row beside it in
 * the column to the left, which is before the next row in reading order;
 * outside the first or the last column, that column's.
 */
export function landingOnRow(
  rows: readonly RowBox[],
  count: number,
  x: number,
  y: number,
): { gap: number; after: boolean } {
  if (rows.length === 0) return { gap: 0, after: false };
  const across = Math.max(1, Math.min(count, rows.length));
  const columns = Array.from({ length: across }, (_, column) => {
    const first = rows[column]!;
    const held = rows.map((box, at) => ({ box, at })).filter(({ at }) => at % across === column);
    return { left: first.left, right: first.left + first.width, held };
  });
  let into = columns.findIndex((column) => x >= column.left && x < column.right);
  let aimed = x;
  if (into === -1) {
    // A gutter, or beside the Panel's edge: the nearest column to the left, aimed at its right half.
    const before = x < columns[0]!.left;
    into = before ? 0 : columns.findLastIndex((column) => column.right <= x);
    aimed = before ? columns[0]!.left : columns[into]!.right - 1;
  }
  const { held } = columns[into]!;
  const over = held.find(({ box }) => y >= box.top && y < box.top + box.height);
  if (over) {
    return aimed < over.box.left + over.box.width / 2
      ? { gap: over.at, after: false }
      : { gap: over.at + 1, after: true };
  }
  const passed = whereItWouldLand(
    held.map(({ box }) => box.top + box.height / 2),
    y,
  );
  if (passed < held.length) return { gap: held[passed]!.at, after: false };
  return { gap: held[held.length - 1]!.at + 1, after: true };
}
