import { z } from 'zod';
import { swatchSchema } from './domain/swatches.js';
import { boardCoordinateSchema } from './domain/board.js';
import {
  attachmentContentTypeSchema,
  attachmentFilenameSchema,
  MAX_ATTACHMENT_SIZE,
} from './domain/attachment.js';
import {
  associationKindSchema,
  capturedFromSchema,
  captureTimeZoneSchema,
  dashboardNameSchema,
  filingSuggestionsSchema,
  followUpDaysSchema,
  itemCategorySchema,
  itemDescriptionSchema,
  itemReadingSchema,
  itemTitleSchema,
  nextActionSchema,
  panelFitSchema,
  prioritySchema,
  replyDaysSchema,
  TITLE_LENGTH,
  workspaceNameSchema,
} from './domain/item.js';
import { CONVERSATION_EXCERPT_LENGTH, conversationAddressesSchema, conversationTurnBySchema } from './domain/conversation.js';
import { recurringItemContentSchema } from './domain/recurring-item.js';
import { repeatFrequencySchema, repeatRuleSchema } from './domain/series.js';
import { CHILDREN_ADDED_AT_ONCE } from './domain/item-children.js';
import type { boardCommandSchemas } from './commands-board.js';
import type { stageCommandSchemas } from './commands-stages.js';
import type { combineCommandSchemas } from './commands-combine.js';
import type { reportCommandSchemas, reportClaudeRunSchema } from './commands-report.js';
import type { startCommandSchemas } from './commands-start.js';
import type { digestCommandSchemas } from './commands-digest.js';
import type { splitCommandSchemas } from './commands-split.js';
import type { storyCommandSchemas } from './commands-story.js';
import {
  CLAUDE_PROMPT_LIMIT,
  claudeDestinationSchema,
  claudeFolderSchema,
} from './domain/claude-send.js';
import { CLAUDE_START_LIMIT } from './domain/claude-start.js';
import { dueInDaysSchema, ownAliasSchema } from './domain/source-account.js';
import { itemFormPresentationSchema } from './domain/item-form-presentation.js';
import { guideNameSchema, settledByAPersonSchema } from './domain/guides.js';
import {
  filterConditionSchema,
  filterGroupingSchema,
  panelSortSchema,
  panelColumnsSchema,
  panelGroupingSchema,
  panelViewSchema,
  panelNewSectionsAtSchema,
  panelCardSizeSchema,
  panelKindSchema,
  panelNameSchema,
  rowInputSchema,
} from './domain/panel.js';
import { hexColorSchema } from './domain/workspace-themes.js';

/** What a change to the whole account names instead of a workspace: the Item form's presentation, the Follow-ups number, the guides it has settled. */
export const ACCOUNT_WIDE = 'account';

/**
 * A field a command no longer takes: refused with `error` rather than dropped,
 * since an unknown key is dropped in silence. Described to the API's own
 * document (`/v1/openapi.json`) as accepting nothing, since its generator has
 * no description of its own for a field that can never be given.
 */
function refusedField(error: string, wasA: 'string' | 'boolean') {
  return z.never({ error }).meta({ type: wasA, not: {}, description: error }).optional();
}

/**
 * Mutations are commands, not object PUTs (architecture.md, "Mutations are
 * commands, not object PUTs"). Every command carries a client-generated command
 * ID (idempotent retries) and the client timestamp (last-write-wins conflict
 * resolution).
 */
export const commandEnvelopeSchema = z.object({
  commandId: z.uuid(),
  /** Client wall-clock time when the command was issued. */
  issuedAt: z.iso.datetime(),
  workspaceId: z.string(),
});

/**
 * create_workspace (architecture.md §4.4, "packages/shared: schema and command
 * rationale"). `workspaceId` *is* the new workspace's id; `panelId` its first
 * panel's, for the same client-generated-uuid reason.
 */
export const createWorkspaceSchema = commandEnvelopeSchema.extend({
  workspaceId: z.uuid(),
  panelId: z.uuid(),
  name: workspaceNameSchema,
});
export type CreateWorkspaceCommand = z.infer<typeof createWorkspaceSchema>;

/** rename_workspace (architecture.md §4.4). */
export const renameWorkspaceSchema = commandEnvelopeSchema.extend({
  name: workspaceNameSchema,
});
export type RenameWorkspaceCommand = z.infer<typeof renameWorkspaceSchema>;

/** delete_workspace (architecture.md §4.4). */
export const deleteWorkspaceSchema = commandEnvelopeSchema;
export type DeleteWorkspaceCommand = z.infer<typeof deleteWorkspaceSchema>;

/** reorder_workspaces — the whole order, not the move that produced it (architecture.md §4.4, "a whole order, never a relative move"). */
export const reorderWorkspacesSchema = commandEnvelopeSchema
  .extend({
    workspaceIds: z.array(z.string().min(1)).min(1),
  })
  .refine((cmd) => new Set(cmd.workspaceIds).size === cmd.workspaceIds.length, {
    message: 'a workspace can only be in one place in the order',
    path: ['workspaceIds'],
  })
  .refine((cmd) => cmd.workspaceIds.includes(cmd.workspaceId), {
    message: 'the workspace that moved is not in the order',
    path: ['workspaceIds'],
  });
export type ReorderWorkspacesCommand = z.infer<typeof reorderWorkspacesSchema>;

/**
 * set_workspace_theme — all four colors together (architecture.md §4.4). The
 * server refuses a `color` that is not one of the eight palette accents
 * (`hexColorSchema` only validates `#rrggbb` shape, not membership), and
 * stores that accent alone, whatever the other three say.
 */
export const setWorkspaceThemeSchema = commandEnvelopeSchema.extend({
  color: hexColorSchema,
  bar: hexColorSchema,
  ground: hexColorSchema,
  header: hexColorSchema,
});
export type SetWorkspaceThemeCommand = z.infer<typeof setWorkspaceThemeSchema>;

/** add_dashboard (architecture.md §4.4). */
export const addDashboardSchema = commandEnvelopeSchema.extend({
  dashboardId: z.uuid(),
  /** The panel it arrives with, for the reason `create_workspace` carries one. */
  panelId: z.uuid(),
  name: dashboardNameSchema,
});
export type AddDashboardCommand = z.infer<typeof addDashboardSchema>;

/** rename_dashboard (architecture.md §4.4). */
export const renameDashboardSchema = commandEnvelopeSchema.extend({
  dashboardId: z.string(),
  name: dashboardNameSchema,
});
export type RenameDashboardCommand = z.infer<typeof renameDashboardSchema>;

/** delete_dashboard (architecture.md §4.4). */
export const deleteDashboardSchema = commandEnvelopeSchema.extend({
  dashboardId: z.string(),
});
export type DeleteDashboardCommand = z.infer<typeof deleteDashboardSchema>;

/**
 * reorder_dashboards — the whole order of one workspace's dashboards, not the
 * move that produced it (architecture, "A whole order, never a relative move").
 *
 * The envelope's `workspaceId` is the scope rather than decoration: a dashboard
 * order belongs to one workspace, so the same id may sit in two orders that
 * know nothing about each other.
 */
export const reorderDashboardsSchema = commandEnvelopeSchema
  .extend({
    dashboardId: z.string().min(1),
    dashboardIds: z.array(z.string().min(1)).min(1),
  })
  .refine((cmd) => new Set(cmd.dashboardIds).size === cmd.dashboardIds.length, {
    message: 'a dashboard can only be in one place in the order',
    path: ['dashboardIds'],
  })
  .refine((cmd) => cmd.dashboardIds.includes(cmd.dashboardId), {
    message: 'the dashboard that moved is not in the order',
    path: ['dashboardIds'],
  });
export type ReorderDashboardsCommand = z.infer<typeof reorderDashboardsSchema>;

/** add_panel (architecture.md §4.4). */
export const addPanelSchema = commandEnvelopeSchema.extend({
  dashboardId: z.string(),
  panelId: z.uuid(),
  name: panelNameSchema,
  /** Defaulted rather than required, so a client that has never heard of kinds adds the panel it always added. */
  kind: panelKindSchema.default('items'),
});
export type AddPanelCommand = z.infer<typeof addPanelSchema>;

/** rename_panel (architecture.md §4.4). */
export const renamePanelSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  name: panelNameSchema,
});
export type RenamePanelCommand = z.infer<typeof renamePanelSchema>;

/**
 * set_panel_settings — what the Panel settings form changed, all of it or none
 * ("Change a Panel's name and settings in one Panel settings form", issue 1206).
 *
 * Only the fields the form changed travel, so a second tab's change to a field
 * this form never touched is not written over. `rename_panel` and
 * `set_panel_never_propose` stay beside it for a tab still on an older release.
 */
export const setPanelSettingsSchema = commandEnvelopeSchema
  .extend({
    panelId: z.uuid(),
    name: panelNameSchema.optional(),
    /** A Panel of items only. */
    neverPropose: z.boolean().optional(),
    /**
     * Read-only and Show formatting, which only a Panel of text had
     * ("Dashboards: Panels of text go unused", issue 1932). Refused rather
     * than stripped, so a tab still on an older release gets its change back
     * with a reason instead of a save that quietly did less than it showed.
     */
    readOnly: refusedField('a Panel no longer has a Read-only setting', 'boolean'),
    format: refusedField('a Panel no longer has a Show formatting setting', 'string'),
    /** A Panel of items or a Filter; null is one list. */
    columns: panelColumnsSchema.nullable().optional(),
    /** A Panel of items or a Filter; null is the list ("Board view: a Panel can only be a list", issue 1896). */
    view: panelViewSchema.nullable().optional(),
    /** A Panel of items only. Whether its rows go under a heading per category: on or off, never back to taking it from the sort ("Item categories: showing them is a Sort criterion you have to edit the sort for…", issue 2017). */
    showCategories: z.boolean().optional(),
    /**
     * A Panel of items only. How it puts its rows under headings: none, per category or per day it was created ("Reading digest: a Panel can't show which day its Items came in…", issue 2444). Sent beside `showCategories` by no tab of this release; a tab on the older release sends the switch alone, which sets category or none. Where both come, this one is kept and the switch is written to agree with it.
     */
    groupedBy: panelGroupingSchema.optional(),
    /** A Panel of items only. Where *New section* goes in an Item's description; null is the bottom ("Description notebook: today's notes need a heading typed by hand", issue 1959). */
    newSectionsAt: panelNewSectionsAtSchema.nullable().optional(),
    /** A whiteboard only. How wide its cards are drawn; null is Standard ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302). */
    cardSize: panelCardSizeSchema.nullable().optional(),
  })
  .refine(
    (cmd) =>
      cmd.name !== undefined ||
      cmd.neverPropose !== undefined ||
      cmd.columns !== undefined ||
      cmd.view !== undefined ||
      cmd.showCategories !== undefined ||
      cmd.groupedBy !== undefined ||
      cmd.newSectionsAt !== undefined ||
      cmd.cardSize !== undefined,
    { message: 'a save with nothing changed is not a command', path: ['name'] },
  );
export type SetPanelSettingsCommand = z.infer<typeof setPanelSettingsSchema>;

/** delete_panel (architecture.md §4.4). */
export const deletePanelSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
});
export type DeletePanelCommand = z.infer<typeof deletePanelSchema>;

