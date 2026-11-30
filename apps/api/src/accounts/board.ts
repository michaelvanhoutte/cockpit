import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { itemLabel, type CommandPayload } from '@cockpit/shared';
import { whereTheCardsAre, type BoardBox, type BoardCard, type ItemOnWhiteboards, type Swatch, type Whiteboards } from '@cockpit/shared/board';
import type { AccountDb } from './client.js';
import { boardBoxes, boardCards, commands, dashboards, panels } from './schema.js';
import { getItem, withNoLiveParent, type ItemsOfTheRead } from './repo.js';
import { LineNotFoundError, LinkNotFoundError, lineFacts, linkFacts, listLinksKindsAndLines, removeLinksAndLines, restoreLinksAndLines } from './links.js';
import { ItemNotFoundError } from './command-service.js';
import {
  WhiteboardMovedError,
  isALiveWhiteboardOf,
  isLiveWhiteboard,
  isTheWorkspaces,
  liveWhiteboardsOf,
  panelWithItsDashboard,
  whiteboardTheChangeNames,
} from './whiteboard-panels.js';
import { inBatchesOf } from '../domain/statements.js';
import { boxesParentsFirst, decideRemoval, decideRestore, type BoardThing, type NamedThing } from '../domain/board-removal.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;

/**
 * A whiteboard ("Brainstorming: give every Dashboard a whiteboard of its own",
 * issue 1829), which is a Panel of its own kind ("Whiteboard Panels: the
 * whiteboard is a pane every Dashboard carries…", issue 1917): its boxes and
 * cards, each belonging to the Panel, what the Workspace's read
 * carries of them, and the rule every change that moves an Item keeps - **an
 * Item in the Inbox is never on a whiteboard**. A card is placed only for an
 * Item with a live parent (filed on a live Panel, or inside a live Item: the
 * Inbox rule, `withNoLiveParent`), and a change that takes that away either
 * takes the Item's cards off in its own transaction or is refused naming them.
 * Dismissing an Item takes its cards off; bringing it back puts them back. An
 * Item whose only parents are finished is in the Inbox but keeps its cards, and
 * the board treats it as placed (`finishedParentHolds`).
 */

/** A box this account does not have on a live whiteboard, or one already deleted. A 404, as a missing Item is. */
export class BoxNotFoundError extends Error {
  constructor(boxId: string) {
    super(`box ${boxId} not found`);
    this.name = 'BoxNotFoundError';
  }
}

/** A card that is not on a live whiteboard of this Workspace. A 404. */
export class CardNotFoundError extends Error {
  constructor(cardId: string) {
    super(`card ${cardId} not found`);
    this.name = 'CardNotFoundError';
  }
}

/** An Item in the Inbox dragged onto a board. A 400: the Item is there, and has to be given a place first. */
export class NotPlaceableError extends Error {
  /** @param finished a finished Item with no parent, which no Inbox shows, is said to have no place rather than to be in the Inbox. */
  constructor(label: string, finished = false) {
    super(`${label} ${finished ? 'is on no Panel and inside no Item' : 'is in the Inbox'}. File it on a Panel or put it inside an Item first.`);
    this.name = 'NotPlaceableError';
  }
}

/** A box moved into itself or into a box it holds. A 400, as an Item put inside itself is. */
export class BoxInsideItselfError extends Error {
  constructor(label: string) {
    super(`${label || 'A box'} can't go inside itself or a box it holds.`);
    this.name = 'BoxInsideItselfError';
  }
}

/**
 * A change that would send Items with cards to the Inbox, sent without
 * `takeCardsOff`. A 409 carrying every such Item and its cards
 * (`onWhiteboardsRefusalSchema`), so the screen can ask "Take it off there
 * too?" and send the change again with the flag. Nothing was written.
 */
export class OnWhiteboardsError extends Error {
  constructor(readonly onWhiteboards: ItemOnWhiteboards[]) {
    const [first] = onWhiteboards;
    super(
      onWhiteboards.length === 1 && first
        ? `${first.title} is also on ${whereTheCardsAre(first.cards)}. Take it off there too?`
        : `${onWhiteboards.length} Items are also on whiteboards. Take them off there too?`,
    );
    this.name = 'OnWhiteboardsError';
  }
}

// --- reads --------------------------------------------------------------------

