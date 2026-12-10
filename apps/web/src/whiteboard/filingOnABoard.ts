import { filingsThatFile, itemLabel, parentIdsOf, childIdsOf, uuidv7, workspaceIsDecided, type FilingCard, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { refusalFrom, type CommandArgs } from '../api/queries';
import { putCardsBack } from '../cardsPutBack';
import { fetchedChunk, filedOrderOnPanel, howToFileSelected } from '../filing';
import { leavingWithOtherLists, otherListPanelIds } from '../stageLoss';
import type { Undoable } from '../undo';

/**
 * Filing onto a whiteboard from the two drags that reach one ("Whiteboard Panels: a drop on a whiteboard always adds a card
 * where other Panels ask Move or Add", issue 2282): **a row let go on the board**, and **a card let go on another Panel**.
 * A card is the filing, so each sends the one filing command every Panel takes (`move_item_to_panel`, `add_item_to_panel`),
 * with the card it writes where the Panel is a whiteboard, and offers one Undo that puts back what it left.
 */

/** Where a move takes an Item from: the Panels (none named: every one) and the parents it comes out of. */
export interface Leaving {
  panelIds: readonly string[];
  parentIds: readonly string[];
  /** Set where the Item is filed only on Panels this drop does not leave (a selection picked on another Dashboard): a move then keeps them, as an add. */
  keeps?: true;
}

export type FilingAnswer = 'file' | 'move' | 'add';

/** What the filing of one Item onto a board sends: a move, which takes it off what it leaves, or an add, which leaves every place. */
export function filingOntoABoard(
  base: { workspaceId: string; itemId: string; boardId: string },
  answer: FilingAnswer,
  card: FilingCard,
  leaving: Leaving,
  at: { commandId: string; issuedAt: string } = { commandId: uuidv7(), issuedAt: new Date().toISOString() },
): CommandArgs {
  const envelope = { ...at, workspaceId: base.workspaceId, itemId: base.itemId, panelId: base.boardId, order: [base.itemId], card, how: 'chosen' as const };
  if (answer === 'add' || leaving.keeps) return { name: 'add_item_to_panel', payload: envelope };
  return {
    name: 'move_item_to_panel',
    payload: {
      ...envelope,
      ...(leaving.panelIds.length > 0 ? { fromPanelIds: [...leaving.panelIds] } : {}),
      ...(leaving.parentIds.length > 0 ? { fromParentIds: [...leaving.parentIds] } : {}),
    },
  };
}

/** Whether an Item is somewhere a drop on `boardId` would leave: on a Panel, on another board or inside a parent. Where it is not, there is nothing to ask. */
export function isFiledElsewhere(data: WorkspaceSnapshot | undefined, itemId: string, boardId: string): boolean {
  if (!data) return false;
  const filed = filingsThatFile(data.filings, data.panels, data.whiteboards?.cards).some((filing) => filing.itemId === itemId && filing.panelId !== boardId);
  return filed || parentIdsOf(data.children ?? [], itemId).length > 0;
}

/** The cards an Item has on any board, which an Undo puts back where a move took them off. */
const cardsOf = (data: WorkspaceSnapshot | undefined, itemId: string) => (data?.whiteboards?.cards ?? []).filter((card) => card.itemId === itemId);

/**
 * What the undo bar says once the filings of a drop are answered, where any was refused: the Item, and why in the server's words,
 * as other refused changes say it. Nothing when every one landed; `nothingLanded` where none did, so no way back is offered.
 */
function saidWhenRefused(answers: readonly Promise<unknown>[], items: readonly Item[], verb: 'moved' | 'added', where: string) {
  return Promise.allSettled(answers).then((settled) => {
    const refused = settled.flatMap((one, at) => (one.status === 'rejected' ? [{ item: items[at]!, error: one.reason as unknown }] : []));
    if (refused.length === 0) return undefined;
    const why = refusalFrom({ error: refused[0]!.error });
    const tail = why ? `: ${why}` : '';
    const first = `“${itemLabel(refused[0]!.item)}” was not ${verb} to ${where}`;
    const what = refused.length === 1 ? `${first}${tail}` : `${refused.length} items were not ${verb} to ${where}${tail}`;
    return { what, ...(refused.length === settled.length ? { nothingLanded: true as const } : {}) };
  });
}

export interface BoardFilingDeps {
  workspaceId: string;
  send: (change: CommandArgs) => Promise<unknown>;
  latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
  offerToUndo: (change: Undoable) => void;
  data: WorkspaceSnapshot | undefined;
}

/** A box's frame, relative to the box it sits in. */
export interface BoxFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A box a drop had to grow to hold its card, from what it was to what it became ("Whiteboard: a card dropped over a box's edge…", issue 2295). */
export interface Grew {
  boxId: string;
  was: BoxFrame;
  now: BoxFrame;
}

/** One Item of a drop on a board: where its card goes and what a move leaves. */
export interface Dropped {
  item: Item;
  /** The box its card lands in, grown to hold it: sent as `resize_box` ahead of the filing, put back by Undo. */
  grew?: Grew;
  card: FilingCard;
  leaving: Leaving;
}

/**
 * Files what was let go on a board, answered *Move* (or filed from the Inbox, which has nothing to leave) or *Add*, and offers
 * one Undo for the lot: back inside the parents it left, back on the Panels it was on in their old orders, then the card off;
 * an add is the card off alone. **An Item belonging to no Workspace yet is filed for good**, so no way back is offered, as for any filing.
 */
export function fileOnABoard(d: BoardFilingDeps, boardId: string, boardName: string, asked: FilingAnswer, dropped: readonly Dropped[]): void {
  if (dropped.length === 0) return;
  // Where every Item only keeps what it is on, a move is an add, and is worded and undone as one.
  const answer: FilingAnswer = asked === 'move' && dropped.every(({ leaving }) => leaving.keeps) ? 'add' : asked;
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const before = new Map(
    dropped.map(({ item }) => [
      item.id,
      {
        panels: [...new Set((d.data?.filings ?? []).filter((filing) => filing.itemId === item.id).map((filing) => filing.panelId))].map((panelId) => ({
          panelId,
          order: filedOrderOnPanel(d.data?.filings ?? [], panelId),
        })),
        parents: parentIdsOf(d.data?.children ?? [], item.id).map((parentId) => ({ parentId, was: childIdsOf(d.data?.children ?? [], parentId) })),
        cards: cardsOf(d.data, item.id),
      },
    ]),
  );
  // A box grown by the drop is resized first: the first frame it had to the last it was given.
  const grown = growthOf(dropped);
  const growing = grown.map((one) => d.send({ name: 'resize_box', payload: { ...envelope(), boxId: one.boxId, ...one.now } }));
  for (const sent of growing) sent.catch(() => {});
  const answers = dropped.map(({ item, card, leaving }) => d.send(filingOntoABoard({ workspaceId: d.workspaceId, itemId: item.id, boardId }, answer, card, leaving)));
  for (const sent of answers) sent.catch(() => {});
  const decides = dropped.some(({ item }) => !workspaceIsDecided(item));
  const words = answer === 'add' ? 'added to' : 'moved to';
  const only = dropped.length === 1 ? dropped[0]!.item : null;
  d.offerToUndo({
    what: only ? `“${itemLabel(only)}” ${words} ${boardName}` : `${dropped.length} items ${words} ${boardName}`,
    ...(only ? { split: { title: `“${itemLabel(only)}”`, rest: ` ${words} ${boardName}` } } : {}),
    saidAfter: saidWhenRefused(answers, dropped.map(({ item }) => item), answer === 'add' ? 'added' : 'moved', boardName),
    ...(decides
      ? {}
      : {
          undo: async () => {
            const putting = { workspaceId: d.workspaceId, send: d.send, latest: d.latest };
            const back = await fetchedChunk(() => import('../puttingBack'));
            // Only what landed is put back: a refused Item was never moved, and a refused undo would end the rest.
            const settled = await Promise.allSettled(answers);
            for (const [at, { item, leaving }] of dropped.entries()) {
              if (settled[at]!.status === 'rejected') continue;
              const was = before.get(item.id)!;
              if (answer !== 'add' && !leaving.keeps) {
                // Inside its parents again first, then on its Panels, and the cards a move off a board took, before the new card goes.
                const left = was.parents.filter((one) => leaving.parentIds.includes(one.parentId));
                if (left.length > 0) await back.putBackInParentsAt(putting, item.id, left);
                if (was.panels.length > 0) await back.putItBackOn(putting, item, was.panels);
                const cardsOff = was.cards.filter((card) => card.panelId !== boardId && leaving.panelIds.includes(card.panelId));
                if (cardsOff.length > 0) await putCardsBack(d.send, d.workspaceId, cardsOff.map((card) => card.id));
              }
              await d.send({ name: 'remove_item_from_panel', payload: { ...envelope(), itemId: item.id, panelId: boardId } });
            }
            // Then each box the drop grew, to the frame it had.
            const resized = await Promise.allSettled(growing);
            for (const [at, one] of grown.entries()) {
              if (resized[at]!.status === 'fulfilled') await d.send({ name: 'resize_box', payload: { ...envelope(), boxId: one.boxId, ...one.was } });
            }
          },
        }),
  });
}

/** The boxes a drop grew, once each: the frame the first Item found it with and the last one left it. */
export function growthOf(dropped: readonly Dropped[]): Grew[] {
  const grown = new Map<string, Grew>();
  for (const { grew } of dropped) if (grew) grown.set(grew.boxId, { boxId: grew.boxId, was: grown.get(grew.boxId)?.was ?? grew.was, now: grew.now });
  return [...grown.values()];
}

/**
 * The Panels and parents a row let go on a board leaves, as the drop reads them: a lone row, the Panel and parent it was lifted from
 * (none where it was lifted from the Inbox or a Filter, which a move then takes off every Panel); a selection, the Panels of the
 * Dashboard it was picked on that hold it (`howToFileSelected`), and nothing to leave where it holds none.
 */
export function whatARowLeaves(
  data: WorkspaceSnapshot | undefined,
  itemId: string,
  boardId: string,
  from: { selectionDashboardId: string | null; panelId: string | null; parentId: string | null },
): Leaving {
  // A selection with nothing held to read it by is added, which loses nothing.
  if (from.selectionDashboardId !== null && !data) return { panelIds: [], parentIds: [], keeps: true };
  if (from.selectionDashboardId !== null && data) {
    const sent = howToFileSelected(data.filings, data.panels, from.selectionDashboardId, boardId, itemId);
    return sent.how === 'move' ? { panelIds: sent.fromPanelIds ?? [], parentIds: [] } : { panelIds: [], parentIds: [], keeps: true };
  }
  return { panelIds: from.panelId ? [from.panelId] : [], parentIds: from.parentId ? [from.parentId] : [] };
}

/**
 * A card let go on another Panel ("Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or
 * Add", issue 2282), answered *Move* or *Add*: the Item is filed there at the gap it was let go in, and a move names the board
 * the card came from, which takes the card off. Undo puts the card back first, so the Item is never in the Inbox between, then
 * takes the Item off the Panel again.
 */
export function fileCardOnAPanel(
  d: Omit<BoardFilingDeps, 'data'> & { data?: WorkspaceSnapshot | undefined },
  target: { panelId: string; name: string; order: readonly string[] },
  answer: 'move' | 'add',
  dropped: { item: Item; cardId: string; boardId: string },
): void {
  const { item } = dropped;
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const filing = { ...envelope(), itemId: item.id, panelId: target.panelId, order: [...target.order], how: 'chosen' as const };
  // A move leaves every Panel that follows another stage list than the target's too, or the server refuses it for ending on two.
  const leaves = leavingWithOtherLists(d.data, item.id, target.panelId, [dropped.boardId]) ?? [dropped.boardId];
  const otherListsWere = answer === 'add' ? [] : otherListPanelIds(d.data, item.id, target.panelId).map((panelId) => ({ panelId, order: filedOrderOnPanel(d.data?.filings ?? [], panelId) }));
  const sent = answer === 'add' ? d.send({ name: 'add_item_to_panel', payload: filing }) : d.send({ name: 'move_item_to_panel', payload: { ...filing, fromPanelIds: leaves } });
  sent.catch(() => {});
  const words = answer === 'add' ? 'added to' : 'moved to';
  d.offerToUndo({
    what: `“${itemLabel(item)}” ${words} ${target.name}`,
    split: { title: `“${itemLabel(item)}”`, rest: ` ${words} ${target.name}` },
    saidAfter: saidWhenRefused([sent], [item], answer === 'add' ? 'added' : 'moved', target.name),
    ...(workspaceIsDecided(item)
      ? {
          undo: async () => {
            if (answer === 'move') await putCardsBack(d.send, d.workspaceId, [dropped.cardId]);
            await d.send({ name: 'remove_item_from_panel', payload: { ...envelope(), itemId: item.id, panelId: target.panelId } });
            if (answer === 'move' && otherListsWere.length > 0) {
              const back = await fetchedChunk(() => import('../puttingBack'));
              await back.putItBackOn({ workspaceId: d.workspaceId, send: d.send, latest: d.latest }, item, otherListsWere);
            }
          },
        }
      : {}),
  });
}
