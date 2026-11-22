import type { ConversationTurnBy, Item } from '@cockpit/shared';
import { dueDateOnArrival } from './due-in-days.js';

/**
 * Who moved last in a conversation decides an Item's status ("A Gmail starred
 * conversation is one Item whose status follows who wrote last", issue 1705):
 * one rule for every source, which reports only who wrote (architecture,
 * "Connectors: plugin-shaped, host-blind"). Pure, as every domain handler is.
 */

/**
 * Who a turn counts as for the Item's status ("Outlook capture: a mail you Cc
 * to your Cockpit alias arrives To do…", issue 1760): **yours waits only where
 * someone else is on the conversation**, so your message on one with nobody
 * else on it is a note and counts as theirs would, To do. A source that does not
 * say whether anyone else is on it (`othersOnIt` absent) is taken as saying yes,
 * so it behaves as it always did.
 */
export function turnCountsAs(by: ConversationTurnBy, othersOnIt: boolean | undefined): ConversationTurnBy {
  return by === 'you' && othersOnIt === false ? 'them' : by;
}

/**
 * The due date a turn gives: **yours** waits the Follow-ups delay, as *Wait for
 * reply…* does; **theirs** is due today, the day they replied ("Board view:
 * setting an Item waiting takes it out of In progress", issue 1893). Counted
 * from the day the turn is recorded, on the calendar of the account's latest
 * capture zone, as a connection's date on arrival is (`dueDateOnArrival`).
 */
export function turnDueDate(by: ConversationTurnBy, recordedAt: string, zones: readonly string[], followUpDays: number): string {
  return dueDateOnArrival(recordedAt, zones, by === 'you' ? followUpDays : 0);
}

/**
 * The status an Item had when *Email…* or *Reply…* was pressed on it, kept on
 * its conversation's row (`status_before_draft`) until the draft is sent or
 * gone ("Email… makes a Gmail draft the Item then follows", issue 1708), and
 * whether the draft started the conversation - which, deleted unsent, leaves
 * nothing to follow.
 */
export interface StatusBeforeDraft {
  startedAt: string | null;
  waitingSince: string | null;
  opened: boolean;
  /**
   * The Item was made for this draft by *Email in a new child…* (issue 1925),
   * so a draft never made or deleted unsent dismisses it instead of putting its
   * status back. Gone with the rest of this once a message ends the wait: a
   * child already sent is never dismissed by a later drop.
   */
  madeForThisDraft: boolean;
  /** The title it was made with, kept for the sent email's subject to replace it unless renamed (issue 1926); null where not made for the draft. */
  madeWithTitle: string | null;
}

/** `status_before_draft` as stored, read - or null where no draft is waited on, or the text is not one this wrote. */
export function statusBeforeDraftIn(stored: string | null): StatusBeforeDraft | null {
  if (stored === null) return null;
  try {
    const held = JSON.parse(stored) as Partial<StatusBeforeDraft>;
    const time = (value: unknown) => (typeof value === 'string' ? value : null);
    return {
      startedAt: time(held.startedAt),
      waitingSince: time(held.waitingSince),
      opened: held.opened === true,
      madeForThisDraft: held.madeForThisDraft === true,
      madeWithTitle: time(held.madeWithTitle),
    };
  } catch {
    return null;
  }
}

/** The Item's status as a draft's row keeps it; `madeWith` is the title of an Item made for the draft (issue 1925). */
export function statusBeforeDraftOf(item: Item, opened: boolean, madeWith?: { title: string }): string {
  return JSON.stringify({
    startedAt: item.startedAt,
    waitingSince: item.waitingSince,
    opened,
    ...(madeWith ? { madeForThisDraft: true, madeWithTitle: madeWith.title } : {}),
  });
}

/**
 * *Email…* pressed: In progress, started now unless it already was, the wait
 * left as it was - as *In progress* on Status makes it (`applySetStarted`). Stamped
 * on the store's clock, so never refused as stale; a later `updatedAt` is kept.
 */
