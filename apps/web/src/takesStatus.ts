import { endingOfPick, itemLabel, itemStatus, pickOf, uuidv7, type Item, type StatusPick, type StatusState } from '@cockpit/shared';
import { whyNotDone, type CommandArgs } from './api/queries';
import { CHANGED_ELSEWHERE } from './bulkEdit';
import { deviceTimeZone } from './deviceTimeZone';
import type { AndThen } from './filingSeveral';
import { fieldWrites } from './itemFieldCommands';
import type { Undoable } from './undo';

/**
 * Whether a start was answered as stale: another change to the Item, stamped later, got there first, so nothing changed and the
 * card goes back with no reason unless it is said (`CHANGED_ELSEWHERE`). Only a start is read so: it is stale and nothing else.
 */
export function startWentStale(command: CommandArgs, answer: unknown): boolean {
  return command.name === 'set_started' && (answer as { applied?: boolean } | undefined)?.applied === false;
}

/** Where an Item stands, as the status commands read it. */
export function stateOfItem(item: Item): StatusState {
  return {
    status: itemStatus(item),
    started: item.startedAt !== null,
    waiting: item.waitingSince !== null,
    stage: item.stageId,
    ending: item.endingId,
  };
}

/**
 * What an Item moved by a drop takes as its status or stage, queued behind its own move: not sent if the move was refused,
 * and said as its own when it alone was ("Board view: a card only drags between its own board's columns", issue 1930). Its
 * `back` puts the status or stage as it was, for the Undo of the move. A board column's drop takes the column's pick; a
 * move to a Panel of another stage list takes To do ("One flow per Item", issue 1994).
 */
export function takesStatus(
  d: {
    send: (change: CommandArgs, behind?: Promise<unknown>) => Promise<unknown>;
    workspaceId: string;
    offerToUndo: (change: Undoable) => void;
    /** The open run Done or an ending would end, which the Undo reopens. */
    runOf?: (itemId: string) => string | undefined;
  },
  pick: StatusPick,
  name: string,
): AndThen {
  return (item, moved) => {
    const from = stateOfItem(item);
    const zone = deviceTimeZone() ?? 'UTC';
    const envelopeFor = (itemId: string) => () => ({
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: d.workspaceId,
      itemId,
    });
    const writes = fieldWrites('status', envelopeFor(item.id), pick, from, zone);
    if (writes.length === 0) return null;
    const endedRunId = pick === 'done' || endingOfPick(pick) !== null ? d.runOf?.(item.id) : undefined;
    const sent = writes.map((write) => d.send(write.command, moved));
    const wentStale = (answer: unknown, at: number) => startWentStale(writes[at]!.command, answer);
    // A refused move is said once, by the filing; this is the Item on its new Panel in its old column.
    const sayNotMoved = async (why: string) => {
      if (await moved.then(() => true, () => false)) d.offerToUndo({ what: `“${itemLabel(item)}” was not moved to ${name}. ${why}` });
    };
    Promise.all(sent).then(
      (answers) => (answers.some(wentStale) ? sayNotMoved(CHANGED_ELSEWHERE) : undefined),
      (failure: unknown) => sayNotMoved(whyNotDone(failure)),
    );
    const answered = Promise.allSettled(sent);
    return {
      landed: answered.then((results) => results.some((result, at) => result.status === 'fulfilled' && !wentStale(result.value, at))),
      // Only what was sent and answered is put back: from where the last write that landed left the Item.
      back: async () => {
        const results = await answered;
        const landed = results.findIndex((result, at) => result.status !== 'fulfilled' || wentStale(result.value, at));
        const count = landed === -1 ? results.length : landed;
        if (count === 0) return;
        const now = writes[count - 1]!.held ?? from;
        await Promise.all(
          fieldWrites('status', envelopeFor(item.id), pickOf(from), now, zone).map((write) =>
            d.send(
              write.command.name === 'set_done' && !write.command.payload.done && endedRunId
                ? { ...write.command, payload: { ...write.command.payload, reopensRunId: endedRunId } }
                : write.command,
            ),
          ),
        );
      },
    };
  };
}

/** An Undo that also puts back what the move took (`takesStatus`), once the Undo itself has run. */
export function andItsStatus(undo: () => Promise<unknown>, then: { back: () => Promise<unknown> } | null): () => Promise<unknown> {
  if (!then) return undo;
  return async () => {
    const undone = await undo();
    await then.back();
    return undone;
  };
}
