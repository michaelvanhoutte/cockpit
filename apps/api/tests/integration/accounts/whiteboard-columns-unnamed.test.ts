import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { getTableColumns, getTableName } from 'drizzle-orm';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { Whiteboards } from '@cockpit/shared/board';
import { boardBoxes, boardCards, boardLines, dashboards } from '../../../src/accounts/schema.js';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * "Whiteboard Panels: five columns stay behind once boards belong to Panels"
 * (issue 1919), the release before the drop: `dashboard_id` on the three board
 * tables and `layout_view` and `split_share` on `dashboards` stay in the store,
 * so the release before can still be rolled back to, and nothing in this one
 * names them. Drizzle writes and reads every column a table declares, so a
 * declared one would break the drop that follows; the declarations are asked
 * directly. Integration level, because the rest holds only against the real
 * store with the columns filled as the release before left them.
 */

const AT = '2026-11-23T10:00:00.000Z';
const LEFT_BEHIND = {
  board_cards: ['dashboard_id'],
  board_boxes: ['dashboard_id'],
  board_lines: ['dashboard_id'],
  dashboards: ['layout_view', 'split_share'],
} as const;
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

/** The five columns filled on every row, as the release before wrote them. */
function filledAsTheReleaseBefore(): Promise<void> {
  return inTheStore((sql) => {
    for (const table of BOARD_TABLES) {
      sql.exec(`UPDATE ${table} SET dashboard_id = (SELECT p.dashboard_id FROM panels p WHERE p.id = ${table}.panel_id)`);
    }
    sql.exec("UPDATE dashboards SET layout_view = 'side', split_share = 0.55");
  });
}

/** How many rows of each table hold a value in one of the five columns. */
function rowsHoldingOne(): Promise<Record<string, number>> {
  return inTheStore((sql) =>
    Object.fromEntries(
      Object.entries(LEFT_BEHIND).map(([table, columns]) => [
        table,
        sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${columns.map((column) => `${column} IS NOT NULL`).join(' OR ')}`).one().n,
      ]),
    ),
  );
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Whiteboard', () => {
  describe('once boards belong to Panels, the store keeps a board’s Dashboard and a Dashboard’s view and divider for the release before, and nothing names them', () => {
    it('keeps the five in the store, and reads and writes none of them', async () => {
      const held = await inTheStore((sql) => Object.fromEntries(Object.keys(LEFT_BEHIND).map((table) => [table, columnsOf(sql, table)])));
      const declared = Object.fromEntries(
        [boardCards, boardBoxes, boardLines, dashboards].map((table) => [getTableName(table), Object.values(getTableColumns(table)).map((column) => column.name)]),
      );

      for (const [table, columns] of Object.entries(LEFT_BEHIND)) {
        expect(held[table], table).toEqual(expect.arrayContaining([...columns]));
        expect(declared[table]!.filter((column) => (columns as readonly string[]).includes(column)), table).toEqual([]);
      }
    });

    it('reads the same Workspace, its whiteboard’s cards, boxes and lines included, with the five filled as the release before left them', async () => {
      await aDrawnWhiteboard();
      const before = await snapshot();
      expect([before.whiteboards.cards.length, before.whiteboards.boxes.length, before.whiteboards.lines.length]).toEqual([1, 1, 1]);

      await filledAsTheReleaseBefore();

      expect(await snapshot()).toEqual(before);
    });

    it('places a card, draws a box and a line, and adds a Dashboard beside them, filling none of the five', async () => {
      const { itemId } = await aDrawnWhiteboard();
      await filledAsTheReleaseBefore();
      const filled = await rowsHoldingOne();
      const second = nextId();
      await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: second, name: 'Ideas', kind: 'whiteboard' });

      const boxId = nextId();
      await ok('draw_box', { boxId, panelId: second, parentBoxId: null, label: 'Places', colour: null, x: 0, y: 0, w: 200, h: 100 });
      const cardId = nextId();
      await ok('place_card', { cardId, panelId: second, itemId, boxId, x: 5, y: 6 });
      const lineId = nextId();
      await ok('draw_line', { lineId, panelId: second, x1: 1, y1: 2, x2: 3, y2: 4, label: '' });
      const dashboardId = nextId();
      await ok('add_dashboard', { dashboardId, panelId: nextId(), name: 'Plot' });

      const read = await snapshot();
      expect(read.whiteboards.boxes).toContainEqual(expect.objectContaining({ id: boxId, panelId: second }));
      expect(read.whiteboards.cards).toContainEqual({ id: cardId, panelId: second, itemId, boxId, x: 5, y: 6 });
      expect(read.whiteboards.lines).toContainEqual({ id: lineId, panelId: second, x1: 1, y1: 2, x2: 3, y2: 4, label: '' });
      expect(read.dashboards.map((dashboard) => [dashboard.id, dashboard.name])).toContainEqual([dashboardId, 'Plot']);
      expect(await rowsHoldingOne()).toEqual(filled);
    });
  });
});
