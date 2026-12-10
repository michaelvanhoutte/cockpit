import type { BoardBox, BoardCard, BoardLine } from './board.js';
import type { PanelCardSize } from './panel.js';

/**
 * Where a card filed onto a whiteboard with no point lands ("Whiteboard Panels: File…, Capture and connected apps can't file
 * onto a whiteboard", issue 2283): **just right of everything on the board, top-aligned with its topmost content, and each next
 * one directly under the last**, so it sits clear of what is there and
 * *Fit in window* shows it. A pure function of the board's rows, so the
 * store places a card by it and the device draws the same card ahead of the answer; the store's point wins on the next read.
 *
 * Card heights are not stored: every folded card is drawn its board's width (`cardWidthFor`, "Whiteboard cards: long titles are
 * cut off at a fixed 220 px…", issue 2302) and exactly `CARD_HEIGHT` tall ("Whiteboard cards: every card is one height", issue
 * 2301), so the card placed and the card drawn agree. An unfolded parent is taller, by whole
 * grid steps, and can overlap the one placed under it, never one placed to its right.
 */

/** A card's width on a board of each card size; the whiteboard draws every card its board's width (a thumbnail adds its own). */
export const CARD_WIDTHS: Readonly<Record<PanelCardSize, number>> = { standard: 220, wide: 340 };
/** A card's width on a *Standard* board, which every board is until it is set Wide. */
export const CARD_WIDTH = CARD_WIDTHS.standard;

/** How wide a board's cards are drawn, from its Panel's card size: null, absent or a size this release cannot read is Standard. */
export function cardWidthFor(size: PanelCardSize | null | undefined): number {
  return size === 'wide' ? CARD_WIDTHS.wide : CARD_WIDTHS.standard;
}
/**
 * How tall every folded card is drawn: room for two title lines, a *Next* line and the status line whether it has them or not,
 * a whole number of the whiteboard's 20 point grid steps so cards snapped to the grid line up.
 */
export const CARD_HEIGHT = 100;
/** The space left between the content and the first card placed beside it. */
export const PLACED_GAP_X = 40;
/** The space left between one card placed by the rule and the next under it. */
export const PLACED_GAP_Y = 20;

/** What the rule reads of a whiteboard Panel: its live cards, boxes and free lines. */
export interface BoardRows {
  cards: readonly Pick<BoardCard, 'boxId' | 'x' | 'y'>[];
  boxes: readonly Pick<BoardBox, 'id' | 'parentBoxId' | 'x' | 'y' | 'w' | 'h'>[];
  lines: readonly Pick<BoardLine, 'x1' | 'y1' | 'x2' | 'y2'>[];
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Closer than this is the same place, so a float's rounding never splits a column. */
const SAME = 0.5;

/** A box's top left corner on the board itself, adding up the boxes it sits in. */
function originOf(boxes: ReadonlyMap<string, BoardRows['boxes'][number]>, boxId: string | null): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (let at = boxId === null ? undefined : boxes.get(boxId), steps = 0; at && steps <= boxes.size; steps += 1) {
    x += at.x;
    y += at.y;
    at = at.parentBoxId === null ? undefined : boxes.get(at.parentBoxId);
  }
  return { x, y };
}

/** Where the next card goes, on the board's own coordinates and on open space, every card being `cardWidth` wide. */
export function nextCardPlace(board: BoardRows, cardWidth: number = CARD_WIDTH): { x: number; y: number } {
  const boxes = new Map(board.boxes.map((box) => [box.id, box]));
  const content: Rect[] = [];
  for (const box of board.boxes) content.push({ ...originOf(boxes, box.id), w: box.w, h: box.h });
  const onOpenSpace: Rect[] = [];
  for (const card of board.cards) {
    // A card in a box that is not on the board is drawn on open space, as the board draws it.
    const origin = card.boxId !== null && boxes.has(card.boxId) ? originOf(boxes, card.boxId) : { x: 0, y: 0 };
    const rect = { x: origin.x + card.x, y: origin.y + card.y, w: cardWidth, h: CARD_HEIGHT };
    content.push(rect);
    if (card.boxId === null || !boxes.has(card.boxId)) onOpenSpace.push(rect);
  }
  // A free line is its two ends: what it crosses on the way is not content a card would hide.
  for (const line of board.lines) {
    content.push({ x: line.x1, y: line.y1, w: 0, h: 0 }, { x: line.x2, y: line.y2, w: 0, h: 0 });
  }
  if (content.length === 0) return { x: 0, y: 0 };

  const right = Math.max(...content.map((rect) => rect.x + rect.w));
  const top = Math.min(...content.map((rect) => rect.y));

  // The column the rule filled last: the rightmost card on open space that sits a gap right of everything to its left, which is
  // where the rule puts the first card of a column. Cards moved by hand after it do not move it, since they sit nowhere in particular.
  const column = [...onOpenSpace]
    .sort((a, b) => b.x - a.x)
    .find((card) => {
      const left = content.filter((rect) => rect.x < card.x - SAME);
      // On an empty board the first card is at the origin, so the column is the one at the origin with nothing right of it.
      if (left.length === 0) return Math.abs(card.x) < SAME && content.every((rect) => rect.x + rect.w <= card.x + cardWidth + SAME);
      return Math.abs(card.x - PLACED_GAP_X - Math.max(...left.map((rect) => rect.x + rect.w))) < SAME;
    });
  if (!column) return { x: right + PLACED_GAP_X, y: top };

  // Under whatever reaches into the column, so the stack grows downwards, clear of what reaches into the column.
  const reaching = content.filter((rect) => rect.x < column.x + cardWidth && rect.x + rect.w >= column.x);
  return { x: column.x, y: Math.max(...reaching.map((rect) => rect.y + rect.h)) + PLACED_GAP_Y };
}

