import { beforeEach, describe, expect, inject, it } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { Whiteboards } from '@cockpit/shared/board';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, inTheStoreAsItIs, seedRegister, startFromEmpty } from '../seed.js';

/**
 * `0129-whiteboard-dashboard-columns-dropped` ("Whiteboard Panels: five columns
 * stay behind once boards belong to Panels…", issue 1919). Integration level,
 * because only the real store shows its columns: each case arranges its board
 * through the app, puts the five columns back holding values as the release
 * before left them, and takes the change off the account's record, which is the
 * account as this release meets it.
 */

const CHANGE = '0129-whiteboard-dashboard-columns-dropped';
const AT = '2026-11-25T10:00:00.000Z';
const BOARD_TABLES = ['board_cards', 'board_boxes', 'board_lines'] as const;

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

async function snapshot(): Promise<WorkspaceSnapshot & { whiteboards: Whiteboards }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  // Without when it was read, which differs between any two reads.
  const { generatedAt: _generatedAt, ...read } = (await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards };
  return read as WorkspaceSnapshot & { whiteboards: Whiteboards };
}

/** A whiteboard Panel on the first Dashboard holding a card of a filed Item inside a box, and a free line. */
async function aDrawnWhiteboard(): Promise<{ board: string; itemId: string }> {
  const board = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' });
  const scenes = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: scenes, name: 'Scenes', kind: 'items' });
  const itemId = nextId();
  await ok('capture_item', { itemId, message: 'Storm scene' });
  await ok('move_item_to_panel', { itemId, panelId: scenes, order: [itemId] });
  const boxId = nextId();
  await ok('draw_box', { boxId, panelId: board, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 400, h: 300 });
  await ok('place_card', { cardId: nextId(), panelId: board, itemId, boxId, x: 10, y: 20 });
  await ok('draw_line', { lineId: nextId(), panelId: board, x1: 0, y1: 0, x2: 50, y2: 60, label: 'leads' });
  return { board, itemId };
}

function columnsOf(sql: SqlStorage, table: string): string[] {
  return sql
    .exec<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
    .toArray()
    .map((column) => column.name);
}

/** The five columns as the release before left them, filled, and the change unrecorded, with no copy of the store in memory believing itself up to date. */
async function asTheReleaseFindsIt(): Promise<void> {
  await inTheStore((sql) => {
    // Added only where missing, so that a store the change never ran on is arranged the same way.
    const addTo = (table: string, column: string, type: string) => {
      if (!columnsOf(sql, table).includes(column)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    for (const table of BOARD_TABLES) {
      addTo(table, 'dashboard_id', 'text');
      sql.exec(`UPDATE ${table} SET dashboard_id = (SELECT p.dashboard_id FROM panels p WHERE p.id = ${table}.panel_id)`);
    }
    addTo('dashboards', 'layout_view', 'text');
    addTo('dashboards', 'split_share', 'real');
    sql.exec("UPDATE dashboards SET layout_view = 'side', split_share = 0.55");
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  await abortAllDurableObjects();
}

/** The five columns, wherever the store still has one. */
function leftovers(): Promise<string[]> {
  return inTheStoreAsItIs((sql) => [
    ...BOARD_TABLES.filter((table) => columnsOf(sql, table).includes('dashboard_id')).map((table) => `${table}.dashboard_id`),
    ...['layout_view', 'split_share'].filter((column) => columnsOf(sql, 'dashboards').includes(column)).map((column) => `dashboards.${column}`),
  ]);
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Whiteboard', () => {
  describe('once boards belong to Panels, a store keeps no column for a board’s Dashboard or a Dashboard’s view and divider, and nothing misses them', () => {
    it('leaves the three board tables without a Dashboard and the Dashboards without a view or divider', async () => {
      await aDrawnWhiteboard();
      await asTheReleaseFindsIt();
      expect(await leftovers()).toHaveLength(5);

      await snapshot();

      expect(await leftovers()).toEqual([]);
    });

    it('reads the same Workspace before and after, its whiteboard’s cards, boxes and lines included', async () => {
      await aDrawnWhiteboard();
      await asTheReleaseFindsIt();
      // Read with the columns back and the change recorded as run: the Workspace as the release before reads it.
      await inTheStoreAsItIs((sql) => sql.exec('INSERT INTO account_changes (name, applied_at) VALUES (?, ?)', CHANGE, AT));
      const before = await snapshot();
      expect(await leftovers()).toHaveLength(5);
      await inTheStoreAsItIs((sql) => sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE));
      await abortAllDurableObjects();
      expect(before.whiteboards.cards).toHaveLength(1);
      expect(before.whiteboards.boxes).toHaveLength(1);
      expect(before.whiteboards.lines).toHaveLength(1);

      const after = await snapshot();

      expect(await leftovers()).toEqual([]);
      expect(after).toEqual(before);
    });

    it('places a card, draws a box and a line, and adds a Dashboard after it', async () => {
      const { board, itemId } = await aDrawnWhiteboard();
      await asTheReleaseFindsIt();
      await snapshot();
      expect(await leftovers()).toEqual([]);
      const second = nextId();
      await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: second, name: 'Ideas', kind: 'whiteboard' });

      const boxId = nextId();
      await ok('draw_box', { boxId, panelId: second, parentBoxId: null, label: 'Places', colour: null, x: 0, y: 0, w: 200, h: 100 });
      const cardId = nextId();
      await ok('place_card', { cardId, panelId: second, itemId, boxId, x: 5, y: 6 });
      const lineId = nextId();
      await ok('draw_line', { lineId, panelId: second, x1: 1, y1: 2, x2: 3, y2: 4, label: '', start: null, end: null });
      const dashboardId = nextId();
      await ok('add_dashboard', { dashboardId, panelId: nextId(), name: 'Plot' });

      const read = await snapshot();
      expect(read.whiteboards.boxes).toContainEqual(expect.objectContaining({ id: boxId, panelId: second }));
      expect(read.whiteboards.cards).toContainEqual({ id: cardId, panelId: second, itemId, boxId, x: 5, y: 6 });
      expect(read.whiteboards.lines).toContainEqual({ id: lineId, panelId: second, x1: 1, y1: 2, x2: 3, y2: 4, label: '', start: null, end: null });
      expect(read.whiteboards.cards.filter((card) => card.panelId === board)).toHaveLength(1);
      expect(read.dashboards.map((dashboard) => [dashboard.id, dashboard.name])).toContainEqual([dashboardId, 'Plot']);
    });
  });
});