/** The live boxes of a Workspace's live whiteboard Panels, through `board_boxes_tenant_panel`. */
export function boxesOfTheBoards(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({
      id: boardBoxes.id,
      panelId: boardBoxes.panelId,
      parentBoxId: boardBoxes.parentBoxId,
      label: boardBoxes.label,
      colour: boardBoxes.colour,
      x: boardBoxes.x,
      y: boardBoxes.y,
      w: boardBoxes.w,
      h: boardBoxes.h,
      collapsed: boardBoxes.collapsed,
    })
    .from(dashboards)
    // Cross joins, which SQLite never reorders: driven from the Workspace's Dashboards, then their Panels, as `childRowsOfTheRead` is from its Items.
    .crossJoin(panels)
    .crossJoin(boardBoxes)
    .where(and(liveWhiteboardsOf(tenantId, workspaceId), eq(boardBoxes.tenantId, panels.tenantId), eq(boardBoxes.panelId, panels.id), isNull(boardBoxes.deletedAt)))
    .orderBy(asc(boardBoxes.createdAt), asc(boardBoxes.id));
}

/** The live cards of a Workspace's live whiteboard Panels, through `board_cards_tenant_panel`. */
export function cardsOfTheBoards(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({ id: boardCards.id, panelId: boardCards.panelId, itemId: boardCards.itemId, boxId: boardCards.boxId, x: boardCards.x, y: boardCards.y })
    .from(dashboards)
    .crossJoin(panels)
    .crossJoin(boardCards)
    .where(and(liveWhiteboardsOf(tenantId, workspaceId), eq(boardCards.tenantId, panels.tenantId), eq(boardCards.panelId, panels.id), isNull(boardCards.deletedAt)))
    .orderBy(asc(boardCards.createdAt), asc(boardCards.id));
}

/**
 * Every whiteboard of a Workspace, for its read: what each live whiteboard
 * Panel holds, and the links touching the Items `of` the read, with the
 * Workspace's line kinds. A card whose box is gone is never live (`delete_box`
 * takes it off with the box). `layouts` is empty: no Dashboard has a view or
 * divider now, and a tab of the release before reads the field.
 */
export function listWhiteboards(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead): Whiteboards {
  const boxes: BoardBox[] = boxesOfTheBoards(db, tenantId, workspaceId)
    .all()
    .map((row) => ({ ...row, colour: row.colour as Swatch | null }));
  const cards: BoardCard[] = cardsOfTheBoards(db, tenantId, workspaceId).all();
  return { layouts: [], boxes, cards, ...listLinksKindsAndLines(db, tenantId, workspaceId, of) };
}

/**
 * The live cards of some Items on live whiteboard Panels, with each Panel's
 * Dashboard and its name, through `board_cards_tenant_item` and then each
 * card's Panel and Dashboard by key: what *On whiteboards* names and what a
 * change sending an Item to the Inbox has to take off. At most 49 Items a call,
 * under the 100 values a statement binds.
 */
export function cardsOfItems(db: Db, tenantId: string, itemIds: readonly string[]) {
  return db
    .select({ cardId: boardCards.id, itemId: boardCards.itemId, panelId: boardCards.panelId, dashboardId: dashboards.id, dashboardName: dashboards.name, panelName: panels.name })
    .from(boardCards)
    .innerJoin(panels, eq(panels.id, boardCards.panelId))
    .innerJoin(dashboards, eq(dashboards.id, panels.dashboardId))
    .where(
      and(
        eq(boardCards.tenantId, tenantId),
        inArray(boardCards.itemId, [...itemIds]),
        isNull(boardCards.deletedAt),
        isNull(panels.deletedAt),
        eq(panels.kind, 'whiteboard'),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(asc(dashboards.position), asc(dashboards.createdAt), asc(boardCards.id));
}

function liveCardsOf(db: Db, tenantId: string, itemIds: readonly string[]) {
  return inBatchesOf([...new Set(itemIds)], 2).flatMap((batch) => cardsOfItems(db, tenantId, batch).all());
}

/** Whether an Item has no place for the board: filed on no live Panel and inside no live Item, a finished one included. */
function inTheInbox(db: Db, tenantId: string, itemId: string): boolean {
  return (db.get<{ inbox: number }>(sql`SELECT (${withNoLiveParent(tenantId, itemId, { finishedParentHolds: true })}) AS inbox`)?.inbox ?? 1) === 1;
}

// --- the rule: an Item in the Inbox is never on a whiteboard --------------------

/**
 * Called in the transaction of a change, after its writes, with every Item the
 * change could have left without a parent or dismissed. A dismissed one's cards
 * come off, stamped `at` so bringing it back puts them back. A finished one
 * keeps its cards, asked about nothing. One left in the Inbox with cards has
 * them taken off where `takeOff` says so, and otherwise the whole change is
 * refused, naming each and its Dashboards, and rolled back.
 */
export function keepNoCardInTheInbox(tx: InATransaction, tenantId: string, itemIds: readonly string[], takeOff: boolean, at: string): void {
  const cards = liveCardsOf(tx, tenantId, itemIds);
  if (cards.length === 0) return;
  const goingOff: string[] = [];
  const refused: ItemOnWhiteboards[] = [];
  for (const itemId of new Set(cards.map((card) => card.itemId))) {
    const item = getItem(tx as unknown as AccountDb, tenantId, itemId);
    // A finished Item keeps its card, and no Inbox shows it, so there is nothing to ask about.
    if (item && item.deletedAt === null && item.completedAt !== null) continue;
    const its = cards.filter((card) => card.itemId === itemId);
    if (!item || item.deletedAt !== null || takeOff) {
      if (!item || item.deletedAt !== null || inTheInbox(tx, tenantId, itemId)) goingOff.push(...its.map((card) => card.cardId));
      continue;
    }
    if (inTheInbox(tx, tenantId, itemId)) {
      refused.push({
        itemId,
        title: itemLabel(item),
        cards: its.map(({ cardId, dashboardId, dashboardName, panelName }) => ({ cardId, dashboardId, dashboardName, panelName })),
      });
    }
  }
  if (refused.length > 0) throw new OnWhiteboardsError(refused);
  for (const batch of inBatchesOf(goingOff, 2)) {
    tx.update(boardCards)
      .set({ deletedAt: at })
      .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch), isNull(boardCards.deletedAt)))
      .run();
  }
}

