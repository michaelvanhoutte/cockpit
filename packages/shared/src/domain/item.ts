import { z } from 'zod';
import { plainWords } from './plain-words.js';
import { swatchSchema } from './swatches.js';

/**
 * The Item + Association model (functional-definition.md §4.2).
 * These are the wire shapes shared by the API and the client; the database
 * schema in apps/api mirrors them with snake_case columns.
 */

/**
 * A connector's id: lowercase words joined by `-`, `_` or `.`. What a source
 * is called on the wire, so a client can draw one it has never heard of as the
 * id itself (`sourceNames` on the snapshot).
 */
export const connectorIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9._-]*$/, 'a connector id is lowercase words joined by - _ or .');

/**
 * Where an Item came from, as it is read: 'internal' means created inside
 * Cockpit, 'mcp' that an app connected to Cockpit captured it (the app's
 * registered name being the Item's `sender`), and anything else is the id of
 * the connector that made it: a Gmail Item is served as `gmail` ("Take source
 * names out of the shared contract", issue 927).
 *
 * **Open on purpose**, and the same for what a capture says as for what is
 * read: a closed list here would need the next source added in the contract,
 * and a client that parses a snapshot would refuse an Item from a source it
 * was not built with. The only sources the contract itself knows are the
 * app's own front doors, `internal` and `mcp`; a connector's id is stamped by
 * the host that runs it, never chosen by the connector ("Take the last source
 * names out of the core's code, and make CI catch them", issue 990).
 */
export const sourceSchema = connectorIdSchema;
export type Source = z.infer<typeof sourceSchema>;

export const prioritySchema = z.enum(['low', 'normal', 'high']);
export type Priority = z.infer<typeof prioritySchema>;

/**
 * How sure a proposed Panel is ("Propose the closest Panel at capture, and
 * draw a less certain one dashed", issue 1107): `clear` where the note plainly
 * belongs there, `closest` where it only fits there better than anywhere else.
 * Two values rather than a number, because the screen draws two kinds of chip.
 */
export const panelFitSchema = z.enum(['clear', 'closest']);
export type PanelFit = z.infer<typeof panelFitSchema>;

/** How long a title may be. A product number, not a storage one (architecture.md §4.4, "packages/shared: schema and command rationale"). */
export const TITLE_LENGTH = 200;

/** How long a Next action may be: one line under the title, so the same size as a title. */
export const NEXT_ACTION_LENGTH = 200;

/** A Next action as stored: trimmed, at most `NEXT_ACTION_LENGTH`; an empty one is no Next action (`asNextAction`). */
export const nextActionSchema = z.string().trim().max(NEXT_ACTION_LENGTH);

/** What a Next action is stored as: the text trimmed, and none where nothing is left. */
export function asNextAction(text: string | null | undefined): string | null {
  return text?.trim() || null;
}

/**
 * An Item carries three texts, answering three different questions
 * (functional-definition.md, "An Item carries three texts"; architecture.md
 * §4.4 for the schema rationale).
 */
export const itemTitleSchema = z
  .string()
  .trim()
  .max(TITLE_LENGTH)
  .refine((title) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title), {
    message: 'a title is a single line, without tabs or line breaks',
  });

/** How long a category may be: a word or a short phrase. A product number, not a storage one. */
export const CATEGORY_LENGTH = 40;

/** What a category longer than `CATEGORY_LENGTH` is refused with, worded for the person who typed it. */
export const CATEGORY_TOO_LONG = `A category is at most ${CATEGORY_LENGTH} characters.`;

/**
 * An Item's category as it is set ("Item categories: an Item can't be given a
 * category", issue 1997): one line, trimmed, 1 to `CATEGORY_LENGTH`
 * characters. Empty is refused rather than read as none, since *No category*
 * is how one is cleared, and a typed blank is more likely a slip than a choice.
 */
export const itemCategorySchema = z
  .string()
  .trim()
  .min(1, { message: 'A category needs at least one letter. Choose No category to clear it.' })
  .max(CATEGORY_LENGTH, { message: CATEGORY_TOO_LONG })
  .refine((category) => isSingleLine(category), { message: 'A category is a single line, without tabs or line breaks.' });

/**
 * How sure a filing suggestion is ("Inbox filing suggestions: a waiting note only ever gets one Panel proposed", issue
 * 2037): `sure` where the note plainly belongs there, `likely` where it probably does, `maybe` where it is a guess.
 * Ranked on one scale across the three kinds below.
 */
