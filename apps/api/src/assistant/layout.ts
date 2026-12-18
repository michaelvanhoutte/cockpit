import { UNTITLED, uuidv7 } from '@cockpit/shared';
import { NotFoundInAccountError, type Account } from '../accounts/index.js';
import type { AssistantTool } from '../ai/prompts/assistant.v6.js';
import { EDIT_DASHBOARDS, planEdit as planDashboards, readEdit as readDashboards } from '../mcp/edit-dashboards.js';
import { EDIT_PANELS, planEdit as planPanels, readEdit as readPanels } from '../mcp/edit-panels.js';
import { EDIT_WHITEBOARD, planEdit as planWhiteboard, readEdit as readWhiteboard } from '../mcp/edit-whiteboard.js';
import { EDIT_WORKSPACES, planEdit as planWorkspaces, readEdit as readWorkspaces } from '../mcp/edit-workspaces.js';
import { deletesOfLayout } from '../mcp/layout-deletes.js';
import { READ_STRUCTURE } from '../mcp/structure.js';
import { CREATE_WHITEBOARD, READ_WHITEBOARD, findDashboard, findWhiteboard, readCreateWhiteboard } from '../mcp/whiteboards.js';
import type { ChangeRead, ChangeShown, CockpitTools } from './changes.js';
import { dashboardLines, newWhiteboardLine, panelLines, whiteboardLines, workspaceLines } from './layout-words.js';

/**
 * What the assistant does to the layout ("Assistant: setting up a Workspace takes
 * a form per Dashboard and Panel", issue 2412): **the structure tools `/mcp` has**,
 * called inside the Worker, one list of changes to a call. Every list waits for
 * Yes on a card whose words are Cockpit's (`layout-words.ts`), and a list that
 * deletes anything is refused whole (`mcp/layout-deletes.ts`). Each list applies
 * all or none, as it does over MCP; a card of several lists can stop between two,
 * and each list has its own outcome.
 */

/** The tools that change the layout: one list of changes each, but `create_whiteboard`, which is one. */
export const LAYOUT_TOOLS: readonly string[] = [EDIT_WORKSPACES, EDIT_DASHBOARDS, EDIT_PANELS, CREATE_WHITEBOARD, EDIT_WHITEBOARD];
export const isLayout = (name: string): boolean => LAYOUT_TOOLS.includes(name);

/** The tools that only read the layout, which the assistant looks up with. */
export const STRUCTURE_READS: readonly string[] = [READ_STRUCTURE, READ_WHITEBOARD];
export const isStructureRead = (name: string): boolean => STRUCTURE_READS.includes(name);

/** What a list to the layout is about, as the chat names it where the list itself could not be read. */
export const layoutTitle = (name: string): string => ({ [EDIT_WORKSPACES]: 'Workspaces', [EDIT_DASHBOARDS]: 'Dashboards', [EDIT_PANELS]: 'Panels', [CREATE_WHITEBOARD]: 'Whiteboard', [EDIT_WHITEBOARD]: 'Whiteboard' })[name] ?? 'the layout';

/** What the card says of a list that could not be made because of what changed after it was shown. */
export const CHANGED_AFTER_THE_CARD = 'Something changed after the card was shown, so none of this was made.';

/** What the card says of a list left out because an earlier one of the same card was not made. */
export const EARLIER_NOT_MADE = 'An earlier list on this card was not made, and this one was written to follow it, so it was left as it is.';

/**
 * Whether a list adds something a later list of the same answer may name: a
 * Workspace, a Dashboard, a Panel or a whiteboard. A list after it is not
 * checked against Cockpit until Yes, when what it names is there.
 */
export function makesSomething(name: string, input: unknown): boolean {
  if (name === CREATE_WHITEBOARD) return true;
  const makes = { [EDIT_WORKSPACES]: 'create_workspace', [EDIT_DASHBOARDS]: 'add_dashboard', [EDIT_PANELS]: 'add_panel' }[name];
  const changes = input && typeof input === 'object' ? (input as { changes?: unknown }).changes : undefined;
  return makes !== undefined && Array.isArray(changes) && changes.some((one) => (one as { kind?: unknown } | null)?.kind === makes);
}

const refusal = (text: string): { ok: false; refusal: string } => ({ ok: false, refusal: text });
const planned = () => ({ newId: uuidv7, at: new Date().toISOString() });

/** What reading a list gives: what it is about, and each change in plain words. */
type Read = { ok: true; title: string; lines: string[] } | { ok: false; refusal: string };