/**
 * restore_panel and restore_dashboard — a deleted Panel or Dashboard put back as its delete left it ("MCP structure tools:
 * a Panel or Dashboard deleted over MCP can't be put back…", issue 2317): untombstoned, a Panel in the row it sat in (or
 * a row of its own where that row has gone, or at the foot where its delete kept no place), its Items' filings and the
 * stages its delete cleared put back where nothing changed them since. Sent by `edit_panels` and `edit_dashboards`
 * alone, never posted as JSON: the store finds the Workspace from the Panel or Dashboard, so the envelope's
 * `workspaceId` is not read, and logs the change under the one it found.
 */
export const restorePanelSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
});
export type RestorePanelCommand = z.infer<typeof restorePanelSchema>;

export const restoreDashboardSchema = commandEnvelopeSchema.extend({
  dashboardId: z.string().min(1),
});
export type RestoreDashboardCommand = z.infer<typeof restoreDashboardSchema>;

/** How many Items, Panels or stages a delete's or restore's answer names; the rest are counted. */
export const MOST_NAMED_IN_A_REMOVAL = 20;

/** An Item by its label and a stage by its name, as a reply names them. */
const itemStageSchema = z.object({ item: z.string(), stage: z.string() });

/**
 * What a `delete_panel` or `delete_dashboard` took and cleared: a Dashboard's live Panels by name, the Items it left in
 * the Inbox by label, and the stages it cleared, each list the first `MOST_NAMED_IN_A_REMOVAL` with the whole count.
 */
export const removalSchema = z.object({
  panels: z.array(z.string()),
  toInbox: z.array(z.string()),
  toInboxCount: z.number().int().min(0),
  stagesCleared: z.array(itemStageSchema),
  stagesClearedCount: z.number().int().min(0),
});
export type Removal = z.infer<typeof removalSchema>;

/**
 * What a `restore_panel` or `restore_dashboard` put back and left: the name it has now (`renamedFrom` where its own was
 * taken since), the Dashboard a Panel is on or the Workspace a Dashboard is in, where a Panel went (`row`, its own row;
 * `own_row`, a row of its own where that row was; `foot`, the foot, where its delete kept no place; absent on a Dashboard nobody has arranged), whether its delete
 * kept no record at all (`noRecord`), the stages put back, the Items whose stage was left as the person changed it since,
 * and the Items that stayed on a Panel of another stage list and came off the restored one.
 */
export const restoralSchema = z.object({
  name: z.string(),
  renamedFrom: z.string().optional(),
  where: z.string(),
  place: z.enum(['row', 'own_row', 'foot']).optional(),
  noRecord: z.boolean(),
  stagesBack: z.array(itemStageSchema),
  stagesBackCount: z.number().int().min(0),
  stagesLeft: z.array(z.string()),
  stagesLeftCount: z.number().int().min(0),
  offRestored: z.array(z.object({ item: z.string(), panel: z.string(), on: z.string() })),
  offRestoredCount: z.number().int().min(0),
});
export type Restoral = z.infer<typeof restoralSchema>;

/**
 * move_panel_to_dashboard — a Panel taken off the dashboard it was made on and
 * given to another of the same workspace, placement and all ("Move a panel to
 * another dashboard, from its menu or by dragging it onto a tab", issue 439;
 * architecture.md §4.4).
 *
 * `dashboardId` names the *target* - the source is the panel's own, read off
 * the row rather than sent, so a stale client cannot move a panel from
 * somewhere it no longer is.
 */
export const movePanelToDashboardSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  dashboardId: z.string(),
});
export type MovePanelToDashboardCommand = z.infer<typeof movePanelToDashboardSchema>;

/** set_panel_never_propose — whether a Panel of items is kept out of routing proposals ("Keep a Panel out of proposals with Never propose", issue 848). */
export const setPanelNeverProposeSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  neverPropose: z.boolean(),
});
export type SetPanelNeverProposeCommand = z.infer<typeof setPanelNeverProposeSchema>;

/**
 * set_panel_colour — a Panel's colour, one of the eight swatches or null for
 * *None* ("Brainstorming: Panels can't be told apart at a glance", issue 1832).
 * Only a Panel has one: no command gives an Item a colour.
 */
export const setPanelColourSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  colour: swatchSchema.nullable(),
});
export type SetPanelColourCommand = z.infer<typeof setPanelColourSchema>;

/**
 * set_panel_filter — what a Filter shows, whole ("Add a Filter panel that shows
 * every filed item due in a window", issue 463).
 *
 * The whole Filter rather than the row that changed: the question is saved at
 * once, and two people editing it is the later save standing rather than a
 * merge nobody asked for. No rows is a real answer — the Filter goes back to saying it has
 * nothing chosen.
 *
 * **Sets only** ("Let a Filter hold sets of rows joined by or", issue 1737): an
 * Item shows when it meets every row of any one set, and meets a row by
 * meeting any one of its conditions. The `rows` a tab on the previous release
 * sends is refused, since accepting it as one set would let that tab overwrite
 * a Filter of several sets with only the part it could read.
 *
 * **Capped across all sets**: this is written into a column every snapshot of the Workspace
 * then carries to every device on it, and nothing downstream bounds it the way
 * an `order` is bounded by the Items it names. Far past any question built a
 * condition at a time.
 */
export const CONDITIONS_LIMIT = 50;
export const setPanelFilterSchema = commandEnvelopeSchema
  .extend({
    panelId: z.uuid(),
    // An empty row or set would be met by every Item or none depending on how
    // it was read, so it is refused rather than given a meaning.
    sets: z.array(z.array(z.array(filterConditionSchema).min(1)).min(1)).max(CONDITIONS_LIMIT),
    /**
     * What the Filter's Items are grouped under ("Group a Filter panel's items
     * by the Dashboard or Panel they are filed on", issue 805). Left out means
     * `none`. A grouping the contract does not name is refused rather than
     * defaulted: a save is the one place a value is chosen, so reading it back
     * as something else would hide the bug.
     */
    groupBy: filterGroupingSchema.default('none'),
  })
  .refine((cmd) => cmd.sets.flat().reduce((total, row) => total + row.length, 0) <= CONDITIONS_LIMIT, {
    message: `a Filter holds at most ${CONDITIONS_LIMIT} conditions`,
    path: ['sets'],
  })
  // A field already in a row is not offered a second time in it ("Filter a
  // Filter panel by priority and type", issue 464); this is that same rule
  // refused server-side too, so a stale client cannot send what its own menu
  // would no longer offer it. The same field in two rows is a real question.
  .refine(
    (cmd) =>
      cmd.sets.every((set) =>
        set.every((row) => new Set(row.map((condition) => condition.field)).size === row.length),
      ),
    { message: 'a field appears once in a row of a Filter', path: ['sets'] },
  );
export type SetPanelFilterCommand = z.infer<typeof setPanelFilterSchema>;

/**
 * set_panel_sort — how a Panel of items draws its rows, whole, or null for
 * Manual ("Sort a panel of items by the fields you choose", issue 526).
 *
 * Whole for the reason `set_panel_filter` is. Null rather than an empty list is
 * Manual, which `panelSortSchema` refuses, so there is one way to say it. The
 * filings are never touched, so going back to Manual gives back the order you
 * set.
 */
export const setPanelSortSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  sort: panelSortSchema.nullable(),
});
export type SetPanelSortCommand = z.infer<typeof setPanelSortSchema>;

/**
 * save_layout — a dashboard's one arrangement, whole (architecture.md,
 * "`packages/shared`: schema and command rationale"). `layoutId` is the
 * dashboard's Layout, or a fresh client-generated id where it has none yet; a
 * save naming any other id still arranges the dashboard's own, unless that id
 * is another dashboard's Layout, which is refused as not found.
 * A tab from before Screen sizes were retired still sends `screenWidth` and
 * `screenSizeId`, which are dropped unread.
 */
export const saveLayoutSchema = commandEnvelopeSchema.extend({
  dashboardId: z.string(),
  layoutId: z.uuid(),
  /**
   * Sent by every client that knows Sections, so a save with none in `rows`
   * deletes them. A save without it is from a tab that predates them, and keeps
   * the stored Sections where they were ("Add, rename and delete a titled
   * Section on a Dashboard", issue 896).
   */
  carriesSections: z.literal(true).optional(),
  /** The rows, top to bottom. An arrangement is the whole list. */
  rows: z
    .array(rowInputSchema)
    // One cell per panel, across the whole layout rather than within a row (architecture.md §4.4).
    .refine(
      (rows) => {
        const panelIds = rows.flatMap((row) => row.cells.map((cell) => cell.panelId));
        return new Set(panelIds).size === panelIds.length;
      },
      { message: 'a panel appears once in a layout' },
    ),
});
export type SaveLayoutCommand = z.infer<typeof saveLayoutSchema>;

/**
 * The email an Item follows where it was picked in *Follow an email…*, as `follow_email` and a capture carrying one both say it
 * ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075). The mailbox is named by `sourceAccountId` and
 * must be one of the envelope's Workspace; the server resolves the connector and account from it.
 */
