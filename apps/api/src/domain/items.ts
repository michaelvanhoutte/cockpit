import {
  asNextAction,
  daysOnFrom,
  textsFromCapture,
  textsOfNewCapture,
  type Addition,
  type AppendToItemCommand,
  type AssociateCommand,
  type Association,
  type CaptureItemCommand,
  type Item,
  type Priority,
  type ProposeItemFieldsCommand,
  type ProposeItemForClaudeCommand,
  type ProposeItemPanelCommand,
  type FilingSuggestion,
  type ProposeItemTextsCommand,
  type ReadPastedLinkCommand,
  type SetDescriptionCommand,
  type SetDismissedCommand,
  type SetDoneCommand,
  type SetDueDateCommand,
  type SetNextActionCommand,
  type SetPriorityCommand,
  type SetItemCategoryCommand,
  type SetItemColourCommand,
  type SetStartedCommand,
  type SetTitleCommand,
  type Source,
  type StopWaitingCommand,
  type WaitForReplyCommand,
} from '@cockpit/shared';
import { captureDay } from './capture-day.js';
import { dueDateIsTheConnections } from './due-in-days.js';

/**
 * Pure command handlers (architecture §6.1: domain imports nothing from the
 * other layers). Each takes domain objects in and returns domain objects out,
 * which is what keeps the L1 test tier a property of the design.
 *
 * Conflict resolution is last-write-wins on the command's client timestamp
 * (§4.2). v1 compares per row; per-field LWW is the documented refinement if
 * two devices ever fight over different fields of the same item.
 */

/** Returns true when the command is older than what the row already reflects. */
export function isStale(item: Item, issuedAt: string): boolean {
  return issuedAt < item.updatedAt;
}

/** Where an Item captured inside Cockpit says it came from: nowhere else. */
const CAPTURED_HERE = 'internal';

/** What a note captured over MCP carries as its source (`mcp/server.ts`). */
const MCP_SOURCE = 'mcp';

/** An Item as its row holds it: the one source field written as the two columns there are. */
export type StoredItem = Omit<Item, 'source' | 'childrenCount' | 'childrenDone'> & {
  source: typeof CAPTURED_HERE;
  sourceConnector: Source | null;
};

/**
 * An Item written the way the store can hold it ("Save a Teams message to
 * Cockpit", issue 486).
 *
 * **Every source but Cockpit's own goes in `source_connector`, and `source`
 * keeps `internal`** ("Take the last source names out of the core's code, and
 * make CI catch them", issue 990): that column's CHECK was created with five
 * values and belongs to a table four others point at under RESTRICT
 * (`STORED_SOURCES`, accounts/schema.ts). A connector's Item and an app's
 * capture are stored alike, the source said once, by whoever carried it in.
 * The read coalesces the two back into one (`itemColumns`, accounts/repo.ts),
 * so this is the only place either half is seen.
 *
 * **The counts of what it holds are never written from an Item** ("Brainstorming:
 * an Item can't hold other Items", issue 1825): the store counts them again in
 * the transaction of each change to a child, so a copy read before that change
 * cannot put an old count back.
 */
export function asStored(item: Item): StoredItem {
  const { childrenCount: _count, childrenDone: _done, ...row } = item;
  return { ...row, source: CAPTURED_HERE, sourceConnector: item.source === CAPTURED_HERE ? null : item.source };
}

