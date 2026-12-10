import { and, asc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import { alias, union } from 'drizzle-orm/sqlite-core';
import type { CommandPayload } from '@cockpit/shared';
import {
  FIXED_LINE_KINDS,
  LINE_KIND_ROLES,
  fixedLineKindId,
  withFixedLineKinds,
  type BoardLine,
  type BoardLinkEnds,
  type HeldEnd,
  type ItemLink,
  type LineEndSide,
  type LineKind,
  type LineKindRole,
  type LineStyle,
  type Swatch,
} from '@cockpit/shared/board';
import type { AccountDb } from './client.js';
import { boardBoxes, boardCards, boardLinkEnds, boardLines, commands, dashboards, itemChildren, itemLinks, items, lineKinds, panels } from './schema.js';
import { getItem, getWorkspace, itemsOfTheRead, type ItemsOfTheRead } from './repo.js';
import { ItemNotFoundError, WorkspaceNotFoundError } from './command-service.js';
import { isALiveWhiteboardOf, isTheWorkspaces, liveWhiteboardsOf, whiteboardTheChangeNames } from './whiteboard-panels.js';
import { foldName } from '../domain/names.js';
import { linkComesBack, type NamedThing } from '../domain/board-removal.js';
import { inBatchesOf } from '../domain/statements.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;

/**
 * Links between Items, a Workspace's line kinds and a board's free lines
 * ("Brainstorming: the whiteboard can't show how Items connect", issue 1831).
 * A link joins two Items of one Workspace, decided and not dismissed, and
 * belongs to them rather than to a board; a free line belongs to one
 * whiteboard Panel alone. *Leads to* and *Related* are every Workspace's,
 * written the first time anything here names a kind of it.
 */

/** A link this Workspace does not have. A 404. */
export class LinkNotFoundError extends Error {
  constructor(linkId: string) {
    super(`link ${linkId} not found`);
    this.name = 'LinkNotFoundError';
  }
}

/** A line kind this Workspace does not have live. A 404. */
export class LineKindNotFoundError extends Error {
  constructor(kindId: string) {
    super(`line kind ${kindId} not found`);
    this.name = 'LineKindNotFoundError';
  }
}

/** A free line on no live board of this Workspace. A 404. */
export class LineNotFoundError extends Error {
  constructor(lineId: string) {
    super(`line ${lineId} not found`);
    this.name = 'LineNotFoundError';
  }
}

/** A free line moved, or its end set, after it was removed. A 404, said in words a person reads. */
export class LineRemovedError extends LineNotFoundError {
  constructor(lineId: string) {
    super(lineId);
    this.message = 'This line was removed.';
    this.name = 'LineRemovedError';
  }
}

/** A line's end held to a card, box or Item that is not of the line's board. A 404, as anything a change names that is not there. */
export class HeldEndNotOnTheBoardError extends Error {
  constructor(id: string) {
    super(`${id} is not on this line’s whiteboard`);
    this.name = 'HeldEndNotOnTheBoardError';
  }
}

/** A link's end moved after it was removed (issue 2067). A 404, said in words a person reads. */
export class LinkRemovedError extends LinkNotFoundError {
  constructor(linkId: string) {
    super(linkId);
    this.message = 'This link was removed.';
    this.name = 'LinkRemovedError';
  }
}

/** A link's sides kept on a whiteboard that does not hold both its Items (issue 2067). A 404, as anything a change names that is not there. */
export class LinkNotOnTheBoardError extends Error {
  /** The whiteboard named, kept off the message, which the undo bar shows a person. */
  readonly panelId: string;
  constructor(panelId: string) {
    super('One of this link’s Items is no longer on this whiteboard.');
    this.panelId = panelId;
    this.name = 'LinkNotOnTheBoardError';
  }
}

/** A link's end moved onto the Item at its other end, or onto one linked to it that way already (issue 2067). A 409: both Items are there, and the link cannot join them so. */
export class LinkEndRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LinkEndRefusedError';
  }
}

/** *Leads to* or *Related* renamed, redrawn or deleted. A 400: the kind is there, and is every Workspace's. */
export class FixedLineKindError extends Error {
  constructor(name: string) {
    super(`${name} can’t be changed or deleted.`);
    this.name = 'FixedLineKindError';
  }
}

/** A kind named as a live kind of the Workspace is, whatever its capitals. A 409. */
export class LineKindNameTakenError extends Error {
  constructor(name: string) {
    super(`There is already a line kind called ${name}.`);
    this.name = 'LineKindNameTakenError';
  }
}

// --- reads --------------------------------------------------------------------

/** The live kinds a Workspace has written, through `line_kinds_tenant_workspace`, oldest first. */
export function storedLineKinds(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({ id: lineKinds.id, name: lineKinds.name, style: lineKinds.style, colour: lineKinds.colour, arrow: lineKinds.arrow, role: lineKinds.role })
    .from(lineKinds)
    .where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.workspaceId, workspaceId), isNull(lineKinds.deletedAt)))
    .orderBy(asc(lineKinds.position), asc(lineKinds.createdAt), asc(lineKinds.id));
}

/** A Workspace's kinds as its read lists them: *Leads to* and *Related* first, whether written yet or not, then the ones added. */
export function lineKindsOf(db: Db, tenantId: string, workspaceId: string): LineKind[] {
  const stored = storedLineKinds(db, tenantId, workspaceId)
    .all()
    .map((row) => ({ ...row, style: row.style as LineStyle, colour: row.colour as Swatch, role: row.role as LineKindRole | null }));
  return withFixedLineKinds(workspaceId, stored);
}

