import { NOTHING_PICKED, type Selection } from '../selection';

/**
 * What is selected on an opened whiteboard is the Dashboard's pick ("Whiteboard:
 * an Item picked on a Panel isn't marked on the whiteboard and opening or closing
 * the board drops the pick: keep it picked and focused across both", issue
 * 2025), not a second selection kept in step with it.
 *
 * - **Cards selected** pick their Items; boxes selected with them are no Item
 *   and change nothing.
 * - **Only boxes, or nothing, selected** ends the pick.
 * - **The cards selected being exactly those the pick already selects** is no
 *   change, so the pick keeps the Items that have no card on this board.
 * - **A card added to the cards the pick selected** (Ctrl-click, Shift-click, or
 *   a rectangle that still takes in every one of them) adds its Item and keeps
 *   the picked Items with no card here. **Any other change** (a plain click on
 *   another card, a rectangle that leaves one of them out) replaces the pick.
 * - **The last picked Item is the one newly added**, since the cards come in
 *   board order and not in the order they were picked; with none added, the one
 *   a Shift-click reaches back from while it is still selected, else the last.
 *
 * `selectedItemIds` are the Items of the selected cards in board order, and
 * `drawnItemIds` the Items this board has a card of.
 */
export function afterSelectingOnTheBoard(was: Selection, selectedItemIds: readonly string[], drawnItemIds: ReadonlySet<string>): Selection {
  const selected = new Set(selectedItemIds);
  const selectedByThePick = [...was.picked].filter((id) => drawnItemIds.has(id));
  if (selected.size === selectedByThePick.length && selectedByThePick.every((id) => selected.has(id))) return was;
  if (selected.size === 0) return NOTHING_PICKED;
  const added = [...selected].filter((id) => !was.picked.has(id));
  // An addition: every card the pick selected is still selected, and there was one.
  const addition = selectedByThePick.length > 0 && selectedByThePick.every((id) => selected.has(id));
  const kept = addition ? [...was.picked] : [...was.picked].filter((id) => selected.has(id));
  const reachingFrom = added.at(-1) ?? (was.reachingFrom !== null && selected.has(was.reachingFrom) ? was.reachingFrom : [...selected].at(-1)!);
  return { picked: new Set([...kept, ...added]), reachingFrom };
}

/**
 * The lines on a whiteboard that are selected beside its cards and boxes ("Whiteboard
 * lines: a click on an arrow or free line opens its menu instead of selecting it", issue
 * 2057): arrows (links) by link id, free lines by line id. A line is no Item, so it adds
 * nothing to the Dashboard's pick: `afterSelectingOnTheBoard` reads only the cards, and
 * lines alone selected leave it with none, which ends the pick as boxes alone do.
 */
export interface LinesSelected {
  links: ReadonlySet<string>;
  lines: ReadonlySet<string>;
}

export const NO_LINES: LinesSelected = { links: new Set(), lines: new Set() };

export type LineRef = { kind: 'link' | 'line'; id: string };

export const linesCount = (selected: LinesSelected): number => selected.links.size + selected.lines.size;

/** A click on a line: it alone, or with `additive` (Shift, Ctrl or Cmd held) toggled in the selection it is in. */
export function afterClickingALine(was: LinesSelected, ref: LineRef, additive: boolean): LinesSelected {
  if (!additive) return ref.kind === 'link' ? { links: new Set([ref.id]), lines: new Set() } : { links: new Set(), lines: new Set([ref.id]) };
  const toggled = (from: ReadonlySet<string>) => {
    const next = new Set(from);
    if (!next.delete(ref.id)) next.add(ref.id);
    return next;
  };
  return ref.kind === 'link' ? { links: toggled(was.links), lines: was.lines } : { links: was.links, lines: toggled(was.lines) };
}

/** What is selected of the lines the board still draws: one removed meanwhile, here or elsewhere, is let go of. */
export function stillDrawn(selected: LinesSelected, linkIds: ReadonlySet<string>, lineIds: ReadonlySet<string>): LinesSelected {
  const links = [...selected.links].filter((id) => linkIds.has(id));
  const lines = [...selected.lines].filter((id) => lineIds.has(id));
  return links.length === selected.links.size && lines.length === selected.lines.size ? selected : { links: new Set(links), lines: new Set(lines) };
}

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether the straight segment from `a` to `b` touches the box, an end inside it counting (the rectangle's Partial mode, as for cards). */
export function segmentTouches(a: Point, b: Point, box: Box): boolean {
  // Liang-Barsky: the part of the segment inside the box, if any.
  let from = 0;
  let to = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clips: [number, number][] = [
    [-dx, a.x - box.left],
    [dx, box.right - a.x],
    [-dy, a.y - box.top],
    [dy, box.bottom - a.y],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) from = Math.max(from, r);
    else to = Math.min(to, r);
    if (from > to) return false;
  }
  return true;
}

/** The lines a drag rectangle takes in: every one with any part of it inside. */
export function linesInside(box: Box, segments: readonly (LineRef & { a: Point; b: Point })[]): LinesSelected {
  const links = new Set<string>();
  const lines = new Set<string>();
  for (const segment of segments) if (segmentTouches(segment.a, segment.b, box)) (segment.kind === 'link' ? links : lines).add(segment.id);
  return { links, lines };
}

/** The lines of both: what a rectangle drawn with a modifier held adds to the lines already selected. */
export function withLines(was: LinesSelected, added: LinesSelected): LinesSelected {
  return { links: new Set([...was.links, ...added.links]), lines: new Set([...was.lines, ...added.lines]) };
}
