import { describe, expect, it } from 'vitest';
import { NOTHING_PICKED, type Selection } from '../../../src/selection';
import { NO_LINES, afterClickingALine, afterSelectingOnTheBoard, linesInside, segmentTouches, stillDrawn, withLines } from '../../../src/whiteboard/boardSelection';

/**
 * F1: what is selected on an opened whiteboard is the Dashboard's pick ("Whiteboard:
 * an Item picked on a Panel isn't marked on the whiteboard and opening or closing the
 * board drops the pick: keep it picked and focused across both", issue 2025), decided
 * away from the canvas. That a card selected on the real board writes it, and the
 * fill it draws, only a browser shows (tests/e2e/whiteboard-selection.test.ts).
 */

const picking = (...ids: string[]): Selection => ({ picked: new Set(ids), reachingFrom: ids.at(-1) ?? null });
/** The Items this board has a card of. */
const DRAWN = new Set(['ferry', 'storm', 'harbour']);

describe('Whiteboard', () => {
  describe('what is selected on an opened whiteboard is the Dashboard’s pick', () => {
    it.each([
      { situation: 'one card selected', was: NOTHING_PICKED, selected: ['ferry'], picked: ['ferry'], last: 'ferry' },
      { situation: 'two cards selected, the later one last', was: NOTHING_PICKED, selected: ['ferry', 'storm'], picked: ['ferry', 'storm'], last: 'storm' },
      { situation: 'another card selected where a row was picked', was: picking('ferry'), selected: ['storm'], picked: ['storm'], last: 'storm' },
      { situation: 'a card added to the ones picked', was: picking('ferry'), selected: ['ferry', 'storm'], picked: ['ferry', 'storm'], last: 'storm' },
    ])('picks the Items of the cards selected: $situation', ({ was, selected, picked, last }) => {
      const next = afterSelectingOnTheBoard(was, selected, DRAWN);

      expect([...next.picked]).toEqual(picked);
      expect(next.reachingFrom).toBe(last);
    });

    it.each([
      { situation: 'only a box selected, which is no Item and so no card', was: picking('ferry', 'storm') },
      { situation: 'only arrows and free lines selected, which are no Item either', was: picking('ferry', 'storm') },
      { situation: 'nothing selected, the empty board clicked', was: picking('ferry') },
    ])('ends the pick when $situation', ({ was }) => {
      expect(afterSelectingOnTheBoard(was, [], DRAWN)).toBe(NOTHING_PICKED);
    });

    it('picks the Item of the card selected beside lines, and nothing else', () => {
      // Lines are never passed in: the board hands over the cards it has selected, and a line is none.
      const next = afterSelectingOnTheBoard(NOTHING_PICKED, ['ferry'], DRAWN);

      expect([...next.picked]).toEqual(['ferry']);
    });

    it.each([
      { situation: 'the cards selected are the ones the pick selects', was: picking('ferry', 'storm'), selected: ['ferry', 'storm'] },
      { situation: 'the same cards in another order', was: picking('ferry', 'storm'), selected: ['storm', 'ferry'] },
      { situation: 'a pick holding an Item with no card here, beside the card it selects', was: picking('elsewhere', 'ferry'), selected: ['ferry'] },
      { situation: 'a pick of Items with no card here, and no card selected', was: picking('elsewhere'), selected: [] },
      { situation: 'nothing picked and nothing selected', was: NOTHING_PICKED, selected: [] },
    ])('leaves the pick as it is, including Items with no card here: $situation', ({ was, selected }) => {
      expect(afterSelectingOnTheBoard(was, selected, DRAWN)).toBe(was);
    });
  });

  describe('a card added to the board’s selection adds to the pick, and the last picked Item is the one added', () => {
    it('makes the Item added last, though its card is earlier in board order', () => {
      // Storm clicked, then Ferry added with Ctrl: the board lists its cards as Ferry, Storm.
      const next = afterSelectingOnTheBoard(picking('storm'), ['ferry', 'storm'], DRAWN);

      expect([...next.picked]).toEqual(['storm', 'ferry']);
      expect(next.reachingFrom).toBe('ferry');
    });

    it('keeps the picked Items that have no card here when a card is added', () => {
      const next = afterSelectingOnTheBoard(picking('elsewhere', 'ferry'), ['ferry', 'storm'], DRAWN);

      expect([...next.picked]).toEqual(['elsewhere', 'ferry', 'storm']);
      expect(next.reachingFrom).toBe('storm');
    });

    it.each([
      { situation: 'a plain click on another card', was: picking('elsewhere', 'ferry'), selected: ['storm'], picked: ['storm'] },
      { situation: 'a rectangle round other cards', was: picking('elsewhere', 'ferry'), selected: ['storm', 'harbour'], picked: ['storm', 'harbour'] },
      { situation: 'a card of the pick let go of, the rest kept', was: picking('elsewhere', 'ferry', 'storm'), selected: ['ferry'], picked: ['ferry'] },
      { situation: 'a card clicked where the pick holds Items with no card here and none selected', was: picking('elsewhere'), selected: ['storm'], picked: ['storm'] },
    ])('replaces the pick on $situation', ({ was, selected, picked }) => {
      expect([...afterSelectingOnTheBoard(was, selected, DRAWN).picked]).toEqual(picked);
    });

    it('keeps what a Shift-click reaches back from while it is still selected, when nothing was added', () => {
      const was: Selection = { picked: new Set(['ferry', 'storm', 'harbour']), reachingFrom: 'storm' };

      expect(afterSelectingOnTheBoard(was, ['ferry', 'storm'], DRAWN).reachingFrom).toBe('storm');
      expect(afterSelectingOnTheBoard(was, ['ferry', 'harbour'], DRAWN).reachingFrom).toBe('harbour');
    });
  });

  describe('arrows and free lines are selected as cards are', () => {
    it('a click selects a line alone, and lets go of the one selected before', () => {
      const first = afterClickingALine(NO_LINES, { kind: 'link', id: 'a1' }, false);
      const second = afterClickingALine(first, { kind: 'line', id: 'f1' }, false);

      expect([[...first.links], [...first.lines]]).toEqual([['a1'], []]);
      expect([[...second.links], [...second.lines]]).toEqual([[], ['f1']]);
    });

    it('Shift, Ctrl or Cmd adds a line to the lines selected, and a second one takes it out', () => {
      const both = afterClickingALine(afterClickingALine(NO_LINES, { kind: 'link', id: 'a1' }, false), { kind: 'line', id: 'f1' }, true);
      const without = afterClickingALine(both, { kind: 'link', id: 'a1' }, true);

      expect([[...both.links], [...both.lines]]).toEqual([['a1'], ['f1']]);
      expect([[...without.links], [...without.lines]]).toEqual([[], ['f1']]);
    });

    it('adds a rectangle’s lines to the ones already selected, for a rectangle drawn with a modifier held', () => {
      const held = afterClickingALine(NO_LINES, { kind: 'link', id: 'a1' }, false);
      const both = withLines(held, { links: new Set(['a2']), lines: new Set(['f1']) });

      expect([[...both.links], [...both.lines]]).toEqual([['a1', 'a2'], ['f1']]);
    });

    it('lets go of a line removed meanwhile, and keeps the object when none went', () => {
      const selected = afterClickingALine(afterClickingALine(NO_LINES, { kind: 'link', id: 'a1' }, false), { kind: 'line', id: 'f1' }, true);

      expect(stillDrawn(selected, new Set(['a1']), new Set(['f1']))).toBe(selected);
      const trimmed = stillDrawn(selected, new Set(), new Set(['f1']));
      expect([[...trimmed.links], [...trimmed.lines]]).toEqual([[], ['f1']]);
    });
  });

  describe('a rectangle takes in the lines any part of which is inside it', () => {
    const box = { left: 10, top: 10, right: 50, bottom: 50 };

    it.each([
      { situation: 'one end inside', a: { x: 20, y: 20 }, b: { x: 200, y: 200 }, touches: true },
      { situation: 'both ends inside', a: { x: 20, y: 20 }, b: { x: 40, y: 40 }, touches: true },
      { situation: 'crossing it with both ends outside', a: { x: 0, y: 30 }, b: { x: 100, y: 30 }, touches: true },
      { situation: 'a diagonal crossing a corner', a: { x: 0, y: 40 }, b: { x: 20, y: 0 }, touches: true },
      { situation: 'passing beside it', a: { x: 0, y: 0 }, b: { x: 100, y: 5 }, touches: false },
      { situation: 'a diagonal missing the corner', a: { x: 0, y: 15 }, b: { x: 15, y: 0 }, touches: false },
      { situation: 'ending short of it', a: { x: 100, y: 30 }, b: { x: 60, y: 30 }, touches: false },
    ])('$situation: $touches', ({ a, b, touches }) => {
      expect(segmentTouches(a, b, box)).toBe(touches);
    });

    it('sorts the lines it takes in into arrows and free lines', () => {
      const taken = linesInside(box, [
        { kind: 'link', id: 'a1', a: { x: 0, y: 30 }, b: { x: 100, y: 30 } },
        { kind: 'link', id: 'a2', a: { x: 0, y: 0 }, b: { x: 100, y: 5 } },
        { kind: 'line', id: 'f1', a: { x: 20, y: 20 }, b: { x: 30, y: 30 } },
      ]);

      expect([[...taken.links], [...taken.lines]]).toEqual([['a1'], ['f1']]);
    });
  });
});
