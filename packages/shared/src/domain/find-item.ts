import type { WorkspaceSnapshot } from '../api/snapshot.js';
import { itemIdsWithRun } from './dashboard-filter.js';
import { filingsThatFile, itemsInTheInbox, stillOpen } from './filing.js';
import { panelAndFilterIdsByItem } from './filters.js';
import type { Day } from './filters.js';
import { itemLabel } from './item.js';
import type { Item } from './item.js';
import { parentIdsOf } from './item-children.js';
import { panelGathers } from './panel.js';

/**
 * Find item, the column's second mode ("Find an open Item with F and Shift+F,
 * and land on its row", issue 828; "Go to panel and Find item: a Panel or Item on
 * another Dashboard is missed unless Workspace scope is picked first…", issue 2257): the open Items of this
 * Workspace that match what is typed, this Dashboard's and the Inbox's first,
 * each with where it is.
 *
 * **Matching is over a snapshot**, and **each Item's search text is derived
 * once per snapshot**, not per keystroke: the browser's `useFindIndex`
 * (`apps/web/src/itemFind.ts`) builds the index when the snapshot is replaced -
 * a revalidation, an edit made elsewhere - and holds it only in memory, never
 * with the snapshot. A keystroke then only scans the lowercased text.
 */

/** At most this many rows are drawn, the rest being counted. */
export const FIND_LIMIT = 50;

/** Where an Item is: a Panel it is filed on, or a Filter panel that gathers it, with the Dashboard it is on. */
export type FoundPlace = { dashboardId: string; dashboardName: string; panelId: string; panelName: string };

/** One open Item with its search text and where it is, most recently changed first in the index. */
export type FindEntry = {
  item: Item;
  /** Title, description, next action and sender, lowercased, one line apart. */
  text: string;
  /** The Panels it is filed on, on the Dashboards in tab order; none for an Item in the Inbox. */
  places: readonly FoundPlace[];
  /**
   * The Filter panels that gather it, on the Dashboards in tab order and each
   * Dashboard's Panels in their order. Only the first group reads these: the
   * second names where an Item is filed.
   */
  gatheredOn: readonly FoundPlace[];
};

export type FindIndex = readonly FindEntry[];

/** One row of the result. */
export type FoundItem = {
  itemId: string;
  /** What the row is called: the Item's label, its next action or its title. */
  title: string;
  /** Where the Item is, as the row says it: its Panel (+n for more) on this Dashboard, "Dashboard ▸ Panel" (+n) on another, or *Inbox*. */
  where: string;
  /** The Panel the screen goes to, or null for the Inbox. */
  panel: FoundPlace | null;
  /** Whether it is in the first group: on this Dashboard (filed or gathered) or in the Inbox. */
  here: boolean;
};

/**
 * What is typed, as it is looked for in `searchTextOf`'s text: trimmed and
 * lowercased. The one place that is said, for the screen's Find and for the
 * Worker's `find_items`.
 */
export function needleOf(typed: string): string {
  return typed.trim().toLowerCase();
}

/** The text a search runs over: what a person would type to find the Item. */
export function searchTextOf(item: Pick<Item, 'title' | 'description' | 'nextAction' | 'sender'>): string {
  return [item.title, item.description ?? '', item.nextAction ?? '', item.sender ?? ''].join('\n').toLowerCase();
}

/**
 * Every open Item of the Workspace with its search text and places, most
 * recently changed first. **Find never lists a finished Item**: it is on no
 * Dashboard, and *All items* is where one is found ("Fetch a Workspace's
 * finished Items the first time All items opens", issue 1434). **An Item with a card on a whiteboard is on it** (issue 2281),
 * and **an Item filed on a Filter panel only is in the
 * Inbox**, as the Inbox itself and *All items* read it (`filingsThatFile`).
 * **What a Filter panel gathers is read the way the board draws it**
 * (`panelAndFilterIdsByItem`, ignoring the Dashboard's own filter, which landing
 * clears), so the index follows `today` and the open runs as well as the snapshot.
 */
