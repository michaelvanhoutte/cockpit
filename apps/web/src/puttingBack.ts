import { childIdsOf, parentIdsOf, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import { allAnswered, filedOrderOnPanel } from './filing';
import { filedLeavingParents } from './draggingOut';
import { uuidv7 } from '@cockpit/shared';

/**
 * Putting back what a filing took ("Undo what just happened", issue 144):
 * fetched when Undo is pressed, so none of it is in the initial bundle.
 *
 * Every change is handed to the tab's queue before any is awaited, bar a reorder of a parent's children
 * (`putBackFromARowDrop`), so the screen
 * has them all back at once (`changeQueue.ts`); a refusal is thrown once every
 * one has been answered, which is what the undo bar says.
 */
export interface Putting {
  workspaceId: string;
  send: (change: CommandArgs) => Promise<unknown>;
  /** The Workspace as the screen draws it now (`useLatestSnapshot`). */
  latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
}

/** A Panel an Item was on, and the whole order that Panel was in. */
export interface WasOn {
  panelId: string;
  order: string[];
}

const envelope = (d: Pick<Putting, 'workspaceId'>, itemId: string) => ({
  commandId: uuidv7(),
  issuedAt: new Date().toISOString(),
  workspaceId: d.workspaceId,
  itemId,
});

async function allBack(sends: readonly Promise<unknown>[]): Promise<void> {
  const { refused } = await allAnswered(sends, sends);
  if (refused[0]) throw refused[0].error;
}

/**
 * Puts an item back on every panel it was on, in the order each was in.
 *
 * **The first is a move and the rest are adds**, which is what makes this one
 * inverse rather than two: the move takes it off wherever it is now and puts it
 * on the first, and each add puts it on one more without disturbing that. An
 * item that was on no panel at all goes back on none (`backOnNoPanel`).
 */
export async function putItBackOn(d: Putting, item: Item, panels: readonly WasOn[]): Promise<void> {
  const [first, ...rest] = panels;
  if (!first) return allBack(backOnNoPanel(d, item.id, await d.latest(d.workspaceId)));
  return allBack([
    d.send({ name: 'move_item_to_panel', payload: { ...envelope(d, item.id), panelId: first.panelId, order: first.order } }),
    ...rest.map((also) =>
      d.send({ name: 'add_item_to_panel', payload: { ...envelope(d, item.id), panelId: also.panelId, order: also.order } }),
    ),
  ]);
}

/**
 * Back on no Panel: the Inbox by a move there where no Item holds it and no
 * whiteboard has a card on it, and off each Panel it is on now where one does,
 * since a move to the Inbox takes it out of every Item holding it and takes its
 * cards off their boards (issue 2281).
 */
function backOnNoPanel(d: Pick<Putting, 'workspaceId' | 'send'>, itemId: string, now: WorkspaceSnapshot): Promise<unknown>[] {
  const onABoard = (now.whiteboards?.cards ?? []).some((card) => card.itemId === itemId);
  if (!onABoard && parentIdsOf(now.children ?? [], itemId).length === 0) {
    return [d.send({ name: 'move_item_to_panel', payload: { ...envelope(d, itemId), panelId: null, order: [] } })];
  }
  return now.filings
    .filter((filing) => filing.itemId === itemId)
    .map((filing) => d.send({ name: 'remove_item_from_panel', payload: { ...envelope(d, itemId), panelId: filing.panelId } }));
}

/**
 * The arrangement a panel is put back into as one item returns to it.
 *
 * **Built from what the panel holds now, not from what it held before.** An
 * order has to name exactly the panel's items plus the one arriving or it is
 * refused (bar those finished more than a day ago, which no read here holds),
 * and half-way through putting several back a panel holds neither what
 * it held before nor what it will hold after: the ones already returned are
 * there, the ones still to come are not, and the panel that was *filed onto* is
 * still holding every item waiting its turn. Only the live list knows which.
 *
 * `was` decides the order and not the membership: everything that is there
 * again takes the place it had, and anything the panel has gained since - the
 * items still waiting to be moved off it - goes after them, where their own
 * turn will take them off anyway. So the last item back leaves the panel
 * arranged exactly as it was.
 */
export function orderPuttingBack(was: readonly string[], heldNow: readonly string[], itemId: string): string[] {
  // Named once, however it got there: the item arriving can already be on this
  // panel, which is what putting one back onto the panel it was filed onto is.
  const alsoThere = heldNow.filter((id) => id !== itemId);
  const present = new Set([...alsoThere, itemId]);
  return [...was.filter((id) => present.has(id)), ...alsoThere.filter((id) => !was.includes(id))];
}

/**
 * Puts back everything a filing of several took, onto the panels each was on.
 *
 * **One order per filing, each read from what the panel holds by then** - the
 * screen's copy, with the puts-back already handed over drawn over it. An order
 * naming an item the panel does not hold is refused exactly as a stale one is,
 * and half-way through this a panel holds neither what it held before nor what
 * it will hold after. Computing what that ought to be is how the overlap case
 * was got wrong; asking is how it is got right.
 */
export async function putSeveralBack(
  d: Putting,
  moved: readonly Item[],
  wasOn: ReadonlyMap<string, readonly WasOn[]>,
): Promise<void> {
  /** What a panel holds at this moment, which each order has to name. */
  const heldOn = async (panelId: string) => filedOrderOnPanel((await d.latest(d.workspaceId)).filings, panelId);
  const sends: Promise<unknown>[] = [];
  // Never left unhandled, should a later read fail before they are waited on.
  const hand = (answer: Promise<unknown>) => {
    answer.catch(() => {});
    sends.push(answer);
  };
  for (const item of moved) {
    const [first, ...rest] = wasOn.get(item.id) ?? [];
    if (!first) {
      backOnNoPanel(d, item.id, await d.latest(d.workspaceId)).forEach(hand);
      continue;
    }
    hand(
      d.send({
        name: 'move_item_to_panel',
        payload: { ...envelope(d, item.id), panelId: first.panelId, order: orderPuttingBack(first.order, await heldOn(first.panelId), item.id) },
      }),
    );
    for (const also of rest) {
      hand(
        d.send({
          name: 'add_item_to_panel',
          payload: {
            ...envelope(d, item.id),
            panelId: also.panelId,
            order: orderPuttingBack(also.order, await heldOn(also.panelId), item.id),
          },
        }),
      );
    }
  }
  await allBack(sends);
}

/**
 * Takes what an Also show on… added off the panel again. **Read when pressed**:
 * one taken off meanwhile (another tab) is already what Undo wants, and its
 * refusal must not leave the rest on.
 */
export async function takeOffAgain(d: Putting, items: readonly Item[], panelId: string): Promise<void> {
  const now = (await d.latest(d.workspaceId)).filings;
  await allBack(
    items
      .filter((item) => now.some((f) => f.itemId === item.id && f.panelId === panelId))
      .map((item) => d.send({ name: 'remove_item_from_panel', payload: { ...envelope(d, item.id), panelId } })),
  );
}

/** A parent an Item left, with its whole order as it stood before: where Undo puts the Item back. */
export interface LeftParent {
  parentId: string;
  was: readonly string[];
}

/** Puts it back inside each of them where it was: the other half of the move's Undo (`putSeveralBackInParents`). */
export function putBackInParents(d: Putting, childId: string, parents: readonly LeftParent[]): Promise<void> {
  return putSeveralBackInParents(d, [{ childId, parents }]);
}

/**
 * Puts each Item back inside the parents it left, where it was. **Each
 * parent's whole order, read from what it holds by then** (the screen's copy,
 * the puts-back already handed over drawn over it), as a drop's Undo puts a
 * parent back (`orderBackInto`), so no order is stale half-way through.
 */
export async function putSeveralBackInParents(d: Putting, left: readonly { childId: string; parents: readonly LeftParent[] }[]): Promise<void> {
  const sends: Promise<unknown>[] = [];
  for (const { childId, parents } of left) {
    for (const { parentId, was } of parents) {
      const heldNow = childIdsOf((await d.latest(d.workspaceId)).children ?? [], parentId);
      const answer = d.send({
        name: 'put_inside',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: d.workspaceId,
          parentId,
          childIds: [childId],
          order: orderBackInto(was, heldNow, [childId]),
          leaves: [],
        },
      });
      // Never left unhandled, should a later read fail before it is waited on.
      answer.catch(() => {});
      sends.push(answer);
    }
  }
  await allBack(sends);
}