const followedEmailShape = {
  sourceAccountId: z.string().min(1).max(100),
  conversationId: z.string().min(1).max(500),
  /** Where the source shows the conversation: always an https address. */
  link: z.string().max(2_000).regex(/^https:\/\//),
  /** Whether you wrote the newest message, which is what makes it your turn. */
  byYou: z.boolean(),
  /** The other person: whom you wrote to, or whom it came from; null where it names nobody. */
  person: z.string().max(TITLE_LENGTH).nullable(),
  /** When the newest message was sent. */
  at: z.iso.datetime(),
  excerpt: z.string().max(CONVERSATION_EXCERPT_LENGTH),
  /**
   * The others' addresses on the newest message, as the list read them ("Inbox filing suggestions: an Outlook email, and one
   * picked in Follow an email…, bring no addresses…", issue 2169): the Item gains each it does not hold yet, as
   * `follow_conversation`'s do (issue 2168). Absent from a tab from before this, or where the list named none: the Item follows
   * the email with none known, and gains them with the next message.
   */
  addresses: conversationAddressesSchema.optional(),
};

export const CAPTURED_WORDS_LIMIT = 60_000;

/** The words a capture carries where it carries any: trimmed, 1 to 60,000 characters. What a note over MCP is held to. */
export const capturedWordsSchema = z.string().trim().min(1).max(CAPTURED_WORDS_LIMIT);

/**
 * A file that follows a capture, named on the command ("Capture: a capture holding only files is refused while the note
 * box is empty", issue 2148). The id is the attachment id it uploads under, so a reader of the capture can find it later.
 * The name is the device's own, not held to the upload's rules: a capture is never refused for how a file is named, so a
 * name or type over 255 characters is cut rather than refused.
 */
export const capturedFileSchema = z.object({
  id: z.uuid(),
  name: z.string().transform((name) => name.slice(0, 255)),
  type: z.string().transform((type) => type.slice(0, 255)),
});
export type CapturedFile = z.infer<typeof capturedFileSchema>;

/**
 * capture_item — the one command with many front doors (architecture.md,
 * "Multi-channel capture and the task-creator merge"; §4.4 for the payload).
 * It holds words, files or both: one with neither is refused.
 */
const captureItemShape = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  /**
   * Capped where a description is capped, on the way in only (architecture.md §4.4). **Empty for a capture holding only
   * files** (issue 2148): then the Item is titled with the first file's name and stores no captured words.
   */
  message: z.string().trim().max(CAPTURED_WORDS_LIMIT),
  /**
   * The files that follow this capture, in the order they are uploaded: each file's id, name and type. Absent where none
   * follows. What lets the server title a wordless capture from its first file and refuse one with neither words nor
   * files; the reading of a captured image takes its image ids from the same list.
   */
  files: z.array(capturedFileSchema).max(1_000).optional(),
  nextAction: nextActionSchema.optional(),
  /**
   * Whether the envelope's Workspace is where this Item belongs, or merely
   * where it was captured from ("Capture something before you know which
   * workspace it belongs to", issue 165). Defaults to true when left out, so
   * every front door that captures into a named workspace keeps saying what
   * it always said (architecture.md §4.4).
   */
  workspaceDecided: z.boolean().optional(),
  /**
   * Where this came from, for a front door that carried it in from somewhere
   * else ("Save a Teams message to Cockpit", issue 486). Absent is a capture
   * made inside Cockpit, which is every front door that existed before it.
   *
   * **Written by an ingress route, and dropped from anything a client posts**
   * (`apps/api/src/http/app.ts`): what it says is read off a push the host has
   * already proved genuine, so a browser sending its own would be a browser
   * writing somebody else's name and link onto an Item of its own.
   */
  capturedFrom: capturedFromSchema.optional(),
  /**
   * A title the front door already has, taken as the Item's title with the
   * whole message as its description - a mail's subject beside its text
   * ("Bring in the conversations already labelled Cockpit as tasks", issue
   * 725). Left out, the title is cut from the message as it always was
   * (`textsFromCapture`).
   */
  title: itemTitleSchema.min(1).optional(),
  /**
   * Whether that title is the caller's own and stays: the Item is made with its
   * texts already settled, as a split child's typed title is, so the reading
   * proposes none and keeps the title and the message as given ("Capture reading:
   * a note that names a thing, like "Categorie: Natuur", is retitled as a task…",
   * issue 1984). Only the MCP route sends it; a mail's subject, also a given
   * title, is left out so the reading still retitles it.
   */
  titleKept: z.boolean().optional(),
  /**
   * What the Capture form's strip chose ("Set a priority and a due date while
   * capturing", issue 611): the same two values `set_priority` and
   * `set_due_date` change later. Left out by every other front door, which then
   * capture with neither, exactly as before.
   */
  priority: prioritySchema.optional(),
  dueDate: z.iso.date().optional(),
  /**
   * The Panels Capture's *File on* chose ("File a note on Panels from Capture,
   * skipping the Inbox", issue 1101): the Item is made and filed on each in the
   * one transaction, at the top. **Never a reason to refuse** - a Panel that is
   * gone, is of another Workspace or takes no Items is skipped, and with none
   * left the Item lands in the Inbox. Left out by every other front door, and by
   * an outbox entry kept before it.
   */
  panelIds: z.array(z.uuid()).max(50).optional(),
  /**
   * The Item this note goes inside, as its last child ("Panels: a new Item can't be added straight inside another Item",
   * issue 2088): made and put inside in the one transaction, on no Panel of its own and with no stage. **Never a
   * reason to refuse** - a parent that is gone, dismissed or of another Workspace is skipped, and the note lands where
   * `panelIds` said, the Inbox with none. Left out by every other front door.
   */
  parentId: z.uuid().optional(),
  /**
   * The email the note follows, picked in Capture's *Follow an email…* ("Mail follow-up: an email picked in Capture makes a
   * second Item", issue 2075): the Item is made and follows it in the one transaction, by the rule `follow_email` gives
   * following - taken from any other Item that follows it, Waiting for reply where you wrote it and To do where it was received.
   * **A refusal is the capture's**: nothing is made. A due date the note carries stays, as the Item's own. Left out by every
   * other front door.
   */
  follows: z.object(followedEmailShape).optional(),
  /**
   * The category a heading's + gave the note, as `set_item_category` would. The name is an existing category, so it is
   * held to the same rule as one set by hand.
   */
  category: itemCategorySchema.optional(),
  /**
   * The status of the board column the + was pressed in: `started` for In progress or a stage, absent for To do. With
   * `stageId` the stage the note is in; **a stage that is no longer live, or that no Panel the note is filed on
   * follows, is skipped and the Item is To do**, never a reason to refuse.
   */
  started: z.boolean().optional(),
  stageId: z.uuid().optional(),
  /**
   * The device's time zone, read the moment Capture is pressed - not when the
   * capture is sent, so a note kept offline is read on the calendar it was
   * captured on ("Read a due date you say when you capture, on your own
   * calendar", issue 1077). Sent by every front door a person captures through
   * in the app; left out by the others, and by an outbox entry kept before it.
   */
  timeZone: captureTimeZoneSchema.optional(),
  /**
   * Never given: a capture carries no Type ("Capture without a Type, at every
   * front door", issue 1067). Named only so a client still sending one is
   * refused - an unknown key is dropped, which would accept it in silence.
   */
  typeId: refusedField('a capture is not given a type', 'string'),
});
export const captureItemSchema = captureItemShape.refine((cmd) => cmd.message !== '' || (cmd.files?.length ?? 0) > 0, {
  message: 'a capture holds words or files',
  path: ['message'],
});
export type CaptureItemCommand = z.infer<typeof captureItemSchema>;

/**
 * append_to_item - a note added to an Item after it was captured, kept beside
 * the captured message and never written into it ("Capture append: add to the
 * Item you just captured with an Add to this button", issue 1640).
 *
 * **`itemId` is the Item added to, named by the tab** from the capture it just
 * made, so the Item the Captured line names is the one changed; `additionId`
 * is the addition's own, made by the tab so a resend under a lost command id
 * still writes one row. `issuedAt` is when Capture was pressed, which is where
 * the addition sits among the Item's others.
 *
 * **Refused for good where the Item is gone or dismissed.** A finished Item is
 * neither, and takes one. The priority and due date change only where the
 * strip picked one for this addition; the texts never change here.
 */
export const appendToItemSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  additionId: z.uuid(),
  /** Capped where a capture's message is, on the way in only. */
  message: z.string().trim().min(1).max(60_000),
  priority: prioritySchema.optional(),
  dueDate: z.iso.date().optional(),
});
export type AppendToItemCommand = z.infer<typeof appendToItemSchema>;

/**
 * An order names each Item once. Shared by the two commands below that carry
 * one, because it is the same rule (architecture.md §4.4, "a whole order").
 */
const namesEachItemOnce = (cmd: { order: string[] }) =>
  new Set(cmd.order).size === cmd.order.length;
const ONCE = { message: 'an item can only be in one place in the order', path: ['order'] };

/**
 * How a first filing out of the Inbox was made ("Inbox filing suggestions: a match can't tell a taken suggestion from your own choice", issue 2108):
 * the suggestion taken (Enter on a row, its chip, or one picked in File…), or a place chosen by hand (browsed to in File…, a drag, Move to…), or
 * named in the note at capture. A command that says nothing is stored as unknown, never guessed from whether the place matched.
 * Written once with the filing's record and never changed.
 */
export const filedHowSchema = z.enum(['suggestion', 'chosen', 'named']);
export type FiledHow = z.infer<typeof filedHowSchema>;

/**
 * Where the card goes when the Panel a filing names is a whiteboard ("Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or Add", issue 2282):
 * **a card on a whiteboard is the filing**, so `move_item_to_panel` and `add_item_to_panel` write that card in place of a Panel row,
 * in the same transaction as what the move leaves. The card's id is made by the tab, as `place_card`'s is, so a resend names the same row;
 * `boxId` is the box of that board it lands in, or null for open space. `order` is not read for a whiteboard, which holds no order
 * (a caller sends the Item alone).
 */
export const filingCardSchema = z.object({
  cardId: z.uuid(),
  boxId: z.uuid().nullable(),
  x: boardCoordinateSchema,
  y: boardCoordinateSchema,
});
export type FilingCard = z.infer<typeof filingCardSchema>;

/** move_item_to_panel — where an Item lives now, and the target Panel's whole order ("Panels hold the items filed into them, and the Inbox holds the rest", issue 36; architecture.md §4.4). */
export const moveItemToPanelSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    /** The Panel it lands on, or null for the Inbox, which also takes it out of every Item holding it. */
    panelId: z.uuid().nullable(),
    /**
     * Every Item on that Panel afterwards, in order, except that one finished
     * more than a day ago may be left out and keeps its place ("Open a Workspace
     * without its finished Items", issue 1435). Empty for the Inbox.
     */
    order: z.array(z.uuid()),
    /**
     * The Panels the move takes the Item off ("Move an Item from one Panel's row
     * without taking it off its other Panels", issue 923). Absent or empty takes it
     * off every Panel (to take it off none, `add_item_to_panel`),
     * which is what undo and a tab on the previous release send; a
     * move to the Inbox takes it off every Panel whatever is named.
     */
    fromPanelIds: z.array(z.uuid()).optional(),
    /**
     * The Items holding it that it leaves in the same change ("Drag to nest in Panels and the Inbox", issue 1859):
     * a child dragged out of its parent onto a Panel, or taken out beside it. One it is not inside is left alone,
     * and one of another Workspace refuses the whole change, which then leaves it where it was. The Panels it comes
     * off are still `fromPanelIds` alone, absent meaning every one: a caller that leaves a parent names the Panel it
     * comes from, or the one it lands on, to take it off no other.
     */
    fromParentIds: z.array(z.uuid()).max(CHILDREN_ADDED_AT_ONCE).optional(),
    /** How the filing was made, where it is a first filing out of the Inbox; absent is unknown. */
    how: filedHowSchema.optional(),
    /** The card it becomes where `panelId` is a whiteboard; a whiteboard named in `fromPanelIds` has its card of the Item taken off. */
    card: filingCardSchema.optional(),
  })
  .refine(namesEachItemOnce, ONCE)
  .refine((cmd) => (cmd.panelId === null ? cmd.order.length === 0 : cmd.order.includes(cmd.itemId)), {
    message: 'the item that moved is not in the order of the panel it moved to',
    path: ['order'],
  });
export type MoveItemToPanelCommand = z.infer<typeof moveItemToPanelSchema>;

/** add_item_to_panel — `move_item_to_panel` without the taking-off ("Ask whether to move an item to a panel or add it to one", issue 142; architecture.md §4.4). */
export const addItemToPanelSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    panelId: z.uuid(),
    order: z.array(z.uuid()),
    /** How the filing was made, where it is a first filing out of the Inbox; absent is unknown. */
    how: filedHowSchema.optional(),
    /** The card it becomes where `panelId` is a whiteboard. */
    card: filingCardSchema.optional(),
  })
  .refine(namesEachItemOnce, ONCE)
  .refine((cmd) => cmd.order.includes(cmd.itemId), {
    message: 'the item that arrived is not in the order of the panel it arrived on',
    path: ['order'],
  });
export type AddItemToPanelCommand = z.infer<typeof addItemToPanelSchema>;

/** remove_item_from_panel — not a delete, and not a move (issue 142; architecture.md §4.4). */
export const removeItemFromPanelSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  panelId: z.uuid(),
  /** On a whiteboard, only this card comes off, and nothing if it does not exist ("Undo of a filing", issue 2283); absent, every card of the Item there. */
  cardId: z.uuid().optional(),
});
export type RemoveItemFromPanelCommand = z.infer<typeof removeItemFromPanelSchema>;

/**
 * add_children — Items put inside an Item you pick, at the end of its order
 * ("Brainstorming: an Item can't hold other Items", issue 1825): *Add as child
 * of…*. The Items stay wherever else they are. One that is already inside it
 * is left where it is, and one that would put the parent inside itself refuses
 * the whole change.
 */
