import type { ChildRow } from './item-children.js';
import { childrenOf } from './held-places.js';
import type { Item } from './item.js';
import { itemStatus } from './item.js';
import type { Panel } from './panel.js';
import { panelGathers } from './panel.js';
import type { StageList } from './stages.js';
import { endingPick, type StatusPick } from './status-steps.js';
import { endingNamed } from './stage-choices.js';

/**
 * A Panel drawn as a board ("Board view: a Panel can only be a list", issue
 * 1896): a column per step, grouped on the device from the Items the Workspace's
 * read already holds, so a board asks for nothing of its own.
 *
 * **Each card is in exactly one column**, by its status, its stage and this
 * Panel's list: To do, then the Panel's stages in order (one In progress column
 * where it has none), then Done, which holds what was finished in the last day,
 * then **Unsupported** at the right, only while it holds a card - an Item in a
 * stage this Panel's list does not have, In progress with no stage, or in a
 * deleted stage - each card saying what it has.
 *
 * **A Panel whose list has endings has one Closed column in Done's place**
 * ("Endings: the board's Done column forgets closings after a day", issue
 * 1958): a row for *Done* (closed with no ending) and one per ending, each with
 * the count of everything closed that way - the last day's Items the read holds
 * and the count the Workspace's read carries for the rest (`closedColumn`). A
 * Filter panel's, or one narrowed by the Dashboard's filter, holds only the
 * last day's, as *Closed today*, since the store cannot page what conditions on
 * the device pick.
 *
 * **Only top-level Items are cards.** An Item held by another Item that is also
 * a card here is drawn inside that card, never as a card of its own, and so is
 * never in Unsupported; an Item held only by Items this board does not show is
 * the top of what the board shows, and is a card.
 */

/** How long a finished Item stays in Done: the last day, which is what the Workspace's read carries. */
export const DONE_COLUMN_MS = 24 * 60 * 60 * 1000;

export type BoardColumnKind = 'to_do' | 'stage' | 'in_progress' | 'done' | 'closed' | 'ending' | 'unsupported';

/** One card: an Item, what it has where it is in Unsupported, and the open Items it holds. */
export interface BoardCard {
  item: Item;
  /** What an Item in Unsupported has instead of a column (*In progress, no stage*), and null in every other column. */
  has: string | null;
  /** The open Items it holds, drawn inside it. */
  children: Item[];
}

export interface BoardColumn {
  /** Stable across redraws: `to_do`, the stage's id, `in_progress`, `done`, `closed`, a closed row's `ending:<id>` or `unsupported`. */
  key: string;
  kind: BoardColumnKind;
  name: string;
  /** The stage it is, for a stage's column. */
  stageId?: string;
  /** The ending it is, for an ending's row. */
  endingId?: string;
  cards: BoardCard[];
  /** How many Items it holds, which is more than `cards` where history is not held (a Closed row), and the rows' together for Closed. */
  count: number;
  /** The Closed column's rows: *Done*, then each ending. Absent from every other column. */
  rows?: BoardColumn[];
  /** The Closed column holds only the last day's, and says so (*Closed today*). */
  today?: boolean;
}

/**
 * What the Closed column is drawn from ("Endings: the board's Done column forgets closings after a day", issue 1958).
 * Present only for a Panel whose list has live endings.
 */
export interface ClosedInput {
  /** What the tab holds that is closed and on the Panel: the Workspace's read's, and the pages of the rows opened, merged by Item. Any order. */
  items: readonly Item[];
  /** Which of `items` came with the Workspace's read, which `stored` leaves out; the rest came from pages and are counted in `stored`. */
  held: ReadonlySet<string>;
  /** What the Workspace's read counts of the Panel's older closings, by ending, null for none. */
  stored: readonly { endingId: string | null; count: number }[];
  /** Only the last day's: a Filter panel, or a Dashboard filter on. */
  today: boolean;
}

export interface BoardInput {
  /** A Filter panel (its `kind`) has no stages of its own, whatever list it still names: it draws To do, In progress and Done. */
  panel: Pick<Panel, 'id' | 'stageListId'> & Partial<Pick<Panel, 'kind'>>;
  /** The Workspace's live Panels, which name the Panel whose stage an Item is in when it is not this one's. */
  panels: readonly Pick<Panel, 'id' | 'name' | 'stageListId'>[];
  stageLists: readonly StageList[] | undefined;
  /** What the Panel shows that is open, in the order it holds or sorts them. */
  rows: readonly Item[];
  /** Where the Panel has endings, what its Closed column is drawn from; absent for Done's own column. */
  closed?: ClosedInput | undefined;
  /** What was finished that the Panel would show, newest first, of which the last day goes in Done. */
  finished: readonly Item[];
  /** Every Item the Workspace's read holds, which the cards' children come from. */
  items: readonly Item[];
  children: readonly ChildRow[];
  now: number;
}

