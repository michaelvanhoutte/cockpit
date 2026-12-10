import type { BoardBox, BoardCard, BoardLine, ItemLink, LineKind } from '@cockpit/shared/board';

/**
 * What a connected app reads of one whiteboard ("Whiteboard Panels over MCP",
 * issue 2298): everything the board holds and nothing of any other board. A
 * card carries its Item's title and status as every screen names it, since the
 * app has no Items of its own to look them up in.
 *
 * **Only what the board draws**: a link is read only where both its Items have
 * a live card on this board, so one to an Item on another board, or a dismissed
 * Item (whose cards are off every board), is left out. Cards and links cover the
 * Items with a card of their own, not the children an unfolded card draws inside it. The line kinds are the
 * Workspace's, *Leads to* and *Related* first.
 */
export interface WhiteboardRead {
  panelId: string;
  name: string;
  workspaceId: string;
  /** How wide every card is drawn, from the Panel's card size (`cardWidthFor`, "Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302). */
  cardWidth: number;
  boxes: BoardBox[];
  cards: (BoardCard & { title: string; status: string })[];
  links: ItemLink[];
  lines: BoardLine[];
  lineKinds: LineKind[];
}