export function captureItem(cmd: CaptureItemCommand, tenantId: string): Item {
  // A title the front door already has names the Item, and the message is its
  // description whole - a mail's subject and text (issue 725).
  // With no words, the first file names it (issue 2148); the command was refused with neither.
  const texts = textsOfNewCapture(cmd);
  return {
    id: cmd.itemId,
    tenantId,
    workspaceId: cmd.workspaceId,
    /**
     * Decided unless the capture says otherwise ("Capture something before you
     * know which workspace it belongs to", issue 165), so a front door with no
     * opinion - an SMS, a connector, the Inbox's own row - captures into the
     * Workspace it named, as it always did.
     */
    workspaceDecided: cmd.workspaceDecided ?? true,
    /**
     * Where it came from, for a front door that carried it in from somewhere
     * else ("Save a Teams message to Cockpit", issue 486) - and `internal`
     * with nothing beside it for every front door that captures what somebody
     * typed here.
     */
    source: cmd.capturedFrom?.source ?? CAPTURED_HERE,
    sourceId: cmd.capturedFrom?.sourceId ?? null,
    sourceLink: cmd.capturedFrom?.sourceLink ?? null,
    sender: cmd.capturedFrom?.sender ?? null,
    sourceTimestamp: cmd.capturedFrom?.sourceTimestamp ?? null,
    // What was said names the Item, and is kept beside it exactly as it was
    // said. Which of the two texts it becomes is `textsFromCapture`, and why an
    // Item has both is on the field in packages/shared/src/domain/item.ts.
    capturedMessage: texts.capturedMessage,
    // The calendar a due date the note states is read on, beside `createdAt`,
    // the instant it was captured ("Read a due date you say when you capture,
    // on your own calendar", issue 1077).
    capturedTimeZone: cmd.timeZone ?? null,
    title: texts.title,
    description: texts.description,
    // Nobody has taken these two over, so Cockpit may still replace them once
    // it has read the note ("Clean up a captured note into a clear title and a
    // fuller message", issue 296). Editing either is what settles both.
    // Unless the caller gave a title it means to keep (the MCP route), which
    // settles the texts at birth as a split child's typed title does.
    textsSettledAt: cmd.title && cmd.titleKept ? cmd.issuedAt : null,
    // Nothing has been proposed yet either - this is the mechanical write
    // capture makes, not a proposal ("Learn how you write from the titles you
    // correct", issue 394; `docs/text-learning.md`).
    textsProposedAt: null,
    // Nothing has been read yet, so there is nothing to offer an alternative
    // to ("Offer the other readings when a captured note says two things",
    // issue 297).
    readings: null,
    // Nothing has been proposed yet either ("Propose where a captured note
    // belongs, without filing it there", issue 298).
    proposedPanelId: null,
    proposedPanelReason: null,
    proposedPanelFit: null,
    // Worked out once the note has settled (issue 1161); the window opens on the plain prompt until then.
    claudeProposals: null,
    // Nothing repeats until a person says so ("Repeat an Item on a schedule", issue 1405).
    seriesId: null,
    thumbnailAttachmentId: null,
    sourceResolvedAt: null,
    nextAction: asNextAction(cmd.nextAction),
    completedAt: null,
    startedAt: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: null,
    colour: null,
    priority: cmd.priority ?? null,
    // A capture that carried a priority is the person's own choice, which the
    // note's reading never replaces ("Read a priority you say when you
    // capture", issue 1076).
    prioritySetAt: cmd.priority === undefined ? null : cmd.issuedAt,
    dueDate: cmd.dueDate ?? null,
    // The ramp a due date colours along starts when it is given, which for a
    // capture is the capture itself - the same rule `applySetDueDate` follows.
    dueDateSetAt: cmd.dueDate === undefined ? null : cmd.issuedAt,
    // The person's own, as `prioritySetAt` is above (issue 1077).
    dueDateChosenAt: cmd.dueDate === undefined ? null : cmd.issuedAt,
    unseen: false,
    deletedAt: null,
    createdAt: cmd.issuedAt,
    updatedAt: cmd.issuedAt,
  };
}

/**
 * Where an Item belongs, said for the first time ("Capture something before you
 * know which workspace it belongs to", issue 165).
 *
 * **The first answer wins, not the last one.** Everything else about an item is
 * last-write-wins on the command's clock, and this deliberately is not: an Item
 * belonging to no Workspace is a question, and once somebody has answered it
 * there is nothing left for a later command to be more recent about. So an Item
 * that already belongs somewhere returns null - nothing to write - which is
 * also what makes filing it onto a second Panel leave its Workspace alone.
 *
 * That is the rule a proposed routing will need too: the system may replace
 * what it proposed, never what a person settled.
 */
export function decideWorkspace(item: Item, workspaceId: string, issuedAt: string): Item | null {
  if (item.workspaceDecided) return null;
  return {
    ...item,
    workspaceId,
    workspaceDecided: true,
    // **Never backwards**, which is why this is not simply `issuedAt`. The
    // answer stands whenever it was given - a settling is not refused for being
    // stale, because a question already answered has nothing to be stale about
    // - but `updatedAt` is what every other handler measures staleness by, so
    // lowering it here would let a command they had rightly rejected through.
    updatedAt: issuedAt > item.updatedAt ? issuedAt : item.updatedAt,
  };
}