export function applyStartDraft(item: Item, at: string): Item {
  return {
    ...item,
    startedAt: item.startedAt ?? at,
    updatedAt: at < item.updatedAt ? item.updatedAt : at,
  };
}

/**
 * A draft never made, or deleted unsent: the status the Item had before the
 * click put back - only while it is still In progress as the click left it,
 * since a status set by hand meanwhile is the person's later word, a stage
 * chosen on an Item the click started among them. Null where nothing changes:
 * the Item finished, dismissed, or moved on.
 */
export function applyDropDraft(item: Item, before: StatusBeforeDraft, at: string): Item | null {
  if (item.completedAt !== null || item.deletedAt !== null) return null;
  if (item.startedAt === null || item.waitingSince !== before.waitingSince) return null;
  if (before.startedAt === null && item.stageId) return null;
  return {
    ...item,
    startedAt: before.startedAt,
    waitingSince: before.waitingSince,
    updatedAt: at < item.updatedAt ? item.updatedAt : at,
  };
}

/**
 * What a draft never made, or deleted unsent, does to the Item: put its status
 * back (`applyDropDraft`), or - where the Item was made for this draft
 * ("Email in a new child…", issue 1925) and is still as it was made - dismiss
 * it.
 *
 * **Still as it was made** is what lets a child go with its draft: its title is
 * the one it was made with, it is filed on no Panel and it holds no Items. A
 * child the person has worked on since is theirs, and has its status put back
 * as an Item after *Email…* has. A dismissed child is in no list, so a
 * dismissal is only for an Item with nothing in it worth keeping.
 *
 * Null where nothing changes: the Item finished, dismissed, or moved on.
 */
export function decideDropDraft(
  item: Item,
  before: StatusBeforeDraft,
  at: string,
  worked: { onAPanel: boolean; holdsItems: boolean },
): { kind: 'dismiss' | 'put back'; item: Item } | null {
  const asMade = before.madeForThisDraft && item.title === before.madeWithTitle && !worked.onAPanel && !worked.holdsItems;
  if (!asMade) {
    const putBack = applyDropDraft(item, before, at);
    return putBack && { kind: 'put back', item: putBack };
  }
  if (item.completedAt !== null || item.deletedAt !== null) return null;
  return { kind: 'dismiss', item: { ...item, deletedAt: at, updatedAt: at < item.updatedAt ? item.updatedAt : at } };
}

/**
 * What a turn does to the Item following the conversation, or null where it
 * does nothing:
 *
 * - **Yours**: waiting, as *Wait for reply…* makes it - since it first started
 *   waiting, so a second message of yours moves only the date. The status and
 *   the start are left alone.
 * - **Theirs**: the wait ended, due today, and the status, the start and the
 *   stage left alone ("Board view: setting an Item waiting takes it out of In
 *   progress", issue 1893).
 * - **Either replaces the due date**, one set by hand included. The date is the
 *   source's, not the person's choice, so the marker that a reading may not
 *   replace it is left as it was.
 * - **A finished or dismissed Item, nothing**: Done ended the following.
 * - **Never refused as stale**: the turn is recorded on the store's clock as it
 *   arrives, so it is the latest change, and the later wins. An Item last
 *   changed "after" it was so only by a device clock running fast, as a
 *   source's own change is clamped for (`applySourceStateChange`); its
 *   `updatedAt` is kept rather than moved back.
 */
export function applyConversationTurn(
  item: Item,
  turn: { by: ConversationTurnBy; recordedAt: string },
  dueDate: string,
): Item | null {
  if (item.completedAt !== null || item.deletedAt !== null) return null;
  const updatedAt = turn.recordedAt < item.updatedAt ? item.updatedAt : turn.recordedAt;
  const due = { dueDate, dueDateSetAt: turn.recordedAt, updatedAt };
  return turn.by === 'you'
    ? { ...item, ...due, waitingSince: item.waitingSince ?? turn.recordedAt }
    : { ...item, ...due, waitingSince: null };
}
