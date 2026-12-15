import { describe, expect, it } from 'vitest';
import type { InternalNode } from '@xyflow/react';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardLine, HeldEnd, Whiteboards } from '@cockpit/shared/board';
import { boardDrawnAhead } from '../../../src/whiteboard/boardDrawn';
import { heldFrameOf } from '../../../src/whiteboard/BoardLinks';
import { endMoved, endsDrawn, endsKeptAfterDrag, inChangesOfAtMost, type HeldFrame } from '../../../src/whiteboard/heldEnds';
import type { Rect } from '../../../src/whiteboard/links';

/**
 * F1 for a free line's held ends ("Whiteboard lines: a free line drawn to a card's
 * dot is left behind when the card moves…", issue 2066): where a held end is drawn
 * from the frames the board measures, which dot it shows, what a drag and a grip
 * send, and how each change is drawn before the server answers. That the held ends
 * are kept for everyone is the API's (apps/api/tests/integration/http/whiteboard-held-ends.test.ts);
 * that a grip drags is the browser walk's (tests/e2e/whiteboard-held-ends.test.ts).
 */

const held = (on: string, side: HeldEnd['side'], inside: string | null = null): HeldEnd => ({ on, inside, side });
const aLine = (over: Partial<BoardLine> = {}): BoardLine => ({ id: 'line', panelId: 'board', x1: 0, y1: 0, x2: 500, y2: 0, label: 'Act two', start: null, end: null, ...over });
/** Two cards side by side, 200 wide and 100 high: Ferry on the left, Storm 300 to its right. */
const FERRY: Rect = { x: 0, y: 0, w: 200, h: 100 };
const STORM: Rect = { x: 500, y: 0, w: 200, h: 100 };
const frames =
  (rects: Record<string, Rect>, moving: string[] = [], drawnInside: Record<string, Rect> = {}) =>
  (end: HeldEnd): HeldFrame | null => {
    if (end.inside && drawnInside[end.inside]) return { rect: drawnInside[end.inside]!, inside: end.inside, moving: moving.includes(end.on) };
    const rect = rects[end.on];
    return rect ? { rect, inside: null, moving: moving.includes(end.on) } : null;
  };