export const filingSurenessSchema = z.enum(['sure', 'likely', 'maybe']);
export type FilingSureness = z.infer<typeof filingSurenessSchema>;

/** How many suggestions a waiting note carries at most, and how many of one kind. */
export const FILING_SUGGESTIONS_MOST = 9;
export const FILING_SUGGESTIONS_MOST_OF_A_KIND = 3;

const reasonShown = z.string().trim().min(1).max(300);

/** An id a suggestion names, which is one the call offered: that check is the lock, so the shape here is only that there is one. */
const suggestedId = z.string().trim().min(1).max(100);

/**
 * One way a waiting note could be filed ("Inbox filing suggestions: a waiting note only ever gets one Panel proposed",
 * issue 2037): as a task on a Panel (under a category where the Panel shows them), as a sub-task of an open Item, or as
 * extra information merged into one. The target is checked by the account store as the list lands, and again by the
 * screen against what is open now.
 */
export const filingSuggestionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('panel'),
    panelId: suggestedId,
    category: itemCategorySchema.nullable(),
    reason: reasonShown,
    sureness: filingSurenessSchema,
  }),
  z.object({ kind: z.literal('parent'), itemId: suggestedId, reason: reasonShown, sureness: filingSurenessSchema }),
  z.object({ kind: z.literal('merge'), itemId: suggestedId, reason: reasonShown, sureness: filingSurenessSchema }),
]);
export type FilingSuggestion = z.infer<typeof filingSuggestionSchema>;

/** The ranked list a waiting note carries: at most nine, best first. */
export const filingSuggestionsSchema = filingSuggestionSchema.array().max(FILING_SUGGESTIONS_MOST);


/**
 * Whether two categories are the same one: compared trimmed and ignoring
 * capitals, so *natuur* and *Natuur* are one. Not by the device's locale, so a
 * Turkish one does not make *Insect* and *insect* two; *İ* lowercases to an i
 * with a dot over it, which is folded to plain i, and an accent typed apart from
 * its letter (*Café* pasted from a Mac) is joined to it first.
 */
export function categoryKey(category: string): string {
  return category.trim().normalize('NFC').toLowerCase().replace(/i̇/g, 'i');
}

/** A description is as long as it needs to be and holds line breaks (architecture.md §4.4). */
export const DESCRIPTION_MAX_LENGTH = 60_000;
export const itemDescriptionSchema = z.string().trim().max(DESCRIPTION_MAX_LENGTH);

/**
 * Where a capture came from, when it came from somewhere else - the
 * source-owned slice of an Item, said by whatever front door carried it in
 * ("Save a Teams message to Cockpit", issue 486). Its `source` is `mcp` for an
 * app connection, or the id of the connector whose host carried it in.
 *
 * **`sourceId` is what makes the same save land once.** A connector's choice of
 * it decides what counts as one Item, so it must come from the source's own
 * identifiers rather than be made up.
 */
export const capturedFromSchema = z.object({
  source: sourceSchema,
  sourceId: z.string().trim().min(1).max(500),
  sourceLink: z.url().max(2_000).optional(),
  sender: z.string().trim().min(1).max(TITLE_LENGTH).optional(),
  sourceTimestamp: z.iso.datetime().optional(),
});
export type CapturedFrom = z.infer<typeof capturedFromSchema>;

/**
 * One other way a captured note could be read, offered beside the reading
 * Cockpit already proposed ("Offer the other readings when a captured note
 * says two things", issue 297; architecture.md §4.4).
 */
export const itemReadingSchema = z.object({
  title: itemTitleSchema.refine((title) => title.length > 0, {
    message: 'a reading has to name the note',
  }),
  description: itemDescriptionSchema,
  meaning: z.string().trim().min(1),
});
export type ItemReading = z.infer<typeof itemReadingSchema>;

/**
 * The device's IANA time zone, as a capture carries it ("Read a due date you
 * say when you capture, on your own calendar", issue 1077) - `Europe/Brussels`,
 * `America/Argentina/Buenos_Aires`, `UTC`, `Etc/GMT+5`.
 *
 * **Checked for shape only, never against a list of zones.** A zone the
 * browser knows and the server's runtime does not would otherwise refuse the
 * whole capture, which the outbox reads as a refusal and stops sending. A
 * well-formed name the server cannot read is stored and read as no zone
 * (`captureDay`, apps/api/src/domain/capture-day.ts).
 */
