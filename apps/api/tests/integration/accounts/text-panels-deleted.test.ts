import { beforeEach, describe, expect, inject, it } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inTheStore,
  inTheStoreAsItIs,
  seedRegister,
  startFromEmpty,
  storeNamed,
} from '../seed.js';

/**
 * `0124-text-panels-deleted` ("Dashboards: Panels of text go unused", issue
 * 1932). Integration level, because the rule only holds against the real store
 * bringing itself up to date: no request can make a Panel of text any more, so
 * each case arranges its Dashboard through the app, turns the Panels it names
 * into Panels of text in the store, and takes the change off the account's
 * record of what it has applied, which is the account as the release meets it.
 * A backup from before the change is restored in restore.test.ts.
 */

const CHANGE = '0124-text-panels-deleted';
const AT = '2026-11-22T10:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function send(command: string, body: Record<string, unknown>): Promise<void> {
  const res = await asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
}

async function snapshot(workspaceId: string = WORKSPACE_ID): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  // Without when it was read, which differs between any two reads.
  const { generatedAt: _generatedAt, ...read } = (await res.json()) as WorkspaceSnapshot;
  return read as WorkspaceSnapshot;
}

type Row = { title?: string; cells: string[] };

/** A Dashboard of its own holding these Panels, arranged into these rows: a string is a Section's title, and `filters` are Filters. */
async function aDashboardArranged(
  rows: (string[] | string)[],
  filters: readonly string[] = [],
): Promise<{ dashboardId: string; ids: Record<string, string> }> {
  const dashboardId = nextId();
  const arrivesWith = nextId();
  await send('add_dashboard', { dashboardId, panelId: arrivesWith, name: `Board ${seq}` });
  await send('delete_panel', { panelId: arrivesWith });
  const ids: Record<string, string> = {};
  for (const name of rows.flatMap((row) => (typeof row === 'string' ? [] : row))) {
    ids[name] = nextId();
    await send('add_panel', { dashboardId, panelId: ids[name], name, kind: filters.includes(name) ? 'filter' : 'items' });
  }
  await send('save_layout', {
    dashboardId,
    layoutId: nextId(),
    carriesSections: true,
    rows: rows.map((row) =>
      typeof row === 'string'
        ? { height: null, title: row, cells: [] }
        : { height: null, cells: row.map((name) => ({ panelId: ids[name]!, span: 12 / row.length })) },
    ),
  });
  return { dashboardId, ids };
}

