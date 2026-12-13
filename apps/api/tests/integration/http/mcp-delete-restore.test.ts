import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { AllOrNoneCommand } from '../../../src/accounts/answer.js';
import { createAccountDb } from '../../../src/accounts/client.js';
import { itemsClearedByQuery } from '../../../src/accounts/structure-restore.js';
import { DASHBOARD_ID, OTHER_ACCOUNT_NAME, OTHER_USER_ID, USER_ID, WORKSPACE_ID, accountOf, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed, withoutTheGuide } from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

interface Snapshot {
  dashboards: { id: string; name: string }[];
  panels: { id: string; name: string; dashboardId: string }[];
  layouts: { dashboardId: string; rows: { title?: string; cells: { panelId: string; span: number }[] }[] }[];
}

/**
 * Integration level, through the whole Worker: a Panel or Dashboard deleted over MCP, or from the app, and put back by
 * the id the delete's reply gave ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…",
 * issue 2317). The delete and the restore are each one store transaction reading and writing the Layout, the filings
 * and the stages, so every case enters through `/mcp` or the app's command route. Where the Panel goes back, and
 * whether a stage comes back, decided on facts handed in, is L1 (tests/unit/domain/structure-restore.test.ts); how
 * the reply words it is L1 too (tests/unit/mcp/removals.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
});

afterEach(() => {
  vi.restoreAllMocks();
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 10, 21, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  const answer = await asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId, ...body }),
  });
  expect(answer.status, `${command}: ${await answer.clone().text()}`).toBe(200);
}

async function snapshotOf(): Promise<Snapshot> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as Snapshot;
}

/** A Dashboard's rows as a line each: Panels by name joined with +, a Section as [Title]. */
async function rowsOf(dashboardId: string = DASHBOARD_ID): Promise<string[]> {
  const held = await snapshotOf();
  const names = new Map(held.panels.map((panel) => [panel.id, panel.name]));
  const layout = held.layouts.find((one) => one.dashboardId === dashboardId);
  return (layout?.rows ?? []).map((row) => (row.title !== undefined ? `[${row.title}]` : row.cells.map((cell) => names.get(cell.panelId)).join('+')));
}

async function tool(token: string, name: 'edit_panels' | 'edit_dashboards', changes: unknown[]): Promise<string> {
  const answer = await mcp(token, 'tools/call', { name, arguments: { changes } });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result.content[0]!.text;
}
const panels = (token: string, changes: unknown[]) => tool(token, 'edit_panels', changes);
const dashboards = (token: string, changes: unknown[]) => tool(token, 'edit_dashboards', changes);

/** The id a delete's reply gives to restore by. */
const restoreIdIn = (said: string) => /restore_(?:panel|dashboard), (?:panel|dashboard) (\S+), which/.exec(said)![1]!;

/** Panels laid out on a Dashboard in the rows given, each row a list of Panel names; a name ending in * has stages Draft and Review. */
async function arranged(rows: string[][], dashboardId: string = DASHBOARD_ID): Promise<Record<string, { id: string; stages: string[] }>> {
  const made: Record<string, { id: string; stages: string[] }> = {};
  for (const written of rows.flat()) {
    const name = written.replace(/\*$/, '');
    const id = nextId();
    await send('add_panel', { dashboardId, panelId: id, name, kind: 'items' });
    const stages = written.endsWith('*') ? [{ id: nextId(), name: 'Draft' }, { id: nextId(), name: 'Review' }] : [];
    if (stages.length) await send('set_panel_stages', { panelId: id, stages: { use: 'own', listId: nextId(), stages } });
    made[name] = { id, stages: stages.map((stage) => stage.id) };
  }
  await send('save_layout', {
    dashboardId,
    layoutId: nextId(),
    carriesSections: true,
    rows: rows.map((row) => ({ height: null, cells: row.map((written) => ({ panelId: made[written.replace(/\*$/, '')]!.id, span: 12 })) })),
  });
  return made;
}

