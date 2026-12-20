import { beforeEach, describe, expect, inject, it } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { panelFilterAsStored, panelSortAsStored, type Panel } from '@cockpit/shared';
import { accountChanges } from '../../../src/accounts/changes.js';
import { rebuildTable } from '../../../src/accounts/rebuild.js';
import type { Statement } from '../../../src/accounts/up-to-date.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  inTheStore,
  seedRegister,
  startFromEmpty,
  storeNamed,
} from '../seed.js';

/**
 * Integration level, through the account's real store: `panels` is rebuilt
 * without its rules on kind and format, every row pointing at it kept, and a
 * Filter stored as kind *filter* ("Whiteboard Panels: Panel kinds are a
 * database rule…", issue 1916). Only the store can say what the rebuild keeps,
 * since it reads the store's own foreign keys.
 *
 * **Arranged as a store from before the change**: rows written straight into
 * the store, then `panels` put back the way the release before left it - its
 * rules on kind and format, a Filter stored as `items`, the change unrecorded -
 * and opened the way the first request of the day opens it.
 */

const CHANGE = '0122-panels-without-kind-rules';
const AT = '2026-11-20T10:00:00.000Z';
const GONE = '2026-11-21T10:00:00.000Z';

/** `panels` as the release before this one defined it, rules on kind and format included. */
const PANELS_BEFORE = `
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	\`kind\` text DEFAULT 'items' NOT NULL CHECK (kind IN ('items', 'text')),
	\`body\` text DEFAULT '' NOT NULL,
	\`read_only\` integer DEFAULT 0 NOT NULL CHECK (read_only IN (0, 1)),
	\`format\` text DEFAULT 'plain' NOT NULL CHECK (format IN ('plain', 'rich')),
	\`filter_conditions\` text,
	\`sort_criteria\` text,
	\`never_propose\` integer DEFAULT 0 NOT NULL CONSTRAINT "panels_never_propose_is_a_flag" CHECK(never_propose IN (0, 1)),
	\`columns\` text,
	\`colour\` text,
	\`stage_list_id\` text,
	\`view\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict
`;

/** `panels` without the rule on kind, which every row the store holds now meets. */
const PANELS_UNRULED = PANELS_BEFORE.replace("CHECK (kind IN ('items', 'text'))", '');

/** `PANELS_UNRULED` with the column `0126-panel-new-sections-at` adds, for a rebuild over a store that has run it. */
const PANELS_UNRULED_NOW = PANELS_UNRULED.replace('\t`view` text,\n', '\t`view` text,\n\t`new_sections_at` text,\n\t`show_categories` integer,\n\t`card_size` text,\n\t`deleted_place` text,\n\t`grouped_by` text,\n');

/** Every table that names a Panel, and the order its rows are compared in. */
const NAMING_A_PANEL: Record<string, string> = {
  panels: 'id',
  panel_items: 'panel_id, item_id',
  panel_placements: 'layout_id, panel_id',
  items: 'id',
  decision_history: 'id',
  rewrite_history: 'id',
};

const FILTER_CONDITIONS = panelFilterAsStored([[[{ field: 'priority', values: ['high'] }]]]);

function insert(sql: SqlStorage, table: string, row: Record<string, unknown>): void {
  const columns = Object.keys(row);
  sql.exec(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row),
  );
}

function anItem(sql: SqlStorage, id: string, proposedPanelId: string | null = null): void {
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
    proposed_panel_id: proposedPanelId,
  });
}

function aPanel(sql: SqlStorage, id: string, overrides: Record<string, unknown> = {}): void {
  insert(sql, 'panels', {
    id,
    tenant_id: ACCOUNT_NAME,
    dashboard_id: DASHBOARD_ID,
    name: `Panel ${id}`,
    folded_name: `panel ${id}`,
    created_at: AT,
    ...overrides,
  });
}

/**
 * A Panel of items with every column set and every kind of row naming it; a
 * Filter and a tombstoned Panel with rows of its own; and an Item, a decision
 * and a rewrite naming no Panel at all.
 */