/** These Panels made Panels of text holding some words, and the account put back to before the change. */
async function asTheReleaseFindsIt(textPanelIds: readonly string[], more: (sql: SqlStorage) => void = () => {}): Promise<void> {
  await inTheStore((sql) => {
    for (const id of textPanelIds) {
      sql.exec(`UPDATE panels SET kind = 'text', body = ?, format = 'rich', read_only = 1 WHERE id = ?`, `Words in ${id}`, id);
    }
    more(sql);
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  // The store remembers it is up to date until it is opened afresh.
  await abortAllDurableObjects();
}

/** The Dashboard's rows as the read draws them, by Panel name. */
function rowsOn(read: WorkspaceSnapshot, dashboardId: string): Row[] {
  const names = new Map(read.panels.map((panel) => [panel.id, panel.name]));
  const layout = read.layouts.find((one) => one.dashboardId === dashboardId);
  return (layout?.rows ?? []).map((row) => ({
    ...(row.title === undefined ? {} : { title: row.title }),
    cells: row.cells.map((cell) => names.get(cell.panelId) ?? `missing ${cell.panelId}`),
  }));
}

/** What the store holds for a Dashboard's arrangement: its rows and each Panel's place, as stored. */
function storedArrangement(dashboardId: string) {
  return inTheStoreAsItIs((sql) => ({
    rows: sql
      .exec<{ row_index: number; title: string | null }>(
        `SELECT r.row_index, r.title FROM layout_rows r JOIN layouts l ON l.id = r.layout_id
          WHERE l.dashboard_id = ? ORDER BY r.row_index`,
        dashboardId,
      )
      .toArray(),
    places: sql
      .exec<{ name: string; row_index: number }>(
        `SELECT p.name, c.row_index FROM panel_placements c JOIN layouts l ON l.id = c.layout_id JOIN panels p ON p.id = c.panel_id
          WHERE l.dashboard_id = ? ORDER BY c.row_index, c.position`,
        dashboardId,
      )
      .toArray(),
  }));
}

function textPanelsLive(): Promise<number> {
  return inTheStoreAsItIs(
    (sql) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM panels WHERE kind = 'text' AND deleted_at IS NULL`).toArray()[0]!.n,
  );
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Dashboards', () => {
  describe('once an account is next opened, every Panel of text it held is gone, as if deleted from its menu, and the rest of its Dashboards is untouched', () => {
    it('gives the row to the Panel of items beside it', async () => {
      const { dashboardId, ids } = await aDashboardArranged([['Waiting on', 'Weekly agenda']]);
      await asTheReleaseFindsIt([ids['Weekly agenda']!]);

      const read = await snapshot();

      expect(rowsOn(read, dashboardId)).toEqual([{ cells: ['Waiting on'] }]);
      expect(await storedArrangement(dashboardId)).toEqual({
        rows: [{ row_index: 0, title: null }],
        places: [{ name: 'Waiting on', row_index: 0 }],
      });
    });

    it('takes away an untitled row it had to itself, and keeps a Section above one', async () => {
      const { dashboardId, ids } = await aDashboardArranged([['Waiting on'], 'This week', ['Weekly agenda'], ['Reading list'], ['Notes']]);
      await asTheReleaseFindsIt([ids['Weekly agenda']!, ids['Notes']!]);

      const read = await snapshot();

      expect(rowsOn(read, dashboardId)).toEqual([
        { cells: ['Waiting on'] },
        { title: 'This week', cells: [] },
        { cells: ['Reading list'] },
      ]);
      expect((await storedArrangement(dashboardId)).rows).toEqual([
        { row_index: 0, title: null },
        { row_index: 1, title: 'This week' },
        { row_index: 3, title: null },
      ]);
    });

    it('takes them off every Dashboard of every Workspace', async () => {
      await alsoWorkspaces();
      const { ids } = await aDashboardArranged([['Waiting on', 'Weekly agenda']]);
      await asTheReleaseFindsIt([ids['Weekly agenda']!, 'ws-atlas-panel-1']);

      const here = await snapshot();
      const there = await snapshot('ws-atlas');

      expect(here.panels.map((panel) => panel.name)).not.toContain('Weekly agenda');
      expect(there.panels.map((panel) => panel.id)).not.toContain('ws-atlas-panel-1');
      expect(await textPanelsLive()).toBe(0);
    });

    it('leaves the Panels of items and Filters beside them as they were: rows, places, filings and settings', async () => {
      const { dashboardId, ids } = await aDashboardArranged([['Waiting on', 'Due soon'], ['Weekly agenda']], ['Due soon']);
      const itemId = nextId();
      await send('set_panel_filter', { panelId: ids['Due soon']!, sets: [[[{ field: 'dueDate', window: 'week', orOverdue: true }]]] });
      await send('capture_item', { itemId, message: 'Reply to Bart' });
      await send('move_item_to_panel', { itemId, panelId: ids['Waiting on']!, order: [itemId] });
      await send('set_panel_settings', { panelId: ids['Waiting on']!, neverPropose: true, columns: 'wide' });
      const before = await snapshot();
      await asTheReleaseFindsIt([ids['Weekly agenda']!]);

      const after = await snapshot();

      const kept = (read: WorkspaceSnapshot) => ({
        panels: read.panels.filter((panel) => panel.id !== ids['Weekly agenda']),
        filings: read.filings,
        rows: rowsOn(read, dashboardId).filter((row) => !row.cells.includes('Weekly agenda')),
      });
      expect(kept(after)).toEqual(kept(before));
      expect(kept(after).panels.map((panel) => [panel.name, panel.kind])).toEqual(
        expect.arrayContaining([
          ['Waiting on', 'items'],
          ['Due soon', 'filter'],
        ]),
      );
      expect(after.panels.map((panel) => panel.name)).not.toContain('Weekly agenda');
    });

    it('keeps the deleted Panel’s words in its row, as any deleted Panel keeps what it held', async () => {
      const { ids } = await aDashboardArranged([['Weekly agenda']]);
      await asTheReleaseFindsIt([ids['Weekly agenda']!]);

      await snapshot();

      const kept = await inTheStoreAsItIs((sql) =>
        sql
          .exec<{ body: string; deleted: number }>('SELECT body, deleted_at IS NOT NULL AS deleted FROM panels WHERE id = ?', ids['Weekly agenda']!)
          .toArray(),
      );
      expect(kept).toEqual([{ body: `Words in ${ids['Weekly agenda']}`, deleted: 1 }]);
    });

    it('changes nothing in an account that holds none', async () => {
      const { dashboardId } = await aDashboardArranged([['Waiting on', 'Due soon'], 'Later', ['Reading list']]);
      const before = { read: await snapshot(), stored: await storedArrangement(dashboardId) };
      await asTheReleaseFindsIt([]);

      const after = { read: await snapshot(), stored: await storedArrangement(dashboardId) };

      expect(after).toEqual(before);
    });

    it('takes away 150 of them across two Dashboards in one opening', async () => {
      const { dashboardId: first } = await aDashboardArranged([['Waiting on']]);
      const { dashboardId: second } = await aDashboardArranged([['Reading list']]);
      const many = Array.from({ length: 150 }, (_, nth) => `0a000000-0000-7000-8000-${String(nth).padStart(12, '0')}`);
      await asTheReleaseFindsIt([], (sql) => {
        const layoutOf = (dashboardId: string) =>
          sql.exec<{ id: string }>('SELECT id FROM layouts WHERE dashboard_id = ?', dashboardId).toArray()[0]!.id;
        many.forEach((id, nth) => {
          const dashboardId = nth % 2 === 0 ? first : second;
          sql.exec(
            `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, body, created_at)
               VALUES (?, ?, ?, ?, ?, 'text', 'Agenda', ?)`,
            id, ACCOUNT_NAME, dashboardId, `Notes ${nth}`, `notes ${nth}`, AT,
          );
          const row = 1 + Math.floor(nth / 2);
          sql.exec('INSERT INTO layout_rows (tenant_id, layout_id, row_index, height) VALUES (?, ?, ?, NULL)', ACCOUNT_NAME, layoutOf(dashboardId), row);
          sql.exec(
            'INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span) VALUES (?, ?, ?, ?, 0, 12)',
            ACCOUNT_NAME, layoutOf(dashboardId), id, row,
          );
        });
      });
      expect(await textPanelsLive()).toBe(150);

      const read = await snapshot();

      expect(read.panels.filter((panel) => panel.dashboardId === first || panel.dashboardId === second).map((panel) => panel.name).sort()).toEqual(['Reading list', 'Waiting on']);
      expect(await textPanelsLive()).toBe(0);
      expect(await storedArrangement(first)).toEqual({ rows: [{ row_index: 0, title: null }], places: [{ name: 'Waiting on', row_index: 0 }] });
    });

    it('takes away one holding a filing, which no release allowed, and leaves the filing where it was', async () => {
      const { ids } = await aDashboardArranged([['Weekly agenda']]);
      const itemId = nextId();
      await send('capture_item', { itemId, message: 'Filed where nothing is filed' });
      await send('move_item_to_panel', { itemId, panelId: ids['Weekly agenda']!, order: [itemId] });
      await asTheReleaseFindsIt([ids['Weekly agenda']!]);

      const read = await snapshot();

      expect(read.panels.map((panel) => panel.id)).not.toContain(ids['Weekly agenda']);
      const filings = await inTheStoreAsItIs((sql) =>
        sql.exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ?', itemId).toArray(),
      );
      expect(filings).toEqual([{ panel_id: ids['Weekly agenda'] }]);
    });
  });

  describe('a Panel of text made on an older release after the change ran is drawn nowhere and takes nothing', () => {
    it('is left out of the Workspace, and filing onto it is refused', async () => {
      const { ids } = await aDashboardArranged([['Waiting on', 'Weekly agenda']]);
      await snapshot();
      // The change has run and is recorded; an older release then made this one.
      await inTheStore((sql) => {
        sql.exec(`UPDATE panels SET kind = 'text', body = 'Agenda' WHERE id = ?`, ids['Weekly agenda']!);
      });
      const itemId = nextId();
      await send('capture_item', { itemId, message: 'Reply to Bart' });

      const read = await snapshot();
      const filed = await asUser('http://cockpit.test/v1/commands/move_item_to_panel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          commandId: nextId(),
          issuedAt: AT,
          workspaceId: WORKSPACE_ID,
          itemId,
          panelId: ids['Weekly agenda']!,
          order: [itemId],
        }),
      });

      expect(read.panels.map((panel) => panel.name)).not.toContain('Weekly agenda');
      expect(filed.status).toBe(404);
      expect((await snapshot()).filings.filter((filing) => filing.itemId === itemId)).toEqual([]);
    });

    it('keeps its name taken on its Dashboard, so a new Panel called that is refused as any taken name is', async () => {
      const { dashboardId, ids } = await aDashboardArranged([['Waiting on', 'Notes']]);
      await snapshot();
      await inTheStore((sql) => {
        sql.exec(`UPDATE panels SET kind = 'text', body = 'Agenda' WHERE id = ?`, ids['Notes']!);
      });

      const added = await asUser('http://cockpit.test/v1/commands/add_panel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, dashboardId, panelId: nextId(), name: 'Notes' }),
      });

      expect(added.status).toBe(409);
      expect(await added.text()).toContain('a panel called Notes is already on this dashboard');
    });

    it('cannot be made by a Worker still on an older release, which asks the store directly', async () => {
      await snapshot();
      const panelId = nextId();

      // The store's own entrance: the request's check that refuses the kind is the newer Worker's.
      const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'add_panel', {
        commandId: nextId(),
        issuedAt: AT,
        workspaceId: WORKSPACE_ID,
        dashboardId: DASHBOARD_ID,
        panelId,
        name: 'Weekly agenda',
        kind: 'text' as never,
      });

      expect(answer.status).toBe('refused');
      const stored = await inTheStoreAsItIs(
        (sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM panels WHERE id = ?', panelId).toArray()[0]!.n,
      );
      expect(stored).toBe(0);
    });
  });

  describe('opening the account again ends in the same state', () => {
    it('changes nothing the second time, and records the change once', async () => {
      const { dashboardId, ids } = await aDashboardArranged([['Waiting on', 'Weekly agenda'], ['Notes']]);
      await asTheReleaseFindsIt([ids['Weekly agenda']!, ids['Notes']!]);
      const once = { read: await snapshot(), stored: await storedArrangement(dashboardId) };

      await abortAllDurableObjects();
      const twice = { read: await snapshot(), stored: await storedArrangement(dashboardId) };

      expect(twice).toEqual(once);
      const recorded = await inTheStoreAsItIs(
        (sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', CHANGE).toArray()[0]!.n,
      );
      expect(recorded).toBe(1);
    });
  });
});
