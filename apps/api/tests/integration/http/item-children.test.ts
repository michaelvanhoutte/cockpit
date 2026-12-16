import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { filingsThatFile, itemsInTheInbox, type WorkspaceSnapshot } from '@cockpit/shared';
import { createAccountDb } from '../../../src/accounts/client.js';
import { childRowsOfTheRead, filingsOfTheRead } from '../../../src/accounts/repo.js';
import { finishedKeptAfter } from '../../../src/domain/workspace-read.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inTheStore,
  seedRegister,
  startFromEmpty,
  storeNamed,
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: "Brainstorming: an Item can't
 * hold other Items" (issue 1825) and "Brainstorming: a Panel is an Item nobody
 * can open" (issue 1846). Where an Item sits is a row in the account's
 * own store, and the Workspace's read, the store's own Inbox and `find_items`
 * are three separate queries over it, so each holds only against a real one.
 * The browser's half of the Inbox rule is proved at L1
 * (packages/shared/tests/unit/domain/filing.test.ts); the copy step that
 * brings over an older Worker's filings, against an aged store
 * (tests/integration/accounts/aged-store.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
});

afterEach(() => {
  vi.useRealTimers();
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Now, by the clock the store reads, less as many days as given. */
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(); // clock-ok: the Workspace's read keeps a day by the store's own clock

async function send(command: string, body: Record<string, unknown>, issuedAt = daysAgo(0)) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt, workspaceId: WORKSPACE_ID, ...body }),
  });
}

async function anItem(message: string, issuedAt = daysAgo(0)): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message }, issuedAt)).status).toBe(200);
  return itemId;
}

async function aPanel(name: string): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' })).status).toBe(200);
  return panelId;
}

/** A whiteboard Panel, with a card of the Item on it: a live card files the Item (issue 2281). */
async function aCardOnAWhiteboard(itemId: string, name = 'Plan', dashboardId = DASHBOARD_ID): Promise<{ panelId: string; cardId: string }> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId, panelId, name, kind: 'whiteboard' })).status).toBe(200);
  const cardId = nextId();
  expect((await send('place_card', { cardId, panelId, itemId, boxId: null, x: 10, y: 20 })).status).toBe(200);
  return { panelId, cardId };
}