export const addChildrenSchema = commandEnvelopeSchema
  .extend({
    parentId: z.uuid(),
    childIds: z.array(z.uuid()).min(1).max(CHILDREN_ADDED_AT_ONCE),
    /** How the filing was made, where it is a first filing out of the Inbox; absent is unknown. */
    how: filedHowSchema.optional(),
  })
  .refine((cmd) => new Set(cmd.childIds).size === cmd.childIds.length, {
    message: 'an item can only be added once',
    path: ['childIds'],
  })
  .refine((cmd) => !cmd.childIds.includes(cmd.parentId), {
    message: 'an item cannot be put inside itself',
    path: ['childIds'],
  });
export type AddChildrenCommand = z.infer<typeof addChildrenSchema>;

/** One place an Item leaves: the Item, and the one parent or the one Panel it comes out of. */
export const leaveSchema = z
  .object({ itemId: z.uuid(), parentId: z.uuid().optional(), panelId: z.uuid().optional() })
  .refine((leave) => (leave.parentId === undefined) !== (leave.panelId === undefined), 'one parent or one panel');

/**
 * put_inside — Items dropped onto a row to go inside it ("Drag to nest in
 * Panels and the Inbox", issue 1857): the parent, the Items, the parent's
 * whole order afterwards, and what each Item leaves, applied whole or
 * refused whole. `order` is every one of the parent's open and recently
 * finished children afterwards, as a Panel's is (issue 1435): a finished one
 * left out keeps its place, and one missing an open child is refused. An Item
 * that leaves nothing stays wherever else it is, which is an add.
 */
export const putInsideSchema = commandEnvelopeSchema
  .extend({
    parentId: z.uuid(),
    childIds: z.array(z.uuid()).min(1).max(CHILDREN_ADDED_AT_ONCE),
    order: z.array(z.uuid()),
    /** One entry per place an Item leaves: the Item, and the parent or the Panel it comes out of. */
    leaves: z.array(leaveSchema).max(CHILDREN_ADDED_AT_ONCE * 4),
    /** How the filing was made, where it is a first filing out of the Inbox; absent is unknown. */
    how: filedHowSchema.optional(),
  })
  // One check with one message, since the initial bundle carries every schema and a sent change is never malformed:
  // each Item named once, and in the order; the order naming each once, and never the parent; only an Item put
  // inside leaves anything, and never the parent it goes inside.
  .refine(
    (cmd) =>
      new Set(cmd.childIds).size === cmd.childIds.length &&
      new Set(cmd.order).size === cmd.order.length &&
      !cmd.order.includes(cmd.parentId) &&
      cmd.childIds.every((id) => cmd.order.includes(id)) &&
      cmd.leaves.every((leave) => cmd.childIds.includes(leave.itemId) && leave.parentId !== cmd.parentId),
    'not a put-inside change',
  );
export type PutInsideCommand = z.infer<typeof putInsideSchema>;

/** remove_child — one Item taken out of one parent, staying wherever else it is (issue 1825). */
export const removeChildSchema = commandEnvelopeSchema.extend({
  parentId: z.uuid(),
  childId: z.uuid(),
});
export type RemoveChildCommand = z.infer<typeof removeChildSchema>;

/** set_done — a flag rather than a pair of commands each way ("An item is either yours to deal with or finished with", issue 154; architecture.md §4.4). */
export const setDoneSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  done: z.boolean(),
  /** An undo's way of naming the run the Done it undoes ended, so the server reopens exactly that one. */
  reopensRunId: z.uuid().optional(),
  /**
   * How it ended: an ending of a Panel the Item is filed on ("Endings: closing an Item records nothing about how it ended", issue 1956). Absent closes it plain; on a finished Item it changes only the ending; reopening clears it, so it is refused on `done: false`. Null, on a finished Item, takes the ending off and keeps when it finished.
   */
  endingId: z.uuid().nullable().optional(),
  /**
   * The step a reopen puts it at: the stage an Undo of a close carries back, or a Status pick on a closed Item. Absent, the store lands it at its list's first live step where it had been started ("Item status: a closed Item keeps the stage it left from…", issue 2136). A closed Item keeps no stage, so this is refused on `done: true`.
   */
  stageId: z.uuid().optional(),
})
  .refine((cmd) => cmd.done || cmd.endingId === undefined, { message: 'A reopened Item has no ending', path: ['endingId'] })
  .refine((cmd) => !cmd.done || cmd.stageId === undefined, { message: 'A closed Item has no stage', path: ['stageId'] });
export type SetDoneCommand = z.infer<typeof setDoneSchema>;

export const setDismissedSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  dismissed: z.boolean(),
  /** As on `set_done`: the run the Dismiss being undone ended. */
  reopensRunId: z.uuid().optional(),
});
export type SetDismissedCommand = z.infer<typeof setDismissedSchema>;

/** set_started — a flag rather than a pair of commands each way, the same choice `set_done` and `set_dismissed` make ("Mark an item In progress, and see since when", issue 568). */
export const setStartedSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  started: z.boolean(),
  /** Sent by a tab on the previous release, whose undo of a wait went through To do or In progress and said the run the wait left open stays open ("Set an Item Waiting for reply", issue 1463); the wait is now ended by `stop_waiting`, so this app never sets it. */
  keepsRun: z.boolean().optional(),
  /**
   * The stage it is in once started ("Board view: an Item's step in a process
   * can't be recorded", issue 1895): a stage's id, null for plain In progress,
   * and absent to keep whatever stage it has. Only with `started`, since To do
   * clears it. Refused unless it is a live stage of a list of the Item's Workspace.
   */
  stageId: z.uuid().nullable().optional(),
}).refine((cmd) => cmd.started || cmd.stageId == null, { message: 'To do has no stage', path: ['stageId'] });
export type SetStartedCommand = z.infer<typeof setStartedSchema>;

/**
 * wait_for_reply - *Wait for reply…* and *Wait again…* ("Set an Item Waiting for
 * reply, and wait again after chasing", issue 1463): the Item waits from now, or
 * from the day it first started waiting, and is due `days` after today, its due
 * date replaced. **One change for both**, so a failure between them cannot leave
 * an Item waiting on its old date. Today is the day the change was issued on, on
 * the calendar of `timeZone`, the device's.
 */
export const waitForReplySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  days: followUpDaysSchema,
  timeZone: captureTimeZoneSchema,
});
export type WaitForReplyCommand = z.infer<typeof waitForReplySchema>;

/**
 * stop_waiting - *Stop waiting* on the row menu, the form and the selection bar
 * ("Board view: setting an Item waiting takes it out of In progress", issue
 * 1893): the wait ends and the status stays as it was. Nothing is written for
 * an Item not waiting.
 *
 * **With `replyDays` and `timeZone` the Item is due `replyDays` after today**,
 * its due date replaced, today being the day the change was issued on, on the
 * calendar of `timeZone`, the device's ("Waiting for reply: ending a wait…
 * leaves the wrong due date", issue 1952). Both or neither: **without them the
 * due date stays**, which is what the undo of a wait sends before putting back
 * the date it replaced, and what a tab on the previous release sends. A time
 * zone the server cannot read counts from the UTC day rather than refusing.
 */
export const stopWaitingSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    replyDays: replyDaysSchema.optional(),
    timeZone: captureTimeZoneSchema.optional(),
  })
  .refine((cmd) => (cmd.replyDays === undefined) === (cmd.timeZone === undefined), {
    message: 'Give the reply days and the time zone together, or neither',
    path: ['replyDays'],
  });
export type StopWaitingCommand = z.infer<typeof stopWaitingSchema>;

/**
 * stop_following - *Stop following* on the row's *Email ▸* and the form ("Mail
 * follow-up: an Item can't stop following an email", issue 2071): the
 * Item follows no conversation any more and its wait ends, in one change. **The
 * follow is removed, not marked stopped**, because a stopped follow is still
 * drawn and replied in. The status and the due date stay, as *Stop waiting*
 * leaves them, and a draft started in the mailbox stays there. Refused on a
 * finished or dismissed Item, as *Stop waiting* is; sent twice, the second
 * changes nothing.
 */
export const stopFollowingSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
});
export type StopFollowingCommand = z.infer<typeof stopFollowingSchema>;

/**
 * send_item_to_claude — an Item sent to Cowork or Claude Code from its row,
 * recorded as a Run that is *Sent* just before the browser opens the
 * `claude://` address ("Send an item to Cowork or Claude Code with its prompt
 * reviewed first", issue 1159). `runId` is chosen by the browser, because the
 * prompt it is about to send already names it. **The Run does not keep the
 * prompt**, and nothing learns from it: `prompt` and `proposed` are what a tab
 * from before "Send to Claude: the prompt adds instructions nobody asked for…"
 * (issue 2143) still sends, accepted and not read. An edit made later inside
 * Claude is not Cockpit's to keep. **`folder` is accepted and not read either**
 * ("Send to Claude: every send asks for a folder path…", issue 2146): the window
 * no longer asks for one, and the Run keeps the folder its start opens in, which a
 * session's *On it* report gave the start (`report_claude_run`).
 *
 * **The Run does keep what the send began with** ("Send to Claude: a way of
 * starting used on every send has to be typed every time…", issue 2144): `startId`
 * is the saved start that was on (Cockpit's pick or the person's own, issue 2145; none where its line was taken out of the prompt), and `typedLine` the line the person typed above
 * the Item's words where none was (what the offer to keep a start is made from).
 * Both optional, so a tab from before them still sends, and starts nothing.
 */
export const sendItemToClaudeSchema = commandEnvelopeSchema.extend({
  runId: z.uuid(),
  itemId: z.uuid(),
  destination: claudeDestinationSchema,
  folder: claudeFolderSchema.optional(),
  startId: z.uuid().optional(),
  typedLine: z.string().max(CLAUDE_START_LIMIT).optional(),
  prompt: z.string().max(CLAUDE_PROMPT_LIMIT).optional(),
  proposed: z
    .object({
      destination: claudeDestinationSchema,
      folder: claudeFolderSchema.default(''),
      prompt: z.string().max(CLAUDE_PROMPT_LIMIT),
    })
    .optional(),
});
export type SendItemToClaudeCommand = z.infer<typeof sendItemToClaudeSchema>;

/**
 * What Claude is told when it reports *Needs you* without saying what it
 * needs (issue 1770).
 */
export const NEEDS_YOU_WITHOUT_A_QUESTION =
  'Needs you has to say what you are asking: send the question as the note.';

/** Whether a report says what it needs where it must: `needs_you` carries a note that is not blank. */
export function reportSaysWhatItNeeds(report: { stage: string; note?: string | undefined }): boolean {
  return report.stage !== 'needs_you' || (report.note ?? '').trim() !== '';
}

/**
 * report_claude_run (`reportClaudeRunSchema`, `commands-report.ts`) is kept in an entry point of its own: only the API reads it.
 */
export type ReportClaudeRunCommand = z.infer<typeof reportClaudeRunSchema>;

/**
 * end_claude_run - *End Claude run* on a row or the selection bar, and its Undo
 * (issue 1770). Ends the Item's open run and nothing else: Status, Panels and
 * dates stay. `runId` names the run the person saw; left out, the Item's open
 * run, if any. **`reopen`** is the Undo: it brings back the run it names, only
 * while the Item is still open, holds no other open run and has had no run
 * since, the rule Undo after Done uses. Ending a run already ended, or an Item
 * with none open, is accepted and changes nothing; a run of another Item is
 * refused.
 */
