import { describe, expect, it } from 'vitest';
import { addGreyedReason, filingsOffTheListOf, listHoldingStage, panelsAddWouldRefuse, panelsOfOtherLists, takesOffQuestion, offeredListIdsOf, oneFlowClears, panelsAnAutomaticFilingKeeps, reopenLanding, secondListRefusal, stageLosses, stageRefusal, type FlowPanel, type OneFlowFacts, type StageChange } from '../../../src/domain/one-flow.js';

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

  describe('a change that would clear an Item’s stage is found before it is sent', () => {
    const lists = [
      { id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] },
      { id: 'doing-list', stages: [{ id: 'doing', name: 'Doing', deleted: false }], endings: [] },
    ];
    const panels: FlowPanel[] = [
      { id: 'quiz', name: 'Quiz', kind: 'items', stageListId: 'quiz-list' },
      { id: 'twin', name: 'Twin', kind: 'items', stageListId: 'quiz-list' },
      { id: 'plain', name: 'Plain', kind: 'items', stageListId: null },
      { id: 'other', name: 'Other', kind: 'items', stageListId: 'doing-list' },
    ];
    const staged: { id: string; title: string; stageId: string | null; startedAt: string | null; completedAt: string | null } = { id: 'offsite', title: 'Offsite', stageId: 'beslist', startedAt: '2026-11-22T10:00:00Z', completedAt: null };
    const unstaged: typeof staged = { id: 'free', title: 'Free', stageId: null, startedAt: null, completedAt: null };
    const base = { items: [staged, unstaged], filings: [{ itemId: 'offsite', panelId: 'quiz' }], panels, stageLists: lists, children: [] as { parentId: string; childId: string }[] };
    const losing = (change: StageChange, over: Partial<typeof base> = {}, itemIds = ['offsite']) =>
      stageLosses({ ...base, ...over, itemIds, change }).map((loss) => `${loss.label}:${loss.stage}:${loss.panel}`);

    it.each<{ situation: string; change: StageChange; over?: Partial<typeof base>; loses: string[] }>([
      { situation: 'put inside a parent', change: { kind: 'inside', parent: 'Natuur' }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'moved to a Panel without stages', change: { kind: 'filing', leaves: ['quiz'], arrives: ['plain'] }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'moved to the Inbox', change: { kind: 'filing', leaves: 'every' }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'moved to a Panel sharing its list', change: { kind: 'filing', leaves: ['quiz'], arrives: ['twin'] }, loses: [] },
      { situation: 'taken off one of two Panels sharing its list', change: { kind: 'filing', leaves: ['quiz'] }, over: { filings: [{ itemId: 'offsite', panelId: 'quiz' }, { itemId: 'offsite', panelId: 'twin' }] }, loses: [] },
      { situation: 'taken off its last Panel of the list', change: { kind: 'filing', leaves: ['quiz'] }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'its Panel deleted', change: { kind: 'panel-gone', panelIds: ['quiz'] }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'a Panel it is on that has other Panels of the list deleted', change: { kind: 'panel-gone', panelIds: ['twin'] }, loses: [] },
      { situation: 'every Panel of its list deleted together, as a Dashboard goes', change: { kind: 'panel-gone', panelIds: ['quiz', 'twin'] }, over: { filings: [{ itemId: 'offsite', panelId: 'quiz' }, { itemId: 'offsite', panelId: 'twin' }] }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'its Panel switched to another list', change: { kind: 'panel-stages', panelId: 'quiz', stageListId: 'doing-list' }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'its Panel switched to no stages', change: { kind: 'panel-stages', panelId: 'quiz', stageListId: null }, loses: ['Offsite:Beslist:Quiz'] },
      { situation: 'its Panel kept on the same list', change: { kind: 'panel-stages', panelId: 'quiz', stageListId: 'quiz-list' }, loses: [] },
      { situation: 'a Panel it is not on switched', change: { kind: 'panel-stages', panelId: 'other', stageListId: null }, loses: [] },
    ])('$situation', ({ change, over, loses }) => {
      expect(losing(change, over)).toEqual(loses);
    });

    it('asks nothing of an Item with no stage', () => {
      expect(losing({ kind: 'inside', parent: 'Natuur' }, {}, ['free'])).toEqual([]);
    });

    it('asks nothing of a finished Item, whose stored stage, if a row closed before closing cleared it has one, is never read', () => {
      expect(losing({ kind: 'inside', parent: 'Natuur' }, { items: [{ ...staged, completedAt: '2026-11-23T10:00:00Z' }] })).toEqual([]);
    });

    it('asks nothing of an Item already inside a parent', () => {
      expect(losing({ kind: 'inside', parent: 'Natuur' }, { children: [{ parentId: 'x', childId: 'offsite' }] })).toEqual([]);
    });

    it('names every Item that loses one, once, in the order given', () => {
      const second = { id: 'plan', title: 'Plan', stageId: 'doing', startedAt: '2026-11-22T10:00:00Z', completedAt: null };
      const answer = stageLosses({
        ...base,
        items: [staged, second, unstaged],
        filings: [...base.filings, { itemId: 'plan', panelId: 'other' }],
        itemIds: ['plan', 'offsite', 'free', 'plan'],
        change: { kind: 'inside', parent: 'Natuur' },
      });
      expect(answer.map((loss) => loss.label)).toEqual(['Plan', 'Offsite']);
    });
  });
  describe('Add is not offered, and a save asks first, where an Item would be on two lists ("One flow per Item", issue 1994)', () => {
    const quiz: FlowPanel = { id: 'quiz', name: 'Quiz', kind: 'items', stageListId: 'quiz-list' };
    const twin: FlowPanel = { id: 'twin', name: 'Twin', kind: 'items', stageListId: 'quiz-list' };
    const tasks: FlowPanel = { id: 'tasks', name: 'Tasks', kind: 'items', stageListId: 'tasks-list' };
    const plain: FlowPanel = { id: 'plain', name: 'Plain', kind: 'items', stageListId: null };
    const filter: FlowPanel = { id: 'filter', name: 'Filter', kind: 'filter', stageListId: 'tasks-list' };

    it.each([
      { situation: 'another list', held: [quiz], target: tasks, says: "Offsite follows Quiz's stages, and an Item can be on one board with stages only." },
      { situation: 'a Panel sharing its list', held: [quiz], target: twin, says: null },
      { situation: 'a Panel without stages', held: [quiz], target: plain, says: null },
      { situation: 'a Filter, which is no flow', held: [quiz], target: filter, says: null },
      { situation: 'an Item on no staged Panel', held: [plain], target: tasks, says: null },
    ])('says why Add is greyed onto $situation, or nothing', ({ held, target, says }) => {
      expect(addGreyedReason('Offsite', held, target)).toBe(says);
    });

    it('names the Panels of other lists a move leaves, and the Panels adding would be refused on', () => {
      expect(panelsOfOtherLists([quiz, plain, tasks], twin).map((one) => one.id)).toEqual(['tasks']);
      expect(panelsAddWouldRefuse([quiz], [twin, tasks, plain, filter])).toEqual(['tasks']);
      expect(panelsAddWouldRefuse([plain], [tasks])).toEqual([]);
    });

    const items = [
      { id: 'a', title: 'Offsite' },
      { id: 'b', title: 'Plan' },
    ];

    it('finds the filings a Panel taking another list would leave on two lists, and none where it takes none', () => {
      const filings = [
        { itemId: 'a', panelId: 'twin' },
        { itemId: 'a', panelId: 'tasks' },
        { itemId: 'b', panelId: 'twin' },
        { itemId: 'b', panelId: 'plain' },
      ];
      const input = { panelId: 'twin', filings, panels: [twin, tasks, plain], items };

      expect(filingsOffTheListOf({ ...input, stageListId: 'tasks-list' })).toEqual([]);
      expect(filingsOffTheListOf({ ...input, stageListId: 'quiz-list' }).map((one) => [one.itemId, one.panelId])).toEqual([['a', 'tasks']]);
      expect(filingsOffTheListOf({ ...input, stageListId: null })).toEqual([]);
    });

    it('asks, naming the count and the other Panel', () => {
      const off = (itemId: string, label: string, panelName: string) => ({ itemId, label, panelId: panelName, panelName });
      expect(takesOffQuestion([])).toBeNull();
      expect(takesOffQuestion([off('a', 'Offsite', 'Psycholoog')])).toBe("Offsite here also follows Psycholoog's stages. Take it off Psycholoog?");
      expect(takesOffQuestion(['a', 'b', 'c', 'd'].map((id) => off(id, id, 'Psycholoog')))).toBe("4 Items here also follow Psycholoog's stages. Take them off Psycholoog?");
      expect(takesOffQuestion([off('a', 'A', 'Psycholoog'), off('b', 'B', 'Quiz')])).toBe('2 Items here also follow the stages of Psycholoog and Quiz. Take them off Psycholoog and Quiz?');
    });
  });
});