/** An Item filed on these Panels, In progress at a stage where one is given. */
async function anItem(message: string, panelIds: string[], stageId?: string): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message, panelIds });
  if (stageId) await send('set_started', { itemId, started: true, stageId });
  return itemId;
}

const stageOf = (itemId: string) => inTheStore((sql) => sql.exec<{ stage_id: string | null }>('SELECT stage_id FROM items WHERE id = ?', itemId).one().stage_id);
const filedOn = (itemId: string) => inTheStore((sql) => sql.exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId).toArray().map((row) => row.panel_id));
const recordOf = (itemId: string) =>
  inTheStore((sql) => sql.exec<{ stage_before_delete: string | null; stage_cleared_by: string | null }>('SELECT stage_before_delete, stage_cleared_by FROM items WHERE id = ?', itemId).one());

describe('Deleting', () => {
  describe('a restore puts back what its delete took, as it was', () => {
    it('puts a Panel deleted from a row of two back in that row, at its place and width, with its Item and the stage only it offered', async () => {
      const { token } = await connected();
      const made = await arranged([['Admin', 'Deals*'], ['Calls']]);
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: nextId(),
        carriesSections: true,
        rows: [{ height: null, cells: [{ panelId: made.Admin!.id, span: 4 }, { panelId: made.Deals!.id, span: 8 }] }, { height: null, cells: [{ panelId: made.Calls!.id, span: 12 }] }],
      });
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[1]);

      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);

      expect(deleted).toContain(`Deleted the Panel "Deals" (id ${made.Deals!.id}) of the Dashboard "Dashboard 1".`);
      expect(deleted).toContain('1 Item went back to the Inbox: "Offer for Anna".');
      expect(deleted).toContain('It cleared 1 stage: "Offer for Anna" was in "Review".');
      expect(await rowsOf()).toEqual(['Admin', 'Calls']);
      expect(await stageOf(offer)).toBeNull();

      const restored = await panels(token, [{ kind: 'restore_panel', panel: restoreIdIn(deleted) }]);

      expect(restored).toContain(`Restored the Panel "Deals" (id ${made.Deals!.id}) to the Dashboard "Dashboard 1", back in its row, where it sat. It put back 1 stage: "Offer for Anna" in "Review".`);
      expect(await rowsOf()).toEqual(['Admin+Deals', 'Calls']);
      expect((await snapshotOf()).layouts.find((one) => one.dashboardId === DASHBOARD_ID)!.rows[0]!.cells.map((cell) => cell.span)).toEqual([4, 8]);
      expect(await filedOn(offer)).toEqual([made.Deals!.id]);
      expect(await stageOf(offer)).toBe(made.Deals!.stages[1]);
      expect(await recordOf(offer)).toEqual({ stage_before_delete: null, stage_cleared_by: null });
    });

    it('puts a Panel whose row has gone since in a row of its own where that row was', async () => {
      const { token } = await connected();
      const made = await arranged([['Admin'], ['Deals', 'Notes'], ['Calls']]);
      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);
      await send('delete_panel', { panelId: made.Notes!.id });

      const restored = await panels(token, [{ kind: 'restore_panel', panel: restoreIdIn(deleted) }]);

      expect(restored).toContain('in a row of its own where its row was');
      expect(await rowsOf()).toEqual(['Admin', 'Deals', 'Calls']);
    });

    it('puts a Dashboard back in its place in the bar with its Panels, Layout, filings and the stages it cleared', async () => {
      const { token } = await connected();
      const salesId = nextId();
      await send('add_dashboard', { dashboardId: salesId, panelId: nextId(), name: 'Sales' });
      await send('add_dashboard', { dashboardId: nextId(), panelId: nextId(), name: 'Later' });
      const made = await arranged([['Deals*', 'Leads'], ['Calls']], salesId);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      const names = async () => (await snapshotOf()).dashboards.map((one) => one.name);
      expect(await names()).toEqual(['Dashboard 1', 'Sales', 'Later']);

      const deleted = await dashboards(token, [{ kind: 'delete_dashboard', dashboard: 'Sales' }]);
      expect(await names()).toEqual(['Dashboard 1', 'Later']);
      expect(await stageOf(offer)).toBeNull();

      const restored = await dashboards(token, [{ kind: 'restore_dashboard', dashboard: restoreIdIn(deleted) }]);

      expect(restored).toContain(`Restored the Dashboard "Sales" (id ${salesId}) to the Workspace "Workspace 1", in its place among its tabs`);
      expect(restored).toContain('It put back 1 stage: "Offer for Anna" in "Draft".');
      expect(await names()).toEqual(['Dashboard 1', 'Sales', 'Later']);
      expect(await rowsOf(salesId)).toEqual(['Deals+Leads', 'Calls']);
      expect(await filedOn(offer)).toEqual([made.Deals!.id]);
      expect(await stageOf(offer)).toBe(made.Deals!.stages[0]);
    });
  });

  describe('what the person changed since the delete wins', () => {
    it('leaves an Item given another stage since with it', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*', 'Twin']]);
      await send('set_panel_stages', { panelId: made.Twin!.id, stages: { use: 'same', panelId: made.Deals!.id } });
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);
      await send('add_item_to_panel', { itemId: offer, panelId: made.Twin!.id, order: [offer] });
      await send('set_started', { itemId: offer, started: true, stageId: made.Deals!.stages[1] });

      const restored = await panels(token, [{ kind: 'restore_panel', panel: restoreIdIn(deleted) }]);

      expect(await stageOf(offer)).toBe(made.Deals!.stages[1]);
      expect(restored).toContain('"Offer for Anna" was changed since the delete');
    });

    it('leaves an Item filed since on a Panel of other stages there, takes it off the restored Panel, and says so', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*', 'Hiring*']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);
      await send('add_item_to_panel', { itemId: offer, panelId: made.Hiring!.id, order: [offer] });

      const restored = await panels(token, [{ kind: 'restore_panel', panel: restoreIdIn(deleted) }]);

      expect(restored).toContain('"Offer for Anna" stayed on "Hiring", which follows other stages, and came off "Deals".');
      expect(await filedOn(offer)).toEqual([made.Hiring!.id]);
      expect(await stageOf(offer)).toBeNull();
    });

    it('renames a restored Panel whose name a new Panel took, and says so', async () => {
      const { token } = await connected();
      await arranged([['Deals']]);
      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Deals', kind: 'items' });

      const restored = await panels(token, [{ kind: 'restore_panel', panel: restoreIdIn(deleted) }]);

      expect(restored).toMatch(/"Deals" was taken there since, so it is now called "Deals \(\d+\)"/);
      expect((await snapshotOf()).panels.filter((panel) => panel.name.startsWith('Deals'))).toHaveLength(2);
    });

    it('leaves an Item dismissed since dismissed, with no stage', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      // From the app, on the same clock as the dismissal after it.
      await send('delete_panel', { panelId: made.Deals!.id });
      await send('set_dismissed', { itemId: offer, dismissed: true });

      await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(await stageOf(offer)).toBeNull();
      expect(await inTheStore((sql) => sql.exec<{ deleted_at: string | null }>('SELECT deleted_at FROM items WHERE id = ?', offer).one().deleted_at)).not.toBeNull();
    });

    it('puts back the stage of an Item dismissed before the delete, which the delete cleared with the rest', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      await send('set_dismissed', { itemId: offer, dismissed: true });
      await send('delete_panel', { panelId: made.Deals!.id });
      expect(await stageOf(offer)).toBeNull();

      const restored = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(restored).toContain('It put back 1 stage: "Offer for Anna" in "Draft".');
      expect(await stageOf(offer)).toBe(made.Deals!.stages[0]);
    });

    it('counts an Item given the same stage again since as back, never as changed', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*', 'Leads']]);
      await send('set_panel_stages', { panelId: made.Leads!.id, stages: { use: 'same', panelId: made.Deals!.id } });
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      await send('delete_panel', { panelId: made.Deals!.id });
      expect(await stageOf(offer)).toBeNull();
      await send('add_item_to_panel', { itemId: offer, panelId: made.Leads!.id, order: [offer] });
      await send('set_started', { itemId: offer, started: true, stageId: made.Deals!.stages[0] });
      expect(await stageOf(offer)).toBe(made.Deals!.stages[0]);

      const restored = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(restored).toContain('It put back 1 stage: "Offer for Anna" in "Draft".');
      expect(restored).not.toContain('changed since the delete');
    });
  });

  describe('every delete records what it cleared, whoever made it', () => {
    it('records the place and the stages of a Panel deleted from the app, which a restore over MCP puts back', async () => {
      const { token } = await connected();
      const made = await arranged([['Admin', 'Deals*']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);

      await send('delete_panel', { panelId: made.Deals!.id });

      const place = await inTheStore((sql) => sql.exec<{ deleted_place: string | null }>('SELECT deleted_place FROM panels WHERE id = ?', made.Deals!.id).one().deleted_place);
      expect(JSON.parse(place!)).toEqual({ row: 0, position: 1, span: 12, beside: [made.Admin!.id] });
      expect(await recordOf(offer)).toEqual({ stage_before_delete: made.Deals!.stages[0], stage_cleared_by: made.Deals!.id });

      await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(await rowsOf()).toEqual(['Admin+Deals']);
      expect(await stageOf(offer)).toBe(made.Deals!.stages[0]);
    });

    it('keeps only the latest delete\'s record on an Item cleared by two deletes in turn', async () => {
      const made = await arranged([['Deals*', 'Hiring*']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      await send('delete_panel', { panelId: made.Deals!.id });
      await send('add_item_to_panel', { itemId: offer, panelId: made.Hiring!.id, order: [offer] });
      await send('set_started', { itemId: offer, started: true, stageId: made.Hiring!.stages[1] });

      await send('delete_panel', { panelId: made.Hiring!.id });

      expect(await recordOf(offer)).toEqual({ stage_before_delete: made.Hiring!.stages[1], stage_cleared_by: made.Hiring!.id });
    });
  });

  describe('a delete\'s reply names what went and how to restore it', () => {
    it('names the three Panels of a deleted Dashboard, the Items back in the Inbox and the restore id', async () => {
      const { token } = await connected();
      const salesId = nextId();
      await send('add_dashboard', { dashboardId: salesId, panelId: nextId(), name: 'Sales' });
      const made = await arranged([['Deals', 'Leads', 'Calls']], salesId);
      await send('delete_panel', { panelId: (await snapshotOf()).panels.find((panel) => panel.dashboardId === salesId && panel.name === 'Panel 1')!.id });
      await anItem('Offer for Anna', [made.Deals!.id]);

      const said = await dashboards(token, [{ kind: 'delete_dashboard', dashboard: 'Sales' }]);

      expect(said).toContain('Its Panels went with it: "Deals", "Leads" and "Calls".');
      expect(said).toContain('1 Item went back to the Inbox: "Offer for Anna".');
      expect(said).toContain(`Restore it with restore_dashboard, dashboard ${salesId},`);
    });

    it('leaves out of a deleted Dashboard\'s Inbox list an Item a Panel deleted before it had already sent there', async () => {
      const { token } = await connected();
      const salesId = nextId();
      await send('add_dashboard', { dashboardId: salesId, panelId: nextId(), name: 'Sales' });
      const made = await arranged([['Deals', 'Old']], salesId);
      await anItem('Offer for Anna', [made.Deals!.id]);
      await anItem('Earlier call', [made.Old!.id]);
      await send('delete_panel', { panelId: made.Old!.id });

      const said = await dashboards(token, [{ kind: 'delete_dashboard', dashboard: 'Sales' }]);

      expect(said).toContain('1 Item went back to the Inbox: "Offer for Anna".');
      expect(said).not.toContain('Earlier call');
    });

    it('refuses the last Dashboard of a Workspace and applies nothing', async () => {
      const { token } = await connected();
      await arranged([['Deals']]);

      const said = await dashboards(token, [{ kind: 'delete_dashboard', dashboard: 'Dashboard 1' }]);

      expect(said).toMatch(/is the last Dashboard of the Workspace/);
      expect((await snapshotOf()).dashboards.map((one) => one.name)).toEqual(['Dashboard 1']);
    });
  });

  describe('a delete or restore sent twice changes one thing', () => {
    it('refuses a second restore as there already', async () => {
      const { token } = await connected();
      await arranged([['Deals']]);
      const id = restoreIdIn(await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]));
      await panels(token, [{ kind: 'restore_panel', panel: id }]);

      expect(await panels(token, [{ kind: 'restore_panel', panel: id }])).toContain('the Panel "Deals" is not deleted: it is there already');
    });

    it('sends a restore of a Panel its Dashboard\'s delete took with it to the Dashboard\'s restore, never calling it there already', async () => {
      const { token } = await connected();
      const salesId = nextId();
      await send('add_dashboard', { dashboardId: salesId, panelId: nextId(), name: 'Sales' });
      const made = await arranged([['Deals']], salesId);
      await dashboards(token, [{ kind: 'delete_dashboard', dashboard: 'Sales' }]);

      const said = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(said).toContain(`the Panel "Deals" is on the Dashboard "Sales", which is deleted. Restore the Dashboard first, by its id ${salesId}`);
      expect(said).not.toContain('there already');
    });

    it('applies nothing when a restore is replayed with its command id', async () => {
      await connected();
      const made = await arranged([['Deals']]);
      await send('delete_panel', { panelId: made.Deals!.id });
      const account = accountOf(USER_ID);
      const restore: AllOrNoneCommand = { name: 'restore_panel', payload: { commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, panelId: made.Deals!.id } };

      const first = await storeNamed(account).applyAllOrNone(account, [restore], []);
      await send('delete_panel', { panelId: made.Deals!.id });
      const replayed = await storeNamed(account).applyAllOrNone(account, [restore], []);

      expect(first).toMatchObject({ status: 'ok', value: { applied: true, results: [{ applied: true }] } });
      expect(replayed).toMatchObject({ status: 'ok', value: { applied: true, results: [{ applied: false }] } });
      expect((await snapshotOf()).panels.some((panel) => panel.id === made.Deals!.id)).toBe(false);
    });
  });

  describe('a Panel deleted before deletes kept a record is restored with what it kept', () => {
    it('goes to its Dashboard\'s foot with no stages, the reply saying it kept no record', async () => {
      const { token } = await connected();
      const made = await arranged([['Admin', 'Deals*'], ['Calls']]);
      const offer = await anItem('Offer for Anna', [made.Deals!.id], made.Deals!.stages[0]);
      await send('delete_panel', { panelId: made.Deals!.id });
      // As a delete from before this release left it.
      await inTheStore((sql) => {
        sql.exec('UPDATE panels SET deleted_place = NULL WHERE id = ?', made.Deals!.id);
        sql.exec('UPDATE items SET stage_before_delete = NULL, stage_cleared_by = NULL WHERE id = ?', offer);
      });

      const restored = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(restored).toContain('at the foot of the Dashboard. It was deleted before Cockpit kept a record');
      expect(await rowsOf()).toEqual(['Admin', 'Calls', 'Deals']);
      expect(await stageOf(offer)).toBeNull();
    });

    it('claims neither the foot nor a lost record for a Panel deleted now from a Dashboard nobody has arranged', async () => {
      const { token } = await connected();
      const id = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: id, name: 'Deals', kind: 'items' });
      expect((await snapshotOf()).layouts.some((one) => one.dashboardId === DASHBOARD_ID)).toBe(false);
      await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);

      const restored = await panels(token, [{ kind: 'restore_panel', panel: id }]);

      expect(restored).toContain('among its Panels in the order they were made');
      expect(restored).not.toContain('foot');
      expect(restored).not.toContain('before Cockpit kept a record');
    });
  });

  describe('a restore reads its Items through the index, however many Items the account holds', () => {
    /** Copies of one Item, as many as asked, written straight into the store. */
    async function copiesOf(itemId: string, count: number, change: string = '') {
      await inTheStore((sql) => {
        const columns = sql.exec<{ name: string }>('PRAGMA table_info(items)').toArray().map((column) => column.name);
        const picked = columns.map((column) => (column === 'id' ? `printf('018f0000-0000-7000-9000-%012d', n.i)` : column === 'title' ? `'Copy ' || n.i` : `items.${column}`));
        sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) INSERT INTO items (${columns.join(', ')}) SELECT ${picked.join(', ')} FROM n, items WHERE items.id = ?`, itemId);
        if (change) sql.exec(change);
      });
    }

    it('plans the read of the cleared Items through items_tenant_stage_cleared_by and reads only theirs, of 5,000', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*']]);
      const unfiled = await anItem('Unfiled', []);
      await copiesOf(unfiled, 4_996);
      const cleared = [await anItem('One', [made.Deals!.id], made.Deals!.stages[0]), await anItem('Two', [made.Deals!.id], made.Deals!.stages[0]), await anItem('Three', [made.Deals!.id], made.Deals!.stages[1])];
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM items').one().n)).toBeGreaterThanOrEqual(5_000);
      await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);

      const { plan, rowsRead } = await runInDurableObject(storeNamed(accountOf(USER_ID)), (_instance, state) => {
        const { sql, params } = itemsClearedByQuery(createAccountDb(state.storage), accountOf(USER_ID), made.Deals!.id).toSQL();
        const plan = state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params).toArray().map((row) => row.detail);
        const cursor = state.storage.sql.exec(sql, ...params);
        cursor.toArray();
        return { plan, rowsRead: cursor.rowsRead };
      });

      expect(plan.join('\n')).toContain('USING INDEX items_tenant_stage_cleared_by');
      expect(rowsRead).toBe(3);

      await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);
      expect(await Promise.all(cleared.map(stageOf))).toEqual([made.Deals!.stages[0], made.Deals!.stages[0], made.Deals!.stages[1]]);
    });

    it('restores every stage of a delete that cleared more than 100 Items, no statement binding past 100 values', async () => {
      const { token } = await connected();
      const made = await arranged([['Deals*']]);
      const template = await anItem('Offer', [made.Deals!.id], made.Deals!.stages[0]);
      await copiesOf(template, 120, `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) SELECT tenant_id, '${made.Deals!.id}', id, 0, created_at, created_at FROM items WHERE id LIKE '018f0000-0000-7000-9000-%'`);
      let most = 0;
      await runInDurableObject(storeNamed(accountOf(USER_ID)), (_instance, state) => {
        const exec = state.storage.sql.exec.bind(state.storage.sql);
        vi.spyOn(state.storage.sql, 'exec').mockImplementation((query, ...bindings) => {
          most = Math.max(most, bindings.length);
          return exec(query, ...bindings);
        });
      });

      const deleted = await panels(token, [{ kind: 'delete_panel', panel: 'Deals' }]);
      expect(deleted).toContain('It cleared 121 stages');
      const restored = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(restored).toContain('It put back 121 stages');
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM items WHERE stage_id = ?', made.Deals!.stages[0]).one().n)).toBe(121);
      expect(most).toBeGreaterThan(0);
      expect(most).toBeLessThanOrEqual(100);
    });
  });

  describe('a restore never reaches another account', () => {
    it('refuses a Panel id of another account as matching nothing, and leaves it deleted', async () => {
      const made = await arranged([['Deals']]);
      await send('delete_panel', { panelId: made.Deals!.id });
      const { token } = await connected(OTHER_USER_ID);

      const said = await panels(token, [{ kind: 'restore_panel', panel: made.Deals!.id }]);

      expect(said).toContain(`no deleted Panel has the id ${made.Deals!.id}`);
      expect((await snapshotOf()).panels.some((panel) => panel.id === made.Deals!.id)).toBe(false);
    });
  });
});
