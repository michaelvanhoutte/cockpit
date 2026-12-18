import { UNTITLED, stageLossLine, stageLosses, uuidv7 } from '@cockpit/shared';
import { NotFoundInAccountError, type Account, type AccountSnapshot } from '../accounts/index.js';
import { EDIT_DASHBOARDS, planEdit as planDashboards, readEdit as readDashboards } from '../mcp/edit-dashboards.js';
import { EDIT_PANELS, planEdit as planPanels, readEdit as readPanels, type Step as PanelStep } from '../mcp/edit-panels.js';
import { EDIT_WHITEBOARD, planEdit as planWhiteboard, readEdit as readWhiteboard } from '../mcp/edit-whiteboard.js';
import { EDIT_WORKSPACES, planEdit as planWorkspaces, readEdit as readWorkspaces } from '../mcp/edit-workspaces.js';
import { deletesOfLayout } from '../mcp/layout-deletes.js';
import { READ_STRUCTURE } from '../mcp/structure.js';
import { CREATE_WHITEBOARD, READ_WHITEBOARD, findDashboard, findWhiteboard, readCreateWhiteboard } from '../mcp/whiteboards.js';
import type { ChangeRead, ChangeShown, CockpitTools } from './changes.js';
import { cardLines, dashboardLines, newWhiteboardLine, panelLines, whiteboardLines, workspaceLines, type CardList } from './layout-words.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/**
 * What the card says of a list refused at Yes, before the tool's own reason. The
 * first list of an answer was checked against Cockpit before the card, so its
 * refusal is of what changed since; a later one may name what the lists before it
 * make, so it could only be checked once they were made.
 */
export function refusedAtYes(early: boolean, refusal: string): string {
  return `${early ? 'None of this was made: Cockpit could check it only once the lists above it were made.' : 'Something changed after the card was shown, so none of this was made.'} ${refusal}`;
}

/** What the card says of a list left out because an earlier one of the same card was not made. */
export const EARLIER_NOT_MADE = 'An earlier list on this card was not made, so this one was not made either.';

/** What Claude is told, and the chat says, of a list after one refused before any card: it may have been written to follow it. */
export const EARLIER_REFUSED = 'Not made: an earlier list of changes in this answer was refused, and this one may follow it. Ask for this one again once the earlier one can be made.';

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

/**
 * What Save would say first of each change to a Panel's stages that clears Items' stages, by change (0-based):
 * the app's own words ("A change that would clear an Item's stage says so first", docs/product/dashboards.md),
 * read from the Workspace as it is now. A stage taken out of a Panel's own list is kept, marked deleted, and clears none.
 */
async function stagesCleared(account: Account, steps: readonly PanelStep[]): Promise<(string | null)[]> {
  const said: (string | null)[] = [];
  const read = new Map<string, Promise<AccountSnapshot>>();
  for (const { change, command } of steps) {
    if (command.name !== 'set_panel_stages') continue;
    const { workspaceId, panelId, stages } = command.payload as { workspaceId: string; panelId: string; stages: { use: 'none' } | { use: 'own'; listId: string } | { use: 'same'; panelId: string } };
    if (!read.has(workspaceId)) read.set(workspaceId, account.snapshot(workspaceId));
    const held = await read.get(workspaceId)!;
    const panel = held.panels.find((one) => one.id === panelId);
    if (!panel) continue;
    const stageListId = stages.use === 'none' ? null : stages.use === 'own' ? stages.listId : (held.panels.find((one) => one.id === stages.panelId)?.stageListId ?? null);
    const losses = stageLosses({
      itemIds: held.filings.filter((filing) => filing.panelId === panelId).map((filing) => filing.itemId),
      items: held.items,
      filings: held.filings,
      panels: held.panels,
      stageLists: held.stageLists,
      children: (held as { children?: { parentId: string; childId: string }[] }).children ?? [],
      change: { kind: 'panel-stages', panelId, stageListId },
    });
    said[change - 1] = stageLossLine(losses, { kind: 'panel-stages', panel: panel.name });
  }
  return said;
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
      // Planned even where it is checked only at Yes, so a change to an existing Panel's stages says what it clears.
      const plan = planPanels(read.changes, await account.panelCatalogueWithStages(), planned());
      if (!early && !plan.ok) return plan;
      return { ok: true, title: 'Panels', lines: panelLines(read.changes, plan.ok ? await stagesCleared(account, plan.plan.steps) : []) };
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
      // A whiteboard named by its id is not shown by it.
      return { ok: true, title: UUID.test(read.whiteboard) ? 'Whiteboard' : `Whiteboard “${read.whiteboard}”`, lines: whiteboardLines(read.changes, titles) };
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
 * `early` is whether an earlier list of the same answer comes before it, which
 * may make or rename what this one names: Cockpit then checks it when Yes is
 * pressed and not before.
 */
export async function readLayout(account: Account, name: string, input: unknown, early: boolean): Promise<ChangeRead> {
  const deleting = deletesOfLayout(name, input);
  if (deleting) return { ok: false, refusal: deleting.told, why: deleting.shown };
  const read = await readList(account, name, input, early);
  if (!read.ok) return read;
  const shown: ChangeShown = { what: 'layout', itemId: null, workspaceId: null, title: read.title, fields: [], lines: read.lines, why: null };
  return { ok: true, asked: { kind: 'layout', early }, shown, before: null };
}

/** A list as the card's words read it: the changes of the tools that set up Workspaces, Dashboards and Panels, or the lines already written. */
function cardListOf(name: string, input: unknown, lines: readonly string[]): CardList {
  const read = name === EDIT_WORKSPACES ? readWorkspaces(input) : name === EDIT_DASHBOARDS ? readDashboards(input) : name === EDIT_PANELS ? readPanels(input) : null;
  if (!read?.ok) return { tool: 'other', lines };
  if (name === EDIT_WORKSPACES) return { tool: 'workspaces', changes: (read as Extract<ReturnType<typeof readWorkspaces>, { ok: true }>).changes };
  if (name === EDIT_DASHBOARDS) return { tool: 'dashboards', changes: (read as Extract<ReturnType<typeof readDashboards>, { ok: true }>).changes };
  return { tool: 'panels', changes: (read as Extract<ReturnType<typeof readPanels>, { ok: true }>).changes, lines };
}

/**
 * The lists of one card in the words of the whole card (`cardLines`): each list's
 * lines, in the order given, where a list after one that makes a Workspace or
 * Dashboard says what that new thing ends up holding.
 */
export function wordsOfCard(lists: readonly { name: string; input: unknown; lines: readonly string[] }[]): string[][] {
  return cardLines(lists.map(({ name, input, lines }) => cardListOf(name, input, lines)));
}

/** One lookup of how the layout is arranged, answered by the tool `/mcp` has for it. */
export async function readStructureFor(tools: CockpitTools, name: string, input: unknown): Promise<{ text: string; failed: boolean }> {
  const said = await tools.call(name, input);
  return 'refusal' in said ? { text: said.refusal, failed: true } : { text: said.reply, failed: false };
}