/** The Items a list of whiteboard changes names by id, by title, for its words. */
async function titlesOf(account: Account, values: readonly (string | undefined)[]): Promise<Map<string, string>> {
  const ids = [...new Set(values.flatMap((value) => value?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0].toLowerCase() ?? []))].slice(0, 20);
  if (ids.length === 0) return new Map();
  return new Map((await account.itemsInFull(ids)).map((item) => [item.id.toLowerCase(), item.title.trim() || UNTITLED]));
}

/** A list read against the arguments, and against the account as it is now unless an earlier list of the answer makes what it names. */
async function readList(account: Account, name: string, input: unknown, early: boolean): Promise<Read> {
  const catalogue = async () => account.panelCatalogue();
  switch (name) {
    case EDIT_WORKSPACES: {
      const read = readWorkspaces(input);
      if (!read.ok) return read;
      if (!early) {
        const names = await account.structure(null);
        const plan = names.shown === 'names' ? planWorkspaces(read.changes, names.workspaces, planned()) : refusal('Cockpit could not read the Workspaces.');
        if (!plan.ok) return plan;
      }
      return { ok: true, title: 'Workspaces', lines: workspaceLines(read.changes) };
    }
    case EDIT_DASHBOARDS: {
      const read = readDashboards(input);
      if (!read.ok) return read;
      if (!early) {
        const plan = planDashboards(read.changes, await catalogue(), planned());
        if (!plan.ok) return plan;
      }
      return { ok: true, title: 'Dashboards', lines: dashboardLines(read.changes) };
    }
    case EDIT_PANELS: {
      const read = readPanels(input);
      if (!read.ok) return read;
      if (!early) {
        const plan = planPanels(read.changes, await account.panelCatalogueWithStages(), planned());
        if (!plan.ok) return plan;
      }
      return { ok: true, title: 'Panels', lines: panelLines(read.changes) };
    }
    case CREATE_WHITEBOARD: {
      const read = readCreateWhiteboard(input);
      if (!read.ok) return read;
      if (!early) {
        const found = findDashboard(await catalogue(), read.dashboard);
        if (!found.ok) return found;
      }
      return { ok: true, title: 'Whiteboard', lines: [newWhiteboardLine(read.name, read.dashboard)] };
    }
    case EDIT_WHITEBOARD: {
      const read = readWhiteboard(input);
      if (!read.ok) return read;
      if (!early) {
        const found = findWhiteboard(await catalogue(), read.whiteboard);
        if (!found.ok) return found;
        let board: Awaited<ReturnType<Account['whiteboard']>>;
        try {
          board = await account.whiteboard(found.panel.id);
        } catch (error) {
          if (error instanceof NotFoundInAccountError) return refusal('That whiteboard was just removed. Read the list of whiteboards again.');
          throw error;
        }
        const plan = planWhiteboard(read.changes, board, { ...planned(), untitled: UNTITLED });
        if (!plan.ok) return plan;
      }
      const titles = await titlesOf(account, read.changes.flatMap((change) => [change.item, change.from, change.to]));
      return { ok: true, title: `Whiteboard “${read.whiteboard}”`, lines: whiteboardLines(read.changes, titles) };
    }
    default:
      return refusal(`There is no tool called ${name}.`);
  }
}

/**
 * Reads a list of changes to the layout Claude asked for, before anything is
 * made: **a delete anywhere in it refuses the whole list**, one that cannot be
 * read or that Cockpit would refuse now is refused with the tool's own words, and
 * one that can be made is held for Yes with each change in Cockpit's words.
 * `early` is whether an earlier list of the same answer makes something this one
 * may name, which Cockpit then checks when Yes is pressed and not before.
 */
export async function readLayout(account: Account, name: string, input: unknown, early: boolean): Promise<ChangeRead> {
  const deleting = deletesOfLayout(name, input);
  if (deleting) return { ok: false, refusal: deleting.told, why: deleting.shown };
  const read = await readList(account, name, input, early);
  if (!read.ok) return read;
  const shown: ChangeShown = { what: 'layout', itemId: null, workspaceId: null, title: read.title, fields: [], lines: read.lines, why: null };
  return { ok: true, asked: { kind: 'layout' }, shown, before: null };
}

/** The tools that change the layout, and the ones that read it, described as `/mcp` lists them. */
export async function layoutTools(tools: CockpitTools): Promise<AssistantTool[]> {
  return (await tools.list()).filter((tool) => isLayout(tool.name) || isStructureRead(tool.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

/** One lookup of how the layout is arranged, answered by the tool `/mcp` has for it. */
export async function readStructureFor(tools: CockpitTools, name: string, input: unknown): Promise<{ text: string; failed: boolean }> {
  const said = await tools.call(name, input);
  return 'refusal' in said ? { text: said.refusal, failed: true } : { text: said.reply, failed: false };
}
