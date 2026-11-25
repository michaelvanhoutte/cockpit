import { describe, expect, it } from 'vitest';
import { listHoldingStage, offeredListIdsOf, oneFlowClears, stageRefusal, type OneFlowFacts } from '../../../src/domain/one-flow.js';

const facts = (over: Partial<OneFlowFacts>): OneFlowFacts => ({ stageId: 'beslist', stageListId: 'quiz-list', parents: [], offeredListIds: ['quiz-list'], ...over });

describe('Panels', () => {
  describe('an Item keeps a stage only while it is outside every parent and a Panel it is on offers the stage’s list', () => {
    it.each([
      { situation: 'inside a parent, with a stage', facts: facts({ parents: ['Categorie: Natuur'] }), clears: true },
      { situation: 'on two Panels sharing a list, a stage of that list', facts: facts({ offeredListIds: ['quiz-list', 'quiz-list'] }), clears: false },
      { situation: 'a stage of a list on none of its Panels', facts: facts({ offeredListIds: ['other-list'] }), clears: true },
      { situation: 'a stage no list holds any more', facts: facts({ stageListId: null }), clears: true },
      { situation: 'on no Panel, inside no parent, with no stage', facts: facts({ stageId: null, stageListId: null, offeredListIds: [] }), clears: false },
      { situation: 'inside a parent, with no stage', facts: facts({ stageId: null, stageListId: null, parents: ['Categorie: Natuur'] }), clears: false },
    ])('$situation', ({ facts: given, clears }) => {
      expect(oneFlowClears(given)).toBe(clears);
    });
  });

  describe('a stage refused on an Item is refused with a reason that names the parent', () => {
    it('names the parent a child is inside', () => {
      expect(stageRefusal('Quizantwoord', facts({ parents: ['Categorie: Natuur'] }))).toBe(
        'Quizantwoord is inside Categorie: Natuur, and an Item inside another has no stage.',
      );
    });

    it('names every parent where there are two', () => {
      expect(stageRefusal('Quizantwoord', facts({ parents: ['Natuur', 'Dieren'] }))).toContain('inside Natuur and Dieren');
    });

    it('says no Panel offers the stage where the Item is outside every parent', () => {
      expect(stageRefusal('Quizantwoord', facts({ offeredListIds: [] }))).toBe('Quizantwoord is on no Panel that offers that stage.');
    });

    it('refuses nothing for a stage a Panel of the Item offers', () => {
      expect(stageRefusal('Quizantwoord', facts({}))).toBeNull();
    });
  });

  describe('the lists an Item’s Panels offer leave out Filter panels and Panels without stages', () => {
    it('reads the lists of Panels of items, once each', () => {
      expect(
        offeredListIdsOf([
          { kind: 'items', stageListId: 'a' },
          { kind: 'items', stageListId: 'a' },
          { kind: 'items', stageListId: null },
          { kind: 'filter', stageListId: 'b' },
        ]),
      ).toEqual(['a']);
    });

    it('finds the list holding a deleted stage too', () => {
      const lists = [{ id: 'a', stages: [{ id: 's', name: 'S', deleted: true }], endings: [] }];
      expect(listHoldingStage('s', lists)).toBe('a');
      expect(listHoldingStage('x', lists)).toBeNull();
    });
  });
});