/**
 * Finishing with an item, and taking that back ("An item is either yours to
 * deal with or finished with", issue 154).
 *
 * The command's own timestamp is the completion time rather than the moment the
 * store saw it, so a change made offline and sent later says when it was made.
 *
 * **How it ended rides on the finish** ("Endings: closing an Item records
 * nothing about how it ended", issue 1956): `endingId` is written with it,
 * cleared by reopening, and changed alone, keeping the finished time, by a
 * `set_done` that names one on an Item already done, or takes it off by naming
 * null. Which endings are
 * acceptable is the command service's to refuse, as for a stage.
 *
 * **Closing clears the stage**, so a closed Item holds an ending or nothing and never a stage
 * ("Item status: a closed Item keeps the stage it left from…", issue 2136).
 */
export function applySetDone(item: Item, cmd: SetDoneCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  // An ending named on a finished Item changes only the ending, and keeps when it finished ("Endings: closing an Item records nothing about how it ended", issue 1956).
  const onlyTheEnding = cmd.done && cmd.endingId !== undefined && item.completedAt !== null;
  return {
    ...item,
    completedAt: !cmd.done ? null : onlyTheEnding ? item.completedAt : cmd.issuedAt,
    // Reopening clears it; a plain Done on a finished Item (a source's, say) leaves the one a person chose.
    endingId: !cmd.done ? null : cmd.endingId !== undefined ? cmd.endingId : item.completedAt !== null ? item.endingId : null,
    // A closed Item keeps no stage, and Undo carries it back ("Item status: a closed Item keeps the stage it left from…", issue 2136).
    // A reopen's landing is the command service's to decide, which reads the Item's Panels; an open Item reopened keeps its stage.
    stageId: cmd.done ? null : item.completedAt === null ? item.stageId : null,
    updatedAt: cmd.issuedAt,
  };
}

/**
 * Starting work on an item, and taking that back ("Mark an item In progress,
 * and see since when", issue 568).
 *
 * **Starting again while already started keeps the time it first happened**,
 * the same first-answer-wins rule `decideWorkspace` above states for where an
 * Item belongs: a redelivered or repeated command is not a second start.
 *
 * **Left alone by `applySetDone`, in both directions.** Finishing with an
 * item keeps whatever this last wrote, which is what lets undoing Done return
 * to In progress rather than to To do - and `itemStatus` reads Done off
 * `completedAt` alone, so an item finished with straight from To do carries no
 * start time to begin with and undoing it returns there instead. Nothing here
 * has to know which of the two that will be.
 *
 * **Leaves a wait for a reply alone** ("Board view: setting an Item waiting
 * takes it out of In progress", issue 1893): waiting is a flag beside To do and
 * In progress, ended only by `applyStopWaiting`, Done being undone and their
 * reply (`applyConversationTurn`).
 *
 * **A stage rides on a start** ("Board view: an Item's step in a process can't
 * be recorded", issue 1895): choosing one starts the Item, keeping when it first
 * started; plain In progress clears it, To do clears it, and Done leaves it, so
 * undoing Done puts it back.
 */
export function applySetStarted(item: Item, cmd: SetStartedCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return {
    ...item,
    startedAt: cmd.started ? (item.startedAt ?? cmd.issuedAt) : null,
    // A stage named is the stage, null is plain In progress, and none named keeps a started Item's; To do clears it.
    stageId: cmd.started ? (cmd.stageId === undefined ? (item.startedAt ? (item.stageId ?? null) : null) : cmd.stageId) : null,
    updatedAt: cmd.issuedAt,
  };
}

/**
 * *Stop waiting* ("Board view: setting an Item waiting takes it out of In
 * progress", issue 1893): the wait ends, and the status and the start stay.
 *
 * **Due `replyDays` after `today` where the change carries them** ("Waiting for
 * reply: ending a wait… leaves the wrong due date", issue 1952), today being
 * the day it was issued on, on the calendar of its time zone; the old due date is replaced
 * and stamped as the person's own, as `applyWaitForReply` stamps it. **Without
 * them the due date stays**: the undo of a wait puts its own back after this.
 *
 * **Null, nothing to write, for an Item that is not waiting**, which is also
 * what makes the command sent twice one change: the second finds no wait. Stale
 * by last-write-wins like every Item command.
 */