export const endClaudeRunSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    runId: z.uuid().optional(),
    reopen: z.boolean().optional(),
  })
  .refine((cmd) => !cmd.reopen || cmd.runId !== undefined, {
    message: 'an undo names the run it brings back',
    path: ['runId'],
  });
export type EndClaudeRunCommand = z.infer<typeof endClaudeRunSchema>;

/**
 * finish_agent_run — "Agent finished: Done" or "Agent finished: Still to do"
 * (issue 571). Ends the run, and settles the Item the way marking it done or
 * putting it back to To do would. No longer sent by the app, whose Status ends
 * the run; the server still accepts it for tabs on the previous build and
 * queued offline commands.
 */
export const finishAgentRunSchema = commandEnvelopeSchema.extend({
  runId: z.uuid(),
  itemId: z.uuid(),
  outcome: z.enum(['done', 'still_to_do']),
});
export type FinishAgentRunCommand = z.infer<typeof finishAgentRunSchema>;

export const associateSchema = commandEnvelopeSchema.extend({
  associationId: z.uuid(),
  itemId: z.uuid(),
  kind: associationKindSchema,
  label: z.string().min(1),
  /** true removes the association instead of adding it. */
  remove: z.boolean().optional(),
});
export type AssociateCommand = z.infer<typeof associateSchema>;

export const setNextActionSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  nextAction: nextActionSchema,
});
export type SetNextActionCommand = z.infer<typeof setNextActionSchema>;

export const setPrioritySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  priority: prioritySchema.nullable(),
});
export type SetPriorityCommand = z.infer<typeof setPrioritySchema>;

/**
 * set_item_category ("Item categories: an Item can't be given a category",
 * issue 1997) - the word or short phrase an Item is filed under, trimmed, or
 * `null` for *No category*. The later of two writes wins, as for a priority;
 * refused for an Item of another Workspace.
 */
export const setItemCategorySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  category: itemCategorySchema.nullable(),
});
export type SetItemCategoryCommand = z.infer<typeof setItemCategorySchema>;

/**
 * set_item_colour ("Item colour: an Item can't carry a mark of your own",
 * issue 2152) - one of the eight swatch names an Item is marked with, or `null`
 * for *None*. The later of two writes wins, as for a priority; refused for an
 * Item of another Workspace.
 */
export const setItemColourSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  colour: swatchSchema.nullable(),
});
export type SetItemColourCommand = z.infer<typeof setItemColourSchema>;

export const setDueDateSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  dueDate: z.iso.date().nullable(),
});
export type SetDueDateCommand = z.infer<typeof setDueDateSchema>;

/**
 * set_repeat ("Recurring items: there is no way to make an Item repeat from the
 * Item itself", issue 2234) - sets, changes and stops an Item's own schedule:
 * how often, and the time zone "never before today" is judged in, or `null` to
 * stop. **The day it counts from is the store's to decide** unless the command
 * names it: the Item's due date, or the day it was made to repeat where it has
 * none, kept when only the frequency changes. Finishing or dismissing the Item
 * makes the next one.
 *
 * **`anchorOn` and `dueDate` are written together or not at all** ("Repeating Items: the Repeats box shows a due date you can’t set there…",
 * issue 2287): the day the schedule counts from and this one's due
 * date, which the store refuses unless the date is a day the schedule falls on
 * and the day it counts from is not after it. Both are optional so a command
 * from a tab on the older release keeps its meaning.
 */
export const setRepeatSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  repeat: z
    .object({
      frequency: repeatFrequencySchema,
      timeZone: captureTimeZoneSchema,
      anchorOn: z.iso.date().optional(),
      dueDate: z.iso.date().optional(),
    })
    .refine((repeat) => (repeat.anchorOn === undefined) === (repeat.dueDate === undefined), {
      message: 'The day a schedule counts from and its due date are sent together.',
    })
    .nullable(),
});
export type SetRepeatCommand = z.infer<typeof setRepeatSchema>;

/**
 * create_recurring_item / write_recurring_item / delete_recurring_item - what
 * the Recurring items window sent, which is gone ("Recurring items: ones made in
 * the Recurring items window do not follow the new chip…", issue 2236). Each is
 * refused with `RECURRING_REFUSALS.setOnTheItem` and writes nothing; the shapes
 * stay so a tab opened before the window went is answered with that sentence
 * rather than a request it cannot read.
 */
const recurringItemWholeSchema = commandEnvelopeSchema.extend({
  seriesId: z.uuid(),
  ...recurringItemContentSchema.shape,
});
export const createRecurringItemSchema = recurringItemWholeSchema;
export type CreateRecurringItemCommand = z.infer<typeof createRecurringItemSchema>;

export const writeRecurringItemSchema = recurringItemWholeSchema;
export type WriteRecurringItemCommand = z.infer<typeof writeRecurringItemSchema>;

export const deleteRecurringItemSchema = commandEnvelopeSchema.extend({
  seriesId: z.uuid(),
});
export type DeleteRecurringItemCommand = z.infer<typeof deleteRecurringItemSchema>;

/**
 * bring_back_occurrence - a copy of a recurring item, which the account's store
 * sent itself on the recurring item's day until "Recurring items: ones made in
 * the Recurring items window do not follow the new chip…" (issue 2236). Nothing
 * sends it now and the store refuses it; the shape stays so the command log's
 * earlier lines still read.
 */
export const bringBackOccurrenceSchema = commandEnvelopeSchema.extend({
  seriesId: z.uuid(),
  day: z.iso.date(),
  itemId: z.uuid(),
});
export type BringBackOccurrenceCommand = z.infer<typeof bringBackOccurrenceSchema>;

/** Where a conversation is, as both conversation changes name it: the connection's connector and account, and the source's own id for it. */
const conversationAtSchema = {
  connectorId: z.string().min(1),
  externalAccountKey: z.string().min(1),
  conversationId: z.string().min(1).max(500),
};

/** The latest message of a conversation, as both conversation changes carry it. */
const latestMessageSchema = {
  by: conversationTurnBySchema,
  from: z.string().max(TITLE_LENGTH).nullable(),
  at: z.iso.datetime(),
  excerpt: z.string().max(CONVERSATION_EXCERPT_LENGTH),
};

/**
 * follow_conversation - an Item comes to follow a conversation at its source
 * ("A Gmail starred conversation is one Item whose status follows who wrote
 * last", issue 1705), with where the conversation stands as it is read: the one
 * change every way in takes, so far a star a pulled check read. Following again
 * replaces where it stands only with a newer latest message, or where the Item
 * had stopped following it. **Where it stands is new to an open Item, its latest
 * message is applied as a turn** (`record_conversation_turn`): status follows who
 * wrote last from the moment it is followed, so starring a conversation you wrote
 * last in makes it Waiting for reply. Self-sent, by the account's store on a
 * pulled check.
 */
export const followConversationSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  ...conversationAtSchema,
  link: z.url().max(2_000),
  latest: z.object(latestMessageSchema),
  messageCount: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  withWhom: z.string().max(TITLE_LENGTH).nullable(),
  /** The days the connection gives an Item, or null where it gives none: the latest message's due date. */
  connectionDays: dueInDaysSchema.nullable(),
  /** As `record_conversation_turn`'s: whether anyone but you is on the conversation, where the source says. */
  othersOnIt: z.boolean().optional(),
  /**
   * The addresses of everyone on the conversation but you, where the source says ("Inbox filing suggestions: a Gmail
   * email's addresses are dropped when it is brought in…", issue 2168): the Item gains each it does not hold yet, up to
   * `ITEM_ADDRESSES_MOST`, and loses none. Kept on the server only, for the filing suggestion. Absent: none known.
   */
  addresses: conversationAddressesSchema.optional(),
  /**
   * The draft *Email…* or *Reply…* made in it ("Email… makes a Gmail draft the
   * Item then follows", issue 1708), recorded under the click that asked for it
   * (`startedBy`, the id `start_draft` was logged under). With it, no turn is
   * applied: the Item stays In progress until the draft is sent or deleted. A
   * new conversation's row takes where it stands from here; a followed one's
   * keeps its own and only records the draft. `link` is where the draft opens,
   * which the same click resent is answered with from this change's log entry.
   * `claudeDigest` is the fingerprint of the text Claude wrote into it ("Mail
   * follow-up: a Claude draft looks like any other and cannot be redone…", issue
   * 1732): the draft is Claude's while it is set, and a draft recorded without
   * one, or with null, is yours. Recorded again for a draft already waited on,
   * the change sets the fingerprint alone: Claude's rewrite, or a draft found
   * edited and so yours.
   */
  draft: z
    .object({
      id: z.string().min(1).max(500),
      startedBy: z.uuid(),
      link: z.url().max(2_000),
      claudeDigest: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .nullable()
        .optional(),
    })
    .optional(),
});
export type FollowConversationCommand = z.infer<typeof followConversationSchema>;

/**
 * follow_email - an email picked in *Follow an email…* on an Item ("Mail follow-up: an existing Item can't follow an email",
 * issue 2073): the Item follows that conversation, **taking it from every other Item that follows it, open or finished**, and
 * an open one's wait ends, its status and due date staying as *Stop waiting* leaves them. Where the conversation stands is
 * what the list showed, applied as a turn as `follow_conversation` does: an email you wrote makes the Item Waiting for reply,
 * one received makes the Item To do (not started, no stage) and ends its wait, the pick's own rule. A client's change, so the mailbox is named by `sourceAccountId` and must be one of the
 * envelope's Workspace; the server resolves the connector and account from it. "One Item per conversation" is this
 * command's rule, not a unique index. Refused where a taken Item is kept following it by the source's own mark, which the
 * next check would follow again. Sent twice, the second changes nothing.
 */
export const followEmailSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  ...followedEmailShape,
});
export type FollowEmailCommand = z.infer<typeof followEmailSchema>;

/**
 * start_draft - *Email…* or *Reply…* pressed on an Item (issue 1708), logged
 * under the click's own id before the source is asked for the draft: the Item
 * goes In progress, keeping the status it had so a draft never made or deleted
 * unsent can put it back. `replyIn` is the followed conversation the draft
 * replies in, or null for a new one, whose row stands in for it until the
 * draft is recorded (`DRAFT_STARTING_PREFIX`). Self-sent, by the route that
 * makes the draft.
 *
 * **`childOf` makes the Item first** ("Email in a new child…", issue 1925):
 * `itemId` is then a new Item, titled as the Item `childOf` names, in its
 * Workspace, on no Panel and inside it, and the draft is started on that. All
 * one transaction; the Item and what it keeps beside the draft say it was made
 * for this draft, so a drop dismisses it.
 */
export const startDraftSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  connectorId: z.string().min(1),
  externalAccountKey: z.string().min(1),
  replyIn: z.string().min(1).max(500).nullable(),
  childOf: z.uuid().optional(),
  /**
   * *Write…* on an Item that already follows an email ("Mail follow-up: Write… isn't offered on an Item that already
   * follows an email", issue 2072): the followed email is paused for as long as the draft is unsent, its wait ended, and
   * dropped once the draft is sent. `replyIn` is null.
   */
  replaceFollowed: z.boolean().optional(),
  /**
   * The Item was made for this email, by Capture's *Write…* on an empty note ("Mail follow-up: an email picked in Capture makes
   * a second Item", issue 2075): once the email is sent its subject replaces the title the Item was made with unless it was
   * renamed since, and a draft deleted unsent dismisses the Item as long as nothing was done to it, as *Email in a new child…*
   * has it. `replyIn` is null.
   */
  madeForIt: z.boolean().optional(),
});
export type StartDraftCommand = z.infer<typeof startDraftSchema>;

