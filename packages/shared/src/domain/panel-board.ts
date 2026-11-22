import type { ChildRow } from './item-children.js';
import { childrenOf } from './held-places.js';
import type { Item } from './item.js';
import { itemStatus } from './item.js';
import type { Panel } from './panel.js';
import type { StageList } from './stages.js';
import type { StatusPick } from './status-steps.js';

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
 * **Only top-level Items are cards.** An Item held by another Item that is also
 * a card here is drawn inside that card, never as a card of its own, and so is
 * never in Unsupported; an Item held only by Items this board does not show is
 * the top of what the board shows, and is a card.
 */

/** How long a finished Item stays in Done: the last day, which is what the Workspace's read carries. */
export const DONE_COLUMN_MS = 24 * 60 * 60 * 1000;

export type BoardColumnKind = 'to_do' | 'stage' | 'in_progress' | 'done' | 'unsupported';

/** One card: an Item, what it has where it is in Unsupported, and the open Items it holds. */
export interface BoardCard {
  item: Item;
  /** What an Item in Unsupported has instead of a column (*In progress, no stage*), and null in every other column. */
  has: string | null;
  /** The open Items it holds, drawn inside it. */
  children: Item[];
}

export interface BoardColumn {
  /** Stable across redraws: `to_do`, the stage's id, `in_progress`, `done` or `unsupported`. */
  key: string;
  kind: BoardColumnKind;
  name: string;
  /** The stage it is, for a stage's column. */
  stageId?: string;
  cards: BoardCard[];
}

export interface BoardInput {
  panel: Pick<Panel, 'id' | 'stageListId'>;
  /** The Workspace's live Panels, which name the Panel whose stage an Item is in when it is not this one's. */
  panels: readonly Pick<Panel, 'id' | 'name' | 'stageListId'>[];
  stageLists: readonly StageList[] | undefined;
  /** What the Panel shows that is open, in the order it holds or sorts them. */
  rows: readonly Item[];
  /** What was finished that the Panel would show, newest first, of which the last day goes in Done. */
  finished: readonly Item[];
  /** Every Item the Workspace's read holds, which the cards' children come from. */
  items: readonly Item[];
  children: readonly ChildRow[];
  now: number;
}

/** The columns of a board, in order, Unsupported only while it holds a card. */
export function boardColumns(input: BoardInput): BoardColumn[] {
  const { panel, panels, stageLists, rows, finished, items, children, now } = input;
  const list = panel.stageListId ? stageLists?.find((one) => one.id === panel.stageListId) : undefined;
  const stages = (list?.stages ?? []).filter((stage) => !stage.deleted);
  const hasStages = stages.length > 0;

  /** What the Items held by any of `parents` are: inside those Items' cards. */
  const heldBy = (parents: ReadonlySet<string>) =>
    new Set(children.filter((row) => parents.has(row.parentId) && row.parentId !== row.childId).map((row) => row.childId));
  const underRows = heldBy(new Set(rows.map((item) => item.id)));
  // Done's own cards - the last day's, and not inside a card - hold their open children too, so one is not also a card.
  const doneCards = finished.filter(
    (item) => !underRows.has(item.id) && item.completedAt !== null && now - Date.parse(item.completedAt) <= DONE_COLUMN_MS,
  );
  const insideACard = heldBy(new Set([...rows, ...doneCards].map((item) => item.id)));
  const cardOf = (item: Item, has: string | null = null): BoardCard => ({
    item,
    has,
    children: childrenOf(children, items, item.id).filter((child) => child.completedAt === null),
  });

  const columns: BoardColumn[] = [
    { key: 'to_do', kind: 'to_do', name: 'To do', cards: [] },
    ...(hasStages
      ? stages.map((stage): BoardColumn => ({ key: stage.id, kind: 'stage', name: stage.name, stageId: stage.id, cards: [] }))
      : [{ key: 'in_progress', kind: 'in_progress', name: 'In progress', cards: [] } satisfies BoardColumn]),
    { key: 'done', kind: 'done', name: 'Done', cards: [] },
  ];
  const unsupported: BoardColumn = { key: 'unsupported', kind: 'unsupported', name: 'Unsupported', cards: [] };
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
  for (const item of doneCards) {
    if (!insideACard.has(item.id)) column('done').cards.push(cardOf(item));
  }
  return unsupported.cards.length > 0 ? [...columns, unsupported] : columns;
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
 * In progress starts it with no stage, To do and Done are those. Unsupported is
 * no place to drop, so none.
 */
export function pickForColumn(column: Pick<BoardColumn, 'kind' | 'stageId'>): StatusPick | null {
  switch (column.kind) {
    case 'to_do':
      return 'to_do';
    case 'stage':
      return column.stageId ?? null;
    case 'in_progress':
      return 'in_progress';
    case 'done':
      return 'done';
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
