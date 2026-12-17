import { panelAndFilterIdsByItem, stillOpen, type Day, type Item, type Panel } from '@cockpit/shared';
import { cursorFor, type ChangeCursor, type FoundItem } from './item-search.js';
import type { WorkspaceBoard } from './panel-search.js';

/**
 * The Items of one Dashboard, a page at a time, as the assistant looks them up
 * ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a
 * chat beside the Dashboard and get an answer about your Items", issue 2406).
 * The decision over rows already read; the store reads them.
 */

/** How many Items one page holds. */
export const DASHBOARD_ITEMS_PAGE = 100;

/** The most Items asked for by id at once. */
export const ITEMS_BY_ID_LIMIT = 20;

/** One Item of a Dashboard: its title and fields, and **never its description**, which is fetched by id. */
export type DashboardItem = Omit<FoundItem, 'description' | 'attachments' | 'places' | 'workspaceDecided'> & {
  /** The Panels of this Dashboard that show it, Filter panels included. */
  panels: string[];
  /** Whether there is a description to fetch. */
  described: boolean;
};

export type DashboardItemsAnswer =
  | { found: false; refusal: string }
  | {
      found: true;
      workspace: string;
      dashboard: string;
      /** How many open Items the Dashboard shows in all. */
      total: number;
      items: DashboardItem[];
      /** The cursor of the next page, or null where this is the last. */
      next: string | null;
    };

/**
 * The open Items one Dashboard shows, the most recently changed first: filed on
 * one of its Panels, with a card on one of its whiteboards, or gathered by one
 * of its Filter panels. The rule of which Panel shows what is the screen's own
 * (`panelAndFilterIdsByItem`).
 */
export function itemsOfDashboard(
  board: WorkspaceBoard,
  dashboardId: string,
  today: Day,
  after: ChangeCursor | null,
): { total: number; page: { item: Item; panels: string[] }[]; next: string | null } {
  const own = new Map<string, Panel>(board.panels.filter((panel) => panel.dashboardId === dashboardId).map((panel) => [panel.id, panel]));
  const heldBy = panelAndFilterIdsByItem(board.items, board.filings, board.panels, board.dashboards, board.withRun, today, board.cards ?? []);
  const shown = board.items
    .filter(stillOpen)
    .map((item) => ({ item, panels: [...own.values()].filter((panel) => heldBy.get(item.id)?.has(panel.id)).map((panel) => panel.name) }))
    .filter(({ panels }) => panels.length > 0)
    .toSorted((one, other) => newestFirst(one.item, other.item));
  const left = shown.filter(({ item }) => !after || newestFirst(item, { updatedAt: after.changedAt, id: after.id }) > 0);
  const page = left.slice(0, DASHBOARD_ITEMS_PAGE);
  const last = page.at(-1);
  return { total: shown.length, page, next: left.length > page.length && last ? cursorFor(last.item) : null };
}

type Changed = Pick<Item, 'updatedAt' | 'id'>;

/** By the latest change, and by id where two changed at the same moment, so no two tie and a page has one end. */
function newestFirst(one: Changed, other: Changed): number {
  if (one.updatedAt !== other.updatedAt) return one.updatedAt < other.updatedAt ? 1 : -1;
  if (one.id === other.id) return 0;
  return one.id < other.id ? 1 : -1;
}
