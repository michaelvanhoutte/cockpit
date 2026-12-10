import { describe, expect, it } from 'vitest';
import { BOX_PADDING_BOTTOM, BOX_PADDING_TOP, BOX_PADDING_X, CARD_HEIGHT, CARD_WIDTH, CARD_WIDTHS, PLACED_GAP_X, PLACED_GAP_Y, cardIdFor, cardWidthFor, nextCardPlace, stackInBox, type BoardRows } from '../../../src/domain/card-placement.js';
import { z } from 'zod';

const STACK = CARD_HEIGHT + PLACED_GAP_Y;
const card = (x: number, y: number, boxId: string | null = null) => ({ boxId, x, y });
const box = (id: string, x: number, y: number, w: number, h: number, parentBoxId: string | null = null) => ({ id, parentBoxId, x, y, w, h });
const board = (rows: Partial<BoardRows>): BoardRows => ({ cards: [], boxes: [], lines: [], ...rows });

describe('Whiteboard', () => {
  describe('a card filed with no point lands right of everything on the board, stacked under the last one placed this way, and never covers anything', () => {
    it.each([
      { situation: 'an empty board puts it at the origin', rows: board({}), at: { x: 0, y: 0 } },
      {
        situation: 'cards only put it right of the rightmost card, level with the topmost',
        rows: board({ cards: [card(100, 300), card(700, 50), card(-200, 500)] }),
        at: { x: 700 + CARD_WIDTH + PLACED_GAP_X, y: 50 },
      },
      {
        situation: 'a box further right than any card puts it right of the box',
        rows: board({ cards: [card(0, 0)], boxes: [box('b', 500, 100, 400, 300)] }),
        at: { x: 900 + PLACED_GAP_X, y: 0 },
      },
      {
        situation: 'a free line further right than any card puts it right of the line',
        rows: board({ cards: [card(0, 100)], lines: [{ x1: 50, y1: 20, x2: 1200, y2: 80 }] }),
        at: { x: 1200 + PLACED_GAP_X, y: 20 },
      },
      {
        situation: 'a card inside a box counts where the box puts it on the board, even where it sticks out',
        rows: board({ boxes: [box('b', 300, 40, 200, 200)], cards: [card(100, 10, 'b')] }),
        at: { x: 300 + 100 + CARD_WIDTH + PLACED_GAP_X, y: 40 },
      },
      {
        situation: 'a card whose box is not on the board counts as on open space',
        rows: board({ cards: [card(10, 10, 'gone')] }),
        at: { x: 10 + CARD_WIDTH + PLACED_GAP_X, y: 10 },
      },
    ])('$situation', ({ rows, at }) => {
      expect(nextCardPlace(rows)).toEqual(at);
    });

    it('puts a second card directly under the first, and a third under that', () => {
      const first = nextCardPlace(board({ cards: [card(0, 0), card(300, 40)] }));
      const second = nextCardPlace(board({ cards: [card(0, 0), card(300, 40), card(first.x, first.y)] }));
      expect(second).toEqual({ x: first.x, y: first.y + STACK });
      const third = nextCardPlace(board({ cards: [card(0, 0), card(300, 40), card(first.x, first.y), card(second.x, second.y)] }));
      expect(third).toEqual({ x: first.x, y: first.y + 2 * STACK });
    });

    it('takes every card to be a whole number of 20 point grid steps tall, so a placed one lines up with a snapped one', () => {
      expect(CARD_HEIGHT % 20).toBe(0);
      expect((CARD_HEIGHT + PLACED_GAP_Y) % 20).toBe(0);
      expect(nextCardPlace(board({ cards: [card(0, 0)] })).y).toBe(CARD_HEIGHT + PLACED_GAP_Y);
    });

    describe('on a Wide board every card is taken to be as wide as the board draws it', () => {
      const WIDE = cardWidthFor('wide');
      it.each([
        { situation: 'content ending at x 500 puts it a gap right of that', rows: board({ boxes: [box('b', 100, 60, 400, 200)] }), at: { x: 500 + PLACED_GAP_X, y: 60 } },
        { situation: 'a card puts it a gap right of the card\'s wide edge', rows: board({ cards: [card(160, 40)] }), at: { x: 160 + WIDE + PLACED_GAP_X, y: 40 } },
        {
          situation: 'a Standard-wide column overlapping a wide card is not the column, so it goes right of everything',
          rows: board({ cards: [card(0, 0), card(CARD_WIDTH + PLACED_GAP_X, 0)] }),
          at: { x: CARD_WIDTH + PLACED_GAP_X + WIDE + PLACED_GAP_X, y: 0 },
        },
      ])('$situation', ({ rows, at }) => {
        expect(nextCardPlace(rows, WIDE)).toEqual(at);
      });

      it('stacks the next one under the last, in the wide column', () => {
        const first = nextCardPlace(board({ cards: [card(0, 0)] }), WIDE);
        expect(first).toEqual({ x: 0, y: STACK });
        const second = nextCardPlace(board({ cards: [card(0, 0), card(WIDE + PLACED_GAP_X, 0)] }), WIDE);
        expect(second).toEqual({ x: WIDE + PLACED_GAP_X, y: STACK });
      });

      it.each([
        { situation: 'Wide', size: 'wide' as const, width: 340 },
        { situation: 'Standard', size: 'standard' as const, width: 220 },
        { situation: 'never set', size: null, width: 220 },
        { situation: 'from a copy kept before card sizes existed', size: undefined, width: 220 },
      ])('a board $situation draws its cards $width wide, a whole number of grid steps', ({ size, width }) => {
        expect(cardWidthFor(size)).toBe(width);
        expect(width % 20).toBe(0);
        expect(Object.values(CARD_WIDTHS)).toContain(width);
      });
    });

    it('stacks the first card of an empty board and the second under it', () => {
      expect(nextCardPlace(board({ cards: [card(0, 0)] }))).toEqual({ x: 0, y: STACK });
    });

    it('lands under the last one placed this way after a card was moved by hand, and clear of everything', () => {
      const first = nextCardPlace(board({ cards: [card(0, 0), card(300, 40)] }));
      const placed = card(first.x, first.y);
      const moved = [
        { situation: 'far away on the left', by: card(-900, -300), at: { x: first.x, y: first.y + STACK } },
        { situation: 'far to the right', by: card(first.x + 2000, 10), at: { x: first.x, y: first.y + STACK } },
        { situation: 'onto the place it would have taken', by: card(first.x + 10, first.y + STACK + 5), at: { x: first.x, y: first.y + STACK + 5 + STACK } },
      ];
      for (const { by, at } of moved) {
        expect(nextCardPlace(board({ cards: [card(0, 0), card(300, 40), placed, by] }))).toEqual(at);
      }
    });

    it('lands under a box that reaches into the column', () => {
      const first = nextCardPlace(board({ cards: [card(0, 0)] }));
      const at = nextCardPlace(board({ cards: [card(0, 0), card(first.x, first.y)], boxes: [box('b', first.x + 20, first.y + 200, 100, 150)] }));
      expect(at).toEqual({ x: first.x, y: first.y + 350 + PLACED_GAP_Y });
    });

    it('lands clear of 500 cards, whichever way they are strewn', () => {
      const cards = Array.from({ length: 500 }, (_, i) => card(((i * 7919) % 4000) - 2000, ((i * 104729) % 3000) - 1500));
      const at = nextCardPlace(board({ cards }));
      const clear = cards.every((one) => at.x >= one.x + CARD_WIDTH || at.x + CARD_WIDTH <= one.x || at.y >= one.y + CARD_HEIGHT || at.y + CARD_HEIGHT <= one.y);
      expect(clear).toBe(true);
      // And the next lands clear of those and the one just placed.
      const next = nextCardPlace(board({ cards: [...cards, card(at.x, at.y)] }));
      expect(next).toEqual({ x: at.x, y: at.y + STACK });
    });
  });

  describe('a card filed with no card of its own is named from its command, the same on the device and in the store', () => {
    const uuid = z.uuid();
    it.each([
      { situation: 'is a well-formed id', check: () => expect(uuid.safeParse(cardIdFor('018f0000-0000-7000-8000-000000000001', '018f0000-0000-7000-8000-000000000002')).success).toBe(true) },
      {
        situation: 'is the same for the same command and board',
        check: () => expect(cardIdFor('018f0000-0000-7000-8000-000000000001', 'b')).toBe(cardIdFor('018f0000-0000-7000-8000-000000000001', 'b')),
      },
      {
        situation: 'differs for another board or another command',
        check: () => {
          const ids = [cardIdFor('a', 'b'), cardIdFor('a', 'c'), cardIdFor('d', 'b')];
          expect(new Set(ids).size).toBe(3);
        },
      },
    ])('$situation', ({ check }) => check());
  });
});