function filled(sql: SqlStorage): void {
  aPanel(sql, 'p-items', {
    sort_criteria: panelSortAsStored([{ field: 'title', direction: 'asc' }]),
    columns: 'wide',
    colour: 'teal',
    view: 'board',
    stage_list_id: 'stages-1',
    never_propose: 1,
  });
  aPanel(sql, 'p-filter', { kind: 'filter', filter_conditions: FILTER_CONDITIONS, colour: 'rose' });
  aPanel(sql, 'p-gone', { deleted_at: GONE });

  anItem(sql, 'i-filed');
  anItem(sql, 'i-proposed', 'p-items');
  anItem(sql, 'i-plain');
  insert(sql, 'panel_items', { tenant_id: ACCOUNT_NAME, panel_id: 'p-items', item_id: 'i-filed', position: 0, created_at: AT, filed_at: AT });
  insert(sql, 'panel_items', { tenant_id: ACCOUNT_NAME, panel_id: 'p-gone', item_id: 'i-plain', position: 0, created_at: AT });

  const layout = sql.exec<{ id: string }>('SELECT id FROM layouts WHERE dashboard_id = ?', DASHBOARD_ID).toArray()[0]?.id ?? 'layout-1';
  sql.exec('INSERT OR IGNORE INTO layouts (id, tenant_id, dashboard_id, created_at) VALUES (?, ?, ?, ?)', layout, ACCOUNT_NAME, DASHBOARD_ID, AT);
  sql.exec('DELETE FROM panel_placements WHERE layout_id = ?', layout);
  insert(sql, 'panel_placements', { tenant_id: ACCOUNT_NAME, layout_id: layout, panel_id: 'p-items', row_index: 0, position: 0, span: 6 });
  insert(sql, 'panel_placements', { tenant_id: ACCOUNT_NAME, layout_id: layout, panel_id: 'p-filter', row_index: 0, position: 1, span: 6 });

  const decision = { tenant_id: ACCOUNT_NAME, workspace_id: WORKSPACE_ID, item_id: 'i-filed', decided_at: AT };
  insert(sql, 'decision_history', { ...decision, id: 'd-both', proposed_panel_id: 'p-items', chosen_panel_id: 'p-gone' });
  insert(sql, 'decision_history', { ...decision, id: 'd-chosen', proposed_panel_id: null, chosen_panel_id: 'p-items' });
  const rewrite = { tenant_id: ACCOUNT_NAME, workspace_id: WORKSPACE_ID, item_id: 'i-filed', title_before: 'Before', status: 'done', attempted_at: AT };
  insert(sql, 'rewrite_history', { ...rewrite, id: 'r-both', proposed_panel_id: 'p-items', panel_before_id: 'p-gone' });
  insert(sql, 'rewrite_history', { ...rewrite, id: 'r-none', proposed_panel_id: null, panel_before_id: null });
}

/**
 * The three whiteboard tables as the release before made them, empty, and the change that made them belong to a Panel
 * unrecorded ("Whiteboard Panels: the whiteboard is a pane every Dashboard carries…", issue 1917): it came after this
 * one, so no store from before this one has run it, and its tables point at `panels` in a way a rebuild does not carry.
 * The drop of the columns it left unused came later still, so it is unrecorded too and the Dashboards' two are back.
 */
function whiteboardsBeforeTheirPanels(sql: SqlStorage): void {
  for (const index of ['board_cards_panel_live_item', 'board_cards_tenant_panel', 'board_boxes_tenant_panel', 'board_lines_tenant_panel']) {
    sql.exec(`DROP INDEX IF EXISTS ${index}`);
  }
  for (const table of ['board_cards', 'board_lines', 'board_boxes']) sql.exec(`DROP TABLE ${table}`);
  const changes = accountChanges(ACCOUNT_NAME);
  for (const statement of ['0114-whiteboards', '0115-item-links']
    .flatMap((name) => changes.find((change) => change.name === name)!.statements)
    .filter((step): step is Statement => 'sql' in step && /`board_(cards|boxes|lines)`/.test(step.sql))) {
    sql.exec(statement.sql);
  }
  sql.exec('ALTER TABLE dashboards ADD COLUMN layout_view text');
  sql.exec('ALTER TABLE dashboards ADD COLUMN split_share real');
  // `0135-board-line-held-ends` came later too, and adds to the `board_lines` made again here.
  sql.exec(`DELETE FROM account_changes WHERE name IN ('0123-whiteboards-belong-to-panels', '0129-whiteboard-dashboard-columns-dropped', '0135-board-line-held-ends')`);
}

