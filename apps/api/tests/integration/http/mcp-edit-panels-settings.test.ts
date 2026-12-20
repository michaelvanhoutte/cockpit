import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { ServerEvent } from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import { DASHBOARD_ID, OTHER_ACCOUNT_NAME, USER_ID, WORKSPACE_ID, accountOf, asUser, inStoreAsItIs, seedRegister, startFromEmpty, storeNamed, withoutTheGuide } from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

interface PanelRead {
  id: string;
  name: string;
  kind: string;
  neverPropose?: boolean;
  columns?: string | null;
  view?: string | null;
  showCategories?: boolean;
  newSectionsAt?: string | null;
  cardSize?: string | null;
  stageListId?: string | null;
  filter?: { sets: { field: string; values?: string[]; window?: string; exclude?: boolean }[][][]; groupBy: string } | null;
}

interface Snapshot {
  panels: PanelRead[];
  items: { id: string; stageId: string | null }[];
  stageLists: StageList[];
}

/**
 * Integration level, through the whole Worker: a connected app setting the rest of
 * *Panel settings* with `edit_panels` ("MCP structure tools: a connected app can't set
 * a Panel's stages, view or filter", issue 2316). Every case enters through `/mcp`,
 * because the settings' own rules are the commands' (proved where each is defined), and
 * what holds only against the real store is that each is written and read back, that a
 * stage taken out clears the Items in it, and that a list applies whole or not at all.
 * How a list is read and planned is L1 (tests/unit/mcp/edit-panels.test.ts).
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

async function send(command: string, body: Record<string, unknown>) {
  const answer = await asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(answer.status, `${command}: ${await answer.clone().text()}`).toBe(200);
}

async function aPanel(name: string, kind: 'items' | 'filter' = 'items'): Promise<string> {
  const panelId = nextId();
  await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind });
  return panelId;
}

async function snapshotOf(): Promise<Snapshot> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as Snapshot;
}

const panelNamed = async (name: string) => (await snapshotOf()).panels.find((panel) => panel.name === name);

async function call(token: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const edit = (token: string, changes: unknown[]) => call(token, 'edit_panels', { changes });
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

const liveNames = (list: StageList | undefined) => list?.stages.filter((stage) => !stage.deleted).map((stage) => stage.name);
const endingNames = (list: StageList | undefined) => (list?.endings ?? []).filter((ending) => !ending.deleted).map((ending) => ending.name);
const listOf = (snapshot: Snapshot, panel: PanelRead | undefined) => snapshot.stageLists.find((list) => list.id === panel?.stageListId);

/** An Item filed on a Panel and put in one of its stages. */
async function anItemIn(panelId: string, stageId: string): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message: `Item ${seq}`, panelIds: [panelId] });
  await send('set_started', { itemId, started: true, stageId });
  return itemId;
}

