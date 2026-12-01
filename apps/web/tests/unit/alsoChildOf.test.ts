import { afterEach, describe, expect, it } from 'vitest';
import type { ChildRow, Item } from '@cockpit/shared';
import { alsoChildOf } from '../../src/topFiling';
import { VERB, TAB, explanation } from '../../src/filingWords';
import { answerAboutStages, forgetStageQuestion } from '../../src/stageQuestion';
import type { Undoable } from '../../src/undo';

const item = (id: string, title: string) => ({ id, title }) as Item;
const PARENT = item('parent', 'Launch plan');
const BART = item('bart', 'Reply to Bart');
const LISA = item('lisa', 'Reply to Lisa');

function run(items: readonly Item[], held: ChildRow[] = [], world: Record<string, unknown> = {}) {
  const sent: { name: string; payload: Record<string, unknown> }[] = [];
  const offered: Undoable[] = [];
  alsoChildOf(
    {
      workspaceId: 'ws',
      send: (args) => {
        sent.push(args as never);
        return Promise.resolve({ applied: true });
      },
      offerToUndo: (change) => offered.push(change),
      data: { children: held, items: [], filings: [], panels: [], stageLists: [], ...world } as never,
    },
    PARENT,
    items,
  );
  return { sent, offered };
}

afterEach(() => forgetStageQuestion());

describe('Panels', () => {
  describe('Also show on… as a child of an Item adds it there, stays where it is, and Undo takes off only what was added', () => {
    it('adds each Item picked that is not in it yet, in one change, and says so', () => {
      const { sent, offered } = run([BART, LISA], [{ parentId: 'parent', childId: 'lisa' } as ChildRow]);

      expect(sent.map((one) => one.name)).toEqual(['add_children']);
      expect(sent[0]!.payload).toMatchObject({ parentId: 'parent', childIds: ['bart'] });
      expect(offered[0]!.what).toBe('“Reply to Bart” is also a child of Launch plan');
    });

    it('says how many for several, and sends nothing where all are in it already', () => {
      expect(run([BART, LISA]).offered[0]!.what).toBe('2 Items are also children of Launch plan');
      const none = run([BART], [{ parentId: 'parent', childId: 'bart' } as ChildRow]);
      expect(none.sent).toEqual([]);
      expect(none.offered).toEqual([]);
    });

    it('takes each added Item out of it again with Undo, and leaves the one that was in it already', async () => {
      const { sent, offered } = run([BART, LISA], [{ parentId: 'parent', childId: 'lisa' } as ChildRow]);

      await offered[0]!.undo!();

      expect(sent.map((one) => one.name)).toEqual(['add_children', 'remove_child']);
      expect(sent[1]!.payload).toMatchObject({ parentId: 'parent', childId: 'bart' });
    });

    it('sends the Items in changes of at most 50, and one Undo takes every one of them out again', async () => {
      const many = Array.from({ length: 120 }, (_, n) => item(`child-${n}`, `Child ${n}`));
      const { sent, offered } = run(many);

      expect(sent.map((one) => (one.payload.childIds as string[]).length)).toEqual([50, 50, 20]);
      expect(offered).toHaveLength(1);
      await offered[0]!.undo!();
      expect(sent.filter((one) => one.name === 'remove_child')).toHaveLength(120);
    });

    describe('an Item with a stage loses it inside a parent, so that is asked first and Undo sets it again', () => {
      const STAGED = { ...item('staged', 'Offsite'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
      const world = {
        items: [STAGED],
        filings: [{ panelId: 'p', itemId: 'staged', position: 0 }],
        panels: [{ id: 'p', dashboardId: 'd', name: 'Quiz', kind: 'items', stageListId: 'quiz' }],
        stageLists: [{ id: 'quiz', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] }],
      };

      it('sends nothing until Continue, and nothing at all on Cancel', async () => {
        const waiting = run([STAGED], [], world);
        expect(waiting.sent).toEqual([]);
        answerAboutStages(false);
        await Promise.resolve();
        expect(waiting.sent).toEqual([]);
        expect(waiting.offered).toEqual([]);
      });

      it('adds it after Continue, and Undo takes it out and sets the stage again', async () => {
        const going = run([STAGED], [], world);
        answerAboutStages(true);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(going.sent.map((one) => one.name)).toEqual(['add_children']);

        await going.offered[0]!.undo!();

        expect(going.sent.map((one) => one.name)).toEqual(['add_children', 'remove_child', 'set_started']);
        expect(going.sent[2]!.payload).toMatchObject({ itemId: 'staged', started: true, stageId: 'beslist' });
      });
    });
  });
});

describe('Inbox', () => {
  describe('each way of placing an Item has one name wherever it is said', () => {
    it.each([
      { way: 'panel' as const, tab: 'On a Panel', verb: 'On', several: 'They go on the Panel you pick', one: 'It goes on the Panel you pick' },
      { way: 'parent' as const, tab: 'Child of an Item', verb: 'Child of', several: 'They become children of the Item you pick', one: 'It becomes a child of the Item you pick' },
      {
        way: 'merge' as const,
        tab: 'Merge into an Item',
        verb: 'Merge into',
        several: 'Their words are added below the description of the Item you pick',
        one: 'Its words are added below the description of the Item you pick',
      },
    ])('$tab: $verb in a chip, and its explanation for one Item and for several', ({ way, tab, verb, several, one }) => {
      expect(TAB[way]).toBe(tab);
      expect(VERB[way]).toBe(verb);
      expect(explanation(way, 'file', false)).toBe(one);
      expect(explanation(way, 'move', true)).toBe(several);
    });

    it('says Also show on… leaves the Item where it is, and has no sentence for a merge', () => {
      expect(explanation('panel', 'also', false)).toBe('It also shows on the Panel you pick, and stays where it is');
      expect(explanation('parent', 'also', true)).toBe('They also become children of the Item you pick, and stay where they are');
      expect(explanation('merge', 'also', false)).toBe('');
    });
  });
});
