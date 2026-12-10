import { CARD_HEIGHT, CARD_WIDTH, PLACED_GAP_Y, type WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardBox, BoardCard, BoardLine } from '@cockpit/shared/board';
import type { LinkSides } from './heldEnds';

/**
 * Where a whiteboard Panel draws its boxes and cards ("Brainstorming: give
 * every Dashboard a whiteboard of its own", issue 1829; issue 1917), worked out from
 * the Workspace's read alone. A card or box inside a box is placed relative to
 * that box's top left corner, as the board library nests them too.
 */

export const CARD_W = CARD_WIDTH;
/** Every folded card's height, which an unfolded parent adds whole grid steps to (issue 2301). */
export const CARD_H = CARD_HEIGHT;
/** A card's thumbnail, a square, and the gap between it and the card's text (issue 1864). */
export const THUMB = 48;
export const THUMB_GAP = 8;
export const BOX_HEAD = 40;
export const GRID = 20;
/** The smallest box Draw box makes, so a stray click draws none and a drag a usable one. */
export const MIN_BOX = { w: 160, h: 100 };

export interface Board {
  boxes: BoardBox[];
  cards: BoardCard[];
  /** Its free lines ("Brainstorming: the whiteboard can't show how Items connect", issue 1831). */
  lines: BoardLine[];
  /** The sides its links are held to, by link ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067); a link not named is drawn facing. */
  linkSides: ReadonlyMap<string, LinkSides>;
}

/** One whiteboard Panel's boxes, parents before what they hold, its cards, its free lines and its links' sides. A box naming a parent not on the board sits on open space. */
export function boardOf(snapshot: WorkspaceSnapshot | undefined, panelId: string): Board {
  const all = snapshot?.whiteboards;
  const boxes = (all?.boxes ?? []).filter((box) => box.panelId === panelId);
  const ids = new Set(boxes.map((box) => box.id));
  const placed = boxes.map((box) => (box.parentBoxId && !ids.has(box.parentBoxId) ? { ...box, parentBoxId: null } : box));
  const depth = (box: BoardBox) => {
    let d = 0;
    for (let at = box.parentBoxId; at && d < placed.length; d += 1) at = placed.find((one) => one.id === at)?.parentBoxId ?? null;
    return d;
  };
  const cards = (all?.cards ?? [])
    .filter((card) => card.panelId === panelId)
    .map((card) => (card.boxId && !ids.has(card.boxId) ? { ...card, boxId: null } : card));
  const lines = (all?.lines ?? []).filter((line) => line.panelId === panelId);
  const linkSides = new Map((all?.linkEnds ?? []).filter((one) => one.panelId === panelId).map((one) => [one.linkId, { from: one.from, to: one.to }]));
  return { boxes: [...placed].sort((a, b) => depth(a) - depth(b)), cards, lines, linkSides };
}

/** A rectangle on the board itself. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What a whiteboard Panel's picture is fitted to ("Whiteboard Panels: the whiteboard is a pane every Dashboard carries…", issue 1917):
 * the cards and boxes drawn (`drawn`, null where there are none) and every free line's two ends,
 * at least a point wide. Null for a board with nothing on it.
 */
export function pictureBounds(drawn: Rect | null, lines: readonly BoardLine[]): Rect | null {
  let [left, top, right, bottom] = drawn ? [drawn.x, drawn.y, drawn.x + drawn.width, drawn.y + drawn.height] : [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    left = Math.min(left, line.x1, line.x2);
    top = Math.min(top, line.y1, line.y2);
    right = Math.max(right, line.x1, line.x2);
    bottom = Math.max(bottom, line.y1, line.y2);
  }
  if (left === Infinity) return null;
  return { x: left, y: top, width: Math.max(right - left, 1), height: Math.max(bottom - top, 1) };
}

