import { cardIdFor, childIdsOf, itemLabel, panelIsAWhiteboard, parentIdsOf, uuidv7, workspaceIsDecided, type Filing, type Item, type StageLoss } from '@cockpit/shared';
import { CommandRefused } from './api/client';
import { refusalFrom, type CommandArgs } from './api/queries';
import { putCardsBackAfter } from './cardsPutBack';
import {
  allAnswered,
  filedOrderOnPanel,
  howToFileSelected,
  ordersForFilingSeveral,
  unlessNoneLanded,
  type Answered,
  type HowToFileSelected,
} from './filing';
import { takesStatus } from './takesStatus';
import { askAboutStages } from './stageQuestion';
import { addGreyedFor, leavingWithOtherLists, lossesOf, otherListPanelIds, putStagesBack, stageLossLine } from './stageLoss';
import { putSeveralBack, putSeveralBackInParents, takeOffAgain, type LeftParent, type Putting, type WasOn } from './puttingBack';
import { dashboardOfScope, pickWhereItLands, scopeWhereItLands, updateSelection } from './selection';
import type { Undoable } from './undo';
// What these send is drawn ahead by it (`ChildrenDrawn`, drawnAhead.ts).
import './childrenDrawnAhead';

/**
 * Filing everything a selection holds onto one panel, or one more
 * ("Select several items, and file them all in one go", issue 169): the work
 * `useFilingSeveral` hands over when the question is answered or a selection is
 * dropped. Fetched on the first such gesture, so none of it is in the initial
 * bundle.
 */
export interface FilingSeveral {
  workspaceId: string;
  /** The dashboard being looked at. Null in the Inbox. */
  openDashboardId: string | null;
  /** Where the selection is held, which what moved leaves. */
  scope: string;
  send: (change: CommandArgs) => Promise<unknown>;
  /** The Workspace as the screen draws it now (`useLatestSnapshot`). */
  latest: Putting['latest'];
  offerToUndo: (change: Undoable) => void;
  nameOf: (panelId: string | null) => string;
  nextSteps: (moved: readonly Item[] | Promise<readonly Item[]>, panelId: string) => Pick<Undoable, 'show' | 'alsoShowOn'>;
  whereItIs: (item: Item, filings: readonly Filing[]) => WasOn[];
  setFiling: (on: boolean) => void;
  /** Why a filing stopped, said above the rows or in the selection's bar. */
  setRefusal: (why: string | null) => void;
  /** Closes the bar's Move to… question. */
  closeQuestion: () => void;
  /** Closes the question asked by the undo bar's Also show on…. */
  closeAdding: () => void;
}

/**
 * What each Item takes on landing, sent right after its own move and put back by the same Undo ("Board view: a card
 * only drags between its own board's columns: drag it as a row onto other Panels and Items, and take rows onto a column", issue 1930): a board column's status or stage. `moved` is that Item's
 * move, which what it sends waits behind. Null where there is nothing to send.
 */
export type AndThen = (item: Item, moved: Promise<unknown>) => Then | null;

/** What an Item took after its move: whether any of it landed, and the way to put what landed back. */
export interface Then {
  landed: Promise<boolean>;
  back: () => Promise<unknown>;
}

/**
 * Other Items of the same drop that were changed without being moved (a board's own cards, taking the column), which the one Undo and the one line on the bar cover too: how many, how many landed, and how to put them back.
 */
export interface AlsoChanged {
  count: number;
  landed: Promise<number>;
  back: () => Promise<unknown>;
}

/**
 * That a filing of several is going, in this tab: a drop is handled by the Panel
 * it lands on, so a second drop on another Panel is a different hook asking.
 */
let running = false;

