import { describe, expect, it } from 'vitest';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../src/api/queries';
import { CommandRefused } from '../../src/api/client';
import type { Undoable } from '../../src/undo';
import { takenOutBeside } from '../../src/draggingOut';

/**
 * F1: what *Take out of <parent>* sends and what its Undo sends ("Panels and parents: Take out of a parent would leave a moved child nowhere",
 * issue 1877): which change, decided by where the parent is drawn, and where the child lands.
 */

const item = (id: string): Item => ({ id, title: id }) as unknown as Item;
const [A, B, C, D, PARENT, E, X, CHILD] = ['i-a', 'i-b', 'i-c', 'i-d', 'i-parent', 'i-e', 'i-x', 'i-child'];
const [SCENES, DRAFTS] = ['p-scenes', 'p-drafts'];

const filing = (panelId: string, itemId: string, position: number) => ({ panelId, itemId, position });
const row = (parentId: string, childId: string, position: number) => ({ parentId, childId, position });

function snapshot(parts: Partial<WorkspaceSnapshot>): WorkspaceSnapshot {
  return { items: [], filings: [], panels: [{ id: SCENES, kind: 'items' }, { id: DRAFTS, kind: 'items' }], children: [], ...parts } as unknown as WorkspaceSnapshot;
}

async function takeOut(
  where: { parent: string; grandparent?: string; panelId: string | null },
  now: WorkspaceSnapshot,
  after: WorkspaceSnapshot = now,
) {
  const sent: CommandArgs[] = [];
  const offered: Undoable[] = [];
  const send = (change: CommandArgs) => {
    sent.push(change);
    return Promise.resolve({ ok: true, applied: true });
  };
  await takenOutBeside(
    { workspaceId: 'ws-work', send, offerToUndo: (change) => offered.push(change), latest: () => Promise.resolve(after) },
    { parent: item(where.parent), grandparent: where.grandparent ? item(where.grandparent) : undefined, panelId: where.panelId, snapshot: now },
    item(CHILD),
  );
  const first = sent.length;
  return { sent, offered, undo: async () => { await offered[0]!.undo!(); return sent.slice(first); } };
}