describe('Whiteboard', () => {
  describe('a free line’s held end is drawn on its dot wherever its card or box is', () => {
    const line = aLine({ start: held('ferry', 'right'), end: held('storm', 'left'), x1: 200, y1: 50, x2: 500, y2: 50 });

    it.each([
      { situation: 'its card moved', rects: { ferry: FERRY, storm: { ...STORM, y: 300 } }, start: { x: 200, y: 50 }, end: { x: 500, y: 350 } },
      // A card in a box is measured where the box put it: the frame is all the drawing knows.
      { situation: 'the box holding its card moved', rects: { ferry: { ...FERRY, x: 40, y: 600 }, storm: STORM }, start: { x: 240, y: 650 }, end: { x: 500, y: 50 } },
      { situation: 'its card taken off the board', rects: { ferry: FERRY }, start: { x: 200, y: 50 }, end: { x: 500, y: 50 } },
      { situation: 'that card put back by Undo', rects: { ferry: FERRY, storm: { ...STORM, x: 800 } }, start: { x: 200, y: 50 }, end: { x: 800, y: 50 } },
    ])('$situation', ({ rects, start, end }) => {
      const drawn = endsDrawn(line, frames(rects));
      expect({ x: drawn.start.x, y: drawn.start.y }).toEqual(start);
      expect({ x: drawn.end.x, y: drawn.end.y }).toEqual(end);
    });

    it('is on its card’s own dot on that side once the card it was unfolded in is folded', () => {
      const toAnItem = aLine({ start: held('ferry', 'right'), end: held('storm', 'left', 'scene'), x2: 520, y2: 70 });
      const unfolded = endsDrawn(toAnItem, frames({ ferry: FERRY, storm: STORM }, [], { scene: { x: 510, y: 40, w: 180, h: 40 } }));
      expect(unfolded.end).toEqual({ x: 510, y: 60, dot: { nodeId: 'storm', inside: 'scene', side: 'left' } });
      const folded = endsDrawn(toAnItem, frames({ ferry: FERRY, storm: STORM }));
      expect(folded.end).toEqual({ x: 500, y: 50, dot: { nodeId: 'storm', inside: null, side: 'left' } });
    });

    it('is at its stored point when loose', () => {
      const drawn = endsDrawn(aLine({ x1: 10, y1: 20, x2: 30, y2: 400 }), frames({ ferry: FERRY }));
      expect(drawn).toEqual({ start: { x: 10, y: 20, dot: null }, end: { x: 30, y: 400, dot: null } });
    });

    it('is at its stored point, not at its card’s corner, while the board has yet to measure that card again', () => {
      const card = (id: string, x: number, measured: { width?: number; height?: number }) => ({ id, measured, internals: { positionAbsolute: { x, y: 0 } } }) as unknown as InternalNode;
      const nodes = new Map([card('ferry', 0, {}), card('storm', 600, { width: 200, height: 100 })].map((node) => [node.id, node]));
      const drawn = endsDrawn(line, (end) => heldFrameOf((id) => nodes.get(id), end, 1));
      expect(drawn.start).toEqual({ x: 200, y: 50, dot: null });
      expect(drawn.end).toEqual({ x: 600, y: 50, dot: { nodeId: 'storm', inside: null, side: 'left' } });
    });
  });

  describe('a held end shows its chosen dot, unless that would mislead', () => {
    it.each([
      { situation: 'its chosen dot faces the other end', line: aLine({ start: held('ferry', 'right'), end: held('storm', 'left') }), moving: [], sides: ['right', 'left'] },
      // Storm sits below Ferry while dragged: the ends move to the sides facing each other.
      { situation: 'its card being dragged', line: aLine({ start: held('ferry', 'right'), end: held('storm', 'left') }), moving: ['storm'], rects: { storm: { ...STORM, x: 0, y: 400 } }, sides: ['bottom', 'top'] },
      { situation: 'its chosen dot would run back across its own card', line: aLine({ start: held('ferry', 'left'), end: held('storm', 'left') }), moving: [], sides: ['right', 'left'] },
      { situation: 'both ends on two dots of one box', line: aLine({ start: held('ferry', 'left'), end: held('ferry', 'right') }), moving: [], sides: ['left', 'right'] },
      // Facing each other, both ends would be on one dot.
      { situation: 'both ends on two dots of one box being dragged', line: aLine({ start: held('ferry', 'left'), end: held('ferry', 'right') }), moving: ['ferry'], sides: ['left', 'right'] },
      { situation: 'the other end loose, below: the facing side judged against its point', line: aLine({ start: held('ferry', 'top'), x2: 100, y2: 600 }), moving: [], sides: ['bottom', null] },
    ])('$situation', ({ line, moving, rects, sides }) => {
      const drawn = endsDrawn(line, frames({ ferry: FERRY, storm: STORM, ...rects }, moving));
      expect([drawn.start.dot?.side ?? null, drawn.end.dot?.side ?? null]).toEqual(sides);
    });
  });

  describe('after a drag, the ends held to what moved keep the facing side, for everyone', () => {
    const below = { ...STORM, x: 0, y: 400 };
    const toStorm = (id: string) => aLine({ id, start: held('ferry', 'right'), end: held('storm', 'left'), x1: 200, y1: 50, x2: 500, y2: 50 });
    const movedOnly = (ids: string[]) => (end: HeldEnd) => ids.includes(end.on);

    it('names each line held to a card moved, with the sides and points it showed', () => {
      const lines = [toStorm('a'), toStorm('b'), toStorm('c'), aLine({ id: 'loose' })];
      const kept = endsKeptAfterDrag(lines, frames({ ferry: FERRY, storm: below }), movedOnly(['storm']));
      expect(kept.map((one) => one.lineId)).toEqual(['a', 'b', 'c']);
      expect(kept[0]).toEqual({ lineId: 'a', start: { side: 'bottom', x: 100, y: 100 }, end: { side: 'top', x: 100, y: 400 } });
    });

    it('names once a line held to two cards dragged together', () => {
      const kept = endsKeptAfterDrag([toStorm('a')], frames({ ferry: { ...FERRY, y: 900 }, storm: below }), movedOnly(['ferry', 'storm']));
      expect(kept).toHaveLength(1);
      expect(kept[0]!.start?.side).toBe('top');
      expect(kept[0]!.end?.side).toBe('bottom');
    });

    it('keeps both dots of a line between two dots of one box it moved', () => {
      const across = aLine({ id: 'across', start: held('ferry', 'left'), end: held('ferry', 'right'), x1: 0, y1: 50, x2: 200, y2: 50 });
      expect(endsKeptAfterDrag([across], frames({ ferry: { ...FERRY, y: 300 } }), movedOnly(['ferry']))).toEqual([
        { lineId: 'across', start: { side: 'left', x: 0, y: 350 }, end: { side: 'right', x: 200, y: 350 } },
      ]);
    });

    it('names nothing for a drag of what no line is held to', () => {
      // Storm stands elsewhere than the line last stored: only a drag of what it is held to saves that.
      expect(endsKeptAfterDrag([toStorm('a')], frames({ ferry: FERRY, storm: { ...STORM, x: 800 }, other: below }), movedOnly(['other']))).toEqual([]);
    });

    it('splits more than a hundred lines over several changes', () => {
      const lines = Array.from({ length: 230 }, (_, n) => toStorm(`line-${n}`));
      const kept = endsKeptAfterDrag(lines, frames({ ferry: FERRY, storm: below }), movedOnly(['storm']));
      expect(inChangesOfAtMost(kept).map((change) => change.length)).toEqual([100, 100, 30]);
    });
  });

  describe('a grip let go moves that end, held to the dot in reach or loose', () => {
    const was = { x: 500, y: 50, held: held('storm', 'left') };
    const otherEnd = { x: 200, y: 50 };

    it.each([
      { situation: 'on another dot', letGoAt: { x: 600.4, y: 99.6 }, onDot: { nodeId: 'storm', inside: null, side: 'bottom' as const }, grid: 20, sent: { x: 600, y: 100, held: held('storm', 'bottom') } },
      { situation: 'in open space with the grid on', letGoAt: { x: 713, y: 268 }, onDot: null, grid: 20, sent: { x: 720, y: 260, held: null } },
      { situation: 'within 12 px of the other end', letGoAt: { x: 206, y: 55 }, onDot: null, grid: null, sent: null },
      { situation: 'back on the dot it was held to', letGoAt: { x: 500, y: 50 }, onDot: { nodeId: 'storm', inside: null, side: 'left' as const }, grid: null, sent: null },
    ])('$situation', ({ letGoAt, onDot, grid, sent }) => {
      expect(endMoved({ was, letGoAt, onDot, otherEnd, grid })).toEqual(sent);
    });
  });

  describe('new and moved ends are drawn the moment they are made', () => {
    const envelope = { commandId: 'c', issuedAt: '2026-11-30T10:00:00.000Z', workspaceId: 'ws' };
    const aSnapshot = (lines: BoardLine[] = []) =>
      ({ workspace: { id: 'ws' }, whiteboards: { layouts: [], boxes: [], cards: [], lineKinds: [], links: [], lines } satisfies Whiteboards }) as unknown as WorkspaceSnapshot;

    it('draws a line drawn with held ends held', () => {
      const drawn = boardDrawnAhead(aSnapshot(), {
        name: 'draw_line',
        payload: { ...envelope, lineId: 'line', panelId: 'board', x1: 200, y1: 50, x2: 500, y2: 50, label: '', start: held('ferry', 'right'), end: null },
      });
      expect(drawn.whiteboards!.lines).toEqual([aLine({ label: '', x1: 200, y1: 50, x2: 500, y2: 50, start: held('ferry', 'right'), end: null })]);
    });

    it('draws an end moved by its grip at its new point and dot, the line keeping its label', () => {
      const drawn = boardDrawnAhead(aSnapshot([aLine({ end: held('storm', 'left') })]), {
        name: 'move_line_end',
        payload: { ...envelope, lineId: 'line', end: 'end', x: 720, y: 260, held: null },
      });
      expect(drawn.whiteboards!.lines).toEqual([aLine({ x2: 720, y2: 260, end: null })]);
    });

    it('draws the sides kept after a drag, on held ends only', () => {
      const drawn = boardDrawnAhead(aSnapshot([aLine({ start: held('ferry', 'right') })]), {
        name: 'hold_ends',
        payload: { ...envelope, panelId: 'board', lines: [{ lineId: 'line', start: { side: 'bottom', x: 100, y: 100 }, end: { side: 'top', x: 9, y: 9 } }] },
      });
      expect(drawn.whiteboards!.lines).toEqual([aLine({ start: held('ferry', 'bottom'), x1: 100, y1: 100 })]);
    });
  });
});
