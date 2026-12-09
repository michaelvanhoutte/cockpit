import { BOARD_REMOVAL_AT_MOST, type BoardBox, type BoardCard, type BoardLine, type ItemLink } from '@cockpit/shared/board';

/**
 * Delete on a board's selection ("Whiteboard: Delete does nothing on several
 * selected cards, boxes and lines…", issue 2058): what the key names, what it
 * takes, and what the undo bar says about it, decided here from the board's own
 * rows so the screen and the tests read the same answer.
 */

/** The ids one *remove from board* names, which its *restore to board* names again. */
export interface Removal {
  cardIds: string[];
  boxIds: string[];
  linkIds: string[];
  lineIds: string[];
}

/** The rows a board draws, which a removal is read against. */
export interface BoardRows {
  cards: BoardCard[];
  boxes: BoardBox[];
  links: ItemLink[];
  lines: BoardLine[];
}

/** What a removal took off the board, row by row: the card of a box deleted and the boxes inside it included. */
export interface Taken {
  cards: BoardCard[];
  boxes: BoardBox[];
  links: ItemLink[];
  lines: BoardLine[];
}

/** How many things one Delete may name: the command's own bound. */
export const DELETE_AT_MOST = BOARD_REMOVAL_AT_MOST;

export const howManyNamed = (removal: Removal): number => removal.cardIds.length + removal.boxIds.length + removal.linkIds.length + removal.lineIds.length;

/** What the board selects: its cards and boxes by the flow's nodes, its arrows and free lines beside them. Only what the board still draws. */
export function removalOfSelection(
  board: Pick<BoardRows, 'cards' | 'boxes' | 'lines'>,
  selected: { nodeIds: readonly string[]; linkIds: Iterable<string>; lineIds: Iterable<string> },
  linksDrawn: ReadonlySet<string>,
): Removal {
  const nodes = new Set(selected.nodeIds);
  return {
    cardIds: board.cards.filter((card) => nodes.has(card.id)).map((card) => card.id),
    boxIds: board.boxes.filter((box) => nodes.has(box.id)).map((box) => box.id),
    linkIds: [...selected.linkIds].filter((id) => linksDrawn.has(id)),
    lineIds: [...selected.lineIds].filter((id) => board.lines.some((line) => line.id === id)),
  };
}

/**
 * What a removal takes off the whiteboard Panel: the cards named, the boxes named
 * with every box inside them to any depth and every card in any of them, the
 * links and the free lines. A link is on no board of its own, so it is taken
 * wherever it is drawn.
 */
export function whatRemovalTakes(board: BoardRows, panelId: string, removal: Pick<Removal, 'cardIds' | 'boxIds' | 'linkIds' | 'lineIds'>): Taken {
  const here = board.boxes.filter((box) => box.panelId === panelId);
  const gone = new Set(here.filter((box) => removal.boxIds.includes(box.id)).map((box) => box.id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const box of here) {
      if (box.parentBoxId && gone.has(box.parentBoxId) && !gone.has(box.id)) {
        gone.add(box.id);
        grew = true;
      }
    }
  }
  const named = new Set(removal.cardIds);
  return {
    boxes: here.filter((box) => gone.has(box.id)),
    cards: board.cards.filter((card) => card.panelId === panelId && (named.has(card.id) || (card.boxId !== null && gone.has(card.boxId)))),
    links: board.links.filter((link) => removal.linkIds.includes(link.id)),
    lines: board.lines.filter((line) => line.panelId === panelId && removal.lineIds.includes(line.id)),
  };
}

/**
 * The undo bar's line for what went, leaving out a kind with none: "1 box deleted, 6 cards taken off, 2 lines removed". A card
 * files its Item, so taking off its last one puts the Item in the Inbox, which the line says ("Whiteboard Panels: placing an Item
 * on one files nothing…", issue 2281): the one Item by its title, several by their number.
 */
export function whatWentSaid(taken: Taken, backInTheInbox: readonly string[] = []): string {
  const lines = taken.links.length + taken.lines.length;
  const parts = [
    taken.boxes.length > 0 ? `${taken.boxes.length} ${taken.boxes.length === 1 ? 'box' : 'boxes'} deleted` : null,
    taken.cards.length > 0 ? `${taken.cards.length} ${taken.cards.length === 1 ? 'card' : 'cards'} taken off` : null,
    lines > 0 ? `${lines} ${lines === 1 ? 'line' : 'lines'} removed` : null,
    backInTheInbox.length === 1 ? `“${backInTheInbox[0]}” back in the Inbox` : backInTheInbox.length > 1 ? `${backInTheInbox.length} items back in the Inbox` : null,
  ].filter((part): part is string => part !== null);
  return parts.join(', ');
}

/** The undo bar's line for a selection over the bound, which nothing was sent for. */
export const tooManySaid = (named: number): string => `${named} things are selected. Select ${DELETE_AT_MOST} or fewer to delete them at once.`;

/**
 * Whether Delete or Backspace removes the board's selection now: with keyboard
 * focus on this board, nothing typed into, no window or menu open over it, a board
 * that can be edited and something selected on it. Held with a modifier, it is
 * another key's.
 */