/** The live links with one end at an Item of the read, from that end's index, and the other end not dismissed. */
function linksAtOneEnd(db: Db, tenantId: string, workspaceId: string, of: ItemsOfTheRead, end: 'from' | 'to') {
  const other = alias(items, 'other');
  const here = end === 'from' ? itemLinks.fromItemId : itemLinks.toItemId;
  const there = end === 'from' ? itemLinks.toItemId : itemLinks.fromItemId;
  return (
    db
      .select({ id: itemLinks.id, fromItemId: itemLinks.fromItemId, toItemId: itemLinks.toItemId, kindId: itemLinks.kindId, label: itemLinks.label })
      .from(items)
      // A cross join keeps SQLite to this order: the Items read first, then the links at each, as `childRowsOfTheRead` is.
      .crossJoin(itemLinks)
      .innerJoin(other, eq(other.id, there))
      .where(
        and(
          eq(itemLinks.tenantId, items.tenantId),
          eq(here, items.id),
          isNull(itemLinks.deletedAt),
          eq(itemLinks.workspaceId, workspaceId),
          eq(items.tenantId, tenantId),
          eq(items.workspaceId, workspaceId),
          isNull(items.deletedAt),
          isNull(other.deletedAt),
          itemsOfTheRead(of),
        ),
      )
  );
}

/**
 * The links touching the Items the Workspace's read carries, through
 * `item_links_tenant_from` and `item_links_tenant_to`: a link between two read
 * Items is found from both ends and sent once.
 */
export function linksOfTheRead(db: Db, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  return union(linksAtOneEnd(db, tenantId, workspaceId, of, 'from'), linksAtOneEnd(db, tenantId, workspaceId, of, 'to'));
}

/** Those links, each of a live kind: one whose kind was deleted is *Related*. */
export function listLinks(db: Db, tenantId: string, workspaceId: string, of: ItemsOfTheRead, kinds: readonly LineKind[]): ItemLink[] {
  const live = new Set(kinds.map((kind) => kind.id));
  const related = fixedLineKindId(workspaceId, 'related');
  return linksOfTheRead(db, tenantId, workspaceId, of)
    .all()
    .map((link) => ({ ...link, kindId: live.has(link.kindId) ? link.kindId : related }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The live free lines of a Workspace's live whiteboard Panels, through `board_lines_tenant_panel`, with the dot each end is held to. */
export function linesOfTheBoards(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({
      id: boardLines.id,
      panelId: boardLines.panelId,
      x1: boardLines.x1,
      y1: boardLines.y1,
      x2: boardLines.x2,
      y2: boardLines.y2,
      label: boardLines.label,
      startOn: boardLines.startOn,
      startInside: boardLines.startInside,
      startSide: boardLines.startSide,
      endOn: boardLines.endOn,
      endInside: boardLines.endInside,
      endSide: boardLines.endSide,
    })
    .from(dashboards)
    // Driven from the Workspace's Dashboards and their Panels, as `boxesOfTheBoards` is.
    .crossJoin(panels)
    .crossJoin(boardLines)
    .where(and(liveWhiteboardsOf(tenantId, workspaceId), eq(boardLines.tenantId, panels.tenantId), eq(boardLines.panelId, panels.id), isNull(boardLines.deletedAt)))
    .orderBy(asc(boardLines.createdAt), asc(boardLines.id));
}

/** The live free lines of one whiteboard Panel, through `board_lines_tenant_panel`, with the dot each end is held to. */
export function linesOfTheBoard(db: Db, tenantId: string, panelId: string) {
  return db
    .select({
      id: boardLines.id,
      panelId: boardLines.panelId,
      x1: boardLines.x1,
      y1: boardLines.y1,
      x2: boardLines.x2,
      y2: boardLines.y2,
      label: boardLines.label,
      startOn: boardLines.startOn,
      startInside: boardLines.startInside,
      startSide: boardLines.startSide,
      endOn: boardLines.endOn,
      endInside: boardLines.endInside,
      endSide: boardLines.endSide,
    })
    .from(boardLines)
    .where(and(eq(boardLines.tenantId, tenantId), eq(boardLines.panelId, panelId), isNull(boardLines.deletedAt)))
    .orderBy(asc(boardLines.createdAt), asc(boardLines.id));
}

/** One end's three columns as the read carries them: null where the end is loose. */
function heldEndOf(on: string | null, inside: string | null, side: string | null): HeldEnd | null {
  return on !== null && side !== null ? { on, inside, side: side as LineEndSide } : null;
}

/** A free line as the read carries it. */
export function boardLineOf(row: ReturnType<ReturnType<typeof linesOfTheBoards>['all']>[number]): BoardLine {
  const { startOn, startInside, startSide, endOn, endInside, endSide, ...line } = row;
  return { ...line, start: heldEndOf(startOn, startInside, startSide), end: heldEndOf(endOn, endInside, endSide) };
}

/** An end's three columns as a change writes them: all null for a loose end. */
function endColumns(end: 'start' | 'end', held: HeldEnd | null | undefined) {
  return end === 'start'
    ? { startOn: held?.on ?? null, startInside: held?.inside ?? null, startSide: held?.side ?? null }
    : { endOn: held?.on ?? null, endInside: held?.inside ?? null, endSide: held?.side ?? null };
}

/**
 * Refuses an end held to anything but a card or box of the line's own board: a
 * box has no Item inside it to be held to, and an Item inside a card is one of
 * the Workspace's. A card or box taken off that board is still of it, so the
 * Undo of a move can hold the end to it again.
 */
function heldEndOnTheBoard(db: Db, tenantId: string, workspaceId: string, panelId: string, held: HeldEnd | null | undefined): void {
  if (!held) return;
  const card = db.select({ panelId: boardCards.panelId }).from(boardCards).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.id, held.on))).get();
  const box = card ? undefined : db.select({ panelId: boardBoxes.panelId }).from(boardBoxes).where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.id, held.on))).get();
  if ((card ?? box)?.panelId !== panelId) throw new HeldEndNotOnTheBoardError(held.on);
  if (held.inside === null) return;
  if (box) throw new HeldEndNotOnTheBoardError(held.inside);
  const item = getItem(db as AccountDb, tenantId, held.inside);
  if (!item || item.workspaceId !== workspaceId) throw new HeldEndNotOnTheBoardError(held.inside);
}