describe('Whiteboard', () => {
  describe('a card or box put in a box with no point goes under that box\'s last card, and the box grows to fit', () => {
    const SIZE = { w: CARD_WIDTH, h: CARD_HEIGHT };

    it('puts the first card of an empty box at its top left inside the padding', () => {
      const at = stackInBox(board({ boxes: [box('b', 100, 100, 500, 400)] }), 'b', SIZE);
      expect(at).toEqual({ x: BOX_PADDING_X, y: BOX_PADDING_TOP, grown: [] });
    });

    it('puts a card under the lowest one of a box that has cards, at the gap the rule uses', () => {
      const at = stackInBox(board({ boxes: [box('b', 0, 0, 500, 600)], cards: [card(16, 40, 'b'), card(30, 200, 'b'), card(16, 120, 'b')] }), 'b', SIZE);
      expect(at).toMatchObject({ x: 30, y: 200 + CARD_HEIGHT + PLACED_GAP_Y, grown: [] });
    });

    it('counts a box inside the box as content, by its bottom', () => {
      const at = stackInBox(board({ boxes: [box('b', 0, 0, 800, 800), box('c', 0, 0, 300, 250, 'b')], cards: [card(16, 40, 'b')] }), 'b', SIZE);
      expect(at).toMatchObject({ x: 0, y: 250 + PLACED_GAP_Y });
    });

    it('puts each of several cards one under the last when the caller keeps what it placed', () => {
      let rows = board({ boxes: [box('b', 0, 0, 300, 200)] });
      const ys: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const at = stackInBox(rows, 'b', SIZE)!;
        ys.push(at.y);
        rows = board({ boxes: rows.boxes.map((one) => ({ ...one, ...at.grown.find((g) => g.id === one.id) })), cards: [...rows.cards, card(at.x, at.y, 'b')] });
      }
      expect(ys).toEqual([0, 1, 2, 3].map((i) => BOX_PADDING_TOP + i * (CARD_HEIGHT + PLACED_GAP_Y)));
    });

    it('resizes a box too short for the card to hold it with the bottom padding, and not one tall enough', () => {
      const short = stackInBox(board({ boxes: [box('b', 5, 6, 400, 60)] }), 'b', SIZE)!;
      expect(short.grown).toEqual([{ id: 'b', x: 5, y: 6, w: 400, h: BOX_PADDING_TOP + CARD_HEIGHT + BOX_PADDING_BOTTOM }]);
      const tall = stackInBox(board({ boxes: [box('b', 5, 6, 400, BOX_PADDING_TOP + CARD_HEIGHT + BOX_PADDING_BOTTOM)] }), 'b', SIZE)!;
      expect(tall.grown).toEqual([]);
    });

    it('widens a box too narrow for the card', () => {
      const narrow = stackInBox(board({ boxes: [box('b', 0, 0, 100, 400)] }), 'b', SIZE)!;
      expect(narrow.grown).toEqual([{ id: 'b', x: 0, y: 0, w: BOX_PADDING_X + CARD_WIDTH + BOX_PADDING_X, h: 400 }]);
    });

    it('grows the box it sits in as well where the grown box no longer fits there, and stops where it does', () => {
      const rows = board({ boxes: [box('outer', 0, 0, 500, 160), box('inner', 20, 30, 300, 100, 'outer')] });
      const at = stackInBox(rows, 'inner', SIZE)!;
      const innerH = BOX_PADDING_TOP + CARD_HEIGHT + BOX_PADDING_BOTTOM;
      expect(at.grown).toEqual([
        { id: 'inner', x: 20, y: 30, w: 300, h: innerH },
        { id: 'outer', x: 0, y: 0, w: 500, h: 30 + innerH + BOX_PADDING_BOTTOM },
      ]);
      const roomy = stackInBox(board({ boxes: [box('outer', 0, 0, 500, 600), box('inner', 20, 30, 300, 100, 'outer')] }), 'inner', SIZE)!;
      expect(roomy.grown.map((one) => one.id)).toEqual(['inner']);
    });

    it('is no answer for a box the board does not hold', () => {
      expect(stackInBox(board({}), 'gone', SIZE)).toBeNull();
    });
  });
});