/** Where a card or box put in a box with no point starts: the box's left padding, and under its header, each a whole number of the 20 point grid steps so a stacked card lines up with snapped ones. */
export const BOX_PADDING_X = 20;
export const BOX_PADDING_TOP = 40;
/** The space a box keeps under its lowest content. */
export const BOX_PADDING_BOTTOM = 20;

/** A box's frame, as a resize writes it. */
export interface BoxFrame {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a card or box of size `size` goes when it is put in box `boxId` with no point ("Whiteboard Panels over MCP", issue
 * 2299): **under the box's last card or box, at the gap the rule uses between placed cards, or at its top left inside the padding
 * where it holds none**, in the box's own coordinates. `grown` lists the boxes that must be resized to hold it, the box first and
 * then each box it sits in that no longer fits it, so a stack never pokes out of its frame. A pure function of the board's rows, so the
 * caller keeps what it has already placed in the rows it passes next. Null where the board has no such box.
 */
export function stackInBox(
  board: Pick<BoardRows, 'cards' | 'boxes'>,
  boxId: string,
  size: { w: number; h: number },
): { x: number; y: number; grown: BoxFrame[] } | null {
  const boxes = new Map(board.boxes.map((box) => [box.id, box]));
  const target = boxes.get(boxId);
  if (!target) return null;
  const inside: { x: number; y: number; bottom: number }[] = [
    ...board.cards.filter((card) => card.boxId === boxId).map((card) => ({ x: card.x, y: card.y, bottom: card.y + CARD_HEIGHT })),
    ...board.boxes.filter((box) => box.parentBoxId === boxId).map((box) => ({ x: box.x, y: box.y, bottom: box.y + box.h })),
  ];
  let x = BOX_PADDING_X;
  let y = BOX_PADDING_TOP;
  if (inside.length > 0) {
    const lowest = inside.reduce((last, one) => (one.bottom > last.bottom + SAME ? one : last));
    x = lowest.x;
    y = lowest.bottom + PLACED_GAP_Y;
  }

  const grown: BoxFrame[] = [];
  // What must fit in the box being looked at, in that box's own coordinates.
  let needW = x + size.w + BOX_PADDING_X;
  let needH = y + size.h + BOX_PADDING_BOTTOM;
  for (let at: (typeof target) | undefined = target, steps = 0; at && steps <= boxes.size; steps += 1) {
    const w = Math.max(at.w, needW);
    const h = Math.max(at.h, needH);
    if (w <= at.w && h <= at.h) break;
    grown.push({ id: at.id, x: at.x, y: at.y, w, h });
    // The box that grew must in turn fit where it sits.
    needW = at.x + w + BOX_PADDING_X;
    needH = at.y + h + BOX_PADDING_BOTTOM;
    at = at.parentBoxId === null ? undefined : boxes.get(at.parentBoxId);
  }
  return { x, y, grown };
}

/**
 * The id of the card a filing with no card of its own writes onto a board: made from the filing's command and the board, so the
 * store and the device name the same row and a resend finds it made. Shaped as a UUID, as every card id is.
 */
export function cardIdFor(commandId: string, boardId: string): string {
  const source = `${commandId}:${boardId}`;
  // Four 32-bit mixes of the text, each seeded apart (cyrb128).
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < source.length; i += 1) {
    const k = source.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
  // Version 8 (custom) and the RFC variant, which is what a UUID check reads.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
