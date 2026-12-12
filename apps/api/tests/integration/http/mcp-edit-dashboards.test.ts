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
  panels: { id: string; name: string; dashboardId: string }[];
  layouts: { dashboardId: string; rows: { title?: string; cells: { panelId: string }[] }[] }[];
}

/**
 * Integration level, through the whole Worker: a connected app adding, renaming
 * and ordering Dashboards and arranging their Sections with `edit_dashboards`
 * ("MCP structure tools: a connected app can't add, rename or reorder a Dashboard
 * or its Sections", issue 2314). Every case enters the way an app does, through
 * `/mcp`, because the whole list applying or none of it is the account store's one
 * transaction, the Dashboard rules are the commands' own, and the Layout a place
 * comes to is built by the store from the Layout it holds. How a list is read and
 * planned is proved at L1 (tests/unit/mcp/edit-dashboards.test.ts), and the Layout a
 * place comes to at L1 too (tests/unit/domain/layout-edit.test.ts).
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
  const answer = await mcp(token, 'tools/call', { name: 'edit_dashboards', arguments: args });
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

describe('MCP connections', () => {
  describe('a list of Dashboard changes applies whole, or none of it applies', () => {
    it('adds a Dashboard, renames it and adds a Section on it in one call, the new Dashboard arriving with Panel 1', async () => {
      const { token } = await connected();
      const before = await newestChange();

      const said = await edit(token, [
        { kind: 'add_dashboard', workspace: 'Workspace 1', name: 'Research', as: 'r' },
        { kind: 'rename_dashboard', dashboard: 'r', name: 'Lab' },
        { kind: 'add_section', dashboard: 'r', title: 'Ideas' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await dashboardNames()).toEqual(['Dashboard 1', 'Lab']);
      const lab = await idOf('Lab');
      expect(textOf(said)).toContain(`r = Dashboard ${lab}`);
      expect((await snapshotOf()).panels.filter((panel) => panel.dashboardId === lab).map((panel) => panel.name)).toEqual(['Panel 1']);
      expect(await rowsOf(lab)).toEqual(['Panel 1', '[Ideas]']);
      expect((await heardSince(before)).length).toBeGreaterThan(0);
    });

    it('applies none of a list that adds a Dashboard and then renames it to a name the Workspace has, saying which change and why', async () => {
      const { token } = await connected();
      const logBefore = await logged();
      const heardBefore = await newestChange();

      const said = await edit(token, [
        { kind: 'add_dashboard', workspace: 'Workspace 1', name: 'Research', as: 'r' },
        { kind: 'rename_dashboard', dashboard: 'r', name: 'dashboard 1' },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(rename_dashboard\) was refused: a dashboard called Dashboard 1 already exists in this workspace\. Nothing was changed\.$/);
      expect(await dashboardNames()).toEqual(['Dashboard 1']);
      expect(await logged()).toBe(logBefore);
      expect(await heardSince(heardBefore)).toEqual([]);
    });

    it('applies none of a list whose last Section change a tab made impossible after the names were read', async () => {
      await connected();
      const account = accountOf(USER_ID);
      const envelope = { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID };

      // What the Worker sends after a read made before a person deleted a Dashboard.
      const doomed = nextId();
      await send('add_dashboard', { dashboardId: doomed, panelId: nextId(), name: 'Doomed' });
      await send('delete_dashboard', { dashboardId: doomed });
      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'rename_dashboard', payload: { ...envelope, dashboardId: DASHBOARD_ID, name: 'Home' } },
          { name: 'save_layout', edit: { kind: 'add_section', title: 'X', place: null }, payload: { ...envelope, commandId: nextId(), dashboardId: doomed, layoutId: nextId() } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false, stopped: { at: 1, because: 'missing' } } });
      expect(await dashboardNames()).toEqual(['Dashboard 1']);
    });
  });

  describe('a Section placed relative to a Panel is built by the store from the Layout it holds when the change applies', () => {
    it('puts a Section in a row of its own above the row of a named Panel, and another at the foot', async () => {
      const { token } = await connected();
      const admin = await aPanel('Admin');
      const calls = await aPanel('Calls');
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: nextId(),
        carriesSections: true,
        rows: [{ height: null, cells: [{ panelId: admin, span: 6 }, { panelId: calls, span: 6 }] }],
      });

      const said = await edit(token, [
        { kind: 'add_section', dashboard: 'Dashboard 1', title: 'Top', place: { side: 'before', panel: 'Calls' } },
        { kind: 'add_section', dashboard: 'Dashboard 1', title: 'Foot' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['[Top]', 'Admin+Calls', '[Foot]']);
    });

    it('arranges a Dashboard nobody arranged with its Panels one to a row before placing the Section', async () => {
      const { token } = await connected();
      await aPanel('Admin');
      await aPanel('Calls');
      expect(await rowsOf(DASHBOARD_ID)).toEqual([]);

      const said = await edit(token, [{ kind: 'add_section', dashboard: DASHBOARD_ID, title: 'Mid', place: { side: 'before', panel: 'Calls' } }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin', '[Mid]', 'Calls']);
    });

    it('moves, renames and deletes a Section as the app does, the Panels staying where they were', async () => {
      const { token } = await connected();
      const admin = await aPanel('Admin');
      const calls = await aPanel('Calls');
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: nextId(),
        carriesSections: true,
        rows: [
          { height: null, cells: [{ panelId: admin, span: 12 }] },
          { height: null, title: 'One', cells: [] },
          { height: null, cells: [{ panelId: calls, span: 12 }] },
          { height: null, title: 'Two', cells: [] },
        ],
      });

      await edit(token, [
        { kind: 'move_section', dashboard: DASHBOARD_ID, section: 'Two', place: { side: 'before', section: 'One' } },
        { kind: 'rename_section', dashboard: DASHBOARD_ID, section: 'One', title: 'Uno' },
      ]);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin', '[Two]', '[Uno]', 'Calls']);

      await edit(token, [{ kind: 'delete_section', dashboard: DASHBOARD_ID, section: 'Two' }]);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin', '[Uno]', 'Calls']);
    });

    it('refuses a place naming a Panel that is not on the Dashboard, naming its Panels and Sections, and writes nothing', async () => {
      const { token } = await connected();
      await aPanel('Admin');
      const logBefore = await logged();

      const said = await edit(token, [{ kind: 'add_section', dashboard: DASHBOARD_ID, title: 'X', place: { side: 'after', panel: 'Ghost' } }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('no Panel is called "Ghost" on the Dashboard "Dashboard 1". Its Panels are "Admin"; its Sections are none.');
      expect(await logged()).toBe(logBefore);
    });

    it('refuses, from the store, a Section that a tab removed after the names were read, rolling the rest back', async () => {
      const { token } = await connected();
      const admin = await aPanel('Admin');
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: nextId(),
        carriesSections: true,
        rows: [{ height: null, cells: [{ panelId: admin, span: 12 }] }],
      });

      const said = await edit(token, [
        { kind: 'add_section', dashboard: DASHBOARD_ID, title: 'New' },
        { kind: 'rename_section', dashboard: DASHBOARD_ID, section: 'Missing', title: 'X' },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(rename_section\) was refused: no Section is called "Missing" on this Dashboard\. Its Panels are .*; its Sections are "New"\. Nothing was changed\.$/);
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Admin']);
    });
  });

  describe('a relative place is built from the Layout as it stands when the change applies', () => {
    it('keeps what a tab saved between the read and the apply, and places the Section in that arrangement', async () => {
      await connected();
      const account = accountOf(USER_ID);
      const admin = await aPanel('Admin');
      const calls = await aPanel('Calls');
      const first = nextId();
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: first,
        carriesSections: true,
        rows: [{ height: null, cells: [{ panelId: admin, span: 12 }] }, { height: null, cells: [{ panelId: calls, span: 12 }] }],
      });
      // The Worker has read Admin above Calls; then a tab puts Calls above Admin, side by side with nothing, and adds a Section of its own.
      const placed: AllOrNoneCommand = {
        name: 'save_layout',
        edit: { kind: 'add_section', title: 'Mine', place: { side: 'after', anchor: { panelId: admin } } },
        payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, dashboardId: DASHBOARD_ID, layoutId: nextId() },
      };
      await send('save_layout', {
        dashboardId: DASHBOARD_ID,
        layoutId: first,
        carriesSections: true,
        rows: [
          { height: 240, cells: [{ panelId: calls, span: 12 }] },
          { height: null, title: 'Tab', cells: [] },
          { height: null, cells: [{ panelId: admin, span: 12 }] },
        ],
      });

      const answer = await storeNamed(account).applyAllOrNone(account, [placed], []);

      expect(answer).toMatchObject({ status: 'ok', value: { applied: true } });
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['Calls', '[Tab]', 'Admin', '[Mine]']);
      const rows = (await snapshotOf()).layouts.find((one) => one.dashboardId === DASHBOARD_ID)!.rows;
      expect(rows[0]).toMatchObject({ height: 240 });
    });
  });

  describe('each Dashboard change does what the app does, under the same refusals', () => {
    it('puts a Dashboard in first place in the bar', async () => {
      const { token } = await connected();
      await send('add_dashboard', { dashboardId: nextId(), panelId: nextId(), name: 'Second' });
      await send('add_dashboard', { dashboardId: nextId(), panelId: nextId(), name: 'Third' });

      const said = await edit(token, [{ kind: 'move_dashboard', dashboard: 'Third', to: 1 }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await dashboardNames()).toEqual(['Third', 'Dashboard 1', 'Second']);
    });

    it('refuses a Section renamed to an empty title as the app refuses it, changing nothing', async () => {
      const { token } = await connected();
      await edit(token, [{ kind: 'add_section', dashboard: DASHBOARD_ID, title: 'Keep' }]);

      const said = await edit(token, [{ kind: 'rename_section', dashboard: DASHBOARD_ID, section: 'Keep', title: '   ' }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('a section needs a title');
      expect(await rowsOf(DASHBOARD_ID)).toEqual(['[Keep]']);
    });

    it('refuses a Dashboard named in another Workspace than the one given, naming where it is', async () => {
      await alsoWorkspaces();
      const { token } = await connected();

      const said = await edit(token, [{ kind: 'rename_dashboard', workspace: 'Personal', dashboard: DASHBOARD_ID, name: 'Moved' }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('is in the Workspace "Workspace 1", not in "Personal"');
      expect(await dashboardNames()).toEqual(['Dashboard 1']);
    });

    it('names a Dashboard two Workspaces share as Workspace ▸ Dashboard, and refuses the bare name', async () => {
      await alsoWorkspaces();
      const { token } = await connected();

      const bare = await edit(token, [{ kind: 'rename_dashboard', dashboard: 'Dashboard 1', name: 'X' }]);
      const exact = await edit(token, [{ kind: 'rename_dashboard', dashboard: 'Personal ▸ Dashboard 1', name: 'Mine' }]);

      expect(bare.isError).toBe(true);
      expect(textOf(bare)).toContain('names several Dashboards');
      expect(exact.isError, textOf(exact)).toBeFalsy();
      expect(await dashboardNames('ws-personal')).toEqual(['Mine']);
    });
  });

  describe('a Dashboard made earlier in the list can be named by a later change', () => {
    it('adds Research and then a Section on Research, both applied', async () => {
      const { token } = await connected();

      const said = await edit(token, [
        { kind: 'add_dashboard', workspace: WORKSPACE_ID, name: 'Research', as: 'research_dash' },
        { kind: 'add_section', dashboard: 'research_dash', title: 'Reading list', place: { side: 'after', panel: 'Panel 1' } },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await rowsOf(await idOf('Research'))).toEqual(['Panel 1', '[Reading list]']);
    });
  });

  describe('the same list sent twice applies once', () => {
    it('adds one Dashboard when the add is sent again, the second call refused for the taken name', async () => {
      const { token } = await connected();
      const list = [{ kind: 'add_dashboard', workspace: 'Workspace 1', name: 'Research' }];

      const first = await edit(token, list);
      const second = await edit(token, list);

      expect(first.isError, textOf(first)).toBeFalsy();
      expect(second.isError).toBe(true);
      expect(textOf(second)).toContain('a dashboard called Research already exists in this workspace');
      expect((await dashboardNames()).filter((name) => name === 'Research')).toHaveLength(1);
    });

    it('adds one Dashboard when the store is sent the same commands twice', async () => {
      await connected();
      const account = accountOf(USER_ID);
      const dashboardId = nextId();
      const list: AllOrNoneCommand[] = [
        { name: 'add_dashboard', payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, dashboardId, panelId: nextId(), name: 'Research' } },
        { name: 'save_layout', edit: { kind: 'add_section', title: 'S', place: null }, payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, dashboardId, layoutId: nextId() } },
      ];

      const first = await storeNamed(account).applyAllOrNone(account, list, []);
      const second = await storeNamed(account).applyAllOrNone(account, list, []);

      expect(first).toMatchObject({ status: 'ok', value: { applied: true } });
      expect(second).toMatchObject({ status: 'ok', value: { applied: true } });
      expect((await dashboardNames()).filter((name) => name === 'Research')).toHaveLength(1);
      expect(await rowsOf(dashboardId)).toEqual(['Panel 1', '[S]']);
    });
  });

  describe('a change made over MCP reaches open tabs as any change does', () => {
    it('is announced after the list that applied, and not at all for one that was refused', async () => {
      const { token } = await connected();
      const before = await newestChange();

      await edit(token, [{ kind: 'add_dashboard', workspace: 'Workspace 1', name: 'Research' }, { kind: 'add_section', dashboard: 'Research', title: 'S' }]);
      const heard = await heardSince(before);
      expect(heard.map((one) => one.type)).toEqual(['snapshot_invalidated']);

      const after = await newestChange();
      await edit(token, [{ kind: 'rename_dashboard', dashboard: 'Research', name: 'Taken' }, { kind: 'rename_dashboard', dashboard: 'Taken', name: 'dashboard 1' }]);
      expect(await heardSince(after)).toEqual([]);
    });
  });

  describe('a Dashboard is matched among the account\'s own only', () => {
    it('refuses the name and the id of another account\'s Dashboard as matching nothing, and changes nothing of theirs', async () => {
      const { token } = await connected();
      const theirs = nextId();
      const theirDashboard = nextId();
      await asUser(
        `${ORIGIN}/v1/commands/create_workspace`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: theirs, panelId: nextId(), name: 'Their secret' }),
        },
        OTHER_USER_ID,
      );
      await asUser(
        `${ORIGIN}/v1/commands/add_dashboard`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: theirs, dashboardId: theirDashboard, panelId: nextId(), name: 'Their plan' }),
        },
        OTHER_USER_ID,
      );

      const byName = await edit(token, [{ kind: 'rename_dashboard', dashboard: 'Their plan', name: 'Mine' }]);
      const byId = await edit(token, [{ kind: 'add_section', dashboard: theirDashboard, title: 'Mine' }]);

      for (const said of [byName, byId]) {
        expect(said.isError).toBe(true);
        expect(textOf(said)).toMatch(/was refused: no Dashboard is called/);
        expect(textOf(said)).toContain('The Dashboards are "Workspace 1 ▸ Dashboard 1".');
      }
      expect(await dashboardNames()).toEqual(['Dashboard 1']);
    });
  });
});
