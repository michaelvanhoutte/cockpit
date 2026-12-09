import { panelPlace, panelGathers, panelIsAWhiteboard, panelTakesItems } from './panel.js';
import type { Filing, Panel } from './panel.js';
import type { Dashboard, Item } from './item.js';
import type { ChildRow } from './item-children.js';
import type { BoardCard } from './board.js';

/**
 * What a panel holds and what the Inbox holds, derived from one Workspace's
 * snapshot ("Panels hold the items filed into them, and the Inbox holds the
 * rest", issue 36): pure rules the browser and the Worker answer by alike.
 *
 * **The Inbox is the absence of a filing**, not a panel with rows of its own,
 * which is what makes filing an item the thing that takes it out of the Inbox.
 * **A live card on a whiteboard Panel is a filing too** ("Whiteboard Panels:
 * placing an Item on one files nothing…", issue 2281): no row is written for it,
 * so `filingsThatFile` reads the cards the snapshot carries as filings.
 */

/**
 * Whether an item is still yours to deal with, which is the whole of what an
 * item can be besides finished with ("An item is either yours to deal with or
 * finished with", issue 154).
 *
 * Dismissed items never reach the client at all - the snapshot leaves them out
 * server-side - and the last day's finished ones do, so this is what keeps a
 * completed item off the panel it was filed on as well as out of the Inbox. One
 * predicate for both lists, because "gone from the Inbox but still on a panel"
 * is a distinction nobody asked for.
 *
 * **They arrive so that undoing has something to put back.** A finished item
 * has to be in the copy the browser holds for the bar offering to undo it to
 * work without a round trip, which is why the snapshot keeps one for a day
 * ("Open a Workspace without its finished Items", issue 1435).
 */
export function stillOpen(item: Item): boolean {
  return item.completedAt === null;
}

/**
 * Everything still to deal with that has no parent - the Inbox ("Brainstorming:
 * a Panel is an Item nobody can open", issue 1846): filed on no live Panel and
 * inside no open Item, since no list draws a finished one ("An open Item inside
 * only a finished Item shows in no list", issue 1852). A Panel holds what is
 * filed on it and is never an Item.
 *
 * The snapshot leaves out the filings of deleted panels, the cards of deleted
 * whiteboards and the rows of a dismissed parent, so an item whose only parent has gone is back here without
 * anything on this side knowing that a parent was ever deleted.
 */
export function itemsInTheInbox(
  items: readonly Item[],
  filings: readonly Filing[],
  children: readonly ChildRow[] = [],
): Item[] {
  const held = withAParent(items, filings, children);
  return items.filter((item) => stillOpen(item) && !held.has(item.id));
}

/**
 * Every Item id with a parent: a Panel it is filed on, or an open Item holding
 * it. An Item holding it counts only where it is open among `items`: a parent
 * finished more than a day ago is in no read but still sends its row, and every
 * open parent is in the read.
 */
function withAParent(items: readonly Item[], filings: readonly Filing[], children: readonly ChildRow[]): Set<string> {
  const open = new Set(items.filter(stillOpen).map((item) => item.id));
  return new Set([...filings.map((filing) => filing.itemId), ...children.filter((row) => open.has(row.parentId)).map((row) => row.childId)]);
}

/**
 * The Items that would be in the Inbox once these cards are off their boards
 * ("Whiteboard Panels: placing an Item on one files nothing…", issue 2281): of
 * the Items the named cards are of, those with no other place. What the undo bar
 * says is back in the Inbox after a card is removed, read from the held copy.
 */
export function itemsLeftInTheInboxByTakingOff(
  held: {
    items: readonly Item[];
    filings: readonly Filing[];
    panels: readonly Panel[];
    children?: readonly ChildRow[] | undefined;
    whiteboards?: { cards: readonly BoardCard[] } | undefined;
  },
  cardIds: readonly string[],
): Item[] {
  const cards = held.whiteboards?.cards ?? [];
  const going = new Set(cardIds);
  const itemIds = new Set(cards.filter((card) => going.has(card.id)).map((card) => card.itemId));
  const left = cards.filter((card) => !going.has(card.id));
  return itemsInTheInbox(held.items, filingsThatFile(held.filings, held.panels, left), held.children ?? []).filter((item) => itemIds.has(item.id));
}

/**
 * Everything still to deal with that has a parent - the complement of
 * `itemsInTheInbox`, built the same direct way from the rows rather than by
 * inverting that function's own result, so a caller needing both sides of the
 * partition (`possibleDuplicatesOf`, issue 410) pays for one scan each rather
 * than one twice over.
 */
export function itemsThatAreFiled(
  items: readonly Item[],
  filings: readonly Filing[],
  children: readonly ChildRow[] = [],
): Item[] {
  const held = withAParent(items, filings, children);
  return items.filter((item) => stillOpen(item) && held.has(item.id));
}

/**
 * Which of two filings on one Panel comes first: the lower position, and on a
 * tie the lower Item id. **A tie is real**: an order sent without an Item
 * finished more than a day ago leaves its filing where it was, so once it is
 * reopened its position can equal another's ("Open a Workspace without its
 * finished Items", issue 1435). The id breaks it the way the store's own order
 * does (`listFilingsInWorkspace`), so every device draws one order.
 */
