import { BOX_HEAD, CARD_H, MIN_BOX } from './layout';

/**
 * What a box holds and how that limits it ("Whiteboard: a card dropped over a box's edge…", issue 2295), decided here and pure,
 * for the reason `layout.ts` is: jsdom has no layout engine, so what a test can prove is the arithmetic once the frames are
 * given. The board measures each card; the landing point, the frame a box grows to and the smallest a box may be drawn are here.
 */

/** The space kept between a box's border and what it holds, on the left, right and bottom (the header is `BOX_HEAD` on top). */
export const BOX_PAD = 8;

/** What a card let go from a row in the column measures before it is drawn: every folded card is one height ("Whiteboard cards: draw every card one height…", issue 2301). */
export const ROW_CARD_H = CARD_H;

export interface Size {
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}
/** A frame relative to the top left corner of the box it sits in. */
export interface Frame extends Point, Size {}

/**
 * Where a card or box of `thing`'s size let go at `at` (relative to the box) lands fully inside a box of `box`'s size, and the
 * size the box grows to where it is too small to hold it (null where it is big enough). Never moved above the header or left of the padding.
 */
export function slideInside(box: Size, thing: Size, at: Point): { at: Point; grow: Size | null } {
  const w = Math.max(box.w, Math.ceil(thing.w + 2 * BOX_PAD));
  const h = Math.max(box.h, Math.ceil(thing.h + BOX_HEAD + BOX_PAD));
  const x = Math.round(Math.min(Math.max(at.x, BOX_PAD), Math.floor(w - BOX_PAD - thing.w)));
  const y = Math.round(Math.min(Math.max(at.y, BOX_HEAD), Math.floor(h - BOX_PAD - thing.h)));
  return { at: { x, y }, grow: w > box.w || h > box.h ? { w, h } : null };
}

/**
 * `slideInside` for things let go together in one box: the group's bounding frame slides and the box grows to hold all of it, so
 * the offsets between them are kept and none lands on another. Returns the shift each takes, and the size the box grows to (null where it is big enough).
 */
export function slideGroup(box: Size, things: readonly Frame[]): { shift: Point; grow: Size | null } {
  if (things.length === 0) return { shift: { x: 0, y: 0 }, grow: null };
  const left = Math.min(...things.map((one) => one.x));
  const top = Math.min(...things.map((one) => one.y));
  const right = Math.max(...things.map((one) => one.x + one.w));
  const bottom = Math.max(...things.map((one) => one.y + one.h));
  const fit = slideInside(box, { w: right - left, h: bottom - top }, { x: left, y: top });
  return { shift: { x: fit.at.x - left, y: fit.at.y - top }, grow: fit.grow };
}

/**
 * The smallest a box may be drawn while it is resized: what it holds plus the padding, measured from its top left corner, which
 * the contents keep their distance from whichever edge moves. Where something already hangs out it is never more than the box is
 * now on that side, so nothing jumps; an empty box keeps `MIN_BOX`.
 */
export function smallestBox(box: Size, holds: readonly Frame[]): Size {
  let right = 0;
  let bottom = 0;
  for (const one of holds) {
    right = Math.max(right, one.x + one.w);
    bottom = Math.max(bottom, one.y + one.h);
  }
  const need = holds.length === 0 ? { w: 0, h: 0 } : { w: Math.ceil(right + BOX_PAD), h: Math.ceil(bottom + BOX_PAD) };
  return { w: Math.max(MIN_BOX.w, Math.min(need.w, box.w)), h: Math.max(MIN_BOX.h, Math.min(need.h, box.h)) };
}

/**
 * The changes a resize makes to the board drawn, as the library hands them over: the box's own, and a position for each box or
 * card it directly holds that would hold it still on screen when its left or top edge moves. The latter are left out, so what a
 * box holds keeps its distance from the edges and moves with them, which is what the store keeps.
 */
export function withoutHoldStill<T extends { type: string }>(changes: readonly T[], parentOf: (id: string) => string | undefined): T[] {
  const idOf = (change: T) => (change as { id?: string }).id;
  const resizing = new Set(changes.flatMap((change) => (change.type === 'dimensions' && (change as { resizing?: boolean }).resizing === true ? [idOf(change)!] : [])));
  if (resizing.size === 0) return [...changes];
  return changes.filter((change) => {
    const id = idOf(change);
    if (change.type !== 'position' || id === undefined) return true;
    const parent = parentOf(id);
    return parent === undefined || !resizing.has(parent);
  });
}