/** The columns of a board, in order, Unsupported only while it holds a card. */
export function boardColumns(input: BoardInput): BoardColumn[] {
  const { panel, panels, stageLists, rows, finished, items, children, now, closed } = input;
  const list = panel.stageListId && !(panel.kind !== undefined && panelGathers({ kind: panel.kind })) ? stageLists?.find((one) => one.id === panel.stageListId) : undefined;
  const stages = (list?.stages ?? []).filter((stage) => !stage.deleted);
  const hasStages = stages.length > 0;

  /** What the Items held by any of `parents` are: inside those Items' cards. */
  const heldBy = (parents: ReadonlySet<string>) =>
    new Set(children.filter((row) => parents.has(row.parentId) && row.parentId !== row.childId).map((row) => row.childId));
  const underRows = heldBy(new Set(rows.map((item) => item.id)));
  // Done's own cards - the last day's, and not inside a card - hold their open children too, so one is not also a card.
  const doneCards = closed
    ? // Every closing the read holds is a card of the Closed column, wherever it is held; the pages' are not what shuts a child out of a column.
      closed.items.filter((item) => closed.held.has(item.id))
    : finished.filter(
        (item) => !underRows.has(item.id) && item.completedAt !== null && now - Date.parse(item.completedAt) <= DONE_COLUMN_MS,
      );
  const insideACard = heldBy(new Set([...rows, ...doneCards].map((item) => item.id)));
  const cardOf = (item: Item, has: string | null = null): BoardCard => ({
    item,
    has,
    children: childrenOf(children, items, item.id).filter((child) => child.completedAt === null),
  });

  const columns: BoardColumn[] = [
    { key: 'to_do', kind: 'to_do', name: 'To do', cards: [], count: 0 },
    ...(hasStages
      ? stages.map((stage): BoardColumn => ({ key: stage.id, kind: 'stage', name: stage.name, stageId: stage.id, cards: [], count: 0 }))
      : [{ key: 'in_progress', kind: 'in_progress', name: 'In progress', cards: [], count: 0 } satisfies BoardColumn]),
    ...(closed ? [] : [{ key: 'done', kind: 'done', name: 'Done', cards: [], count: 0 } satisfies BoardColumn]),
  ];
  const unsupported: BoardColumn = { key: 'unsupported', kind: 'unsupported', name: 'Unsupported', cards: [], count: 0 };
  const column = (key: string) => columns.find((one) => one.key === key)!;

  for (const item of rows) {
    if (insideACard.has(item.id)) continue;
    const status = itemStatus(item);
    if (status === 'to_do') column('to_do').cards.push(cardOf(item));
    else if (status === 'in_progress') {
      if (!hasStages) column('in_progress').cards.push(cardOf(item));
      else if (item.stageId && stages.some((stage) => stage.id === item.stageId)) column(item.stageId).cards.push(cardOf(item));
      else unsupported.cards.push(cardOf(item, unsupportedSays(item.stageId, stageLists, panels)));
    }
  }
  if (closed) columns.push(closedColumn(closed, list, stageLists, cardOf));
  else {
    for (const item of doneCards) {
      if (!insideACard.has(item.id)) column('done').cards.push(cardOf(item));
    }
  }
  for (const one of columns) if (one.kind !== 'closed') one.count = one.cards.length;
  unsupported.count = unsupported.cards.length;
  return unsupported.cards.length > 0 ? [...columns, unsupported] : columns;
}

/** The two ways a row is told apart in the Closed column: by the ending it is, or by none for *Done*. */
const DONE_ROW = 'done';
const rowKeyOf = (endingId: string | null) => (endingId === null ? DONE_ROW : `ending:${endingId}`);

/** The key of the Closed column's row for an ending, null for *Done*. */
export const closedRowKey = rowKeyOf;

/**
 * The Closed column: a row for *Done* only while it holds Items closed plain, then one per live ending of the Panel's list, then one for any
 * other ending an Item here was closed with or the Workspace's read counts (a deleted one, one of another list), named
 * as a stage is and only while it holds something. Each row holds its cards newest closed first, the later id first
 * where two closed together, and counts every closing: the read's own count of the older ones and the Items held that
 * the count leaves out. A column of *today* counts what it holds.
 */
