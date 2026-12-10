import { describe, expect, it } from 'vitest';
import type { BoardBox, BoardCard } from '@cockpit/shared/board';
import { BOX_PAD } from '../../../src/whiteboard/boxFit';
import { planTheDrop, undoTheDrop, type LetGo } from '../../../src/whiteboard/dropPlan';

/**
 * F1 for what letting go of cards and boxes sends ("Whiteboard: a card dropped over a box's edge…", issue 2295): the order of the
 * commands, the one Undo and what it puts back where a change was refused. The drag in a page is the walk's
 * (tests/e2e/whiteboard-contents.test.ts).
 */
const aBox = (over: Partial<BoardBox>): BoardBox => ({ id: 'box', panelId: 'board', parentBoxId: null, label: '', colour: null, x: 0, y: 0, w: 400, h: 300, collapsed: false, ...over });
const aCard = (over: Partial<BoardCard>): BoardCard => ({ id: 'card', panelId: 'board', itemId: 'item', boxId: null, x: 0, y: 0, ...over });
const envelope = () => ({ commandId: 'c', issuedAt: '2026-12-10T10:00:00.000Z', workspaceId: 'ws' });

const outer = aBox({ id: 'outer', label: 'Outer', x: 100, y: 100 });

describe('Whiteboard', () => {
  describe('things let go together in one box land apart', () => {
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
      const answering = (plan: ReturnType<typeof dropped>, refused: number[]) => {
        const answers = plan.send.map((_, at) => (refused.includes(at) ? Promise.reject(new Error('refused')) : Promise.resolve()));
        answers.forEach((one) => one.catch(() => {}));
        return answers;
      };
      /** A send that records the commands it is given, and refuses those named. */
      const recording = (refusing: string[] = []) => {
        const sent: string[] = [];
        const send = (change: { name: string; payload: unknown }) => {
          sent.push(`${change.name}:${(change.payload as { cardId?: string }).cardId ?? ''}`);
          return refusing.includes(change.name) ? Promise.reject(new Error('no')) : Promise.resolve();
        };
        return { sent, send };
      };

      it('puts back only the moves that landed, then the box', async () => {
        const plan = dropped();
        expect(plan.send.map((c) => c.name)).toEqual(['resize_box', 'move_card', 'move_card']);
        const run = recording();
        await undoTheDrop(plan, answering(plan, [1]), run.send as never);
        expect(run.sent).toEqual(['move_card:b', 'resize_box:']);
      });

      it('still sends the box back after a move that cannot be put back, and says it failed', async () => {
        const plan = dropped();
        const run = recording(['move_card']);
        await expect(undoTheDrop(plan, answering(plan, []), run.send as never)).rejects.toThrow('no');
        expect(run.sent).toEqual(['move_card:a', 'move_card:b', 'resize_box:']);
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
});
