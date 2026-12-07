import { beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { Panel } from '@cockpit/shared';
import type { Whiteboards } from '@cockpit/shared/board';
import { accountChanges } from '../../../src/accounts/changes.js';
import type { Statement } from '../../../src/accounts/up-to-date.js';
import { ACCOUNT_NAME, DASHBOARD_ID, FIRST_PANEL_ID, WORKSPACE_ID, asUser, inStoreAsItIs, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * Integration level, through the account's real store: whiteboard content found
 * under a Dashboard gets a *Whiteboard* Panel, and the three whiteboard tables
 * are rebuilt to belong to a Panel ("Whiteboard Panels: the whiteboard is a
 * pane every Dashboard carries…", issue 1917). Only the store can say what the
 * change makes and keeps.
 *
 * **Arranged as a store from before the change**: the three tables put back as
 * the release before made them, rows written straight into them, the change
 * unrecorded, then opened the way the first request of the day opens it.
 */

const CHANGE = '0123-whiteboards-belong-to-panels';
/** The drop of the columns this change leaves unused, which no store from before it has run either. */
const COLUMNS_DROPPED = '0129-whiteboard-dashboard-columns-dropped';
/** The held ends added to the free lines' table later, which no store from before it has either. */
const HELD_ENDS = '0135-board-line-held-ends';
const AT = '2026-11-20T10:00:00.000Z';
const GONE = '2026-11-21T10:00:00.000Z';
const OTHER_DASHBOARD = 'dash-plot';
const DELETED_DASHBOARD = 'dash-gone';

/** The statements of the release before that made the three tables and their indexes, as an account still on it holds them. */
function tablesBefore(): readonly Statement[] {
  const changes = accountChanges(ACCOUNT_NAME);
  return ['0114-whiteboards', '0115-item-links']
    .flatMap((name) => changes.find((change) => change.name === name)!.statements)
    .filter((step): step is Statement => 'sql' in step && /`board_(cards|boxes|lines)`/.test(step.sql));
}

function insert(sql: SqlStorage, table: string, row: Record<string, unknown>): void {
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...Object.values(row));
}

function aDashboard(sql: SqlStorage, id: string, name: string, deletedAt: string | null = null): void {
  insert(sql, 'dashboards', { id, tenant_id: ACCOUNT_NAME, workspace_id: WORKSPACE_ID, name, folded_name: name.toLowerCase(), created_at: AT, deleted_at: deletedAt });
}

function anItem(sql: SqlStorage, id: string): void {
  insert(sql, 'items', {
    id,
    tenant_id: ACCOUNT_NAME,
    workspace_id: WORKSPACE_ID,
    source: 'internal',
    title: `Item ${id}`,
    status: 'to_process',
    unseen: 0,
    created_at: AT,
    updated_at: AT,
  });
}

function aBox(sql: SqlStorage, id: string, dashboardId: string, parentBoxId: string | null = null, deletedAt: string | null = null): void {
  insert(sql, 'board_boxes', { id, tenant_id: ACCOUNT_NAME, dashboard_id: dashboardId, parent_box_id: parentBoxId, label: `Box ${id}`, x: 10, y: 20, w: 300, h: 200, created_at: AT, deleted_at: deletedAt });
}

function aCard(sql: SqlStorage, id: string, dashboardId: string, itemId: string, boxId: string | null = null, deletedAt: string | null = null): void {
  insert(sql, 'board_cards', { id, tenant_id: ACCOUNT_NAME, dashboard_id: dashboardId, item_id: itemId, box_id: boxId, x: 30, y: 40, created_at: AT, deleted_at: deletedAt });
}

function aLine(sql: SqlStorage, id: string, dashboardId: string): void {
  insert(sql, 'board_lines', { id, tenant_id: ACCOUNT_NAME, dashboard_id: dashboardId, x1: 0, y1: 0, x2: 50, y2: 60, label: 'leads', created_at: AT });
}

/**
 * The three tables as the release before left them, empty, the Dashboards' view and divider back, and the change and
 * the later drop unrecorded, with no copy of the store in memory believing itself up to date.
 */
async function asBeforeTheChange(arrange: (sql: SqlStorage) => void = () => undefined): Promise<void> {
  await inTheStore((sql) => {
    for (const index of ['board_cards_panel_live_item', 'board_cards_tenant_panel', 'board_boxes_tenant_panel', 'board_lines_tenant_panel']) {
      sql.exec(`DROP INDEX IF EXISTS ${index}`);
    }
    for (const table of ['board_cards', 'board_lines', 'board_boxes']) sql.exec(`DROP TABLE ${table}`);
    for (const statement of tablesBefore()) sql.exec(statement.sql);
    sql.exec('ALTER TABLE dashboards ADD COLUMN layout_view text');
    sql.exec('ALTER TABLE dashboards ADD COLUMN split_share real');
    sql.exec('DELETE FROM account_changes WHERE name IN (?, ?, ?)', CHANGE, COLUMNS_DROPPED, HELD_ENDS);
    arrange(sql);
  });
  await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => state.storage.put('kept-beside', 1));
  await abortAllDurableObjects();
}

async function read(): Promise<{ panels: Panel[]; whiteboards: Whiteboards }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as { panels: Panel[]; whiteboards: Whiteboards };
}