/**
 * drop_draft - a draft that was never made, or was deleted unsent (issue
 * 1708): the Item gets back the status it had before the click, while it is
 * still In progress as the click left it, and a conversation the draft would
 * have started is no longer followed. `draftId` is the draft the row must
 * still be waiting on, or null for one never recorded. Self-sent, by the route
 * whose draft failed and by a pulled check that found the draft gone.
 */
export const dropDraftSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  ...conversationAtSchema,
  draftId: z.string().min(1).max(500).nullable(),
  /**
   * A new draft is started in the same Item at once ("Email in a new child…", issue 1925): an Item made for the draft
   * is kept, with its status put back, instead of dismissed.
   */
  keepItem: z.boolean().optional(),
});
export type DropDraftCommand = z.infer<typeof dropDraftSchema>;

/**
 * record_conversation_turn - a message in a conversation an Item follows, as its
 * source reported it (issue 1705). **The core decides what it does to the
 * Item** (`applyConversationTurn`, apps/api/src/domain/conversations.ts): yours
 * makes it Waiting for reply, due after the Follow-ups delay, where anyone else
 * is on the conversation (`othersOnIt`), and is a note otherwise; theirs ends the
 * wait and makes it due the account's reply delay after the day (issue 1952),
 * keeping its status and start
 * (`connectionDays` is still sent and no longer read); on a finished or
 * dismissed Item, nothing. Its id derives from the message, so a turn read twice
 * is applied once. Self-sent, by the account's store on a pulled check.
 */
export const recordConversationTurnSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  ...conversationAtSchema,
  ...latestMessageSchema,
  /** The days the connection gives an Item, or null where it gives none. */
  connectionDays: dueInDaysSchema.nullable(),
  /**
   * Where the source shows this message, which the conversation then links in
   * place of the one it had, as its latest ("Conversation follow-up: Open,
   * previews, drafts and Check now misbehave on real Gmail and Outlook
   * mailboxes", issue 1720). Absent: the link stays.
   */
  link: z.url().max(2_000).optional(),
  /**
   * The conversation's latest message applied again, not a new one: sent as its
   * source reopens the Item, so it takes the status of whoever wrote last rather
   * than the one it had. Leaves where the conversation stands as it is.
   */
  standing: z.literal(true).optional(),
  /**
   * Whether anyone but you is on the conversation, as its source read it
   * ("Outlook capture: a mail you Cc to your Cockpit alias arrives To do…",
   * issue 1760): `false` makes your message a note, which leaves the Item To do
   * rather than waiting. Absent, from a source that does not say, is yes.
   */
  othersOnIt: z.boolean().optional(),
  /**
   * The message's subject, cut as a title is, where the source gave one: a
   * child made by *Email in a new child…* takes it as its title once its first
   * message of yours is recorded, and keeps it (issue 1926). Absent or empty:
   * the title stays. A store from before this ignores the field.
   */
  subject: z.string().max(TITLE_LENGTH).optional(),
  /** As `follow_conversation`'s: the addresses on this message but yours, which the Item gains (issue 2168). */
  addresses: conversationAddressesSchema.optional(),
});
export type RecordConversationTurnCommand = z.infer<typeof recordConversationTurnSchema>;

/** set_title / set_description — two commands rather than one save ("Edit an item's title and description on a form of its own", issue 159; architecture.md §4.4). */
export const setTitleSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  title: itemTitleSchema,
});
export type SetTitleCommand = z.infer<typeof setTitleSchema>;

export const setDescriptionSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  description: itemDescriptionSchema.nullable(),
});
export type SetDescriptionCommand = z.infer<typeof setDescriptionSchema>;

/**
 * add_attachment ("Attach a file to an item", issue 441). **Written by the
 * upload route after a file's bytes have already streamed to R2, never
 * posted as JSON by a client itself** (`apps/api/src/http/app.ts`, the
 * attachments upload route) - there is no way to carry a file's bytes in a
 * JSON command payload, so this is the one command a browser triggers
 * without ever sending this shape over the wire. `size`/`contentType` are
 * what the upload route itself measured and validated, never what the
 * browser merely claimed.
 */
export const addAttachmentSchema = commandEnvelopeSchema.extend({
  attachmentId: z.uuid(),
  itemId: z.uuid(),
  filename: attachmentFilenameSchema,
  size: z.number().int().positive().max(MAX_ATTACHMENT_SIZE),
  contentType: attachmentContentTypeSchema,
});
export type AddAttachmentCommand = z.infer<typeof addAttachmentSchema>;

/**
 * remove_attachment - the reference only; the file itself is left in R2
 * (issue 441, "tombstone-not-delete stance", chosen specifically so this
 * build has no state it can destroy).
 */
export const removeAttachmentSchema = commandEnvelopeSchema.extend({
  attachmentId: z.uuid(),
  itemId: z.uuid(),
});
export type RemoveAttachmentCommand = z.infer<typeof removeAttachmentSchema>;

/**
 * set_thumbnail ("Item form: there is no way to mark which image stands for an
 * Item", issue 1863) - which one of an Item's image attachments stands for it,
 * or none. **With an attachment it is written by the thumbnail upload route**
 * (`apps/api/src/http/app.ts`) once the device's small copy is in R2, never
 * posted as JSON; with `null`, *Stop using as thumbnail*, it goes through the
 * change queue like any other change.
 */
export const setThumbnailSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  attachmentId: z.uuid().nullable(),
});
export type SetThumbnailCommand = z.infer<typeof setThumbnailSchema>;

/**
 * set_item_form_presentation — whether the account has the Item's form drawn
 * centered or docked to the side ("Let the item's form dock to the side of the
 * screen instead of opening as a dialog", issue 481). Account-scoped:
 * `workspaceId` on the envelope is `ACCOUNT_WIDE`.
 */
export const setItemFormPresentationSchema = commandEnvelopeSchema.extend({
  presentation: itemFormPresentationSchema,
});
export type SetItemFormPresentationCommand = z.infer<typeof setItemFormPresentationSchema>;

/**
 * set_follow_up_days — how many days *Wait for reply…* starts on, from
 * Settings › Follow-ups ("Choose in Settings how many days to wait for a
 * reply", issue 1465). Account-scoped: `workspaceId` on the envelope is
 * `ACCOUNT_WIDE`. Moves no due date already given.
 */
export const setFollowUpDaysSchema = commandEnvelopeSchema.extend({
  days: followUpDaysSchema,
});
export type SetFollowUpDaysCommand = z.infer<typeof setFollowUpDaysSchema>;

/**
 * set_reply_days — how many days after today *Stop waiting* and their reply in
 * a followed conversation make an Item due, from Settings › Follow-ups
 * ("Waiting for reply: ending a wait… leaves the wrong due date", issue 1952).
 * Account-scoped as `set_follow_up_days` is. Moves no due date already given.
 */
export const setReplyDaysSchema = commandEnvelopeSchema.extend({
  days: replyDaysSchema,
});
export type SetReplyDaysCommand = z.infer<typeof setReplyDaysSchema>;

/**
 * settle_guide - the account has finished, skipped or seen a guide ("Getting
 * started: nothing remembers which tours an account has finished…", issue
 * 2190): one row, and the first settle of a guide stands, so the same guide
 * settled again (a replay, a second tab) changes nothing and is still
 * accepted. Refused for the shared guest account, whose guides are remembered
 * per browser. Account-scoped: `workspaceId` on the envelope is `ACCOUNT_WIDE`.
 */
export const settleGuideSchema = commandEnvelopeSchema.extend({
  name: guideNameSchema,
  how: settledByAPersonSchema,
});
export type SettleGuideCommand = z.infer<typeof settleGuideSchema>;
/**
 * propose_item_texts — one command for both texts, sent by the enrichment job
 * rather than a client ("Clean up a captured note into a clear title and a
 * fuller message", issue 296; architecture.md §4.4, "two commands carry no
 * client and no route").
 */
export const proposeItemTextsSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  title: itemTitleSchema.refine((title) => title.length > 0, {
    message: 'a proposed title has to name the note',
  }),
  description: itemDescriptionSchema.min(1),
  /** The other ways this note could genuinely be read ("Offer the other readings when a captured note says two things", issue 297); empty where there is only the one. */
  readings: z.array(itemReadingSchema),
  /** The next step the note states, where it states one ("Item Next action: a captured note's next step stays buried in its text", issue 1791); absent where it states none. Written with the texts and refused with them. */
  nextAction: nextActionSchema.optional(),
});
export type ProposeItemTextsCommand = z.infer<typeof proposeItemTextsSchema>;

/**
 * read_pasted_link - an Own note holding a message link a connector declared,
 * made what that source's own save makes once the connector has read the
 * message ("Read pasted Teams links", issue 1755): where it came from, and the
 * captured message written again as the message and the person's words as its
 * note. Sent by the enrichment job alone, with the texts it read where it read
 * any, so both land in one write; without them the title and description are
 * made from the new captured message as a capture makes them. Changes nothing
 * on an Item that is no longer an Own note, and the texts nothing where a
 * person has made them their own.
 *
 * **The link is absent for a chat screenshot's read** ("Capture: a captured chat screenshot is never seen by the
 * reading", issue 2149): its source is a chat app and has no address, so the Item has no Open at source.
 */
export const readPastedLinkSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  capturedFrom: capturedFromSchema.extend({ sourceLink: z.url().max(2_000).optional() }),
  capturedMessage: z.string().trim().min(1).max(60_000),
  texts: proposeItemTextsSchema.pick({ title: true, description: true, readings: true, nextAction: true }).optional(),
});
export type ReadPastedLinkCommand = z.infer<typeof readPastedLinkSchema>;

/**
 * propose_item_panel — the Panel Cockpit thinks a captured note belongs on,
 * offered rather than filed ("Propose where a captured note belongs, without
 * filing it there", issue 298; architecture.md §4.4).
 *
 * `panelId: null` withdraws an earlier proposal rather than naming a new one
 * - a routing may be replaced by the system at any time
 * (`docs/routing-learning.md`, "The rule"), and a settled filing's refresh of
 * the rest of its Workspace's Inbox ("Re-propose the rest of the inbox the
 * moment you file one", issue 300) can conclude that a Panel it once
 * proposed no longer fits, which is a replacement with nothing rather than
 * with something else. `reason` is empty exactly when `panelId` is, the same
 * idiom the AI layer's own schema uses for "none".
 *
 * `fit` says how sure the proposal is ("Propose the closest Panel at capture,
 * and draw a less certain one dashed", issue 1107), and is absent where the
 * call that proposed it was not asked - which is stored as nothing and read as
 * `clear` - and always absent on a withdrawal.
 */
export const proposeItemPanelSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    panelId: z.uuid().nullable(),
    reason: z.string().trim(),
    fit: panelFitSchema.optional(),
  })
  .refine((cmd) => (cmd.panelId === null ? cmd.reason === '' : cmd.reason.length > 0), {
    message: 'a reason is required when naming a Panel, and empty when withdrawing the proposal',
    path: ['reason'],
  })
  .refine((cmd) => cmd.panelId !== null || cmd.fit === undefined, {
    message: 'a withdrawn proposal says nothing about how sure it is',
    path: ['fit'],
  });