/**
 * The sides links are held to on a Workspace's live whiteboard Panels ("Whiteboard
 * lines: a link ignores the dots it was drawn between…", issue 2067), through
 * `board_link_ends_tenant_panel_link` by its first two columns, driven from the
 * Panels as the free lines' read is. A removed link's sides, kept for its Undo,
 * are passed over here, its link looked up by primary key.
 */
export function linkEndsOfTheBoards(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({ panelId: boardLinkEnds.panelId, linkId: boardLinkEnds.linkId, from: boardLinkEnds.fromSide, to: boardLinkEnds.toSide })
    .from(dashboards)
    .crossJoin(panels)
    .crossJoin(boardLinkEnds)
    .crossJoin(itemLinks)
    .where(
      and(
        liveWhiteboardsOf(tenantId, workspaceId),
        eq(boardLinkEnds.tenantId, panels.tenantId),
        eq(boardLinkEnds.panelId, panels.id),
        eq(itemLinks.id, boardLinkEnds.linkId),
        eq(itemLinks.tenantId, boardLinkEnds.tenantId),
        isNull(itemLinks.deletedAt),
      ),
    )
    .orderBy(asc(boardLinkEnds.panelId), asc(boardLinkEnds.linkId));
}

/** What the Workspace's read carries of links, kinds and free lines, and the sides of the links it carries on each board. */
export function listLinksKindsAndLines(
  db: Db,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead,
): { lineKinds: LineKind[]; links: ItemLink[]; lines: BoardLine[]; linkEnds: BoardLinkEnds[] } {
  const kinds = lineKindsOf(db, tenantId, workspaceId);
  const links = listLinks(db, tenantId, workspaceId, of, kinds);
  // A removed link, or one touching a dismissed Item, is in no read, and nor are its sides.
  const read = new Set(links.map((link) => link.id));
  const linkEnds = linkEndsOfTheBoards(db, tenantId, workspaceId)
    .all()
    .filter((row) => read.has(row.linkId))
    .map((row) => ({ ...row, from: row.from as LineEndSide | null, to: row.to as LineEndSide | null }));
  return { lineKinds: kinds, links, lines: linesOfTheBoards(db, tenantId, workspaceId).all().map(boardLineOf), linkEnds };
}

// --- the commands -----------------------------------------------------------------

/** Writes *Leads to* and *Related* for the Workspace where they are not yet, before anything names one or a name is compared. */
function writeFixedKinds(tx: InATransaction, tenantId: string, workspaceId: string, at: string): void {
  LINE_KIND_ROLES.forEach((role, position) => {
    const kind = FIXED_LINE_KINDS[role];
    tx.insert(lineKinds)
      .values({
        id: fixedLineKindId(workspaceId, role),
        tenantId,
        workspaceId,
        name: kind.name,
        foldedName: foldName(kind.name),
        style: kind.style,
        colour: kind.colour,
        arrow: kind.arrow,
        role,
        position,
        createdAt: at,
      })
      .onConflictDoNothing({ target: lineKinds.id })
      .run();
  });
}

const isFixed = (workspaceId: string, kindId: string) => LINE_KIND_ROLES.some((role) => fixedLineKindId(workspaceId, role) === kindId);

/** A live kind of this Workspace, *Leads to* and *Related* whether written yet or not, or the 404 that ends the change. */
function kindToDrawWith(db: Db, tenantId: string, workspaceId: string, kindId: string): void {
  if (isFixed(workspaceId, kindId)) return;
  const kind = db.select({ deletedAt: lineKinds.deletedAt }).from(lineKinds).where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.workspaceId, workspaceId), eq(lineKinds.id, kindId))).get();
  if (!kind || kind.deletedAt !== null) throw new LineKindNotFoundError(kindId);
}

/** An Item a link can join: this Workspace's, decided, and not dismissed. Another Workspace's is not one it can name, as on a Panel. */
function itemToLink(db: AccountDb, tenantId: string, workspaceId: string, itemId: string): void {
  const item = getItem(db, tenantId, itemId);
  if (!item || item.deletedAt !== null || !item.workspaceDecided || item.workspaceId !== workspaceId) throw new ItemNotFoundError(itemId);
}