export function applyStopWaiting(item: Item, cmd: StopWaitingCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  if (item.waitingSince === null) return null;
  const ended = { ...item, waitingSince: null, updatedAt: cmd.issuedAt };
  // A zone this runtime cannot read counts from the UTC day, so ending a wait never fails over the date it gives.
  // (A connected app's wait, `waitTimeZone`, tries the account's recent capture zones first; this has only the one sent.)
  const today =
    cmd.timeZone === undefined ? null : (captureDay(cmd.issuedAt, cmd.timeZone) ?? captureDay(cmd.issuedAt, 'UTC'))?.date ?? null;
  if (cmd.replyDays === undefined || today === null) return ended;
  return {
    ...ended,
    dueDate: daysOnFrom(today, cmd.replyDays),
    dueDateSetAt: cmd.issuedAt,
    dueDateChosenAt: item.dueDateChosenAt ?? cmd.issuedAt,
  };
}

/**
 * *Wait for reply…* and *Wait again…* ("Set an Item Waiting for reply, and wait
 * again after chasing", issue 1463): the Item waits, and is due `days` after
 * `today` - the day the change was issued on, on its own calendar - whatever due
 * date it had.
 *
 * **Waiting again keeps the day it first started waiting**, the first-answer-wins
 * rule `applySetStarted` keeps for a start: chasing is not a new wait. The due
 * date is the person's own, so its marker is stamped as `applySetDueDate`
 * stamps it, and its ramp starts now. The start time is left alone, so the
 * status is whatever it was.
 */
export function applyWaitForReply(item: Item, cmd: WaitForReplyCommand, today: string): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return {
    ...item,
    waitingSince: item.waitingSince ?? cmd.issuedAt,
    dueDate: daysOnFrom(today, cmd.days),
    dueDateSetAt: cmd.issuedAt,
    dueDateChosenAt: item.dueDateChosenAt ?? cmd.issuedAt,
    updatedAt: cmd.issuedAt,
  };
}

/**
 * Dismissal is the soft delete of the triage flow: tombstone, never erase, and
 * **undismissing lifts the tombstone**, which is what makes it reversible
 * ("Undo what just happened", issue 144).
 *
 * Dismissal is the only thing that writes `deletedAt`, so clearing it here
 * cannot lose a tombstone somebody else set. It leaves `completedAt` alone in
 * both directions: dismissing something already finished with does not unfinish
 * it, and bringing it back does not either.
 */
export function applySetDismissed(item: Item, cmd: SetDismissedCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return {
    ...item,
    deletedAt: cmd.dismissed ? cmd.issuedAt : null,
    updatedAt: cmd.issuedAt,
  };
}

export function applySetNextAction(item: Item, cmd: SetNextActionCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  // Takes the texts over as a title or description edit does, and records no correction: a Next action is no
  // text Cockpit proposes, so there is nothing of its own to learn from.
  return { ...item, nextAction: asNextAction(cmd.nextAction), ...settledBy(item, cmd.issuedAt), updatedAt: cmd.issuedAt };
}

/**
 * Setting or clearing a priority makes it the person's own, for good: the
 * first answer wins, as `settledBy` below says of the texts, so the note's
 * reading never replaces it ("Read a priority you say when you capture",
 * issue 1076).
 */
export function applySetPriority(item: Item, cmd: SetPriorityCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return {
    ...item,
    priority: cmd.priority,
    prioritySetAt: item.prioritySetAt ?? cmd.issuedAt,
    updatedAt: cmd.issuedAt,
  };
}

/**
 * An Item's category, set or cleared ("Item categories: an Item can't be given
 * a category", issue 1997): the later of two writes wins, as for a priority.
 * The command's contract has already trimmed it and refused an empty or
 * over-long one.
 */
export function applySetItemCategory(item: Item, cmd: SetItemCategoryCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return { ...item, category: cmd.category, updatedAt: cmd.issuedAt };
}

/**
 * An Item's colour, set or cleared ("Item colour: an Item can't carry a mark of
 * your own", issue 2152): the later of two writes wins, as for a priority. The
 * command's contract has already refused a name that is not one of the eight.
 */
export function applySetItemColour(item: Item, cmd: SetItemColourCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return { ...item, colour: cmd.colour, updatedAt: cmd.issuedAt };
}