export type ProposeItemPanelCommand = z.infer<typeof proposeItemPanelSchema>;

/**
 * propose_filing_suggestions — the ranked ways a waiting note could be filed,
 * worked out by the enrichment job and replacing the list the Item carried
 * ("Inbox filing suggestions: a waiting note only ever gets one Panel
 * proposed", issue 2037). An empty list is an answer too: nothing fits, and
 * whatever was there is withdrawn. The store checks every entry as it lands
 * and drops what could not be done (a Panel gone, taking no Items or set to
 * Never propose; an Item not open, of another Workspace, the note itself or
 * inside it; a merge into an Item from a source), and the top Panel entry that
 * survives is also the Item's proposed Panel, so the chip drawn today keeps
 * working.
 */
export const proposeFilingSuggestionsSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  suggestions: filingSuggestionsSchema,
});
export type ProposeFilingSuggestionsCommand = z.infer<typeof proposeFilingSuggestionsSchema>;

/** The most Panels one note is filed on; the job sends no more, so a long answer never fails the whole reading (issue 1116). */
export const PANELS_A_NOTE_FILES_ON = 20;

/**
 * propose_item_fields — the fields a captured note stated, read by the
 * enrichment job rather than sent by a client ("Read a priority you say when
 * you capture", issue 1076). Each field is absent where the note stated none,
 * and each is applied or refused on its own: one the person set, or one that
 * already holds a value, is left as it is. Priority and the due date ("Read a
 * due date you say when you capture, on your own calendar", issue 1077); and
 * the Workspace a note names, for an Item captured to Any workspace ("Settle
 * an Any workspace capture in the workspace you name", issue 1078).
 */
export const proposeItemFieldsSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  priority: prioritySchema.optional(),
  /** A calendar day, never a time ("Read a due date you say when you capture, on your own calendar", issue 1077). */
  dueDate: z.iso.date().optional(),
  /**
   * The Workspace the note named, settled the way filing settles one: only for
   * an Item that belongs to none yet, and refused where the Workspace is gone
   * by the time this is written (issue 1078). The envelope's `workspaceId` is
   * still the Workspace the Item is in, which is not a decision. Not a uuid:
   * every account's first Workspace is `ws-1`.
   */
  settleInWorkspaceId: z.string().min(1).optional(),
  /**
   * The Panels the note named, filed on at the top of each as the person's own
   * filing, in the same act as the Workspace above ("File a capture on the
   * panels you name, read from the spoken path", issue 1116): only for an Item
   * nobody has filed, dismissed or finished with, and only on a Panel that is
   * live, takes items and is in the Item's Workspace when this is written.
   */
  fileOnPanelIds: z.array(z.string().min(1)).max(PANELS_A_NOTE_FILES_ON).optional(),
});
export type ProposeItemFieldsCommand = z.infer<typeof proposeItemFieldsSchema>;

/**
 * connect_source_account — a Workspace's sign-in to a source, once the
 * source has said who it was and the credential has been sealed ("Connect a
 * Microsoft Teams source account", issue 485; "Connect and disconnect a
 * source through one generic sign-in flow", issue 892).
 *
 * **Written by the callback route, never posted as JSON by a client** - the
 * same standing `add_attachment` above has, and for a sharper reason: the
 * payload carries a sealed credential, so a route a browser could post to
 * would be a route a browser could put its own credential through.
 *
 * `externalAccountKey` is what makes connecting the same account twice a
 * refresh rather than a second row, and it is derived from the identity
 * Microsoft returned rather than sent by anybody
 * (`packages/connectors/teams/src/sign-in.ts`).
 */
export const connectSourceAccountSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.uuid(),
  connectorId: z.string().min(1),
  externalAccountKey: z.string().min(1),
  displayName: z.string().min(1),
  /** The credential as it is stored: sealed bytes, and the nonce they were sealed under. */
  sealedCredential: z.string().min(1),
  credentialNonce: z.string().min(1),
  /**
   * The value of the one choice a connector declares, as the person made it
   * before the sign-in ("Ask a connection's one choice on connecting, and
   * change it later", issue 942) - opaque here, and written by the callback
   * route only after it has checked it against the connector's options.
   * Absent for a connector that asks nothing; on a reconnect, absent leaves
   * the stored one alone.
   */
  choice: z.string().min(1).max(200).optional(),
  /**
   * Whether the connection files what it brings in on the Panel named after
   * its label or category, as the person answered it before the sign-in
   * ("Ask on Connect whether a mail connection files by label or category",
   * issue 1147). Written by the callback route only for a connector that
   * reports names. Absent: a new connection starts off, and a reconnect leaves
   * the stored one alone.
   */
  filesByName: z.boolean().optional(),
  /**
   * How many calendar days after the day it arrives each Item the connection
   * brings in is due, as the person answered it before the sign-in ("Give each
   * email a Gmail or Outlook connection brings in a due date a set number of
   * days out", issue 1409): a number of days, or `null` for none. Written by
   * the callback route only for a connector that is pulled. Absent: a new
   * connection starts with none, and a reconnect leaves the stored one alone.
   */
  dueInDays: dueInDaysSchema.nullable().optional(),
  /**
   * What the source granted, as the codes the connector's sign-in names for the
   * tier the person's organisation let through ("Read pasted Teams links:
   * connecting Teams asks for no read permission", issue 1754): an empty list
   * is a connection granting nothing beyond who the person is. Written by the
   * callback route only for a connector whose sign-in asks in tiers, from the
   * tier the attempt reached, which the route has checked is one the description has.
   * Absent: the connection holds none, which reads as granting nothing, and a
   * reconnect replaces what was stored.
   */
  granted: z.string().min(1).max(40).array().max(10).optional(),
  /**
   * Your Cockpit alias on the mailbox, as the person answered it before the
   * sign-in ("Outlook capture: a mail you Cc to your Cockpit alias arrives To
   * do…", issue 1760), or `null` for none. Written by the callback route only
   * for a connector that asks for one. Absent: a new connection starts with
   * none, and a reconnect leaves the stored one alone.
   */
  ownAlias: ownAliasSchema.nullable().optional(),
});
export type ConnectSourceAccountCommand = z.infer<typeof connectSourceAccountSchema>;

/**
 * disconnect_source_account - the row and the credential sealed in it, gone
 * for good ("Connect a Microsoft Teams source account", issue 485). No
 * tombstone: what makes disconnecting mean anything is that the credential
 * stops existing.
 */
export const disconnectSourceAccountSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.string().min(1),
});
export type DisconnectSourceAccountCommand = z.infer<typeof disconnectSourceAccountSchema>;

/**
 * set_connection_choice - the one choice a connection made, changed without
 * connecting again ("Ask a connection's one choice on connecting, and change it
 * later", issue 942). The value is opaque to the store and checked against the
 * connector's options by the route before this is applied; naming another
 * Workspace's connection is refused. Changing it drops any open state still
 * waiting to reach the source, which a change under the old choice no longer
 * applies to; choosing the one already held changes nothing.
 */
export const setConnectionChoiceSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.string().min(1),
  choice: z.string().min(1).max(200),
});
export type SetConnectionChoiceCommand = z.infer<typeof setConnectionChoiceSchema>;

/**
 * set_connection_files_by_name - whether a connection files what it brings in
 * on the Panel named after its label or category, skipping the Inbox ("File
 * Outlook mail on the Panel named after its category", issue 1146). Offered
 * by the route only for a connector that reports names; naming another
 * Workspace's connection is refused. Switching it on files nothing already in:
 * only a name new since then does.
 */
export const setConnectionFilesByNameSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.string().min(1),
  filesByName: z.boolean(),
});
export type SetConnectionFilesByNameCommand = z.infer<typeof setConnectionFilesByNameSchema>;

/**
 * set_connection_due_in_days - how many calendar days after the day it arrives
 * each Item a connection brings in is due, or `null` for none ("Give each email
 * a Gmail or Outlook connection brings in a due date a set number of days out",
 * issue 1409). Offered by the route only for a connector that is pulled; naming
 * another Workspace's connection is refused. Counts from the moment it is
 * saved: Items already in keep the date they have, or none.
 */
export const setConnectionDueInDaysSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.string().min(1),
  dueInDays: dueInDaysSchema.nullable(),
});
export type SetConnectionDueInDaysCommand = z.infer<typeof setConnectionDueInDaysSchema>;

/**
 * set_connection_own_alias - your Cockpit alias on a connection's mailbox, or
 * `null` for none ("Outlook capture: a mail you Cc to your Cockpit alias
 * arrives To do…", issue 1760): mail from it counts as yours, and a conversation
 * with nobody but you and it on it is a note. Offered by the route only for a
 * connector that asks for one; naming another Workspace's connection is
 * refused. Read by the next check: an Item already in changes only at its
 * conversation's next message.
 */
export const setConnectionOwnAliasSchema = commandEnvelopeSchema.extend({
  sourceAccountId: z.string().min(1),
  ownAlias: ownAliasSchema.nullable(),
});
export type SetConnectionOwnAliasCommand = z.infer<typeof setConnectionOwnAliasSchema>;

/**
 * set_duplicate_settled — a flagged pair settled as not a duplicate, or that
 * settling taken back ("Say a flagged pair is not a duplicate", issue 408;
 * `docs/routing-learning.md`, "Cockpit may replace what it proposed and never
 * what you settled" - the same rule, applied here to a pair instead of a
 * filing).
 *
 * The two ids in whichever order they are sent - the pair is unordered, the
 * same way `PossibleDuplicate` itself is (`domain/duplicate.ts`) - and a flag
 * rather than a pair of commands each way, the same choice `set_dismissed`
 * makes: undoing is sending this again with `settled: false`.
 */
export const setDuplicateSettledSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    otherItemId: z.uuid(),
    settled: z.boolean(),
  })
  .refine((cmd) => cmd.itemId !== cmd.otherItemId, {
    message: 'a pair needs two different items',
    path: ['otherItemId'],
  });
export type SetDuplicateSettledCommand = z.infer<typeof setDuplicateSettledSchema>;


/**
 * The command registry: name → payload schema. The API mounts one POST route
 * per entry; the client gets a typed sender per entry. Adding a command means
 * adding it here and writing its domain handler; no other wiring.
 */
