import { describe, expect, it } from 'vitest';
import { SNAP_REACH, anchorOf, nearestDot, pointSent, whatTheDragMakes, type Anchor, type Dot } from '../../../src/whiteboard/snapping';

/**
 * F1 for how a line's ends meet the dots of a whiteboard ("Whiteboard lines: ends don't snap to dots…", issue 2065):
 * which dot is in reach, the point sent for an end, and what a drag from a dot makes. That the dots are lit and a drag
 * really lands on one is the browser walk's (tests/e2e/whiteboard.test.ts).
 */
const dot = (nodeId: string, x: number, y: number, side: Anchor['side'] = 'right', inside: string | null = null): Dot => ({ anchor: { nodeId, inside, side }, x, y });

describe('Whiteboard', () => {
  describe('an end let go within reach of a dot lands exactly on it; out of reach it lands where it was let go', () => {
    const dots = [dot('card', 100, 100), dot('box', 130, 100, 'left')];

    it.each([
      { situation: '10 screen px from a dot', at: { x: 110, y: 100 }, picks: 'card' },
      { situation: '30 screen px from any dot', at: { x: 100, y: 130 }, picks: null },
      { situation: 'two dots in reach: the nearer', at: { x: 120, y: 100 }, picks: 'box' },
      { situation: '20 screen px off, as at 200% zoom: reach is in screen pixels, not board units', at: { x: 100, y: 120 }, picks: 'card' },
      { situation: 'exactly the reach away', at: { x: 100, y: 100 + SNAP_REACH }, picks: null },
    ])('$situation', ({ at, picks }) => {
      expect(nearestDot(dots, at)?.anchor.nodeId ?? null).toBe(picks);
    });

    it('is nothing where there are no dots', () => {
      expect(nearestDot([], { x: 0, y: 0 })).toBeNull();
    });
  });

  describe('the point sent for an end', () => {
    it.each([
      { situation: 'grid on, dot in reach: on the dot, not rounded to the grid', onDot: { x: 103.4, y: 57.6 }, at: { x: 110, y: 60 }, grid: 20, sent: { x: 103, y: 58 } },
      { situation: 'grid on, open space: rounded to the grid', onDot: null, at: { x: 113, y: 67 }, grid: 20, sent: { x: 120, y: 60 } },
      { situation: 'grid off, open space: where it was let go, whole', onDot: null, at: { x: 113.4, y: 66.6 }, grid: null, sent: { x: 113, y: 67 } },
      { situation: 'grid off, dot in reach: on the dot', onDot: { x: 80, y: 40 }, at: { x: 85, y: 43 }, grid: null, sent: { x: 80, y: 40 } },
    ])('$situation', ({ onDot, at, grid, sent }) => {
      expect(pointSent(onDot, at, grid)).toEqual(sent);
    });
  });

  describe('a dot is named by its handle', () => {
    it.each([
      { handle: 'top', anchor: { nodeId: 'n', inside: null, side: 'top' } },
      { handle: 'in:item-1:left', anchor: { nodeId: 'n', inside: 'item-1', side: 'left' } },
      { handle: 'middle', anchor: null },
      { handle: null, anchor: null },
    ])('$handle', ({ handle, anchor }) => {
      expect(anchorOf({ nodeId: 'n', id: handle })).toEqual(anchor);
    });
  });

  describe('what a drag from a dot makes depends on its two ends', () => {
    // Items: card c1 holds i1, card c2 holds i2, card c3 is Item i3 with children inside; boxes have no Item.
    const itemOf = (anchor: Anchor) => anchor.inside ?? { c1: 'i1', c2: 'i2', c3: 'i3' }[anchor.nodeId] ?? null;
    const at = (nodeId: string, inside: string | null = null): Anchor => ({ nodeId, inside, side: 'right' });
    const drag = (from: Anchor, over: { to?: Anchor | null; bodyItemId?: string | null; overOwnFrame?: boolean }) =>
      whatTheDragMakes({ from, to: over.to ?? null, bodyItemId: over.bodyItemId ?? null, overOwnFrame: over.overOwnFrame ?? false, itemOf });

    it.each([
      { situation: 'card to card', made: drag(at('c1'), { to: at('c2') }), expected: { make: 'link', fromItemId: 'i1', toItemId: 'i2' } },
      { situation: 'card to an Item in an unfolded card', made: drag(at('c1'), { to: at('c3', 'kid') }), expected: { make: 'link', fromItemId: 'i1', toItemId: 'kid' } },
      { situation: 'an Item in an unfolded card to a card', made: drag(at('c3', 'kid'), { to: at('c1') }), expected: { make: 'link', fromItemId: 'kid', toItemId: 'i1' } },
      { situation: 'card to a box', made: drag(at('c1'), { to: at('box') }), expected: { make: 'line' } },
      { situation: 'a box to a card', made: drag(at('box'), { to: at('c1') }), expected: { make: 'line' } },
      { situation: 'a box to open space', made: drag(at('box'), {}), expected: { make: 'line' } },
      { situation: 'a card to open space', made: drag(at('c1'), {}), expected: { make: 'line' } },
      { situation: 'a box to a card’s body', made: drag(at('box'), { bodyItemId: 'i1' }), expected: { make: 'line' } },
      { situation: 'a card’s dot to an Item it holds', made: drag(at('c3'), { to: at('c3', 'kid') }), expected: { make: 'nothing' } },
      { situation: 'an Item’s dot to the card holding it', made: drag(at('c3', 'kid'), { to: at('c3') }), expected: { make: 'nothing' } },
      { situation: 'one dot to another of the same card', made: drag(at('c1'), { to: { ...at('c1'), side: 'top' } }), expected: { make: 'nothing' } },
      { situation: 'one dot to another of the same box', made: drag(at('box'), { to: { ...at('box'), side: 'top' } }), expected: { make: 'nothing' } },
      { situation: 'one Item inside a card to another Item inside it', made: drag(at('c3', 'kid'), { to: at('c3', 'other') }), expected: { make: 'link', fromItemId: 'kid', toItemId: 'other' } },
      { situation: 'let go on a card’s body away from its dots (as before)', made: drag(at('c1'), { bodyItemId: 'i2' }), expected: { make: 'link', fromItemId: 'i1', toItemId: 'i2' } },
      { situation: 'let go on the card it began from', made: drag(at('c1'), { overOwnFrame: true }), expected: { make: 'nothing' } },
      { situation: 'let go on the box it began from', made: drag(at('box'), { overOwnFrame: true }), expected: { make: 'nothing' } },
    ])('$situation', ({ made, expected }) => {
      expect(made).toEqual(expected);
    });
  });
});
