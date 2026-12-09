import { describe, expect, it } from 'vitest';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../src/api/queries';
import {
  putBackAfterDragOut,
  putBackFromACombine,
  putBackFromARowDrop,
  putBackInParentsAt,
  putItBackOn,
  putSeveralBack,
  putSeveralBackInParents,
  type RowDropWas,
} from '../../src/puttingBack';

/**
 * F1: what Undo sends for a drop onto a row, which puts back both halves
 * ("Drag to nest in Panels and the Inbox", issue 1857).
 */

const [CHAPTER_3, CHAPTER_4, STORM, FERRY] = ['i-chapter-3', 'i-chapter-4', 'i-storm', 'i-ferry'];
const SCENES = 'p-scenes';

/** Undo run against the Workspace as the drop left it, answering every change. */
async function undo(was: RowDropWas, now: Partial<WorkspaceSnapshot>): Promise<CommandArgs[]> {
  const sent: CommandArgs[] = [];
  await putBackFromARowDrop(
    {
      workspaceId: 'ws-work',
      send: (change) => {
        sent.push(change);
        return Promise.resolve({ ok: true, applied: true });
      },
      latest: () => Promise.resolve({ items: [], filings: [], panels: [], children: [], ...now } as unknown as WorkspaceSnapshot),
    },
    was,
  );
  return sent;
}

describe('Panels', () => {
  describe('Undo of a drop onto a row puts back both halves', () => {
    it('puts an Item that left a parent back in it at its old place, leaving the new one, in one change', async () => {
      const sent = await undo(
        { target: CHAPTER_4, arrived: [STORM], parents: [{ parentId: CHAPTER_3, itemIds: [STORM], was: [FERRY, STORM] }], panels: [] },
        { children: [{ parentId: CHAPTER_3, childId: FERRY, position: 0 }, { parentId: CHAPTER_4, childId: STORM, position: 0 }] },
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'put_inside',
        payload: {
          parentId: CHAPTER_3,
          childIds: [STORM],
          order: [FERRY, STORM],
          leaves: [{ itemId: STORM, parentId: CHAPTER_4 }],
        },
      });
    });

    it('files an Item that left a Panel on it again at its old place, and takes it out of the new parent, in one change', async () => {
      const sent = await undo(
        { target: CHAPTER_4, arrived: [STORM], parents: [], panels: [{ panelId: SCENES, itemIds: [STORM], was: [STORM, FERRY] }] },
        { filings: [{ panelId: SCENES, itemId: FERRY, position: 0 }] as never },
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'move_item_to_panel',
        payload: { itemId: STORM, panelId: SCENES, order: [STORM, FERRY], fromPanelIds: [SCENES], fromParentIds: [CHAPTER_4] },
      });
    });

    it('files an Item that left two Panels back on both, leaving the new parent once', async () => {
      const sent = await undo(
        {
          target: CHAPTER_4,
          arrived: [STORM],
          parents: [],
          panels: [
            { panelId: SCENES, itemIds: [STORM], was: [STORM] },
            { panelId: 'p-drafts', itemIds: [STORM], was: [STORM] },
          ],
        },
        {},
      );

      expect(sent.map((change) => [change.name, 'fromParentIds' in change.payload ? change.payload.fromParentIds : undefined])).toEqual([
        ['move_item_to_panel', [CHAPTER_4]],
        ['add_item_to_panel', undefined],
      ]);
    });

    it('takes an Item that was added, leaving nothing, out of the new parent only', async () => {
      const sent = await undo({ target: CHAPTER_4, arrived: [STORM], parents: [], panels: [] }, {});

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ name: 'remove_child', payload: { parentId: CHAPTER_4, childId: STORM } });
    });

    it('takes nothing out of the new parent for an Item that was inside it already', async () => {
      const sent = await undo(
        { target: CHAPTER_4, arrived: [], parents: [], panels: [{ panelId: SCENES, itemIds: [STORM], was: [STORM] }] },
        {},
      );

      expect(sent.map((change) => change.name)).toEqual(['add_item_to_panel']);
    });
  });
});

describe('Ordering', () => {
  describe('Undo of a reorder of a parent’s children puts them back in the order they held', () => {
    it('sends the order the parent held before, in one change that leaves nothing', async () => {
      const sent = await undo(
        { target: CHAPTER_4, arrived: [], reordered: { itemIds: [FERRY], was: [STORM, FERRY] }, parents: [], panels: [] },
        { children: [{ parentId: CHAPTER_4, childId: FERRY, position: 0 }, { parentId: CHAPTER_4, childId: STORM, position: 1 }] },
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'put_inside',
        payload: { parentId: CHAPTER_4, childIds: [FERRY], order: [STORM, FERRY], leaves: [] },
      });
    });
  });
});