/** Whether a reading of the note may still set the priority: the person has not set or cleared it, and it holds none. */
export function priorityIsOpen(item: Pick<Item, 'priority' | 'prioritySetAt'>): boolean {
  return item.prioritySetAt === null && item.priority === null;
}

/**
 * Whether a reading of the note may still set the due date: the person has not
 * set or cleared it, and it holds none - or holds only the one its connection
 * gave, `connectionGave` being the date the Item's link recorded ("Read a due
 * date you say when you capture, on your own calendar", issue 1077; "Give each
 * email a Gmail or Outlook connection brings in a due date a set number of days
 * out", issue 1409).
 */
export function dueDateIsOpen(
  item: Pick<Item, 'dueDate' | 'dueDateChosenAt'>,
  connectionGave: string | null = null,
): boolean {
  return (item.dueDateChosenAt === null && item.dueDate === null) || dueDateIsTheConnections(item, connectionGave);
}

/**
 * Whether any field a reading of the note can set is still open to it - what
 * decides a reading is worth asking for once the texts are settled. The due
 * date counts only where the day the note was captured on is known, since
 * without one no due date is asked for, and the Workspace only where the Item
 * belongs to none yet ("Settle an Any workspace capture in the workspace you
 * name", issue 1078; read from the spoken path since issue 1116).
 */
export function aStatedFieldIsOpen(
  item: Pick<Item, 'priority' | 'prioritySetAt' | 'dueDate' | 'dueDateChosenAt' | 'workspaceDecided'>,
  dayKnown: boolean,
  connectionGave: string | null = null,
): boolean {
  return priorityIsOpen(item) || (dayKnown && dueDateIsOpen(item, connectionGave)) || !item.workspaceDecided;
}

/** What a reading of the note set on an Item, field by field; a field it left alone is absent. */
export interface FieldsSet {
  priority?: Priority | undefined;
  dueDate?: string | undefined;
  /** The Workspace the Item was settled in. */
  workspaceId?: string | undefined;
  /** The Panels the Item was filed on, where the note named them ("File a capture on the panels you name, read from the spoken path", issue 1116). */
  filedOnPanelIds?: string[] | undefined;
}

/**
 * The fields a captured note stated, set where the person has not
 * ("Read a priority you say when you capture", issue 1076) - or null where
 * none of them was.
 *
 * **Each field is decided on its own**, refused where the person set it or
 * cleared it (its marker), and refused where it already holds a value - which
 * protects every Item from before the marker existed without a backfill, and
 * makes a second delivery of the same reading change nothing.
 *
 * **The Workspace is settled by filing's own rule** (`decideWorkspace`): only
 * an Item that belongs to none yet, so a capture made inside a Workspace stays
 * there and an Item the person filed first is not moved. `workspaceIsLive` is
 * the store's answer, at write time, to whether the Workspace named is still
 * there.
 *
 * **`updatedAt` is left where it is**, for the reason `applyProposedTexts`
 * gives: a person's offline edit with an earlier clock must still apply.
 */
export function applyProposedFields(
  item: Item,
  cmd: ProposeItemFieldsCommand,
  workspaceIsLive: boolean,
  connectionGave: string | null = null,
): { item: Item; set: FieldsSet } | null {
  const set: FieldsSet = {};
  if (cmd.priority !== undefined && priorityIsOpen(item)) {
    set.priority = cmd.priority;
  }
  if (cmd.dueDate !== undefined && dueDateIsOpen(item, connectionGave)) {
    set.dueDate = cmd.dueDate;
  }
  const settled =
    cmd.settleInWorkspaceId !== undefined && workspaceIsLive
      ? decideWorkspace(item, cmd.settleInWorkspaceId, cmd.issuedAt)
      : null;
  if (settled !== null) set.workspaceId = settled.workspaceId;
  if (Object.keys(set).length === 0) return null;
  return {
    item: {
      ...item,
      ...(settled === null ? {} : { workspaceId: settled.workspaceId, workspaceDecided: true }),
      priority: set.priority ?? item.priority,
      // The ramp a due date colours along starts when it is given, as
      // `applySetDueDate` says - here, the moment the reading landed. The
      // person's marker is left unstamped: the date is Cockpit's reading.
      ...(set.dueDate === undefined ? {} : { dueDate: set.dueDate, dueDateSetAt: cmd.issuedAt }),
    },
    set,
  };
}