/**
 * Called in the transaction of a change that may reopen an Item, after its
 * writes: a finished Item keeps its cards wherever it is, so one reopened with
 * no place for the board - its last Panel deleted while it was finished, say -
 * has them taken off, stamped `at` as a dismissal's are. Reopening never asks.
 */
export function offTheBoardsIfReopenedInTheInbox(
  tx: InATransaction,
  tenantId: string,
  before: { id: string; completedAt: string | null },
  after: { completedAt: string | null; deletedAt: string | null },
  at: string,
): void {
  if (before.completedAt === null || after.completedAt !== null || after.deletedAt !== null) return;
  if (!inTheInbox(tx, tenantId, before.id)) return;
  tx.update(boardCards)
    .set({ deletedAt: at })
    .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.itemId, before.id), isNull(boardCards.deletedAt)))
    .run();
}

/**
 * Brings back cards taken off, each one only where its Item may be on a board
 * again: not dismissed, out of the Inbox, its whiteboard Panel live on a live
 * Dashboard, and no other card of it on that Panel by now. One whose box is gone comes back on open space.
 * Answers how many came back. `stampedAt` limits it to the cards one change
 * took off, which is how bringing an Item back finds the ones its dismissal took.
 */
export function putBack(tx: InATransaction, tenantId: string, which: { cardIds: readonly string[] } | { itemIds: readonly string[]; stampedAt: string }): number {
  const candidates =
    'cardIds' in which
      ? inBatchesOf([...which.cardIds], 2).flatMap((batch) =>
          tx.select().from(boardCards).where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch))).all(),
        )
      : inBatchesOf([...which.itemIds], 3).flatMap((batch) =>
          tx
            .select()
            .from(boardCards)
            .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.itemId, batch), eq(boardCards.deletedAt, which.stampedAt)))
            .all(),
        );
  let back = 0;
  for (const card of candidates) {
    if (card.deletedAt === null) continue;
    if (!isLiveWhiteboard(panelWithItsDashboard(tx, tenantId, card.panelId))) continue;
    const item = getItem(tx as unknown as AccountDb, tenantId, card.itemId);
    if (!item || item.deletedAt !== null || inTheInbox(tx, tenantId, card.itemId)) continue;
    const already = tx
      .select({ id: boardCards.id })
      .from(boardCards)
      .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, card.panelId), eq(boardCards.itemId, card.itemId), isNull(boardCards.deletedAt)))
      .get();
    if (already) continue;
    const box = card.boxId === null ? null : liveBox(tx, tenantId, card.boxId);
    // Out of a box that is gone, at the place on the board it was drawn at: its position was the box's.
    const onOpenSpace = card.boxId !== null && !box ? originOf(tx, tenantId, card.boxId) : null;
    tx.update(boardCards)
      .set({ deletedAt: null, ...(onOpenSpace ? { boxId: null, x: card.x + onOpenSpace.x, y: card.y + onOpenSpace.y } : {}) })
      .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, card.id)))
      .run();
    back += 1;
  }
  return back;
}

/**
 * Where a box's top left corner is on the board, live or not: its own place
 * plus each box's it sits in. What a card or box keeps its place by once the
 * box it was placed in is gone.
 */
