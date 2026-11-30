import type { Side } from './links';

/**
 * How a line's ends meet the dots of a whiteboard ("Whiteboard lines: ends don't
 * snap to dots…", issue 2065), decided here and pure, for the reason `links.ts`
 * is: jsdom has no layout engine, so what a test can prove is the arithmetic
 * once the dots' places are given. Which dot is in reach is read from the page
 * by the board; what it does with it is here.
 */

/** How near, in screen pixels, a line's end has to come to a dot to snap onto it, whatever the zoom. */
export const SNAP_REACH = 24;

/** A dot: its card or box, the Item inside an unfolded card it belongs to (null for the card's or box's own), and its side. */
export interface Anchor {
  nodeId: string;
  inside: string | null;
  side: Side;
}

/** A dot in the page: where its centre is on screen. */
export interface Dot {
  anchor: Anchor;
  x: number;
  y: number;
}
export interface Point {
  x: number;
  y: number;
}

/** A dot's handle id: the side for a card's or box's own dot, `in:<itemId>:<side>` for an Item inside an unfolded card. */
export const handleIdOf = (inside: string | null, side: Side) => (inside === null ? side : `in:${inside}:${side}`);

/** The dot a handle is, or null for a handle that is no dot of the board. */
export function anchorOf(handle: { nodeId: string; id?: string | null } | null | undefined): Anchor | null {
  if (!handle?.id) return null;
  const inside = /^in:(.+):(top|right|bottom|left)$/.exec(handle.id);
  if (inside) return { nodeId: handle.nodeId, inside: inside[1]!, side: inside[2] as Side };
  if (!/^(top|right|bottom|left)$/.test(handle.id)) return null;
  return { nodeId: handle.nodeId, inside: null, side: handle.id as Side };
}

/** The nearest dot to a point within `reach` screen pixels, or none: of two in reach, the nearer. */
export function nearestDot<T extends Dot>(dots: readonly T[], at: Point, reach = SNAP_REACH): T | null {
  let best: T | null = null;
  let bestGap = reach;
  for (const dot of dots) {
    const gap = Math.hypot(dot.x - at.x, dot.y - at.y);
    if (gap >= bestGap) continue;
    bestGap = gap;
    best = dot;
  }
  return best;
}

/**
 * The point a line's end is sent as, in the board's units: exactly on the dot it snapped to, with no grid rounding, or
 * where it was let go, rounded to the grid when the grid is on.
 */
export function pointSent(onDot: Point | null, letGoAt: Point, grid: number | null): Point {
  if (onDot) return { x: Math.round(onDot.x), y: Math.round(onDot.y) };
  const snap = (v: number) => (grid ? Math.round(v / grid) * grid : Math.round(v));
  return { x: snap(letGoAt.x), y: snap(letGoAt.y) };
}

/** What a drag from a dot makes: a link between two Items, a free line, or nothing. */
export type Made = { make: 'link'; fromItemId: string; toItemId: string } | { make: 'line' } | { make: 'nothing' };

/**
 * What a drag from `from` makes, by where it was let go:
 * - `to`: the dot it snapped to, if any;
 * - `bodyItemId`: the Item of another card, or an Item inside another card, it was let go on away from any dot;
 * - `overOwnFrame`: it was let go on the card or box it began from.
 *
 * Item to Item (a card, or an Item inside an unfolded card) is a link; a box at either end, or an end in open space, is
 * a free line. A card's own dot and an Item it holds are never joined, nor a dot to another dot of the same card, box or Item.
 */
export function whatTheDragMakes(args: {
  from: Anchor;
  to: Anchor | null;
  bodyItemId: string | null;
  overOwnFrame: boolean;
  itemOf: (anchor: Anchor) => string | null;
}): Made {
  const { from, to, bodyItemId, overOwnFrame, itemOf } = args;
  if (to && to.nodeId === from.nodeId && (to.inside === null || from.inside === null || to.inside === from.inside)) return { make: 'nothing' };
  const fromItemId = itemOf(from);
  const toItemId = to ? itemOf(to) : bodyItemId;
  if (fromItemId && toItemId) return fromItemId === toItemId ? { make: 'nothing' } : { make: 'link', fromItemId, toItemId };
  // Let go on the frame it began from, with no dot there: a press that went nowhere.
  if (!to && overOwnFrame && !bodyItemId) return { make: 'nothing' };
  return { make: 'line' };
}