/**
 * `dueDateSetAt` is the moment a due date now colours from ("Colour an
 * action's own deadline as it approaches, and mark it red once passed",
 * issue 473) - the command's own clock whenever `dueDate` becomes non-null,
 * so editing it to a new date restarts the ramp, and cleared along with it.
 *
 * **Setting or clearing it also makes it the person's own, for good**
 * (`dueDateChosenAt`; "Read a due date you say when you capture, on your own
 * calendar", issue 1077) - the first answer wins, as `applySetPriority` says,
 * and unlike `dueDateSetAt` a clear keeps it, since a deliberate clear is an
 * answer too.
 *
 * **Unless a source gave it** (`asTheSource`): a date a connection gives an
 * Item is not the person's choice, so it leaves the marker as it was ("Give
 * each email a Gmail or Outlook connection brings in a due date a set number
 * of days out", issue 1409).
 */
export function applySetDueDate(item: Item, cmd: SetDueDateCommand, asTheSource = false): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return {
    ...item,
    dueDate: cmd.dueDate,
    dueDateSetAt: cmd.dueDate === null ? null : cmd.issuedAt,
    dueDateChosenAt: asTheSource ? item.dueDateChosenAt : (item.dueDateChosenAt ?? cmd.issuedAt),
    updatedAt: cmd.issuedAt,
  };
}

export function applySetTitle(item: Item, cmd: SetTitleCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  return { ...item, title: cmd.title, ...settledBy(item, cmd.issuedAt), updatedAt: cmd.issuedAt };
}

/**
 * Editing either of an Item's two texts takes both of them over from Cockpit,
 * for good ("Clean up a captured note into a clear title and a fuller message",
 * issue 296).
 *
 * **The first answer wins**, exactly as it does for the Workspace an Item
 * belongs to: this records when a person took the texts over, not when they
 * last touched them, so a second edit is not a second answer to the same
 * question. That also makes it safe to write on every edit rather than only the
 * first, which is what keeps this one expression instead of a branch.
 */
function settledBy(item: Item, issuedAt: string): Pick<Item, 'textsSettledAt'> {
  return { textsSettledAt: item.textsSettledAt ?? issuedAt };
}

/**
 * The title and the message Cockpit read out of the captured note, written
 * together ("Clean up a captured note into a clear title and a fuller message",
 * issue 296) - and the other readings offered beside them, where the note
 * genuinely supported more than one ("Offer the other readings when a
 * captured note says two things", issue 297).
 *
 * **Refused outright once a person has taken the texts over**, rather than
 * resolved last-write-wins like everything else here. The clocks are not
 * comparable - this carries the moment the job ran, and an edit carries the
 * device's own - and the rule is not about which happened later anyway: Cockpit
 * may replace what it proposed and never what a person settled, which is the
 * same rule `decideWorkspace` above states for where an Item belongs.
 *
 * **What it guards against is a redelivery arriving after an edit, and nothing
 * else.** At-least-once delivery means the same note will be read twice
 * eventually, and a second reading of texts nobody has touched is *accepted*:
 * it re-reads the same captured message and writes a fresh proposal over the
 * previous one, which costs cents and is worth less than the machinery to
 * prevent it (issue 296, "The second time it runs?"). Only an edit in between
 * makes the second write a clobber, and only that is refused.
 *
 * **`updatedAt` is deliberately left where it is.** Every other handler here
 * refuses a command older than it, so raising it to the moment the job happened
 * to run would let a proposal arriving three seconds after capture refuse an
 * edit made two seconds after capture on a device with a slow connection. A
 * proposal is not a change somebody made, so it does not move the clock other
 * people's changes are measured against; what a browser reads it back through
 * is the account's own change log, not this field.
 *
 * **Stamps `textsProposedAt`, unconditionally.** This is the only place that
 * ever writes it - `captureItem`'s own mechanical write to `title` and
 * `description` leaves it null - which is what lets a later correction be
 * told apart from a title written by hand from the start ("Learn how you
 * write from the titles you correct", issue 394; `docs/text-learning.md`,
 * "What is stored").
 */