describe('MCP connections', () => {
  describe('an app sets every Panel setting the Panel settings form has, and each reads back as set', () => {
    it('sets a Panel of items to a board by due date in columns with categories shown and Suggest in the Inbox off, and where new sections go', async () => {
      const { token } = await connected();
      await aPanel('Research');
      const before = await newestChange();

      const said = await edit(token, [
        { kind: 'set_panel_settings', panel: 'Research', view: 'due', columns: 'wide', show_categories: true, suggest_in_inbox: false, new_sections_at: 'top' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await panelNamed('Research')).toMatchObject({ view: 'due', columns: 'wide', showCategories: true, neverPropose: true, newSectionsAt: 'top' });
      expect((await heardSince(before)).map((one) => one.type)).toEqual(['snapshot_invalidated']);
      const read = await call(token, 'read_structure', { scope: 'Dashboard 1' });
      expect(textOf(read)).toContain('view a board by due date; columns wide; grouped by category; Suggest in the Inbox off; new note sections go at the top');
    });

    it('sets a Panel of items to be grouped by date, replacing categories, and reads it back', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await edit(token, [{ kind: 'set_panel_settings', panel: 'Research', grouped_by: 'category' }]);
      expect(await panelNamed('Research')).toMatchObject({ groupedBy: 'category', showCategories: true });

      const said = await edit(token, [{ kind: 'set_panel_settings', panel: 'Research', grouped_by: 'date' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await panelNamed('Research')).toMatchObject({ groupedBy: 'date', showCategories: false });
      const read = await call(token, 'read_structure', { scope: 'Dashboard 1' });
      expect(textOf(read)).toContain('grouped by date; Suggest in the Inbox on');
    });

    it('takes a board back to a list in one column, and switches Suggest in the Inbox and the sections back on', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await edit(token, [{ kind: 'set_panel_settings', panel: 'Research', view: 'board', columns: 'narrow', suggest_in_inbox: false, new_sections_at: 'top' }]);

      await edit(token, [{ kind: 'set_panel_settings', panel: 'Research', view: 'list', columns: 'none', suggest_in_inbox: true, new_sections_at: 'bottom', show_categories: false }]);

      expect(await panelNamed('Research')).toMatchObject({ columns: null, neverPropose: false, showCategories: false });
      expect((await panelNamed('Research'))!.view ?? null).toBeNull();
      expect((await panelNamed('Research'))!.newSectionsAt ?? null).toBeNull();
    });

    it('sets a whiteboard\'s card size to Wide, and refuses a card size on a Panel that draws none', async () => {
      const { token } = await connected();
      await aPanel('Research');
      const board = await call(token, 'create_whiteboard', { dashboard: 'Dashboard 1', name: 'Ideas' });
      expect(board.isError, textOf(board)).toBeFalsy();

      const wide = await edit(token, [{ kind: 'set_panel_settings', panel: 'Ideas', card_size: 'wide' }]);
      const refused = await edit(token, [{ kind: 'set_panel_settings', panel: 'Research', card_size: 'wide' }]);

      expect(wide.isError, textOf(wide)).toBeFalsy();
      expect((await panelNamed('Ideas'))!.cardSize).toBe('wide');
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toMatch(/^Change 1 \(set_panel_settings\) was refused: .*has no cards to size\. Nothing was changed\.$/);
    });
  });

  describe('stages set over MCP follow the same rules as in the app', () => {
    it('gives a Panel its own list of three stages with an ending', async () => {
      const { token } = await connected();
      await aPanel('Research');

      const said = await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Trying', 'Judging'], endings: ['Kept', 'Dropped'] }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const snapshot = await snapshotOf();
      const list = listOf(snapshot, await panelNamed('Research'));
      expect(liveNames(list)).toEqual(['Idea', 'Trying', 'Judging']);
      expect(endingNames(list)).toEqual(['Kept', 'Dropped']);
    });

    it('gives a Panel the same list as Research, and both Panels share the one list', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await aPanel('Experiments');
      await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Trying'], endings: ['Kept'] }]);

      const said = await edit(token, [{ kind: 'set_panel_stages', panel: 'Experiments', use: 'same', same_as: 'Research' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const snapshot = await snapshotOf();
      const research = snapshot.panels.find((panel) => panel.name === 'Research')!;
      const experiments = snapshot.panels.find((panel) => panel.name === 'Experiments')!;
      expect(experiments.stageListId).toBe(research.stageListId);
      expect(snapshot.stageLists).toHaveLength(1);
      expect(textOf(await call(token, 'read_structure', { scope: 'Dashboard 1' }))).toContain('the same list as "Research"');
    });

    it('takes a stage out of a list two Items are in, and they stay in it as a deleted stage, as in the app', async () => {
      const { token } = await connected();
      const research = await aPanel('Research');
      await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Trying', 'Judging'] }]);
      const list = listOf(await snapshotOf(), await panelNamed('Research'))!;
      const stageNamed = (name: string) => list.stages.find((stage) => stage.name === name)!.id;
      const [one, two] = [await anItemIn(research, stageNamed('Trying')), await anItemIn(research, stageNamed('Trying'))];

      const said = await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Judging'] }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(textOf(said)).toContain('"Trying" was taken out of the list, and an Item in it stays there, shown as deleted');
      const snapshot = await snapshotOf();
      expect(liveNames(listOf(snapshot, await panelNamed('Research')))).toEqual(['Idea', 'Judging']);
      expect(snapshot.items.filter((item) => [one, two].includes(item.id)).map((item) => item.stageId)).toEqual([stageNamed('Trying'), stageNamed('Trying')]);
    });

    it('takes the stages off a Panel two Items are in a stage of, and those two lose it while an Item filed elsewhere keeps its own', async () => {
      const { token } = await connected();
      const research = await aPanel('Research');
      const elsewhere = await aPanel('Elsewhere');
      await edit(token, [
        { kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Trying'] },
        { kind: 'set_panel_stages', panel: 'Elsewhere', use: 'own', stages: ['Open'] },
      ]);
      const snapshot = await snapshotOf();
      const trying = listOf(snapshot, await panelNamed('Research'))!.stages.find((stage) => stage.name === 'Trying')!.id;
      const open = listOf(snapshot, await panelNamed('Elsewhere'))!.stages[0]!.id;
      const [one, two, other] = [await anItemIn(research, trying), await anItemIn(research, trying), await anItemIn(elsewhere, open)];

      const said = await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'none' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const items = (await snapshotOf()).items;
      expect([one, two].map((id) => items.find((item) => item.id === id)!.stageId)).toEqual([null, null]);
      expect(items.find((item) => item.id === other)!.stageId).toBe(open);
      expect((await panelNamed('Research'))!.stageListId ?? null).toBeNull();
    });

    it('leaves a shared list to the Panel that keeps it when another is given one of its own', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await aPanel('Experiments');
      await edit(token, [
        { kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea', 'Trying'] },
        { kind: 'set_panel_stages', panel: 'Experiments', use: 'same', same_as: 'Research' },
      ]);

      await edit(token, [{ kind: 'set_panel_stages', panel: 'Experiments', use: 'own', stages: ['Plan', 'Run'] }]);

      const snapshot = await snapshotOf();
      expect(liveNames(listOf(snapshot, await panelNamed('Research')))).toEqual(['Idea', 'Trying']);
      expect(liveNames(listOf(snapshot, await panelNamed('Experiments')))).toEqual(['Plan', 'Run']);
    });

    it('refuses stages on a Filter panel as the app does, and writes none of the list', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await aPanel('Soon', 'filter');
      const logBefore = await logged();

      const said = await edit(token, [
        { kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea'] },
        { kind: 'set_panel_stages', panel: 'Soon', use: 'own', stages: ['Idea'] },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(set_panel_stages\) was refused: Soon has no stages\. Nothing was changed\.$/);
      expect((await panelNamed('Research'))!.stageListId ?? null).toBeNull();
      expect(await logged()).toBe(logBefore);
    });

    it('refuses a list that would leave an Item on two lists, naming the other Panel to take it off first, and writes nothing', async () => {
      const { token } = await connected();
      const research = await aPanel('Research');
      const experiments = await aPanel('Experiments');
      // Two Panels with no stages share an Item freely; the first list given leaves the second Panel's to refuse.
      await send('capture_item', { itemId: nextId(), message: 'On both', panelIds: [research, experiments] });
      await edit(token, [{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Idea'] }]);
      const logBefore = await logged();

      const said = await edit(token, [{ kind: 'set_panel_stages', panel: 'Experiments', use: 'own', stages: ['Plan'] }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/Change 1 \(set_panel_stages\) was refused: .*is also on Research.*Take it off Research first\. Nothing was changed\.$/);
      expect((await panelNamed('Experiments'))!.stageListId ?? null).toBeNull();
      expect(await logged()).toBe(logBefore);
    });
  });

  describe('a Filter panel\'s conditions are set whole', () => {
    it('sets two sets of rows and Group by Panel, replacing what it had', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await aPanel('Soon', 'filter');
      await edit(token, [{ kind: 'set_panel_filter', panel: 'Soon', sets: [[[{ field: 'agent' }]]], group_by: 'dashboard' }]);

      const said = await edit(token, [
        {
          kind: 'set_panel_filter',
          panel: 'Soon',
          sets: [
            [[{ field: 'dueDate', window: 'week' }, { field: 'priority', values: ['high'] }], [{ field: 'panel', values: ['Research'] }]],
            [[{ field: 'waiting' }]],
          ],
          group_by: 'panel',
        },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const research = (await panelNamed('Research'))!;
      expect((await panelNamed('Soon'))!.filter).toEqual({
        sets: [
          [[{ field: 'dueDate', window: 'week', orOverdue: true }, { field: 'priority', values: ['high'] }], [{ field: 'panel', values: [research.id] }]],
          [[{ field: 'waiting' }]],
        ],
        groupBy: 'panel',
      });
      expect(textOf(said)).toContain('Group by Panel');
    });

    it('sets no conditions and puts Group by back to none', async () => {
      const { token } = await connected();
      await aPanel('Soon', 'filter');
      await edit(token, [{ kind: 'set_panel_filter', panel: 'Soon', sets: [[[{ field: 'agent' }]]], group_by: 'panel' }]);

      await edit(token, [{ kind: 'set_panel_filter', panel: 'Soon', sets: [] }]);

      expect((await panelNamed('Soon'))!.filter).toEqual({ sets: [], groupBy: 'none' });
    });

    it('refuses a condition naming a Panel that does not exist, and applies nothing of the list', async () => {
      const { token } = await connected();
      await aPanel('Soon', 'filter');
      const logBefore = await logged();

      const said = await edit(token, [
        { kind: 'set_panel_colour', panel: 'Soon', colour: 'rose' },
        { kind: 'set_panel_filter', panel: 'Soon', sets: [[[{ field: 'panel', values: ['Ghost'] }]]] },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(set_panel_filter\) was refused: no Panel is called "Ghost" in the Workspace "Workspace 1"/);
      expect((await panelNamed('Soon'))!.filter).toEqual({ sets: [], groupBy: 'none' });
      expect(await logged()).toBe(logBefore);
    });

    it('refuses conditions on a Panel that is not a Filter panel, which the read of real Panels says by their kind', async () => {
      const { token } = await connected();
      await aPanel('Research');

      const said = await edit(token, [{ kind: 'set_panel_filter', panel: 'Research', sets: [] }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/was refused: "Research" is not a Filter panel/);
    });
  });

  describe('settings and the changes before them in a list apply whole, or none of it applies', () => {
    it('adds a Filter panel and sets an invalid filter on it, and the Panel is not added', async () => {
      const { token } = await connected();
      const logBefore = await logged();

      const said = await edit(token, [
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Soon', type: 'filter', as: 'soon' },
        { kind: 'set_panel_filter', panel: 'soon', sets: [[[{ field: 'dashboard', values: ['Nowhere'] }]]] },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(set_panel_filter\) was refused: no Dashboard is called "Nowhere"/);
      expect(await panelNamed('Soon')).toBeUndefined();
      expect(await logged()).toBe(logBefore);
    });

    it('adds a Filter panel and sets its conditions in one call, both applied', async () => {
      const { token } = await connected();

      const said = await edit(token, [
        { kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Soon', type: 'filter', as: 'soon' },
        { kind: 'set_panel_filter', panel: 'soon', sets: [[[{ field: 'dashboard', values: ['Dashboard 1'] }]]], group_by: 'dashboard' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect((await panelNamed('Soon'))!.filter).toEqual({ sets: [[[{ field: 'dashboard', values: [DASHBOARD_ID] }]]], groupBy: 'dashboard' });
    });

    it('applies none of a list whose settings the store refuses on a later change, the earlier ones rolled back', async () => {
      const { token } = await connected();
      await aPanel('Research');
      await aPanel('Soon', 'filter');
      const logBefore = await logged();

      const said = await edit(token, [
        { kind: 'set_panel_settings', panel: 'Research', view: 'board', columns: 'medium' },
        { kind: 'set_panel_settings', panel: 'Soon', show_categories: true },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(set_panel_settings\) was refused: /);
      expect((await panelNamed('Research'))!.view ?? null).toBeNull();
      expect((await panelNamed('Research'))!.columns ?? null).toBeNull();
      expect(await logged()).toBe(logBefore);
    });
  });
});
