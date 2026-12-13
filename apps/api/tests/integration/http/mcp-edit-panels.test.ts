import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { ServerEvent } from '@cockpit/shared';
import type { AllOrNoneCommand } from '../../../src/accounts/answer.js';
import {
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  accountOf,
  inStoreAsItIs,
  seedRegister,
  startFromEmpty,
  storeNamed,
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

interface Snapshot {
  dashboards: { id: string; name: string }[];
  panels: { id: string; name: string; dashboardId: string; kind: string; colour?: string | null; sort?: { field: string; direction: string }[] | null }[];
  layouts: { dashboardId: string; rows: { title?: string; cells: { panelId: string }[] }[] }[];
}

/**
 * Integration level, through the whole Worker: a connected app adding, renaming,
 * moving, colouring, sorting and placing Panels with `edit_panels` ("MCP structure
 * tools: a connected app can't add, move or place a Panel", issue 2315). Every case
 * enters the way an app does, through `/mcp`, because the whole list applying or none
 * of it is the account store's one transaction, the Panel rules are the commands' own,
 * and the Layout a place comes to is built by the store from the Layout it holds. How a
 * list is read and planned is proved at L1 (tests/unit/mcp/edit-panels.test.ts), and the
 * Layout a place comes to at L1 too (tests/unit/domain/layout-edit.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
});

afterEach(() => {
  vi.useRealTimers();
});

const AT = '2026-11-30T10:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  const answer = await asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId, ...body }),
  });
  expect(answer.status, `${command}: ${await answer.clone().text()}`).toBe(200);
}

async function aPanel(name: string): Promise<string> {
  const panelId = nextId();
  await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' });
  return panelId;
}

async function snapshotOf(workspaceId: string = WORKSPACE_ID): Promise<Snapshot> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`)).json()) as Snapshot;
}

/** A Dashboard's rows as a line each: Panels by name joined with +, a Section as [Title]. */
async function rowsOf(dashboardId: string, workspaceId: string = WORKSPACE_ID): Promise<string[]> {
  const held = await snapshotOf(workspaceId);
  const names = new Map(held.panels.map((panel) => [panel.id, panel.name]));
  const layout = held.layouts.find((one) => one.dashboardId === dashboardId);
  return (layout?.rows ?? []).map((row) => (row.title !== undefined ? `[${row.title}]` : row.cells.map((cell) => names.get(cell.panelId)).join('+')));
}

const dashboardNames = async (workspaceId: string = WORKSPACE_ID) => (await snapshotOf(workspaceId)).dashboards.map((one) => one.name);
const idOf = async (name: string, workspaceId: string = WORKSPACE_ID) => (await snapshotOf(workspaceId)).dashboards.find((one) => one.name === name)!.id;

async function call(token: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: 'edit_panels', arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const edit = (token: string, changes: unknown[]) => call(token, { changes });
const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

const logged = () => inStoreAsItIs(accountOf(USER_ID), (sql) => sql.exec('SELECT count(*) AS n FROM commands').one().n);

async function newestChange(): Promise<string> {
  const answer = await storeNamed(accountOf(USER_ID)).newestChange(accountOf(USER_ID));
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: string | undefined }).value ?? '1970-01-01T00:00:00.000Z';
}

async function heardSince(since: string): Promise<ServerEvent[]> {
  const answer = await storeNamed(accountOf(USER_ID)).changesSince(accountOf(USER_ID), since);
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: { events: ServerEvent[] } }).value.events;
}

/** A Dashboard of the Workspace with Panels laid out in the rows given, each row a list of Panel names. */
async function arranged(rows: string[][]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const name of rows.flat()) ids[name] = await aPanel(name);
  await send('save_layout', {
    dashboardId: DASHBOARD_ID,
    layoutId: nextId(),
    carriesSections: true,
    rows: rows.map((row) => ({ height: null, cells: row.map((name) => ({ panelId: ids[name]!, span: 12 })) })),
  });
  return ids;
}