function originOf(db: Db, tenantId: string, boxId: string): { x: number; y: number } {
  let x = 0;
  let y = 0;
  const seen = new Set<string>();
  for (let at: string | null = boxId; at !== null && !seen.has(at); ) {
    seen.add(at);
    const box = db.select({ x: boardBoxes.x, y: boardBoxes.y, parentBoxId: boardBoxes.parentBoxId }).from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, at))).get();
    if (!box) break;
    x += box.x;
    y += box.y;
    at = box.parentBoxId;
  }
  return { x, y };
}

/**
 * The cards an Item dismissed again keeps off its boards carry its new
 * dismissal's stamp, so bringing it back still finds them: a second dismiss
 * from a tab that had not seen the first moves `deleted_at` on.
 */
export function restampCards(tx: InATransaction, tenantId: string, itemIds: readonly string[], from: string, to: string): void {
  for (const batch of inBatchesOf([...itemIds], 3)) {
    tx.update(boardCards)
      .set({ deletedAt: to })
      .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.itemId, batch), eq(boardCards.deletedAt, from)))
      .run();
  }
}

/**
 * Combine made from an opened whiteboard ("Brainstorming: cards on the
 * whiteboard can't be nested, combined or moved between boxes", issue 1830), in
 * its transaction after the new parent holds its children: the parent's card
 * goes where the first Item's card is on that whiteboard Panel, in its box, and
 * the cards of the Items it holds come off that board, which its card unfolds
 * to. Nothing is placed where the first Item has no card there, or the parent
 * landed in the Inbox, which no board holds; a Panel gone meanwhile places
 * nothing and fails nothing. Answers whether a card was made.
 */
export function placeCombinedParent(
  tx: InATransaction,
  tenantId: string,
  on: { workspaceId: string; panelId: string; cardId: string; parentId: string; childIds: readonly string[]; at: string },
): boolean {
  if (!isALiveWhiteboardOf(tx, tenantId, on.workspaceId, on.panelId)) return false;
  const liveCard = (itemId: string) =>
    tx
      .select()
      .from(boardCards)
      .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, on.panelId), eq(boardCards.itemId, itemId), isNull(boardCards.deletedAt)))
      .get();
  const first = liveCard(on.childIds[0]!);
  if (!first || inTheInbox(tx, tenantId, on.parentId)) return false;
  // A box the first card was in is live: `liveCard` found it on a live board, and a deleted box takes its cards off with it.
  tx.insert(boardCards).values({ id: on.cardId, tenantId, panelId: on.panelId, itemId: on.parentId, boxId: first.boxId, x: first.x, y: first.y, createdAt: on.at }).run();
  for (const batch of inBatchesOf([...on.childIds], 2)) {
    tx.update(boardCards)
      .set({ deletedAt: on.at })
      .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, on.panelId), inArray(boardCards.itemId, batch), isNull(boardCards.deletedAt), sql`${boardCards.id} <> ${on.cardId}`))
      .run();
  }
  return true;
}

// --- the board's own commands -----------------------------------------------------

function liveBox(db: Db, tenantId: string, boxId: string) {
  const box = db.select().from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, boxId))).get();
  if (!box || box.deletedAt !== null) return null;
  return isLiveWhiteboard(panelWithItsDashboard(db, tenantId, box.panelId)) ? box : null;
}

/** A live box of a live whiteboard Panel of this Workspace, or the 404 that ends the change. */
function boxTheChangeIsAbout(db: Db, tenantId: string, workspaceId: string, boxId: string) {
  const box = liveBox(db, tenantId, boxId);
  if (!box || !isTheWorkspaces(db, tenantId, workspaceId, box.panelId)) throw new BoxNotFoundError(boxId);
  return box;
}

/** A box another can go inside: live, and on the same whiteboard Panel. */
function parentBoxOn(db: Db, tenantId: string, panelId: string, parentBoxId: string | null) {
  if (parentBoxId === null) return null;
  const parent = liveBox(db, tenantId, parentBoxId);
  if (!parent || parent.panelId !== panelId) throw new BoxNotFoundError(parentBoxId);
  return parent;
}

/** A live card of a live whiteboard Panel of this Workspace, or the 404 that ends the change. */
function cardTheChangeIsAbout(db: Db, tenantId: string, workspaceId: string, cardId: string) {
  const card = db.select().from(boardCards).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, cardId))).get();
  if (!card || card.deletedAt !== null || !isALiveWhiteboardOf(db, tenantId, workspaceId, card.panelId)) throw new CardNotFoundError(cardId);
  return card;
}

/** A box and every box inside it to any depth whose `deleted_at` is `stamp` (null: the live ones). */
function boxesWithin(db: Db, tenantId: string, box: { id: string; panelId: string }, stamp: string | null): string[] {
  const alike = stamp === null ? sql`b.deleted_at IS NULL` : sql`b.deleted_at = ${stamp}`;
  return db
    .all<{ id: string }>(
      sql`WITH RECURSIVE within(id) AS (
            SELECT ${box.id}
            UNION
            SELECT b.id FROM board_boxes b JOIN within ON b.parent_box_id = within.id
             WHERE b.tenant_id = ${tenantId} AND b.panel_id = ${box.panelId} AND ${alike}
          ) SELECT id FROM within`,
    )
    .map((row) => row.id);
}

