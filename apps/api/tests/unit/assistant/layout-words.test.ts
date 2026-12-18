import { describe, expect, it } from 'vitest';
import { dashboardLines, newWhiteboardLine, panelLines, whiteboardLines, workspaceLines } from '../../../src/assistant/layout-words.js';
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
        'Set the Panel “Today”: shown as a board by step, wide columns, categories shown',
        'Sort the Panel “Today” by Due date ascending, then Priority descending',
        'Give the Panel “Today” the steps “Draft”, “Review”',
        'Colour the Panel “Today” none',
      ]);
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
});
