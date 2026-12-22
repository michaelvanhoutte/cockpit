import { z } from 'zod';
import { additionSchema } from '../domain/addition.js';
import { agentRunSchema } from '../domain/agent-run.js';
import { attachmentSchema } from '../domain/attachment.js';
import { conversationSchema, mailboxSchema } from '../domain/conversation.js';
import { possibleDuplicateSchema } from '../domain/duplicate.js';
import { phoneLinkSchema } from '../domain/phone-link.js';
import { digestStorySchema } from '../domain/digest-story.js';
import {
  FOLLOW_UP_DAYS,
  REPLY_DAYS,
  associationSchema,
  dashboardSchema,
  followUpDaysSchema,
  itemSchema,
  replyDaysSchema,
  workspaceSchema,
} from '../domain/item.js';
import {
  DEFAULT_ITEM_FORM_PRESENTATION,
  itemFormPresentationSchema,
} from '../domain/item-form-presentation.js';
import { settledGuideSchema } from '../domain/guides.js';
import { filingSchema, layoutSchema, panelSchema } from '../domain/panel.js';
import { childRowSchema } from '../domain/item-children.js';
import type { Whiteboards } from '../domain/board.js';
import type { StageList } from '../domain/stages.js';

/** How many Items a Panel has closed with one ending (null for none) older than the Workspace's read carries. */
export const closedCountSchema = z.object({
  panelId: z.string(),
  endingId: z.string().nullable(),
  count: z.number().int().positive(),
});
export type ClosedCount = z.infer<typeof closedCountSchema>;

/**
 * The read model (architecture.md, "The read model: persisted snapshot,
 * revalidate, push"; §4.4, "packages/shared: schema and command rationale",
 * for field-by-field rationale): one snapshot call per workspace. The client
 * derives every panel locally from this; there are no fine-grained item
 * resources.
 */
