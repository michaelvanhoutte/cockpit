import { describe, expect, it } from 'vitest';
import type { ReadableWorkspace } from '@cockpit/shared';
import { acceptedInAllOrNone } from '../../../src/accounts/change-kinds.js';
import { MOST_CHANGES } from '../../../src/mcp/edit-whiteboard.js';
import { describeEdited, describeRefused, editDashboardsTool, planEdit, readEdit, type Change } from '../../../src/mcp/edit-dashboards.js';

/**
 * L1: how a connected app's list of Dashboard changes is read, matched against
 * the Workspaces and Dashboards and turned into what the app sends ("MCP structure
 * tools: a connected app can't add, rename or reorder a Dashboard or its
 * Sections", issue 2314). What the account's store does with it, whole or not at
 * all, and the Layout it builds for a place, is
 * tests/integration/http/mcp-edit-dashboards.test.ts.
 */

const read_ = [
  {
    workspace: { id: 'ws-home', name: 'Home' },
    dashboards: [{ id: 'd-day', name: 'Day to day' }, { id: 'd-sales', name: 'Sales' }],
    panels: [{ id: 'p-admin', name: 'Admin', dashboardId: 'd-day' }, { id: 'p-calls', name: 'Calls', dashboardId: 'd-day' }, { id: 'p-deals', name: 'Deals', dashboardId: 'd-sales' }],
    layouts: [{ id: 'l-day', dashboardId: 'd-day', rows: [{ height: null, title: 'Later', cells: [] }] }],
  },
  {
    workspace: { id: 'ws-work', name: 'Work' },
    dashboards: [{ id: 'd-work', name: 'Day to day' }],
    panels: [],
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
  describe('an app changing Dashboards sends a list that is read whole before anything is planned', () => {
    it.each([
      { situation: 'an empty list', args: { changes: [] }, refusal: /at least one change/ },
      { situation: 'an argument the tool does not have', args: { changes: [{ kind: 'add_dashboard', workspace: 'Home', name: 'X' }], dashboard: 'Sales' }, refusal: /dashboard is not an argument/ },
      { situation: 'a delete, which waits for its restore', args: { changes: [{ kind: 'delete_dashboard', dashboard: 'Sales' }] }, refusal: /A Dashboard is not deleted or restored by this tool/ },
      { situation: 'a field the kind does not take', args: { changes: [{ kind: 'rename_dashboard', dashboard: 'Sales', name: 'X', title: 'Y' }] }, refusal: /rename_dashboard does not take title/ },
      { situation: 'an add with no Workspace', args: { changes: [{ kind: 'add_dashboard', name: 'X' }] }, refusal: /add_dashboard: workspace must be given/ },
      { situation: 'a rename to nothing', args: { changes: [{ kind: 'rename_dashboard', dashboard: 'Sales', name: '  ' }] }, refusal: /name must be a name of 1 to 60 characters/ },
      { situation: 'a Section with an empty title', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: '  ' }] }, refusal: /Change 1: add_section: a section needs a title/ },
      { situation: 'a Section title over two lines', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: 'a\nb' }] }, refusal: /single line/ },
      { situation: 'a move to place 0', args: { changes: [{ kind: 'move_dashboard', dashboard: 'Sales', to: 0 }] }, refusal: /to must be a whole place of 1 or more/ },
      { situation: 'a place with neither a Panel nor a Section', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'before' } }] }, refusal: /place names a panel or a section, one of them/ },
      { situation: 'a place with both', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'before', panel: 'Deals', section: 'Later' } }] }, refusal: /one of them/ },
      { situation: 'a place on neither side', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'beside', panel: 'Deals' } }] }, refusal: /place.side must be before or after/ },
      { situation: 'a number with a Panel', args: { changes: [{ kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'before', panel: 'Deals', nth: 1 } }] }, refusal: /place.nth goes with place.section/ },
      { situation: 'a name for the new Dashboard with a space', args: { changes: [{ kind: 'add_dashboard', workspace: 'Home', name: 'X', as: 'my dash' }] }, refusal: /as must be letters, digits/ },
      { situation: '201 changes', args: { changes: Array.from({ length: MOST_CHANGES + 1 }, () => ({ kind: 'add_dashboard', workspace: 'Home', name: 'X' })) }, refusal: /at most 200 changes and this one has 201/ },
    ])('refuses $situation', ({ args, refusal }) => {
      const answer = readEdit(args);

      expect(answer.ok).toBe(false);
      expect(answer.ok === false && answer.refusal).toMatch(refusal);
    });
  });

  describe('each Dashboard change becomes the change the app sends for it, against the Dashboards as they are after the changes before it', () => {
    it('adds a Dashboard with its first Panel, renames it by the name it was given and puts it first among its Workspace\'s tabs', () => {
      const steps = stepsOf([
        { kind: 'add_dashboard', workspace: 'home', name: 'Research', as: 'r' },
        { kind: 'rename_dashboard', dashboard: 'r', name: 'Lab' },
        { kind: 'move_dashboard', dashboard: 'Lab', to: 1 },
      ]);

      expect(steps.map((step) => step.name)).toEqual(['add_dashboard', 'rename_dashboard', 'reorder_dashboards']);
      expect(steps[0]!.payload).toMatchObject({ workspaceId: 'ws-home', name: 'Research', dashboardId: 'new-1' });
      expect(steps[1]!.payload).toMatchObject({ dashboardId: 'new-1', name: 'Lab' });
      expect(steps[2]!.payload).toMatchObject({ workspaceId: 'ws-home', dashboardId: 'new-1', dashboardIds: ['new-1', 'd-day', 'd-sales'] });
    });

    it('names a Section\'s place by the Panel\'s id and leaves the Layout to the store', () => {
      const [step] = stepsOf([{ kind: 'add_section', dashboard: 'Day to day', workspace: 'Home', title: 'Soon', place: { side: 'after', panel: 'calls' } }]);

      expect(step).toMatchObject({
        name: 'save_layout',
        edit: { kind: 'add_section', title: 'Soon', place: { side: 'after', anchor: { panelId: 'p-calls' } } },
        payload: { workspaceId: 'ws-home', dashboardId: 'd-day' },
      });
      expect(step!.payload).not.toHaveProperty('rows');
    });

    it('names a Section by its title, and the one of several by nth', () => {
      const steps = stepsOf([
        { kind: 'rename_section', dashboard: 'd-day', section: 'Later', title: 'Soon' },
        { kind: 'move_section', dashboard: 'd-day', section: 'Later', nth: 2, place: { side: 'before', section: 'Later', nth: 1 } },
        { kind: 'delete_section', dashboard: 'd-day', section: 'Later' },
      ]);

      expect(steps.map((step) => (step as { edit: unknown }).edit)).toEqual([
        { kind: 'rename_section', section: { title: 'Later' }, title: 'Soon' },
        { kind: 'move_section', section: { title: 'Later', nth: 2 }, place: { side: 'before', anchor: { section: { title: 'Later', nth: 1 } } } },
        { kind: 'delete_section', section: { title: 'Later' } },
      ]);
    });

    it('knows the first Panel of a Dashboard made earlier in the list as Panel 1', () => {
      const steps = stepsOf([
        { kind: 'add_dashboard', workspace: 'Home', name: 'Research', as: 'r' },
        { kind: 'add_section', dashboard: 'r', title: 'Ideas', place: { side: 'before', panel: 'Panel 1' } },
      ]);

      expect(steps[1]).toMatchObject({ name: 'save_layout', payload: { dashboardId: 'new-1' }, edit: { place: { anchor: { panelId: 'new-2' } } } });
    });
  });

  describe('a change naming something the call cannot find is refused, naming what there is, before the store is asked', () => {
    it.each([
      { situation: 'a Dashboard that does not exist', changes: [{ kind: 'rename_dashboard', dashboard: 'Nope', name: 'X' }], said: /^Change 1 \(rename_dashboard\) was refused: no Dashboard is called "Nope".*"Home ▸ Sales".*Nothing was changed\.$/ },
      { situation: 'a Dashboard name two Workspaces share', changes: [{ kind: 'rename_dashboard', dashboard: 'Day to day', name: 'X' }], said: /names several Dashboards: "Home ▸ Day to day" \(id d-day\); "Work ▸ Day to day" \(id d-work\)/ },
      { situation: 'a Dashboard of the other Workspace of that name, by Workspace ▸ Dashboard', changes: [{ kind: 'rename_dashboard', dashboard: 'work ▸ day to day', name: 'X' }], said: null },
      { situation: 'a Dashboard in another Workspace than the one named', changes: [{ kind: 'rename_dashboard', workspace: 'Work', dashboard: 'Sales', name: 'X' }], said: /the Dashboard "Sales" is in the Workspace "Home", not in "Work"/ },
      { situation: 'a Workspace that does not exist', changes: [{ kind: 'add_dashboard', workspace: 'Nowhere', name: 'X' }], said: /no Workspace is called "Nowhere". The Workspaces are "Home", "Work"/ },
      { situation: 'a place past the last', changes: [{ kind: 'move_dashboard', dashboard: 'Sales', to: 3 }], said: /there is no place 3: the Workspace "Home" has 2 Dashboards/ },
      { situation: 'a Panel that is not on the Dashboard, naming its Panels and Sections', changes: [{ kind: 'add_section', dashboard: 'Day to day', workspace: 'Home', title: 'X', place: { side: 'before', panel: 'Deals' } }], said: /no Panel is called "Deals" on the Dashboard "Day to day". Its Panels are "Admin", "Calls"; its Sections are "Later"\./ },
      { situation: 'a name used before the change that gives it', changes: [{ kind: 'rename_dashboard', dashboard: 'r', name: 'X' }, { kind: 'add_dashboard', workspace: 'Home', name: 'R', as: 'r' }], said: /Change 1 \(rename_dashboard\) was refused: r is used before change 2, which gives it/ },
    ])('refuses $situation', ({ changes, said }) => {
      if (said === null) {
        expect(planned(changes).ok).toBe(true);
        return;
      }
      expect(refusalOf(changes)).toMatch(said);
    });

    it.each([
      { situation: 'is the name of a Dashboard the call reads', as: 'sales' },
      { situation: 'is a name another change of the call gives, in any capitalisation', as: 'LAB' },
    ])('refuses a name for a new Dashboard that $situation, since a later change could not tell which is meant', ({ as }) => {
      const said = refusalOf([{ kind: 'add_dashboard', workspace: 'Home', name: 'Research', as }, { kind: 'rename_dashboard', dashboard: 'Sales', name: 'Lab' }]);

      expect(said).toContain('is also the name of a Dashboard the call reads or gives');
    });

    it('does not name a Section a change before it renamed or deleted, and names the one it renamed to', () => {
      const said = refusalOf([
        { kind: 'rename_section', dashboard: 'Day to day', workspace: 'Home', section: 'Later', title: 'Soon' },
        { kind: 'add_section', dashboard: 'Day to day', workspace: 'Home', title: 'X', place: { side: 'before', panel: 'Deals' } },
      ]);
      const deleted = refusalOf([
        { kind: 'delete_section', dashboard: 'Day to day', workspace: 'Home', section: 'Later' },
        { kind: 'add_section', dashboard: 'Day to day', workspace: 'Home', title: 'X', place: { side: 'before', panel: 'Deals' } },
      ]);

      expect(said).toContain('its Sections are "Soon"');
      expect(deleted).toContain('its Sections are none');
    });

    it('forgets the second of two Sections of one title when nth says so, and matches a title in any capitalisation', () => {
      const two = [{ ...read_[0]!, layouts: [{ id: 'l-day', dashboardId: 'd-day', rows: [{ height: null, title: 'Later', cells: [] }, { height: null, title: 'later', cells: [] }] }] }] as unknown as ReadableWorkspace[];
      const changes = read([
        { kind: 'delete_section', dashboard: 'Day to day', section: 'LATER', nth: 2 },
        { kind: 'add_section', dashboard: 'Day to day', title: 'X', place: { side: 'before', panel: 'Deals' } },
      ]);
      const answer = planEdit(changes, two, context());

      expect(answer.ok === false && answer.refusal).toContain('its Sections are "Later".');
    });

    it('reads a field the app sent as null as a field it left out', () => {
      const changes = read([
        { kind: 'rename_section', dashboard: 'Day to day', workspace: null, section: 'Later', nth: null, title: 'Soon' },
        { kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'before', panel: 'Deals', section: null, nth: null } },
      ]);

      expect(changes).toEqual([
        { kind: 'rename_section', dashboard: 'Day to day', section: 'Later', title: 'Soon' },
        { kind: 'add_section', dashboard: 'Sales', title: 'X', place: { side: 'before', panel: 'Deals' } },
      ]);
    });

    it('refuses one name given to two new Dashboards', () => {
      const said = refusalOf([{ kind: 'add_dashboard', workspace: 'Home', name: 'A', as: 'x' }, { kind: 'add_dashboard', workspace: 'Home', name: 'B', as: 'X' }]);

      expect(said).toContain('already given by change 1');
    });
  });

  describe('what the store may be sent in a list that applies all or none', () => {
    it.each([
      { kind: 'add_dashboard', accepted: true },
      { kind: 'rename_dashboard', accepted: true },
      { kind: 'reorder_dashboards', accepted: true },
      { kind: 'delete_dashboard', accepted: false },
      { kind: 'save_layout', accepted: false },
    ])('$kind is accepted: $accepted', ({ kind, accepted }) => {
      expect(acceptedInAllOrNone(kind)).toBe(accepted);
    });
  });

  describe('the tool\'s description names nothing the account holds, and promises nothing a repeat would break', () => {
    it('names no Workspace, Dashboard, Panel or Section, and does not call a list safe to repeat', () => {
      const tool = editDashboardsTool();

      expect(tool.name).toBe('edit_dashboards');
      expect(tool.description).not.toMatch(/Day to day|Sales|Research/);
      expect(tool.description).not.toMatch(/safe to (repeat|send again)/i);
      expect(tool.description).toContain('a repeated add_section adds another Section of the same title');
    });
  });

  describe('what a call that applied, or was stopped by the store, tells the app', () => {
    it('tells each change and the id of the Dashboard made, by the name it was given', () => {
      const answer = planned([{ kind: 'add_dashboard', workspace: 'Home', name: 'Research', as: 'r' }, { kind: 'add_section', dashboard: 'r', title: 'Ideas' }]);
      if (!answer.ok) throw new Error(answer.refusal);

      expect(describeEdited(answer.plan)).toBe(
        [
          'Applied 2 changes to the Dashboards, all together:',
          `1. Added the Dashboard "Research" (id ${answer.plan.names[0]!.id}) to the Workspace "Home", last in its tab order, with Panel 1.`,
          '2. Added the Section "Ideas" to the Dashboard "Research", at the foot.',
          `Names: r = Dashboard ${answer.plan.names[0]!.id}.`,
        ].join('\n'),
      );
    });

    it('tells the change the store stopped at, as the change of the list it came of', () => {
      const changes = read([{ kind: 'rename_dashboard', dashboard: 'Sales', name: 'A' }, { kind: 'rename_dashboard', dashboard: 'd-day', name: 'sales' }]);
      const answer = planEdit(changes, read_, context());
      if (!answer.ok) throw new Error(answer.refusal);

      expect(describeRefused(answer.plan, { at: 1, what: 'The workspace already has a dashboard by that name' }, changes)).toBe(
        'Change 2 (rename_dashboard) was refused: The workspace already has a dashboard by that name. Nothing was changed.',
      );
    });
  });
});