describe('Panels', () => {
  describe('Undo of a Combine under a new parent puts everything back', () => {
    it('files them on their Panel again, takes them out of the new parent and dismisses it', async () => {
      const sent: CommandArgs[] = [];
      await putBackFromACombine(
        {
          workspaceId: 'ws-work',
          send: (change) => {
            sent.push(change);
            return Promise.resolve({ ok: true, applied: true });
          },
          latest: () =>
            Promise.resolve({
              items: [],
              panels: [],
              children: [
                { parentId: CHAPTER_4, childId: STORM, position: 0 },
                { parentId: CHAPTER_4, childId: FERRY, position: 1 },
              ],
              filings: [{ panelId: SCENES, itemId: CHAPTER_4, position: 0 }],
            } as unknown as WorkspaceSnapshot),
        },
        { target: CHAPTER_4, arrived: [STORM, FERRY], parents: [], panels: [{ panelId: SCENES, itemIds: [STORM, FERRY], was: [STORM, FERRY] }] },
      );

      expect(sent.map((change) => change.name)).toEqual(['move_item_to_panel', 'move_item_to_panel', 'set_dismissed']);
      expect(sent[0]).toMatchObject({
        payload: { itemId: STORM, panelId: SCENES, order: [STORM, CHAPTER_4], fromParentIds: [CHAPTER_4] },
      });
      expect(sent.at(-1)).toMatchObject({ payload: { itemId: CHAPTER_4, dismissed: true } });
    });
  });
});

describe('Panels', () => {
  describe('Undo of a filing puts an Item that was on no Panel back on none, leaving the Items holding it', () => {
    const latestWith = (children: WorkspaceSnapshot['children'], cards: { itemId: string }[] = []) => ({
      workspaceId: 'ws-work',
      latest: () => Promise.resolve({ items: [], panels: [], children, whiteboards: { cards }, filings: [{ panelId: SCENES, itemId: STORM, position: 0 }] } as unknown as WorkspaceSnapshot),
    });

    it.each([
      { situation: 'inside an Item: taken off the Panel, and still inside it', children: [{ parentId: CHAPTER_3, childId: STORM, position: 0 }], cards: [] as { itemId: string }[], sends: [{ name: 'remove_item_from_panel', payload: { itemId: STORM, panelId: SCENES } }] },
      { situation: 'inside no Item: moved to the Inbox', children: [], cards: [] as { itemId: string }[], sends: [{ name: 'move_item_to_panel', payload: { itemId: STORM, panelId: null, order: [] } }] },
      { situation: 'held only by a card on a whiteboard: taken off the Panel, and its card stays', children: [], cards: [{ itemId: STORM }], sends: [{ name: 'remove_item_from_panel', payload: { itemId: STORM, panelId: SCENES } }] },
    ])('$situation', async ({ children, cards, sends }) => {
      const sent: CommandArgs[] = [];
      const send = (change: CommandArgs) => {
        sent.push(change);
        return Promise.resolve({ ok: true, applied: true });
      };

      await putItBackOn({ ...latestWith(children, cards), send }, { id: STORM } as Item, []);
      expect(sent).toMatchObject(sends);

      sent.length = 0;
      await putSeveralBack({ ...latestWith(children, cards), send }, [{ id: STORM } as Item], new Map());
      expect(sent).toMatchObject(sends);
    });
  });
});