/** `panels` as the release before left it, and the change unrecorded, with no copy of the store in memory believing itself up to date. */
async function asBeforeTheChange(): Promise<void> {
  await inTheStore((sql) => {
    whiteboardsBeforeTheirPanels(sql);
    sql.exec(`UPDATE panels SET kind = 'items' WHERE kind = 'filter'`);
    // `0126-panel-new-sections-at` came after this one, so no store from before this one has its column.
    sql.exec('ALTER TABLE panels DROP COLUMN new_sections_at');
    sql.exec(`DELETE FROM account_changes WHERE name = '0126-panel-new-sections-at'`);
    // Likewise `0131-panel-show-categories`.
    sql.exec('ALTER TABLE panels DROP COLUMN show_categories');
    sql.exec(`DELETE FROM account_changes WHERE name = '0131-panel-show-categories'`);
    // Likewise `0151-panel-card-size`.
    sql.exec('ALTER TABLE panels DROP COLUMN card_size');
    sql.exec(`DELETE FROM account_changes WHERE name = '0151-panel-card-size'`);
    // Likewise `0152-deletes-keep-what-they-cleared`, whose Items columns and index the rebuild of `panels` leaves alone.
    sql.exec('ALTER TABLE panels DROP COLUMN grouped_by');
    sql.exec(`DELETE FROM account_changes WHERE name = '0154-panel-grouped-by'`);
    sql.exec('ALTER TABLE panels DROP COLUMN deleted_place');
    sql.exec('DROP INDEX IF EXISTS items_tenant_stage_cleared_by');
    sql.exec('ALTER TABLE items DROP COLUMN stage_before_delete');
    sql.exec('ALTER TABLE items DROP COLUMN stage_cleared_by');
    sql.exec(`DELETE FROM account_changes WHERE name = '0152-deletes-keep-what-they-cleared'`);
    rebuildTable(sql, { table: 'panels', definition: PANELS_BEFORE });
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  // A value kept beside the tables, as the alarm keeps the account it checks:
  // the Durable Object holds it in a table of its own that may not be read.
  await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => state.storage.put('kept-beside', 1));
  await abortAllDurableObjects();
}

/** Every row of every table naming a Panel, as the store holds it, without opening it. */
function rowsNamingAPanel(): Promise<Record<string, Record<string, SqlStorageValue>[]>> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    Object.fromEntries(
      Object.entries(NAMING_A_PANEL).map(([table, order]) => [table, sql.exec(`SELECT * FROM ${table} ORDER BY ${order}`).toArray()]),
    ),
  );
}

async function workspacePanels(): Promise<Panel[]> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { panels: Panel[] }).panels;
}