export const commandSchemas = {
  create_workspace: createWorkspaceSchema,
  rename_workspace: renameWorkspaceSchema,
  delete_workspace: deleteWorkspaceSchema,
  reorder_workspaces: reorderWorkspacesSchema,
  set_workspace_theme: setWorkspaceThemeSchema,
  add_dashboard: addDashboardSchema,
  rename_dashboard: renameDashboardSchema,
  delete_dashboard: deleteDashboardSchema,
  reorder_dashboards: reorderDashboardsSchema,
  add_panel: addPanelSchema,
  rename_panel: renamePanelSchema,
  set_panel_settings: setPanelSettingsSchema,
  delete_panel: deletePanelSchema,
  restore_panel: restorePanelSchema,
  restore_dashboard: restoreDashboardSchema,
  move_panel_to_dashboard: movePanelToDashboardSchema,
  set_panel_never_propose: setPanelNeverProposeSchema,
  set_panel_colour: setPanelColourSchema,
  set_panel_filter: setPanelFilterSchema,
  set_panel_sort: setPanelSortSchema,
  save_layout: saveLayoutSchema,
  capture_item: captureItemSchema,
  append_to_item: appendToItemSchema,
  move_item_to_panel: moveItemToPanelSchema,
  add_item_to_panel: addItemToPanelSchema,
  remove_item_from_panel: removeItemFromPanelSchema,
  add_children: addChildrenSchema,
  put_inside: putInsideSchema,
  remove_child: removeChildSchema,
  set_done: setDoneSchema,
  set_started: setStartedSchema,
  wait_for_reply: waitForReplySchema,
  stop_waiting: stopWaitingSchema,
  stop_following: stopFollowingSchema,
  send_item_to_claude: sendItemToClaudeSchema,
  end_claude_run: endClaudeRunSchema,
  finish_agent_run: finishAgentRunSchema,
  set_dismissed: setDismissedSchema,
  associate: associateSchema,
  set_next_action: setNextActionSchema,
  set_priority: setPrioritySchema,
  set_item_category: setItemCategorySchema,
  set_item_colour: setItemColourSchema,
  set_due_date: setDueDateSchema,
  set_repeat: setRepeatSchema,
  create_recurring_item: createRecurringItemSchema,
  write_recurring_item: writeRecurringItemSchema,
  delete_recurring_item: deleteRecurringItemSchema,
  bring_back_occurrence: bringBackOccurrenceSchema,
  follow_conversation: followConversationSchema,
  follow_email: followEmailSchema,
  record_conversation_turn: recordConversationTurnSchema,
  start_draft: startDraftSchema,
  drop_draft: dropDraftSchema,
  set_title: setTitleSchema,
  set_description: setDescriptionSchema,
  add_attachment: addAttachmentSchema,
  remove_attachment: removeAttachmentSchema,
  set_thumbnail: setThumbnailSchema,
  set_item_form_presentation: setItemFormPresentationSchema,
  set_follow_up_days: setFollowUpDaysSchema,
  set_reply_days: setReplyDaysSchema,
  settle_guide: settleGuideSchema,
  propose_item_texts: proposeItemTextsSchema,
  read_pasted_link: readPastedLinkSchema,
  propose_item_panel: proposeItemPanelSchema,
  propose_filing_suggestions: proposeFilingSuggestionsSchema,
  propose_item_fields: proposeItemFieldsSchema,
  connect_source_account: connectSourceAccountSchema,
  disconnect_source_account: disconnectSourceAccountSchema,
  set_connection_choice: setConnectionChoiceSchema,
  set_connection_files_by_name: setConnectionFilesByNameSchema,
  set_connection_due_in_days: setConnectionDueInDaysSchema,
  set_connection_own_alias: setConnectionOwnAliasSchema,
  set_duplicate_settled: setDuplicateSettledSchema,
} as const;

/**
 * Every command there is: the registry above and the entries Combine, Split,
 * the story, the whiteboard and a Panel's stages add (`commands-combine.ts` and its siblings,
 * each its own entry point so the app does not carry their schemas in its
 * initial bundle - the API mounts them all, `apps/api/src/http/app.ts`). The
 * whiteboard's entries replace the changes they give `takeCardsOff`, which is ignored.
 */
type Registered = Omit<typeof commandSchemas, keyof typeof boardCommandSchemas> &
  typeof combineCommandSchemas &
  typeof storyCommandSchemas &
  typeof splitCommandSchemas &
  typeof reportCommandSchemas &
  typeof startCommandSchemas &
  typeof digestCommandSchemas &
  typeof boardCommandSchemas &
  typeof stageCommandSchemas;
export type CommandName = keyof Registered;
export type CommandPayload<N extends CommandName> = z.infer<Registered[N]>;

/**
 * The commands Cockpit sends itself rather than taking from a client, and so
 * the ones with no endpoint and no sender (architecture.md §4.4, "two commands
 * carry no client and no route").
 */
export type SelfSentCommandName =
  | 'propose_item_texts'
  | 'read_pasted_link'
  | 'propose_item_panel'
  | 'propose_filing_suggestions'
  | 'propose_item_fields'
  // Claude's description for what a Merge made ("Faithful text", issue 2042).
  | 'propose_story'
  // Claude's tidy of the words of an Item a Split made ("Split: the new Items keep their fragments exactly as cut…", issue 2120).
  | 'tidy_description'
  // A rewrite *Rewrite* asked for that left the description as it was, settled so the stream announces it (issue 2160).
  | 'settle_a_rewrite'
  // Sent by the callback Microsoft returns to, which is a navigation rather
  // than a request a page makes - and which carries a sealed credential no
  // browser may ever hand over (see `connectSourceAccountSchema` above).
  | 'connect_source_account'
  // Sent by the `report_run` MCP tool (see `reportClaudeRunSchema` above).
  | 'report_claude_run'
  // Sent by the `edit_panels` and `edit_dashboards` MCP tools (see `restorePanelSchema` above).
  | 'restore_panel'
  | 'restore_dashboard'
  // Sent by nothing now, and refused by the store; kept so the command log's earlier lines still read (see `bringBackOccurrenceSchema` above).
  | 'bring_back_occurrence'
  // Sent by the account's store on a pulled check (see `followConversationSchema` above).
  | 'follow_conversation'
  | 'record_conversation_turn'
  // Sent by the route that makes a draft, and `drop_draft` by a pulled check too (see `startDraftSchema` above).
  | 'start_draft'
  | 'drop_draft';

/**
 * The commands a client sends, which is every command with a generic JSON
 * endpoint. `add_attachment` is excluded alongside the self-sent commands
 * above for a different reason: a client does trigger it, but never by
 * posting this payload as JSON - the upload route builds it itself once a
 * file's bytes have already streamed to R2 (see `addAttachmentSchema`
 * above).
 */
export type ClientCommandName = Exclude<CommandName, SelfSentCommandName | 'add_attachment'>;

/**
 * What every command endpoint returns. `applied: false` = idempotent replay.
 *
 * `settledRouting` is `true` only for `move_item_to_panel`/`add_item_to_panel`,
 * `add_children`, `put_inside` and `merge_items`, and only where the write
 * filed a note out of the Inbox for the first time - the same fact
 * `command-service.ts` computes once, atomically, to decide
 * whether to write `filingDecisions` ("Learn where notes belong from where
 * you actually file them", issue 299), surfaced here so a caller that needs
 * to know can read it off this one call rather than asking again, separately
 * and racily, before it ("Re-propose the rest of the inbox the moment you
 * file one", issue 300).
 *
 * `mergeRewriteOf` names the Items a Merge made, whose description Claude writes
 * from what the originals said ("Faithful text", issue 2042), read off the same
 * atomic call for the reason `settledRouting` is. Absent where there are none.
 * `rewriteAsked` is the row a Merge into an Item whose tickbox asked for a rewrite
 * opened, the Item and the row's id, for the Worker to queue the rewrite *Rewrite*
 * on the form queues ("Merge into an Item: a ticked rewrite is skipped without a
 * word…", issue 2161). Read by the Worker and never sent to the browser. `storiesMoved` names the Items of the reading digest's stories this change moved off the Panel the digest put them on, for the Worker to have each read for what it means once ("Reading digest: unread stories pile up…", issue 2448); read by the Worker and never sent to the browser. `unmergedFrom` is the Item an
 * applied Undo of such a Merge took its words back from, which stays and is
 * read again; absent where the Undo dismissed the Item a Combine made. Read by
 * the Worker and never sent to the browser either. `descriptionFull` is `true` where a Merge into an Item left a
 * merged Item's words off the end of its description, since they would take it past what a description holds: they
 * reach the Details tab only ("Merge into an Item: the merged words show only on the Details tab…", issue 2159).
 * `splitTexts` is what an applied Split left each of its Items holding (the
 * original first), the words a tidy queued from it is asked about; the same, read by the Worker alone.
 * `notRewritten` is why an `ask_for_a_rewrite` opened nothing, where the description may not be rewritten (issue 2160); absent
 * where it opened a row, or where a rewrite of the Item was under way already. A Merge into an Item whose tickbox asked
 * answers it too, where the description with the merged words may not be rewritten ("Merge into an Item: a ticked rewrite is
 * skipped without a word…", issue 2161), and goes through all the same.
 *
 * `recordedCorrection` is `true` only for `set_title`/`set_description`, and
 * only where the write recorded or updated a `text_corrections` row - the
 * same fact `command-service.ts` computes once, atomically, to decide whether
 * to write that row, surfaced here for the same reason and by the same
 * pattern as `settledRouting` above ("Re-read the rest of the inbox the
 * moment you fix a title", issue 399).
 *
 * `fieldsSet` is present only for `propose_item_fields`, and only where it
 * applied: the fields it set, each refused or set on its own, read off the
 * same atomic call by the job that records what it changed ("Read a priority
 * you say when you capture", issue 1076). Where it filed the Item on Panels
 * the note named, `settledRouting` is `true` as for a person's first filing
 * (issue 1116).
 *
 * `at` is when the account's store logged this change - the stamp the change's
 * `snapshot_invalidated` announcement carries (`serverEventSchema`) - so a tab
 * can tell that announcement is its own and already covered by a read that
 * began after this answer ("Read a Workspace once after your changes", issue
 * 1332). Absent when nothing was logged: a replay of a change already applied.
 * Optional so an answer from a Worker older than this field reads as before.
 *
 * `textsWritten` is present only for `read_pasted_link` and `propose_story`, and only where it applied: whether the title and description changed too (the texts it
 * carried, else the ones a capture makes of the message read), which they do
 * not where a person made the texts their own first. Read off the same
 * atomic call for the reason `settledRouting` is.
 *
 * `panelsSkipped` names the Panels a filing nobody typed left unfiled, since they
 * follow another stage list than the first one it named (a Merge, a Combine, a
 * pull, a repeat's new copy, the next Item of a repeating Item finished or dismissed;
 * "One flow per Item", issue 1992). Absent where none.
 *
 * `removal` is present only for an applied `delete_panel` or `delete_dashboard`, and `restoral` only for an applied
 * `restore_panel` or `restore_dashboard` ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…",
 * issue 2317): what the delete took and cleared, and what the restore put back and left, read off the same atomic call
 * for `edit_panels` and `edit_dashboards` to tell.
 *
 * All absent, not `false`, everywhere else - every other command answers
 * `applied` alone, exactly as before any of them existed.
 */
export const commandResultSchema = z.object({
  ok: z.literal(true),
  applied: z.boolean(),
  at: z.iso.datetime().optional(),
  settledRouting: z.boolean().optional(),
  mergeRewriteOf: z.array(z.string()).optional(),
  rewriteAsked: z.object({ itemId: z.string(), attemptId: z.string() }).optional(),
  unmergedFrom: z.string().optional(),
  storiesMoved: z.array(z.string()).optional(),
  descriptionFull: z.literal(true).optional(),
  splitTexts: z.array(z.object({ itemId: z.string(), description: z.string().nullable() })).optional(),
  notRewritten: z.string().optional(),
  recordedCorrection: z.boolean().optional(),
  textsWritten: z.boolean().optional(),
  panelsSkipped: z.array(z.string()).optional(),
  fieldsSet: z
    .object({
      priority: prioritySchema.optional(),
      dueDate: z.iso.date().optional(),
      workspaceId: z.string().min(1).optional(),
      filedOnPanelIds: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  removal: removalSchema.optional(),
  restoral: restoralSchema.optional(),
});
export type CommandResult = z.infer<typeof commandResultSchema>;
