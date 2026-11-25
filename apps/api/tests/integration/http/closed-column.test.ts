import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { ClosedItems, WorkspaceSnapshot } from '@cockpit/shared';
import { finishedKeptAfter } from '../../../src/domain/workspace-read.js';
import { createAccountDb } from '../../../src/accounts/client.js';
import { closedCountsQuery, closedPageQuery } from '../../../src/accounts/repo.js';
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
} from '../seed.js';

/**
 * Integration level, through the real Worker: "Endings: the board's Done column
 * forgets closings after a day" (issue 1958). What each Panel has closed by
 * ending is a count and a page read from the Panel's filings, which only holds
 * against a real store. How the board draws them is
 * packages/shared/tests/unit/domain/panel-board.test.ts and
 * apps/web/tests/unit/components/StageBoard.test.tsx.
 */

const DAY = 24 * 60 * 60 * 1000;
/** The store's clock for the Workspace's read, which keeps the last day of closings by the real time. */
const NOW = Date.now(); // clock-ok: the Workspace's read keeps a day by the store's own clock
const daysAgo = (days: number, seconds = 0) => new Date(NOW - days * DAY - seconds * 1000).toISOString();

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: daysAgo(0), workspaceId, ...body }),
  });
}

/** A Panel drawn as a board with Steps and Endings of its own. */
async function aBoard(endings: string[], kind: 'items' = 'items', view: 'board' | 'list' = 'board') {
  const panelId = nextId();
  const listId = nextId();
  const ends = endings.map((name) => ({ id: nextId(), name }));
  expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: `Board ${seq}`, kind })).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages: [{ id: nextId(), name: 'Applied' }], endings: ends } })).status).toBe(200);
  expect((await send('set_panel_settings', { panelId, view })).status).toBe(200);
  return { panelId, endingIds: ends.map((ending) => ending.id) };
}