export function deleteKeyActs(press: {
  key: string;
  modified: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  typing: boolean;
  windowOpen: boolean;
  focusOnBoard: boolean;
  readOnly: boolean;
  named: number;
}): boolean {
  if (press.key !== 'Delete' && press.key !== 'Backspace') return false;
  if (press.modified || press.repeat || press.defaultPrevented || press.typing || press.windowOpen || !press.focusOnBoard || press.readOnly) return false;
  return press.named > 0;
}

/** What `sendRemoval` needs of the board: how to send, to say something, to remember what was removed, and to make a command's envelope. */
export interface RemovalDeps {
  send: (change: never) => Promise<unknown>;
  offerToUndo: (offer: { what: string; unlessRefused?: Promise<unknown>; undo?: () => Promise<unknown> }) => void;
  setLine: (line: string | null) => void;
  why: (failure: unknown) => string;
  remember: (restoreCommandId: string, taken: Taken) => void;
  envelope: () => { commandId: string; issuedAt: string; workspaceId: string };
}

/**
 * Sends one *remove from board* and offers its one Undo. Refused, the screen draws it all back and the board's own line says why, as it does for
 * a card that could not be placed, so it never replaces a later change's Undo on the bar. The Undo names the stamp this removal carried
 * (`removedAt`), so it brings back only what this removal took.
 */
export function sendRemoval(deps: RemovalDeps, rows: BoardRows, panelId: string, removal: Removal, backInTheInbox: readonly string[] = []): void {
  const taken = whatRemovalTakes(rows, panelId, removal);
  const removeEnvelope = deps.envelope();
  const answer = (deps.send as (change: unknown) => Promise<unknown>)({ name: 'remove_from_board', payload: { ...removeEnvelope, panelId, ...removal } });
  answer.catch((failure: unknown) => deps.setLine(`Nothing was deleted. ${deps.why(failure)}`));
  deps.offerToUndo({
    what: whatWentSaid(taken, backInTheInbox),
    unlessRefused: answer,
    undo: () => {
      const restore = deps.envelope();
      // Drawn back at once from what this tab removed, ahead of the answer.
      deps.remember(restore.commandId, taken);
      return (deps.send as (change: unknown) => Promise<unknown>)({
        name: 'restore_to_board',
        payload: { ...restore, panelId, ...removal, removedAt: removeEnvelope.issuedAt },
      });
    },
  });
}

/** Where a box's top left corner is on the board, through the boxes it sits in, as far as the rows given hold them. */
function originOf(boxes: readonly BoardBox[], boxId: string): { x: number; y: number } {
  let [x, y] = [0, 0];
  const seen = new Set<string>();
  for (let at: string | null = boxId; at !== null && !seen.has(at); ) {
    seen.add(at);
    const box = boxes.find((one) => one.id === at);
    if (!box) break;
    x += box.x;
    y += box.y;
    at = box.parentBoxId;
  }
  return { x, y };
}

/**
 * Brings a removal's rows back into the board's rows as the server will, as far as the copy can tell: a card whose Item has another card on that board
 * stays off, a link whose Item is gone or that is made again stays off, and a box or card goes inside its parent box where that is drawn, else on
 * open space where it was drawn, its place being its parent's. The read after corrects what the server decides otherwise (an Item dismissed or in the Inbox meanwhile).
 */
export function withRestored(board: BoardRows, taken: Taken, itemIds: ReadonlySet<string>): BoardRows {
  const known = [...board.boxes, ...taken.boxes];
  const boxes = [...board.boxes, ...taken.boxes.filter((box) => !board.boxes.some((one) => one.id === box.id))];
  const boxIds = new Set(boxes.map((box) => box.id));
  const cards = [...board.cards];
  for (const card of taken.cards) {
    if (cards.some((one) => one.id === card.id || (one.panelId === card.panelId && one.itemId === card.itemId))) continue;
    if (card.boxId !== null && !boxIds.has(card.boxId)) {
      const origin = originOf(known, card.boxId);
      cards.push({ ...card, boxId: null, x: card.x + origin.x, y: card.y + origin.y });
    } else cards.push(card);
  }
  const links = [...board.links];
  for (const link of taken.links) {
    if (!itemIds.has(link.fromItemId) || !itemIds.has(link.toItemId)) continue;
    if (links.some((one) => one.id === link.id || (one.fromItemId === link.fromItemId && one.toItemId === link.toItemId && one.kindId === link.kindId))) continue;
    links.push(link);
  }
  const lines = [...board.lines, ...taken.lines.filter((line) => !board.lines.some((one) => one.id === line.id))];
  return {
    boxes: boxes.map((box) => {
      if (box.parentBoxId === null || boxIds.has(box.parentBoxId)) return box;
      const origin = originOf(known, box.parentBoxId);
      return { ...box, parentBoxId: null, x: box.x + origin.x, y: box.y + origin.y };
    }),
    cards,
    links,
    lines,
  };
}