export function indexForFind(snapshot: WorkspaceSnapshot, today: Day): FindIndex {
  const panels = snapshot.panels;
  const cards = snapshot.whiteboards?.cards ?? [];
  const filings = filingsThatFile(snapshot.filings, panels, cards);
  const dashboardOrder = new Map(snapshot.dashboards.map((dashboard, at) => [dashboard.id, at]));
  const dashboardNames = new Map(snapshot.dashboards.map((dashboard) => [dashboard.id, dashboard.name]));
  const panelsById = new Map(panels.map((panel) => [panel.id, panel]));
  // The Panels each Item is filed on, then the Filter panels gathering it, as the rows' "also in" reads them.
  const heldBy = panelAndFilterIdsByItem(
    snapshot.items,
    snapshot.filings,
    panels,
    snapshot.dashboards,
    itemIdsWithRun(snapshot.agentRuns),
    today,
    cards,
  );
  const placesOf = new Map<string, FoundPlace[]>();
  const gatheredOf = new Map<string, FoundPlace[]>();
  for (const [itemId, panelIds] of heldBy) {
    for (const panelId of panelIds) {
      const panel = panelsById.get(panelId);
      const dashboardName = panel && dashboardNames.get(panel.dashboardId);
      if (!panel || dashboardName === undefined) continue;
      const into = panelGathers(panel) ? gatheredOf : placesOf;
      const list = into.get(itemId) ?? [];
      list.push({ dashboardId: panel.dashboardId, dashboardName, panelId: panel.id, panelName: panel.name });
      into.set(itemId, list);
    }
  }
  const children = snapshot.children ?? [];
  const inbox = new Set(itemsInTheInbox(snapshot.items, filings, children).map((item) => item.id));
  const open = new Set(snapshot.items.filter(stillOpen).map((item) => item.id));
  /**
   * Where an Item is drawn: its own places, or else, held only by Items
   * ("Brainstorming: an Item can't hold other Items", issue 1825), wherever
   * an open parent of it is drawn, since its row is unfolded from that one's.
   */
  const shownAt = (itemId: string, seen: ReadonlySet<string>): { places: FoundPlace[]; gatheredOn: FoundPlace[]; inInbox: boolean } => {
    const own = { places: placesOf.get(itemId) ?? [], gatheredOn: gatheredOf.get(itemId) ?? [], inInbox: inbox.has(itemId) };
    if (own.places.length > 0 || own.gatheredOn.length > 0 || own.inInbox) return own;
    const under = new Set([...seen, itemId]);
    for (const parentId of parentIdsOf(children, itemId)) {
      if (!open.has(parentId) || under.has(parentId)) continue;
      const parent = shownAt(parentId, under);
      own.places = [...own.places, ...parent.places.filter((place) => !own.places.some((one) => one.panelId === place.panelId))];
      own.gatheredOn = [...own.gatheredOn, ...parent.gatheredOn.filter((place) => !own.gatheredOn.some((one) => one.panelId === place.panelId))];
      own.inInbox ||= parent.inInbox;
    }
    return own;
  };
  const entries: FindEntry[] = [];
  for (const item of snapshot.items) {
    if (!stillOpen(item)) continue;
    const byDashboard = (a: FoundPlace, b: FoundPlace) =>
      (dashboardOrder.get(a.dashboardId) ?? 0) - (dashboardOrder.get(b.dashboardId) ?? 0);
    const shown = shownAt(item.id, new Set());
    const places = shown.places.toSorted(byDashboard);
    const gatheredOn = shown.gatheredOn.toSorted(byDashboard);
    // Filed, but on nothing the snapshot names: on no screen at all, so not offered.
    if (places.length === 0 && gatheredOn.length === 0 && !shown.inInbox) continue;
    entries.push({ item, text: searchTextOf(item), places, gatheredOn });
  }
  return entries.toSorted((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt));
}

/**
 * The open Items of this Workspace matching what is typed, in two groups, and
 * how many more there are past the limit. Nothing typed matches nothing.
 * **The first group is this Dashboard's**: filed on a Panel of `dashboardId` or
 * gathered by a Filter panel of it, and the Inbox's, which sits beside the
 * Dashboard; **the second is the rest**. Each is most recently changed first,
 * and the rows hold the first group then the second. An Item in both is one row,
 * in the first, naming its Panel here (the Panels it is filed on here, then the
 * Filter panels here), with the places it is elsewhere counted in +n. **The limit
 * fills the first group first.**
 */
export function findItems(
  index: FindIndex,
  query: string,
  dashboardId: string,
  limit = FIND_LIMIT,
): { rows: FoundItem[]; more: number } {
  const needle = needleOf(query);
  if (needle === '') return { rows: [], more: 0 };
  const here: FoundItem[] = [];
  const elsewhere: FoundItem[] = [];
  for (const entry of index) {
    if (!entry.text.includes(needle)) continue;
    const filedHere = entry.places.filter((place) => place.dashboardId === dashboardId);
    const gatheredHere = entry.gatheredOn.filter((place) => place.dashboardId === dashboardId);
    const elsewherePlaces = entry.places.filter((place) => place.dashboardId !== dashboardId);
    // An Item filed on no Panel (nowhere, or only on a Filter panel) is the Inbox's, which is beside every Dashboard.
    const onThisDashboard = filedHere.length + gatheredHere.length > 0 || entry.places.length === 0;
    const places = onThisDashboard ? [...filedHere, ...gatheredHere, ...elsewherePlaces] : elsewherePlaces;
    const first = places[0] ?? null;
    const more = places.length > 1 ? ` +${places.length - 1}` : '';
    const where =
      first === null ? 'Inbox' : onThisDashboard ? `${first.panelName}${more}` : `${first.dashboardName} ▸ ${first.panelName}${more}`;
    (onThisDashboard ? here : elsewhere).push({ itemId: entry.item.id, title: itemLabel(entry.item), where, panel: first, here: onThisDashboard });
  }
  const rows = [...here.slice(0, limit), ...elsewhere.slice(0, Math.max(limit - here.length, 0))];
  return { rows, more: here.length + elsewhere.length - rows.length };
}
