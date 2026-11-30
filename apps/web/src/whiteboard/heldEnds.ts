import { HELD_LINES_AT_ONCE, type BoardLine, type HeldEnd } from '@cockpit/shared/board';
import type { Rect, Side } from './links';
import { pointSent, type Anchor, type Point } from './snapping';

/**
 * Where a free line's held ends are drawn ("Whiteboard lines: a free line drawn to
 * a card's dot is left behind when the card moves…", issue 2066), decided here and
 * pure, for the reason `links.ts` is: jsdom has no layout engine, so what a test
 * can prove is the arithmetic once the frames are given. The board measures each
 * frame; which dot an end shows is decided here each time it draws, and only the
 * one chosen is stored.
 */

/** Which end of a free line: where it was drawn from, or to. */
export type LineEnd = 'start' | 'end';

/** The middle of one side of a frame, where its dot is. */
export function sideAt(rect: Rect, side: Side): Point {
  const x = side === 'left' ? rect.x : side === 'right' ? rect.x + rect.w : rect.x + rect.w / 2;
  const y = side === 'top' ? rect.y : side === 'bottom' ? rect.y + rect.h : rect.y + rect.h / 2;
  return { x, y };
}

/** The side of a frame facing a point: across when the point is further across than down, for the frame's size. */
export function sideToward(rect: Rect, point: Point): Side {
  const dx = (point.x - (rect.x + rect.w / 2)) / Math.max(1, rect.w / 2);
  const dy = (point.y - (rect.y + rect.h / 2)) / Math.max(1, rect.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'bottom' : 'top';
}

/** Whether a line leaving this side's dot toward `other` would run back across its own frame. */
export function runsInto(rect: Rect, side: Side, other: Point): boolean {
  if (side === 'left') return other.x > rect.x;
  if (side === 'right') return other.x < rect.x + rect.w;
  if (side === 'top') return other.y > rect.y;
  return other.y < rect.y + rect.h;
}

/** The dot a held end keeps, unless the line would run back across its own frame from it: then the side facing the other end. */
export function keptSide(rect: Rect, side: Side, other: Point): Side {
  return runsInto(rect, side, other) ? sideToward(rect, other) : side;
}

/**
 * What the board measures of the card, box or Item a held end names: its frame,
 * the Item inside an unfolded card whose frame it is (null where that Item is not
 * drawn, so the end is on its card's own dot), and whether it is being dragged.
 */
export interface HeldFrame {
  rect: Rect;
  inside: string | null;
  moving: boolean;
}

/** One end as drawn: where it is, and the dot it is on, or null for an end drawn at its stored point. */
export interface DrawnEnd extends Point {
  dot: Anchor | null;
}

/**
 * Where a free line's two ends are drawn. A loose end, or one held to something
 * no longer on the board, is at its stored point. A held end is on its chosen dot;
 * while either end's card or box is dragged, each held end is on the side facing
 * the other end instead; and a chosen dot from which the line would run back
 * across its own frame gives way to the facing one. A line between two dots of
 * one card, box or Item crosses it on purpose, so both keep their dots, moving or not.
 */
export function endsDrawn(line: BoardLine, frameOf: (held: HeldEnd) => HeldFrame | null): { start: DrawnEnd; end: DrawnEnd } {
  const startHeld = line.start ?? null;
  const endHeld = line.end ?? null;
  const s = startHeld ? frameOf(startHeld) : null;
  const e = endHeld ? frameOf(endHeld) : null;
  const moving = Boolean(s?.moving || e?.moving);
  const centre = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
  const startPoint = { x: line.x1, y: line.y1 };
  const endPoint = { x: line.x2, y: line.y2 };
  // Two ends on one frame keep their own dots even while it moves: facing each other, both would be on one dot.
  const sameFrame = Boolean(s && e && startHeld!.on === endHeld!.on && s.inside === e.inside);
  const facing = moving && !sameFrame;
  const startChosen = s && startHeld ? (facing ? sideToward(s.rect, e ? centre(e.rect) : endPoint) : startHeld.side) : null;
  const endChosen = e && endHeld ? (facing ? sideToward(e.rect, s ? centre(s.rect) : startPoint) : endHeld.side) : null;
  // Where each end is before the check below: its chosen dot, or the point it is drawn at.
  const startAt = s && startChosen ? sideAt(s.rect, startChosen) : startPoint;
  const endAt = e && endChosen ? sideAt(e.rect, endChosen) : endPoint;
  const drawn = (held: HeldEnd | null, frame: HeldFrame | null, chosen: Side | null, other: Point, stored: Point): DrawnEnd => {
    if (!held || !frame || !chosen) return { ...stored, dot: null };
    const side = sameFrame ? chosen : keptSide(frame.rect, chosen, other);
    return { ...sideAt(frame.rect, side), dot: { nodeId: held.on, inside: frame.inside, side } };
  };
  return { start: drawn(startHeld, s, startChosen, endAt, startPoint), end: drawn(endHeld, e, endChosen, startAt, endPoint) };
}

/** One line's ends as *hold ends* keeps them: the side each shows, and its point there, rounded. */
export interface EndsKept {
  lineId: string;
  start?: { side: Side; x: number; y: number };
  end?: { side: Side; x: number; y: number };
}

/**
 * Once a drag is let go, each free line with an end held to what it moved (`moved`
 * says whether a card or box moved, itself or inside a box that did) keeps the
 * sides its held ends showed while it moved, facing the other end (or their own,
 * for a line between two dots of one card, box or Item), and the points
 * there: those of its held ends whose side or point changed. A line whose ends
 * changed in neither is not named.
 */
export function endsKeptAfterDrag(lines: readonly BoardLine[], frameOf: (held: HeldEnd) => HeldFrame | null, moved: (held: HeldEnd) => boolean): EndsKept[] {
  return lines.flatMap((line) => {
    const touched = [line.start, line.end].some((held) => held && moved(held));
    if (!touched) return [];
    // As the drag had it: what moved is moving, so each held end is on the side facing the other.
    const ends = endsDrawn(line, (held) => {
      const frame = frameOf(held);
      return frame && { ...frame, moving: frame.moving || moved(held) };
    });
    const kept: EndsKept = { lineId: line.id };
    const keep = (which: LineEnd, held: HeldEnd | null | undefined, drawn: DrawnEnd, stored: Point) => {
      if (!held || !drawn.dot) return;
      const at = { x: Math.round(drawn.x), y: Math.round(drawn.y) };
      if (drawn.dot.side === held.side && at.x === stored.x && at.y === stored.y) return;
      kept[which] = { side: drawn.dot.side, ...at };
    };
    keep('start', line.start, ends.start, { x: line.x1, y: line.y1 });
    keep('end', line.end, ends.end, { x: line.x2, y: line.y2 });
    return kept.start || kept.end ? [kept] : [];
  });
}

/** Those lines in changes of at most `HELD_LINES_AT_ONCE` each, in order. */
export function inChangesOfAtMost<T>(lines: readonly T[], most = HELD_LINES_AT_ONCE): T[][] {
  const changes: T[][] = [];
  for (let from = 0; from < lines.length; from += most) changes.push(lines.slice(from, from + most));
  return changes;
}

/**
 * Where a free line's end lands when its grip is let go, as *move line end* sends
 * it: on the dot in reach, exactly, and held to it; else where it was let go, on the
 * grid when the grid is on, and loose. Nothing, where it would land within 12
 * board units of the other end, or exactly where it was.
 */
export function endMoved(args: {
  was: { x: number; y: number; held: HeldEnd | null };
  letGoAt: Point;
  onDot: Anchor | null;
  otherEnd: Point;
  grid: number | null;
}): { x: number; y: number; held: HeldEnd | null } | null {
  const { was, letGoAt, onDot, otherEnd, grid } = args;
  const to = pointSent(onDot ? letGoAt : null, letGoAt, grid);
  if (Math.hypot(to.x - Math.round(otherEnd.x), to.y - Math.round(otherEnd.y)) < 12) return null;
  const held = onDot ? heldEndOf(onDot) : null;
  if (to.x === was.x && to.y === was.y && sameHeld(held, was.held)) return null;
  return { ...to, held };
}

/** A dot as a change names the end held to it. */
export const heldEndOf = (anchor: Anchor): HeldEnd => ({ on: anchor.nodeId, inside: anchor.inside, side: anchor.side });

/** Whether two held ends name the same dot. */
export const sameHeld = (a: HeldEnd | null | undefined, b: HeldEnd | null | undefined): boolean =>
  (a ?? null) === (b ?? null) || (!!a && !!b && a.on === b.on && a.inside === b.inside && a.side === b.side);
