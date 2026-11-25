import { describe, expect, it, vi } from 'vitest';
import type { StageLoss, WorkspaceSnapshot } from '@cockpit/shared';
import { addGreyedFor, andTheirStages, cannotAddOn, leavingWithOtherLists, lossesOf, putStagesBack, selectionLosses, stageLossLine, stageListAfterSaving, withStagesSettled } from '../../src/stageLoss';
import { afterAsking, answerAboutStages, askAboutStages, forgetStageQuestion } from '../../src/stageQuestion';

/**
 * F1: "One flow per Item: children on a board look as if they follow its
 * stages" (issue 1993): what a change that clears a stage says before it is made,
 * how it is drawn, and what Undo sends to put the stage back. That the store
 * clears the same stages is apps/api/tests/integration/http/one-flow.test.ts.
 */

const loss = (label: string, stage: string, panel: string | null = 'Quiz'): StageLoss => ({
  itemId: label.toLowerCase(),
  label,
  stageId: stage.toLowerCase(),
  stage,
  panel,
});

describe('Panels', () => {
  describe('the line a change says before it clears a stage', () => {
    it.each([
      {
        situation: 'one Item put inside a parent',
        losses: [loss('Offsite', 'Beslist')],
        how: { kind: 'inside', parent: 'Categorie: Natuur' },
        says: 'Putting Offsite inside Categorie: Natuur clears its stage Beslist.',
      },
      {
        situation: 'two Items put inside one parent, once for both',
        losses: [loss('Offsite', 'Beslist'), loss('Plan', 'Doing')],
        how: { kind: 'inside', parent: 'Natuur' },
        says: 'Putting Offsite and Plan inside Natuur clears their stages (Beslist, Doing).',
      },
      {
        situation: 'one Item moved off the last Panel of its stages',
        losses: [loss('Offsite', 'Beslist')],
        how: { kind: 'leaves' },
        says: 'Offsite leaves Beslist on Quiz.',
      },
      {
        situation: 'one Item whose Panel is not named',
        losses: [loss('Offsite', 'Beslist', null)],
        how: { kind: 'leaves' },
        says: 'Offsite leaves Beslist.',
      },
      {
        situation: 'five Items moved, counted rather than listed',
        losses: ['A', 'B', 'C', 'D', 'E'].map((name) => loss(name, 'Beslist')),
        how: { kind: 'leaves' },
        says: '5 Items leave their stages (Beslist).',
      },
      { situation: 'a Panel deleted under one Item', losses: [loss('Offsite', 'Beslist')], how: { kind: 'panel-gone' }, says: 'Offsite loses its stage Beslist.' },
      {
        situation: 'a Panel deleted under three',
        losses: ['A', 'B', 'C'].map((name) => loss(name, 'Beslist')),
        how: { kind: 'panel-gone' },
        says: '3 Items lose their stages (Beslist).',
      },
      {
        situation: 'Stages saved over four Items',
        losses: ['A', 'B', 'C', 'D'].map((name) => loss(name, 'Beslist')),
        how: { kind: 'panel-stages', panel: 'Quiz' },
        says: 'Saving these Stages clears the stages of 4 Items on Quiz (Beslist).',
      },
    ] as const)('$situation', ({ losses, how, says }) => {
      expect(stageLossLine(losses, how)).toBe(says);
    });

    it('is nothing where nothing is lost', () => {
      expect(stageLossLine([], { kind: 'leaves' })).toBeNull();
    });
  });

  describe('a stage the store clears is cleared on the drawn copy too', () => {
    const lists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] }];
    const quiz = { id: 'quiz', name: 'Quiz', kind: 'items', stageListId: 'quiz-list' };
    const plain = { id: 'plain', name: 'Plain', kind: 'items', stageListId: null };
    const staged = (id: string) => ({ id, title: id, stageId: 'beslist', startedAt: '2026-11-20T09:00:00.000Z', completedAt: null });
    const snapshot = (over: Record<string, unknown>) =>
      ({ items: [staged('offsite')], filings: [{ itemId: 'offsite', panelId: 'quiz' }], panels: [quiz, plain], children: [], stageLists: lists, ...over }) as unknown as WorkspaceSnapshot;
    const stageOf = (copy: WorkspaceSnapshot, id = 'offsite') => copy.items.find((item) => item.id === id)?.stageId;

    it('keeps a stage a Panel the Item is on still offers', () => {
      expect(stageOf(withStagesSettled(snapshot({}), new Set(['offsite'])))).toBe('beslist');
    });

    it.each([
      { situation: 'inside a parent', over: { children: [{ parentId: 'p', childId: 'offsite', position: 0 }] } },
      { situation: 'off every Panel', over: { filings: [] } },
      { situation: 'on a Panel without stages only', over: { filings: [{ itemId: 'offsite', panelId: 'plain' }] } },
    ])('clears it $situation', ({ over }) => {
      expect(stageOf(withStagesSettled(snapshot(over), new Set(['offsite'])))).toBeNull();
    });

    it('leaves a copy that holds no stage lists alone, but for an Item put inside a parent', () => {
      expect(stageOf(withStagesSettled(snapshot({ filings: [], stageLists: undefined }), new Set(['offsite'])))).toBe('beslist');
      const inside = { children: [{ parentId: 'p', childId: 'offsite', position: 0 }], stageLists: undefined };
      expect(stageOf(withStagesSettled(snapshot(inside), new Set(['offsite'])))).toBeNull();
    });

    it('leaves an Item the change did not touch alone', () => {
      expect(stageOf(withStagesSettled(snapshot({ filings: [] }), new Set(['someone else'])))).toBe('beslist');
    });
  });

  describe('a selection moved to a Panel loses a stage only for the Items the move takes off their list', () => {
    const lists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] }];
    const panels = [
      { id: 'quiz', name: 'Quiz', kind: 'items', stageListId: 'quiz-list', dashboardId: 'd' },
      { id: 'plain', name: 'Plain', kind: 'items', stageListId: null, dashboardId: 'd' },
      { id: 'elsewhere', name: 'Elsewhere', kind: 'items', stageListId: 'quiz-list', dashboardId: 'other' },
    ];
    const held = (filings: { itemId: string; panelId: string }[]) =>
      ({
        items: [{ id: 'offsite', title: 'Offsite', stageId: 'beslist', startedAt: '2026-11-20T09:00:00.000Z', completedAt: null }],
        filings,
        panels,
        children: [],
        stageLists: lists,
      }) as unknown as WorkspaceSnapshot;

    it('names it where the move leaves the Panel of its list', () => {
      expect(selectionLosses(held([{ itemId: 'offsite', panelId: 'quiz' }]), [{ id: 'offsite' }], 'plain', 'd').map((one) => one.label)).toEqual(['Offsite']);
    });

    it('names nothing where the Item is also on a Panel of its list on another Dashboard, which the move leaves alone', () => {
      expect(
        selectionLosses(
          held([
            { itemId: 'offsite', panelId: 'quiz' },
            { itemId: 'offsite', panelId: 'elsewhere' },
          ]),
          [{ id: 'offsite' }],
          'plain',
          'd',
        ),
      ).toEqual([]);
    });
  });

  describe('Undo sets the cleared stage again, behind the change’s own undo', () => {
    it('sends set_started at the stage left, once the change is undone', async () => {
      const order: string[] = [];
      const send = vi.fn((change: { name: string }) => {
        order.push(change.name);
        return Promise.resolve({});
      });

      await andTheirStages(
        async () => {
          order.push('undone');
        },
        send as never,
        'ws',
        [loss('Offsite', 'Beslist')],
      )();

      expect(order).toEqual(['undone', 'set_started']);
      expect(send.mock.calls[0]![0]).toMatchObject({ name: 'set_started', payload: { workspaceId: 'ws', itemId: 'offsite', started: true, stageId: 'beslist' } });
    });

    it('is the change’s own undo where no stage was lost', () => {
      const undo = vi.fn(() => Promise.resolve());

      expect(andTheirStages(undo, vi.fn() as never, 'ws', [])).toBe(undo);
    });

    it('sets nothing again where the change’s own undo was refused', async () => {
      const send = vi.fn(() => Promise.resolve({}));

      await expect(andTheirStages(() => Promise.reject(new Error('refused')), send as never, 'ws', [loss('Offsite', 'Beslist')])()).rejects.toThrow('refused');

      expect(send).not.toHaveBeenCalled();
    });

    it('sends one set_started for each Item', async () => {
      const send = vi.fn((_change: unknown) => Promise.resolve({}));

      await putStagesBack(send as never, 'ws', [loss('Offsite', 'Beslist'), loss('Plan', 'Doing')]);

      expect(send.mock.calls.map(([change]) => (change as { payload: { itemId: string } }).payload.itemId)).toEqual(['offsite', 'plan']);
    });
  });

  describe('the list a Panel follows once its Stages are saved', () => {
    const panels = [
      { id: 'jobs', stageListId: 'jobs-list' },
      { id: 'plain', stageListId: null },
    ];
    it.each([
      { situation: 'none', stages: { use: 'none' }, list: null },
      { situation: 'a list of its own', stages: { use: 'own', listId: 'mine', stages: [] }, list: 'mine' },
      { situation: 'the same as another Panel', stages: { use: 'same', panelId: 'jobs' }, list: 'jobs-list' },
      { situation: 'the same as a Panel with none', stages: { use: 'same', panelId: 'plain' }, list: null },
    ])('$situation', ({ stages, list }) => {
      expect(stageListAfterSaving(stages as never, panels)).toBe(list);
    });
  });

  describe('the question asked before a stage is cleared', () => {
    it('goes on after Continue and sends nothing after Cancel', async () => {
      forgetStageQuestion();
      const go = vi.fn();

      afterAsking('Offsite leaves Beslist on Quiz.', go);
      answerAboutStages(false);
      await Promise.resolve();
      expect(go).not.toHaveBeenCalled();

      afterAsking('Offsite leaves Beslist on Quiz.', go);
      answerAboutStages(true);
      await Promise.resolve();
      expect(go).toHaveBeenCalledOnce();
    });

    it('asks nothing where nothing is lost', () => {
      const go = vi.fn();

      afterAsking(null, go);

      expect(go).toHaveBeenCalledOnce();
    });

    it('answers an earlier question Cancel when another is asked, so one change at a time is asked about', async () => {
      forgetStageQuestion();
      const first = askAboutStages('one');
      const second = askAboutStages('two');

      answerAboutStages(true);

      expect(await first).toBe(false);
      expect(await second).toBe(true);
    });
  });

  describe('Add is greyed for an Item dropped on a Panel of another stage list ("One flow per Item", issue 1994)', () => {
    const item = (id: string, title: string) => ({ id, title });
    const held = {
      items: [item('offsite', 'Offsite'), item('plan', 'Plan')] as never,
      filings: [
        { itemId: 'offsite', panelId: 'quiz' },
        { itemId: 'plan', panelId: 'tasks' },
      ] as never,
      panels: [
        { id: 'quiz', name: 'Quiz', kind: 'items', stageListId: 'quiz-list' },
        { id: 'tasks', name: 'Tasks', kind: 'items', stageListId: 'tasks-list' },
        { id: 'twin', name: 'Twin', kind: 'items', stageListId: 'quiz-list' },
        { id: 'plain', name: 'Plain', kind: 'items', stageListId: null },
      ] as never,
    };

    it.each([
      { onto: 'tasks', says: "Offsite follows Quiz's stages, and an Item can be on one board with stages only." },
      { onto: 'twin', says: null },
      { onto: 'plain', says: null },
      { onto: 'quiz', says: null },
    ])('Offsite dropped on $onto', ({ onto, says }) => {
      expect(addGreyedFor(held, [item('offsite', 'Offsite')], onto)).toBe(says);
    });

    it('names the first Item of a selection it applies to', () => {
      expect(addGreyedFor(held, [item('plan', 'Plan'), item('offsite', 'Offsite')], 'twin')).toBe("Plan follows Tasks's stages, and an Item can be on one board with stages only.");
    });

    it('adds every Panel of another list to what a move leaves, and nothing where no Panel to leave was named', () => {
      expect(leavingWithOtherLists(held, 'offsite', 'tasks', ['plain'])).toEqual(['plain', 'quiz']);
      expect(leavingWithOtherLists(held, 'offsite', 'tasks', undefined)).toBeUndefined();
      expect(leavingWithOtherLists(held, 'offsite', 'twin', ['quiz'])).toEqual(['quiz']);
    });

    it('leaves out of Also show on… the Panels of the other list, and nothing for an Item on no staged Panel', () => {
      expect(cannotAddOn(held, 'offsite')).toEqual(['tasks']);
      expect(cannotAddOn({ ...held, filings: [] }, 'offsite')).toEqual([]);
    });
  });

  describe('what a change would clear is read from the Workspace the screen holds', () => {
    it('is nothing before the Workspace has arrived', () => {
      expect(lossesOf(undefined, ['offsite'], { kind: 'inside', parent: 'Natuur' })).toEqual([]);
    });
  });
});