function linkOf(db: Db, tenantId: string, workspaceId: string, linkId: string) {
  const link = db.select().from(itemLinks).where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, linkId))).get();
  if (!link || link.workspaceId !== workspaceId) throw new LinkNotFoundError(linkId);
  return link;
}

/** Whether a kind draws no arrowhead, so a link of it is the same either way round. */
function kindIsUndirected(db: Db, tenantId: string, workspaceId: string, kindId: string): boolean {
  const fixed = LINE_KIND_ROLES.find((role) => fixedLineKindId(workspaceId, role) === kindId);
  const stored = db.select({ arrow: lineKinds.arrow }).from(lineKinds).where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.id, kindId))).get();
  return !(stored?.arrow ?? (fixed ? FIXED_LINE_KINDS[fixed].arrow : true));
}

/**
 * Whether the two Items are linked that way by that kind already, other than
 * by `except`: either way round for a kind with no arrowhead.
 */
function linkedAlready(db: Db, tenantId: string, workspaceId: string, link: { fromItemId: string; toItemId: string; kindId: string }, except: string | null): boolean {
  const ends = kindIsUndirected(db, tenantId, workspaceId, link.kindId)
    ? [
        [link.fromItemId, link.toItemId],
        [link.toItemId, link.fromItemId],
      ]
    : [[link.fromItemId, link.toItemId]];
  return ends.some(
    ([from, to]) =>
      db
        .select({ id: itemLinks.id })
        .from(itemLinks)
        .where(
          and(
            eq(itemLinks.tenantId, tenantId),
            eq(itemLinks.fromItemId, from!),
            isNull(itemLinks.deletedAt),
            eq(itemLinks.toItemId, to!),
            eq(itemLinks.kindId, link.kindId),
            except === null ? undefined : sql`${itemLinks.id} <> ${except}`,
          ),
        )
        .get() !== undefined,
  );
}

/** The live kind of this Workspace called that, whatever its capitals, other than `except`. */
function kindCalled(db: Db, tenantId: string, workspaceId: string, name: string, except: string | null): boolean {
  const folded = foldName(name);
  const stored = db
    .select({ id: lineKinds.id })
    .from(lineKinds)
    .where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.workspaceId, workspaceId), eq(lineKinds.foldedName, folded), isNull(lineKinds.deletedAt)))
    .all()
    .some((row) => row.id !== except);
  // *Leads to* and *Related* have their names whether written yet or not.
  return stored || LINE_KIND_ROLES.some((role) => foldName(FIXED_LINE_KINDS[role].name) === folded && fixedLineKindId(workspaceId, role) !== except);
}

function lineOf(db: Db, tenantId: string, workspaceId: string, lineId: string) {
  const line = db.select().from(boardLines).where(and(eq(boardLines.tenantId, tenantId), eq(boardLines.id, lineId))).get();
  if (!line || !isALiveWhiteboardOf(db, tenantId, workspaceId, line.panelId)) throw new LineNotFoundError(lineId);
  return line;
}

/** Whether a whiteboard Panel draws an Item: as a live card of its own, or inside a live card of an Item holding it. */
function boardHolds(db: Db, tenantId: string, panelId: string, itemId: string): boolean {
  const cardOf = (id: string) =>
    db
      .select({ id: boardCards.id })
      .from(boardCards)
      .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, panelId), eq(boardCards.itemId, id), isNull(boardCards.deletedAt)))
      .get() !== undefined;
  if (cardOf(itemId)) return true;
  const parents = db
    .select({ parentId: itemChildren.parentId })
    .from(itemChildren)
    .where(and(eq(itemChildren.tenantId, tenantId), eq(itemChildren.childId, itemId), isNull(itemChildren.deletedAt)))
    .all();
  return parents.some((parent) => cardOf(parent.parentId));
}

/** Refuses sides kept on anything but a live whiteboard of this Workspace drawing both Items. */
function linkOnTheBoard(db: Db, tenantId: string, workspaceId: string, panelId: string, itemIds: readonly string[]): void {
  if (!isALiveWhiteboardOf(db, tenantId, workspaceId, panelId)) throw new LinkNotOnTheBoardError(panelId);
  for (const itemId of itemIds) if (!boardHolds(db, tenantId, panelId, itemId)) throw new LinkNotOnTheBoardError(panelId);
}

/**
 * Writes the sides named of one link on one board, leaving the other end's as it
 * is: a row is made only to hold a side, so a side let go of where none was kept
 * writes nothing.
 */
function writeSides(tx: InATransaction, tenantId: string, panelId: string, linkId: string, sides: { fromSide?: LineEndSide | null; toSide?: LineEndSide | null }, at: string): void {
  const chosen = sides.fromSide != null || sides.toSide != null;
  if (!chosen) {
    tx.update(boardLinkEnds)
      .set(sides)
      .where(and(eq(boardLinkEnds.tenantId, tenantId), eq(boardLinkEnds.panelId, panelId), eq(boardLinkEnds.linkId, linkId)))
      .run();
    return;
  }
  tx.insert(boardLinkEnds)
    .values({ id: `${panelId}:${linkId}`, tenantId, panelId, linkId, fromSide: sides.fromSide ?? null, toSide: sides.toSide ?? null, createdAt: at })
    .onConflictDoUpdate({ target: [boardLinkEnds.tenantId, boardLinkEnds.panelId, boardLinkEnds.linkId], set: sides })
    .run();
}