export const workspaceSnapshotSchema = z.object({
  workspace: workspaceSchema,
  /**
   * Open Items and Items finished in the last 24 hours ("Open a Workspace
   * without its finished Items", issue 1435): the day keeps Undo of Done and an
   * open form working. Dismissed Items and every other finished one are left out
   * server-side, a finished one with its filings, files and associations; those
   * come from `finishedItemsSchema`'s own read.
   */
  items: z.array(itemSchema),
  /**
   * How many finished Items `items` leaves out, so deleting the Workspace still
   * names every Item it hides. Optional: a copy saved by a release that did not
   * send it carried every finished Item, and leaves none out.
   */
  finishedItemsLeftOut: z.number().int().nonnegative().optional(),
  /**
   * How many Items each board Panel with endings has closed that `items` leaves out ("Endings: the board's Done column
   * forgets closings after a day", issue 1958): one row per Panel and ending, null for *Done*, an ending with none
   * absent. What the board's *Closed* column adds the last day's Items it already holds to. Optional: a copy saved by a
   * release that did not send it counts none.
   */
  closedCounts: z.array(closedCountSchema).optional(),
  /** The workspace's dashboards, oldest first ("Add and switch dashboards", issue 32; architecture.md §4.4). */
  dashboards: z.array(dashboardSchema),
  /** Every panel of every dashboard of this workspace ("Panels on a dashboard, with per-screen-size layouts", issue 33; architecture.md §4.4). */
  panels: z.array(panelSchema),
  /** Each of those dashboards' one Layout, for the ones that have been arranged - never more than one per dashboard ("Convert every Dashboard to its widest Layout and retire Screen sizes", issue 713). */
  layouts: z.array(layoutSchema),
  /** Which Items are filed on which of those Panels, and in what order ("Panels hold the items filed into them, and the Inbox holds the rest", issue 36; architecture.md §4.4). */
  filings: z.array(filingSchema),
  /**
   * Which of the Items above an Item holds, and in what order ("Brainstorming:
   * an Item can't hold other Items", issue 1825): the rows of those Items' live
   * parents of this Workspace that are not Panels, which `filings` carries.
   * Only the Items read here, so a parent's finished children cost nothing; its
   * counts say how many it holds. Optional: a copy saved by a release that did
   * not send it holds none.
   */
  children: z.array(childRowSchema).optional(),
  associations: z.array(associationSchema),
  /**
   * Every file attached to an Item of this Workspace ("Attach a file to an
   * item", issue 441) - metadata only, never the bytes, which live in R2.
   * Defaulted because a stored copy taken before this field existed is an app
   * with nothing attached, not a broken one.
   */
  attachments: z.array(attachmentSchema).default([]),
  /**
   * Every note added to an Item above after it was captured ("Capture append:
   * add to the Item you just captured with an Add to this button", issue
   * 1640), carried here so an Item's *Details* tab lists them without a read of
   * its own. The same Items' as `attachments` above. Optional rather than
   * defaulted, as `sourceNames` below is: a copy saved by a release that did
   * not send it has no additions to show, and reads as `[]`.
   */
  additions: z.array(additionSchema).optional(),
  /**
   * The conversation each Item above follows at its source, where it follows
   * one ("A Gmail starred conversation is one Item whose status follows who
   * wrote last", issue 1705): what its row's line is drawn from. The same Items'
   * as `attachments` above, so a finished one older than a day brings none.
   * Optional, as `additions` is: a copy saved by a release that did not send it
   * draws each row's source and sender, as before.
   */
  conversations: z.array(conversationSchema).optional(),
  /**
   * The Workspace's connections *Email…* can make a draft in, oldest first
   * ("Email… makes a Gmail draft the Item then follows", issue 1708): none, and
   * no row offers it. Optional, as `conversations` is.
   */
  mailboxes: z.array(mailboxSchema).optional(),
  /**
   * The Workspace's connections that are pulled, oldest first ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835): the
   * ones the Inbox's ↻ checks, drawn only where there is one. Optional, as
   * `mailboxes` is: a copy saved by a release that did not send it has none.
   */
  checkable: z.array(z.object({ sourceAccountId: z.string(), name: z.string() })).optional(),
  /**
   * Whether the Workspace has any connection at all, Teams included ("Inbox: the ⋮ holds Connections…, and Connect mail or Teams is offered only while nothing is connected", issue 2262): the empty Inbox's *Connect mail or Teams* is drawn only where this is false. Optional, as
   * `mailboxes` is: a copy saved by a release that did not send it does not say, and draws no link.
   */
  hasConnection: z.boolean().optional(),
  /**
   * The old recurring items every snapshot carried until "Recurring items: ones
   * made in the Recurring items window do not follow the new chip…" (issue
   * 2236), which the server no longer sends: accepted and never read, so a
   * Workspace this device saved before then is still drawn offline.
   */
  series: z.array(z.unknown()).optional(),
  /**
   * How the account has the Item's form drawn - centered, or docked to the
   * side ("Let the item's form dock to the side of the screen instead of
   * opening as a dialog", issue 481). Account-wide,
   * defaulted for the reason `attachments` above is: a stored copy taken
   * before this field existed opens centered, the only presentation there
   * was.
   */
  itemFormPresentation: itemFormPresentationSchema.default(DEFAULT_ITEM_FORM_PRESENTATION),
  /**
   * How many days *Wait for reply…* starts on, from Settings › Follow-ups
   * ("Choose in Settings how many days to wait for a reply", issue 1465).
   * Account-wide, carried here as `itemFormPresentation` is so the question has
   * it offline and on a cold open; defaulted for the reason `attachments` above
   * is: a stored copy taken before this field existed starts on 3.
   */
  followUpDays: followUpDaysSchema.default(FOLLOW_UP_DAYS),
  /**
   * How many days after today *Stop waiting* makes an Item due, from Settings ›
   * Follow-ups ("Waiting for reply: ending a wait… leaves the wrong due date",
   * issue 1952). Account-wide, carried as `followUpDays` is so *Stop waiting*
   * draws the date offline; defaulted for the same reason, a copy taken before
   * this field existed reading 1.
   */
  replyDays: replyDaysSchema.default(REPLY_DAYS),
  /**
   * Every guide the account has settled ("Getting started: nothing remembers
   * which tours an account has finished…", issue 2190): at most one row per
   * guide, the same on every Workspace of the account, so a hint settled on
   * one device starts nowhere else. Account-wide, carried as `followUpDays`
   * is. **Optional rather than defaulted**, as `sourceNames` is: a copy saved
   * by a release that did not send it knows nothing either way, and must not
   * read as an account that has settled nothing, which would show a hint to
   * an account that already settled it.
   */
  guides: z.array(settledGuideSchema).optional(),
  /**
   * Which of the Items above say the same thing as which ("Flag a captured
   * note that says what another one already said", issue 407) - the pairs
   * themselves, never the vectors behind them.
   *
   * **Only pairs both of whose Items are in `items` above.** The store leaves
   * out everything a person could no longer act on and everything belonging to
   * another Workspace, so a pair here always names two rows this snapshot
   * already carries. Which of them are actually *marked* is a step further -
   * a filed Item is nothing's duplicate yet (`possibleDuplicatesOf`,
   * apps/web/src/duplicates.ts).
   *
   * Defaulted for the reason `attachments` above is: a stored copy taken
   * before this field existed is an app with nothing flagged, not a broken one.
   */
  duplicates: z.array(possibleDuplicateSchema).default([]),
  /**
   * Every open run on this Workspace's Items - at most one per Item: an Item
   * sent to Claude, or one an Agent started before Agents were retired
   * ("Retire the agents' dock and routines, keeping what each agent knew",
   * issue 1165).
   */
  agentRuns: z.array(agentRunSchema).default([]),
  /**
   * Every whiteboard of the Workspace's Dashboards: their boxes, their cards
   * and each Dashboard's layout ("Brainstorming: give every Dashboard a
   * whiteboard of its own", issue 1829); the Items the cards name are in
   * `items` whatever their status. Its shape is `whiteboardsSchema`
   * (`@cockpit/shared/board`), checked by the API as it answers and taken on
   * trust here, so the initial bundle carries none of it. Optional, as
   * `additions` is: a copy saved by a release that did not send it draws empty
   * boards.
   */
  whiteboards: z.custom<Whiteboards>().optional(),
  /**
   * The Workspace's stage lists, each with its stages in order, deleted ones
   * marked ("Board view: a Panel has no stages of its own", issue 1894): what
   * a Panel's `stageListId` names. Its shape is `stageListSchema`
   * (`@cockpit/shared/stages`), checked by the API as it answers and taken on
   * trust here, as `whiteboards` is. Optional: a copy saved by a release that
   * did not send it has none, and every Panel draws one In progress column.
   */
  stageLists: z.custom<StageList[]>().optional(),
  /**
   * What each source is called on screen, by its connector id ("Take source
   * names out of the shared contract", issue 927): every connector
   * Cockpit carries, by its manifest's name, whether or not this environment
   * configures it. Carried here so a cold
   * open draws the names from the stored copy with no request of its own. An
   * id missing from it reads as itself; `internal` and `mcp` are never in it.
   * Optional rather than defaulted, unlike `attachments` above, so a copy saved
   * by a release that did not send it is drawn without names, as itself.
   */
  sourceNames: z.record(z.string(), z.string()).optional(),
  /**
   * The addresses of each source's own messages, by connector id: a web host
   * and the start of a path ("Open Items captured with a pasted Teams message
   * link in Teams", issue 1738). The app opens an Item with no link of its own
   * at the first such address in its text, under that source's name, and names
   * no connector itself. Optional for the reason `sourceNames` is: a copy saved
   * by a release that did not send it is drawn without them, as before.
   */
  messageLinks: z
    .record(z.string(), z.array(z.object({ host: z.string().max(255), pathStart: z.string().max(255) })).max(20))
    .optional(),
  /**
   * How each source's own website wants an address on a phone, by connector id
   * ("Open a Gmail Item at its email on a phone", issue 1837); the app builds
   * it only on a phone and names no connector. Optional for the reason
   * `sourceNames` is: a copy saved by a release that did not send it opens the
   * stored link.
   */
  phoneLinks: z.record(z.string(), phoneLinkSchema).optional(),
  /**
   * The sources whose Items are emails, by connector id ("Item form: a story links to its article twice, and a phone wastes space above the text…", issue 2478): the form offers *Open email* for
   * them. Optional for the reason `sourceNames` is: without it the form says *Open in* and the source's name.
   */
  mailSources: z.array(z.string()).optional(),
  /**
   * The story of each Item above that is one of the reading digest's: its thumb, article and newsletters ("Reading digest: a story
   * does not show its article or newsletters and teaches nothing…", issue 2447), found by Item id. **Optional rather than
   * defaulted**: a copy saved by a release that did not send it holds no story, and its rows draw as any Item's.
   */
  stories: z.array(digestStorySchema).optional(),
  /**
   * The Panel the Workspace's digest files its stories on, which is the only Panel whose rows carry thumbs and the newsletters'
   * names; null where the Workspace has no digest. Optional for the reason `stories` is.
   */
  digestPanelId: z.string().nullable().optional(),
  generatedAt: z.iso.datetime(),
  /**
   * POC (own-event refetch): the newest change this snapshot is built on, as
   * the account's own store stamped it (architecture.md §4.4 — not
   * `generatedAt`, and a known monotonicity limit).
   */
  upTo: z.iso.datetime().optional(),
});
export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;