const panelNamed = async (name: string) => (await snapshotOf()).panels.find((panel) => panel.name === name);

describe('MCP connections', () => {
  describe('adding a Panel next to another is one call that adds it in that place', () => {
    it('adds Experiments as the third Panel of the row Research is on, and says where', async () => {
      const { token } = await connected();
      await arranged([['Admin', 'Research'], ['Calls']]);
      const before = await newestChange();

      const said = await edit(token, [{ kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments', place: { side: 'after', panel: 'Research', row: 'same' } }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin+Research+Experiments', 'Calls']);
      expect(textOf(said)).toContain('after the Panel "Research" in its row');
      expect((await panelNamed('Experiments'))!.kind).toBe('items');
      expect((await heardSince(before)).map((one) => one.type)).toEqual(['snapshot_invalidated']);
    });

    it('adds a Panel in a row of its own after the row of a named Panel, and another with no place at the foot', async () => {
      const { token } = await connected();
      await arranged([['Admin', 'Research'], ['Calls']]);

      const said = await edit(token, [
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Below', place: { side: 'after', panel: 'Research', row: 'own' } },
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Last' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin+Research', 'Below', 'Calls', 'Last']);
    });

    it('adds a Filter panel that has no conditions, at the foot in a row of its own', async () => {
      const { token } = await connected();
      await arranged([['Admin']]);
      await edit(token, [{ kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Soon', type: 'filter', as: 'f' }]);

      const filter = (await panelNamed('Soon'))! as unknown as { kind: string; filter?: { sets?: unknown[] } | null; sets?: unknown[] };
      expect(filter.kind).toBe('filter');
      expect(filter.filter?.sets ?? filter.sets ?? []).toEqual([]);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin', 'Soon']);
    });

    it('arranges a Dashboard nobody arranged with its Panels one to a row before putting the new Panel next to one', async () => {
      const { token } = await connected();
      await aPanel('Admin');
      await aPanel('Calls');

      const said = await edit(token, [{ kind: 'add_panel', dashboard: DASHBOARD_ID, name: 'Experiments', place: { side: 'before', panel: 'Calls', row: 'same' } }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin', 'Experiments+Calls']);
    });
  });

  describe('a list of Panel changes applies whole, or none of it applies', () => {
    it('adds, colours and sorts a Panel in one call, all three applied', async () => {
      const { token } = await connected();

      const said = await edit(token, [
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments', as: 'e' },
        { kind: 'set_panel_colour', panel: 'e', colour: 'violet' },
        { kind: 'set_panel_sort', panel: 'e', sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'title', direction: 'desc' }] },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const made = (await panelNamed('Experiments'))!;
      expect(textOf(said)).toContain(`e = Panel ${made.id}`);
      expect(made.colour).toBe('violet');
      expect(made.sort).toEqual([{ field: 'dueDate', direction: 'asc' }, { field: 'title', direction: 'desc' }]);
    });

    it('applies none of a list that adds a Panel and then places it next to a Panel that does not exist, saying which change', async () => {
      const { token } = await connected();
      await arranged([['Admin']]);
      const logBefore = await logged();
      const heardBefore = await newestChange();

      const said = await edit(token, [{ kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments', place: { side: 'after', panel: 'Ghost', row: 'same' } }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('Change 1 (add_panel) was refused: no Panel is called "Ghost" on the Dashboard "Dashboard 1". Its Panels are "Admin"; its Sections are none.');
      expect(await panelNamed('Experiments')).toBeUndefined();
      expect(await logged()).toBe(logBefore);
      expect(await heardSince(heardBefore)).toEqual([]);
    });

    it('applies none of a list whose place the store refuses for a row that is full, the add before it rolled back', async () => {
      const { token } = await connected();
      await arranged([['A', 'B', 'C', 'D'], ['E']]);
      const logBefore = await logged();

      const said = await edit(token, [
        { kind: 'set_panel_colour', panel: 'E', colour: 'rose' },
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments', place: { side: 'after', panel: 'A', row: 'same' } },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toBe('Change 2 (add_panel) was refused: that row already holds 4 Panels, the most a row takes. Nothing was changed.');
      expect(await panelNamed('Experiments')).toBeUndefined();
      expect((await panelNamed('E'))!.colour ?? null).toBeNull();
      expect(await logged()).toBe(logBefore);
    });

    it('applies none of a list whose Panel a tab deleted after the names were read, sent as the Worker sends it', async () => {
      await connected();
      const account = accountOf(USER_ID);
      const envelope = { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID };
      const doomed = await aPanel('Doomed');
      await send('delete_panel', { panelId: doomed });

      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'set_panel_colour', payload: { ...envelope, panelId: await aPanel('Kept'), colour: 'teal' } },
          { name: 'save_layout', edit: { kind: 'place_panel', panelId: doomed, place: { side: 'after', anchor: { panelId: doomed } } }, payload: { ...envelope, commandId: nextId(), dashboardId: DASHBOARD_ID, layoutId: nextId() } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false, stopped: { at: 1, because: 'refused' } } });
      expect((await panelNamed('Kept'))!.colour ?? null).toBeNull();
    });
  });

  describe('a Panel an app places moves within its Dashboard without touching the order of the others', () => {
    it('takes Admin out of its row into Research\'s, the rest in order', async () => {
      const { token } = await connected();
      await arranged([['Admin', 'Bills'], ['Research', 'Calls'], ['Dues']]);

      const said = await edit(token, [{ kind: 'place_panel', panel: 'Admin', dashboard: 'Dashboard 1', place: { side: 'before', panel: 'Research', row: 'same' } }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Bills', 'Admin+Research+Calls', 'Dues']);
    });

    it('takes the row of the last Panel with it when that Panel moves', async () => {
      const { token } = await connected();
      await arranged([['Admin', 'Bills'], ['Research'], ['Dues']]);

      await edit(token, [{ kind: 'place_panel', panel: 'Research', place: { side: 'before', panel: 'Dues', row: 'own' } }]);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin+Bills', 'Research', 'Dues']);

      await edit(token, [{ kind: 'place_panel', panel: 'Dues', place: { side: 'after', panel: 'Bills', row: 'same' } }]);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin+Bills+Dues', 'Research']);
    });
  });

  describe('each Panel change does what the app does, under the same refusals', () => {
    it('renames a Panel that is moved to a Dashboard where its name is taken, and says so', async () => {
      const { token } = await connected();
      await aPanel('Admin');
      await send('add_dashboard', { dashboardId: nextId(), panelId: nextId(), name: 'Sales' });
      const sales = await idOf('Sales');
      await send('add_panel', { dashboardId: sales, panelId: nextId(), name: 'Admin', kind: 'items' });

      const said = await edit(token, [{ kind: 'move_panel_to_dashboard', panel: 'Admin', dashboard: 'Dashboard 1', to_dashboard: 'Sales' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(textOf(said)).toContain('"Admin" was taken there, so it is now called "Admin (2)"');
      expect((await snapshotOf()).panels.filter((panel) => panel.dashboardId === sales).map((panel) => panel.name).sort()).toEqual(['Admin', 'Admin (2)', 'Panel 1']);
    });

    it('moves a Panel to another Dashboard and places it there in the same call', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await send('add_dashboard', { dashboardId: nextId(), panelId: nextId(), name: 'Sales' });
      const sales = await idOf('Sales');
      await send('add_panel', { dashboardId: sales, panelId: nextId(), name: 'Deals', kind: 'items' });

      const said = await edit(token, [{ kind: 'move_panel_to_dashboard', panel: 'Research', to_dashboard: 'Sales', place: { side: 'after', panel: 'Deals', row: 'same' } }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(sales)).toEqual(['Panel 1', 'Deals+Research']);
      expect(await rowsOf(DASHBOARD_ID)).toEqual([]);
    });

    it('refuses a rename to a name taken on that Dashboard as the app refuses it, and changes nothing', async () => {
      const { token } = await connected();
      await aPanel('Admin');
      await aPanel('Calls');

      const said = await edit(token, [{ kind: 'rename_panel', panel: 'Calls', dashboard: 'Dashboard 1', name: 'admin' }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 1 \(rename_panel\) was refused: a panel called (Admin|Experiments) is already on this dashboard\. Nothing was changed\.$/);
      expect(await panelNamed('Calls')).toBeDefined();
    });

    it('sets a colour from the eight and takes it off with none, and sets a sort and back to manual', async () => {
      const { token } = await connected();
      await aPanel('Admin');

      await edit(token, [{ kind: 'set_panel_colour', panel: 'Admin', colour: 'amber' }, { kind: 'set_panel_sort', panel: 'Admin', sort: [{ field: 'priority', direction: 'desc' }] }]);
      expect(await panelNamed('Admin')).toMatchObject({ colour: 'amber', sort: [{ field: 'priority', direction: 'desc' }] });

      await edit(token, [{ kind: 'set_panel_colour', panel: 'Admin', colour: 'none' }, { kind: 'set_panel_sort', panel: 'Admin', sort: 'manual' }]);
      const panel = (await panelNamed('Admin'))!;
      expect(panel.colour ?? null).toBeNull();
      expect(panel.sort ?? null).toBeNull();
    });

    it('refuses, as the app does, a sort set on a Panel that holds no rows to sort, writing nothing', async () => {
      const { token } = await connected();
      const board = await mcp(token, 'tools/call', { name: 'create_whiteboard', arguments: { dashboard: 'Dashboard 1', name: 'Ideas' } });
      expect(board.status).toBe(200);

      const said = await edit(token, [{ kind: 'set_panel_colour', panel: 'Ideas', colour: 'sky' }, { kind: 'set_panel_sort', panel: 'Ideas', sort: [{ field: 'title', direction: 'asc' }] }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(set_panel_sort\) was refused: .*no rows to sort/);
      expect((await panelNamed('Ideas'))!.colour ?? null).toBeNull();
    });
  });

  describe('a Panel made earlier in the list can be named by a later change', () => {
    it('adds Experiments, then places Admin next to Experiments, both applied', async () => {
      const { token } = await connected();
      await arranged([['Admin'], ['Calls']]);

      const said = await edit(token, [
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments' },
        { kind: 'place_panel', panel: 'Admin', dashboard: 'Dashboard 1', place: { side: 'after', panel: 'Experiments', row: 'same' } },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Calls', 'Experiments+Admin']);
    });
  });

  describe('the same list sent twice applies once', () => {
    it('refuses the replay of an add for its taken name, leaving one Panel', async () => {
      const { token } = await connected();
      const list = [{ kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Experiments' }];

      const first = await edit(token, list);
      const again = await edit(token, list);

      expect(first.isError, textOf(first)).toBeFalsy();
      expect(again.isError).toBe(true);
      expect(textOf(again)).toMatch(/^Change 1 \(add_panel\) was refused: a panel called (Admin|Experiments) is already on this dashboard\. Nothing was changed\.$/);
      expect((await snapshotOf()).panels.filter((panel) => panel.name === 'Experiments')).toHaveLength(1);
    });
  });

  describe('a Panel is matched among the account\'s own only', () => {
    it('refuses the name of another account\'s Panel as matching nothing, and changes nothing of theirs', async () => {
      const { token } = await connected();
      const theirs = nextId();
      await asUser(
        `${ORIGIN}/v1/commands/create_workspace`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: theirs, panelId: nextId(), name: 'Their secret' }),
        },
        OTHER_USER_ID,
      );

      const said = await edit(token, [{ kind: 'set_panel_colour', panel: 'Panel 1', dashboard: 'Dashboard 1', workspace: 'Their secret', colour: 'teal' }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/was refused: no Workspace is called "Their secret"\. The Workspaces are "Workspace 1"/);
    });
  });
});
