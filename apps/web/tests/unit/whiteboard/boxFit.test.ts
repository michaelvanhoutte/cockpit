import { describe, expect, it } from 'vitest';
import type { BoardBox, BoardCard } from '@cockpit/shared/board';
import { BOX_PAD, ROW_CARD_H, slideGroup, slideInside, smallestBox, withoutHoldStill } from '../../../src/whiteboard/boxFit';
import { planTheDrop, undoTheDrop, type LetGo } from '../../../src/whiteboard/dropPlan';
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

    it('lands two cards 200 apart in a box too small for both side by side, not both at the same x', () => {
      const plan = planTheDrop(
        [aBox({ id: 'outer', x: 0, y: 0, w: 400, h: 200 })],
        [aCard({ id: 'a' }), aCard({ id: 'b' })],
        [
          { kind: 'card', id: 'a', topLeft: { x: 180, y: 60 }, size: { w: 220, h: 60 } },
          { kind: 'card', id: 'b', topLeft: { x: 380, y: 60 }, size: { w: 220, h: 60 } },
        ],
        envelope,
      );
      const xs = plan.send.filter((c) => c.name === 'move_card').map((c) => (c.payload as { x: number }).x);
      expect(plan.send.map((c) => c.name)).toEqual(['resize_box', 'move_card', 'move_card']);
      expect(xs[1]! - xs[0]!).toBe(200);
      expect(plan.send[0]!.payload).toMatchObject({ w: 200 + 220 + 2 * BOX_PAD });
    });
  });

  describe('the one Undo of a drop puts back everything it moved, and only a move that is sent grows a box', () => {
    it('moves back every card of a drop that slid one of them', () => {
      const plan = planTheDrop(
        [outer],
        [aCard({ id: 'a', x: 5, y: 5 }), aCard({ id: 'b', x: 6, y: 6 })],
        [
          { kind: 'card', id: 'a', topLeft: { x: 150, y: 200 }, size: { w: 200, h: 60 } },
          { kind: 'card', id: 'b', topLeft: { x: 420, y: 200 }, size: { w: 200, h: 60 } },
        ],
        envelope,
      );
      expect(plan.back.filter((c) => c.name === 'move_card').map((c) => (c.payload as { cardId?: string }).cardId)).toEqual(['a', 'b']);
    });

    it('sends no resize for a card left where it was, which would have grown the box with no Undo', () => {
      const small = aBox({ id: 'outer', x: 100, y: 100, w: 160, h: 300 });
      const plan = planTheDrop([small], [aCard({ boxId: 'outer', x: 8, y: 60 })], [{ kind: 'card', id: 'card', topLeft: { x: 108, y: 160 }, size: { w: 220, h: 60 } }], envelope);
      // It would slide to x 8, where it already is, after growing the box: that is no move.
      expect(plan.send.map((c) => c.name)).toEqual([]);
    });

    describe('a refusal leaves the rest of the drop to be put back', () => {
      const dropped = () =>
        planTheDrop(
          [aBox({ id: 'outer', x: 100, y: 100, w: 160, h: 300 })],
          [aCard({ id: 'a', x: 5, y: 5 }), aCard({ id: 'b', x: 6, y: 6 })],
          [
            { kind: 'card', id: 'a', topLeft: { x: 120, y: 200 }, size: { w: 220, h: 60 } },
            { kind: 'card', id: 'b', topLeft: { x: 120, y: 280 }, size: { w: 220, h: 60 } },
          ],
          envelope,
        );
      const sending = (plan: ReturnType<typeof dropped>, refused: number[]) => {
        const sent: string[] = [];
        const answers = plan.send.map((_, at) => (refused.includes(at) ? Promise.reject(new Error('refused')) : Promise.resolve()));
        answers.forEach((one) => one.catch(() => {}));
        return { sent, answers, send: (change: { name: string; payload: unknown }) => (sent.push(`${change.name}:${(change.payload as { cardId?: string }).cardId ?? ''}`), Promise.resolve()) };
      };

      it('puts back only the moves that landed, then the box', async () => {
        const plan = dropped();
        expect(plan.send.map((c) => c.name)).toEqual(['resize_box', 'move_card', 'move_card']);
        const run = sending(plan, [1]);
        await undoTheDrop(plan, run.answers, run.send as never);
        expect(run.sent).toEqual(['move_card:b', 'resize_box:']);
      });

      it('still sends the box back after a move that cannot be put back, and says it failed', async () => {
        const plan = dropped();
        const run = sending(plan, []);
        const sent: string[] = [];
        const send = (change: { name: string; payload: unknown }) => {
          sent.push(change.name);
          return change.name === 'move_card' ? Promise.reject(new Error('no')) : Promise.resolve();
        };
        await expect(undoTheDrop(plan, run.answers, send as never)).rejects.toThrow('no');
        expect(sent).toEqual(['move_card', 'move_card', 'resize_box']);
      });
    });

    it('does not make a box let go in the same drop a target of it', () => {
      const moving = aBox({ id: 'free', x: 0, y: 0, w: 200, h: 150 });
      const plan = planTheDrop(
        [moving],
        [aCard({})],
        [
          { kind: 'box', id: 'free', topLeft: { x: 600, y: 600 }, size: { w: 200, h: 150 } },
          { kind: 'card', id: 'card', topLeft: { x: 20, y: 20 }, size: { w: 100, h: 60 } },
        ],
        envelope,
      );
      expect(plan.send[1]!.payload).toMatchObject({ cardId: 'card', boxId: null });
    });
  });

  describe('a drop that grows a box sends its resize before the move, and one Undo puts both back', () => {
    const boxes = [outer];
    const letGo = (over: Partial<LetGo> & { kind?: LetGo['kind'] }): LetGo => ({ kind: 'card', id: 'card', topLeft: { x: 300, y: 200 }, size: { w: 200, h: 60 }, ...over });

    it('sends resize_box then move_card for a card too wide, and Undo the card’s old point, then the box’s old frame', () => {
      const small = aBox({ id: 'outer', x: 100, y: 100, w: 160, h: 300 });
      const card = aCard({ boxId: null, x: 900, y: 50 });
      const plan = planTheDrop([small], [card], [letGo({ topLeft: { x: 120, y: 200 }, size: { w: 220, h: 60 } })], envelope);

      expect(plan.send.map((change) => change.name)).toEqual(['resize_box', 'move_card']);
      expect(plan.send[0]!.payload).toMatchObject({ boxId: 'outer', x: 100, y: 100, w: 236, h: 300 });
      expect(plan.send[1]!.payload).toMatchObject({ cardId: 'card', boxId: 'outer', x: BOX_PAD });
      expect(plan.back.map((change) => change.name)).toEqual(['move_card', 'resize_box']);
      expect(plan.back[0]!.payload).toMatchObject({ cardId: 'card', boxId: null, x: 900, y: 50 });
      expect(plan.back[1]!.payload).toMatchObject({ boxId: 'outer', x: 100, y: 100, w: 160, h: 300 });
      expect(plan.slidInto?.id).toBe('outer');
      expect(plan.grew).toBe(true);
    });

    it('sends only move_card for a card overhanging a box big enough, slid inside', () => {
      const plan = planTheDrop(boxes, [aCard({})], [letGo({ topLeft: { x: 400, y: 200 } })], envelope);

      expect(plan.send.map((change) => change.name)).toEqual(['move_card']);
      expect(plan.send[0]!.payload).toMatchObject({ boxId: 'outer', x: 400 - BOX_PAD - 200 });
      expect(plan.back.map((change) => change.name)).toEqual(['move_card']);
      expect(plan.grew).toBe(false);
    });

    it('moves a card fully inside as a plain move with no Undo of its own', () => {
      const plan = planTheDrop(boxes, [aCard({})], [letGo({ topLeft: { x: 150, y: 200 } })], envelope);

      expect(plan.send.map((change) => change.name)).toEqual(['move_card']);
      expect(plan.slidInto).toBeNull();
      expect(plan.back).toEqual([]);
    });

    it('moves nothing for a card let go where it already is', () => {
      const plan = planTheDrop(boxes, [aCard({ boxId: 'outer', x: 50, y: 100 })], [letGo({ topLeft: { x: 150, y: 200 } })], envelope);

      expect(plan.send).toEqual([]);
      expect(plan.moved.size).toBe(0);
    });

    it('slides a box dropped overhanging its parent as a card is, naming its old parent and point in the Undo', () => {
      const plan = planTheDrop(
        [outer, aBox({ id: 'free', x: 0, y: 0, w: 200, h: 150 })],
        [],
        [letGo({ kind: 'box', id: 'free', topLeft: { x: 400, y: 200 }, size: { w: 200, h: 150 } })],
        envelope,
      );

      expect(plan.send.map((change) => change.name)).toEqual(['move_box']);
      expect(plan.send[0]!.payload).toMatchObject({ boxId: 'free', parentBoxId: 'outer', x: 400 - BOX_PAD - 200 });
      expect(plan.back[0]!.payload).toMatchObject({ boxId: 'free', parentBoxId: null, x: 0, y: 0 });
    });

    it('leaves a card let go on open space where it was let go', () => {
      const plan = planTheDrop(boxes, [aCard({})], [letGo({ topLeft: { x: 20, y: 20 } })], envelope);

      expect(plan.send[0]!.payload).toMatchObject({ boxId: null, x: 20, y: 20 });
      expect(plan.back).toEqual([]);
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