export const captureTimeZoneSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/u, { message: 'not a time zone name' });

/**
 * Fields are kept in three groups — write-once, source-owned, app-owned
 * (architecture.md, "Schema conventions"; §4.4 for what that means field by
 * field on this schema).
 */
export const itemSchema = z.object({
  id: z.uuid(),
  tenantId: z.string(),
  /** The Workspace this Item belongs to — or, while `workspaceDecided` is false, the one it was captured from. */
  workspaceId: z.string(),
  /** Whether anybody has said which Workspace this Item belongs to ("Capture something before you know which workspace it belongs to", issue 165; architecture.md §4.4). Read through `workspaceIsDecided` rather than directly. */
  workspaceDecided: z.boolean(),

  // -- write-once --
  /** What arrived, or what you said, as it stood when the Item was made. See `textsFromCapture`. */
  capturedMessage: z.string().nullable(),
  /** The device's time zone when the person captured this, beside `createdAt`, the instant they did - the calendar a stated due date is read on ("Read a due date you say when you capture, on your own calendar", issue 1077). Null for every other front door, and for every Item from before it. Permissive here, checked on the way in (`captureTimeZoneSchema`). */
  capturedTimeZone: z.string().nullable(),

  // -- source-owned --
  source: sourceSchema,
  sourceId: z.string().nullable(),
  sourceLink: z.url().nullable(),
  sender: z.string().nullable(),
  sourceTimestamp: z.iso.datetime().nullable(),
  /** Tombstone written by reconciliation when the source resolved/removed it. */
  sourceResolvedAt: z.iso.datetime().nullable(),

  // -- app-owned --
  /** Permissive here, capped on the way in (`setTitleSchema`) — architecture.md §4.4. */
  title: z.string(),
  description: z.string().nullable(),
  /** When the title and description were taken over from Cockpit's own reading, and null while still Cockpit's to replace ("Clean up a captured note into a clear title and a fuller message", issue 296; architecture.md §4.4). */
  textsSettledAt: z.iso.datetime().nullable(),
  /** When Cockpit proposed the two texts above, and null where nothing has - either enrichment has not run yet or never will. Tells a real proposal apart from the mechanical write `capture_item` makes to the same two columns ("Learn how you write from the titles you correct", issue 394; `docs/text-learning.md`). */
  textsProposedAt: z.iso.datetime().nullable(),
  /** The other ways this note could genuinely be read, where Cockpit found any (issue 297; architecture.md §4.4). */
  readings: itemReadingSchema.array().nullable(),
  /** The Panel Cockpit thinks this note belongs on, proposed rather than filed ("Propose where a captured note belongs, without filing it there", issue 298; architecture.md §4.4). */
  proposedPanelId: z.uuid().nullable(),
  /** Why, beside the Panel above — in words meant for the row's own hover text. Null exactly when `proposedPanelId` is. */
  proposedPanelReason: z.string().nullable(),
  /** How sure Cockpit is of the Panel above ("Propose the closest Panel at capture, and draw a less certain one dashed", issue 1107). Null where nothing said, which reads as `clear`: every proposal from before it, and every re-proposal until it says too. */
  proposedPanelFit: panelFitSchema.nullable(),
  /** The ranked ways this waiting note could be filed, worked out in the background and replaced whole each time ('Inbox filing suggestions: a waiting note only ever gets one Panel proposed', issue 2037). Null until worked out. Optional, so a saved read from before it still draws and reads as none. */
  filingSuggestions: filingSuggestionsSchema.nullable().optional(),
  /** The current, always-editable next-action label (functional-definition.md §6.1). */
  nextAction: z.string().nullable(),
  /** When this was finished with — a time rather than a flag ("An item is either yours to deal with or finished with", issue 154; architecture.md §4.4). App-owned: a re-sync never clears it. */
  completedAt: z.iso.datetime().nullable(),
  /** When work on this started, cleared by going back to To do and kept by finishing with it ("Mark an item In progress, and see since when", issue 568). See `itemStatus`. */
  startedAt: z.iso.datetime().nullable(),
  /** When this first started waiting for a reply: kept by every status change, by Done and by waiting again, and ended only by *Stop waiting* or their reply ("Set an Item Waiting for reply, and wait again after chasing", issue 1463; "Board view: setting an Item waiting takes it out of In progress", issue 1893). See `isWaiting`. A default, so a saved read from before it still draws. */
  waitingSince: z.iso.datetime().nullable().default(null),
  /**
   * The stage it is at inside In progress, an id from one of its Workspace's
   * stage lists, and null for none ("Board view: an Item's step in a process
   * can't be recorded", issue 1895). Set by choosing a stage, which starts it;
   * cleared by To do and by plain In progress; kept by Done, so undoing Done
   * puts it back. A default, so a saved read from before it still draws.
   */
  stageId: z.string().nullable().default(null),
  /**
   * How it ended, an id from one of its Workspace's stage lists' endings, and null for none ("Endings: closing an Item records nothing about how it ended", issue 1956). Set by closing it with one, kept while it is done and cleared by reopening it. A default, so a saved read from before it still draws.
   */
  endingId: z.string().nullable().default(null),
  /**
   * The word or short phrase the person filed it under, and null for none ("Item categories: an Item can't be given a
   * category", issue 1997). Permissive here, checked on the way in (`itemCategorySchema`). A default, so a saved read
   * from before it still draws, every Item with no category.
   */
  category: z.string().nullable().default(null),
  /**
   * The mark the person gave it, one of the eight swatch names, and null for none ("Item colour: an Item can't carry a
   * mark of your own", issue 2152). Read tolerantly: a name this release does not know, or no field at all (a saved
   * read from before it), is none, so one bad row never fails a Workspace read. Checked on the way in
   * (`swatchSchema`, by `set_item_colour`).
   */
  // The API's own document has no description of a catch, and otherwise cannot be built at all.
  colour: swatchSchema.nullable().catch(null).meta({ type: ['string', 'null'] }).default(null),
  priority: prioritySchema.nullable(),
  /** When the person first set or cleared `priority` - by a capture that carried one or by an edit - and null while Cockpit may still set it from what the note said ("Read a priority you say when you capture", issue 1076). */
  prioritySetAt: z.iso.datetime().nullable(),
  dueDate: z.iso.date().nullable(),
  /** When `dueDate` was last set, non-null exactly when `dueDate` is - what a row's own colour ramps from ("Colour an action's own deadline as it approaches, and mark it red once passed", issue 473). Null on an item that carried a due date before this shipped; the ramp falls back to `createdAt` for those. */
  dueDateSetAt: z.iso.datetime().nullable(),
  /** When the person first set or cleared `dueDate` - by a capture that carried one or by an edit - and null while Cockpit may still set it from what the note said ("Read a due date you say when you capture, on your own calendar", issue 1077). Unlike `dueDateSetAt`, never cleared, so a deliberate clear still counts as set. */
  dueDateChosenAt: z.iso.datetime().nullable(),
  /**
   * The old recurring item an Item came from, which the server sent until "Recurring items: the old recurring tables
   * and the Item's link to them are stored but no longer read…" (issue 2237) stopped reading it and then dropped
   * it: accepted and never read, so a Workspace this device saved before then is still drawn offline.
   */
  seriesId: z.uuid().nullable().optional(),
  /**
   * How often this Item repeats, and null for one that does not ("Recurring items: there is no way to make an Item repeat
   * from the Item itself", issue 2234). Finishing or dismissing it makes the next Item. Optional, with its two
   * companions, so a saved read from before them still draws and reads as not repeating.
   */
  // The five of `REPEAT_FREQUENCIES` (series.ts), which imports this file and so cannot be imported here.
  repeatFrequency: z.enum(['daily', 'weekly', 'monthly', 'quarterly', 'yearly']).nullable().optional(),
  /** The day the schedule counts from: the Item's own due date, which moving the due date moves, or the day it was made to repeat where it has none. */
  repeatAnchorOn: z.iso.date().nullable().optional(),
  /** The time zone "never before today" is judged in, as the device sent it when the schedule was set. */
  repeatTimeZone: z.string().nullable().optional(),
  /** The one image attachment of this Item that stands for it, and null while none does ("Item form: there is no way to mark which image stands for an Item", issue 1863). Names an attachment the Item may no longer own after a Merge moved its files, so a reader checks it is among the Item's own. Optional, so a saved read from before it still draws and reads as none. */
  thumbnailAttachmentId: z.uuid().nullable().optional(),
  unseen: z.boolean(),
  /** Tombstone, never a hard delete (architecture.md §4.2). */
  deletedAt: z.iso.datetime().nullable(),

  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /**
   * How many Items this one holds, and how many of those are done ("Brainstorming: an
   * Item can't hold other Items", issue 1825): "2 of 3 done", true whatever the
   * snapshot leaves out. Kept by the store; optional, since a copy saved by an
   * older release holds none.
   */
  childrenCount: z.number().int().nonnegative().optional(),
  childrenDone: z.number().int().nonnegative().optional(),
});
export type Item = z.infer<typeof itemSchema>;

