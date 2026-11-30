import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { fixedLineKindId, type BoardLinkEnds, type ItemLink, type Whiteboards } from '@cockpit/shared/board';
import { boardDrawnAhead } from '../../../src/whiteboard/boardDrawn';
import { holdEndsChanges, linkEndMoved, linkEndsDrawn, linkSidesKeptAfterDrag, type EndsKept, type LinkFrame } from '../../../src/whiteboard/heldEnds';
import { boardOf } from '../../../src/whiteboard/layout';
import type { Rect } from '../../../src/whiteboard/links';

/**
 * F1 for a link's held ends ("Whiteboard lines: a link ignores the dots it was
 * drawn between…", issue 2067): which side each end is drawn on from the frames
 * the board measures and the sides held on that board, what a drag and a grip
 * send, and how each change is drawn before the server answers. That the sides
 * are kept per board for everyone is the API's
 * (apps/api/tests/integration/http/whiteboard-held-link-ends.test.ts); that a
 * grip drags is the browser walk's (tests/e2e/whiteboard-held-ends.test.ts).
 */

/** Two cards side by side, 200 wide and 100 high: Ferry on the left, Storm 300 to its right. */
const FERRY: Rect = { x: 0, y: 0, w: 200, h: 100 };
const STORM: Rect = { x: 500, y: 0, w: 200, h: 100 };
const still = (rect: Rect, moving = false): LinkFrame => ({ rect, moving });