/** An Item filed on the Panel and closed with an ending (null for none) at `completedAt`. */
async function closed(panelId: string, endingId: string | null, completedAt: string, id: string = nextId()): Promise<string> {
  expect((await send('capture_item', { itemId: id, message: `Company ${seq}`, panelIds: [panelId] })).status).toBe(200);
  await inTheStore((sql) => sql.exec('UPDATE items SET completed_at = ?, ending_id = ? WHERE id = ?', completedAt, endingId, id));
  return id;
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

async function page(panelId: string, ending: string, before?: { completedAt: string; id: string }, workspaceId = WORKSPACE_ID) {
  const query = new URLSearchParams({ ending, ...(before && { beforeAt: before.completedAt, beforeId: before.id }) });
  return asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/panels/${panelId}/closed-items?${query}`);
}

const countsOf = (read: WorkspaceSnapshot, panelId: string) =>
  Object.fromEntries((read.closedCounts ?? []).filter((row) => row.panelId === panelId).map((row) => [row.endingId ?? 'none', row.count]));

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Panels', () => {
  describe('the Closed column counts every closing of the Panel by ending, beyond the last day the Workspace carries', () => {
    it('counts the closings older than a day by ending, and leaves the last day to the Items the read holds', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected', 'Withdrew']);
      for (let n = 0; n < 9; n += 1) await closed(panelId, endingIds[0]!, daysAgo(3 + n));
      for (let n = 0; n < 3; n += 1) await closed(panelId, endingIds[0]!, daysAgo(0, 60 + n));
      await closed(panelId, endingIds[1]!, daysAgo(5));

      const read = await snapshot();

      expect(countsOf(read, panelId)).toEqual({ [endingIds[0]!]: 9, [endingIds[1]!]: 1 });
      // The 3 of today are Items the read already carries, so the board's 12 is 9 and 3.
      expect(read.items.filter((item) => item.endingId === endingIds[0] && item.completedAt !== null)).toHaveLength(3);
    });

    it('counts closings with no ending under none', async () => {
      const { panelId } = await aBoard(['Rejected']);
      await closed(panelId, null, daysAgo(4));
      await closed(panelId, null, daysAgo(6));

      expect(countsOf(await snapshot(), panelId)).toEqual({ none: 2 });
    });

    it('does not count a closed Item that was dismissed, and loses one that was reopened', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected']);
      const dismissed = await closed(panelId, endingIds[0]!, daysAgo(4));
      const reopened = await closed(panelId, endingIds[0]!, daysAgo(5));
      await closed(panelId, endingIds[0]!, daysAgo(6));
      expect(countsOf(await snapshot(), panelId)).toEqual({ [endingIds[0]!]: 3 });

      expect((await send('set_dismissed', { itemId: dismissed, dismissed: true })).status).toBe(200);
      expect((await send('set_done', { itemId: reopened, done: false })).status).toBe(200);

      expect(countsOf(await snapshot(), panelId)).toEqual({ [endingIds[0]!]: 1 });
    });

    it('sends no count for a Panel with no closings, a Panel without endings, a list or a Filter', async () => {
      const empty = await aBoard(['Rejected']);
      const plain = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: plain, name: 'Plain', kind: 'items' })).status).toBe(200);
      expect((await send('set_panel_settings', { panelId: plain, view: 'board' })).status).toBe(200);
      const list = await aBoard(['Rejected'], 'items', 'list');
      // A Filter panel takes no stages or endings (issue 1991), so it is a plain one drawn as a board.
      const filter = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: filter, name: 'Filter', kind: 'filter' })).status).toBe(200);
      expect((await send('set_panel_settings', { panelId: filter, view: 'board' })).status).toBe(200);
      await closed(plain, null, daysAgo(4));
      await closed(list.panelId, list.endingIds[0]!, daysAgo(4));
      await closed(filter, null, daysAgo(4));

      const read = await snapshot();

      expect([empty.panelId, plain, list.panelId, filter].flatMap((id) => (read.closedCounts ?? []).filter((row) => row.panelId === id))).toEqual([]);
    });

    it("never counts another Workspace's closings", async () => {
      await alsoWorkspaces();
      const { panelId, endingIds } = await aBoard(['Rejected']);
      await closed(panelId, endingIds[0]!, daysAgo(4));
      const stranger = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, completed_at, ending_id)
           VALUES (?, ?, 'ws-atlas', 'internal', 'Elsewhere', 'to_process', 0, ?, ?, ?, ?)`,
          stranger,
          ACCOUNT_NAME,
          daysAgo(9),
          daysAgo(9),
          daysAgo(4),
          endingIds[0]!,
        );
        sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, 99, ?)', ACCOUNT_NAME, panelId, stranger, daysAgo(9));
      });

      expect(countsOf(await snapshot(), panelId)).toEqual({ [endingIds[0]!]: 1 });
      const body = (await (await page(panelId, endingIds[0]!)).json()) as ClosedItems;
      expect(body.items.map((item) => item.id)).not.toContain(stranger);
    });
  });

  describe('an ending row lists every Item closed that way on that Panel, newest first, 25 at a time', () => {
    it('reads 25 of 30, then the 5 oldest, none twice', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected']);
      const ids: string[] = [];
      for (let n = 0; n < 30; n += 1) ids.push(await closed(panelId, endingIds[0]!, daysAgo(2, n * 60)));

      const first = (await (await page(panelId, endingIds[0]!)).json()) as ClosedItems;
      const last = first.items.at(-1)!;
      const second = (await (await page(panelId, endingIds[0]!, { completedAt: last.completedAt!, id: last.id })).json()) as ClosedItems;

      expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 25));
      expect(first.more).toBe(true);
      expect(second.items.map((item) => item.id)).toEqual(ids.slice(25));
      expect(second.more).toBe(false);
    });

    it('keeps two closed in the same instant in one order and shows neither twice across pages', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected']);
      const same = daysAgo(3);
      const ids: string[] = [];
      for (let n = 0; n < 27; n += 1) ids.push(await closed(panelId, endingIds[0]!, same));

      const first = (await (await page(panelId, endingIds[0]!)).json()) as ClosedItems;
      const last = first.items.at(-1)!;
      const second = (await (await page(panelId, endingIds[0]!, { completedAt: last.completedAt!, id: last.id })).json()) as ClosedItems;

      const read = [...first.items, ...second.items].map((item) => item.id);
      expect(read).toHaveLength(27);
      expect(new Set(read).size).toBe(27);
      expect([...read].sort().reverse()).toEqual(read);
    });

    it('lists an Item filed on two Panels on both Panels’ rows, and not one taken off the Panel', async () => {
      const one = await aBoard(['Rejected']);
      // Sharing the first board's list, since an Item is filed on staged Panels of one list at most (issue 1992).
      const two = { panelId: nextId() };
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: two.panelId, name: 'Twin board', kind: 'items' })).status).toBe(200);
      expect((await send('set_panel_stages', { panelId: two.panelId, stages: { use: 'same', panelId: one.panelId } })).status).toBe(200);
      const both = await closed(one.panelId, one.endingIds[0]!, daysAgo(3));
      expect((await send('add_item_to_panel', { itemId: both, panelId: two.panelId, order: [both] })).status).toBe(200);
      const gone = await closed(two.panelId, one.endingIds[0]!, daysAgo(4));
      expect((await send('remove_item_from_panel', { itemId: gone, panelId: two.panelId })).status).toBe(200);

      const ids = async (panelId: string) =>
        ((await (await page(panelId, one.endingIds[0]!)).json()) as ClosedItems).items.map((item) => item.id);

      expect(await ids(one.panelId)).toEqual([both]);
      expect(await ids(two.panelId)).toEqual([both]);
    });

    it('reads Done as the closings with no ending, and an ending with none as an empty page', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected', 'Withdrew']);
      const plain = await closed(panelId, null, daysAgo(3));
      await closed(panelId, endingIds[0]!, daysAgo(3));

      const done = (await (await page(panelId, 'none')).json()) as ClosedItems;
      const none = await page(panelId, endingIds[1]!);

      expect(done.items.map((item) => item.id)).toEqual([plain]);
      expect(none.status).toBe(200);
      expect(await none.json()).toMatchObject({ items: [], more: false });
    });

    it('carries where the Items are filed, and says missing for an unknown Panel or one of another Workspace', async () => {
      await alsoWorkspaces();
      const { panelId, endingIds } = await aBoard(['Rejected']);
      const item = await closed(panelId, endingIds[0]!, daysAgo(3));

      const body = (await (await page(panelId, endingIds[0]!)).json()) as ClosedItems;

      expect(body.filings).toEqual([expect.objectContaining({ panelId, itemId: item })]);
      expect((await page(nextId(), endingIds[0]!)).status).toBe(404);
      expect((await page(panelId, endingIds[0]!, undefined, 'ws-atlas')).status).toBe(404);
    });

    it('refuses a page asked for from half an Item rather than reading the first page again', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected']);
      await closed(panelId, endingIds[0]!, daysAgo(3));
      const url = `http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/panels/${panelId}/closed-items?ending=${endingIds[0]}`;

      expect((await asUser(`${url}&beforeAt=${encodeURIComponent(daysAgo(2))}`)).status).toBe(400);
      expect((await asUser(`${url}&beforeId=${nextId()}`)).status).toBe(400);
    });

    it('is signed-in only', async () => {
      const { panelId, endingIds } = await aBoard(['Rejected']);

      const res = await SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/panels/${panelId}/closed-items?ending=${endingIds[0]}`);

      expect(res.status).toBe(401);
    });
  });

  describe('the Closed column reads only the Panel’s filings, however many Items the account holds', () => {
    /** The plan of a query the store would run, one line per step. */
    async function planOf(build: (db: ReturnType<typeof createAccountDb>) => { toSQL(): { sql: string; params: unknown[] } }) {
      await inTheStore(() => undefined);
      return runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = build(createAccountDb(state.storage)).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail);
      });
    }

    async function aPanelAmongManyItems() {
      const { panelId, endingIds } = await aBoard(['Rejected']);
      for (let n = 0; n < 5; n += 1) await closed(panelId, endingIds[0]!, daysAgo(4 + n));
      await inTheStore((sql) => {
        for (let n = 0; n < 600; n += 1) {
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, completed_at, ending_id)
             VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?, ?)`,
            `018f0000-0000-7000-9000-${String(n).padStart(12, '0')}`,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `Else ${n}`,
            daysAgo(30),
            daysAgo(30),
            daysAgo(30),
            endingIds[0]!,
          );
        }
      });
      return { panelId, endingId: endingIds[0]! };
    }

    it.each([
      {
        situation: 'the count',
        query: (panelId: string) => (db: ReturnType<typeof createAccountDb>) =>
          closedCountsQuery(db, ACCOUNT_NAME, WORKSPACE_ID, panelId, finishedKeptAfter(new Date())), // clock-ok: the plan is the same whatever the moment
      },
      {
        situation: 'the page',
        query: (panelId: string, endingId: string) => (db: ReturnType<typeof createAccountDb>) =>
          closedPageQuery(db, ACCOUNT_NAME, WORKSPACE_ID, panelId, endingId, { completedAt: daysAgo(1), id: 'z' }, 25),
      },
    ])('searches the Panel’s filings first for $situation, then each Item by its key, and never scans the Items', async ({ query }) => {
      const { panelId, endingId } = await aPanelAmongManyItems();

      const plan = await planOf(query(panelId, endingId));

      const steps = plan.filter((detail) => /panel_items|items/.test(detail));
      expect(steps[0]).toMatch(/SEARCH panel_items USING INDEX panel_items_tenant_panel/);
      expect(steps[1]).toMatch(/SEARCH items USING INDEX items_tenant_id/);
      expect(plan.some((detail) => /SCAN items/.test(detail))).toBe(false);
    });
  });
});