async function putInside(parentId: string, ...childIds: string[]) {
  return send('add_children', { parentId, childIds });
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

/** The Inbox the app draws, from the Workspace's read. */
async function inTheAppsInbox(itemId: string): Promise<boolean> {
  const read = await snapshot();
  return itemsInTheInbox(read.items, filingsThatFile(read.filings, read.panels, read.whiteboards?.cards), read.children ?? []).some(
    (item) => item.id === itemId,
  );
}

/** The Inbox the store reads for itself, which a filing re-proposes the rest of. */
async function inTheStoresInbox(itemId: string): Promise<boolean> {
  const answer = await storeNamed(ACCOUNT_NAME).unfiledItemsInWorkspace(ACCOUNT_NAME, WORKSPACE_ID);
  if (answer.status !== 'ok') throw new Error(JSON.stringify(answer));
  return answer.value.some((item) => item.id === itemId);
}

/** Where a connected app is told an Item is. */
async function whereAnAppSees(token: string, text: string): Promise<string> {
  const answer = await mcp(token, 'tools/call', { name: 'find_items', arguments: { text } });
  const { result } = (await answer.json()) as { result: { content: { text: string }[] } };
  return /^Where: (.*)$/m.exec(result.content[0]!.text)?.[1] ?? '';
}

/** An Item filed on a Panel at a position, written into its filings directly. */
async function filedOnlyOnThePanel(panelId: string, itemId: string, position: number): Promise<void> {
  await inTheStore((sql) =>
    sql.exec(
      'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, ?)',
      ACCOUNT_NAME,
      panelId,
      itemId,
      position,
      daysAgo(0),
    ),
  );
}

async function fileOn(panelId: string, itemId: string) {
  return send('move_item_to_panel', { itemId, panelId, order: [itemId] });
}

describe('Inbox', () => {
  /**
   * "Brainstorming: a Panel is an Item nobody can open" (issue 1846): filed on
   * a Panel is read from the Panel's filings, inside an Item from the rows of
   * Items alone.
   */
  describe('the Inbox holds exactly the open Items filed on no live Panel, with no live card on a live whiteboard and inside no open Item, wherever it is read', () => {
    it.each([
      {
        situation: 'filed on a live Panel',
        arrange: async (itemId: string) => expect((await fileOn(await aPanel('Scenes'), itemId)).status).toBe(200),
        inTheInbox: false,
        where: /▸ Scenes$/,
      },
      {
        situation: 'filed on a deleted Panel only',
        arrange: async (itemId: string) => {
          const panelId = await aPanel('Scenes');
          expect((await fileOn(panelId, itemId)).status).toBe(200);
          expect((await send('delete_panel', { panelId })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'inside a live Item',
        arrange: async (itemId: string) => expect((await putInside(await anItem('Chapter 3'), itemId)).status).toBe(200),
        inTheInbox: false,
        where: /^Workspace 1 ▸ inside Chapter 3$/,
      },
      {
        situation: 'inside a dismissed Item only',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3');
          expect((await putInside(chapter, itemId)).status).toBe(200);
          expect((await send('set_dismissed', { itemId: chapter, dismissed: true })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'inside a finished Item only',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3');
          expect((await putInside(chapter, itemId)).status).toBe(200);
          expect((await send('set_done', { itemId: chapter, done: true })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'inside a finished Item and an open one',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3');
          expect((await putInside(chapter, itemId)).status).toBe(200);
          expect((await putInside(await anItem('The book'), itemId)).status).toBe(200);
          expect((await send('set_done', { itemId: chapter, done: true })).status).toBe(200);
        },
        inTheInbox: false,
        where: /^Workspace 1 ▸ inside The book$/,
      },
      {
        situation: 'inside an Item finished and then reopened',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3');
          expect((await putInside(chapter, itemId)).status).toBe(200);
          expect((await send('set_done', { itemId: chapter, done: true })).status).toBe(200);
          expect((await send('set_done', { itemId: chapter, done: false })).status).toBe(200);
        },
        inTheInbox: false,
        where: /^Workspace 1 ▸ inside Chapter 3$/,
      },
      {
        situation: 'inside only an Item finished more than a day ago, which the Workspace no longer reads',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3', daysAgo(3));
          expect((await putInside(chapter, itemId)).status).toBe(200);
          expect((await send('set_done', { itemId: chapter, done: true }, daysAgo(2))).status).toBe(200);
          expect((await snapshot()).items.some((item) => item.id === chapter)).toBe(false);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'a live card on a whiteboard only',
        arrange: async (itemId: string) => void (await aCardOnAWhiteboard(itemId)),
        inTheInbox: false,
        where: /▸ Plan$/,
      },
      {
        situation: 'a card that was taken off',
        arrange: async (itemId: string) => {
          const { cardId } = await aCardOnAWhiteboard(itemId);
          expect((await send('take_card_off', { cardId })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'a card on a deleted whiteboard',
        arrange: async (itemId: string) => {
          const { panelId } = await aCardOnAWhiteboard(itemId);
          expect((await send('delete_panel', { panelId })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'a card on a whiteboard of a deleted Dashboard',
        arrange: async (itemId: string) => {
          const dashboardId = nextId();
          expect((await send('add_dashboard', { dashboardId, panelId: nextId(), name: 'Drafts' })).status).toBe(200);
          await aCardOnAWhiteboard(itemId, 'Plan', dashboardId);
          expect((await send('delete_dashboard', { dashboardId })).status).toBe(200);
        },
        inTheInbox: true,
        where: /^Workspace 1 ▸ Inbox$/,
      },
      {
        situation: 'inside a finished Item only, with a card',
        arrange: async (itemId: string) => {
          const chapter = await anItem('Chapter 3');
          expect((await putInside(chapter, itemId)).status).toBe(200);
          await aCardOnAWhiteboard(itemId);
          expect((await send('set_done', { itemId: chapter, done: true })).status).toBe(200);
        },
        inTheInbox: false,
        where: /▸ Plan$/,
      },
      {
        situation: 'filed on a Panel of items and with a card',
        arrange: async (itemId: string) => {
          expect((await fileOn(await aPanel('Scenes'), itemId)).status).toBe(200);
          await aCardOnAWhiteboard(itemId);
        },
        inTheInbox: false,
        where: /▸ Scenes; Workspace 1 ▸ Dashboard 1 ▸ Plan$/,
      },
    ])('$situation', async ({ arrange, inTheInbox, where }) => {
      const { token } = await connected();
      const storm = await anItem('Storm scene');

      await arrange(storm);

      expect(await inTheAppsInbox(storm)).toBe(inTheInbox);
      expect(await inTheStoresInbox(storm)).toBe(inTheInbox);
      expect(await whereAnAppSees(token, 'storm')).toMatch(where);
    });

    it('leaves out an Item finished with no parent', async () => {
      const done = await anItem('Book the ferry');
      expect((await send('set_done', { itemId: done, done: true })).status).toBe(200);

      expect(await inTheAppsInbox(done)).toBe(false);
      expect(await inTheStoresInbox(done)).toBe(false);
    });
  });

  /**
   * "Move to… Inbox leaves an Item inside its parent Items" (issue 1847): the
   * move itself takes it out, so it lands in the Inbox whoever sends it. Its
   * cards come off with it, unasked: whiteboard.test.ts.
   */
  describe('an Item moved to the Inbox is in it, out of every Item that held it', () => {
    const toTheInbox = (itemId: string) => send('move_item_to_panel', { itemId, panelId: null, order: [] });
    const toTheInboxFromAConnectedApp = async (itemId: string) => {
      const { token } = await connected();
      const answer = await mcp(token, 'tools/call', { name: 'update_item', arguments: { id: itemId, move_to_panel: 'Inbox' } });
      const { result } = (await answer.json()) as { result: { isError?: boolean } };
      expect(result.isError).toBeFalsy();
    };

    it.each([
      { situation: 'a child of one Item, moved in the app', parents: 1, move: toTheInbox },
      { situation: 'a child of two Items, moved in the app', parents: 2, move: toTheInbox },
      { situation: 'a child of one Item, sent to the Inbox by a connected app naming no Panels', parents: 1, move: toTheInboxFromAConnectedApp },
    ])('$situation', async ({ parents, move }) => {
      const storm = await anItem('Storm scene');
      const ferry = await anItem('Ferry scene');
      const holding: string[] = [];
      for (let n = 0; n < parents; n += 1) {
        const parentId = await anItem(`Chapter ${n + 3}`);
        expect((await putInside(parentId, storm, ferry)).status).toBe(200);
        holding.push(parentId);
      }

      await move(storm);

      expect(await inTheAppsInbox(storm)).toBe(true);
      expect(await inTheStoresInbox(storm)).toBe(true);
      const read = await snapshot();
      for (const parentId of holding) {
        expect((read.children ?? []).filter((row) => row.parentId === parentId).map((row) => row.childId)).toEqual([ferry]);
        expect(read.items.find((item) => item.id === parentId)).toMatchObject({ childrenCount: 1 });
      }
    });

    it('stays in the Inbox when an Item it was inside, dismissed at the time, is brought back', async () => {
      const [open, dismissed] = [await anItem('Chapter 3'), await anItem('Chapter 4')];
      const storm = await anItem('Storm scene');
      expect((await putInside(open, storm)).status).toBe(200);
      expect((await putInside(dismissed, storm)).status).toBe(200);
      expect((await send('set_dismissed', { itemId: dismissed, dismissed: true })).status).toBe(200);
      expect((await toTheInbox(storm)).status).toBe(200);

      expect((await send('set_dismissed', { itemId: dismissed, dismissed: false })).status).toBe(200);

      expect(await inTheAppsInbox(storm)).toBe(true);
      expect(await inTheStoresInbox(storm)).toBe(true);
      expect((await snapshot()).items.find((item) => item.id === dismissed)).toMatchObject({ childrenCount: 0 });
    });

    it('takes nothing more out when the app asks it out of its parent after the move', async () => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      expect((await putInside(chapter, storm)).status).toBe(200);
      expect((await toTheInbox(storm)).status).toBe(200);
      const before = await snapshot();

      const res = await send('remove_child', { parentId: chapter, childId: storm });

      expect(res.status).toBe(200);
      expect(((await res.json()) as { applied: boolean }).applied).toBe(false);
      const after = await snapshot();
      expect(after.children).toEqual(before.children);
      expect(after.items).toEqual(before.items);
    });
  });
});

describe('Panels', () => {
  /**
   * A Panel holds what is filed on it and is never an Item ("Brainstorming: a
   * Panel is an Item nobody can open", issue 1846); the filings are written into
   * the store directly, out of the order they were made in.
   */
  describe('a Panel shows what is filed on it in its filings’ order', () => {
    it('keeps the order its filings hold, which a move’s order is checked against', async () => {
      const panelId = await aPanel('Scenes');
      const [storm, ferry] = [await anItem('Storm scene'), await anItem('Ferry scene')];
      await filedOnlyOnThePanel(panelId, storm, 1);
      await filedOnlyOnThePanel(panelId, ferry, 0);
      const order = async () => (await snapshot()).filings.filter((filing) => filing.panelId === panelId).map((filing) => filing.itemId);
      expect(await order()).toEqual([ferry, storm]);

      const opening = await anItem('Opening scene');
      expect((await send('move_item_to_panel', { itemId: opening, panelId, order: [opening, ferry, storm] })).status).toBe(200);

      expect(await order()).toEqual([opening, ferry, storm]);
    });
  });

  describe('a Panel is never a parent: an Item filed on one has only Items as parents', () => {
    it('sends no parent row for the Panel, and an Item holding it is its one parent', async () => {
      const { token } = await connected();
      const panelId = await aPanel('Scenes');
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      expect((await fileOn(panelId, storm)).status).toBe(200);
      expect((await send('move_item_to_panel', { itemId: chapter, panelId, order: [chapter, storm] })).status).toBe(200);

      expect((await putInside(chapter, storm)).status).toBe(200);

      const read = await snapshot();
      expect((read.children ?? []).filter((row) => row.childId === storm).map((row) => row.parentId)).toEqual([chapter]);
      expect((read.children ?? []).some((row) => row.parentId === panelId)).toBe(false);
      expect(await whereAnAppSees(token, 'storm')).toBe('Workspace 1 ▸ Dashboard 1 ▸ Scenes; Workspace 1 ▸ inside Chapter 3');
    });
  });

  describe('an Item can have several parents, and never becomes its own ancestor', () => {
    it('lists a child of two parents under both', async () => {
      const people = await anItem('People');
      const act = await anItem('Act 2');
      const mentor = await anItem('Mentor');

      expect((await putInside(people, mentor)).status).toBe(200);
      expect((await putInside(act, mentor)).status).toBe(200);

      const rows = (await snapshot()).children ?? [];
      expect(rows.filter((row) => row.childId === mentor).map((row) => row.parentId).sort()).toEqual([act, people].sort());
    });

    it.each([
      { situation: 'A in B, then B into A', depth: 1 },
      { situation: 'A in B in C, then C into A', depth: 2 },
    ])('refuses $situation, and changes nothing', async ({ depth }) => {
      const chain = [await anItem('A')];
      for (let n = 0; n < depth; n += 1) {
        const above = await anItem(`Above ${n}`);
        expect((await putInside(above, chain.at(-1)!)).status).toBe(200);
        chain.push(above);
      }
      const before = (await snapshot()).children;

      const refused = await putInside(chain[0]!, chain.at(-1)!);

      expect(refused.status).toBe(400);
      expect((await snapshot()).children).toEqual(before);
    });

    it.each([
      { situation: 'into a dismissed parent', dismissed: 'parent' as const },
      { situation: 'a dismissed child', dismissed: 'child' as const },
    ])('refuses putting $situation, as no Item is there', async ({ dismissed }) => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      expect((await send('set_dismissed', { itemId: dismissed === 'parent' ? chapter : storm, dismissed: true })).status).toBe(200);

      expect((await putInside(chapter, storm)).status).toBe(404);
    });
  });

  describe('a parent’s count and its done count stay true, whatever the Workspace’s read leaves out', () => {
    it('still counts a child finished 40 days ago as done', async () => {
      const chapter = await anItem('Chapter 3');
      const old = await anItem('An old scene', daysAgo(41));
      const open = await anItem('A new scene');
      expect((await putInside(chapter, old, open)).status).toBe(200);

      expect((await send('set_done', { itemId: old, done: true }, daysAgo(40))).status).toBe(200);

      const read = await snapshot();
      expect(read.items.some((item) => item.id === old)).toBe(false);
      expect(read.items.find((item) => item.id === chapter)).toMatchObject({ childrenCount: 2, childrenDone: 1 });
    });

    it('counts out a child taken out', async () => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      const ferry = await anItem('Ferry scene');
      expect((await putInside(chapter, storm, ferry)).status).toBe(200);

      expect((await send('remove_child', { parentId: chapter, childId: storm })).status).toBe(200);

      const read = await snapshot();
      expect(read.items.find((item) => item.id === chapter)).toMatchObject({ childrenCount: 1, childrenDone: 0 });
      expect((read.children ?? []).filter((row) => row.parentId === chapter).map((row) => row.childId)).toEqual([ferry]);
    });

    it('counts out and sends no row for a child dismissed', async () => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      const ferry = await anItem('Ferry scene');
      expect((await putInside(chapter, storm, ferry)).status).toBe(200);

      expect((await send('set_dismissed', { itemId: storm, dismissed: true })).status).toBe(200);

      const read = await snapshot();
      expect(read.items.find((item) => item.id === chapter)).toMatchObject({ childrenCount: 1, childrenDone: 0 });
      expect((read.children ?? []).filter((row) => row.parentId === chapter).map((row) => row.childId)).toEqual([ferry]);
    });
  });

  describe('the Workspace’s read carries where an Item sits only for the Items it reads', () => {
    it('holds the same rows with 1,000 finished children filed on a Panel as with none', async () => {
      const panelId = await aPanel('Scenes');
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      expect((await putInside(chapter, storm)).status).toBe(200);
      const before = await snapshot();

      const finished = daysAgo(40);
      await inTheStore((sql) => {
        for (let n = 0; n < 1000; n += 1) {
          const id = `018f0000-0000-7000-9000-${String(n).padStart(12, '0')}`;
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, completed_at)
             VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?)`,
            id,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `Scene ${n}`,
            finished,
            finished,
            finished,
          );
          sql.exec(
            'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, ?)',
            ACCOUNT_NAME,
            panelId,
            id,
            n,
            finished,
          );
        }
      });

      const after = await snapshot();
      expect(after.filings).toEqual(before.filings);
      expect(after.children).toEqual(before.children);
    });

    it.each([
      { situation: 'what is filed on a Panel', query: filingsOfTheRead, index: /panel_items USING INDEX panel_items_tenant_item/ },
      { situation: 'what an Item holds', query: childRowsOfTheRead, index: /item_children USING INDEX item_children_tenant_child/ },
    ])('reads $situation by the Items read, through an index on the Item', async ({ query, index }) => {
      await inTheStore(() => undefined);
      const plan = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = query(createAccountDb(state.storage), ACCOUNT_NAME, WORKSPACE_ID, {
          finishedAfter: finishedKeptAfter(new Date()), // clock-ok: the plan is the same whatever the moment
        }).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail);
      });

      expect(plan).toContainEqual(expect.stringMatching(index));
    });
  });
});

/**
 * "Drag to nest in Panels and the Inbox" (issue 1857): a drop onto a row is one
 * `put_inside`, applied whole or refused whole.
 */
async function dropInside(
  parentId: string,
  childIds: string[],
  order: string[],
  leaves: { itemId: string; parentId?: string; panelId?: string }[] = [],
  body: Record<string, unknown> = {},
) {
  return send('put_inside', { parentId, childIds, order, leaves, ...body });
}

async function childrenOf(parentId: string): Promise<string[]> {
  return ((await snapshot()).children ?? []).filter((row) => row.parentId === parentId).map((row) => row.childId);
}

async function filedOn(panelId: string): Promise<string[]> {
  return (await snapshot()).filings.filter((filing) => filing.panelId === panelId).map((filing) => filing.itemId);
}

type Leaves = { itemId: string; parentId?: string; panelId?: string }[];

describe('Panels', () => {
  describe('putting Items inside an Item applies whole or not at all', () => {
    it.each([
      {
        situation: 'an Inbox Item put inside a parent',
        arrange: async (_chapter: string, storm: string) => ({
          leaves: [] as Leaves,
          elsewhere: async () => !(await inTheAppsInbox(storm)),
        }),
      },
      {
        situation: 'an Item leaving one Panel it is filed on, of two',
        arrange: async (_chapter: string, storm: string) => {
          const [scenes, drafts] = [await aPanel('Scenes'), await aPanel('Drafts')];
          expect((await fileOn(scenes, storm)).status).toBe(200);
          expect((await send('add_item_to_panel', { itemId: storm, panelId: drafts, order: [storm] })).status).toBe(200);
          return {
            leaves: [{ itemId: storm, panelId: scenes }] as Leaves,
            elsewhere: async () => (await filedOn(scenes)).length === 0 && (await filedOn(drafts)).includes(storm),
          };
        },
      },
      {
        situation: 'an Item leaving one parent for another',
        arrange: async (_chapter: string, storm: string) => {
          const first = await anItem('Chapter 2');
          expect((await putInside(first, storm)).status).toBe(200);
          return {
            leaves: [{ itemId: storm, parentId: first }] as Leaves,
            elsewhere: async () => (await childrenOf(first)).length === 0,
          };
        },
      },
      {
        situation: 'an Item added to a second parent, leaving nothing',
        arrange: async (_chapter: string, storm: string) => {
          const first = await anItem('Chapter 2');
          expect((await putInside(first, storm)).status).toBe(200);
          return { leaves: [] as Leaves, elsewhere: async () => (await childrenOf(first)).includes(storm) };
        },
      },
    ])('$situation', async ({ arrange }) => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      const { leaves, elsewhere } = await arrange(chapter, storm);

      expect((await dropInside(chapter, [storm], [storm], leaves)).status).toBe(200);

      expect(await childrenOf(chapter)).toEqual([storm]);
      expect(await elsewhere()).toBe(true);
    });

    it('refuses it, with the Item still where it was, when the parent was dismissed before the change arrived', async () => {
      const scenes = await aPanel('Scenes');
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      expect((await fileOn(scenes, storm)).status).toBe(200);
      expect((await send('set_dismissed', { itemId: chapter, dismissed: true })).status).toBe(200);

      expect((await dropInside(chapter, [storm], [storm], [{ itemId: storm, panelId: scenes }])).status).toBe(404);

      expect(await filedOn(scenes)).toEqual([storm]);
    });

    it('refuses it, with nothing left or put inside, when one of the Items holds the parent two levels down', async () => {
      const scenes = await aPanel('Scenes');
      const [top, middle, parent, storm] = [
        await anItem('Book'),
        await anItem('Part'),
        await anItem('Chapter 3'),
        await anItem('Storm scene'),
      ];
      expect((await putInside(top, middle)).status).toBe(200);
      expect((await putInside(middle, parent)).status).toBe(200);
      expect((await fileOn(scenes, storm)).status).toBe(200);

      const refused = await dropInside(parent, [storm, top], [storm, top], [{ itemId: storm, panelId: scenes }]);

      expect(refused.status).toBe(400);
      expect(await childrenOf(parent)).toEqual([]);
      expect(await filedOn(scenes)).toEqual([storm]);
    });
  });

  describe('the same change sent twice is applied once', () => {
    it('does not put an Item back inside once it was taken out after the first send', async () => {
      const chapter = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      const commandId = nextId();
      expect((await dropInside(chapter, [storm], [storm], [], { commandId })).status).toBe(200);
      expect((await send('remove_child', { parentId: chapter, childId: storm })).status).toBe(200);

      const again = await dropInside(chapter, [storm], [storm], [], { commandId });

      expect(again.status).toBe(200);
      expect(await childrenOf(chapter)).toEqual([]);
    });
  });

  describe('one Workspace never names another’s Items', () => {
    it.each([
      { situation: 'the parent is in another Workspace', where: 'parent' as const },
      { situation: 'an Item is in another Workspace', where: 'child' as const },
      { situation: 'the Panel it leaves is in another Workspace', where: 'panel' as const },
    ])('refuses it when $situation', async ({ where }) => {
      await alsoWorkspaces();
      const here = await anItem('Chapter 3');
      const storm = await anItem('Storm scene');
      const there = nextId();
      expect((await send('capture_item', { workspaceId: 'ws-atlas', itemId: there, message: 'Atlas note' })).status).toBe(200);
      const parent = where === 'parent' ? there : here;
      const named = where === 'child' ? there : storm;
      const theirs = nextId();
      if (where === 'panel') {
        const made = await send('add_panel', { workspaceId: 'ws-atlas', dashboardId: 'ws-atlas-dashboard-1', panelId: theirs, name: 'Atlas scenes', kind: 'items' });
        expect(made.status).toBe(200);
      }
      const leaves: Leaves = where === 'panel' ? [{ itemId: named, panelId: theirs }] : [];

      const answer = await dropInside(parent, [named], [named], leaves);

      expect(answer.status).toBe(404);
      expect(await childrenOf(parent)).toEqual([]);
    });
  });
});

describe('Ordering', () => {
  describe('the order carried is the parent’s order afterwards', () => {
    it.each([
      { situation: 'arriving at the end', order: (held: string[], arriving: string) => [...held, arriving] },
      { situation: 'arriving at the start', order: (held: string[], arriving: string) => [arriving, ...held] },
    ])('holds the children in that order when $situation', async ({ order }) => {
      const chapter = await anItem('Chapter 3');
      const [first, second, arriving] = [await anItem('First'), await anItem('Second'), await anItem('Arriving')];
      expect((await putInside(chapter, first, second)).status).toBe(200);

      expect((await dropInside(chapter, [arriving], order([first, second], arriving))).status).toBe(200);

      expect(await childrenOf(chapter)).toEqual(order([first, second], arriving));
    });

    it('refuses an order that leaves out an open child, and changes nothing', async () => {
      const chapter = await anItem('Chapter 3');
      const [first, second, arriving] = [await anItem('First'), await anItem('Second'), await anItem('Arriving')];
      expect((await putInside(chapter, first, second)).status).toBe(200);

      const refused = await dropInside(chapter, [arriving], [first, arriving]);

      expect(refused.status).toBe(409);
      expect(await childrenOf(chapter)).toEqual([first, second]);
    });

    it('accepts an order that leaves out a child finished 40 days ago, which keeps its position', async () => {
      const chapter = await anItem('Chapter 3');
      const old = await anItem('An old scene', daysAgo(41));
      const [open, arriving] = [await anItem('A new scene'), await anItem('Arriving')];
      expect((await putInside(chapter, old, open)).status).toBe(200);
      expect((await send('set_done', { itemId: old, done: true }, daysAgo(40))).status).toBe(200);

      expect((await dropInside(chapter, [arriving], [arriving, open])).status).toBe(200);

      expect(await childrenOf(chapter)).toEqual([arriving, open]);
      const kept = await inTheStore((sql) =>
        sql
          .exec<{ child_id: string; position: number }>(
            'SELECT child_id, position FROM item_children WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position',
            chapter,
          )
          .toArray(),
      );
      // Its place, and one no other child shares.
      expect(kept).toEqual([
        { child_id: old, position: 0 },
        { child_id: arriving, position: 1 },
        { child_id: open, position: 2 },
      ]);
    });
  });
});

/**
 * "Drag to nest in Panels and the Inbox" (issue 1859): a child dragged out of its parent onto a Panel is one
 * `move_item_to_panel` naming the parents it leaves, applied whole or refused whole.
 */
async function moveOut(panelId: string, itemId: string, order: string[], fromParentIds?: string[], body: Record<string, unknown> = {}) {
  return send('move_item_to_panel', {
    itemId,
    panelId,
    order,
    fromPanelIds: [panelId],
    ...(fromParentIds ? { fromParentIds } : {}),
    ...body,
  });
}

describe('Panels', () => {
  describe('moving a child onto a Panel and out of its parent applies whole', () => {
    it('files it at the order given and takes it out of the parent named', async () => {
      const scenes = await aPanel('Scenes');
      const [chapter, storm, ferry] = [await anItem('Chapter 3'), await anItem('Storm scene'), await anItem('Ferry scene')];
      expect((await fileOn(scenes, chapter)).status).toBe(200);
      expect((await putInside(chapter, storm, ferry)).status).toBe(200);

      expect((await moveOut(scenes, storm, [storm, chapter], [chapter])).status).toBe(200);

      expect(await filedOn(scenes)).toEqual([storm, chapter]);
      expect(await childrenOf(chapter)).toEqual([ferry]);
      expect((await snapshot()).items.find((item) => item.id === chapter)).toMatchObject({ childrenCount: 1 });
    });

    it('refuses it, with the child still inside its parent, when the Panel was deleted before the change arrived', async () => {
      const scenes = await aPanel('Scenes');
      const [chapter, storm] = [await anItem('Chapter 3'), await anItem('Storm scene')];
      expect((await putInside(chapter, storm)).status).toBe(200);
      expect((await send('delete_panel', { panelId: scenes })).status).toBe(200);

      const refused = await moveOut(scenes, storm, [storm], [chapter]);

      expect(refused.status).toBe(404);
      expect(await childrenOf(chapter)).toEqual([storm]);
    });

    it('files it and changes nothing else when it is not inside the parent named', async () => {
      const scenes = await aPanel('Scenes');
      const [chapter, other, storm] = [await anItem('Chapter 3'), await anItem('Chapter 4'), await anItem('Storm scene')];
      expect((await putInside(other, storm)).status).toBe(200);

      expect((await moveOut(scenes, storm, [storm], [chapter])).status).toBe(200);

      expect(await filedOn(scenes)).toEqual([storm]);
      expect(await childrenOf(other)).toEqual([storm]);
      expect(await childrenOf(chapter)).toEqual([]);
    });

    it('is today’s move when it names no parent, every parent kept, as when it is added to another Panel', async () => {
      const [scenes, drafts] = [await aPanel('Scenes'), await aPanel('Drafts')];
      const [chapter, storm] = [await anItem('Chapter 3'), await anItem('Storm scene')];
      expect((await putInside(chapter, storm)).status).toBe(200);

      expect((await moveOut(scenes, storm, [storm])).status).toBe(200);

      expect(await filedOn(scenes)).toEqual([storm]);
      expect(await childrenOf(chapter)).toEqual([storm]);

      expect((await send('add_item_to_panel', { itemId: storm, panelId: drafts, order: [storm] })).status).toBe(200);

      expect(await filedOn(drafts)).toEqual([storm]);
      expect(await childrenOf(chapter)).toEqual([storm]);
    });

    it('leaves the Panels it is filed on alone beyond the one named', async () => {
      const [scenes, drafts] = [await aPanel('Scenes'), await aPanel('Drafts')];
      const [chapter, storm] = [await anItem('Chapter 3'), await anItem('Storm scene')];
      expect((await putInside(chapter, storm)).status).toBe(200);
      expect((await fileOn(drafts, storm)).status).toBe(200);

      expect((await moveOut(scenes, storm, [storm], [chapter])).status).toBe(200);

      expect(await filedOn(drafts)).toEqual([storm]);
    });
  });

  describe('the same move out of a parent sent twice is applied once', () => {
    it('does not take it out again once it was put back inside after the first send', async () => {
      const scenes = await aPanel('Scenes');
      const [chapter, storm] = [await anItem('Chapter 3'), await anItem('Storm scene')];
      expect((await putInside(chapter, storm)).status).toBe(200);
      const commandId = nextId();
      expect((await moveOut(scenes, storm, [storm], [chapter], { commandId })).status).toBe(200);
      expect((await putInside(chapter, storm)).status).toBe(200);

      const again = await moveOut(scenes, storm, [storm], [chapter], { commandId });

      expect(again.status).toBe(200);
      expect(await childrenOf(chapter)).toEqual([storm]);
    });
  });

  describe('a parent from another Workspace is refused', () => {
    it('files nothing and leaves the child inside its parent', async () => {
      await alsoWorkspaces();
      const scenes = await aPanel('Scenes');
      const [chapter, storm] = [await anItem('Chapter 3'), await anItem('Storm scene')];
      expect((await putInside(chapter, storm)).status).toBe(200);
      const there = nextId();
      expect((await send('capture_item', { workspaceId: 'ws-atlas', itemId: there, message: 'Atlas note' })).status).toBe(200);

      const refused = await moveOut(scenes, storm, [storm], [chapter, there]);

      expect(refused.status).toBe(404);
      expect(await filedOn(scenes)).toEqual([]);
      expect(await childrenOf(chapter)).toEqual([storm]);
    });
  });
});