describe('Whiteboard', () => {
  describe('a link end is drawn on its held side unless that would mislead', () => {
    it.each([
      { situation: 'held sides face the other end', from: still(FERRY), to: still(STORM), held: { from: 'right', to: 'left' } as const, sides: ['right', 'left'] },
      // Storm is to the right; a dot held on Ferry's top still faces up and over to it.
      { situation: 'a held side that does not run back across its card', from: still(FERRY), to: still({ ...STORM, y: -300 }), held: { from: 'top', to: 'bottom' } as const, sides: ['top', 'bottom'] },
      { situation: 'no held side: the sides facing each other, as before', from: still(FERRY), to: still({ ...STORM, x: 0, y: 400 }), held: null, sides: ['bottom', 'top'] },
      { situation: 'either end’s card being dragged: the facing sides', from: still(FERRY), to: still({ ...STORM, x: 0, y: 400 }, true), held: { from: 'right', to: 'left' } as const, sides: ['bottom', 'top'] },
      { situation: 'a held side that would run back across its own card: the facing side', from: still(FERRY), to: still(STORM), held: { from: 'left', to: null } as const, sides: ['right', 'left'] },
      { situation: 'only one end held: the other faces', from: still(FERRY), to: still({ ...STORM, y: 300 }), held: { from: null, to: 'left' } as const, sides: ['bottom', 'left'] },
    ])('$situation', ({ from, to, held, sides }) => {
      const drawn = linkEndsDrawn(from, to, held);
      expect([drawn.from.side, drawn.to.side]).toEqual(sides);
    });

    it('meets each frame at the middle of the side it is drawn on', () => {
      expect(linkEndsDrawn(still(FERRY), still(STORM), { from: 'bottom', to: 'bottom' })).toEqual({ from: { side: 'bottom', x: 100, y: 100 }, to: { side: 'bottom', x: 600, y: 100 } });
    });
  });

  describe('after a drag, the links held to what moved keep the facing side on that board', () => {
    const below = { ...STORM, x: 0, y: 400 };
    const frames = (rects: Record<string, Rect>) => (end: string) => (rects[end] ? still(rects[end]!) : null);
    const moved = (ids: string[]) => (end: string) => ids.includes(end);

    it('names each held link with an end on a card moved, with the sides it showed, once', () => {
      const links = [
        { linkId: 'a', held: { from: 'right', to: 'left' } as const, from: 'ferry', to: 'storm' },
        { linkId: 'b', held: { from: 'right', to: null } as const, from: 'ferry', to: 'storm' },
        { linkId: 'facing', held: null, from: 'ferry', to: 'storm' },
        { linkId: 'elsewhere', held: { from: 'right', to: 'left' } as const, from: 'ferry', to: 'other' },
      ];
      expect(linkSidesKeptAfterDrag(links, frames({ ferry: FERRY, storm: below, other: STORM }), moved(['storm']))).toEqual([
        { linkId: 'a', from: 'bottom', to: 'top' },
        { linkId: 'b', from: 'bottom' },
      ]);
    });

    it('names nothing where the sides held are the ones it showed', () => {
      const links = [{ linkId: 'a', held: { from: 'right', to: 'left' } as const, from: 'ferry', to: 'storm' }];
      expect(linkSidesKeptAfterDrag(links, frames({ ferry: FERRY, storm: { ...STORM, x: 600 } }), moved(['storm']))).toEqual([]);
    });

    it('sends lines and links together in changes of at most a hundred', () => {
      const lines: EndsKept[] = Array.from({ length: 70 }, (_, n) => ({ lineId: `line-${n}`, start: { side: 'top', x: 0, y: 0 } }));
      const links = Array.from({ length: 60 }, (_, n) => ({ linkId: `link-${n}`, from: 'top' as const }));
      expect(holdEndsChanges(lines, links).map((change) => [change.lines.length, change.links.length])).toEqual([
        [70, 30],
        [0, 30],
      ]);
    });
  });

  describe('a link’s grip let go moves that end on this board', () => {
    const was = { itemId: 'storm-item', cardId: 'storm', inside: null, side: 'left' as const };
    const other = { itemId: 'ferry-item', cardId: 'ferry', inside: null };
    const itemOf = (anchor: { nodeId: string; inside: string | null }) => anchor.inside ?? ({ ferry: 'ferry-item', storm: 'storm-item', acme: 'acme-item' } as Record<string, string>)[anchor.nodeId] ?? null;

    it.each([
      { situation: 'on another dot of the same Item: only the side', onDot: { nodeId: 'storm', inside: null, side: 'bottom' as const }, sent: { itemId: 'storm-item', side: 'bottom' } },
      { situation: 'on another Item’s dot: that Item and side', onDot: { nodeId: 'acme', inside: null, side: 'top' as const }, sent: { itemId: 'acme-item', side: 'top' } },
      { situation: 'on an Item inside an unfolded card', onDot: { nodeId: 'acme', inside: 'scene', side: 'right' as const }, sent: { itemId: 'scene', side: 'right' } },
      { situation: 'on a box’s dot: nothing, the end goes back', onDot: { nodeId: 'places', inside: null, side: 'top' as const }, sent: null },
      { situation: 'in open space: nothing', onDot: null, sent: null },
      { situation: 'back on the side held there: nothing', onDot: { nodeId: 'storm', inside: null, side: 'left' as const }, sent: null },
      { situation: 'on the Item at the other end: nothing', onDot: { nodeId: 'ferry', inside: null, side: 'top' as const }, sent: null },
      { situation: 'on an Item the other end’s card holds: nothing', onDot: { nodeId: 'ferry', inside: 'scene', side: 'top' as const }, sent: null },
    ])('$situation', ({ onDot, sent }) => {
      expect(linkEndMoved({ was, other, onDot, itemOf })).toEqual(sent);
    });

    it('holds an end drawn facing with no side held when let go on the dot it is drawn on', () => {
      const onDot = { nodeId: 'storm', inside: null, side: 'left' as const };
      expect(linkEndMoved({ was: { ...was, side: null }, other, onDot, itemOf })).toEqual({ itemId: 'storm-item', side: 'left' });
    });
  });

  describe('new and moved link ends are drawn the moment they are made', () => {
    const envelope = { commandId: 'c', issuedAt: '2026-11-30T10:00:00.000Z', workspaceId: 'ws' };
    const link: ItemLink = { id: 'link', fromItemId: 'ferry-item', toItemId: 'storm-item', kindId: 'kind', label: 'sails to' };
    const aSnapshot = (links: ItemLink[] = [], linkEnds: BoardLinkEnds[] = []) =>
      ({ workspace: { id: 'ws' }, items: [], whiteboards: { layouts: [], boxes: [], cards: [], lineKinds: [], links, lines: [], linkEnds } satisfies Whiteboards }) as unknown as WorkspaceSnapshot;

    it('draws a link made with sides on those sides, on that board only', () => {
      const drawn = boardDrawnAhead(aSnapshot(), {
        name: 'link_items',
        payload: { ...envelope, linkId: 'link', fromItemId: 'ferry-item', toItemId: 'storm-item', kindId: 'kind', panelId: 'board', fromSide: 'bottom', toSide: 'left' },
      });
      expect(drawn.whiteboards!.linkEnds).toEqual([{ panelId: 'board', linkId: 'link', from: 'bottom', to: 'left' }]);
      expect(boardOf(drawn, 'board').linkSides.get('link')).toEqual({ from: 'bottom', to: 'left' });
      expect(boardOf(drawn, 'other').linkSides.size).toBe(0);
    });

    it('draws nothing, sides included, for a link the other way round by a kind with no arrowhead, which the server counts as the one there', () => {
      const related = fixedLineKindId('ws', 'related');
      const before = aSnapshot([{ ...link, kindId: related }]);
      const drawn = boardDrawnAhead(before, {
        name: 'link_items',
        payload: { ...envelope, linkId: 'again', fromItemId: 'storm-item', toItemId: 'ferry-item', kindId: related, panelId: 'board', fromSide: 'left', toSide: 'right' },
      });
      expect(drawn).toBe(before);
    });

    it('draws a link from a tab of the release before with no sides', () => {
      const drawn = boardDrawnAhead(aSnapshot(), { name: 'link_items', payload: { ...envelope, linkId: 'link', fromItemId: 'ferry-item', toItemId: 'storm-item', kindId: 'kind' } });
      expect(drawn.whiteboards!.links).toHaveLength(1);
      expect(drawn.whiteboards!.linkEnds).toEqual([]);
    });

    it('draws an end moved to another Item at once, the link keeping its id, kind and label, and the other end’s side', () => {
      const drawn = boardDrawnAhead(aSnapshot([link], [{ panelId: 'board', linkId: 'link', from: 'right', to: 'left' }]), {
        name: 'move_link_end',
        payload: { ...envelope, linkId: 'link', panelId: 'board', end: 'to', itemId: 'acme-item', side: 'top' },
      });
      expect(drawn.whiteboards!.links).toEqual([{ ...link, toItemId: 'acme-item' }]);
      expect(drawn.whiteboards!.linkEnds).toEqual([{ panelId: 'board', linkId: 'link', from: 'right', to: 'top' }]);
    });

    it('keeps every other board’s sides when an end moves, as the server does', () => {
      const other = { panelId: 'other', linkId: 'link', from: 'top', to: 'bottom' } as const;
      const drawn = boardDrawnAhead(aSnapshot([link], [{ panelId: 'board', linkId: 'link', from: 'right', to: 'left' }, other]), {
        name: 'move_link_end',
        payload: { ...envelope, linkId: 'link', panelId: 'board', end: 'to', itemId: 'acme-item', side: 'top' },
      });
      expect(drawn.whiteboards!.linkEnds).toContainEqual(other);
    });

    it('draws nothing for an end moved onto the Item at its other end', () => {
      const before = aSnapshot([link]);
      expect(boardDrawnAhead(before, { name: 'move_link_end', payload: { ...envelope, linkId: 'link', panelId: 'board', end: 'to', itemId: 'ferry-item', side: 'top' } })).toBe(before);
    });

    it('draws the sides kept after a drag on held ends of that board only', () => {
      const drawn = boardDrawnAhead(
        aSnapshot(
          [link],
          [
            { panelId: 'board', linkId: 'link', from: 'right', to: null },
            { panelId: 'other', linkId: 'link', from: 'left', to: 'left' },
          ],
        ),
        { name: 'hold_ends', payload: { ...envelope, panelId: 'board', lines: [], links: [{ linkId: 'link', from: 'bottom', to: 'top' }] } },
      );
      expect(drawn.whiteboards!.linkEnds).toEqual([
        { panelId: 'board', linkId: 'link', from: 'bottom', to: null },
        { panelId: 'other', linkId: 'link', from: 'left', to: 'left' },
      ]);
    });
  });
});