/**
 * A Workspace's finished Items ("Fetch a Workspace's finished Items the first
 * time All items opens", issue 1434): a read of its own, made when *All items*
 * is first opened in a tab or an address names an Item the Workspace's read does
 * not hold, and the only one carrying an Item finished more than a day ago. The Items are the
 * Workspace's finished and not dismissed ones, with what *All items* draws a row
 * from: where each is filed (`filings`) and whether it holds a file
 * (`attachments`). Panels and Dashboards come with the snapshot.
 */
export const finishedItemsSchema = z.object({
  items: z.array(itemSchema),
  filings: z.array(filingSchema),
  attachments: z.array(attachmentSchema),
  /** Their additions, for the reason the snapshot carries its own (issue 1640); optional as there. */
  additions: z.array(additionSchema).optional(),
  /** The rows of their parents that are Items (issue 1825), for the reason the snapshot carries its own; optional as there. */
  children: z.array(childRowSchema).optional(),
  /** The story of each of them that is one of the reading digest's (issue 2447), as the snapshot carries its own; optional as there. */
  stories: z.array(digestStorySchema).optional(),
  /** The newest change this read is built on, as the snapshot's `upTo` says it. */
  upTo: z.iso.datetime().optional(),
});
export type FinishedItems = z.infer<typeof finishedItemsSchema>;

/** How many closings an ending row reads at a time. */
export const CLOSED_PAGE_SIZE = 25;

/**
 * A page of what one Panel has closed with one ending, newest first ("Endings: the board's Done column forgets closings
 * after a day", issue 1958): the Items with where each is filed and its files, as `finishedItemsSchema` carries them, and
 * whether an older page follows. The next page is asked for from the last Item's finish time and id.
 */
export const closedItemsSchema = finishedItemsSchema.extend({
  more: z.boolean(),
});
export type ClosedItems = z.infer<typeof closedItemsSchema>;

export const workspaceListSchema = z.object({
  workspaces: z.array(workspaceSchema),
});
export type WorkspaceList = z.infer<typeof workspaceListSchema>;
