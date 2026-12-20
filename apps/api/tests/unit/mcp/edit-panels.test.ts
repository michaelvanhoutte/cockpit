import { describe, expect, it } from 'vitest';
import type { ReadableWorkspace } from '@cockpit/shared';
import { acceptedInAllOrNone } from '../../../src/accounts/change-kinds.js';
import { MOST_CHANGES } from '../../../src/mcp/edit-whiteboard.js';
import { describeEdited, describeRefused, editPanelsTool, planEdit, readEdit, type Change } from '../../../src/mcp/edit-panels.js';

/**
 * L1: how a connected app's list of Panel changes is read, matched against the
 * Workspaces, Dashboards and Panels and turned into what the app sends ("MCP
 * structure tools: a connected app can't add, move or place a Panel", issue 2315).
 * What the account's store does with it, whole or not at all, and the Layout a place
 * comes to, is tests/integration/http/mcp-edit-panels.test.ts and
 * tests/unit/domain/layout-edit.test.ts.
 */

const read_ = [
  {
    workspace: { id: 'ws-home', name: 'Home' },
    dashboards: [{ id: 'd-day', name: 'Day to day' }, { id: 'd-sales', name: 'Sales' }],
    panels: [
      { id: 'p-admin', name: 'Admin', dashboardId: 'd-day', kind: 'items', stageListId: 'list-shared' },
      { id: 'p-research', name: 'Research', dashboardId: 'd-day', kind: 'items', stageListId: 'list-shared' },
      { id: 'p-deals', name: 'Deals', dashboardId: 'd-sales', kind: 'items', stageListId: 'list-deals' },
      { id: 'p-admin-sales', name: 'Admin', dashboardId: 'd-sales', kind: 'items', stageListId: null },
      { id: 'p-soon', name: 'Due soon', dashboardId: 'd-sales', kind: 'filter', stageListId: null },
      { id: 'p-board', name: 'Brainstorm', dashboardId: 'd-sales', kind: 'whiteboard', stageListId: null },
    ],
    layouts: [{ id: 'l-day', dashboardId: 'd-day', rows: [{ height: null, title: 'Later', cells: [] }] }],
    stageLists: [
      { id: 'list-shared', stages: [{ id: 's-plan', name: 'Plan', deleted: false }, { id: 's-do', name: 'Do', deleted: false }], endings: [{ id: 'e-shipped', name: 'Shipped', deleted: false }] },
      { id: 'list-deals', stages: [{ id: 's-draft', name: 'Draft', deleted: false }, { id: 's-old', name: 'Old', deleted: true }, { id: 's-review', name: 'Review', deleted: false }], endings: [{ id: 'e-won', name: 'Won', deleted: false }] },
    ],
  },
  {
    workspace: { id: 'ws-work', name: 'Work' },
    dashboards: [{ id: 'd-work', name: 'Plans' }],
    panels: [{ id: 'p-plan', name: 'Plan', dashboardId: 'd-work' }],
    layouts: [],
  },
] as unknown as ReadableWorkspace[];

const context = () => {
  let seq = 0;
  return { newId: () => `new-${(seq += 1)}`, at: '2026-12-01T10:00:00.000Z' };
};

function read(changes: unknown[]): Change[] {
  const answer = readEdit({ changes });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.changes;
}
const planned = (changes: unknown[]) => planEdit(read(changes), read_, context());
const stepsOf = (changes: unknown[]) => {
  const answer = planned(changes);
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.plan.steps.map((step) => step.command);
};
const refusalOf = (changes: unknown[]) => {
  const answer = planned(changes);
  if (answer.ok) throw new Error('planned');
  return answer.refusal;
};