/** What a row says about an Item nobody has named. */
export const UNTITLED = 'Untitled';

/**
 * What names an Item everywhere it is named - the undo bar, a drag, Find item:
 * its title, or *Untitled*. Only the row and the form draw the Next action
 * (architecture.md, `itemLabel`).
 */
export function itemLabel(item: Pick<Item, 'title'>): string {
  return item.title.replace(/\s+/gu, ' ').trim() || UNTITLED;
}

/**
 * The title and description an Item is made with, from the one text capture
 * takes (architecture.md §4.4, "What names an item at capture").
 */
export function textsFromCapture(message: string): { title: string; description: string | null } {
  // The words on one line (`plainWords` closes up exactly what `itemTitleSchema`
  // refuses), cut after the Markdown is gone so the cap counts what is shown.
  const title = cutTo(plainWords(message), TITLE_LENGTH);
  return { title, description: title === message ? null : message };
}

/**
 * The title a capture holding only files is given: the first file's name on one line, cut to `TITLE_LENGTH` ("Capture: a
 * capture holding only files is refused while the note box is empty", issue 2148). Not run through `plainWords`: a file
 * name such as *Screenshot_20261203-142210.png* is not Markdown.
 */
export function titleFromFileName(name: string): string {
  // A name of only whitespace gives *Untitled*, as an Item with no title reads everywhere.
  // Cut to the 255 the command keeps of a name first, so the device and the server collapse the same text.
  return cutTo(name.slice(0, 255).replace(/\s+/gu, ' ').trim(), TITLE_LENGTH) || UNTITLED;
}