/** What each named card is on this whiteboard Panel: live, taken off already, or not on it. */
function cardFacts(db: Db, tenantId: string, panelId: string, cardIds: readonly string[]): NamedThing[] {
  const ids = [...new Set(cardIds)];
  const rows = new Map(
    inBatchesOf(ids, 2)
      .flatMap((batch) => db.select().from(boardCards).where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch))).all())
      .map((row) => [row.id, row] as const),
  );
  return ids.map((id) => {
    const row = rows.get(id);
    return { kind: 'card', id, is: !row || row.panelId !== panelId ? 'foreign' : row.deletedAt === null ? 'live' : 'removed' };
  });
}

/** What each named box is on this whiteboard Panel: live, deleted already, or not on it. */
function boxFacts(db: Db, tenantId: string, panelId: string, boxIds: readonly string[]): NamedThing[] {
  const ids = [...new Set(boxIds)];
  const rows = new Map(
    inBatchesOf(ids, 2)
      .flatMap((batch) => db.select().from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), inArray(boardBoxes.id, batch))).all())
      .map((row) => [row.id, row] as const),
  );
  return ids.map((id) => {
    const row = rows.get(id);
    return { kind: 'box', id, is: !row || row.panelId !== panelId ? 'foreign' : row.deletedAt === null ? 'live' : 'removed' };
  });
}

/** The 404 for the first thing a selection names that is not this whiteboard's. */
function notOnThisBoard({ kind, id }: { kind: BoardThing; id: string }): Error {
  return kind === 'card' ? new CardNotFoundError(id) : kind === 'box' ? new BoxNotFoundError(id) : kind === 'link' ? new LinkNotFoundError(id) : new LineNotFoundError(id);
}

/** Every named thing's facts, for one Panel of one Workspace. */
function factsOfTheSelection(
  db: Db,
  tenantId: string,
  workspaceId: string,
  cmd: { panelId: string; cardIds: string[]; boxIds: string[]; linkIds: string[]; lineIds: string[] },
): NamedThing[] {
  return [
    ...cardFacts(db, tenantId, cmd.panelId, cmd.cardIds),
    ...boxFacts(db, tenantId, cmd.panelId, cmd.boxIds),
    ...linkFacts(db, tenantId, workspaceId, cmd.linkIds),
    ...lineFacts(db, tenantId, cmd.panelId, cmd.lineIds),
  ];
}

/**
 * Brings a deleted box back with everything its delete took (what carries its
 * stamp), inside its parent box where that is live, else on open space. A card
 * whose Item has since gone to the Inbox, been dismissed or been placed again on
 * that board stays off. Answers whether the box was brought back; with `onlyStamp`, only a box deleted under that stamp is.
 */
function bringBoxBack(tx: InATransaction, tenantId: string, boxId: string, onlyStamp?: string): boolean {
  const box = tx.select().from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, boxId))).get();
  if (!box || box.deletedAt === null || (onlyStamp !== undefined && box.deletedAt !== onlyStamp)) return false;
  const stamp = box.deletedAt;
  const within = boxesWithin(tx, tenantId, box, stamp);
  const parentGone = box.parentBoxId !== null && !liveBox(tx, tenantId, box.parentBoxId);
  for (const batch of inBatchesOf(within, 3)) {
    tx.update(boardBoxes)
      .set({ deletedAt: null })
      .where(and(eq(boardBoxes.tenantId, tenantId), inArray(boardBoxes.id, batch), eq(boardBoxes.deletedAt, stamp)))
      .run();
  }
  if (parentGone) {
    // On open space where it was drawn, its position having been its parent's.
    const origin = originOf(tx, tenantId, box.parentBoxId!);
    tx.update(boardBoxes)
      .set({ parentBoxId: null, x: box.x + origin.x, y: box.y + origin.y })
      .where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, box.id)))
      .run();
  }
  const cardIds = inBatchesOf(within, 3).flatMap((batch) =>
    tx
      .select({ id: boardCards.id })
      .from(boardCards)
      .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.boxId, batch), eq(boardCards.deletedAt, stamp)))
      .all()
      .map((row) => row.id),
  );
  putBack(tx, tenantId, { cardIds });
  return true;
}

