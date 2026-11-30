import { beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { fixedLineKindId, type Whiteboards } from '@cockpit/shared/board';
import { tablesParentsFirst } from '../../../src/accounts/restore.js';
import { accountTables } from '../../../src/accounts/backup.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, inTheStoreAsItIs, seedRegister, startFromEmpty } from '../seed.js';

/**
 * `0136-board-link-ends` ("Whiteboard lines: a link ignores the dots it was drawn
 * between…", issue 2067). Integration level, because migrations and restores only
 * run against a real store: each case links Items through the app, then takes the
 * table and the change's record away, which is the account as this release meets it.
 */

const CHANGE = '0136-board-link-ends';
const AT = '2026-11-30T10:00:00.000Z';
const SECRET = 'test-operator-secret';
const LEADS_TO = fixedLineKindId(WORKSPACE_ID, 'leads_to');

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function ok(command: string, body: Record<string, unknown>): Promise<void> {
  const res = await asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
}

async function whiteboardsRead(): Promise<Whiteboards> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards }).whiteboards;
}

const tableThere = (sql: SqlStorage) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'board_link_ends'`).one().n === 1;

/** A whiteboard with Ferry and Storm as cards, and two links between them, as the release before links them. */
async function linksFromBefore(): Promise<{ board: string; ferry: string; storm: string; links: string[] }> {
  const board = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' });
  const scenes = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: scenes, name: 'Scenes', kind: 'items' });
  const [ferry, storm] = [nextId(), nextId()];
  for (const itemId of [ferry, storm]) {
    await ok('capture_item', { itemId, message: itemId === ferry ? 'Ferry' : 'Storm' });
    await ok('move_item_to_panel', { itemId, panelId: scenes, order: itemId === ferry ? [ferry] : [ferry, storm] });
    await ok('place_card', { cardId: nextId(), panelId: board, itemId, boxId: null, x: itemId === ferry ? 0 : 600, y: 0 });
  }
  const links = [nextId(), nextId()];
  await ok('link_items', { linkId: links[0], fromItemId: ferry, toItemId: storm, kindId: LEADS_TO });
  await ok('link_items', { linkId: links[1], fromItemId: storm, toItemId: ferry, kindId: fixedLineKindId(WORKSPACE_ID, 'related') });
  return { board, ferry, storm, links };
}

/** The table taken away and the change unrecorded, with no copy of the store in memory believing itself up to date. */
async function asTheReleaseFindsIt(): Promise<void> {
  await inTheStore((sql) => {
    sql.exec('DROP TABLE board_link_ends');
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  await abortAllDurableObjects();
}

function asOperator(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(`http://cockpit.test${path}`, { ...init, headers: { ...((init.headers as Record<string, string>) ?? {}), authorization: `Bearer ${SECRET}` } });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Whiteboard', () => {
  describe('an account from before link sides gains them and loses no link', () => {
    it('reads every link from before back with no sides, as it was, and keeps the sides of one drawn after', async () => {
      const { board, ferry, storm, links } = await linksFromBefore();
      const before = await whiteboardsRead();
      await asTheReleaseFindsIt();
      expect(await inTheStoreAsItIs(tableThere)).toBe(false);

      const after = await whiteboardsRead();

      expect(await inTheStoreAsItIs(tableThere)).toBe(true);
      expect(after.links).toEqual(before.links);
      expect(after.links.map((link) => link.id).sort()).toEqual([...links].sort());
      expect(after.linkEnds).toEqual([]);
      const third = nextId();
      await ok('unlink_items', { linkId: links[0] });
      await ok('link_items', { linkId: third, fromItemId: ferry, toItemId: storm, kindId: LEADS_TO, panelId: board, fromSide: 'bottom', toSide: 'left' });
      expect((await whiteboardsRead()).linkEnds).toEqual([{ panelId: board, linkId: third, from: 'bottom', to: 'left' }]);
    });

    it('refuses a side that is none of the four in the store itself', async () => {
      const { board, links } = await linksFromBefore();
      await whiteboardsRead();
      const refused = await inTheStoreAsItIs((sql) => {
        try {
          sql.exec(`INSERT INTO board_link_ends (id, tenant_id, panel_id, link_id, from_side, to_side, created_at) SELECT 'x', tenant_id, ?, ?, 'middle', NULL, ? FROM item_links WHERE id = ?`, board, links[0]!, AT, links[0]!);
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      });
      expect(refused).toMatch(/CHECK constraint failed/);
    });
  });

  describe('a backup restored brings held link sides back as they were', () => {
    it('puts the table after the links and Panels it points at', async () => {
      await linksFromBefore();
      const order = await inTheStoreAsItIs((sql) => tablesParentsFirst(sql, accountTables(sql)));
      expect(order.indexOf('board_link_ends')).toBeGreaterThan(order.indexOf('item_links'));
      expect(order.indexOf('board_link_ends')).toBeGreaterThan(order.indexOf('panels'));
    });

    it('restores a link’s sides over a later move', async () => {
      const { board, storm, links } = await linksFromBefore();
      await ok('move_link_end', { linkId: links[0], panelId: board, end: 'to', itemId: storm, side: 'bottom' });
      const taken = await (await asOperator(`/v1/operator/backup/accounts/${ACCOUNT_NAME}`)).json();
      await ok('move_link_end', { linkId: links[0], panelId: board, end: 'to', itemId: storm, side: 'top' });
      expect((await whiteboardsRead()).linkEnds).toEqual([{ panelId: board, linkId: links[0], from: null, to: 'top' }]);

      const res = await asOperator(`/v1/operator/restore/accounts/${ACCOUNT_NAME}?force=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(taken) });
      expect(res.status, await res.clone().text()).toBe(200);

      expect((await whiteboardsRead()).linkEnds).toEqual([{ panelId: board, linkId: links[0], from: null, to: 'bottom' }]);
    });
  });
});