/**
 * What a drop onto a row (issue 1857) took from where the Items were, as it
 * stood before the drop: each parent they left with its whole order, each
 * Panel with its whole order, and the Items that were not inside the new
 * parent already.
 */
export interface RowDropWas {
  target: string;
  arrived: readonly string[];
  /** The ones inside the target already that the drop put in another place, and the order it held before. */
  reordered?: { itemIds: readonly string[]; was: readonly string[] } | null;
  parents: readonly { parentId: string; itemIds: readonly string[]; was: readonly string[] }[];
  panels: readonly { panelId: string; itemIds: readonly string[]; was: readonly string[] }[];
}

/**
 * A parent's whole order as an Item comes back into it: what it held before
 * where it is still there, the Items returning where they were, and whatever
 * it has gained since after them.
 */
export function orderBackInto(was: readonly string[], heldNow: readonly string[], returning: readonly string[]): string[] {
  const present = new Set([...heldNow, ...returning]);
  return [...was.filter((id) => present.has(id)), ...[...present].filter((id) => !was.includes(id))];
}

/**
 * Puts back both halves of a drop onto a row: an Item that left a parent goes
 * back into it at its old place, leaving the new one (one change, as the drop
 * was); one that left a Panel is filed on it again at its old place and taken
 * out of the new parent, in one move-to-Panel change that leaves the new
 * parent too ("Drag to nest in Panels and the Inbox", issue 1859). One that left nothing is only taken out.
 */
