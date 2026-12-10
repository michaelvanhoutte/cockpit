import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { cardWidthFor, itemStatusLabel, panelCardSizeSchema, type Item } from '@cockpit/shared';
import { fixedLineKindId, type BoardBox, type ItemLink, type Swatch } from '@cockpit/shared/board';
import type { AccountDb } from './client.js';
import { boardBoxes, boardCards, itemLinks, items } from './schema.js';
import { PanelNotFoundError } from './command-service.js';
import { getWorkspace } from './repo.js';
import { boardLineOf, lineKindsOf, linesOfTheBoard } from './links.js';
import { listStageLists } from './stages.js';
import { isLiveWhiteboard, panelWithItsDashboard } from './whiteboard-panels.js';
import { inBatchesOf } from '../domain/statements.js';
import type { WhiteboardRead } from '../domain/whiteboard-read.js';

/**
 * One whiteboard as a connected app reads it ("Whiteboard Panels over MCP", issue
 * 2298), bounded by the board and not by the Workspace: its boxes, cards, free
 * lines and Items through the per-board indexes (`board_boxes_tenant_panel`,
 * `board_cards_tenant_panel`, `board_lines_tenant_panel`), and the links among
 * those Items from each Item's own end (`item_links_tenant_from`,
 * `item_links_tenant_to`), where the Workspace's read slices every board and every
 * open Item. **A Panel that is not a live whiteboard of this account is not
 * found**, as a Panel deleted and one never held are the same answer.
 */
export function readWhiteboard(db: AccountDb, tenantId: string, panelId: string): WhiteboardRead {
  const panel = panelWithItsDashboard(db, tenantId, panelId);
  if (!panel || !isLiveWhiteboard(panel) || !getWorkspace(db, tenantId, panel.workspaceId)) throw new PanelNotFoundError(panelId);

  const boxes: BoardBox[] = db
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
    .from(boardBoxes)
    .where(and(eq(boardBoxes.tenantId, tenantId), eq(boardBoxes.panelId, panelId), isNull(boardBoxes.deletedAt)))
    .orderBy(asc(boardBoxes.createdAt), asc(boardBoxes.id))
    .all()
    .map((row) => ({ ...row, colour: row.colour as Swatch | null }));

  const cardRows = db
    .select({ id: boardCards.id, panelId: boardCards.panelId, itemId: boardCards.itemId, boxId: boardCards.boxId, x: boardCards.x, y: boardCards.y })
    .from(boardCards)
    .where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.panelId, panelId), isNull(boardCards.deletedAt)))
    .orderBy(asc(boardCards.createdAt), asc(boardCards.id))
    .all();

  const itemIds = [...new Set(cardRows.map((card) => card.itemId))];
  const itemRows = inBatchesOf(itemIds, 2).flatMap((batch) =>
    db
      .select({
        id: items.id,
        title: items.title,
        startedAt: items.startedAt,
        completedAt: items.completedAt,
        stageId: items.stageId,
        endingId: items.endingId,
        deletedAt: items.deletedAt,
      })
      .from(items)
      .where(and(eq(items.tenantId, tenantId), inArray(items.id, batch)))
      .all(),
  );
  const itemOf = new Map(itemRows.map((row) => [row.id, row]));
  const lists = listStageLists(db, tenantId, panel.workspaceId);
  const cards = cardRows.flatMap((card) => {
    const item = itemOf.get(card.itemId);
    // A dismissed Item's cards are off every board, so this only guards a row read between two writes.
    if (!item || item.deletedAt !== null) return [];
    return [{ ...card, title: item.title, status: itemStatusLabel(item as Pick<Item, 'startedAt' | 'completedAt' | 'stageId' | 'endingId'>, lists) }];
  });

  const onTheBoard = new Set(cards.map((card) => card.itemId));
  const kinds = lineKindsOf(db, tenantId, panel.workspaceId);
  const live = new Set(kinds.map((kind) => kind.id));
  const related = fixedLineKindId(panel.workspaceId, 'related');
  const found = new Map<string, ItemLink>();
  for (const [end, other] of [
    [itemLinks.fromItemId, 'toItemId'],
    [itemLinks.toItemId, 'fromItemId'],
  ] as const) {
    for (const batch of inBatchesOf([...onTheBoard], 2)) {
      const rows = db
        .select({ id: itemLinks.id, fromItemId: itemLinks.fromItemId, toItemId: itemLinks.toItemId, kindId: itemLinks.kindId, label: itemLinks.label })
        .from(itemLinks)
        .where(and(eq(itemLinks.tenantId, tenantId), isNull(itemLinks.deletedAt), inArray(end, batch)))
        .all();
      for (const row of rows) {
        // Both Items have a card here; one whose kind was deleted is *Related*, as the Workspace's read says.
        if (onTheBoard.has(row[other])) found.set(row.id, { ...row, kindId: live.has(row.kindId) ? row.kindId : related });
      }
    }
  }
  const links = [...found.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const lines = linesOfTheBoard(db, tenantId, panelId).all().map(boardLineOf);
  const cardWidth = cardWidthFor(panelCardSizeSchema.safeParse(panel.cardSize).data);
  return { panelId, name: panel.name, workspaceId: panel.workspaceId, cardWidth, boxes, cards, links, lines, lineKinds: kinds };
}
