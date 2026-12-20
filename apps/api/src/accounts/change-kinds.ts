import type { CommandName } from '@cockpit/shared';
import { isBoardCommand } from './board.js';
import { isLinkCommand } from './links.js';

/**
 * The changes after which the alarm is armed, moved or cleared: connecting,
 * disconnecting and a Workspace going with its connections ("Check a pulled
 * connector on its cadence through the generic host", issue 891).
 */
export const CHANGES_THE_ALARM: ReadonlySet<CommandName> = new Set<CommandName>([
  'connect_source_account',
  'disconnect_source_account',
  'delete_workspace',
  // A digest turned on is started by the timer at once, and one turned off or moved to another zone changes when it next wakes (issue 2446).
  'turn_on_digest',
  'set_digest_settings',
  'turn_off_digest',
]);

/**
 * The changes a person makes that open or close an Item - the ones a pulled
 * source mirrors (issue 893). `finish_agent_run` among them, since "Agent
 * finished: Done" closes a Gmail Task as marking it done does (issue 944).
 */
export const PERSON_OPENS_OR_CLOSES: ReadonlySet<CommandName> = new Set<CommandName>([
  'set_done',
  'set_dismissed',
  'finish_agent_run',
]);

/** The structure commands a connected app may send in a list: make, rename, recolour and order a Workspace; add, rename and order a Dashboard; add, move to another Dashboard, colour and sort a Panel ("MCP structure tools: a connected app can't add, move or place a Panel", issue 2315), and set the rest of its settings, its stages and a Filter's conditions ("MCP structure tools: a connected app can't set a Panel's stages, view or filter", issue 2316); and delete and restore a Panel or a Dashboard ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back", issue 2317). */
const STRUCTURE_COMMANDS: ReadonlySet<string> = new Set<CommandName>([
  'create_workspace',
  'rename_workspace',
  'set_workspace_theme',
  'reorder_workspaces',
  'add_dashboard',
  'rename_dashboard',
  'reorder_dashboards',
  'add_panel',
  'move_panel_to_dashboard',
  'set_panel_colour',
  'set_panel_sort',
  'set_panel_settings',
  'set_panel_stages',
  'set_panel_filter',
  'delete_panel',
  'restore_panel',
  'delete_dashboard',
  'restore_dashboard',
]);

/**
 * The commands a list that applies all or none may hold ("Whiteboard Panels over
 * MCP", issue 2299): a whiteboard's own commands, its links and free lines, and
 * renaming a Panel; and, as of "MCP structure tools: a connected app can't make,
 * rename, recolour or reorder a Workspace" (issue 2313), the structure commands
 * that make, rename, recolour and order a Workspace, and, as of "MCP structure tools: a connected app can't add, rename or reorder a Dashboard or its Sections"
 * (issue 2314), add, rename and order a Dashboard, and, as of "MCP structure tools: a connected app can't add, move or place a Panel" (issue 2315), add a Panel, move it to another Dashboard, colour and sort it, and place a Panel in a Layout, and, as of "MCP structure tools: a connected app can't set a Panel's stages, view or filter" (issue 2316), set a Panel's settings, its stages and a Filter's conditions, and, as of "MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back" (issue 2317), delete and restore a Panel or a Dashboard. **None of them arms the alarm or reaches a pulled
 * source**, which a rollback could not take back, so a command that does is never
 * accepted here (`edit-whiteboard.test.ts`); `delete_workspace`, which arms it,
 * stays out, and `save_layout` as the app sends it whole is no kind of list: a
 * Layout is changed here only as a place the store works out (`LayoutEditToRun`).
 */
export function acceptedInAllOrNone(name: string): boolean {
  return isBoardCommand(name) || isLinkCommand(name) || name === 'rename_panel' || STRUCTURE_COMMANDS.has(name);
}
