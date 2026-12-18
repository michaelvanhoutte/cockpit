import { describe, expect, it } from 'vitest';
import { cardLines, dashboardLines, newWhiteboardLine, panelLines, whiteboardLines, workspaceLines } from '../../../src/assistant/layout-words.js';
import { readEdit as readDashboards } from '../../../src/mcp/edit-dashboards.js';
import { readEdit as readPanels } from '../../../src/mcp/edit-panels.js';
import { readEdit as readWhiteboard } from '../../../src/mcp/edit-whiteboard.js';
import { readEdit as readWorkspaces } from '../../../src/mcp/edit-workspaces.js';

/**
 * L0: what each change to the layout is called on the card ("Assistant: setting
 * up a Workspace takes a form per Dashboard and Panel", issue 2412), read by the
 * tools' own readers so the words are written from what Yes will make.
 */

function changesOf<T>(read: (args: unknown) => { ok: true; changes: T[] } | { ok: false; refusal: string }, changes: object[], more: object = {}): T[] {
  const done = read({ changes, ...more });
  if (!done.ok) throw new Error(done.refusal);
  return done.changes;
}

describe('Assistant', () => {
  describe('the card says what Yes makes, in the words the app uses for each thing', () => {
    it('Workspaces: made, renamed, coloured and moved, by their names', () => {
      const lines = workspaceLines(
        changesOf(readWorkspaces, [
          { kind: 'create_workspace', name: 'Rent', as: 'r' },
          { kind: 'rename_workspace', workspace: 'Home', name: 'House' },
          { kind: 'set_workspace_colour', workspace: 'r', colour: 'teal' },
          { kind: 'move_workspace', workspace: 'House', to: 1 },
        ]),
      );
      expect(lines).toEqual([
        'Make the Workspace “Rent”, with a Dashboard and a Panel',
        'Rename the Workspace “Home” to “House”',
        'Give the Workspace “Rent” the colour Teal',
        'Move the Workspace “House” to place 1 in the tabs',
      ]);
    });

    it('a new Dashboard with three Panels, where an alias stands for the name it was given, and an id is never shown', () => {
      const dashboards = dashboardLines(changesOf(readDashboards, [{ kind: 'add_dashboard', workspace: 'Rent', name: 'Plan', as: 'p' }, { kind: 'rename_dashboard', dashboard: '018f0000-0000-7000-8000-000000000001', name: 'Costs' }]));
      const panels = panelLines(
        changesOf(readPanels, [
          { kind: 'add_panel', dashboard: 'Plan', name: 'Ideas', as: 'i' },
          { kind: 'add_panel', dashboard: 'Plan', name: 'Quotes', place: { side: 'after', panel: 'i', row: 'same' } },
          { kind: 'add_panel', dashboard: 'Plan', name: 'Open', type: 'filter' },
        ]),
      );
      expect(dashboards).toEqual(['Add the Dashboard “Plan” to the Workspace “Rent”', 'Rename a Dashboard to “Costs”']);
      expect(panels).toEqual([
        'Add the Panel “Ideas” to the Dashboard “Plan”, at the end',
        'Add the Panel “Quotes” to the Dashboard “Plan”, after the Panel “Ideas” in its row',
        'Add the Filter panel “Open” to the Dashboard “Plan”, at the end',
      ]);
    });

    it('a Panel set up: its view, columns, sort, steps and colour', () => {
      const lines = panelLines(
        changesOf(readPanels, [
          { kind: 'set_panel_settings', panel: 'Today', dashboard: 'Home', view: 'board', columns: 'wide', show_categories: true },
          { kind: 'set_panel_sort', panel: 'Today', dashboard: 'Home', sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'priority', direction: 'desc' }] },
          { kind: 'set_panel_stages', panel: 'Today', dashboard: 'Home', use: 'own', stages: ['Draft', 'Review'] },
          { kind: 'set_panel_colour', panel: 'Today', dashboard: 'Home', colour: 'none' },
        ]),
      );
      expect(lines).toEqual([
        'Set the Panel “Today” on the Dashboard “Home”: shown as a board by step, wide columns, categories shown',
        'Sort the Panel “Today” on the Dashboard “Home” by Due date ascending, then Priority descending',
        'Give the Panel “Today” on the Dashboard “Home” the steps “Draft”, “Review”',
        'Colour the Panel “Today” on the Dashboard “Home” none',
      ]);
    });

    it('two Panels of one name are told apart by the Dashboard the change names', () => {
      const lines = panelLines(changesOf(readPanels, [{ kind: 'rename_panel', panel: 'Panel 1', dashboard: 'Plan', name: 'Quotes' }, { kind: 'rename_panel', panel: 'Panel 1', dashboard: 'Costs', name: 'Deposit' }]));
      expect(lines).toEqual(['Rename the Panel “Panel 1” on the Dashboard “Plan” to “Quotes”', 'Rename the Panel “Panel 1” on the Dashboard “Costs” to “Deposit”']);
    });

    it('a whiteboard: a box, a card by the Item\'s title, a link, and a new whiteboard', () => {
      const id = '018f0000-0000-7000-8000-000000000009';
      const lines = whiteboardLines(
        changesOf(readWhiteboard, [{ kind: 'draw_box', label: 'Now', as: 'now', x: 0, y: 0 }, { kind: 'place_card', item: id, in: 'now', x: 10, y: 10 }, { kind: 'link_items', from: id, to: id, line_kind: 'Blocks', label: 'blocks' }], { whiteboard: 'Board' }),
        new Map([[id, 'Pay the rent']]),
      );
      expect(lines).toEqual(['Draw the box “Now”', 'Put “Pay the rent” on the whiteboard as a card in the box “Now”', 'Link “Pay the rent” to “Pay the rent” as “blocks”']);
      expect(newWhiteboardLine('Sketch', 'Plan')).toBe('Add the whiteboard “Sketch” to the Dashboard “Plan”');
    });
  });

  describe('a card that makes a Workspace says what it ends up holding, not the steps', () => {
    const card = (workspaces: object[], dashboards: object[], panels: object[]) =>
      cardLines([
        { tool: 'workspaces', changes: changesOf(readWorkspaces, workspaces) },
        { tool: 'dashboards', changes: changesOf(readDashboards, dashboards) },
        { tool: 'panels', changes: changesOf(readPanels, panels) },
      ]);

    it('Dashboard 1 and Panel 1 renamed and others added: the new Dashboards with their Panels, and no "Panel 1"', () => {
      const lines = card(
        [{ kind: 'create_workspace', name: 'Rent' }],
        [
          { kind: 'rename_dashboard', dashboard: 'Rent ▸ Dashboard 1', name: 'Plan' },
          { kind: 'add_dashboard', workspace: 'Rent', name: 'Costs' },
        ],
        [
          { kind: 'rename_panel', panel: 'Panel 1', dashboard: 'Plan', name: 'Quotes' },
          { kind: 'add_panel', dashboard: 'Plan', name: 'Ideas' },
          { kind: 'rename_panel', panel: 'Panel 1', dashboard: 'Costs', name: 'Deposit' },
          { kind: 'add_panel', dashboard: 'Costs', name: 'Fees' },
        ],
      );
      expect(lines).toEqual([['Make the Workspace “Rent”'], ['In “Rent”, the Dashboards “Plan” and “Costs”'], ['On “Plan”, the Panels “Quotes” and “Ideas”', 'On “Costs”, the Panels “Deposit” and “Fees”']]);
    });

    it('what the card does not rename is named as it will be: Dashboard 1 and Panel 1 stay', () => {
      const lines = card([{ kind: 'create_workspace', name: 'Rent' }], [{ kind: 'add_dashboard', workspace: 'Rent', name: 'Plan' }], [{ kind: 'add_panel', dashboard: 'Plan', name: 'Ideas' }]);
      expect(lines).toEqual([['Make the Workspace “Rent”'], ['In “Rent”, the Dashboards “Dashboard 1” and “Plan”, with a Panel on “Dashboard 1”'], ['On “Plan”, the Panels “Panel 1” and “Ideas”']]);
    });

    it('a new Dashboard no later list gives Panels says it comes with one', () => {
      expect(card([{ kind: 'create_workspace', name: 'Rent' }], [{ kind: 'rename_dashboard', dashboard: 'Dashboard 1', workspace: 'Rent', name: 'Plan' }], [{ kind: 'set_panel_colour', panel: 'Today', colour: 'none' }])).toEqual([
        ['Make the Workspace “Rent”'],
        ['In “Rent”, the Dashboard “Plan”, with a Panel'],
        ['Colour the Panel “Today” none'],
      ]);
    });

    it('a Panel of another Workspace, named as the tool names it, is never told as part of the new one', () => {
      const lines = cardLines([
        { tool: 'workspaces', changes: changesOf(readWorkspaces, [{ kind: 'create_workspace', name: 'Rent' }]) },
        { tool: 'panels', changes: changesOf(readPanels, [{ kind: 'rename_panel', panel: 'Panel 1', workspace: 'Home', name: 'Tasks' }]) },
      ]);
      expect(lines).toEqual([['Make the Workspace “Rent”, with a Dashboard and a Panel'], ['Rename the Panel “Panel 1” to “Tasks”']]);
    });

    it('a Filter panel keeps its own line, and a Dashboard renamed by a later list is named as this list leaves it', () => {
      const lines = cardLines([
        { tool: 'workspaces', changes: changesOf(readWorkspaces, [{ kind: 'create_workspace', name: 'Rent' }]) },
        { tool: 'panels', changes: changesOf(readPanels, [{ kind: 'add_panel', dashboard: 'Rent ▸ Dashboard 1', name: 'Ideas' }, { kind: 'add_panel', dashboard: 'Rent ▸ Dashboard 1', name: 'Due', type: 'filter' }]) },
        { tool: 'dashboards', changes: changesOf(readDashboards, [{ kind: 'rename_dashboard', dashboard: 'Dashboard 1', workspace: 'Rent', name: 'Costs' }]) },
      ]);
      expect(lines[1]).toEqual(['On “Dashboard 1”, the Panels “Panel 1” and “Ideas”', 'Add the Filter panel “Due” to the Dashboard “Rent ▸ Dashboard 1”, at the end']);
    });

    it('of new Dashboards, the ones no later list gives Panels are said to come with one', () => {
      const lines = card([{ kind: 'create_workspace', name: 'Rent' }], [{ kind: 'add_dashboard', workspace: 'Rent', name: 'Plan' }, { kind: 'add_dashboard', workspace: 'Rent', name: 'Costs' }], [{ kind: 'add_panel', dashboard: 'Plan', name: 'Bills' }]);
      expect(lines[1]).toEqual(['In “Rent”, the Dashboards “Dashboard 1”, “Plan” and “Costs”, with a Panel on each of “Dashboard 1” and “Costs”']);
    });

    it('changes to what is there already, and a Panel given a place, keep their own words', () => {
      const lines = card(
        [{ kind: 'create_workspace', name: 'Rent' }, { kind: 'rename_workspace', workspace: 'Home', name: 'House' }],
        [{ kind: 'add_dashboard', workspace: 'Home', name: 'Plan' }],
        [
          { kind: 'add_panel', dashboard: 'Rent ▸ Dashboard 1', name: 'Ideas', as: 'i' },
          { kind: 'add_panel', dashboard: 'Rent ▸ Dashboard 1', name: 'Quotes', place: { side: 'before', panel: 'i', row: 'same' } },
        ],
      );
      expect(lines).toEqual([
        ['Make the Workspace “Rent”, with a Dashboard and a Panel', 'Rename the Workspace “Home” to “House”'],
        ['Add the Dashboard “Plan” to the Workspace “Home”'],
        ['On “Dashboard 1”, the Panels “Panel 1” and “Ideas”', 'Add the Panel “Quotes” to the Dashboard “Rent ▸ Dashboard 1”, before the Panel “Ideas” in its row'],
      ]);
    });
  });
});