/**
 * Files everything picked onto one panel, or back into the Inbox.
 *
 * **Handed to the queue whole, in the order the list shows them, before any is
 * answered.** Each carries the panel's whole arrangement afterwards, so each is
 * built on the one before it (`ordersForFilingSeveral`); the queue sends them one
 * at a time in that order (`changeQueue.ts`), and the screen shows all of them
 * filed the moment this runs.
 *
 * **It can stop part way, and that is a state rather than an accident.** A
 * refusal sends back the one it was about and every one built on it: onto a
 * Panel that is all that came after, so what did move is filed and leaves the
 * selection, what did not is picked again, and asking again files exactly the
 * remainder. The way back offers what happened rather than what was asked for.
 *
 * It is what the bar's Move to… does for the rows picked and what a *drop* of a
 * selection does for the rows it carried ("Drag a selection, and drop it on the
 * Dashboard it was picked on", issue 1217) - one path, so the two cannot come to
 * different answers. `landing` is only a drop's: `at` is where the block goes
 * among what the Panel holds without it (the top, for the bar's Move to…),
 * `alsoShow` is the answer *Add it here as well*, which leaves every source, and
 * `scope` is where the rows were picked, when that is not this list's own (an
 * Inbox selection dropped on a Panel).
 */
export async function fileOnto(
  d: FilingSeveral,
  chosen: readonly Item[],
  target: string | null,
  landing?: {
    at: number;
    alsoShow?: boolean;
    scope?: string;
    andThen?: AndThen;
    also?: AlsoChanged;
    /** The stage line the question asked before this showed ("One flow per Item", issue 1993): not asked again while it is still the line this filing would show, asked again where it has changed. */
    confirmed?: string | null;
    /** The parents each Item is dragged out of onto a board's column, which the same move takes it out of ("One flow per Item", issue 1995): it comes off no Panel but the one it lands on and those of another stage list. */
    outOf?: ReadonlyMap<string, readonly string[]>;
    /** The one row dragged, which is picked where it lands once it is out of the list it left (pickWhereItLands); wasIn is where it was picked. */
    landed?: { wasIn: string | null };
  },
): Promise<boolean> {
  if (running || chosen.length === 0) return false;
  running = true;
  d.setFiling(true);
  d.setRefusal(null);
  /** The stages this filing clears, which Undo sets again. */
  let lost: StageLoss[] = [];
  let handedOver: {
    answered: Answered<Item>;
    wasOn: ReadonlyMap<string, WasOn[]>;
    reordering: boolean;
    /** The Items each one was taken out of on its way to the Inbox. */
    leftParents: ReadonlyMap<string, readonly LeftParent[]>;
    /** The parents each was dragged out of onto a column, which Undo goes back into before it leaves that Panel. */
    leftOut: ReadonlyMap<string, readonly LeftParent[]>;
    /** The moves themselves, whose answers say which cards the move to the Inbox took with them. */
    sends: readonly Promise<unknown>[];
    /** What each took on landing, which Undo puts back. */
    thenBack: ReadonlyMap<string, Then>;
    /** The selection a dragged row is picked in where it lands. */
    landsIn: string | null;
    /** The Items the filing writes a card for, onto a whiteboard where they had none: Undo takes each off again (issue 2283). */
    carded: ReadonlyMap<string, string>;
  } | null = null;
  try {
    // The screen's own copy, with the changes made a moment ago over it, so
    // every order below describes the Panels as they are drawn.
    const drawn = await d.latest(d.workspaceId);
    // Read before anything moves, because afterwards it is gone - and read for
    // all of them at once, so every order below describes the same moment.
    const wasOn = new Map(chosen.map((item) => [item.id, d.whereItIs(item, drawn.filings)] as const));
    // What each one is taken off is decided now too, from the same moment.
    const held = target ? filedOrderOnPanel(drawn.filings, target) : [];
    // A drop of rows every one of which the Panel already holds is a reorder:
    // they gather at the landing line and leave every other Panel alone.
    // The parents each one is taken out of: only those this copy still shows it inside, as a drag out of a row names them.
    const insideNow = (itemId: string) => landing?.outOf?.get(itemId)?.filter((parentId) => !drawn.children || parentIdsOf(drawn.children, itemId).includes(parentId)) ?? [];
    const leaving = target !== null && chosen.some((item) => insideNow(item.id).length > 0);
    const reordering = landing !== undefined && target !== null && !leaving && chosen.every((item) => held.includes(item.id));
    // A move leaves the Panels of the Dashboard the rows were picked on, which is
    // not the one on screen when the drag switched Dashboard on the way.
    const pickedOn = (landing?.scope ? dashboardOfScope(landing.scope) : null) ?? d.openDashboardId;
    // An add onto another list's Panel is no answer: said, with nothing sent ("One flow per Item", issue 1994).
    if (landing?.alsoShow && target) {
      const why = addGreyedFor(drawn, chosen, target);
      if (why) throw new CommandRefused(422, why);
    }
    const how = new Map<string, HowToFileSelected>(
      chosen.map((item) => [
        item.id,
        target !== null && insideNow(item.id).length > 0
          ? { how: 'move', fromPanelIds: leavingWithOtherLists(drawn, item.id, target, [target])! }
          : landing?.alsoShow || reordering
            ? { how: 'add' }
            : howToFileSelected(drawn.filings, drawn.panels, pickedOn, target, item.id, otherListPanelIds(drawn, item.id, target)),
      ]),
    );
    // A move that takes an Item off the last Panel of its stage list clears the stage, said before anything is sent.
    // An Item that takes a board column's stage in the same drop (`andThen`) is given another.
    lost = landing?.andThen
      ? []
      : chosen.flatMap((item) => {
          const sent = how.get(item.id)!;
          return sent.how === 'add'
            ? []
            : lossesOf(drawn, [item.id], { kind: 'filing', leaves: sent.fromPanelIds ?? 'every', arrives: target ? [target] : [] });
        });
    const line = stageLossLine(lost, { kind: 'leaves' });
    if (line !== null && landing?.confirmed !== line && !(await askAboutStages(line))) return false;
    const orders = target
      ? ordersForFilingSeveral(
          held,
          chosen.map((item) => item.id),
          landing?.at,
        )
      : [];
    // Dropped where they already sit together: a reorder that changes nothing,
    // which must not offer an undo of nothing.
    if (reordering && orders[orders.length - 1]!.join() === held.join()) return false;

    const toDo = takesStatus({ send: d.send, workspaceId: d.workspaceId, offerToUndo: d.offerToUndo }, 'to_do', 'To do');
    const thenBack = new Map<string, Then>();
    const commandIds = chosen.map(() => uuidv7());
    const sends = chosen.map((item, at) => {
      const sent = how.get(item.id)!;
      const envelope = {
        commandId: commandIds[at]!,
        issuedAt: new Date().toISOString(),
        workspaceId: d.workspaceId,
        itemId: item.id,
      };
      // An add where the selection's Dashboard holds it on no Panel to leave:
      // a move naming none would take it off every Panel (`howToFileSelected`).
      const moved =
        sent.how === 'add'
          ? d.send({ name: 'add_item_to_panel', payload: { ...envelope, panelId: target!, order: orders[at]!, ...(target !== null ? { how: 'chosen' as const } : {}) } })
          : d.send({
              name: 'move_item_to_panel',
              payload: {
                ...envelope,
                panelId: target,
                // A place picked by hand, whether by Move to… or a drop: never a suggestion taken.
                ...(target !== null ? { how: 'chosen' as const } : {}),
                // The Inbox has no order - it is by age - so filing there sends none.
                order: target ? orders[at]! : [],
                ...(sent.fromPanelIds ? { fromPanelIds: sent.fromPanelIds } : {}),
                ...(target !== null && insideNow(item.id).length > 0 ? { fromParentIds: insideNow(item.id) } : {}),
              },
            });
      // Queued straight behind its own move, so each Item's two changes go in that order.
      // Where the Item leaves Panels of another stage list it takes To do, as a board's column gives it its own ("One flow per Item", issue 1994).
      const then = (landing?.andThen ?? (sent.how !== 'add' && otherListPanelIds(drawn, item.id, target).length > 0 ? toDo : undefined))?.(item, moved);
      if (then) thenBack.set(item.id, then);
      return moved;
    });
    // To the Inbox is out of every Item holding it as well, which the move does
    // itself ("Brainstorming: an Item can't hold other Items", issue 1825):
    // each parent with its whole order as it stands now, for Undo to put it back where it was.
    const leftParents = new Map<string, readonly LeftParent[]>(
      target === null
        ? chosen.map((item) => [
            item.id,
            parentIdsOf(drawn.children ?? [], item.id).map((parentId) => ({ parentId, was: childIdsOf(drawn.children ?? [], parentId) })),
          ])
        : [],
    );
    // Each parent a drag out leaves with its whole order as it stands now, for Undo to put the Item back inside first.
    const leftOut = new Map<string, readonly LeftParent[]>(
      target === null
        ? []
        : chosen.flatMap((item) => {
            const parents = insideNow(item.id);
            return parents.length === 0 ? [] : [[item.id, parents.map((parentId) => ({ parentId, was: childIdsOf(drawn.children ?? [], parentId) }))] as const];
          }),
    );
    const onABoard = target !== null && drawn.panels.some((one) => one.id === target && panelIsAWhiteboard(one));
    // The card each move wrote, named by its command: one an Item already had on the board is another card and stays.
    const carded = new Map<string, string>(onABoard ? chosen.map((item, at) => [item.id, cardIdFor(commandIds[at]!, target!)] as const) : []);
    handedOver = { answered: allAnswered(sends, chosen), wasOn, reordering, leftParents, leftOut, sends, thenBack, landsIn: scopeWhereItLands(drawn.panels, target, d.workspaceId), carded };
  } catch (error) {
    d.setRefusal(refusalFrom({ error }));
  } finally {
    running = false;
    d.setFiling(false);
    // **The question is answered either way, so it closes either way.** A
    // picker left open over a refusal seemed friendlier - the reason where
    // the choice was, and the panels still there to try again - but it is a
    // modal dialog, so while it is up nothing outside it can be clicked: the
    // way back offered underneath it took one click to dismiss the dialog
    // and a second to press, with the offer expiring on its own meanwhile.
    // The bar says why instead, above the rows that are still picked.
    d.closeQuestion();
  }
  if (!handedOver) return false;
  const { answered, wasOn, reordering, leftParents, leftOut, sends, thenBack, landsIn, carded } = handedOver;
  const selectionScope = landing?.scope ?? d.scope;
  const where = d.nameOf(target);

  // Out of the selection at the click, like the rows leaving their lists; back
  // in it for any that are refused, below.
  const leaving = new Set(chosen.map((item) => item.id));
  updateSelection(selectionScope, (was) => ({
    picked: new Set([...was.picked].filter((id) => !leaving.has(id))),
    reachingFrom: null,
  }));
  // The one row dragged is picked where it lands, once the filing has taken it out of the list it left: leaving the Inbox
  // ends the Inbox's pick, so the order matters. A refusal puts the pick back where it was.
  if (landing?.landed && chosen.length === 1) {
    pickWhereItLands(
      chosen[0]!.id,
      landing.landed.wasIn,
      landsIn,
      answered.then(({ refused }) => {
        if (refused.length > 0) throw refused[0]!.error;
      }),
    );
  }

  // **No way back once any of them belonged nowhere.** Filing an item that
  // belongs to no workspace is also what decides where it belongs, and that
  // question is asked once: undoing would take it off the panel and leave it
  // in *this* workspace's Inbox rather than in every workspace's, which is
  // not where it was. The single move withholds the offer for exactly this
  // (`decides`), and one offer covers a whole run here - so one undecided
  // item in the selection is enough to withhold it, rather than a bar that
  // puts some of them back and quietly settles the rest.
  const decides = chosen.some((item) => !workspaceIsDecided(item));
  // Onto a panel only, as a single move does: the Inbox has nowhere to show
  // and nothing to also show on. Show and Also show on… cover exactly what
  // moved, and an undecided item withholds Undo alone.
  /** Whether the bar was offered an Undo that covers this drop whole, which a caller with more of it to put back offers for itself when it was not. */
  let kept = false;
  const also = landing?.also;
  const asked = chosen.length + (also?.count ?? 0);
  if (!(decides && target === null)) {
    kept = !decides;
    d.offerToUndo({
      what: whatMoved(chosen, asked, where, reordering, also?.count ?? 0, landing?.alsoShow === true),
      // Offered at the click and taken back if every one is refused; Undo puts
      // back exactly the ones that landed, once the run has been answered.
      unlessRefused: also
        ? Promise.all([answered, also.landed]).then(([{ landed }, own]) => {
            if (landed.length + own === 0) throw new Error('every Item was refused');
          })
        : unlessNoneLanded(answered),
      saidAfter: Promise.all([answered, also?.landed ?? 0]).then(([{ landed }, own]) =>
        landed.length + own > 0 && landed.length + own < asked
          ? { what: whatMoved(landed, asked, where, reordering, own, landing?.alsoShow === true) }
          : undefined,
      ),
      ...(chosen.length === 1 && !also ? { split: { title: `“${itemLabel(chosen[0]!)}”`, rest: ` ${landing?.alsoShow === true ? 'added' : 'moved'} to ${where}` } } : {}),
      ...(decides
        ? {}
        : {
            // Then the cards the move to the Inbox took off (`putCardsBackAfter`).
            undo: putCardsBackAfter(d.send, d.workspaceId, [...sends], async () => {
              const { landed } = await answered;
              // On no Panel before a move to the Inbox is on none now: only the parents to go back into.
              // Inside its parents again first, so the Panel it landed on is left with it inside, never through the Inbox.
              await putSeveralBackInParents(d, landed.flatMap((item) => (leftOut.has(item.id) ? [{ childId: item.id, parents: leftOut.get(item.id)! }] : [])));
              const offPanels = landed.filter((item) => (wasOn.get(item.id) ?? []).length > 0 || (leftParents.get(item.id) ?? []).length === 0);
              await Promise.all([
                putSeveralBack({ workspaceId: d.workspaceId, send: d.send, latest: d.latest }, offPanels, wasOn),
                putSeveralBackInParents(d, landed.map((item) => ({ childId: item.id, parents: leftParents.get(item.id) ?? [] }))),
                // Each one's status or stage as it was, for those whose move landed.
                ...landed.map((item) => thenBack.get(item.id)?.back()),
                // And what the same drop changed on cards that were already on the board.
                ...(also ? [also.back()] : []),
              ]);
              // The card each was filed on a whiteboard by comes off once it is back where it was, so it is never in the Inbox between.
              await Promise.all(
                landed
                  .filter((item) => carded.has(item.id))
                  .map((item) => d.send({ name: 'remove_item_from_panel', payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId, itemId: item.id, panelId: target!, cardId: carded.get(item.id)! } })),
              );
              // The stages the move cleared, set again once each is back on its Panels.
              await putStagesBack(d.send, d.workspaceId, lost.filter((one) => landed.some((item) => item.id === one.itemId)));
            }),
          }),
      // A reorder shows nothing new and adds to no other Panel: Undo alone.
      ...(target && !reordering ? d.nextSteps(answered.then(({ landed }) => landed), target) : {}),
    });
  }

  const { landed, refused } = await answered;
  if (refused.length === 0) return kept;
  d.setRefusal(refusalFrom({ error: refused[0]!.error }));
  // What stopped is picked again, so asking again files exactly the remainder.
  const back = new Set(refused.map(({ item }) => item.id));
  if (!landing?.landed) updateSelection(selectionScope, (was) => ({ picked: new Set([...was.picked, ...back]), reachingFrom: null }));
  return kept;
}