/**
 * What a new capture is made with: its two texts and the words it keeps as said. A capture with words is named by them as
 * always (`textsFromCapture`), or by a title its caller gave; one with no words is named by its first file and keeps no
 * captured words, which is what its reading is told by.
 */
export function textsOfNewCapture(note: { message: string; title?: string | undefined; files?: readonly { name: string }[] | undefined }): {
  title: string;
  description: string | null;
  capturedMessage: string | null;
} {
  // Only a capture that names files: an empty message with a title and no files (a connector's) is made as it always was.
  if (note.message === '' && (note.files?.length ?? 0) > 0) {
    return { title: note.title ?? titleFromFileName(note.files?.[0]?.name ?? ''), description: null, capturedMessage: null };
  }
  // A title that is the whole message leaves no description, as the one a note's own words make does.
  const texts = note.title ? { title: note.title, description: note.message === note.title ? null : note.message } : textsFromCapture(note.message);
  return { ...texts, capturedMessage: note.message };
}

/**
 * The first `limit` characters, without splitting one in half. A character
 * outside the BMP is two code units and the cap counts code units, so a cut at
 * the limit can land between the two and leave a lone surrogate - half an emoji
 * that renders as a replacement box.
 */
export function cutTo(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const lead = text.charCodeAt(limit - 1);
  return text.slice(0, lead >= 0xd800 && lead <= 0xdbff ? limit - 1 : limit);
}

/** Whether this Item belongs to a Workspace at all yet (see `workspaceDecided`). */
export function workspaceIsDecided(item: Pick<Item, 'workspaceDecided'>): boolean {
  return item.workspaceDecided !== false;
}

/** Whether this Item has another reading genuinely worth offering right now (issue 297). */
export function itemHasOpenReadings(item: Pick<Item, 'readings' | 'textsSettledAt'>): boolean {
  return item.textsSettledAt === null && !!item.readings && item.readings.length > 0;
}

/** The three things an Item can be, in the order they are offered ("Mark an item In progress, and see since when", issue 568). Waiting is a flag beside them (`isWaiting`), not a fourth. */
export const ITEM_STATUSES = ['to_do', 'in_progress', 'done'] as const;
export const itemStatusSchema = z.enum(ITEM_STATUSES);
export type ItemStatus = z.infer<typeof itemStatusSchema>;