export function byPlaceOnPanel(a: Filing, b: Filing): number {
  return a.position - b.position || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
}

/**
 * The items filed on one panel, in the order they were filed into.
 *
 * Driven from the filings rather than from the items, because the filings are
 * what carry the order. An id with no item behind it is skipped rather than
 * drawn as a gap: an item dismissed in another tab leaves the snapshot while
 * its filing is still on the panel, and a hole in a list is worse than one row
 * fewer.
 */
export function itemsOnPanel(
  items: readonly Item[],
  filings: readonly Filing[],
  panelId: string,
): Item[] {
  const byId = new Map(items.filter(stillOpen).map((item) => [item.id, item]));
  return filings
    .filter((filing) => filing.panelId === panelId)
    .slice()
    .sort(byPlaceOnPanel)
    .map((filing) => byId.get(filing.itemId))
    .filter((item): item is Item => item !== undefined);
}

/**
 * The filings that file: every one onto a panel that takes items filed onto it.
 *
 * **A filing onto a Filter is no filing at all** ("Add a Filter panel that shows
 * every filed item due in a window", issue 463). Nothing offers one and the
 * server refuses one, so the only way to make one is against a release that
 * predates Filters - which reads a Filter as an empty panel of items and
 * accepts it. Counting it would take the item out of the Inbox and hand it to a
 * panel that draws what it gathers rather than what is filed on it, leaving the
 * item on no screen at all.
 *
 * **The workspace's panels, never one dashboard's**, which is what the
 * parameter is named for: a filing names a Panel and says nothing about which
 * dashboard is on screen, so a caller passing the panels it happens to be
 * drawing recognises only the Filters that share a dashboard with them - and
 * the Inbox, which always reads workspace-wide, then disagrees with it about
 * the same Item. The board did exactly that until the review on issue 463.
 *
 * A filing whose panel the snapshot does not carry still files, which is the
 * behaviour that was already there: the Inbox is the absence of a filing, and a
 * missing panel is not a reason to decide the filing never happened. That is
 * why the rule above cannot be enforced here - a short list and a stale one
 * look the same.
 *
 * **The list itself where there is no Filter to leave out**, rather than a copy
 * of it: every workspace that has never made one is every workspace today, and
 * half a dozen call sites ask this on each render.
 */
export function filingsThatFile(
  filings: readonly Filing[],
  panelsInWorkspace: readonly Panel[],
  cards: readonly Pick<BoardCard, 'panelId' | 'itemId'>[] = [],
): readonly Filing[] {
  const gathering = new Set(panelsInWorkspace.filter(panelGathers).map((panel) => panel.id));
  const kept = gathering.size === 0 ? filings : filings.filter((filing) => !gathering.has(filing.panelId));
  const placed = cardFilings(cards, panelsInWorkspace);
  return placed.length === 0 ? kept : [...kept, ...placed];
}

/**
 * The cards that file, as filings: each live card on a whiteboard Panel the
 * snapshot carries, which is how every reader of "is it filed" and "which Panels"
 * counts a card without keeping a copy of the rule (issue 2281). A card has no
 * place in a list, so its position is 0. One whose Panel the snapshot does not
 * carry is a deleted whiteboard's and files nothing, as the store joins the
 * Panel and its Dashboard live.
 */
export function cardFilings(cards: readonly Pick<BoardCard, 'panelId' | 'itemId'>[], panelsInWorkspace: readonly Panel[]): Filing[] {
  if (cards.length === 0) return [];
  const boards = new Set(panelsInWorkspace.filter(panelIsAWhiteboard).map((panel) => panel.id));
  return cards.filter((card) => boards.has(card.panelId)).map((card) => ({ panelId: card.panelId, itemId: card.itemId, position: 0 }));
}

/**
 * Where an item is filed, as "Dashboard ▸ Panel" for each Panel that takes
 * items and each whiteboard it has a card on (when `filings` carries the cards,
 * `filingsThatFile`), or none to name.
 *
 * A filing onto a Filter is no filing (`filingsThatFile`), and one whose Panel
 * the snapshot no longer carries is a deleted Panel's: both leave the item in
 * the Inbox, which is what reopening it will do.
 */
export function placesFiledOn(
  item: Item,
  filings: readonly Filing[],
  panels: readonly Panel[],
  dashboards: readonly Dashboard[],
): string[] {
  const held = new Set(filings.filter((filing) => filing.itemId === item.id).map((f) => f.panelId));
  return panels
    .filter((panel) => held.has(panel.id) && (panelTakesItems(panel) || panelIsAWhiteboard(panel)))
    .map((panel) => {
      const dashboard = dashboards.find((candidate) => candidate.id === panel.dashboardId);
      return dashboard ? panelPlace(dashboard.name, panel.name) : panel.name;
    });
}

/**
 * Where an item is filed, joined with a comma, or *Inbox* for an item filed
 * nowhere. *All items* says `whereItSits` (held-places.ts), which also names
 * the Items holding one.
 */
export function whereItIs(
  item: Item,
  filings: readonly Filing[],
  panels: readonly Panel[],
  dashboards: readonly Dashboard[],
): string {
  const places = placesFiledOn(item, filings, panels, dashboards);
  return places.length > 0 ? places.join(', ') : 'Inbox';
}
