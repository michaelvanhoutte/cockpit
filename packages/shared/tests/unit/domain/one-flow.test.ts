import { describe, expect, it } from 'vitest';
import { listHoldingStage, offeredListIdsOf, oneFlowClears, panelsAnAutomaticFilingKeeps, secondListRefusal, stageRefusal, type FlowPanel, type OneFlowFacts } from '../../../src/domain/one-flow.js';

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

const panel = (name: string, stageListId: string | null, kind: FlowPanel['kind'] = 'items'): FlowPanel => ({ id: name.toLowerCase(), name, kind, stageListId });

describe('Panels', () => {
  describe('an Item is filed on staged Panels of one list at most', () => {
    it.each([
      { situation: 'added to another list while on one', held: [panel('Quiz', 'quiz')], arriving: [panel('Tasks', 'tasks')], refusal: "Offsite follows Quiz's stages, and an Item can be on one board with stages only. Move it to Tasks instead." },
      { situation: 'added to a Panel sharing its list', held: [panel('Quiz', 'quiz')], arriving: [panel('Twin', 'quiz')], refusal: null },
      { situation: 'added to a Panel without stages', held: [panel('Quiz', 'quiz')], arriving: [panel('Plain', null)], refusal: null },
      { situation: 'added to a Filter panel that has a list left over', held: [panel('Quiz', 'quiz')], arriving: [panel('Soon', 'tasks', 'filter')], refusal: null },
      { situation: 'on a Panel without stages, added to a staged one', held: [panel('Plain', null)], arriving: [panel('Tasks', 'tasks')], refusal: null },
      { situation: 'on two lists already, reordered on the second', held: [panel('Quiz', 'quiz'), panel('Tasks', 'tasks')], arriving: [panel('Tasks', 'tasks')], refusal: null },
      { situation: 'on no Panel, naming two lists', held: [], arriving: [panel('Quiz', 'quiz'), panel('Tasks', 'tasks')], refusal: 'Quiz and Tasks follow different stages, and an Item can be on one board with stages only. Name one of them.' },
      { situation: 'on no Panel, naming a staged and a plain Panel', held: [], arriving: [panel('Quiz', 'quiz'), panel('Plain', null)], refusal: null },
    ])('$situation', ({ held, arriving, refusal }) => {
      expect(secondListRefusal('Offsite', held, arriving)).toBe(refusal);
    });
  });

  describe('a filing nobody typed keeps the first stage list named and every Panel without stages', () => {
    it.each([
      { situation: 'two lists and a plain Panel', panels: [panel('Quiz', 'quiz'), panel('Psycholoog', 'psy'), panel('Plain', null)], kept: ['Quiz', 'Plain'], skipped: ['Psycholoog'] },
      { situation: 'two Panels sharing a list', panels: [panel('Quiz', 'quiz'), panel('Twin', 'quiz')], kept: ['Quiz', 'Twin'], skipped: [] },
      { situation: 'only plain Panels', panels: [panel('A', null), panel('B', null)], kept: ['A', 'B'], skipped: [] },
      { situation: 'none', panels: [], kept: [], skipped: [] },
      { situation: 'a plain Panel ahead of two lists', panels: [panel('Plain', null), panel('Psycholoog', 'psy'), panel('Quiz', 'quiz')], kept: ['Plain', 'Psycholoog'], skipped: ['Quiz'] },
    ])('$situation', ({ panels, kept, skipped }) => {
      const answer = panelsAnAutomaticFilingKeeps(panels);
      expect(answer.kept.map((one) => one.name)).toEqual(kept);
      expect(answer.skipped.map((one) => one.name)).toEqual(skipped);
    });

    it('puts the list the Item is on already before any named', () => {
      const answer = panelsAnAutomaticFilingKeeps([panel('Psycholoog', 'psy'), panel('Quiz', 'quiz')], [panel('Quiz', 'quiz')]);
      expect(answer.kept.map((one) => one.name)).toEqual(['Quiz']);
      expect(answer.skipped.map((one) => one.name)).toEqual(['Psycholoog']);
    });
  });
});