describe('MCP connections', () => {
  describe('an app changing Panels sends a list that is read whole before anything is planned', () => {
    it.each([
      { situation: 'an empty list', args: { changes: [] }, refusal: /at least one change/ },
      { situation: 'an argument the tool does not have', args: { changes: [{ kind: 'add_panel', dashboard: 'Sales', name: 'X' }], panel: 'Deals' }, refusal: /panel is not an argument/ },
      { situation: 'a restore by name, which a deleted Panel no longer has', args: { changes: [{ kind: 'restore_panel', panel: 'Deals' }] }, refusal: /restore_panel: panel must be the id the delete's reply gave/ },
      { situation: 'a field the kind does not take', args: { changes: [{ kind: 'rename_panel', panel: 'Deals', name: 'X', colour: 'teal' }] }, refusal: /rename_panel does not take colour/ },
      { situation: 'a row height, which is set by dragging', args: { changes: [{ kind: 'place_panel', panel: 'Deals', height: 300, place: { side: 'before', panel: 'Admin', row: 'own' } }] }, refusal: /place_panel does not take height/ },
      { situation: 'a Panel width in a place', args: { changes: [{ kind: 'place_panel', panel: 'Deals', place: { side: 'before', panel: 'Admin', row: 'same', span: 6 } }] }, refusal: /place does not take span/ },
      { situation: 'an add with no Dashboard', args: { changes: [{ kind: 'add_panel', name: 'X' }] }, refusal: /add_panel: dashboard must be given/ },
      { situation: 'a whiteboard, which has its own tool', args: { changes: [{ kind: 'add_panel', dashboard: 'Sales', name: 'X', type: 'whiteboard' }] }, refusal: /type must be items or filter; a whiteboard is added with create_whiteboard/ },
      { situation: 'a rename to nothing', args: { changes: [{ kind: 'rename_panel', panel: 'Deals', name: '  ' }] }, refusal: /name must be a name of 1 to 60 characters/ },
      { situation: 'a colour outside the eight', args: { changes: [{ kind: 'set_panel_colour', panel: 'Deals', colour: 'mauve' }] }, refusal: /colour must be one of slate, teal, green, amber, rose, violet, sky, grey, none/ },
      { situation: 'a sort by a field no Sort tab offers', args: { changes: [{ kind: 'set_panel_sort', panel: 'Deals', sort: [{ field: 'category', direction: 'asc' }] }] }, refusal: /a sort field is one of title, priority, createdAt, dueDate/ },
      { situation: 'a sort naming a field twice', args: { changes: [{ kind: 'set_panel_sort', panel: 'Deals', sort: [{ field: 'title', direction: 'asc' }, { field: 'title', direction: 'desc' }] }] }, refusal: /each field appears once/ },
      { situation: 'a place with neither a Panel nor a Section', args: { changes: [{ kind: 'place_panel', panel: 'Deals', place: { side: 'before' } }] }, refusal: /place names a panel or a section, one of them/ },
      { situation: 'a place on a Panel that does not say which row', args: { changes: [{ kind: 'place_panel', panel: 'Deals', place: { side: 'after', panel: 'Admin' } }] }, refusal: /place.row must be same .* or own/ },
      { situation: 'a place in a Section\'s row', args: { changes: [{ kind: 'place_panel', panel: 'Deals', place: { side: 'after', section: 'Later', row: 'same' } }] }, refusal: /a Section has no row to join/ },
      { situation: 'a place_panel with no place', args: { changes: [{ kind: 'place_panel', panel: 'Deals' }] }, refusal: /place is an object with a side/ },
      { situation: 'a name for the new Panel with a space', args: { changes: [{ kind: 'add_panel', dashboard: 'Sales', name: 'X', as: 'my panel' }] }, refusal: /as must be letters, digits/ },
      { situation: '201 changes', args: { changes: Array.from({ length: MOST_CHANGES + 1 }, () => ({ kind: 'add_panel', dashboard: 'Sales', name: 'X' })) }, refusal: /at most 200 changes and this one has 201/ },
    ])('refuses $situation', ({ args, refusal }) => {
      const answer = readEdit(args);

      expect(answer.ok).toBe(false);
      expect(answer.ok === false && answer.refusal).toMatch(refusal);
    });

    it('reads a field the app sent as null as a field it left out, and a colour of none as no colour', () => {
      const changes = read([
        { kind: 'add_panel', dashboard: 'Sales', workspace: null, name: 'X', type: null, place: { side: 'after', panel: 'Deals', row: 'same', section: null, nth: null }, as: null },
        { kind: 'set_panel_colour', panel: 'Deals', dashboard: null, colour: 'None' },
      ]);

      expect(changes).toEqual([
        { kind: 'add_panel', dashboard: 'Sales', name: 'X', place: { side: 'after', panel: 'Deals', row: 'same' } },
        { kind: 'set_panel_colour', panel: 'Deals', colour: null },
      ]);
    });
  });

  describe('each Panel change becomes the change the app sends for it, against the Panels as they are after the changes before it', () => {
    it('adds a Panel next to another as the add the app sends and a place the store works out, one list', () => {
      const steps = stepsOf([{ kind: 'add_panel', dashboard: 'Day to day', name: 'Experiments', place: { side: 'after', panel: 'research', row: 'same' } }]);

      expect(steps).toHaveLength(2);
      expect(steps[0]).toMatchObject({ name: 'add_panel', payload: { workspaceId: 'ws-home', dashboardId: 'd-day', panelId: 'new-1', name: 'Experiments', kind: 'items' } });
      expect(steps[1]).toMatchObject({
        name: 'save_layout',
        edit: { kind: 'place_panel', panelId: 'new-1', place: { side: 'after', anchor: { panelId: 'p-research' }, sameRow: true } },
        payload: { workspaceId: 'ws-home', dashboardId: 'd-day' },
      });
      expect(steps[1]!.payload).not.toHaveProperty('rows');
    });

    it('adds a Panel with no place as the add alone, which puts it at the foot, and a Filter panel as the add of that kind', () => {
      const steps = stepsOf([{ kind: 'add_panel', dashboard: 'Sales', name: 'Due soon', type: 'filter' }]);

      expect(steps.map((step) => step.name)).toEqual(['add_panel']);
      expect(steps[0]!.payload).toMatchObject({ kind: 'filter', name: 'Due soon' });
    });

    it('puts a Panel in a row of its own below another Panel or above a Section', () => {
      const steps = stepsOf([
        { kind: 'place_panel', panel: 'Admin', dashboard: 'Day to day', place: { side: 'after', panel: 'Research', row: 'own' } },
        { kind: 'place_panel', panel: 'Research', dashboard: 'Day to day', place: { side: 'before', section: 'Later' } },
      ]);

      expect(steps.map((step) => (step as { edit: unknown }).edit)).toEqual([
        { kind: 'place_panel', panelId: 'p-admin', place: { side: 'after', anchor: { panelId: 'p-research' } } },
        { kind: 'place_panel', panelId: 'p-research', place: { side: 'before', anchor: { section: { title: 'Later' } } } },
      ]);
    });

    it('names a Panel added earlier by the name it was given, by its own name, and in a place', () => {
      const steps = stepsOf([
        { kind: 'add_panel', dashboard: 'Day to day', name: 'Experiments', as: 'exp' },
        { kind: 'place_panel', panel: 'Admin', dashboard: 'Day to day', place: { side: 'after', panel: 'exp', row: 'same' } },
        { kind: 'set_panel_colour', panel: 'Experiments', colour: 'teal' },
        { kind: 'set_panel_sort', panel: 'exp', sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'title', direction: 'desc' }] },
        { kind: 'rename_panel', panel: 'exp', name: 'Lab' },
      ]);

      expect(steps.map((step) => step.name)).toEqual(['add_panel', 'save_layout', 'set_panel_colour', 'set_panel_sort', 'rename_panel']);
      expect(steps[1]).toMatchObject({ edit: { panelId: 'p-admin', place: { anchor: { panelId: 'new-1' } } } });
      expect(steps[2]!.payload).toMatchObject({ panelId: 'new-1', colour: 'teal' });
      expect(steps[3]!.payload).toMatchObject({ panelId: 'new-1', sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'title', direction: 'desc' }] });
      expect(steps[4]!.payload).toMatchObject({ panelId: 'new-1', name: 'Lab' });
    });

    it('sets manual as no sort and none as no colour', () => {
      const steps = stepsOf([{ kind: 'set_panel_sort', panel: 'Deals', sort: 'manual' }, { kind: 'set_panel_colour', panel: 'Deals', colour: 'none' }]);

      expect(steps[0]!.payload).toMatchObject({ panelId: 'p-deals', sort: null });
      expect(steps[1]!.payload).toMatchObject({ panelId: 'p-deals', colour: null });
    });

    it('moves a Panel to another Dashboard of its Workspace, and places it there with a second step', () => {
      const steps = stepsOf([{ kind: 'move_panel_to_dashboard', panel: 'Research', to_dashboard: 'Sales', place: { side: 'before', panel: 'Deals', row: 'own' } }]);

      expect(steps[0]).toMatchObject({ name: 'move_panel_to_dashboard', payload: { workspaceId: 'ws-home', panelId: 'p-research', dashboardId: 'd-sales' } });
      expect(steps[1]).toMatchObject({ edit: { kind: 'place_panel', panelId: 'p-research' }, payload: { dashboardId: 'd-sales' } });
    });
  });

  describe('a change naming something the call cannot find is refused, naming what there is, before the store is asked', () => {
    it.each([
      { situation: 'a Dashboard that does not exist', changes: [{ kind: 'add_panel', dashboard: 'Nope', name: 'X' }], said: /^Change 1 \(add_panel\) was refused: no Dashboard is called "Nope".*"Home ▸ Sales".*"Work ▸ Plans".*Nothing was changed\.$/ },
      { situation: 'a Panel that is not on the Dashboard, naming the Panels it has', changes: [{ kind: 'rename_panel', panel: 'Deals', dashboard: 'Day to day', name: 'X' }], said: /no Panel is called "Deals" on the Dashboard "Day to day".* Its Panels are "Admin", "Research"\./ },
      { situation: 'a Panel that is nowhere, naming the Panels the account has', changes: [{ kind: 'set_panel_colour', panel: 'Ghost', colour: 'teal' }], said: /no Panel is called "Ghost".*The Panels are "Home ▸ Day to day ▸ Admin"/ },
      { situation: 'a Panel name two Dashboards share', changes: [{ kind: 'rename_panel', panel: 'admin', name: 'X' }], said: /names several Panels: "Home ▸ Day to day ▸ Admin" \(id p-admin\); "Home ▸ Sales ▸ Admin" \(id p-admin-sales\)/ },
      { situation: 'a Dashboard to move to in another Workspace', changes: [{ kind: 'move_panel_to_dashboard', panel: 'Research', to_dashboard: 'Plans' }], said: /the Dashboard "Plans" is in the Workspace "Work", and a Panel moves only to a Dashboard of its own Workspace "Home"/ },
      { situation: 'a move to the Dashboard it is on', changes: [{ kind: 'move_panel_to_dashboard', panel: 'Research', to_dashboard: 'Day to day' }], said: /already on the Dashboard "Day to day"/ },
      { situation: 'a place next to a Panel that is not on that Dashboard', changes: [{ kind: 'add_panel', dashboard: 'Day to day', name: 'X', place: { side: 'after', panel: 'Deals', row: 'same' } }], said: /no Panel is called "Deals" on the Dashboard "Day to day".*Its Panels are "Admin", "Research"; its Sections are "Later"\./ },
      { situation: 'a Panel placed next to itself', changes: [{ kind: 'place_panel', panel: 'Research', place: { side: 'after', panel: 'Research', row: 'same' } }], said: /cannot be placed next to itself/ },
      { situation: 'a name used before the change that gives it', changes: [{ kind: 'rename_panel', panel: 'exp', name: 'X' }, { kind: 'add_panel', dashboard: 'Sales', name: 'Y', as: 'exp' }], said: /Change 1 \(rename_panel\) was refused: exp is used before change 2, which gives it/ },
    ])('refuses $situation', ({ changes, said }) => {
      expect(refusalOf(changes)).toMatch(said);
    });

    it('finds the one Panel of a shared name by saying which Dashboard, or by its id', () => {
      const steps = stepsOf([
        { kind: 'rename_panel', panel: 'Admin', dashboard: 'Sales', name: 'X' },
        { kind: 'rename_panel', panel: 'p-admin', name: 'Y' },
      ]);

      expect(steps.map((step) => (step.payload as { panelId: string }).panelId)).toEqual(['p-admin-sales', 'p-admin']);
    });

    it.each([
      { situation: 'the name of a Panel the call reads', as: 'research' },
      { situation: 'a name another change of the call gives, in any capitalisation', as: 'LAB' },
    ])('refuses a name for a new Panel that is $situation, since a later change could not tell which is meant', ({ as }) => {
      const said = refusalOf([{ kind: 'add_panel', dashboard: 'Sales', name: 'Experiments', as }, { kind: 'rename_panel', panel: 'Deals', name: 'Lab' }]);

      expect(said).toContain('is also the name of a Panel the call reads or gives');
    });

    it('refuses one name given to two new Panels', () => {
      const said = refusalOf([{ kind: 'add_panel', dashboard: 'Sales', name: 'A', as: 'x' }, { kind: 'add_panel', dashboard: 'Sales', name: 'B', as: 'X' }]);

      expect(said).toContain('already given by change 1');
    });
  });

  describe('a Panel moved to a Dashboard where its name is taken is told as renamed the way the app renames it', () => {
    it('says the new name in the reply, and later changes name the Panel by it', () => {
      const answer = planned([
        { kind: 'move_panel_to_dashboard', panel: 'Admin', dashboard: 'Day to day', to_dashboard: 'Sales' },
        { kind: 'set_panel_colour', panel: 'p-admin', colour: 'rose' },
      ]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.outcomes[0]).toBe('Moved the Panel "Admin" from the Dashboard "Day to day" to "Sales", at the foot; "Admin" was taken there, so it is now called "Admin (2)", as the app renames a moved Panel.');
      expect(answer.plan.outcomes[1]).toContain('"Admin (2)"');
    });
  });

  describe('the rest of Panel settings is read whole, each setting for its own shape and limits', () => {
    it.each([
      { situation: 'a settings change that sets nothing', change: { kind: 'set_panel_settings', panel: 'Deals' }, refusal: /set_panel_settings needs at least one of view, columns/ },
      { situation: 'a view the Panel settings form has none of', change: { kind: 'set_panel_settings', panel: 'Deals', view: 'calendar' }, refusal: /view must be one of list, board, due/ },
      { situation: 'a column width the form does not offer', change: { kind: 'set_panel_settings', panel: 'Deals', columns: 'huge' }, refusal: /columns must be one of none, narrow, medium, wide/ },
      { situation: 'a grouping nothing offers', change: { kind: 'set_panel_settings', panel: 'Deals', grouped_by: 'colour' }, refusal: /grouped_by must be one of none, category, date/ },
      { situation: 'a grouping and the older switch for categories together', change: { kind: 'set_panel_settings', panel: 'Deals', grouped_by: 'date', show_categories: true }, refusal: /give grouped_by or show_categories, not both/ },
      { situation: 'categories given as a word', change: { kind: 'set_panel_settings', panel: 'Deals', show_categories: 'yes' }, refusal: /show_categories must be true or false/ },
      { situation: 'a card size outside Standard and Wide', change: { kind: 'set_panel_settings', panel: 'Deals', card_size: 'huge' }, refusal: /card_size must be standard or wide/ },
      { situation: 'a setting the kind does not take', change: { kind: 'set_panel_settings', panel: 'Deals', sets: [] }, refusal: /set_panel_settings does not take sets/ },
      { situation: 'stages with no use', change: { kind: 'set_panel_stages', panel: 'Deals', stages: ['A'] }, refusal: /use must be one of none, own, same/ },
      { situation: 'own stages with no stages', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own' }, refusal: /stages must be a list of names/ },
      { situation: 'own stages with an empty list', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: [] }, refusal: /stages holds at least 1 stage/ },
      { situation: 'two stages of one name in different capitals', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['Draft', 'draft'] }, refusal: /two stages are called draft/ },
      { situation: 'a stage with a line break', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['A\nB'] }, refusal: /a stage name is 1 to 40 characters on a single line/ },
      { situation: 'more stages than a list holds', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: Array.from({ length: 21 }, (_, i) => `S${i}`) }, refusal: /at most 20 stages, and this one has 21/ },
      { situation: 'two endings of one name', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['A'], endings: ['Won', 'won'] }, refusal: /two endings are called won/ },
      { situation: 'the same list with no Panel named', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same' }, refusal: /same_as must be the exact name or id/ },
      { situation: 'a Panel named with use none', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'none', same_as: 'Admin' }, refusal: /same_as goes with use same/ },
      { situation: 'stages with use same', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Admin', stages: ['A'] }, refusal: /stages goes with use own/ },
      { situation: 'conditions that are not sets of rows', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [{ field: 'agent' }] }, refusal: /a set is a list of at least one row/ },
      { situation: 'a set with an empty row', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[]]] }, refusal: /a row is a list of at least one condition/ },
      { situation: 'a field twice in one row', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'priority', values: ['high'] }, { field: 'priority', values: ['low'] }]]] }, refusal: /a field appears once in a row of a Filter; priority is twice/ },
      { situation: 'a field the Filter has no condition for', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'colour' }]]] }, refusal: /a condition's field is one of dueDate, priority, panel, dashboard, status, agent, waiting/ },
      { situation: 'a status condition with no value', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'status', values: [] }]]] }, refusal: /a status condition names at least one value/ },
      { situation: 'a priority that is not one', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'priority', values: ['urgent'] }]]] }, refusal: /a priority is low, normal, high/ },
      { situation: 'a status that is Done', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'status', values: ['done'] }]]] }, refusal: /a status is to_do or in_progress/ },
      { situation: 'a due window nobody offers', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'dueDate', window: 'year' }]]] }, refusal: /window is one of overdue, today, week, month, quarter, none/ },
      { situation: 'an agent condition with values', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'agent', values: ['x'] }]]] }, refusal: /a condition on agent does not take values; it takes nothing beside field/ },
      { situation: 'a Group by the Filter does not have', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [], group_by: 'colour' }, refusal: /group_by must be one of none, dashboard, panel/ },
      { situation: '51 conditions', change: { kind: 'set_panel_filter', panel: 'Due soon', sets: [Array.from({ length: 51 }, () => [{ field: 'agent' }])] }, refusal: /at most 50 conditions/ },
    ])('refuses $situation', ({ change, refusal }) => {
      const answer = readEdit({ changes: [change] });

      expect(answer.ok).toBe(false);
      expect(answer.ok === false && answer.refusal).toMatch(refusal);
    });
  });

  describe('a setting becomes the one change the Panel settings form sends for it, only the fields given', () => {
    it('sends the view, columns, categories, Suggest in the Inbox, where new sections go and the card size as one set_panel_settings', () => {
      const steps = stepsOf([
        { kind: 'set_panel_settings', panel: 'Deals', view: 'due', columns: 'wide', show_categories: true, suggest_in_inbox: false, new_sections_at: 'top' },
        { kind: 'set_panel_settings', panel: 'Brainstorm', card_size: 'wide' },
        { kind: 'set_panel_settings', panel: 'Deals', columns: 'none', view: 'list', suggest_in_inbox: true },
      ]);

      expect(steps.map((step) => step.name)).toEqual(['set_panel_settings', 'set_panel_settings', 'set_panel_settings']);
      expect(steps[0]!.payload).toMatchObject({ panelId: 'p-deals', workspaceId: 'ws-home', view: 'due', columns: 'wide', showCategories: true, neverPropose: true, newSectionsAt: 'top' });
      expect(steps[0]!.payload).not.toHaveProperty('cardSize');
      expect(steps[1]!.payload).toMatchObject({ panelId: 'p-board', cardSize: 'wide' });
      expect(steps[1]!.payload).not.toHaveProperty('view');
      expect(steps[2]!.payload).toMatchObject({ columns: null, view: 'list', neverPropose: false });
    });

    it('sends the grouping as the choice, and tells it', () => {
      const answer = planned([{ kind: 'set_panel_settings', panel: 'Deals', grouped_by: 'date' }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(stepsOf([{ kind: 'set_panel_settings', panel: 'Deals', grouped_by: 'date' }])[0]!.payload).toMatchObject({ panelId: 'p-deals', groupedBy: 'date' });
      expect(answer.plan.outcomes[0]).toBe('Set the Panel "Deals" of the Dashboard "Sales": grouped by date.');
    });

    it('tells each setting as it comes to be', () => {
      const answer = planned([{ kind: 'set_panel_settings', panel: 'Deals', view: 'board', columns: 'medium', show_categories: false, suggest_in_inbox: false, new_sections_at: 'bottom' }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.outcomes[0]).toBe(
        'Set the Panel "Deals" of the Dashboard "Sales": drawn as a board by step; columns at least 480 px wide (medium); categories not shown; Suggest in the Inbox off; new note sections at the bottom.',
      );
    });
  });

  describe('stages become the change the Panel settings form sends, with a name the list already has keeping its stage', () => {
    it('writes the list a Panel has alone whole: a name it holds keeps its id, a new one is made, and endings left out are not sent', () => {
      const steps = stepsOf([{ kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['review', 'Test', 'Draft'] }]);

      expect(steps[0]!.payload).toMatchObject({
        panelId: 'p-deals',
        stages: { use: 'own', listId: 'list-deals', stages: [{ id: 's-review', name: 'review' }, { id: 'new-1', name: 'Test' }, { id: 's-draft', name: 'Draft' }] },
      });
      expect((steps[0]!.payload as { stages: object }).stages).not.toHaveProperty('endings');
    });

    it('writes the endings given, keeping the ones it holds, and takes out a stage left out, telling what becomes of the Items in it', () => {
      const answer = planned([{ kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['Draft'], endings: ['Won', 'Lost'] }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.steps[0]!.command.payload).toMatchObject({ stages: { listId: 'list-deals', endings: [{ id: 'e-won', name: 'Won' }, { id: 'new-1', name: 'Lost' }] } });
      expect(answer.plan.outcomes[0]).toBe(
        'Gave the Panel "Deals" its own stages "Draft" and endings "Won", "Lost"; "Review" was taken out of the list, and an Item in it stays there, shown as deleted, as the app leaves it.',
      );
    });

    it('gives a Panel that shares a list a new one of its own, with the endings it had copied, and leaves the others theirs', () => {
      const answer = planned([{ kind: 'set_panel_stages', panel: 'Research', use: 'own', stages: ['Plan', 'Review'] }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.steps[0]!.command.payload).toMatchObject({
        panelId: 'p-research',
        stages: { use: 'own', listId: 'new-1', stages: [{ id: 'new-2', name: 'Plan' }, { id: 'new-3', name: 'Review' }], endings: [{ id: 'new-4', name: 'Shipped' }] },
      });
      expect(answer.plan.outcomes[0]).toContain('it left the list it shared with "Admin", which keep theirs');
    });

    it('shares the list of another Panel of the Workspace, and later changes see the Panel on that list', () => {
      const steps = stepsOf([
        { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Research' },
        { kind: 'set_panel_stages', panel: 'Admin', dashboard: 'Sales', use: 'same', same_as: 'Deals' },
        { kind: 'set_panel_stages', panel: 'Deals', use: 'own', stages: ['Only'] },
      ]);

      expect(steps[0]!.payload).toMatchObject({ panelId: 'p-deals', stages: { use: 'same', panelId: 'p-research' } });
      expect(steps[1]!.payload).toMatchObject({ panelId: 'p-admin-sales', stages: { use: 'same', panelId: 'p-deals' } });
      // Deals shares with Research and Admin now, so its own is a new list.
      expect(steps[2]!.payload).toMatchObject({ stages: { use: 'own', listId: expect.stringMatching(/^new-/) } });
    });

    it('takes a Panel back to one In progress column', () => {
      const answer = planned([{ kind: 'set_panel_stages', panel: 'Deals', use: 'none' }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.steps[0]!.command.payload).toMatchObject({ panelId: 'p-deals', stages: { use: 'none' } });
      expect(answer.plan.outcomes[0]).toContain('one In progress column again');
    });

    it('tells an Item loses its stage only where the Panel followed a list that is not the one it is given', () => {
      const none = planned([{ kind: 'set_panel_stages', panel: 'Admin', dashboard: 'Sales', use: 'none' }]);
      const same = planned([{ kind: 'set_panel_stages', panel: 'Research', use: 'same', same_as: 'p-admin' }]);
      const took = planned([{ kind: 'set_panel_stages', panel: 'Deals', use: 'none' }]);
      if (!none.ok || !same.ok || !took.ok) throw new Error('refused');

      expect(none.plan.outcomes[0]).not.toContain('loses it');
      expect(same.plan.outcomes[0]).not.toContain('loses it');
      expect(took.plan.outcomes[0]).toContain('loses it');
    });

    it.each([
      { situation: 'a Panel the same as itself', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Deals' }, refusal: /can't use the same stages as itself/ },
      { situation: 'a Panel with no stages to share', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Due soon' }, refusal: /"Due soon" has no stages to use/ },
      { situation: 'a Panel of another Workspace', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Plan' }, refusal: /no Panel is called "Plan" in the Workspace "Home"/ },
      { situation: 'a name that is a Panel of its own Dashboard without stages, though another Dashboard has one by that name', change: { kind: 'set_panel_stages', panel: 'Deals', use: 'same', same_as: 'Admin' }, refusal: /"Admin" has no stages to use/ },
    ])('refuses $situation', ({ change, refusal }) => {
      expect(refusalOf([change])).toMatch(refusal);
    });
  });

  describe('a Filter panel\'s conditions are set whole, with every Panel and Dashboard it names turned into its id', () => {
    it('takes an empty list of values only as an exclude, and 50 conditions but not 51', () => {
      expect(stepsOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'priority', values: [], exclude: true }]]] }])).toHaveLength(1);
      expect(() => refusalOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'panel', values: [] }]]] }])).toThrow(/names at least one value, unless it is exclude: true/);
      expect(stepsOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [Array.from({ length: 50 }, () => [{ field: 'agent' }])] }])).toHaveLength(1);
    });

    it('sends two sets of rows and a Group by, naming Panels and Dashboards by name, id or the name an earlier add gave', () => {
      const steps = stepsOf([
        { kind: 'add_panel', dashboard: 'Sales', name: 'Fresh', as: 'fresh' },
        {
          kind: 'set_panel_filter',
          panel: 'Due soon',
          sets: [
            [[{ field: 'dueDate', window: 'week' }, { field: 'priority', values: ['high', 'normal'] }], [{ field: 'panel', values: ['Research', 'p-deals', 'fresh'], exclude: true }]],
            [[{ field: 'dashboard', values: ['Sales'] }], [{ field: 'waiting' }, { field: 'status', values: ['to_do'] }]],
          ],
          group_by: 'panel',
        },
      ]);

      expect(steps[1]).toMatchObject({
        name: 'set_panel_filter',
        payload: {
          panelId: 'p-soon',
          groupBy: 'panel',
          sets: [
            [[{ field: 'dueDate', window: 'week', orOverdue: true }, { field: 'priority', values: ['high', 'normal'] }], [{ field: 'panel', values: ['p-research', 'p-deals', 'new-1'], exclude: true }]],
            [[{ field: 'dashboard', values: ['d-sales'] }], [{ field: 'waiting' }, { field: 'status', values: ['to_do'] }]],
          ],
        },
      });
    });

    it('sets no conditions, and no Group by is none', () => {
      const steps = stepsOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [] }]);

      expect(steps[0]!.payload).toMatchObject({ sets: [], groupBy: 'none' });
    });

    it('tells the conditions as the structure read tells them', () => {
      const answer = planned([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'priority', values: ['high'] }]]], group_by: 'dashboard' }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(answer.plan.outcomes[0]).toBe(
        'Set the conditions of the Filter panel "Due soon" of the Dashboard "Sales" whole, replacing what it had: sets of rows (an Item shows when it meets every row of any one set; a row is met by any one of its conditions): set 1: row 1: priority is high; Group by Dashboard.',
      );
    });

    it.each([
      { situation: 'a Panel that does not exist', sets: [[[{ field: 'panel', values: ['Nowhere'] }]]], refusal: /no Panel is called "Nowhere" in the Workspace "Home"/ },
      { situation: 'a Panel of another Workspace', sets: [[[{ field: 'panel', values: ['Plan'] }]]], refusal: /no Panel is called "Plan" in the Workspace "Home"/ },
      { situation: 'a Panel that is not a Panel of items', sets: [[[{ field: 'panel', values: ['Brainstorm'] }]]], refusal: /"Brainstorm" is not a Panel of items/ },
      { situation: 'a Dashboard that does not exist', sets: [[[{ field: 'dashboard', values: ['Nowhere'] }]]], refusal: /no Dashboard is called "Nowhere" in the Workspace "Home". Its Dashboards are "Day to day", "Sales"/ },
      { situation: 'a Dashboard of another Workspace', sets: [[[{ field: 'dashboard', values: ['Plans'] }]]], refusal: /no Dashboard is called "Plans"/ },
    ])('refuses $situation, naming the change and writing nothing', ({ sets, refusal }) => {
      const text = refusalOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets }]);

      expect(text).toMatch(/^Change 1 \(set_panel_filter\) was refused: /);
      expect(text).toMatch(refusal);
      expect(text).toMatch(/Nothing was changed\.$/);
    });

    it('takes the Panel of the Filter\'s own Dashboard where a name is two Panels of the Workspace', () => {
      const own = stepsOf([{ kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'panel', values: ['Admin'] }]]] }]);

      expect(own[0]!.payload).toMatchObject({ sets: [[[{ field: 'panel', values: ['p-admin-sales'] }]]] });
    });

    it('refuses conditions on a Panel that is not a Filter panel', () => {
      expect(refusalOf([{ kind: 'set_panel_filter', panel: 'Deals', sets: [] }])).toMatch(/"Deals" is not a Filter panel, and only a Filter panel has conditions/);
    });

    it('refuses a Panel used before the change that gives its name', () => {
      expect(
        refusalOf([
          { kind: 'set_panel_filter', panel: 'Due soon', sets: [[[{ field: 'panel', values: ['fresh'] }]]] },
          { kind: 'add_panel', dashboard: 'Sales', name: 'Fresh', as: 'fresh' },
        ]),
      ).toMatch(/fresh is used before change 2/);
    });
  });

  describe('a Panel is deleted by name and restored by the id the delete gave', () => {
    const GONE = '0d7f3b4e-2a51-4c8e-9f60-1b2c3d4e5f60';

    it('sends the delete under the Panel\'s Workspace, and a later change cannot name the Panel it deleted', () => {
      expect(stepsOf([{ kind: 'delete_panel', panel: 'Deals' }])).toEqual([
        { name: 'delete_panel', payload: { commandId: 'new-1', workspaceId: 'ws-home', issuedAt: '2026-12-01T10:00:00.000Z', panelId: 'p-deals' } },
      ]);
      expect(refusalOf([{ kind: 'delete_panel', panel: 'Deals' }, { kind: 'rename_panel', panel: 'Deals', name: 'X' }])).toMatch(/Change 2/);
    });

    it('refuses to restore a Panel that is there, naming it', () => {
      const live = structuredClone(read_);
      live[0]!.panels[0]!.id = GONE;

      const answer = planEdit(read([{ kind: 'restore_panel', panel: GONE }]), live, context());

      expect(answer.ok === false && answer.refusal).toMatch(/the Panel "Admin" is not deleted: it is there already/);
    });

    it('sends the restore of an id it does not hold, leaving the store to find it', () => {
      expect(stepsOf([{ kind: 'restore_panel', panel: GONE }])).toEqual([
        { name: 'restore_panel', payload: { commandId: 'new-1', workspaceId: 'ws-home', issuedAt: '2026-12-01T10:00:00.000Z', panelId: GONE } },
      ]);
    });
  });

  describe('what the store may be sent in a list that applies all or none', () => {
    it.each([
      { kind: 'add_panel', accepted: true },
      { kind: 'move_panel_to_dashboard', accepted: true },
      { kind: 'set_panel_colour', accepted: true },
      { kind: 'set_panel_sort', accepted: true },
      { kind: 'rename_panel', accepted: true },
      { kind: 'delete_panel', accepted: true },
      { kind: 'restore_panel', accepted: true },
      { kind: 'set_panel_filter', accepted: true },
      { kind: 'set_panel_settings', accepted: true },
      { kind: 'set_panel_stages', accepted: true },
      { kind: 'save_layout', accepted: false },
    ])('$kind is accepted: $accepted', ({ kind, accepted }) => {
      expect(acceptedInAllOrNone(kind)).toBe(accepted);
    });
  });

  describe('the tool\'s description names nothing the account holds, and promises nothing a repeat would break', () => {
    it('names no Workspace, Dashboard, Panel or Section, offers no row height or width, and does not call a list safe to repeat', () => {
      const tool = editPanelsTool();

      expect(tool.name).toBe('edit_panels');
      expect(tool.description).not.toMatch(/Day to day|Sales|Research Panel/);
      expect(tool.description).not.toMatch(/safe to (repeat|send again)/i);
      expect(tool.description).toContain('a repeated add_panel is refused for its taken name');
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/"(height|width|span)"/);
    });
  });

  describe('what a call that applied, or was stopped by the store, tells the app', () => {
    it('tells each change and the id of the Panel made, by the name it was given', () => {
      const answer = planned([{ kind: 'add_panel', dashboard: 'Day to day', name: 'Experiments', as: 'e', place: { side: 'after', panel: 'Research', row: 'same' } }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(describeEdited(answer.plan)).toBe(
        [
          'Applied 1 change to the Panels, all together:',
          `1. Added the Panel "Experiments" (id ${answer.plan.names[0]!.id}) to the Dashboard "Day to day", after the Panel "Research" in its row.`,
          `Names: e = Panel ${answer.plan.names[0]!.id}.`,
        ].join('\n'),
      );
    });

    it('tells the change the store stopped at, as the change of the list it came of, even where the change made two steps', () => {
      const changes = read([
        { kind: 'rename_panel', panel: 'Deals', name: 'A' },
        { kind: 'add_panel', dashboard: 'Day to day', name: 'B', place: { side: 'after', panel: 'Admin', row: 'same' } },
      ]);
      const answer = planEdit(changes, read_, context());
      if (!answer.ok) throw new Error(answer.refusal);

      expect(describeRefused(answer.plan, { at: 2, what: 'that row already holds 4 Panels, the most a row takes.' }, changes)).toBe(
        'Change 2 (add_panel) was refused: that row already holds 4 Panels, the most a row takes. Nothing was changed.',
      );
    });
  });
});
