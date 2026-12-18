import { describe, expect, it } from 'vitest';
import { deletesOfLayout } from '../../../src/mcp/layout-deletes.js';

/**
 * L0: which lists of changes to the layout hold a delete, and what the assistant
 * says of one ("Assistant: setting up a Workspace takes a form per Dashboard and
 * Panel", issue 2412). That the assistant's calls are refused with it, and that
 * `/mcp`'s are not, is tests/integration/http/assistant-layout.test.ts.
 */

const list = (...kinds: string[]) => ({ changes: kinds.map((kind) => ({ kind })) });

describe('Assistant', () => {
  describe('a list of changes that deletes is refused, saying where the person deletes it', () => {
    it.each([
      { tool: 'edit_workspaces', kind: 'delete_workspace', where: /Workspace's tab menu/ },
      { tool: 'edit_dashboards', kind: 'delete_dashboard', where: /Dashboard's tab menu/ },
      { tool: 'edit_dashboards', kind: 'delete_section', where: /Actions for the Section/ },
      { tool: 'edit_panels', kind: 'delete_panel', where: /Actions for the Panel/ },
      { tool: 'edit_whiteboard', kind: 'delete_box', where: /Right-click the box/ },
    ])('$kind', ({ tool, kind, where }) => {
      const refused = deletesOfLayout(tool, list(kind));
      expect(refused?.told).toMatch(where);
      expect(refused?.shown).toMatch(where);
      expect(refused?.told).not.toMatch(/without the delete/);
    });

    it('a list that also adds is refused whole, and Claude is told to send the adds again', () => {
      const refused = deletesOfLayout('edit_panels', list('add_panel', 'delete_panel'));
      expect(refused?.shown).toMatch(/none of this list was made, its other changes included/);
      expect(refused?.told).toMatch(/Send the changes that do not delete again without the delete/);
    });

    it.each([
      { situation: 'a list that only adds', tool: 'edit_panels', args: list('add_panel', 'rename_panel') },
      { situation: 'a line taken off a whiteboard', tool: 'edit_whiteboard', args: list('delete_line', 'draw_box') },
      { situation: 'a tool that takes no list', tool: 'create_whiteboard', args: { dashboard: 'D', name: 'N' } },
      { situation: 'an Item deleted, which asks first on its own card', tool: 'delete_item', args: { id: 'x' } },
      { situation: 'arguments that are no list', tool: 'edit_panels', args: { changes: 'delete_panel' } },
      { situation: 'a kind every object has, which the tool refuses as no kind', tool: 'edit_panels', args: list('constructor', 'toString') },
    ])('$situation is not a delete', ({ tool, args }) => {
      expect(deletesOfLayout(tool, args)).toBeNull();
    });
  });
});
