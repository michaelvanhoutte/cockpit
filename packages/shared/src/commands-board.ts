import { z } from 'zod';
import {
  commandEnvelopeSchema,
  deleteDashboardSchema,
  deletePanelSchema,
  moveItemToPanelSchema,
  removeChildSchema,
  removeItemFromPanelSchema,
  setDismissedSchema,
} from './commands.js';
import {
  BOARD_REMOVAL_AT_MOST,
  CARDS_PUT_BACK_AT_ONCE,
  HELD_LINES_AT_ONCE,
  boardCoordinateSchema,
  boxLabelSchema,
  boxSizeSchema,
  dashboardViewSchema,
  lineEndSideSchema,
  lineKindNameSchema,
  lineLabelSchema,
  lineStyleSchema,
  splitShareSchema,
} from './domain/board.js';
import { swatchSchema } from './domain/swatches.js';

/**
 * The commands a whiteboard sends ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829), registered beside `commandSchemas` but
 * kept in an entry point of their own (`@cockpit/shared/board-commands`),
 * outside the package's index, for the reason `commands-combine.ts` gives.
 * Every id is made by the tab, as a new Item's is, so a resend names the same
 * row.
 */

/**
 * The whiteboard Panel a card, box or free line goes on ("Whiteboard Panels:
 * the whiteboard is a pane every Dashboard carries…", issue 1917). **Optional
 * only so a tab of the release before is answered in words**: it named the
 * Dashboard instead, which is stripped, and a change without a Panel is refused
 * saying Cockpit was updated, where a missing field would be a bare validation
 * failure. Every tab of this release sends it.
 */
const boardPanelId = z.uuid().optional();

/**
 * place_card — an Item dragged onto a whiteboard Panel becomes a card there.
 * Refused for an Item in the Inbox, which has to be filed on a Panel or put
 * inside an Item first. An Item already on that
 * board keeps the card it has: nothing is written, and the answer is not
 * applied. Files nothing.
 */
