import { ancestorIdsOf, type ChildRow } from '@cockpit/shared';

/**
 * Where a dragged row would land on another row, said on every `dragover`
 * ("Drag to nest in Panels and the Inbox", issue 1857). Kept apart from the
 * plan a drop comes to (`nesting.ts`), which is fetched only once a drag is
 * under way, so the initial bundle carries only this.
 *
 * **Pure**, for the reason `dropAt.ts` is: jsdom reports every box as zero, and
 * what a test can prove is the arithmetic once the boxes are given.
 */

/** The part of a row the pointer is on: the middle half is inside it, the top and bottom quarters the gap beside it. */
export type WhereOnARow = 'inside' | 'before' | 'after';

interface Box {
  top: number;
  height: number;
  left: number;
  width: number;
}

/**
 * Where on `box` the pointer is. In columns a row is a card with a left and a
 * right half to aim at the gap beside it, so the middle half is across as well
 * as down (`landingOnRow`, panelColumns.ts).
 */
export function whereOnARow(box: Box, x: number, y: number, inColumns = false): WhereOnARow {
  const down = (y - box.top) / box.height;
  const across = (x - box.left) / box.width;
  if (down <= 0.25) return 'before';
  if (down >= 0.75) return 'after';
  if (inColumns && (across <= 0.25 || across >= 0.75)) return across <= 0.25 ? 'before' : 'after';
  return 'inside';
}

/**
 * That nothing may go inside `target` from what is carried: it is one of the
 * Items carried, or is inside one of them, however deep - which the server
 * refuses too, but a pointer that says no before the drop is the better answer
 * (decision 6 of "Panels and the Inbox: an Item can only be put inside another
 * through menus", issue 1854).
 */
export function refusesNesting(carried: readonly string[], target: string, rows: readonly ChildRow[]): boolean {
  if (carried.includes(target)) return true;
  const above = ancestorIdsOf(rows, target);
  return carried.some((id) => above.has(id));
}

/** How long the pointer must rest on a row's middle half before a drop there goes inside it ("Drag to nest: nothing shows that a drop between rows files an Item on the Panel", issue 1982). */
export const REST_MS = 500;
/**
 * A row not seen for this long has been left, and its wait starts again. Longer than the 550 ms the HTML spec lets a
 * browser leave between `dragover` repeats while the pointer is still, or a browser that repeats slowly never arms a row.
 */
export const UNSEEN_MS = 600;

/** The row the pointer is resting on, since when, and when a `dragover` last saw it. */
export interface Aim {
  id: string;
  since: number;
  seen: number;
}

/**
 * The aim after a `dragover` saw `target`, the row of this list whose middle
 * half the pointer is on, or null where it is on none of this list's (another
 * list's row, or a top or bottom quarter), which leaves the aim as it was
 * because the list that owns that row sees the event too. Times are given so
 * this stays pure; a different row, or one not seen for `UNSEEN_MS`, starts its wait afresh.
 */
export function aimAfter(aim: Aim | null, target: string | null, now: number): Aim | null {
  if (!target) return aim;
  if (aim?.id !== target || now - aim.seen > UNSEEN_MS) return { id: target, since: now, seen: now };
  return { ...aim, seen: now };
}

/** That a drop on `target` goes inside it, because the pointer has rested there for `REST_MS`: what is drawn and what is done read this one answer. */
export function isArmed(aim: Aim | null, target: string | null, now: number): boolean {
  return target !== null && aim?.id === target && now - aim.since >= REST_MS;
}