/**
 * Adds everything a selection moved to one more panel, from the undo bar's
 * Also show on… (`fileOnto`), leaving each on the panels it is on.
 *
 * **Read when the picker answers, not when the bar was drawn**: those already
 * on the panel by then (a move made meanwhile in another tab) are left out,
 * and the one Undo takes off exactly those added. All handed to the queue at
 * once, each order built on the one before, as filing several is, and the
 * picker closes at the click. With some refused, the bar says so; the Undo
 * covers the rest.
 */
export async function addSeveral(d: FilingSeveral, items: readonly Item[], panelId: string): Promise<void> {
  if (running) return;
  running = true;
  d.setFiling(true);
  d.setRefusal(null);
  let handedOver: { toAdd: Item[]; answered: Answered<Item> } | null = null;
  try {
    const filings = (await d.latest(d.workspaceId)).filings;
    const toAdd = items.filter((item) => !filings.some((f) => f.itemId === item.id && f.panelId === panelId));
    if (toAdd.length === 0) {
      d.closeAdding();
      return;
    }
    const orders = ordersForFilingSeveral(
      filedOrderOnPanel(filings, panelId),
      toAdd.map((item) => item.id),
    );
    const sends = toAdd.map((item, at) =>
      d.send({
        name: 'add_item_to_panel',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: d.workspaceId,
          itemId: item.id,
          panelId,
          order: orders[at]!,
        },
      }),
    );
    handedOver = { toAdd, answered: allAnswered(sends, toAdd) };
  } catch (error) {
    // Nothing was sent: the reason is said above the rows, the window having closed on the pick.
    d.setRefusal(refusalFrom({ error }));
  } finally {
    running = false;
    d.setFiling(false);
  }
  if (!handedOver) return;
  const { toAdd, answered } = handedOver;
  d.closeAdding();
  const where = d.nameOf(panelId);
  d.offerToUndo({
    what: `${toAdd.length} items added to ${where}`,
    unlessRefused: unlessNoneLanded(answered),
    saidAfter: answered.then(({ landed }) =>
      landed.length > 0 && landed.length < toAdd.length
        ? { what: `${landed.length} of ${toAdd.length} items added to ${where}` }
        : undefined,
    ),
    undo: async () => takeOffAgain({ workspaceId: d.workspaceId, send: d.send, latest: d.latest }, (await answered).landed, panelId),
  });
  const { landed, refused } = await answered;
  if (refused.length > 0) d.setRefusal(refusalFrom({ error: refused[0]!.error }));
}

/**
 * What the way back says a filing of several did.
 *
 * **What happened, not what was asked for.** A filing that stopped part way
 * moved some of them, and a sentence saying six when four went would offer to
 * undo two things that never happened. One row keeps its own title, because
 * that is what a single move has always said and picking one row out is not a
 * different act from moving it. A reorder of several says they moved *in* one
 * Panel, nowhere else.
 */
function whatMoved(moved: readonly Item[], asked: number, target: string, reordering = false, alsoLanded = 0, added = false): string {
  const did = added ? 'added' : 'moved';
  if (!reordering && moved.length === 1 && asked === 1) return `“${itemLabel(moved[0]!)}” ${did} to ${target}`;
  return `${countedItems(moved.length + alsoLanded, asked)} ${did} ${reordering ? 'in' : 'to'} ${target}`;
}

/** *3 items*, *1 item*, or *2 of 3 items* where some of what was asked did not happen. */
export function countedItems(done: number, asked: number): string {
  return done === asked ? `${done} ${done === 1 ? 'item' : 'items'}` : `${done} of ${asked} items`;
}