/** Whether a removed link may come back: not while either Item is dismissed, nor where the two are linked that way again. */
function linkCameBack(db: Db, tenantId: string, link: typeof itemLinks.$inferSelect): boolean {
  const anItemDismissed = [link.fromItemId, link.toItemId].some((id) => getItem(db as AccountDb, tenantId, id)?.deletedAt !== null);
  return linkComesBack({ anItemDismissed, linkedAgain: linkedAlready(db, tenantId, link.workspaceId, link, link.id) });
}

// --- what a Delete on a board's selection does to links and free lines -----------------

/** What each named link is: this Workspace's and live, removed already, or not a link between this Workspace's Items. */
export function linkFacts(db: Db, tenantId: string, workspaceId: string, linkIds: readonly string[]): NamedThing[] {
  const rows = new Map(
    inBatchesOf([...new Set(linkIds)], 2)
      .flatMap((batch) => db.select().from(itemLinks).where(and(eq(itemLinks.tenantId, tenantId), inArray(itemLinks.id, batch))).all())
      .map((row) => [row.id, row] as const),
  );
  return [...new Set(linkIds)].map((id) => {
    const row = rows.get(id);
    return { kind: 'link', id, is: !row || row.workspaceId !== workspaceId ? 'foreign' : row.deletedAt === null ? 'live' : 'removed' };
  });
}

/** What each named free line is: on that whiteboard Panel and live, removed already, or not on it. */
export function lineFacts(db: Db, tenantId: string, panelId: string, lineIds: readonly string[]): NamedThing[] {
  const rows = new Map(
    inBatchesOf([...new Set(lineIds)], 2)
      .flatMap((batch) => db.select().from(boardLines).where(and(eq(boardLines.tenantId, tenantId), inArray(boardLines.id, batch))).all())
      .map((row) => [row.id, row] as const),
  );
  return [...new Set(lineIds)].map((id) => {
    const row = rows.get(id);
    return { kind: 'line', id, is: !row || row.panelId !== panelId ? 'foreign' : row.deletedAt === null ? 'live' : 'removed' };
  });
}

/** Removes the live links and lines named, under the one stamp of the change. */
export function removeLinksAndLines(tx: InATransaction, tenantId: string, ids: { linkIds: readonly string[]; lineIds: readonly string[] }, at: string): void {
  for (const batch of inBatchesOf([...ids.linkIds], 2)) {
    tx.update(itemLinks).set({ deletedAt: at }).where(and(eq(itemLinks.tenantId, tenantId), inArray(itemLinks.id, batch), isNull(itemLinks.deletedAt))).run();
  }
  for (const batch of inBatchesOf([...ids.lineIds], 2)) {
    tx.update(boardLines).set({ deletedAt: at }).where(and(eq(boardLines.tenantId, tenantId), inArray(boardLines.id, batch), isNull(boardLines.deletedAt))).run();
  }
}

/** Brings back the lines named and each link `restore_link` would bring back, only those removed under `stamp`. Answers how many came back. */
export function restoreLinksAndLines(tx: InATransaction, tenantId: string, ids: { linkIds: readonly string[]; lineIds: readonly string[] }, stamp: string): number {
  let back = 0;
  for (const batch of inBatchesOf([...ids.linkIds], 2)) {
    for (const link of tx.select().from(itemLinks).where(and(eq(itemLinks.tenantId, tenantId), inArray(itemLinks.id, batch))).all()) {
      if (link.deletedAt !== stamp || !linkCameBack(tx, tenantId, link)) continue;
      tx.update(itemLinks).set({ deletedAt: null }).where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, link.id))).run();
      back += 1;
    }
  }
  for (const batch of inBatchesOf([...ids.lineIds], 2)) {
    const gone = tx.select({ id: boardLines.id }).from(boardLines).where(and(eq(boardLines.tenantId, tenantId), inArray(boardLines.id, batch), eq(boardLines.deletedAt, stamp))).all();
    if (gone.length === 0) continue;
    tx.update(boardLines)
      .set({ deletedAt: null })
      .where(and(eq(boardLines.tenantId, tenantId), inArray(boardLines.id, gone.map((row) => row.id))))
      .run();
    back += gone.length;
  }
  return back;
}

type CommandRow = typeof commands.$inferInsert;
const LINK_COMMANDS = [
  'link_items',
  'move_link_end',
  'set_link_kind',
  'set_link_label',
  'unlink_items',
  'restore_link',
  'add_line_kind',
  'edit_line_kind',
  'delete_line_kind',
  'restore_line_kind',
  'draw_line',
  'move_line_end',
  'hold_ends',
  'set_line_label',
  'delete_line',
  'restore_line',
] as const;
type LinkCommandName = (typeof LINK_COMMANDS)[number];
const LINK_COMMAND_NAMES = new Set<string>(LINK_COMMANDS);

export function isLinkCommand(name: string): name is LinkCommandName {
  return LINK_COMMAND_NAMES.has(name);
}

/**
 * One change to links, kinds or free lines, scoped to the Workspace the
 * envelope names as every change is. Answers whether it applied: one sent
 * again, a removal or restore of what is so already, and a link or kind change
 * that would make a second link between two Items that way of one kind,
 * apply nothing.
 */