/** A box's top left corner on the board itself, adding up the boxes it sits in. */
export function originOf(boxes: readonly BoardBox[], boxId: string | null): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (let at = boxes.find((box) => box.id === boxId), steps = 0; at && steps <= boxes.length; steps += 1) {
    x += at.x;
    y += at.y;
    const parent = at.parentBoxId;
    at = parent ? boxes.find((box) => box.id === parent) : undefined;
  }
  return { x, y };
}

/** The box and every box inside it, to any depth. */
export function boxesWithin(boxes: readonly BoardBox[], boxId: string): Set<string> {
  const within = new Set([boxId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const box of boxes) {
      if (box.parentBoxId && within.has(box.parentBoxId) && !within.has(box.id)) {
        within.add(box.id);
        grew = true;
      }
    }
  }
  return within;
}

/** Whether something in this box is hidden by it or a box around it being collapsed. */
export function hiddenByCollapse(boxes: readonly BoardBox[], boxId: string | null): boolean {
  for (let at = boxes.find((box) => box.id === boxId), steps = 0; at && steps <= boxes.length; steps += 1) {
    if (at.collapsed) return true;
    const parent = at.parentBoxId;
    at = parent ? boxes.find((box) => box.id === parent) : undefined;
  }
  return false;
}

/**
 * The innermost box a point on the board falls in, leaving out `skip` (a box
 * being moved and what it holds) and anything a collapsed box hides; a
 * collapsed box is only its header.
 */
export function boxAt(boxes: readonly BoardBox[], point: { x: number; y: number }, skip: ReadonlySet<string> = new Set()): BoardBox | null {
  let found: BoardBox | null = null;
  let deepest = -1;
  for (const box of boxes) {
    if (skip.has(box.id) || hiddenByCollapse(boxes, box.parentBoxId)) continue;
    const at = originOf(boxes, box.id);
    const h = box.collapsed ? BOX_HEAD : box.h;
    if (point.x < at.x || point.y < at.y || point.x > at.x + box.w || point.y > at.y + h) continue;
    let depth = 0;
    for (let up = box.parentBoxId; up; up = boxes.find((one) => one.id === up)?.parentBoxId ?? null) depth += 1;
    if (depth > deepest) {
      found = box;
      deepest = depth;
    }
  }
  return found;
}

/** How far in from a dragged card's or box's top left corner its point is read, for the box it lands in. */
export const GRAB = 12;

/**
 * The box a card or box dragged to `topLeft` lands in, leaving out `skip`: what the drop files it in and what the drag outlines,
 * so the outline always names the box it will join ("Whiteboard: a card dropped over a box's edge…", issue 2295).
 */
export function boxUnder(boxes: readonly BoardBox[], topLeft: { x: number; y: number }, skip: ReadonlySet<string> = new Set()): BoardBox | null {
  return boxAt(boxes, { x: topLeft.x + GRAB, y: topLeft.y + GRAB }, skip);
}

/** A point on the board, relative to the box it lands in (none: the board's own origin), kept below a box's header. */
export function relativeTo(boxes: readonly BoardBox[], box: BoardBox | null, point: { x: number; y: number }): { x: number; y: number } {
  if (!box) return { x: Math.round(point.x), y: Math.round(point.y) };
  const at = originOf(boxes, box.id);
  return { x: Math.round(Math.max(8, point.x - at.x)), y: Math.round(Math.max(BOX_HEAD, point.y - at.y)) };
}

/**
 * Where the `n`th of several rows dropped together at `point` lands, relative to `box`: the first centred on the pointer and
 * kept below a box's header, each next a folded card's height and the placement gap under the one before, so folded cards
 * dropped together never cover each other.
 */
export function droppedAt(
  boxes: readonly BoardBox[],
  box: BoardBox | null,
  point: { x: number; y: number },
  cardWidth: number,
  n: number,
): { x: number; y: number } {
  const first = relativeTo(boxes, box, { x: point.x - cardWidth / 2, y: point.y - 20 });
  return { x: first.x, y: first.y + n * (CARD_H + PLACED_GAP_Y) };
}