function closedColumn(
  closed: ClosedInput,
  list: StageList | undefined,
  lists: readonly StageList[] | undefined,
  cardOf: (item: Item) => BoardCard,
): BoardColumn {
  // As `liveEndings` reads them, which this does not import: the app's first paint carries none of `stages.ts`.
  const live = (list?.endings ?? []).filter((ending) => !ending.deleted);
  const liveIds = new Set(live.map((ending) => ending.id));
  const storedOf = (endingId: string | null) =>
    closed.today ? 0 : closed.stored.filter((row) => row.endingId === endingId).reduce((sum, row) => sum + row.count, 0);
  const closedItems = closed.items.filter((item) => item.completedAt !== null);
  const others = [
    ...new Set([
      ...closedItems.flatMap((item) => (item.endingId && !liveIds.has(item.endingId) ? [item.endingId] : [])),
      ...closed.stored.flatMap((row) => (!closed.today && row.endingId && !liveIds.has(row.endingId) ? [row.endingId] : [])),
    ]),
  ];
  const definitions: { endingId: string | null; name: string; always: boolean }[] = [
    // *Done* is a row only while something is closed plain: the endings are listed for a card to be dropped on, and a drop on the column itself closes plain.
    { endingId: null, name: 'Done', always: false },
    ...live.map((ending) => ({ endingId: ending.id, name: ending.name, always: true })),
    ...others.map((endingId) => ({ endingId, name: endingNamed(endingId, lists) ?? 'Other ending', always: false })),
  ];
  const rows: BoardColumn[] = [];
  for (const { endingId, name, always } of definitions) {
    const here = closedItems
      .filter((item) => (item.endingId ?? null) === endingId)
      .sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!) || (a.id < b.id ? 1 : -1));
    const count = storedOf(endingId) + (closed.today ? here.length : here.filter((item) => closed.held.has(item.id)).length);
    if (!always && count === 0 && here.length === 0) continue;
    rows.push({
      key: rowKeyOf(endingId),
      kind: endingId === null ? 'done' : 'ending',
      name,
      ...(endingId !== null && { endingId }),
      cards: here.map(cardOf),
      count,
    });
  }
  return {
    key: 'closed',
    kind: 'closed',
    name: closed.today ? 'Closed today' : 'Closed',
    cards: [],
    rows,
    count: rows.reduce((sum, row) => sum + row.count, 0),
    ...(closed.today && { today: true }),
  };
}

/**
 * What a card in Unsupported has: *In progress, no stage*, the stage and the
 * Panel whose list it belongs to (*Next up · This week*), or a stage deleted
 * from its list (*Interview (deleted)*).
 */
function unsupportedSays(
  stageId: string | null,
  lists: readonly StageList[] | undefined,
  panels: readonly Pick<Panel, 'name' | 'stageListId'>[],
): string {
  if (!stageId) return 'In progress, no stage';
  for (const list of lists ?? []) {
    const stage = list.stages.find((one) => one.id === stageId);
    if (!stage) continue;
    if (stage.deleted) return `${stage.name} (deleted)`;
    const owner = panels.find((panel) => panel.stageListId === list.id);
    return owner ? `${stage.name} · ${owner.name}` : stage.name;
  }
  return 'In progress, stage unknown';
}

/**
 * The pick a drop on a column makes, which `pickSteps` turns into commands -
 * the one path every entry point sends: a stage's column starts the Item at it,
 * In progress starts it with no stage, To do and Done are those, and an ending's
 * row is Done with that ending. Unsupported is no place to drop, so none.
 */
export function pickForColumn(column: Pick<BoardColumn, 'kind' | 'stageId' | 'endingId'>): StatusPick | null {
  switch (column.kind) {
    case 'to_do':
      return 'to_do';
    case 'stage':
      return column.stageId ?? null;
    case 'in_progress':
      return 'in_progress';
    case 'done':
    // Dropped on the Closed column itself, which names no ending: closed plain, as Done always was.
    case 'closed':
      return 'done';
    case 'ending':
      return column.endingId ? endingPick(column.endingId) : null;
    case 'unsupported':
      return null;
  }
}

/**
 * The Panel's whole order once a card has been dropped among a column's cards:
 * before the card now at `at` among them (counted without the dropped one), or
 * right after the last, in the order the Panel *holds* - which is wider than the
 * column, so the card is placed against its neighbour rather than by a count.
 * The same order is returned where the drop changes nothing.
 */
export function orderAfterColumnDrop(held: readonly string[], itemId: string, columnIds: readonly string[], at: number): string[] {
  const without = held.filter((id) => id !== itemId);
  const among = columnIds.filter((id) => id !== itemId);
  // Dropped where it already is among them, which changes nothing the column shows.
  if (among.length === 0 || columnIds.indexOf(itemId) === Math.min(at, among.length)) return [...held];
  const anchor = at < among.length ? among[at]! : among[among.length - 1]!;
  const place = without.indexOf(anchor);
  if (place === -1) return [...held];
  const index = at < among.length ? place : place + 1;
  return [...without.slice(0, index), itemId, ...without.slice(index)];
}
