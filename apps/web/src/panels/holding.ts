/**
 * Keeping what you were looking at where it is while the Dashboard's width
 * changes ("Keep the row you were looking at where it is when the Dashboard's
 * width changes", issue 1923).
 *
 * Pure, because what it is given is measurements and what it returns is a row
 * or a number: that the page really rewraps and scrolls this way is the
 * browser walk's (tests/e2e/panels.test.ts).
 */
import { anchored } from './anchoring';

/** A row drawn on screen: `key` says which of an Item's rows it is where the Item is on two Panels. */
export interface RowOnScreen {
  key: string;
  itemId: string;
  top: number;
  left: number;
}

export interface WhatIsHeld {
  rows: readonly RowOnScreen[];
  /** The Item open in the form, or the one that was until this Close. */
  openId: string | null;
  /** The row last touched, which says which of an open Item's rows it was opened from. */
  touched: string | null;
  picked: ReadonlySet<string>;
  /** The row picked last on its own. */
  lastPicked: string | null;
}

const topmost = (rows: readonly RowOnScreen[]): RowOnScreen | null =>
  rows.reduce<RowOnScreen | null>(
    (best, row) => (best === null || row.top < best.top || (row.top === best.top && row.left < best.left) ? row : best),
    null,
  );

/** Of the rows an Item is on, the one touched last, else the topmost. */
const ofTheItem = (rows: readonly RowOnScreen[], itemId: string, touched: string | null): RowOnScreen | null => {
  const its = rows.filter((row) => row.itemId === itemId);
  return its.find((row) => row.key === touched) ?? topmost(its);
};

/**
 * The row to hold in place, first that applies: the open Item's, the row
 * picked last, the topmost row picked, the topmost row. Only rows on screen are
 * given, so an open Item whose row is off screen falls through.
 */
export function heldRow({ rows, openId, touched, picked, lastPicked }: WhatIsHeld): RowOnScreen | null {
  if (openId !== null) {
    const open = ofTheItem(rows, openId, touched);
    if (open) return open;
  }
  if (lastPicked !== null && picked.has(lastPicked)) {
    const last = ofTheItem(rows, lastPicked, touched);
    if (last) return last;
  }
  return topmost(rows.filter((row) => picked.has(row.itemId))) ?? topmost(rows);
}

/**
 * Where the Dashboard scrolls to so the held row is back where it was: by the
 * difference, within what it can scroll. A row that has gone (`now` null)
 * leaves the scroll as it is.
 */
export function scrolledToHold(measured: {
  wanted: number;
  now: number | null;
  scrollTop: number;
  maxScrollTop: number;
}): number {
  if (measured.now === null) return measured.scrollTop;
  return anchored({ ...measured, now: measured.now, opening: true }).scrollTop;
}
