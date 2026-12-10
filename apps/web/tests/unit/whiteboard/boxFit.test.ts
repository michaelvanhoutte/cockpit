import { describe, expect, it } from 'vitest';
import type { BoardBox, BoardCard } from '@cockpit/shared/board';
import { BOX_PAD, ROW_CARD_H, slideGroup, slideInside, smallestBox, withoutHoldStill } from '../../../src/whiteboard/boxFit';
import { BOX_HEAD, MIN_BOX, boxUnder } from '../../../src/whiteboard/layout';

/**
 * F1 for what a box holds ("Whiteboard: a card dropped over a box's edge…", issue 2295): the box a drag outlines and a drop files
 * in, where a drop lands inside it, the frame a box grows to, the order of the commands and their one Undo, and the smallest a
 * box may be resized to. The outline, the preview during a resize and the edge stopping in the page are the walk's
 * (tests/e2e/whiteboard-contents.test.ts).
 */
const aBox = (over: Partial<BoardBox>): BoardBox => ({ id: 'box', panelId: 'board', parentBoxId: null, label: '', colour: null, x: 0, y: 0, w: 400, h: 300, collapsed: false, ...over });
const aCard = (over: Partial<BoardCard>): BoardCard => ({ id: 'card', panelId: 'board', itemId: 'item', boxId: null, x: 0, y: 0, ...over });
const envelope = () => ({ commandId: 'c', issuedAt: '2026-12-10T10:00:00.000Z', workspaceId: 'ws' });

const outer = aBox({ id: 'outer', label: 'Outer', x: 100, y: 100 });
const inner = aBox({ id: 'inner', label: 'Inner', parentBoxId: 'outer', x: 20, y: 60, w: 200, h: 150 });

describe('Whiteboard', () => {
  describe('the box a drag will put something in is the innermost box under it, and only that one', () => {
    it.each([
      { situation: 'inside a box that is inside another', topLeft: { x: 150, y: 220 }, box: 'inner' },
      { situation: 'inside the outer box only', topLeft: { x: 400, y: 150 }, box: 'outer' },
      { situation: 'open space', topLeft: { x: 20, y: 20 }, box: null },
    ])('names $box over $situation', ({ topLeft, box }) => {
      expect(boxUnder([outer, inner], topLeft)?.id ?? null).toBe(box);
    });

    it('names none over what a collapsed box hides, only its header counts', () => {
      const collapsed = { ...outer, collapsed: true };
      expect(boxUnder([collapsed, inner], { x: 150, y: 220 })).toBeNull();
      expect(boxUnder([collapsed, inner], { x: 150, y: 90 })?.id).toBe('outer');
      expect(boxUnder([collapsed, inner], { x: 150, y: 150 })).toBeNull();
    });

    it('leaves out the box being moved and what it holds', () => {
      expect(boxUnder([outer, inner], { x: 150, y: 220 }, new Set(['inner']))?.id).toBe('outer');
    });
  });

  describe('something let go over its box’s edge lands fully inside it, and the box grows only when too small', () => {
    const box = { w: 400, h: 300 };
    const card = { w: 200, h: 60 };
    it.each([
      { situation: 'overhangs the right edge', at: { x: 230, y: 100 }, lands: { x: 400 - BOX_PAD - 200, y: 100 }, grow: null },
      { situation: 'overhangs the bottom, below the header', at: { x: 50, y: 280 }, lands: { x: 50, y: 300 - BOX_PAD - 60 }, grow: null },
      { situation: 'is left of the padding or in the header', at: { x: 0, y: 10 }, lands: { x: BOX_PAD, y: BOX_HEAD }, grow: null },
      { situation: 'is fully inside already', at: { x: 50, y: 100 }, lands: { x: 50, y: 100 }, grow: null },
    ])('a card that $situation', ({ at, lands, grow }) => {
      expect(slideInside(box, card, at)).toEqual({ at: lands, grow });
    });

    it('widens a box too narrow for a card, with the padding, and puts the card inside it', () => {
      const wide = slideInside({ w: 160, h: 300 }, { w: 220, h: 60 }, { x: 100, y: 100 });
      expect(wide.grow).toEqual({ w: 220 + 2 * BOX_PAD, h: 300 });
      expect(wide.at.x).toBe(BOX_PAD);
    });

    it('makes a box too short for a card tall enough for it under the header', () => {
      expect(slideInside({ w: 400, h: 100 }, { w: 200, h: 90 }, { x: 20, y: 50 }).grow).toEqual({ w: 400, h: 90 + BOX_HEAD + BOX_PAD });
    });
  });

  describe('things let go together in one box slide and grow it as a group, so none lands on another', () => {
    it('keeps the offsets of three rows dropped 80 apart into a box 160 by 100, growing it to hold all three', () => {
      const rows = [0, 80, 160].map((y) => ({ x: 40, y: 40 + y, w: 220, h: ROW_CARD_H }));
      const { shift, grow } = slideGroup({ w: 160, h: 100 }, rows);
      const landed = rows.map((row) => ({ x: row.x + shift.x, y: row.y + shift.y }));
      expect(grow).toEqual({ w: 220 + 2 * BOX_PAD, h: 40 + 2 * 80 + ROW_CARD_H + BOX_PAD });
      expect(landed.map((one) => one.y)).toEqual([40, 120, 200]);
      expect(new Set(landed.map((one) => one.x)).size).toBe(1);
    });
  });

  describe('a box can’t be resized smaller than what it holds', () => {
    const frame = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
    const box = { w: 400, h: 300 };

    it('stops at what it holds plus the padding, from its top left corner', () => {
      expect(smallestBox(box, [frame(20, 60, 200, 80), frame(100, 120, 100, 60)])).toEqual({ w: 220 + BOX_PAD, h: 180 + BOX_PAD });
    });

    it('is the same whichever edge is dragged, since what it holds keeps its distance from the left and top edges', () => {
      expect(smallestBox(box, [frame(20, 60, 200, 80)]).w).toBe(220 + BOX_PAD);
    });

    it('is never larger than the box is now where something hangs out', () => {
      expect(smallestBox(box, [frame(300, 60, 200, 80)])).toEqual({ w: 400, h: 140 + BOX_PAD });
    });

    it('keeps today’s minimum for an empty box, and for contents smaller than it', () => {
      expect(smallestBox(box, [])).toEqual(MIN_BOX);
      expect(smallestBox(box, [frame(8, 40, 50, 20)])).toEqual(MIN_BOX);
    });

    it('counts a box inside it as what it holds, at its own size', () => {
      expect(smallestBox(box, [frame(20, 60, 200, 150)])).toEqual({ w: 228, h: 218 });
    });
  });

  describe('a box resized from its left or top edge moves what it holds with it', () => {
    const parents: Record<string, string> = { card: 'box', other: 'elsewhere' };
    const resizing = { type: 'dimensions', id: 'box', resizing: true };

    it('leaves out the positions that would hold what it holds still, and keeps the box’s own', () => {
      const changes = [{ type: 'position', id: 'box' }, resizing, { type: 'position', id: 'card' }, { type: 'position', id: 'other' }];
      expect(withoutHoldStill(changes, (id) => parents[id])).toEqual([changes[0], resizing, changes[3]]);
    });

    it('leaves a drag of a card alone, since no box is being resized', () => {
      const changes = [{ type: 'position', id: 'card' }, { type: 'dimensions', id: 'box', resizing: false }];
      expect(withoutHoldStill(changes, (id) => parents[id])).toEqual(changes);
    });
  });
});