describe('Panels', () => {
  describe('a child taken out of its parent lands directly under it, in the parent’s list', () => {
    it('files it right after a parent that is fourth on a Panel, out of the parent, in one change', async () => {
      const { sent } = await takeOut(
        { parent: PARENT, panelId: SCENES },
        snapshot({
          filings: [filing(SCENES, A, 0), filing(SCENES, B, 1), filing(SCENES, C, 2), filing(SCENES, PARENT, 3), filing(SCENES, D, 4)],
          children: [row(PARENT, CHILD, 0)],
        } as Partial<WorkspaceSnapshot>),
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'move_item_to_panel',
        payload: { itemId: CHILD, panelId: SCENES, order: [A, B, C, PARENT, CHILD, D], fromPanelIds: [SCENES], fromParentIds: [PARENT] },
      });
    });

    it('keeps its filing on another Dashboard’s Panel, naming only the Panel the parent is on to come off', async () => {
      const { sent } = await takeOut(
        { parent: PARENT, panelId: SCENES },
        snapshot({
          filings: [filing(SCENES, PARENT, 0), filing(DRAFTS, CHILD, 0)],
          children: [row(PARENT, CHILD, 0)],
        } as Partial<WorkspaceSnapshot>),
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ name: 'move_item_to_panel', payload: { fromPanelIds: [SCENES] } });
    });

    it('puts it inside the Item holding the parent, right after the parent, out of the parent, in one change', async () => {
      const { sent } = await takeOut(
        { parent: PARENT, grandparent: X, panelId: SCENES },
        snapshot({
          children: [row(X, A, 0), row(X, PARENT, 1), row(X, E, 2), row(PARENT, CHILD, 0)],
        } as Partial<WorkspaceSnapshot>),
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'put_inside',
        payload: { parentId: X, childIds: [CHILD], order: [A, PARENT, CHILD, E], leaves: [{ itemId: CHILD, parentId: PARENT }] },
      });
    });

    it('takes it out of a parent in the Inbox, which shows it in the Inbox', async () => {
      const { sent } = await takeOut({ parent: PARENT, panelId: null }, snapshot({ children: [row(PARENT, CHILD, 0)] } as Partial<WorkspaceSnapshot>));

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ name: 'remove_child', payload: { parentId: PARENT, childId: CHILD } });
    });
  });

  describe('Undo of a take-out puts the child back inside its parent', () => {
    it('puts it back inside at its old place and then off the Panel it was filed on', async () => {
      const now = snapshot({
        filings: [filing(SCENES, PARENT, 0)],
        children: [row(PARENT, A, 0), row(PARENT, CHILD, 1), row(PARENT, B, 2)],
      } as Partial<WorkspaceSnapshot>);
      // As the take-out left it: out of the parent, on the Panel.
      const left = snapshot({
        filings: [filing(SCENES, PARENT, 0), filing(SCENES, CHILD, 1)],
        children: [row(PARENT, A, 0), row(PARENT, B, 1)],
      } as Partial<WorkspaceSnapshot>);
      const { undo } = await takeOut({ parent: PARENT, panelId: SCENES }, now, left);

      const sent = await undo();

      expect(sent.map((change) => change.name)).toEqual(['put_inside', 'remove_item_from_panel']);
      expect(sent[0]).toMatchObject({ payload: { parentId: PARENT, childIds: [CHILD], order: [A, CHILD, B], leaves: [] } });
      expect(sent[1]).toMatchObject({ payload: { itemId: CHILD, panelId: SCENES } });
    });

    it('puts it back inside the parent and out of the Item holding it', async () => {
      const now = snapshot({ children: [row(X, PARENT, 0), row(PARENT, A, 0), row(PARENT, CHILD, 1)] } as Partial<WorkspaceSnapshot>);
      const left = snapshot({ children: [row(X, PARENT, 0), row(X, CHILD, 1), row(PARENT, A, 0)] } as Partial<WorkspaceSnapshot>);
      const { undo } = await takeOut({ parent: PARENT, grandparent: X, panelId: SCENES }, now, left);

      const sent = await undo();

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        name: 'put_inside',
        payload: { parentId: PARENT, childIds: [CHILD], order: [A, CHILD], leaves: [{ itemId: CHILD, parentId: X }] },
      });
    });
  });

  describe('a take-out the server refuses is said in the undo bar', () => {
    it.each([
      { situation: 'on a Panel', where: { parent: PARENT, panelId: SCENES } },
      { situation: 'inside an Item', where: { parent: PARENT, grandparent: X, panelId: SCENES } },
      { situation: 'in the Inbox', where: { parent: PARENT, panelId: null } },
    ])('says why it was refused $situation, and offers no Undo', async ({ where }) => {
      const offered: Undoable[] = [];
      const now = snapshot({
        filings: [filing(SCENES, PARENT, 0)],
        children: [row(X, PARENT, 0), row(PARENT, CHILD, 0)],
      } as Partial<WorkspaceSnapshot>);

      await takenOutBeside(
        {
          workspaceId: 'ws-work',
          send: () => Promise.reject(new CommandRefused(409, 'The Panel changed. Try again.')),
          offerToUndo: (change) => offered.push(change),
          latest: () => Promise.resolve(now),
        },
        { parent: item(PARENT), grandparent: where.grandparent ? item(where.grandparent) : undefined, panelId: where.panelId, snapshot: now },
        item(CHILD),
      );

      expect(offered.at(-1)).toMatchObject({ what: expect.stringContaining('The Panel changed. Try again.') });
      expect(offered.at(-1)?.undo).toBeUndefined();
    });
  });
});