export function applyProposedTexts(item: Item, cmd: ProposeItemTextsCommand): Item | null {
  if (item.textsSettledAt !== null) return null;
  // Empty rather than carried as `[]`, matching every other "nothing here"
  // on an Item: most notes have one reading, and null is what says so
  // ("Offer the other readings when a captured note says two things", issue
  // 297).
  return {
    ...item,
    title: cmd.title,
    description: cmd.description,
    readings: cmd.readings.length > 0 ? cmd.readings : null,
    // Proposed with the texts and refused with them; where the reading found
    // no next step the Item keeps what it has (issue 1791).
    nextAction: asNextAction(cmd.nextAction) ?? item.nextAction,
    textsProposedAt: cmd.issuedAt,
  };
}

/**
 * An Own note made what its pasted link's source would have saved ("Read pasted
 * Teams links", issue 1755): where it came from, and the captured message
 * written again as the message read plus the person's words as its note.
 *
 * **The one rewrite of a captured message** (architecture, "Schema
 * conventions"): allowed once, and only while the Item is still an Own note -
 * captured in Cockpit and carrying no source of its own - so null for anything
 * else, which is what makes a second delivery of the same job change nothing.
 *
 * The texts follow the rule any reading does: the ones read where they were
 * given, else the ones a capture makes of the new captured message, and
 * neither where a person has made the texts their own. `updatedAt` is left
 * where it is, for the reason `applyProposedTexts` gives.
 */
export function applyPastedLinkRead(item: Item, cmd: ReadPastedLinkCommand): Item | null {
  // Own: typed, shared from the Android browser or captured over MCP ("Capture link summaries", issue 1853), which an app's capture never is. An app's own link ends it.
  const own = (item.source === CAPTURED_HERE && item.sourceId === null) || item.source === MCP_SOURCE;
  if (!own || item.sourceLink !== null) return null;
  const read: Item = {
    ...item,
    source: cmd.capturedFrom.source,
    sourceId: cmd.capturedFrom.sourceId,
    sourceLink: cmd.capturedFrom.sourceLink ?? null,
    sender: cmd.capturedFrom.sender ?? null,
    sourceTimestamp: cmd.capturedFrom.sourceTimestamp ?? null,
    capturedMessage: cmd.capturedMessage,
  };
  if (item.textsSettledAt !== null) return read;
  if (cmd.texts) {
    return {
      ...read,
      title: cmd.texts.title,
      description: cmd.texts.description,
      readings: cmd.texts.readings.length > 0 ? cmd.texts.readings : null,
      nextAction: asNextAction(cmd.texts.nextAction) ?? item.nextAction,
      textsProposedAt: cmd.issuedAt,
    };
  }
  return { ...read, ...textsFromCapture(cmd.capturedMessage), readings: null };
}

/**
 * Where Cockpit proposes this Item belongs, offered rather than filed
 * ("Propose where a captured note belongs, without filing it there", issue
 * 298).
 *
 * **Unconditional, unlike `applyProposedTexts` beside it.** Whether this may
 * still be written is answered before this runs, in `command-service.ts`: the
 * named Panel is live and the Item is not yet filed anywhere. Neither is a
 * question this function could ask for itself - a Panel's liveness and an
 * Item's filings live in tables this file does not read - so what is left for
 * a domain handler to decide is nothing, and it writes what it was asked.
 *
 * **Replaced at will, the way `decideWorkspace`'s own comment says a proposed
 * routing would need to be**, and for the same reason: there is no settled
 * state to refuse into, because settling a routing *is* filing it. The moment
 * that happens the Item leaves the Inbox, and this proposal - right or wrong
 * - is never read again.
 *
 * **`cmd.reason`'s empty string becomes `null`, not itself.** The wire
 * schema uses the empty string for "no Panel, no reason" the same way the AI
 * layer's own answer does; the column stores absence as `null`, the
 * convention every other cleared text column here follows.
 *
 * **A proposal that does not say how sure it is replaces the fit with
 * nothing**, never keeps the one before it: the fit belongs to the Panel it
 * was given with ("Propose the closest Panel at capture, and draw a less
 * certain one dashed", issue 1107).
 */
export function applyProposedPanel(item: Item, cmd: ProposeItemPanelCommand): Item {
  return {
    ...item,
    proposedPanelId: cmd.panelId,
    proposedPanelReason: cmd.panelId === null ? null : cmd.reason,
    proposedPanelFit: cmd.panelId === null ? null : (cmd.fit ?? null),
  };
}