export function runLinkCommand<N extends LinkCommandName>(db: AccountDb, tenantId: string, name: N, payload: CommandPayload<N>, commandRow: CommandRow): boolean {
  const write = (change: (tx: InATransaction) => void) => {
    db.transaction((tx) => {
      change(tx);
      tx.insert(commands).values(commandRow).run();
    });
    return true;
  };
  const recordOnly = () => {
    db.insert(commands).values(commandRow).run();
    return false;
  };
  switch (name) {
    case 'link_items': {
      const cmd = payload as CommandPayload<'link_items'>;
      // A resend whose command id was lost finds the link made already, whatever has happened to it since.
      if (db.select({ id: itemLinks.id }).from(itemLinks).where(eq(itemLinks.id, cmd.linkId)).get()) return recordOnly();
      itemToLink(db, tenantId, cmd.workspaceId, cmd.fromItemId);
      itemToLink(db, tenantId, cmd.workspaceId, cmd.toItemId);
      kindToDrawWith(db, tenantId, cmd.workspaceId, cmd.kindId);
      // The sides it was drawn between, kept on the board it was drawn on (issue 2067).
      const sides = cmd.panelId !== undefined && (cmd.fromSide != null || cmd.toSide != null) ? { panelId: cmd.panelId, fromSide: cmd.fromSide ?? null, toSide: cmd.toSide ?? null } : null;
      if (sides) linkOnTheBoard(db, tenantId, cmd.workspaceId, sides.panelId, [cmd.fromItemId, cmd.toItemId]);
      if (linkedAlready(db, tenantId, cmd.workspaceId, cmd, null)) return recordOnly();
      return write((tx) => {
        writeFixedKinds(tx, tenantId, cmd.workspaceId, cmd.issuedAt);
        tx.insert(itemLinks)
          .values({ id: cmd.linkId, tenantId, workspaceId: cmd.workspaceId, fromItemId: cmd.fromItemId, toItemId: cmd.toItemId, kindId: cmd.kindId, createdAt: cmd.issuedAt })
          .run();
        if (sides) writeSides(tx, tenantId, sides.panelId, cmd.linkId, { fromSide: sides.fromSide, toSide: sides.toSide }, cmd.issuedAt);
      });
    }
    case 'move_link_end': {
      const cmd = payload as CommandPayload<'move_link_end'>;
      const link = linkOf(db, tenantId, cmd.workspaceId, cmd.linkId);
      if (link.deletedAt !== null) throw new LinkRemovedError(cmd.linkId);
      const was = cmd.end === 'from' ? link.fromItemId : link.toItemId;
      const other = cmd.end === 'from' ? link.toItemId : link.fromItemId;
      const joins = cmd.itemId !== was;
      if (joins) {
        if (cmd.itemId === other) throw new LinkEndRefusedError('A link can’t join an Item to itself.');
        itemToLink(db, tenantId, cmd.workspaceId, cmd.itemId);
      }
      linkOnTheBoard(db, tenantId, cmd.workspaceId, cmd.panelId, [cmd.itemId, other]);
      const ends = cmd.end === 'from' ? { fromItemId: cmd.itemId, toItemId: other } : { fromItemId: other, toItemId: cmd.itemId };
      if (joins && linkedAlready(db, tenantId, cmd.workspaceId, { ...ends, kindId: link.kindId }, link.id)) throw new LinkEndRefusedError('These two are already linked that way.');
      return write((tx) => {
        // Its id, kind and label stay: only the Item at that end changes.
        // Every other board's sides stay, so its Undo puts the link back on them as it was.
        if (joins) tx.update(itemLinks).set(ends).where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, link.id))).run();
        writeSides(tx, tenantId, cmd.panelId, link.id, cmd.end === 'from' ? { fromSide: cmd.side } : { toSide: cmd.side }, cmd.issuedAt);
      });
    }
    case 'set_link_kind':
    case 'set_link_label': {
      const cmd = payload as CommandPayload<'set_link_kind' | 'set_link_label'>;
      const link = linkOf(db, tenantId, cmd.workspaceId, cmd.linkId);
      if (link.deletedAt !== null) throw new LinkNotFoundError(cmd.linkId);
      if ('kindId' in cmd) {
        kindToDrawWith(db, tenantId, cmd.workspaceId, cmd.kindId);
        // Not where it would be a second link between the two of that kind: the one there stays, and so does this one's kind.
        if (linkedAlready(db, tenantId, cmd.workspaceId, { ...link, kindId: cmd.kindId }, link.id)) return recordOnly();
      }
      return write((tx) => {
        if ('kindId' in cmd) writeFixedKinds(tx, tenantId, cmd.workspaceId, cmd.issuedAt);
        tx.update(itemLinks)
          .set('kindId' in cmd ? { kindId: cmd.kindId } : { label: cmd.label === '' ? null : cmd.label })
          .where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, link.id)))
          .run();
      });
    }
    case 'unlink_items': {
      const cmd = payload as CommandPayload<'unlink_items'>;
      const link = linkOf(db, tenantId, cmd.workspaceId, cmd.linkId);
      if (link.deletedAt !== null) return recordOnly();
      return write((tx) => tx.update(itemLinks).set({ deletedAt: cmd.issuedAt }).where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, link.id))).run());
    }
    case 'restore_link': {
      const cmd = payload as CommandPayload<'restore_link'>;
      const link = linkOf(db, tenantId, cmd.workspaceId, cmd.linkId);
      if (link.deletedAt === null) return recordOnly();
      if (!linkCameBack(db, tenantId, link)) return recordOnly();
      return write((tx) => tx.update(itemLinks).set({ deletedAt: null }).where(and(eq(itemLinks.tenantId, tenantId), eq(itemLinks.id, link.id))).run());
    }
    case 'add_line_kind': {
      const cmd = payload as CommandPayload<'add_line_kind'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      if (db.select({ id: lineKinds.id }).from(lineKinds).where(eq(lineKinds.id, cmd.kindId)).get()) return recordOnly();
      if (kindCalled(db, tenantId, cmd.workspaceId, cmd.name, null)) throw new LineKindNameTakenError(cmd.name);
      const last = db.select({ last: max(lineKinds.position) }).from(lineKinds).where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.workspaceId, cmd.workspaceId))).get()?.last;
      return write((tx) => {
        writeFixedKinds(tx, tenantId, cmd.workspaceId, cmd.issuedAt);
        tx.insert(lineKinds)
          .values({
            id: cmd.kindId,
            tenantId,
            workspaceId: cmd.workspaceId,
            name: cmd.name,
            foldedName: foldName(cmd.name),
            style: cmd.style,
            colour: cmd.colour,
            arrow: cmd.arrow,
            role: null,
            position: Math.max(LINE_KIND_ROLES.length, (last ?? 0) + 1),
            createdAt: cmd.issuedAt,
          })
          .run();
      });
    }
    case 'edit_line_kind':
    case 'delete_line_kind':
    case 'restore_line_kind': {
      const cmd = payload as CommandPayload<'edit_line_kind' | 'delete_line_kind' | 'restore_line_kind'>;
      const fixed = LINE_KIND_ROLES.find((role) => fixedLineKindId(cmd.workspaceId, role) === cmd.kindId);
      if (fixed) throw new FixedLineKindError(FIXED_LINE_KINDS[fixed].name);
      const kind = db.select().from(lineKinds).where(and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.workspaceId, cmd.workspaceId), eq(lineKinds.id, cmd.kindId))).get();
      if (!kind) throw new LineKindNotFoundError(cmd.kindId);
      const where = and(eq(lineKinds.tenantId, tenantId), eq(lineKinds.id, kind.id));
      if (name === 'edit_line_kind') {
        const edit = cmd as CommandPayload<'edit_line_kind'>;
        if (kind.deletedAt !== null) throw new LineKindNotFoundError(cmd.kindId);
        if (kindCalled(db, tenantId, cmd.workspaceId, edit.name, kind.id)) throw new LineKindNameTakenError(edit.name);
        return write((tx) =>
          tx.update(lineKinds).set({ name: edit.name, foldedName: foldName(edit.name), style: edit.style, colour: edit.colour, arrow: edit.arrow }).where(where).run(),
        );
      }
      if (name === 'delete_line_kind') {
        // Its links keep naming it, and are read as *Related* while it is deleted.
        if (kind.deletedAt !== null) return recordOnly();
        return write((tx) => tx.update(lineKinds).set({ deletedAt: cmd.issuedAt }).where(where).run());
      }
      if (kind.deletedAt === null) return recordOnly();
      if (kindCalled(db, tenantId, cmd.workspaceId, kind.name, kind.id)) throw new LineKindNameTakenError(kind.name);
      return write((tx) => tx.update(lineKinds).set({ deletedAt: null }).where(where).run());
    }
    case 'draw_line': {
      const cmd = payload as CommandPayload<'draw_line'>;
      // A resend finds the line drawn already, whatever has happened to its Panel since; another Workspace's is a 404.
      const drawn = db.select({ panelId: boardLines.panelId }).from(boardLines).where(and(eq(boardLines.tenantId, tenantId), eq(boardLines.id, cmd.lineId))).get();
      if (drawn && cmd.panelId !== undefined) {
        if (!isTheWorkspaces(db, tenantId, cmd.workspaceId, drawn.panelId)) throw new LineNotFoundError(cmd.lineId);
        return recordOnly();
      }
      const board = whiteboardTheChangeNames(db, tenantId, cmd.workspaceId, cmd.panelId);
      heldEndOnTheBoard(db, tenantId, cmd.workspaceId, board.id, cmd.start);
      heldEndOnTheBoard(db, tenantId, cmd.workspaceId, board.id, cmd.end);
      return write((tx) =>
        tx
          .insert(boardLines)
          .values({
            id: cmd.lineId,
            tenantId,
            panelId: board.id,
            x1: cmd.x1,
            y1: cmd.y1,
            x2: cmd.x2,
            y2: cmd.y2,
            label: cmd.label,
            createdAt: cmd.issuedAt,
            ...endColumns('start', cmd.start),
            ...endColumns('end', cmd.end),
          })
          .run(),
      );
    }
    case 'move_line_end': {
      const cmd = payload as CommandPayload<'move_line_end'>;
      const line = lineOf(db, tenantId, cmd.workspaceId, cmd.lineId);
      if (line.deletedAt !== null) throw new LineRemovedError(cmd.lineId);
      heldEndOnTheBoard(db, tenantId, cmd.workspaceId, line.panelId, cmd.held);
      const point = cmd.end === 'start' ? { x1: cmd.x, y1: cmd.y } : { x2: cmd.x, y2: cmd.y };
      return write((tx) =>
        tx
          .update(boardLines)
          .set({ ...point, ...endColumns(cmd.end, cmd.held) })
          .where(and(eq(boardLines.tenantId, tenantId), eq(boardLines.id, line.id)))
          .run(),
      );
    }
    case 'hold_ends': {
      const cmd = payload as CommandPayload<'hold_ends'>;
      if (!isALiveWhiteboardOf(db, tenantId, cmd.workspaceId, cmd.panelId)) {
        throw cmd.lines[0] ? new LineNotFoundError(cmd.lines[0].lineId) : new LinkNotFoundError(cmd.links?.[0]?.linkId ?? '');
      }
      const named = new Map(cmd.lines.map((one) => [one.lineId, one]));
      // One row per line read, in statements of a bounded number of values.
      const rows = inBatchesOf([...named.keys()], 2).flatMap((batch) =>
        db
          .select({ id: boardLines.id, panelId: boardLines.panelId, deletedAt: boardLines.deletedAt, startOn: boardLines.startOn, endOn: boardLines.endOn })
          .from(boardLines)
          .where(and(eq(boardLines.tenantId, tenantId), inArray(boardLines.id, batch)))
          .all(),
      );
      const found = new Map(rows.map((row) => [row.id, row]));
      for (const lineId of named.keys()) if (found.get(lineId)?.panelId !== cmd.panelId) throw new LineNotFoundError(lineId);
      // A line removed meanwhile, or an end let go of since, keeps what it has.
      const writes = rows.flatMap((row) => {
        const kept = named.get(row.id)!;
        if (row.deletedAt !== null) return [];
        const set = {
          ...(kept.start && row.startOn !== null ? { x1: kept.start.x, y1: kept.start.y, startSide: kept.start.side } : {}),
          ...(kept.end && row.endOn !== null ? { x2: kept.end.x, y2: kept.end.y, endSide: kept.end.side } : {}),
        };
        return Object.keys(set).length > 0 ? [{ id: row.id, set }] : [];
      });
      // The links held to what the drag moved keep their sides on this board alone (issue 2067).
      const namedLinks = new Map((cmd.links ?? []).map((one) => [one.linkId, one]));
      const linkRows = inBatchesOf([...namedLinks.keys()], 2).flatMap((batch) =>
        db
          .select({ id: itemLinks.id, workspaceId: itemLinks.workspaceId, deletedAt: itemLinks.deletedAt })
          .from(itemLinks)
          .where(and(eq(itemLinks.tenantId, tenantId), inArray(itemLinks.id, batch)))
          .all(),
      );
      const linksFound = new Map(linkRows.map((row) => [row.id, row]));
      for (const linkId of namedLinks.keys()) if (linksFound.get(linkId)?.workspaceId !== cmd.workspaceId) throw new LinkNotFoundError(linkId);
      const live = linkRows.filter((row) => row.deletedAt === null).map((row) => row.id);
      const sideRows = inBatchesOf(live, 3).flatMap((batch) =>
        db
          .select({ linkId: boardLinkEnds.linkId, fromSide: boardLinkEnds.fromSide, toSide: boardLinkEnds.toSide })
          .from(boardLinkEnds)
          .where(and(eq(boardLinkEnds.tenantId, tenantId), eq(boardLinkEnds.panelId, cmd.panelId), inArray(boardLinkEnds.linkId, batch)))
          .all(),
      );
      // A side is kept only where that end has one held on this board, as a free line's loose end is left loose.
      const linkWrites = sideRows.flatMap((row) => {
        const kept = namedLinks.get(row.linkId)!;
        const set = {
          ...(kept.from && row.fromSide !== null ? { fromSide: kept.from } : {}),
          ...(kept.to && row.toSide !== null ? { toSide: kept.to } : {}),
        };
        return Object.keys(set).length > 0 ? [{ linkId: row.linkId, set }] : [];
      });
      if (writes.length === 0 && linkWrites.length === 0) return recordOnly();
      return write((tx) => {
        for (const one of writes) tx.update(boardLines).set(one.set).where(and(eq(boardLines.tenantId, tenantId), eq(boardLines.id, one.id))).run();
        for (const one of linkWrites) {
          tx.update(boardLinkEnds)
            .set(one.set)
            .where(and(eq(boardLinkEnds.tenantId, tenantId), eq(boardLinkEnds.panelId, cmd.panelId), eq(boardLinkEnds.linkId, one.linkId)))
            .run();
        }
      });
    }
    case 'set_line_label':
    case 'delete_line':
    case 'restore_line': {
      const cmd = payload as CommandPayload<'set_line_label' | 'delete_line' | 'restore_line'>;
      const line = lineOf(db, tenantId, cmd.workspaceId, cmd.lineId);
      const where = and(eq(boardLines.tenantId, tenantId), eq(boardLines.id, line.id));
      if (name === 'set_line_label') {
        if (line.deletedAt !== null) throw new LineNotFoundError(cmd.lineId);
        return write((tx) => tx.update(boardLines).set({ label: (cmd as CommandPayload<'set_line_label'>).label }).where(where).run());
      }
      const gone = name === 'delete_line';
      if ((line.deletedAt !== null) === gone) return recordOnly();
      return write((tx) => tx.update(boardLines).set({ deletedAt: gone ? cmd.issuedAt : null }).where(where).run());
    }
  }
  throw new Error(`not a change to links or lines: ${name}`);
}