const whiteboardPanels = (panels: readonly Panel[]) => panels.filter((panel) => panel.kind === 'whiteboard');

/** Every row of the three tables, as the store holds them, without opening it. */
function boardRows(): Promise<Record<string, Record<string, SqlStorageValue>[]>> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    Object.fromEntries(['board_cards', 'board_boxes', 'board_lines'].map((table) => [table, sql.exec(`SELECT * FROM ${table} ORDER BY id`).toArray()])),
  );
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Whiteboard', () => {
  describe('content found under a Dashboard gets a Whiteboard Panel', () => {
    it('gives a Dashboard with live cards, boxes and lines a Whiteboard Panel at its foot holding them, boxes inside boxes kept', async () => {
      await asBeforeTheChange((sql) => {
        anItem(sql, 'i-acme');
        anItem(sql, 'i-globex');
        aBox(sql, 'b-companies', DASHBOARD_ID);
        aBox(sql, 'b-people', DASHBOARD_ID, 'b-companies');
        aCard(sql, 'c-acme', DASHBOARD_ID, 'i-acme', 'b-people');
        aCard(sql, 'c-globex', DASHBOARD_ID, 'i-globex', null, GONE);
        aLine(sql, 'l-leads', DASHBOARD_ID);
        // An arranged Dashboard, one row of its Panels and a Section under it, so its foot is a row past both.
        const layout = sql.exec<{ id: string }>('SELECT id FROM layouts WHERE dashboard_id = ?', DASHBOARD_ID).toArray()[0]?.id ?? 'layout-1';
        sql.exec('INSERT OR IGNORE INTO layouts (id, tenant_id, dashboard_id, created_at) VALUES (?, ?, ?, ?)', layout, ACCOUNT_NAME, DASHBOARD_ID, AT);
        sql.exec('DELETE FROM panel_placements WHERE layout_id = ?', layout);
        sql.exec('DELETE FROM layout_rows WHERE layout_id = ?', layout);
        // Panel 1 kept, as an account used before a new one started with no Panel keeps it: a Panel for the row.
        sql.exec('UPDATE panels SET deleted_at = NULL WHERE id = ?', FIRST_PANEL_ID);
        const first = sql.exec<{ id: string }>('SELECT id FROM panels WHERE dashboard_id = ? AND deleted_at IS NULL LIMIT 1', DASHBOARD_ID).one().id;
        insert(sql, 'layout_rows', { tenant_id: ACCOUNT_NAME, layout_id: layout, row_index: 0, height: null, title: null });
        insert(sql, 'panel_placements', { tenant_id: ACCOUNT_NAME, layout_id: layout, panel_id: first, row_index: 0, position: 0, span: 12 });
        insert(sql, 'layout_rows', { tenant_id: ACCOUNT_NAME, layout_id: layout, row_index: 1, height: null, title: 'Later' });
      });
      const before = await boardRows();

      const { panels, whiteboards } = await read();

      const [plan] = whiteboardPanels(panels);
      expect(whiteboardPanels(panels)).toHaveLength(1);
      expect(plan).toMatchObject({ name: 'Whiteboard', dashboardId: DASHBOARD_ID });
      expect(whiteboards.boxes.map((box) => [box.id, box.panelId, box.parentBoxId])).toEqual([
        ['b-companies', plan!.id, null],
        ['b-people', plan!.id, 'b-companies'],
      ]);
      expect(whiteboards.cards).toEqual([{ id: 'c-acme', panelId: plan!.id, itemId: 'i-acme', boxId: 'b-people', x: 30, y: 40 }]);
      expect(whiteboards.lines).toEqual([{ id: 'l-leads', panelId: plan!.id, x1: 0, y1: 0, x2: 50, y2: 60, label: 'leads', start: null, end: null }]);
      // Every row kept as it was, the card taken off included for its Undo, now naming the Panel instead of the Dashboard.
      const after = await boardRows();
      for (const table of Object.keys(before)) {
        // A free line gains loose ends from the later held ends change (issue 2066).
        const heldEnds = table === 'board_lines' ? { start_on: null, start_inside: null, start_side: null, end_on: null, end_inside: null, end_side: null } : {};
        expect(after[table], table).toEqual(before[table]!.map(({ dashboard_id: _dashboard, ...row }) => ({ ...row, panel_id: plan!.id, ...heldEnds })));
      }
      const arranged = await inStoreAsItIs(ACCOUNT_NAME, (sql) => ({
        cells: sql
          .exec<{ panel_id: string; row_index: number; span: number }>(
            `SELECT p.panel_id, p.row_index, p.span FROM panel_placements p JOIN layouts l ON l.id = p.layout_id WHERE l.dashboard_id = ? ORDER BY p.row_index, p.position`,
            DASHBOARD_ID,
          )
          .toArray(),
        rows: sql
          .exec<{ row_index: number; title: string | null }>(
            `SELECT r.row_index, r.title FROM layout_rows r JOIN layouts l ON l.id = r.layout_id WHERE l.dashboard_id = ? ORDER BY r.row_index`,
            DASHBOARD_ID,
          )
          .toArray(),
      }));
      // At the foot, below the Section, in a row of its own.
      expect(arranged.cells.at(-1)).toEqual({ panel_id: plan!.id, row_index: 2, span: 12 });
      expect(arranged.rows.map((row) => [row.row_index, row.title])).toEqual([[0, null], [1, 'Later'], [2, null]]);
    });

    it('makes no Panel where no Dashboard holds anything', async () => {
      await asBeforeTheChange();
      const panelsBefore = await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT id FROM panels ORDER BY id').toArray());

      const { panels } = await read();

      expect(whiteboardPanels(panels)).toEqual([]);
      expect(await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT id FROM panels ORDER BY id').toArray())).toEqual(panelsBefore);
    });

    it('numbers the name on a Dashboard already holding a Panel named Whiteboard', async () => {
      await asBeforeTheChange((sql) => {
        insert(sql, 'panels', { id: 'p-whiteboard', tenant_id: ACCOUNT_NAME, dashboard_id: DASHBOARD_ID, name: 'Whiteboard', folded_name: 'whiteboard', created_at: AT });
        aBox(sql, 'b-companies', DASHBOARD_ID);
      });

      const { panels } = await read();

      expect(whiteboardPanels(panels).map((panel) => panel.name)).toEqual(['Whiteboard (2)']);
    });

    it('gives each of two Dashboards with content a Panel of its own', async () => {
      await asBeforeTheChange((sql) => {
        aDashboard(sql, OTHER_DASHBOARD, 'Plot');
        aBox(sql, 'b-here', DASHBOARD_ID);
        aLine(sql, 'l-there', OTHER_DASHBOARD);
      });

      const { panels, whiteboards } = await read();

      const made = whiteboardPanels(panels);
      expect(made.map((panel) => panel.dashboardId).sort()).toEqual([DASHBOARD_ID, OTHER_DASHBOARD].sort());
      const on = (dashboardId: string) => made.find((panel) => panel.dashboardId === dashboardId)!.id;
      expect(whiteboards.boxes.map((box) => box.panelId)).toEqual([on(DASHBOARD_ID)]);
      expect(whiteboards.lines.map((line) => line.panelId)).toEqual([on(OTHER_DASHBOARD)]);
    });

    it('leaves out a card whose Dashboard is deleted, naming it in the log, and gives that Dashboard no Panel', async () => {
      await asBeforeTheChange((sql) => {
        aDashboard(sql, DELETED_DASHBOARD, 'Old', GONE);
        anItem(sql, 'i-acme');
        aCard(sql, 'c-gone', DELETED_DASHBOARD, 'i-acme');
      });
      const warn = vi.spyOn(console, 'warn');
      try {
        const { panels } = await read();
        expect(whiteboardPanels(panels)).toEqual([]);
        const logged = warn.mock.calls
          .map(([line]) => JSON.parse(String(line)) as { message: string; data?: { change?: string; rows?: number } })
          .filter((line) => line.data?.change === CHANGE);
        expect(logged).toEqual([{ level: 'warn', message: expect.stringMatching(/left out/), data: { change: CHANGE, rows: 1 } }]);
      } finally {
        warn.mockRestore();
      }
      expect((await boardRows()).board_cards).toEqual([]);
    });
  });

  describe('a row that would point at nothing after the rebuild makes the change refuse, and leaves the account as it was', () => {
    it('names the row, changes nothing, and refuses the same way when tried again', async () => {
      // A card on a live Dashboard inside a box of a deleted one: the box is left out, the card is not.
      await asBeforeTheChange((sql) => {
        aDashboard(sql, DELETED_DASHBOARD, 'Old', GONE);
        anItem(sql, 'i-acme');
        aBox(sql, 'b-gone', DELETED_DASHBOARD);
        aCard(sql, 'c-acme', DASHBOARD_ID, 'i-acme', 'b-gone');
      });
      const before = await boardRows();
      const panelsBefore = await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT id FROM panels ORDER BY id').toArray());

      const attempt = async () => {
        let said: string;
        try {
          said = JSON.stringify(await storeNamed(ACCOUNT_NAME).workspaces(ACCOUNT_NAME));
        } catch (error) {
          said = error instanceof Error ? error.message : String(error);
        }
        await abortAllDurableObjects();
        return said;
      };
      const first = await attempt();
      expect(first).toMatch(new RegExp(`${CHANGE}.*board_cards.*box_id.*b-gone`));
      expect(await boardRows()).toEqual(before);
      expect(await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT id FROM panels ORDER BY id').toArray())).toEqual(panelsBefore);
      expect(await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', CHANGE).toArray())).toEqual([]);
      expect(await attempt()).toBe(first);
    });
  });
});
