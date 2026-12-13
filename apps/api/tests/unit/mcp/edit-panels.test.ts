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
      { id: 'p-admin', name: 'Admin', dashboardId: 'd-day' },
      { id: 'p-research', name: 'Research', dashboardId: 'd-day' },
      { id: 'p-deals', name: 'Deals', dashboardId: 'd-sales' },
      { id: 'p-admin-sales', name: 'Admin', dashboardId: 'd-sales' },
    ],
    layouts: [{ id: 'l-day', dashboardId: 'd-day', rows: [{ height: null, title: 'Later', cells: [] }] }],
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
      { situation: 'a delete, which belongs to its own tool', args: { changes: [{ kind: 'delete_panel', panel: 'Deals' }] }, refusal: /A Panel is not deleted or restored by this tool/ },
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

  describe('what the store may be sent in a list that applies all or none', () => {
    it.each([
      { kind: 'add_panel', accepted: true },
      { kind: 'move_panel_to_dashboard', accepted: true },
      { kind: 'set_panel_colour', accepted: true },
      { kind: 'set_panel_sort', accepted: true },
      { kind: 'rename_panel', accepted: true },
      { kind: 'delete_panel', accepted: false },
      { kind: 'set_panel_filter', accepted: false },
      { kind: 'set_panel_settings', accepted: false },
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