export async function putBackFromARowDrop(d: Putting, was: RowDropWas): Promise<void> {
  const sends: Promise<unknown>[] = [];
  const hand = (answer: Promise<unknown>) => {
    answer.catch(() => {});
    sends.push(answer);
  };
  const out = (itemId: string) =>
    hand(
      d.send({
        name: 'remove_child',
        payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId, parentId: was.target, childId: itemId },
      }),
    );
  const takenOut = new Set<string>();
  if (was.reordered) {
    const heldNow = childIdsOf((await d.latest(d.workspaceId)).children ?? [], was.target);
    const stillThere = was.reordered.itemIds.filter((id) => heldNow.includes(id));
    if (stillThere.length > 0) {
      const reorder = d.send({
        name: 'put_inside',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: d.workspaceId,
          parentId: was.target,
          childIds: stillThere,
          order: orderBackInto(was.reordered.was, heldNow, []),
          leaves: [],
        },
      });
      hand(reorder);
      // Settled before the arrivals are taken out: its order names them, which the server refuses once they have gone.
      await reorder.catch(() => {});
    }
  }
  for (const left of was.parents) {
    const heldNow = childIdsOf((await d.latest(d.workspaceId)).children ?? [], left.parentId);
    const leaving = left.itemIds.filter((id) => was.arrived.includes(id));
    hand(
      d.send({
        name: 'put_inside',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: d.workspaceId,
          parentId: left.parentId,
          childIds: [...left.itemIds],
          order: orderBackInto(left.was, heldNow, left.itemIds),
          leaves: leaving.map((itemId) => ({ itemId, parentId: was.target })),
        },
      }),
    );
    for (const id of leaving) takenOut.add(id);
  }
  for (const left of was.panels) {
    for (const itemId of left.itemIds) {
      const heldNow = filedOrderOnPanel((await d.latest(d.workspaceId)).filings, left.panelId);
      const order = orderPuttingBack(left.was, heldNow, itemId);
      if (was.arrived.includes(itemId) && !takenOut.has(itemId)) {
        // Back on the Panel and out of the new parent in one change; it comes off no other Panel than this one.
        hand(d.send(filedLeavingParents({ workspaceId: d.workspaceId, itemId, panelId: left.panelId, order, parents: [was.target] })));
        takenOut.add(itemId);
      } else {
        hand(d.send({ name: 'add_item_to_panel', payload: { ...envelope(d, itemId), panelId: left.panelId, order } }));
      }
    }
  }
  // Added and leaving nothing: out of the new parent only.
  for (const itemId of was.arrived) if (!takenOut.has(itemId)) out(itemId);
  await allBack(sends);
}