/**
 * What a waiting note carries once its suggestions have been checked ("Inbox
 * filing suggestions: a waiting note only ever gets one Panel proposed", issue
 * 2037): the ranked list, replaced whole. **The proposed Panel is no longer
 * written**: the chip, its group and Enter read the list, and the three
 * `proposed_panel_*` columns stay as they were until a contract step drops them
 * ("Inbox filing suggestions: the row's chip, groups, Enter and File all only
 * know a Panel", issue 2040).
 *
 * Leaves `updatedAt` alone, as the Panel proposal does: Cockpit's own reading
 * is not a change a person made.
 */
export function applyFilingSuggestions(item: Item, kept: readonly FilingSuggestion[]): Item {
  return { ...item, filingSuggestions: [...kept] };
}

/**
 * What Cockpit proposes doing with this Item, replacing what it proposed before
 * ("Propose what to do with each item before you look", issue 1161) - or null,
 * leaving it as it is, where the proposal was made from an Item that has since
 * changed (`madeFrom` is not its `updatedAt` any more), or for
 * an Item finished with or dismissed, which nobody will send anywhere.
 *
 * Leaves `updatedAt` alone, as the Panel proposal does: Cockpit's own reading is
 * not a change a person made, and touching it would make the next proposal's
 * `madeFrom` stale against itself.
 */
export function applyClaudeProposals(item: Item, cmd: ProposeItemForClaudeCommand): Item | null {
  if (item.updatedAt !== cmd.madeFrom) return null;
  if (item.completedAt !== null || item.deletedAt !== null) return null;
  // Each action says which remembered sentences it was made with, for the
  // review window's *Learned from you* line (issue 1164); none where none were.
  const learnedFrom = cmd.usedSentenceIds ?? [];
  const proposals = cmd.proposals.map((one) =>
    one.destination === 'nothing' || learnedFrom.length === 0 ? one : { ...one, learnedFrom },
  );
  return { ...item, claudeProposals: proposals };
}

/**
 * The captured message is untouched here: it is written by `captureItem` and
 * never again but once, by `applyPastedLinkRead` on an Own note (architecture,
 * "Schema conventions"). That is the whole of its immutability - no trigger,
 * because a column with no other writer needs none.
 */
export function applySetDescription(item: Item, cmd: SetDescriptionCommand): Item | null {
  if (isStale(item, cmd.issuedAt)) return null;
  // An emptied description is a cleared one, so it is stored as absent rather
  // than as an empty string nothing else in the product would distinguish.
  return {
    ...item,
    description: cmd.description || null,
    ...settledBy(item, cmd.issuedAt),
    updatedAt: cmd.issuedAt,
  };
}

/**
 * A note added to an Item after it was captured ("Capture append: add to the
 * Item you just captured with an Add to this button", issue 1640): the
 * addition's row, and the Item as it then stands.
 *
 * **The texts and the captured message are never touched.** The priority and
 * the due date change only where the strip picked one for this addition, by the
 * same rules `set_priority` and `set_due_date` follow, a pick older than the
 * Item's last change included. The Item's update time moves to the addition's,
 * never back.
 */
export function appendToItem(
  item: Item,
  cmd: AppendToItemCommand,
  tenantId: string,
): { addition: Addition; item: Item } {
  const addition: Addition = {
    id: cmd.additionId,
    tenantId,
    itemId: item.id,
    message: cmd.message,
    createdAt: cmd.issuedAt,
  };
  const envelope = { commandId: cmd.commandId, issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: item.id };
  let after = item;
  if (cmd.priority) after = applySetPriority(after, { ...envelope, priority: cmd.priority }) ?? after;
  if (cmd.dueDate) after = applySetDueDate(after, { ...envelope, dueDate: cmd.dueDate }) ?? after;
  const updatedAt = after.updatedAt > cmd.issuedAt ? after.updatedAt : cmd.issuedAt;
  return { addition, item: { ...after, updatedAt } };
}

export function associationFromCommand(cmd: AssociateCommand, tenantId: string): Association {
  return {
    id: cmd.associationId,
    tenantId,
    itemId: cmd.itemId,
    kind: cmd.kind,
    label: cmd.label,
    createdAt: cmd.issuedAt,
  };
}