describe('Panels', () => {
  describe('Undo of a move to the Inbox puts an Item back inside each parent where it was', () => {
    const X = 'i-x';
    /** Undo against a copy that draws each put-back the moment it is handed over, as the screen does. */
    async function undo(holds: Record<string, string[]>, left: { childId: string; parents: { parentId: string; was: string[] }[] }[]) {
      const sent: CommandArgs[] = [];
      const rows = () =>
        Object.entries(holds).flatMap(([parentId, ids]) => ids.map((childId, position) => ({ parentId, childId, position })));
      await putSeveralBackInParents(
        {
          workspaceId: 'ws-work',
          send: (change) => {
            sent.push(change);
            if (change.name === 'put_inside') holds[change.payload.parentId] = [...change.payload.order];
            return Promise.resolve({ ok: true, applied: true });
          },
          latest: () => Promise.resolve({ items: [], filings: [], panels: [], children: rows() } as unknown as WorkspaceSnapshot),
        },
        left,
      );
      return sent;
    }

    it.each([
      {
        situation: 'one Item, at its old place rather than at the end',
        holds: { [CHAPTER_3]: [FERRY] },
        left: [{ childId: STORM, parents: [{ parentId: CHAPTER_3, was: [STORM, FERRY] }] }],
        orders: [[STORM, FERRY]],
      },
      {
        situation: 'one Item in each of two parents',
        holds: { [CHAPTER_3]: [FERRY], [CHAPTER_4]: [X] },
        left: [{ childId: STORM, parents: [{ parentId: CHAPTER_3, was: [FERRY, STORM] }, { parentId: CHAPTER_4, was: [STORM, X] }] }],
        orders: [[FERRY, STORM], [STORM, X]],
      },
      {
        situation: 'two Items into one parent, the second ordered with the first already back',
        holds: { [CHAPTER_3]: [X] },
        left: [
          { childId: STORM, parents: [{ parentId: CHAPTER_3, was: [STORM, X, FERRY] }] },
          { childId: FERRY, parents: [{ parentId: CHAPTER_3, was: [STORM, X, FERRY] }] },
        ],
        orders: [[STORM, X], [STORM, X, FERRY]],
      },
      {
        situation: 'one Item into a parent that gained another since, which goes after it',
        holds: { [CHAPTER_3]: [FERRY, X] },
        left: [{ childId: STORM, parents: [{ parentId: CHAPTER_3, was: [STORM, FERRY] }] }],
        orders: [[STORM, FERRY, X]],
      },
    ])('$situation', async ({ holds, left, orders }) => {
      const sent = await undo(holds, left);

      expect(sent.map((change) => change.name)).toEqual(orders.map(() => 'put_inside'));
      expect(sent.map((change) => (change.payload as { order: string[] }).order)).toEqual(orders);
    });
  });
});

describe('Panels', () => {
  describe('Undo of a drag out puts the Item back inside its parent at its old place', () => {
    it('puts it back where it was among the parent’s children, whatever the parent has gained since', async () => {
      const sent: CommandArgs[] = [];
      await putBackInParentsAt(
        {
          workspaceId: 'ws-work',
          send: (change) => {
            sent.push(change);
            return Promise.resolve({ ok: true, applied: true });
          },
          latest: () =>
            Promise.resolve({ children: [{ parentId: CHAPTER_3, childId: FERRY, position: 0 }, { parentId: CHAPTER_3, childId: 'i-new', position: 1 }] } as unknown as WorkspaceSnapshot),
        },
        STORM,
        [{ parentId: CHAPTER_3, was: [STORM, FERRY] }],
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'put_inside',
        payload: { parentId: CHAPTER_3, childIds: [STORM], order: [STORM, FERRY, 'i-new'], leaves: [] },
      });
    });
  });
});

describe('Panels', () => {
  describe('Undo of a drag out onto a Panel never goes through the Inbox', () => {
    async function undoDragOut(before: { panelId: string; order: string[] }[]) {
      const sent: CommandArgs[] = [];
      await putBackAfterDragOut(
        {
          workspaceId: 'ws-work',
          send: (change) => {
            sent.push(change);
            return Promise.resolve({ ok: true, applied: true });
          },
          latest: () => Promise.resolve({ children: [], filings: [{ panelId: SCENES, itemId: FERRY, position: 0 }, { panelId: SCENES, itemId: STORM, position: 1 }] } as unknown as WorkspaceSnapshot),
        },
        STORM,
        { parents: [{ parentId: CHAPTER_3, was: [STORM] }], panelId: SCENES, before },
      );
      return sent;
    }

    it('puts it inside first, then takes it off the Panel it landed on', async () => {
      const sent = await undoDragOut([]);

      expect(sent.map((change) => change.name)).toEqual(['put_inside', 'remove_item_from_panel']);
    });

    it('files it on again at its old place where it was on the Panel before', async () => {
      const sent = await undoDragOut([{ panelId: SCENES, order: [FERRY, STORM] }]);

      expect(sent.map((change) => change.name)).toEqual(['put_inside', 'add_item_to_panel']);
      expect(sent[1]).toMatchObject({ payload: { panelId: SCENES, order: [FERRY, STORM] } });
    });
  });
});