function kinds(): Promise<Record<string, string>> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    Object.fromEntries(sql.exec<{ id: string; kind: string }>('SELECT id, kind FROM panels').toArray().map((row) => [row.id, row.kind])),
  );
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Panels', () => {
  describe('opening an account after the release keeps every Panel and every row that names one', () => {
    it('keeps filings, Layout places, recurring Items’ Panels, proposals and both histories naming each Panel, empty references empty, a deleted Panel deleted', async () => {
      await inTheStore(filled);
      await asBeforeTheChange();
      const before = await rowsNamingAPanel();
      expect(before.panels!.find((row) => row.id === 'p-filter')).toMatchObject({ kind: 'items' });
      const rowids = () =>
        inStoreAsItIs(ACCOUNT_NAME, (sql) => ({
          panels: sql.exec('SELECT rowid, id FROM panels ORDER BY id').toArray(),
          panel_items: sql.exec('SELECT rowid, panel_id, item_id FROM panel_items ORDER BY panel_id, item_id').toArray(),
        }));
      const rowidsBefore = await rowids();

      await workspacePanels();

      // Rowids too, which the Panels' order made falls back on.
      expect(await rowids()).toEqual(rowidsBefore);
      // Without the place for a new section, which the same opening adds as null on every Panel (`0126-panel-new-sections-at`),
      // and the record of a delete `0152-deletes-keep-what-they-cleared` adds as null on every Panel and Item.
      const opened = await rowsNamingAPanel();
      const after: typeof opened = {
        ...Object.fromEntries(Object.entries(opened).map(([table, rows]) => [table, rows.map(({ stage_before_delete: _stage, stage_cleared_by: _by, ...row }) => row)])),
        panels: opened.panels!.map(({ new_sections_at: _at, show_categories: _on, card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => row),
      };
      // The Filter is the one row that changes, and only in its kind.
      const expected = {
        ...before,
        panels: before.panels!.map((row) => (row.id === 'p-filter' ? { ...row, kind: 'filter' } : row)),
      };
      expect(after).toEqual(expected);
      for (const table of Object.keys(NAMING_A_PANEL)) expect(after[table]!.length, table).toBeGreaterThan(0);
    });

    it('rebuilds an account with 2,000 filings and 500 history rows within one opening', async () => {
      await inTheStore((sql) => {
        filled(sql);
        for (let n = 0; n < 2000; n += 1) {
          anItem(sql, `bulk-${n}`, n % 4 === 0 ? 'p-items' : null);
          insert(sql, 'panel_items', { tenant_id: ACCOUNT_NAME, panel_id: n % 2 ? 'p-items' : 'p-gone', item_id: `bulk-${n}`, position: n, created_at: AT });
        }
        for (let n = 0; n < 250; n += 1) {
          const shared = { tenant_id: ACCOUNT_NAME, workspace_id: WORKSPACE_ID, item_id: `bulk-${n}` };
          insert(sql, 'decision_history', { ...shared, id: `bulk-d-${n}`, proposed_panel_id: 'p-items', chosen_panel_id: 'p-items', decided_at: AT });
          insert(sql, 'rewrite_history', { ...shared, id: `bulk-r-${n}`, title_before: 'Before', status: 'done', attempted_at: AT, proposed_panel_id: 'p-items' });
        }
      });
      await asBeforeTheChange();
      const before = await rowsNamingAPanel();

      const started = performance.now();
      const panels = await workspacePanels();
      const took = Math.round(performance.now() - started);
      // Not a limit, which this runner cannot hold for a deployed object: said, for the pull request.
      console.log(JSON.stringify({ level: 'info', message: 'opened an account rebuilding panels', data: { ms: took } }));

      expect(panels.map((panel) => panel.id)).toContain('p-items');
      const after = await rowsNamingAPanel();
      for (const table of Object.keys(NAMING_A_PANEL)) expect(after[table]!.length, table).toBe(before[table]!.length);
      expect(after.panel_items!.length).toBeGreaterThanOrEqual(2000);
    });
  });

  describe('a rebuild that would leave a row naming a Panel that is not there refuses, and leaves the account as it was', () => {
    it('names the table and the row, changes nothing, and refuses the same way when tried again', async () => {
      await inTheStore((sql) => {
        whiteboardsBeforeTheirPanels(sql);
        filled(sql);
      });
      const before = await rowsNamingAPanel();
      const shape = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'panels' ORDER BY name`).toArray(),
      );

      // Only a rebuild that leaves a Panel out can reach this: a Durable Object
      // refuses a row naming a Panel that does not exist the moment it is written.
      const attempt = () =>
        runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
          try {
            state.storage.transactionSync(() =>
              rebuildTable(state.storage.sql, { table: 'panels', definition: PANELS_UNRULED_NOW, keep: `id <> 'p-gone'` }),
            );
            return null;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });

      const first = await attempt();
      expect(first).toMatch(/panel_items|decision_history|rewrite_history/);
      expect(first).toContain('"p-gone"');
      expect(await rowsNamingAPanel()).toEqual(before);
      expect(
        await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
          sql.exec<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'panels' ORDER BY name`).toArray(),
        ),
      ).toEqual(shape);

      expect(await attempt()).toBe(first);
    });

    it('refuses a definition that leaves a column out without naming it as dropped, and drops one it names', async () => {
      await inTheStore((sql) => {
        whiteboardsBeforeTheirPanels(sql);
        filled(sql);
      });
      const before = await rowsNamingAPanel();
      const withoutView = PANELS_UNRULED_NOW.replace('\t`view` text,\n', '');
      const attempt = (drops?: string[]) =>
        runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
          try {
            state.storage.transactionSync(() =>
              rebuildTable(state.storage.sql, { table: 'panels', definition: withoutView, ...(drops ? { drops } : {}) }),
            );
            return null;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });

      expect(await attempt()).toBe('rebuilding panels would drop its column view, which the rebuild does not name as dropped');
      expect(await rowsNamingAPanel()).toEqual(before);

      // One an index names is refused before anything is copied, naming the index.
      const withoutFoldedName = PANELS_UNRULED_NOW.replace('\t`folded_name` text NOT NULL,\n', '');
      expect(
        await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
          try {
            state.storage.transactionSync(() =>
              rebuildTable(state.storage.sql, { table: 'panels', definition: withoutFoldedName, drops: ['folded_name'] }),
            );
            return null;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        }),
      ).toMatch(/^rebuilding panels would drop its column folded_name, which its index \S+ names$/);
      expect(await rowsNamingAPanel()).toEqual(before);

      expect(await attempt(['view'])).toBeNull();
      const columns = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('panels')`).toArray().map((row) => row.name),
      );
      expect(columns).not.toContain('view');
    });
  });

  describe('a Filter is stored as a Filter, and reads exactly as before', () => {
    it('reads one stored before the release as a Filter with its conditions, sort, columns and colour, and the other Panels as they were', async () => {
      await inTheStore(filled);
      await inTheStore((sql) =>
        sql.exec(`UPDATE panels SET sort_criteria = ?, columns = 'narrow' WHERE id = 'p-filter'`, panelSortAsStored([{ field: 'dueDate', direction: 'desc' }])),
      );
      await asBeforeTheChange();

      const panels = await workspacePanels();

      expect(panels.find((panel) => panel.id === 'p-filter')).toMatchObject({
        kind: 'filter',
        filter: { sets: [[[{ field: 'priority', values: ['high'] }]]], groupBy: 'none' },
        sort: [{ field: 'dueDate', direction: 'desc' }],
        columns: 'narrow',
        colour: 'rose',
      });
      expect(panels.find((panel) => panel.id === 'p-items')).toMatchObject({
        kind: 'items',
        filter: null,
        sort: [{ field: 'title', direction: 'asc' }],
        columns: 'wide',
        colour: 'teal',
        view: 'board',
        neverPropose: true,
      });
      expect(panels.map((panel) => panel.id)).not.toContain('p-gone');
    });

    it('stores one made after the release as kind filter', async () => {
      const panelId = '018f0000-0000-7000-8000-000000000916';
      const res = await asUser(`http://cockpit.test/v1/commands/add_panel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: '018f0000-0000-7000-8000-000000001916', issuedAt: AT, workspaceId: WORKSPACE_ID, dashboardId: DASHBOARD_ID, panelId, name: 'Due soon', kind: 'filter' }),
      });
      expect(res.status, await res.clone().text()).toBe(200);

      expect((await kinds())[panelId]).toBe('filter');
      expect((await workspacePanels()).find((panel) => panel.id === panelId)).toMatchObject({ kind: 'filter', filter: { sets: [], groupBy: 'none' } });
    });
  });

  describe('a Panel of a kind this release cannot draw still reads, as it is stored', () => {
    it('returns it with its kind, beside every other Panel', async () => {
      await inTheStore((sql) => {
        filled(sql);
        aPanel(sql, 'p-board', { kind: 'timeline', colour: 'teal' });
      });

      const panels = await workspacePanels();

      expect(panels.find((panel) => panel.id === 'p-board')).toMatchObject({ kind: 'timeline', name: 'Panel p-board', colour: 'teal', filter: null });
      expect(panels.map((panel) => panel.id).sort()).toEqual(['p-board', 'p-filter', 'p-items', ...(await firstPanels())].sort());
    });
  });
});

/** The Panels an account arrives with, which every read carries beside the ones a case writes. */
function firstPanels(): Promise<string[]> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ id: string }>(
        `SELECT p.id FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
          WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND p.deleted_at IS NULL AND p.id NOT LIKE 'p-%'`,
        WORKSPACE_ID,
      )
      .toArray()
      .map((row) => row.id),
  );
}