type CommandRow = typeof commands.$inferInsert;
type BoardCommandName =
  | 'place_card'
  | 'move_card'
  | 'take_card_off'
  | 'put_cards_back'
  | 'draw_box'
  | 'move_box'
  | 'resize_box'
  | 'rename_box'
  | 'set_box_colour'
  | 'set_box_collapsed'
  | 'delete_box'
  | 'restore_box'
  | 'remove_from_board'
  | 'restore_to_board'
  | 'set_dashboard_view'
  | 'set_dashboard_split';

export function isBoardCommand(name: string): name is BoardCommandName {
  return BOARD_COMMANDS.has(name);
}
const BOARD_COMMANDS = new Set<string>([
  'place_card',
  'move_card',
  'take_card_off',
  'put_cards_back',
  'draw_box',
  'move_box',
  'resize_box',
  'rename_box',
  'set_box_colour',
  'set_box_collapsed',
  'delete_box',
  'restore_box',
  'remove_from_board',
  'restore_to_board',
  'set_dashboard_view',
  'set_dashboard_split',
]);

/**
 * One change to a whiteboard, scoped to the Workspace the envelope names as
 * every change is: a Panel, box or card of another Workspace is a 404.
 * Answers whether it applied; a resend naming a box or card already made, a
 * card taken off twice or an Item already on that board applies nothing.
 */