describe('Panels', () => {
  describe('a reopened Item lands at the step it names, else its list’s first live step where it had been started', () => {
    const live = (id: string) => ({ id, name: id, deleted: false });
    const gone = (id: string) => ({ id, name: id, deleted: true });
    const list = (...stages: ReturnType<typeof live>[]) => ({ id: 'quiz-list', stages, endings: [] });
    const reopened = (over: Partial<Parameters<typeof reopenLanding>[0]>) =>
      reopenLanding({ started: true, named: undefined, lists: [list(live('screen'), live('interview'), live('offer'))], offeredListIds: ['quiz-list'], inside: false, ...over });

    it.each([
      { situation: 'started before, its list has live steps', given: {}, lands: { started: true, stageId: 'screen' } },
      { situation: 'started before, its first step deleted', given: { lists: [list(gone('screen'), live('interview'))] }, lands: { started: true, stageId: 'interview' } },
      { situation: 'started before, every step deleted', given: { lists: [list(gone('screen'), gone('interview'))] }, lands: { started: true, stageId: null } },
      { situation: 'started before, on no Panel with stages', given: { offeredListIds: [] }, lands: { started: true, stageId: null } },
      { situation: 'started before, inside another Item', given: { inside: true }, lands: { started: true, stageId: null } },
      { situation: 'never started', given: { started: false }, lands: { started: false, stageId: null } },
      { situation: 'a live step named that its Panels offer', given: { named: 'offer' }, lands: { started: true, stageId: 'offer' } },
      { situation: 'a live step named, never started', given: { started: false, named: 'offer' }, lands: { started: true, stageId: 'offer' } },
      { situation: 'a step named that was deleted since', given: { lists: [list(live('screen'), gone('offer'))], named: 'offer' }, lands: { started: true, stageId: 'screen' } },
      { situation: 'a step named that no Panel of the Item offers', given: { lists: [list(live('screen')), { id: 'other', stages: [live('offer')], endings: [] }], named: 'offer' }, lands: { started: true, stageId: 'screen' } },
    ])('$situation', ({ given, lands }) => {
      expect(reopened(given)).toEqual(lands);
    });
  });
});