/**
 * Puts back a Combine under a new parent ("Panels: Items put inside a parent stay where they were", issue 1876):
 * the Items go back where they were, as a drop's Undo puts them, and the parent it made is dismissed once they are
 * out of it.
 */
export async function putBackFromACombine(d: Putting, was: RowDropWas): Promise<void> {
  await putBackFromARowDrop(d, was);
  await d.send({ name: 'set_dismissed', payload: { ...envelope(d, was.target), dismissed: true } });
}

/**
 * Puts an Item back inside the parents a drag out took it from, each at its old place ("Drag to nest in Panels and
 * the Inbox", issue 1859): one change per parent, whose whole order is what it held before with the Item where it
 * was and whatever it has gained since after.
 */
export async function putBackInParentsAt(
  d: Putting,
  itemId: string,
  parents: readonly { parentId: string; was: readonly string[] }[],
  /** Parents it is taken out of as it goes back, as a take-out beside its parent leaves its grandparent ("Panels and parents: Take out of a parent would leave a moved child nowhere", issue 1877). */
  leaving: readonly string[] = [],
): Promise<void> {
  const sends: Promise<unknown>[] = [];
  for (const [at, { parentId, was }] of parents.entries()) {
    const heldNow = childIdsOf((await d.latest(d.workspaceId)).children ?? [], parentId);
    const answer = d.send({
      name: 'put_inside',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: d.workspaceId,
        parentId,
        childIds: [itemId],
        order: orderBackInto(was, heldNow, [itemId]),
        // The first change takes it out of each, once.
        leaves: (at === 0 ? leaving : []).map((leftId) => ({ itemId, parentId: leftId })),
      },
    });
    answer.catch(() => {});
    sends.push(answer);
  }
  await allBack(sends);
}

/**
 * Puts back a drag out of a parent onto a Panel, in a fixed order and never through the Inbox: inside its parents
 * again at their old places first, then off the Panel it landed on, or back at its old place there where it was on
 * it before.
 */
export async function putBackAfterDragOut(
  d: Putting,
  itemId: string,
  was: { parents: readonly { parentId: string; was: readonly string[] }[]; panelId: string; before: readonly WasOn[] },
): Promise<void> {
  await putBackInParentsAt(d, itemId, was.parents);
  const sends: Promise<unknown>[] = [];
  const hand = (answer: Promise<unknown>) => {
    answer.catch(() => {});
    sends.push(answer);
  };
  const wasOnTarget = was.before.some((one) => one.panelId === was.panelId);
  if (!wasOnTarget) {
    hand(d.send({ name: 'remove_item_from_panel', payload: { ...envelope(d, itemId), panelId: was.panelId } }));
  }
  for (const one of was.before) {
    if (one.panelId !== was.panelId) continue;
    const heldNow = filedOrderOnPanel((await d.latest(d.workspaceId)).filings, one.panelId);
    hand(d.send({ name: 'add_item_to_panel', payload: { ...envelope(d, itemId), panelId: one.panelId, order: orderPuttingBack(one.order, heldNow, itemId) } }));
  }
  await allBack(sends);
}
