import { nextRepeatDay, repeatOf, type Item, type RepeatFrequency, type SetRepeatCommand } from '@cockpit/shared';
import { captureDay } from './capture-day.js';
import { isStale } from './items.js';

/**
 * An Item's own schedule ("Recurring items: there is no way to make an Item
 * repeat from the Item itself", issue 2234): set, changed or stopped by
 * `set_repeat`, and followed by the next Item when this one is finished or
 * dismissed. Pure, as the other Item handlers are.
 */

/** The day `instant` is on the calendar of `timeZone`, or UTC's where the zone cannot be read. */
export function dayOn(instant: string, timeZone: string | null): string {
  return captureDay(instant, timeZone)?.date ?? instant.slice(0, 10);
}

/**
 * An Item's schedule set, changed or stopped: the later of two writes wins, as
 * for a priority. **It counts from the Item's due date**, or the day it was
 * made to repeat where it has none (`today`, on the zone the change carries); a
 * schedule already set keeps the day it counts from, so changing how often it
 * comes round does not move it.
 */
export function applySetRepeat(item: Item, cmd: SetRepeatCommand, today: string): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  if (cmd.repeat === null) {
    return { ...item, repeatFrequency: null, repeatAnchorOn: null, repeatTimeZone: null, updatedAt: cmd.issuedAt };
  }
  const { anchorOn, dueDate } = cmd.repeat;
  return {
    ...item,
    repeatFrequency: cmd.repeat.frequency,
    repeatAnchorOn: anchorOn ?? repeatOf(item)?.anchorOn ?? item.dueDate ?? today,
    repeatTimeZone: cmd.repeat.timeZone,
    // The due date as `applySetDueDate` writes it: the ramp it colours along restarts only where the date moves.
    ...(dueDate === undefined
      ? {}
      : {
          dueDate,
          dueDateSetAt: dueDate === item.dueDate ? item.dueDateSetAt : cmd.issuedAt,
          dueDateChosenAt: item.dueDateChosenAt ?? cmd.issuedAt,
        }),
    updatedAt: cmd.issuedAt,
  };
}

/** Whether an Item is closed: finished, or dismissed. */
export const isClosed = (item: Pick<Item, 'completedAt' | 'deletedAt'>): boolean => item.completedAt !== null || item.deletedAt !== null;

/**
 * The id of the Item that follows `id`, derived from it so that finishing twice,
 * a retry and two tabs name the one Item and never two, and finishing again
 * finds the one a reopening took away. A 128-bit multiply and add, then the
 * version and variant bits set: two Items naming the same next is a chance of
 * about one in 2^122, not a guarantee; written out rather than hashed because
 * the store's changes are synchronous and a digest is not. It is a uuid, as
 * every id is.
 */
export function followingId(id: string): string {
  const MODULUS = 1n << 128n;
  const next = (BigInt(`0x${id.replaceAll('-', '')}`) * 0x2545f4914f6cdd1d9e3779b97f4a7c15n + 0x6c62272e07bb014262b821756295c58dn) % MODULUS;
  const hex = next.toString(16).padStart(32, '0');
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const whole = `${hex.slice(0, 12)}8${hex.slice(13, 16)}${variant}${hex.slice(17)}`;
  return `${whole.slice(0, 8)}-${whole.slice(8, 12)}-${whole.slice(12, 16)}-${whole.slice(16, 20)}-${whole.slice(20)}`;
}

/** What the next Item is asked to be: the moment it is written, which is the closing change's own. */
export interface NextAsked {
  at: string;
}

/**
 * The Item that follows a finished or dismissed repeating Item: its title, next
 * action, description, priority, category and colour, due one period later and
 * never before today on the schedule's own calendar, carrying the schedule on.
 * **A fresh Item**: To do, nothing captured, no
 * source, no files, no wait for a reply and nothing inside it, and its texts
 * and priority the person's own, so no reading replaces them. Where it is filed
 * is the store's to say.
 */
export function nextItemAfter(finished: Item, asked: NextAsked): Item | null {
  const schedule = repeatOf(finished);
  if (schedule === null) return null;
  const today = dayOn(asked.at, finished.repeatTimeZone ?? null);
  const dueDate = nextRepeatDay(schedule, finished.dueDate, today);
  return {
    id: followingId(finished.id),
    tenantId: finished.tenantId,
    workspaceId: finished.workspaceId,
    workspaceDecided: finished.workspaceDecided,
    capturedMessage: null,
    capturedTimeZone: null,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    sourceResolvedAt: null,
    title: finished.title,
    description: finished.description,
    textsSettledAt: asked.at,
    textsProposedAt: null,
    readings: null,
    proposedPanelId: null,
    proposedPanelReason: null,
    proposedPanelFit: null,
    nextAction: finished.nextAction,
    completedAt: null,
    startedAt: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: finished.category ?? null,
    colour: finished.colour ?? null,
    priority: finished.priority,
    prioritySetAt: asked.at,
    dueDate,
    dueDateSetAt: asked.at,
    dueDateChosenAt: asked.at,
    repeatFrequency: finished.repeatFrequency as RepeatFrequency,
    repeatAnchorOn: finished.repeatAnchorOn ?? null,
    repeatTimeZone: finished.repeatTimeZone ?? null,
    thumbnailAttachmentId: null,
    unseen: false,
    deletedAt: null,
    createdAt: asked.at,
    updatedAt: asked.at,
  };
}