export function runBoardCommand<N extends BoardCommandName>(db: AccountDb, tenantId: string, name: N, payload: CommandPayload<N>, commandRow: CommandRow): boolean {
  const record = (tx: InATransaction) => tx.insert(commands).values(commandRow).run();
  const recordOnly = () => {
    db.insert(commands).values(commandRow).run();
    return false;
  };
  switch (name) {
    case 'place_card': {
      const cmd = payload as CommandPayload<'place_card'>;
      // A tab of the release before named a Dashboard: refused before anything is read or written.
      if (cmd.panelId === undefined) throw new WhiteboardMovedError();
      // A resend whose command id was lost finds the card made already, whatever has happened to it, its box or its Panel
      // since; one made on another Workspace's board is not this Workspace's to name, whatever Panel this send names.
      const made = db.select({ panelId: boardCards.panelId }).from(boardCards).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, cmd.cardId))).get();
      if (made) {
        if (!isTheWorkspaces(db, tenantId, cmd.workspaceId, made.panelId)) throw new CardNotFoundError(cmd.cardId);
        return recordOnly();
      }
      const board = whiteboardTheChangeNames(db, tenantId, cmd.workspaceId, cmd.panelId);
      const item = getItem(db, tenantId, cmd.itemId);
      // A dismissed Item is gone, and another Workspace's is not one this Workspace can name, as on a Panel.
      if (!item || item.deletedAt !== null || (item.workspaceDecided && item.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      // One belonging to no Workspace yet is in every Inbox, so it is refused by the rule below.
      // A finished one with no parent is refused too: it has no place, and reopening it would take the card off again.
      if (!item.workspaceDecided || inTheInbox(db, tenantId, item.id)) throw new NotPlaceableError(itemLabel(item), item.completedAt !== null);
      parentBoxOn(db, tenantId, board.id, cmd.boxId);
      const already = db
        .select({ id: boardCards.id })
        .from(boardCards)
        .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, board.id), eq(boardCards.itemId, item.id), isNull(boardCards.deletedAt)))
        .get();
      if (already) return recordOnly();
      db.transaction((tx) => {
        tx.insert(boardCards)
          .values({ id: cmd.cardId, tenantId, panelId: board.id, itemId: item.id, boxId: cmd.boxId, x: cmd.x, y: cmd.y, createdAt: cmd.issuedAt })
          .run();
        record(tx);
      });
      return true;
    }
    case 'move_card': {
      const cmd = payload as CommandPayload<'move_card'>;
      const card = cardTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.cardId);
      parentBoxOn(db, tenantId, card.panelId, cmd.boxId);
      db.transaction((tx) => {
        tx.update(boardCards).set({ boxId: cmd.boxId, x: cmd.x, y: cmd.y }).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, card.id))).run();
        record(tx);
      });
      return true;
    }
    case 'take_card_off': {
      const cmd = payload as CommandPayload<'take_card_off'>;
      const card = db.select().from(boardCards).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, cmd.cardId))).get();
      // Taken off already is a resend, asked before the Panel's liveness: it may have been deleted since.
      if (!card || !isTheWorkspaces(db, tenantId, cmd.workspaceId, card.panelId)) throw new CardNotFoundError(cmd.cardId);
      if (card.deletedAt !== null) return recordOnly();
      if (!isALiveWhiteboardOf(db, tenantId, cmd.workspaceId, card.panelId)) throw new CardNotFoundError(cmd.cardId);
      db.transaction((tx) => {
        tx.update(boardCards).set({ deletedAt: cmd.issuedAt }).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, card.id))).run();
        record(tx);
      });
      return true;
    }
    case 'put_cards_back': {
      const cmd = payload as CommandPayload<'put_cards_back'>;
      // Only this Workspace's cards: the rest are not this change's to name.
      const ours = inBatchesOf([...cmd.cardIds], 2).flatMap((batch) =>
        db
          .select({ id: boardCards.id })
          .from(boardCards)
          .innerJoin(panels, eq(panels.id, boardCards.panelId))
          .innerJoin(dashboards, eq(dashboards.id, panels.dashboardId))
          .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch), eq(dashboards.workspaceId, cmd.workspaceId)))
          .all()
          .map((row) => row.id),
      );
      let back = 0;
      db.transaction((tx) => {
        back = putBack(tx, tenantId, { cardIds: ours });
        record(tx);
      });
      return back > 0;
    }
    case 'draw_box': {
      const cmd = payload as CommandPayload<'draw_box'>;
      if (cmd.panelId === undefined) throw new WhiteboardMovedError();
      // A resend finds the box drawn already, whatever has happened to it or its Panel since; another Workspace's is a 404.
      const drawn = db.select({ panelId: boardBoxes.panelId }).from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, cmd.boxId))).get();
      if (drawn) {
        if (!isTheWorkspaces(db, tenantId, cmd.workspaceId, drawn.panelId)) throw new BoxNotFoundError(cmd.boxId);
        return recordOnly();
      }
      const board = whiteboardTheChangeNames(db, tenantId, cmd.workspaceId, cmd.panelId);
      parentBoxOn(db, tenantId, board.id, cmd.parentBoxId);
      db.transaction((tx) => {
        tx.insert(boardBoxes)
          .values({
            id: cmd.boxId,
            tenantId,
            panelId: board.id,
            parentBoxId: cmd.parentBoxId,
            label: cmd.label,
            colour: cmd.colour,
            x: cmd.x,
            y: cmd.y,
            w: cmd.w,
            h: cmd.h,
            createdAt: cmd.issuedAt,
          })
          .run();
        record(tx);
      });
      return true;
    }
    case 'move_box': {
      const cmd = payload as CommandPayload<'move_box'>;
      const box = boxTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.boxId);
      if (cmd.parentBoxId !== null) {
        parentBoxOn(db, tenantId, box.panelId, cmd.parentBoxId);
        if (boxesWithin(db, tenantId, box, null).includes(cmd.parentBoxId)) throw new BoxInsideItselfError(box.label);
      }
      db.transaction((tx) => {
        tx.update(boardBoxes)
          .set({ parentBoxId: cmd.parentBoxId, x: cmd.x, y: cmd.y })
          .where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, box.id)))
          .run();
        record(tx);
      });
      return true;
    }
    case 'resize_box':
    case 'rename_box':
    case 'set_box_colour':
    case 'set_box_collapsed': {
      const cmd = payload as CommandPayload<'resize_box' | 'rename_box' | 'set_box_colour' | 'set_box_collapsed'>;
      const box = boxTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.boxId);
      const set =
        'w' in cmd
          ? { x: cmd.x, y: cmd.y, w: cmd.w, h: cmd.h }
          : 'label' in cmd
            ? { label: cmd.label }
            : 'colour' in cmd
              ? { colour: cmd.colour }
              : { collapsed: cmd.collapsed };
      db.transaction((tx) => {
        tx.update(boardBoxes).set(set).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, box.id))).run();
        record(tx);
      });
      return true;
    }
    case 'delete_box': {
      const cmd = payload as CommandPayload<'delete_box'>;
      const box = db.select().from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, cmd.boxId))).get();
      // Deleted already is a resend, asked before the Panel's liveness, as for a card taken off.
      if (!box || !isTheWorkspaces(db, tenantId, cmd.workspaceId, box.panelId)) throw new BoxNotFoundError(cmd.boxId);
      if (box.deletedAt !== null) return recordOnly();
      if (!isALiveWhiteboardOf(db, tenantId, cmd.workspaceId, box.panelId)) throw new BoxNotFoundError(cmd.boxId);
      const within = boxesWithin(db, tenantId, box, null);
      db.transaction((tx) => {
        // One stamp on all of it: the Undo brings back what carries it.
        for (const batch of inBatchesOf(within, 3)) {
          tx.update(boardCards)
            .set({ deletedAt: cmd.issuedAt })
            .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.boxId, batch), isNull(boardCards.deletedAt)))
            .run();
          tx.update(boardBoxes)
            .set({ deletedAt: cmd.issuedAt })
            .where(and(eq(boardBoxes.tenantId, tenantId), inArray(boardBoxes.id, batch), isNull(boardBoxes.deletedAt)))
            .run();
        }
        record(tx);
      });
      return true;
    }
    case 'restore_box': {
      const cmd = payload as CommandPayload<'restore_box'>;
      const box = db.select().from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, cmd.boxId))).get();
      // Back already is a resend, asked before the Panel's liveness, as for a box deleted.
      if (!box || !isTheWorkspaces(db, tenantId, cmd.workspaceId, box.panelId)) throw new BoxNotFoundError(cmd.boxId);
      if (box.deletedAt === null) return recordOnly();
      if (!isALiveWhiteboardOf(db, tenantId, cmd.workspaceId, box.panelId)) throw new BoxNotFoundError(cmd.boxId);
      db.transaction((tx) => {
        bringBoxBack(tx, tenantId, box.id);
        record(tx);
      });
      return true;
    }
    case 'remove_from_board': {
      const cmd = payload as CommandPayload<'remove_from_board'>;
      // A Panel that is not a live whiteboard of this Workspace ends it before anything else is read.
      const board = whiteboardTheChangeNames(db, tenantId, cmd.workspaceId, cmd.panelId);
      const decision = decideRemoval(factsOfTheSelection(db, tenantId, cmd.workspaceId, { ...cmd, panelId: board.id }));
      if ('refused' in decision) throw notOnThisBoard(decision.refused);
      const { cardIds, boxIds, linkIds, lineIds } = decision.removes;
      if (cardIds.length + boxIds.length + linkIds.length + lineIds.length === 0) return recordOnly();
      // Each box takes the boxes inside it, to any depth, and the cards in any of them.
      const within = [...new Set(boxIds.flatMap((id) => boxesWithin(db, tenantId, { id, panelId: board.id }, null)))];
      db.transaction((tx) => {
        // One stamp on all of it: the Undo brings back what carries it.
        for (const batch of inBatchesOf(within, 3)) {
          tx.update(boardCards)
            .set({ deletedAt: cmd.issuedAt })
            .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.boxId, batch), isNull(boardCards.deletedAt)))
            .run();
          tx.update(boardBoxes)
            .set({ deletedAt: cmd.issuedAt })
            .where(and(eq(boardBoxes.tenantId, tenantId), inArray(boardBoxes.id, batch), isNull(boardBoxes.deletedAt)))
            .run();
        }
        for (const batch of inBatchesOf(cardIds, 2)) {
          tx.update(boardCards)
            .set({ deletedAt: cmd.issuedAt })
            .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch), isNull(boardCards.deletedAt)))
            .run();
        }
        removeLinksAndLines(tx, tenantId, { linkIds, lineIds }, cmd.issuedAt);
        record(tx);
      });
      return true;
    }
    case 'restore_to_board': {
      const cmd = payload as CommandPayload<'restore_to_board'>;
      const board = whiteboardTheChangeNames(db, tenantId, cmd.workspaceId, cmd.panelId);
      const named = factsOfTheSelection(db, tenantId, cmd.workspaceId, { ...cmd, panelId: board.id });
      const refused = decideRestore(named);
      if (refused) throw notOnThisBoard(refused.refused);
      const boxes = named
        .filter((thing) => thing.kind === 'box' && thing.is === 'removed')
        .flatMap((thing) => {
          const box = db.select({ id: boardBoxes.id, parentBoxId: boardBoxes.parentBoxId }).from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, thing.id))).get();
          return box ? [box] : [];
        });
      let back = 0;
      db.transaction((tx) => {
        // Boxes first, a box inside another after it, so a card comes back inside the box it was in.
        // Only what this removal took, which carries its stamp: what someone else took off first stays off.
        for (const id of boxesParentsFirst(boxes)) back += bringBoxBack(tx, tenantId, id, cmd.removedAt) ? 1 : 0;
        const ours = inBatchesOf([...new Set(cmd.cardIds)], 3).flatMap((batch) =>
          tx
            .select({ id: boardCards.id })
            .from(boardCards)
            .where(and(eq(boardCards.tenantId, tenantId), inArray(boardCards.id, batch), eq(boardCards.deletedAt, cmd.removedAt)))
            .all()
            .map((row) => row.id),
        );
        back += putBack(tx, tenantId, { cardIds: ours });
        back += restoreLinksAndLines(tx, tenantId, { linkIds: [...new Set(cmd.linkIds)], lineIds: [...new Set(cmd.lineIds)] }, cmd.removedAt);
        record(tx);
      });
      return back > 0;
    }
    case 'set_dashboard_view':
    case 'set_dashboard_split':
      // A Dashboard has no view or divider now: only a tab of the release before sends these.
      throw new WhiteboardMovedError();
  }
  throw new Error(`not a whiteboard change: ${name}`);
}
