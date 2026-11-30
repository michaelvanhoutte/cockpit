import { describe, expect, it } from 'vitest';
import { boxesParentsFirst, decideRemoval, decideRestore, linkComesBack, type NamedThing } from '../../../src/domain/board-removal.js';

/**
 * L1: what a Delete on a whiteboard's selection removes, and what its Undo
 * brings back, decided from the facts the store reads ("Whiteboard: Delete does
 * nothing on several selected cards, boxes and lines…", issue 2058). That the
 * store writes it in one transaction under one stamp is
 * tests/integration/http/whiteboard-delete.test.ts's.
 */

const thing = (kind: NamedThing['kind'], id: string, is: NamedThing['is']): NamedThing => ({ kind, id, is });

describe('Whiteboard', () => {
  describe('removing a selection', () => {
    it('removes the live ones of each kind, leaving out what is removed already and an id named twice', () => {
      expect(
        decideRemoval([thing('card', 'c1', 'live'), thing('card', 'c1', 'live'), thing('card', 'c2', 'removed'), thing('box', 'b1', 'live'), thing('link', 'l1', 'live'), thing('line', 'n1', 'live')]),
      ).toEqual({ removes: { cardIds: ['c1'], boxIds: ['b1'], linkIds: ['l1'], lineIds: ['n1'] } });
    });

    it('removes nothing, and refuses nothing, where all of it is removed already', () => {
      expect(decideRemoval([thing('card', 'c1', 'removed'), thing('line', 'n1', 'removed')])).toEqual({ removes: { cardIds: [], boxIds: [], linkIds: [], lineIds: [] } });
    });

    it.each([
      { situation: 'a card', foreign: thing('card', 'c9', 'foreign'), refused: { kind: 'card', id: 'c9' } },
      { situation: 'a box', foreign: thing('box', 'b9', 'foreign'), refused: { kind: 'box', id: 'b9' } },
      { situation: 'a link', foreign: thing('link', 'l9', 'foreign'), refused: { kind: 'link', id: 'l9' } },
      { situation: 'a line', foreign: thing('line', 'n9', 'foreign'), refused: { kind: 'line', id: 'n9' } },
    ])('refuses the whole change for $situation that is not that Panel’s', ({ foreign, refused }) => {
      expect(decideRemoval([thing('card', 'c1', 'live'), thing('line', 'n1', 'live'), foreign])).toEqual({ refused });
    });

    it('names the first refusal by kind, cards before lines', () => {
      expect(decideRemoval([thing('line', 'n9', 'foreign'), thing('card', 'c9', 'foreign')])).toEqual({ refused: { kind: 'card', id: 'c9' } });
    });
  });

  describe('Undo', () => {
    it('refuses a thing that is not on that Panel, removed or not, and nothing else', () => {
      expect(decideRestore([thing('card', 'c1', 'removed'), thing('box', 'b1', 'live')])).toBeNull();
      expect(decideRestore([thing('card', 'c1', 'removed'), thing('link', 'l9', 'foreign')])).toEqual({ refused: { kind: 'link', id: 'l9' } });
    });

    it('brings back a box before the boxes inside it, whatever order they were named in', () => {
      const boxes = [
        { id: 'deep', parentBoxId: 'inner' },
        { id: 'inner', parentBoxId: 'outer' },
        { id: 'outer', parentBoxId: null },
        { id: 'alone', parentBoxId: 'not-named' },
      ];
      const order = boxesParentsFirst(boxes);
      expect(order.indexOf('outer')).toBeLessThan(order.indexOf('inner'));
      expect(order.indexOf('inner')).toBeLessThan(order.indexOf('deep'));
      expect(order).toHaveLength(4);
    });

    it('does not loop on boxes that name each other', () => {
      expect(boxesParentsFirst([{ id: 'a', parentBoxId: 'b' }, { id: 'b', parentBoxId: 'a' }])).toHaveLength(2);
    });

    it.each([
      { situation: 'both Items are there and the two are not linked that way again', facts: { anItemDismissed: false, linkedAgain: false }, back: true },
      { situation: 'an Item has been dismissed', facts: { anItemDismissed: true, linkedAgain: false }, back: false },
      { situation: 'the two have been linked that way again', facts: { anItemDismissed: false, linkedAgain: true }, back: false },
    ])('brings a link back only where $situation', ({ facts, back }) => {
      expect(linkComesBack(facts)).toBe(back);
    });
  });
});