export const placeCardSchema = commandEnvelopeSchema.extend({
  cardId: z.uuid(),
  panelId: boardPanelId,
  itemId: z.uuid(),
  /** The box of that board it lands in, or null for open space. */
  boxId: z.uuid().nullable(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
});
export type PlaceCardCommand = z.infer<typeof placeCardSchema>;

/** move_card — a card dragged to a new place, into a box of its board or out onto open space. */
export const moveCardSchema = commandEnvelopeSchema.extend({
  cardId: z.uuid(),
  boxId: z.uuid().nullable(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
});
export type MoveCardCommand = z.infer<typeof moveCardSchema>;

/** take_card_off — a card taken off its board, the Item untouched; the Undo of placing one. Already off is as good as done. */
export const takeCardOffSchema = commandEnvelopeSchema.extend({ cardId: z.uuid() });
export type TakeCardOffCommand = z.infer<typeof takeCardOffSchema>;

/**
 * put_cards_back — cards taken off brought back where they were: the Undo of
 * taking one off, and the other half of the Undo of a change sent with
 * `takeCardsOff`, sent after the changes that give the Item its place back.
 * A card whose Item is in the Inbox or dismissed, whose Panel is gone, or
 * whose Item has another card on that board by now stays off; one whose box is
 * gone comes back on open space. Applied where any came back.
 */
export const putCardsBackSchema = commandEnvelopeSchema.extend({
  cardIds: z.array(z.uuid()).min(1).max(CARDS_PUT_BACK_AT_ONCE),
});
export type PutCardsBackCommand = z.infer<typeof putCardsBackSchema>;

/** draw_box — **Draw box**: a box with a name and a colour, on open space or inside another box of the same board. */
export const drawBoxSchema = commandEnvelopeSchema.extend({
  boxId: z.uuid(),
  panelId: boardPanelId,
  parentBoxId: z.uuid().nullable(),
  label: boxLabelSchema,
  colour: swatchSchema.nullable(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
  w: boxSizeSchema,
  h: boxSizeSchema,
});
export type DrawBoxCommand = z.infer<typeof drawBoxSchema>;

/** move_box — a box dragged, with what it holds, to a new place: into another box of its board, never into itself or one it holds, or onto open space. */
export const moveBoxSchema = commandEnvelopeSchema.extend({
  boxId: z.uuid(),
  parentBoxId: z.uuid().nullable(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
});
export type MoveBoxCommand = z.infer<typeof moveBoxSchema>;

/** resize_box — a box's new frame: a corner dragged moves its top left as well as its size. */
export const resizeBoxSchema = commandEnvelopeSchema.extend({
  boxId: z.uuid(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
  w: boxSizeSchema,
  h: boxSizeSchema,
});
export type ResizeBoxCommand = z.infer<typeof resizeBoxSchema>;

/** rename_box — the name typed in a box's header. */
export const renameBoxSchema = commandEnvelopeSchema.extend({ boxId: z.uuid(), label: boxLabelSchema });
export type RenameBoxCommand = z.infer<typeof renameBoxSchema>;

/** set_box_colour — one of the eight swatches, or null for *None*. */
export const setBoxColourSchema = commandEnvelopeSchema.extend({ boxId: z.uuid(), colour: swatchSchema.nullable() });
export type SetBoxColourCommand = z.infer<typeof setBoxColourSchema>;

/** set_box_collapsed — *Collapse* to its header, or *Expand*. */
export const setBoxCollapsedSchema = commandEnvelopeSchema.extend({ boxId: z.uuid(), collapsed: z.boolean() });
export type SetBoxCollapsedCommand = z.infer<typeof setBoxCollapsedSchema>;

/** delete_box — *Delete box…*: the box, every box inside it to any depth and every card in any of them leave the board; the Items are untouched. */
export const deleteBoxSchema = commandEnvelopeSchema.extend({ boxId: z.uuid() });
export type DeleteBoxCommand = z.infer<typeof deleteBoxSchema>;

/**
 * restore_box — the Undo of `delete_box`: the box and everything that one
 * delete took with it come back, inside its parent box where that is still
 * there, else on open space. A card whose Item has since gone to the Inbox, been
 * dismissed or been placed again on that board stays off.
 */
export const restoreBoxSchema = commandEnvelopeSchema.extend({ boxId: z.uuid() });
export type RestoreBoxCommand = z.infer<typeof restoreBoxSchema>;

/** set_dashboard_view — one of the four layouts the Dashboard bar had before a whiteboard was a Panel: sent only by a tab of the release before, and refused saying Cockpit was updated (issue 1917). */
export const setDashboardViewSchema = commandEnvelopeSchema.extend({ dashboardId: z.string().min(1), view: dashboardViewSchema });
export type SetDashboardViewCommand = z.infer<typeof setDashboardViewSchema>;

/** set_dashboard_split — where the divider between the Panels and the whiteboard was let go: refused as `set_dashboard_view` is (issue 1917). */
export const setDashboardSplitSchema = commandEnvelopeSchema.extend({ dashboardId: z.string().min(1), splitShare: splitShareSchema });
export type SetDashboardSplitCommand = z.infer<typeof setDashboardSplitSchema>;

/**
 * link_items — a link drawn from one card's dot to another's ("Brainstorming:
 * the whiteboard can't show how Items connect", issue 1831): between two Items
 * of the Workspace, of one of its kinds. Refused for an Item linked to itself,
 * one of another Workspace or none yet, and a dismissed one. A link sent again,
 * or the same two Items already linked that way by that kind, writes nothing.
 *
 * The whiteboard Panel it was drawn on and the side of each Item's dot it was
 * drawn from and to, or null for an end let go away from a dot ("Whiteboard
 * lines: a link ignores the dots it was drawn between…", issue 2067), kept for
 * that board only. A Panel that is not a live whiteboard holding both Items
 * refuses the link. A tab of the release before sends none of them: no side is
 * kept, and the link is drawn facing, as it was.
 */
export const linkItemsSchema = commandEnvelopeSchema
  .extend({
    linkId: z.uuid(),
    fromItemId: z.uuid(),
    toItemId: z.uuid(),
    kindId: z.string().min(1),
    panelId: z.uuid().optional(),
    fromSide: lineEndSideSchema.nullable().optional(),
    toSide: lineEndSideSchema.nullable().optional(),
  })
  .refine((cmd) => cmd.fromItemId !== cmd.toItemId, { message: 'An Item can’t be linked to itself.', path: ['toItemId'] })
  .refine((cmd) => cmd.panelId !== undefined || (cmd.fromSide == null && cmd.toSide == null), { message: 'Name the whiteboard its sides are kept on.', path: ['panelId'] });
export type LinkItemsCommand = z.infer<typeof linkItemsSchema>;

/** Which end of a link: the Item it is drawn from, or to. */
export const linkEndSchema = z.enum(['from', 'to']);
export type LinkEnd = z.infer<typeof linkEndSchema>;

/**
 * move_link_end — one end of a selected link dragged by its grip on one
 * whiteboard Panel (issue 2067): let go on another dot of the same Item, only
 * that board's side changes; on another Item's dot, the link joins that Item,
 * keeping its id, kind and label, and the side is held there. `side` null keeps
 * no side, which only an Undo sends. Refused onto the other end's Item, onto an
 * Item already linked to the other end that way by the link's kind, onto a
 * dismissed Item or one of another Workspace, on a board that does not hold
 * both Items, and on a removed link. Its Undo is the same change with the old
 * Item and side.
 */
export const moveLinkEndSchema = commandEnvelopeSchema.extend({
  linkId: z.uuid(),
  panelId: z.uuid(),
  end: linkEndSchema,
  itemId: z.uuid(),
  side: lineEndSideSchema.nullable(),
});
export type MoveLinkEndCommand = z.infer<typeof moveLinkEndSchema>;

/** set_link_kind — a link given another of the Workspace's kinds. */
export const setLinkKindSchema = commandEnvelopeSchema.extend({ linkId: z.uuid(), kindId: z.string().min(1) });
export type SetLinkKindCommand = z.infer<typeof setLinkKindSchema>;

/** set_link_label — a link's own label, drawn in place of its kind's name; empty is none. */
export const setLinkLabelSchema = commandEnvelopeSchema.extend({ linkId: z.uuid(), label: lineLabelSchema });
export type SetLinkLabelCommand = z.infer<typeof setLinkLabelSchema>;

/** unlink_items — *Remove link*; already removed is as good as done. */
export const unlinkItemsSchema = commandEnvelopeSchema.extend({ linkId: z.uuid() });
export type UnlinkItemsCommand = z.infer<typeof unlinkItemsSchema>;

/** restore_link — the Undo of `unlink_items`: back, unless either Item has been dismissed or the two are linked that way again. */
export const restoreLinkSchema = commandEnvelopeSchema.extend({ linkId: z.uuid() });
export type RestoreLinkCommand = z.infer<typeof restoreLinkSchema>;

const lineKindFields = { name: lineKindNameSchema, style: lineStyleSchema, colour: swatchSchema, arrow: z.boolean() };

/** add_line_kind — *+ New kind…*: a name no live kind of the Workspace has, whatever its capitals. */
export const addLineKindSchema = commandEnvelopeSchema.extend({ kindId: z.uuid(), ...lineKindFields });
export type AddLineKindCommand = z.infer<typeof addLineKindSchema>;

/** edit_line_kind — an added kind renamed or redrawn; *Leads to* and *Related* are refused. */
export const editLineKindSchema = commandEnvelopeSchema.extend({ kindId: z.string().min(1), ...lineKindFields });
export type EditLineKindCommand = z.infer<typeof editLineKindSchema>;

/** delete_line_kind — an added kind deleted, its links *Related* from then on; *Leads to* and *Related* are refused. */
export const deleteLineKindSchema = commandEnvelopeSchema.extend({ kindId: z.string().min(1) });
export type DeleteLineKindCommand = z.infer<typeof deleteLineKindSchema>;

/** restore_line_kind — the Undo of `delete_line_kind`: back, with its links, unless a live kind has its name by now. */
export const restoreLineKindSchema = commandEnvelopeSchema.extend({ kindId: z.string().min(1) });
export type RestoreLineKindCommand = z.infer<typeof restoreLineKindSchema>;

/**
 * The dot a free line's end is held to, as a change names it ("Whiteboard lines: a
 * free line drawn to a card's dot is left behind when the card moves…", issue
 * 2066): a card or box of the line's board, the Item inside that card's unfolded
 * card or null, and the side. One naming anything not of that board is refused.
 */
export const heldEndCommandSchema = z.object({ on: z.uuid(), inside: z.uuid().nullable(), side: lineEndSideSchema });

/**
 * draw_line (**Draw line**): a free line between two points of one whiteboard
 * Panel, with an optional label, and each end held to the dot it was drawn to or
 * loose. A tab of the release before sends no held ends: both are loose.
 */
export const drawLineSchema = commandEnvelopeSchema.extend({
  lineId: z.uuid(),
  panelId: boardPanelId,
  x1: boardCoordinateSchema,
  y1: boardCoordinateSchema,
  x2: boardCoordinateSchema,
  y2: boardCoordinateSchema,
  label: lineLabelSchema,
  start: heldEndCommandSchema.nullable().optional(),
  end: heldEndCommandSchema.nullable().optional(),
});
export type DrawLineCommand = z.infer<typeof drawLineSchema>;

/** Which end of a free line: where it was drawn from, or to. */
const lineEndSchema = z.enum(['start', 'end']);

/**
 * move_line_end: one end of a selected free line dragged by its grip: its new
 * point, and the dot it is held to there or none. The line keeps its id and
 * label; the Undo is the same change with the end's old point and dot.
 */
export const moveLineEndSchema = commandEnvelopeSchema.extend({
  lineId: z.uuid(),
  end: lineEndSchema,
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
  held: heldEndCommandSchema.nullable(),
});
export type MoveLineEndCommand = z.infer<typeof moveLineEndSchema>;

/** The side one held end shows once its card or box was let go, and where that dot is. */
const sideKeptSchema = z.object({ side: lineEndSideSchema, x: boardCoordinateSchema, y: boardCoordinateSchema });

/**
 * hold_ends: sent behind a drag: each free line of one whiteboard Panel with an
 * end held to what the drag moved keeps the side that end showed facing the other
 * end (or its own, for a line between two dots of one card, box or Item), and its
 * point there. A line removed meanwhile, or an end no longer held, is
 * left as it is; a line not on that Panel refuses the whole change.
 *
 * `links` does the same for the links held to what the drag moved, on that
 * board only (issue 2067): each named side is kept where that end has a side
 * held there already; a link removed meanwhile is left as it is, and one of
 * another Workspace refuses the whole change. A tab of the release before sends
 * no `links`. At most `HELD_LINES_AT_ONCE` lines and links together; a drag
 * holding more sends several.
 */
export const holdEndsSchema = commandEnvelopeSchema
  .extend({
    panelId: z.uuid(),
    lines: z
      .array(
        z
          .object({ lineId: z.uuid(), start: sideKeptSchema.optional(), end: sideKeptSchema.optional() })
          .refine((line) => line.start !== undefined || line.end !== undefined, { message: 'Name at least one end.', path: ['start'] }),
      )
      .max(HELD_LINES_AT_ONCE),
    links: z
      .array(
        z
          .object({ linkId: z.uuid(), from: lineEndSideSchema.optional(), to: lineEndSideSchema.optional() })
          .refine((link) => link.from !== undefined || link.to !== undefined, { message: 'Name at least one end.', path: ['from'] }),
      )
      .max(HELD_LINES_AT_ONCE)
      .optional(),
  })
  .refine((cmd) => cmd.lines.length + (cmd.links?.length ?? 0) >= 1 && cmd.lines.length + (cmd.links?.length ?? 0) <= HELD_LINES_AT_ONCE, {
    message: `Name between 1 and ${HELD_LINES_AT_ONCE} lines and links.`,
    path: ['lines'],
  });
export type HoldEndsCommand = z.infer<typeof holdEndsSchema>;

/** set_line_label — a free line's label typed; empty is none. */
export const setLineLabelSchema = commandEnvelopeSchema.extend({ lineId: z.uuid(), label: lineLabelSchema });
export type SetLineLabelCommand = z.infer<typeof setLineLabelSchema>;

/** delete_line — *Remove line*; already removed is as good as done. */
export const deleteLineSchema = commandEnvelopeSchema.extend({ lineId: z.uuid() });
export type DeleteLineCommand = z.infer<typeof deleteLineSchema>;

/** restore_line — the Undo of `delete_line`, while its whiteboard Panel is there. */
export const restoreLineSchema = commandEnvelopeSchema.extend({ lineId: z.uuid() });
export type RestoreLineCommand = z.infer<typeof restoreLineSchema>;

/** A board selection's ids by kind, as `remove_from_board` and `restore_to_board` name them. */
const selectionFields = {
  panelId: z.uuid(),
  cardIds: z.array(z.uuid()),
  boxIds: z.array(z.uuid()),
  linkIds: z.array(z.uuid()),
  lineIds: z.array(z.uuid()),
};

/** One thing at least and `BOARD_REMOVAL_AT_MOST` at most, all kinds together. */
const withinTheBound = (cmd: { cardIds: unknown[]; boxIds: unknown[]; linkIds: unknown[]; lineIds: unknown[] }) => {
  const all = cmd.cardIds.length + cmd.boxIds.length + cmd.linkIds.length + cmd.lineIds.length;
  return all >= 1 && all <= BOARD_REMOVAL_AT_MOST;
};

/**
 * remove_from_board — **Delete** on a board's selection ("Whiteboard: Delete
 * does nothing on several selected cards, boxes and lines…", issue 2058): the
 * cards taken off, the boxes deleted with everything inside them and the links
 * and free lines removed, all of one whiteboard Panel, in one transaction under
 * one stamp. An id already removed is as good as done; an id not on that Panel
 * of that Workspace, a link not between that Workspace's Items or a Panel that is
 * not live refuses the whole change. At most `BOARD_REMOVAL_AT_MOST` ids in all.
 */
export const removeFromBoardSchema = commandEnvelopeSchema.extend(selectionFields).refine(withinTheBound, { message: `Name between 1 and ${BOARD_REMOVAL_AT_MOST} things to remove.`, path: ['cardIds'] });
export type RemoveFromBoardCommand = z.infer<typeof removeFromBoardSchema>;

/**
 * restore_to_board — the Undo of `remove_from_board`, with the same ids and the
 * `issuedAt` that removal carried as `removedAt`: it brings back only what
 * carries that stamp, so a card, box, arrow or line someone else took off before
 * the Delete stays off. Each kind's own Undo rule applies as well, boxes first (a
 * box inside another comes after it), then cards, links and lines: a card whose
 * Item is in the Inbox, dismissed or on that board again stays off, and so does a
 * link to a dismissed Item or one made again.
 */
export const restoreToBoardSchema = commandEnvelopeSchema.extend({ ...selectionFields, removedAt: z.iso.datetime() }).refine(withinTheBound, {
  message: `Name between 1 and ${BOARD_REMOVAL_AT_MOST} things to restore.`,
  path: ['cardIds'],
});
export type RestoreToBoardCommand = z.infer<typeof restoreToBoardSchema>;

/**
 * Whether a change that would leave an Item in the Inbox while it has cards
 * takes those cards off every board as well (an Item in the Inbox is never on a
 * whiteboard). Absent or false, such a change is refused naming the Items and
 * the Dashboards of their whiteboard Panels (`onWhiteboardsRefusalSchema`), which is what a tab of the
 * release before gets; true, the cards come off in the same step. A change
 * leaving no such Item ignores it.
 */
const takeCardsOff = { takeCardsOff: z.boolean().optional() };

/**
 * The changes that can leave an Item in the Inbox, each with `takeCardsOff`:
 * taking it off its last Panel, *Move to…* Inbox, taking it out of its last
 * parent, deleting the Panel or the Dashboard it was last filed on, and
 * dismissing the Item that last held it (dismissing an Item takes its own cards
 * off without asking, and bringing it back puts them back). Mounted in place of
 * the plain ones (`apps/api/src/http/app.ts`); a selection sends one per Item.
 */
export const takingCardsOffSchemas = {
  move_item_to_panel: moveItemToPanelSchema.safeExtend(takeCardsOff),
  remove_item_from_panel: removeItemFromPanelSchema.safeExtend(takeCardsOff),
  remove_child: removeChildSchema.safeExtend(takeCardsOff),
  set_dismissed: setDismissedSchema.safeExtend(takeCardsOff),
  delete_panel: deletePanelSchema.safeExtend(takeCardsOff),
  delete_dashboard: deleteDashboardSchema.safeExtend(takeCardsOff),
} as const;

export const boardCommandSchemas = {
  place_card: placeCardSchema,
  move_card: moveCardSchema,
  take_card_off: takeCardOffSchema,
  put_cards_back: putCardsBackSchema,
  draw_box: drawBoxSchema,
  move_box: moveBoxSchema,
  resize_box: resizeBoxSchema,
  rename_box: renameBoxSchema,
  set_box_colour: setBoxColourSchema,
  set_box_collapsed: setBoxCollapsedSchema,
  delete_box: deleteBoxSchema,
  restore_box: restoreBoxSchema,
  set_dashboard_view: setDashboardViewSchema,
  set_dashboard_split: setDashboardSplitSchema,
  link_items: linkItemsSchema,
  move_link_end: moveLinkEndSchema,
  set_link_kind: setLinkKindSchema,
  set_link_label: setLinkLabelSchema,
  unlink_items: unlinkItemsSchema,
  restore_link: restoreLinkSchema,
  add_line_kind: addLineKindSchema,
  edit_line_kind: editLineKindSchema,
  delete_line_kind: deleteLineKindSchema,
  restore_line_kind: restoreLineKindSchema,
  draw_line: drawLineSchema,
  move_line_end: moveLineEndSchema,
  hold_ends: holdEndsSchema,
  set_line_label: setLineLabelSchema,
  delete_line: deleteLineSchema,
  restore_line: restoreLineSchema,
  remove_from_board: removeFromBoardSchema,
  restore_to_board: restoreToBoardSchema,
  ...takingCardsOffSchemas,
} as const;
