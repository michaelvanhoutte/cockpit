import { describe, expect, it } from 'vitest';
import { NOTHING_PICKED, type Selection } from '../../../src/selection';
import { afterSelectingOnTheBoard } from '../../../src/whiteboard/boardSelection';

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
      { situation: 'nothing selected, the empty board clicked', was: picking('ferry') },
    ])('ends the pick when $situation', ({ was }) => {
      expect(afterSelectingOnTheBoard(was, [], DRAWN)).toBe(NOTHING_PICKED);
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
});
