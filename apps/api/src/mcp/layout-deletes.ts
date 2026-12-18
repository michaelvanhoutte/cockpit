import { EDIT_DASHBOARDS } from './edit-dashboards.js';
import { EDIT_PANELS } from './edit-panels.js';
import { EDIT_WHITEBOARD } from './edit-whiteboard.js';
import { EDIT_WORKSPACES } from './edit-workspaces.js';

/**
 * The deletes of the structure tools, which Cockpit's own assistant is never
 * given ("Assistant: setting up a Workspace takes a form per Dashboard and
 * Panel", issue 2412). Over `/mcp` they are made as before (the tools list them);
 * for the assistant `cockpitTools` refuses them whatever Claude asks, and the
 * refusal says where the person can delete the thing themselves, in its own menu.
 *
 * Pure, and proved at L0 (tests/unit/mcp/layout-deletes.test.ts).
 */

/** The structure tools that take a list of changes. */
export const LISTS_OF_CHANGES: readonly string[] = [EDIT_WORKSPACES, EDIT_DASHBOARDS, EDIT_PANELS, EDIT_WHITEBOARD];

/** Each kind of change that deletes, and where the person deletes that thing. */
const DELETES: Record<string, { what: string; where: string }> = {
  delete_workspace: { what: 'a Workspace', where: "In the Workspace's tab menu, choose Delete." },
  delete_dashboard: { what: 'a Dashboard', where: "In the Dashboard's tab menu, choose Delete." },
  delete_section: { what: 'a Section', where: 'Open Actions for the Section, then choose Delete.' },
  delete_panel: { what: 'a Panel', where: 'Open Actions for the Panel, then choose Delete.' },
  delete_box: { what: 'a box on a whiteboard', where: 'Right-click the box on the whiteboard, then choose Delete box.' },
};

/**
 * Why a call may not be made for the assistant, where one of its changes deletes
 * (null where none does). **The whole list is refused**, one that also adds
 * included, so what the person sees is never half of what was asked.
 */
export function deletesOfLayout(tool: string, args: unknown): { told: string; shown: string } | null {
  if (!LISTS_OF_CHANGES.includes(tool)) return null;
  const changes = (args && typeof args === 'object' ? (args as { changes?: unknown }).changes : undefined) ?? [];
  if (!Array.isArray(changes)) return null;
  const kinds = changes.map((one) => (one && typeof one === 'object' ? (one as { kind?: unknown }).kind : undefined));
  const deleting = [...new Set(kinds.filter((kind): kind is string => typeof kind === 'string' && Object.hasOwn(DELETES, kind)))];
  if (deleting.length === 0) return null;
  const adding = kinds.some((kind) => typeof kind === 'string' && !Object.hasOwn(DELETES, kind));
  const never = `The assistant never deletes ${deleting.map((kind) => DELETES[kind]!.what).join(' or ')}, so none of this list was made${adding ? ', its other changes included' : ''}.`;
  const where = deleting.map((kind) => DELETES[kind]!.where).join(' ');
  return {
    told: `${never} Tell the user where they can delete it themselves: ${where}${adding ? ' Send the changes that do not delete again without the delete.' : ''}`,
    shown: `${never} ${where}`,
  };
}