/**
 * An Item's status, worked out from its finish and its start rather than
 * stored ("Mark an item In progress, and see since when", issue 568): finished
 * with wins, then started. Finishing with it leaves the start alone, which is
 * what lets undoing Done return to To do or In progress. **Waiting is read
 * beside it** (`isWaiting`) and never changes it ("Board view: setting an Item
 * waiting takes it out of In progress", issue 1893).
 */
export function itemStatus(item: Pick<Item, 'startedAt' | 'completedAt'>): ItemStatus {
  if (item.completedAt) return 'done';
  if (item.startedAt) return 'in_progress';
  return 'to_do';
}

/**
 * Whether an Item is waiting for a reply, as a flag beside its status: any open
 * Item can be. A finished Item is not shown as waiting, though Done keeps the
 * wait, so undoing Done brings it back.
 */
export function isWaiting(item: Pick<Item, 'completedAt' | 'waitingSince'>): boolean {
  return !item.completedAt && !!item.waitingSince;
}

/**
 * How many days *Wait for reply…* offers to wait before the Item is due
 * ("Set an Item Waiting for reply, and wait again after chasing", issue 1463):
 * 3 for an account that has not chosen in Settings › Follow-ups ("Choose in
 * Settings how many days to wait for a reply", issue 1465).
 */
export const FOLLOW_UP_DAYS = 3;
/** The waits the popover offers in one press. */
export const FOLLOW_UP_CHOICES = [1, 3, 7, 14] as const;
/** The longest wait: a whole number of days from 1 to this. */
export const MOST_FOLLOW_UP_DAYS = 365;
export const followUpDaysSchema = z.number().int().min(1).max(MOST_FOLLOW_UP_DAYS);

/**
 * How many days after today a reply makes an Item due ("Waiting for reply:
 * ending a wait, or their reply in a followed conversation, leaves the wrong
 * due date", issue 1952): *Stop waiting*, and their reply in a followed
 * conversation. 1 for an account that has not chosen in Settings › Follow-ups.
 */
export const REPLY_DAYS = 1;
/** A reply's delay: a whole number of days from 0, today, to `MOST_FOLLOW_UP_DAYS`. */
export const replyDaysSchema = z.number().int().min(0).max(MOST_FOLLOW_UP_DAYS);

/** What an Association can point at (functional-definition.md §4.2). */
export const associationKindSchema = z.enum(['person', 'project', 'topic']);
export type AssociationKind = z.infer<typeof associationKindSchema>;

export const associationSchema = z.object({
  id: z.uuid(),
  tenantId: z.string(),
  itemId: z.uuid(),
  kind: associationKindSchema,
  /** Human label of the target ("Anna", "Project Falcon", "Research"). */
  label: z.string(),
  createdAt: z.iso.datetime(),
});
export type Association = z.infer<typeof associationSchema>;

/**
 * Names are compared trimmed and case-insensitively; the cap is a product
 * decision, not a storage one (architecture.md §4.4). Shared by
 * `dashboardNameSchema` and `panelNameSchema` — only where uniqueness is scoped differs between them.
 */
export const NAME_MAX_LENGTH = 60;

/**
 * Whether `text` is a single line — refused rather than cleaned up
 * (architecture.md §4.4). The one predicate `workspaceNameSchema` below and
 * any sibling single-line text schema share, so a rule about what counts as
 * "one line" cannot drift between them — `attachmentFilenameSchema`
 * (`domain/attachment.ts`) is the one that isn't this schema itself, since
 * it needs a different length cap.
 */
export function isSingleLine(text: string): boolean {
  return !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);
}

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(NAME_MAX_LENGTH)
  .refine(isSingleLine, { message: 'a name is a single line, without tabs or line breaks' });

export const workspaceSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  /** Permissive read-back field, for the reason every one below is (architecture.md §4.4). */
  name: z.string(),
  /** The Workspace's four colors (functional-definition.md, "Container hierarchy"; architecture.md §4.4). */
  color: z.string(),
  bar: z.string(),
  ground: z.string(),
  header: z.string(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** A Dashboard's name obeys exactly the rules a Workspace's does, by being the same schema ("Add and switch dashboards", issue 32). */
export const dashboardNameSchema = workspaceNameSchema;

/**
 * A Dashboard: a named view inside a Workspace, which you switch between like
 * tabs (functional-definition.md, "Container hierarchy"; architecture.md §4.4
 * for the read-back fields).
 */
export const dashboardSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  workspaceId: z.string(),
  name: z.string(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
