import { and, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, ne, notExists, sql, type SQL } from 'drizzle-orm';
import { asRead, FOLLOW_UP_DAYS, startRefusal, isAskLabel, listHoldingStage, offeredListIdsOf, panelKindSchema, showsCategories, splitBlocksOf, wordsOfBlocks } from '@cockpit/shared';
import { REWRITE_OPEN_FOR_MS, MERGED_WORDS_DID_NOT_FIT, whyNotRewritten, CLAUDE_REPORT_STAGES, canBeThumbnail, DRAFT_STARTING_PREFIX, NEEDS_YOU_WITHOUT_A_QUESTION, RECURRING_REFUSALS, REPORT_NOTE_LIMIT, claudeFolderRefusal, claudeResultLink, claudeSessionLink, repositoryOf, firstDayAfter, itemFromASource, itemLabel, reportSaysWhatItNeeds, titleFromAnyTab, descriptionFromAnyTab, nextColor, uuidv7 } from '@cockpit/shared';
import type { CommandName, CommandPayload, CommandResult, ConversationTurnBy, FiledHow, FilingSuggestion, Item, StoredPanelKind } from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { dropPulledWanted, wantPulledOpenStateMirrored } from './pulled-open-state.js';
import { isBoardCommand, keepNoCardInTheInbox, offTheBoardsIfReopenedInTheInbox, placeCombinedParent, putBack, restampCards, runBoardCommand } from './board.js';
import { isLinkCommand, runLinkCommand } from './links.js';
import { GUEST_ACCOUNT_NAME } from './new-user.js';
import { isStageCommand, listStageLists, offeredEndingsOf, refuseUnlessLiveStage, refuseUnlessOfferedEnding, runStageCommand } from './stages.js';
import { refuseASecondList, refuseUnlessStageFollowsOneFlow, reopenedAt, secondListReason, settleOneFlow } from './one-flow.js';
import {
  ancestorsAmong,
  everyItemHolding,
  isInside,
  itemChildrenHeldBy,
  itemParentsHolding,
  orderIsNotOfTheParent,
  panelsHeldBy,
  putInside,
  recountHoldersOf,
  takeOut,
  takeOutWhatAMergeGave,
  writeChildrenInOrder,
} from './item-children.js';
import {
  accountEmailAddress,
  accountFollowUps,
  accountGuides,
  accountItemFormPresentation,
  agentRuns,
  claudeStarts,
  associations,
  attachments,
  boardCards,
  commands,
  connectionFailures,
  connectorAccounts,
  dashboards,
  DEAD_STATUS_VALUE,
  filingDecisions,
  itemAdditions,
  itemConversations,
  items,
  layoutRows,
  layouts,
  panelItems,
  panelPlacements,
  panels,
  pulledConnections,
  pulledLinks,
  series,
  seriesPanels,
  textCorrections,
  workspaces,
} from './schema.js';
import {
  commandAlreadyApplied,
  anotherRunStartedSince,
  conversationOfAgentRun,
  startOfAgentRun,
  setStartFolder,
  getAgentRun,
  getAttachment,
  getDashboard,
  getItem,
  getLayout,
  getPanel,
  getSeries,
  getFollowUpDays,
  getReplyDays,
  getSourceAccount,
  givenDueDateOf,
  getWorkspace,
  insertWorkspace,
  isItemFiled,
  isInTheInbox,
  withNoLiveParent,
  lastDashboardPosition,
  lastWorkspacePosition,
  latestOccurrence,
  livePanelIdsOf,
  masterPanelIdsOf,
  listDashboards,
  answerOffer,
  changeStartLine,
  useStartOnSends,
  liveClaudeStart,
  liveClaudeStartNamed,
  openAgentRunOfConversation,
  openAgentRunOn,
  recentCapturedTimeZones,
  listFilingsOnPanel,
  listFilingsOnPanelOutOfTheRead,
  listLayoutIds,
  listLayoutRows,
  layoutOfDashboard,
  listPanels,
  panelNamesTaken,
  listPlacements,
  listWorkspaces,
  settleDuplicate,
  storedRowsOf,
  textCorrectionExistsFor,
  descriptionTidiesOf,
  recordRewriteOutcome,
  addressesOfYours,
  queueRewriteAttempt,
  descriptionRewriteUnderWay,
  rewriteAttemptOf,
} from './repo.js';
import { pausedByADraft } from './pulled.js';
import { attachmentFromCommand } from '../domain/attachments.js';
import { applyProposedStory } from '../domain/story.js';
import { mergedBlock, withBlockTakenOut, withBlocksAdded } from '@cockpit/shared';
import { captureDay } from '../domain/capture-day.js';
import { applySetRepeat, dayOn, followingId, isClosed, nextItemAfter } from '../domain/repeat.js';
import {
  applyConversationTurn,
  applyEndWaitForReplace,
  applyStartDraft,
  decideDropDraft,
  madeChildTitledBy,
  statusBeforeDraftIn,
  statusBeforeDraftOf,
  statusBeforeDraftReplacing,
  turnCountsAs,
  turnDueDate,
  type ReplacedFollow,
} from '../domain/conversations.js';
import { addressesGained } from '../domain/addresses.js';
import { endingForNotDoing, itemFollowingReport, reportEndsTheRun } from '../domain/claude-report.js';
import { couldStillBeActedOn, pairOf } from '../domain/duplicates.js';
import {
  ACCOUNT_WIDE,
  isPaletteTint,
  panelFilterAsStored,
  panelSortAsStored,
  panelSortFrom,
  startsWithCategory,
  panelGathers,
  panelHoldsRows,
  panelTakesItems,
  panelsAnAutomaticFilingKeeps,
  secondListRefusal,
} from '@cockpit/shared';
import { foldName } from '../domain/names.js';
import { decideSourceConnection } from '../domain/connections.js';
import {
  dashboardFromCommand,
  dashboardNamed,
  firstDashboardFor,
  ordersDashboardsExactly,
} from '../domain/dashboards.js';
import {
  FILING_VALUES_PER_ROW,
  decideAddToPanel,
  decideCaptureFiling,
  decideFilingWhereSaid,
  decideMoveToPanel,
  filingRows,
  whyNothingIsFiledOn,
  type FiledWhereSaid,
  type FilingDecided,
  type FilingFacts,
  type FilingRefusal,
  type FilingRow,
  type NamedPanel,
} from '../domain/filings.js';
import { itemChoiceFor } from '../domain/filing-decisions.js';
import {
  LAYOUT_ROW_VALUES_PER_ROW,
  PLACEMENT_VALUES_PER_ROW,
  appendedPlacement,
  decideLayoutSave,
  firstPanelFor,
  panelFromCommand,
  panelNameForMove,
  panelNamed,
} from '../domain/panels.js';
import { inBatchesOf } from '../domain/statements.js';
import { finishedKeptAfter } from '../domain/workspace-read.js';
import {
  nextPosition,
  ordersExactly,
  workspaceFromCommand,
  workspaceNamed,
} from '../domain/workspaces.js';
import { decideClaudeSend } from '../domain/claude-sends.js';
import { textCorrectionFor } from '../domain/text-corrections.js';
import { UNKNOWN_TIME_ZONE, countedFrom, decideRepeat, decideStop, occurrenceDueAt, occurrenceOf, type MasterRow } from '../domain/series.js';
import {
  applyProposedFields,
  type FieldsSet,
  applyProposedPanel,
  applyFilingSuggestions,
  applyProposedTexts,
  applyPastedLinkRead,
  applySetDescription,
  applySetDismissed,
  applySetDone,
  applySetStarted,
  applyStopWaiting,
  applyWaitForReply,
  applySetDueDate,
  applySetNextAction,
  applySetPriority,
  applySetItemCategory,
  applySetItemColour,
  applySetTitle,
  appendToItem,
  asStored,
  associationFromCommand,
  captureItem,
  decideWorkspace,
} from '../domain/items.js';

/**
 * A send Claude may not be given, in words the row can show as they are
 * ("Send an item to Cowork or Claude Code with its prompt reviewed first",
 * issue 1159): an Item already carrying a run or finished with.
 */
export class AgentRunRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentRunRefusedError';
  }
}

export class AgentRunNotFoundError extends Error {
  constructor(runId: string) {
    super(`agent run ${runId} not found`);
    this.name = 'AgentRunNotFoundError';
  }
}

export class ItemNotFoundError extends Error {
  constructor(itemId: string) {
    super(`item ${itemId} not found`);
    this.name = 'ItemNotFoundError';
  }
}

/**
 * An addition to an Item that is gone or dismissed ("Capture append: add to
 * the Item you just captured with an Add to this button", issue 1640). A
 * missing Item like any other, so a 404, in words the *not sent* line can show
 * as they are.
 */
export class AdditionRefusedError extends ItemNotFoundError {
  constructor(itemId: string) {
    super(itemId);
    this.message = 'The item this was added to is gone or dismissed, so it was not added.';
    this.name = 'AdditionRefusedError';
  }
}

/**
 * `add_attachment` naming an `attachmentId` this account already has, for an
 * upload that is not the same one replayed ("Attach a file to an item",
 * issue 441). `commandAlreadyApplied` already covers a genuine retry - the
 * same `commandId` sent twice never reaches `runCommand`'s switch at all -
 * so this is a *different* `commandId` reusing an old `attachmentId`, which
 * `attachmentId`s being client-generated makes possible: naming a different
 * item, or naming the same item with a different filename, size or type.
 * Refused rather than silently accepted, so R2 (already written by the
 * upload route by the time this runs) and the row describing it can never
 * disagree about which upload actually happened.
 */
export class AttachmentIdTakenError extends Error {
  constructor(attachmentId: string) {
    super(`attachment ${attachmentId} already names a different upload`);
    this.name = 'AttachmentIdTakenError';
  }
}

/**
 * A thumbnail picked from an attachment that is not there for this Item (gone
 * since the pick began, or another Item's, or another account's), in the same
 * words whichever it is, so a 404 says nothing about whose file it is.
 */
export class AttachmentNotFoundError extends Error {
  constructor(attachmentId: string) {
    super(`attachment ${attachmentId} not found`);
    this.name = 'AttachmentNotFoundError';
  }
}

/** A thumbnail picked from an attachment that is not a picture, in the words the person is told. */
export class ThumbnailRefusedError extends Error {
  constructor() {
    super('Only a picture can be the thumbnail.');
    this.name = 'ThumbnailRefusedError';
  }
}

/** A change to a recurring item that is refused, in the words the person is told beside the field. */
export class RepeatRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepeatRefusedError';
  }
}

/**
 * Whether a pulled connection brought the Item in and follows its conversation through the source's own mark (a starred Gmail
 * thread, a flagged or categorised Outlook mail): every check would follow it again, so Cockpit neither stops nor replaces
 * it ("Mail follow-up: an Item can't stop following an email", issue 2071; "Mail follow-up: Write… isn't offered on an Item
 * that already follows an email", issue 2072).
 */
export function followedThroughItsMark(db: AccountDb, tenantId: string, itemId: string): boolean {
  return (
    db
      .select({ itemId: pulledLinks.itemId })
      .from(pulledLinks)
      .innerJoin(
        itemConversations,
        and(
          eq(itemConversations.tenantId, pulledLinks.tenantId),
          eq(itemConversations.itemId, pulledLinks.itemId),
          eq(itemConversations.connectorId, pulledLinks.connectorId),
          eq(itemConversations.externalAccountKey, pulledLinks.externalAccountKey),
        ),
      )
      .where(and(eq(pulledLinks.tenantId, tenantId), eq(pulledLinks.itemId, itemId)))
      .get() !== undefined
  );
}

/** Whether the row a turn is for is a follow a replacing draft of the same Item has paused (and not one stopped at the source). */
function pausedByAReplacingDraft(
  db: AccountDb,
  tenantId: string,
  itemId: string,
  row: { connectorId: string; conversationId: string },
): boolean {
  return db
    .select({ statusBeforeDraft: itemConversations.statusBeforeDraft })
    .from(itemConversations)
    .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, itemId), isNotNull(itemConversations.statusBeforeDraft)))
    .all()
    .some((one) => {
      const replaces = statusBeforeDraftIn(one.statusBeforeDraft)?.replaces;
      return replaces?.conversationId === row.conversationId && replaces.connectorId === row.connectorId && replaces.stoppedAt === null;
    });
}

/** What a replacing draft is refused with on such an Item. */
export const REPLACE_REFUSED_BY_MARK = 'This email is followed through its mark at the source. Remove the star, flag or category there before writing a new email.';

/** What a pick is refused with where an open Item the conversation would be taken from keeps following it through its mark at the source. */
const followRefusedByAnothersMark = (title: string): string =>
  `“${title}” follows this email through its mark at the source. Remove the star, flag or category there to follow it here.`;

/** What a pick is refused with on an Item whose own mark at the source keeps following another email. */
const FOLLOW_REFUSED_BY_OWN_MARK = 'This item follows an email through its mark at the source. Remove the star, flag or category there before following another email.';

/**
 * The follows a replacing draft's sending drops: the row it names, and what that row's own draft replaced in turn, so an
 * Item that replaced a draft still unsent follows nothing of the old ones. Inside the caller's transaction.
 */
function dropReplacedFollows(tx: Parameters<Parameters<AccountDb['transaction']>[0]>[0], tenantId: string, itemId: string, first: ReplacedFollow | null): void {
  let next = first;
  for (let depth = 0; next !== null && depth < 8; depth += 1) {
    const where = and(
      eq(itemConversations.tenantId, tenantId),
      eq(itemConversations.itemId, itemId),
      eq(itemConversations.connectorId, next.connectorId),
      eq(itemConversations.externalAccountKey, next.externalAccountKey),
      eq(itemConversations.conversationId, next.conversationId),
    );
    const row = tx.select({ statusBeforeDraft: itemConversations.statusBeforeDraft }).from(itemConversations).where(where).get();
    tx.delete(itemConversations).where(where).run();
    next = statusBeforeDraftIn(row?.statusBeforeDraft ?? null)?.replaces ?? null;
  }
}

/** A wait for a reply that is refused, in the words the person is told ("Set an Item Waiting for reply", issue 1463). */
export class WaitRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WaitRefusedError';
  }
}

/**
 * A guide settled on the shared guest account, refused ("Getting started:
 * nothing remembers which tours an account has finished…", issue 2190): one
 * guest's settle would end the tour for every guest after, so the guest's
 * guides are remembered per browser and never reach the store.
 */
export class GuideRefusedError extends Error {
  constructor() {
    super('the guest account remembers its guides in the browser, not here');
    this.name = 'GuideRefusedError';
  }
}

/** *Email…* refused on an Item whose conversation no mailbox of this connection reaches, in the words the person is told (issue 1708). */
export class DraftRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftRefusedError';
  }
}

export class WorkspaceNotFoundError extends Error {
  constructor(workspaceId: string) {
    super(`workspace ${workspaceId} not found`);
    this.name = 'WorkspaceNotFoundError';
  }
}

/**
 * A disconnect naming a source account this account no longer has ("Connect a
 * Microsoft Teams source account", issue 485) - most likely another tab's
 * disconnect winning the race.
 */
export class SourceAccountNotFoundError extends Error {
  constructor(sourceAccountId: string) {
    super(`source account ${sourceAccountId} not found`);
    this.name = 'SourceAccountNotFoundError';
  }
}

/**
 * A theme that is not one of the palette's. Its own kind because it is a 400,
 * not a 404 or a 409: the request names a workspace that exists and asks for
 * colors that are simply not on offer.
 */
export class UnknownThemeError extends Error {
  constructor() {
    super('that is not one of the themes');
    this.name = 'UnknownThemeError';
  }
}

export class WorkspaceNameTakenError extends Error {
  constructor(name: string) {
    super(`a workspace called ${name} already exists`);
    this.name = 'WorkspaceNameTakenError';
  }
}

/**
 * An order of workspaces that are no longer the account's workspaces - one was
 * made or deleted in another tab while this one was being put in order.
 *
 * A collision rather than a missing thing, so it is a 409: nothing the request
 * names is necessarily gone, the list as a whole is simply about a state of the
 * account that has moved on. The message says what to do about it, because the
 * page will have the current list a moment later and the move can be made again.
 */
export class WorkspaceOrderStaleError extends Error {
  constructor() {
    super('the workspaces changed while they were being put in order');
    this.name = 'WorkspaceOrderStaleError';
  }
}

export class DashboardNotFoundError extends Error {
  constructor(dashboardId: string) {
    super(`dashboard ${dashboardId} not found`);
    this.name = 'DashboardNotFoundError';
  }
}

/** The same collision `WorkspaceOrderStaleError` names, one level down: a whole order sent against a workspace whose dashboards have moved on. */
export class DashboardOrderStaleError extends Error {
  constructor() {
    super('the dashboards changed while they were being put in order');
    this.name = 'DashboardOrderStaleError';
  }
}

/**
 * The one delete Cockpit refuses, and a deliberate exception rather than an
 * oversight: deleting the last *workspace* is allowed because the app can offer
 * to make one, while a workspace with no dashboards has no view at all and
 * every screen would grow a permanent branch for it ("Rename and delete a
 * dashboard from a dashboard settings page", issue 90).
 */
export class LastDashboardError extends Error {
  constructor() {
    super('a workspace keeps at least one dashboard');
    this.name = 'LastDashboardError';
  }
}

/**
 * Its own kind rather than the workspace one, because the message is what a
 * person reads and "a workspace called Research already exists" next to a bar
 * of dashboards names the wrong thing entirely.
 */
export class DashboardNameTakenError extends Error {
  constructor(name: string) {
    super(`a dashboard called ${name} already exists in this workspace`);
    this.name = 'DashboardNameTakenError';
  }
}

/**
 * A panel that is not on the dashboard the change is about - deleted a moment
 * ago, belonging to another dashboard, or never real. One kind for all three,
 * because the answer to the person is the same sentence.
 */
export class PanelNotFoundError extends Error {
  constructor(panelId: string) {
    super(`panel ${panelId} is not on this dashboard`);
    this.name = 'PanelNotFoundError';
  }
}

/**
 * A Filter asked to hold an item, or a panel asked for a setting its kind does
 * not take. Nothing is filed onto a Filter, which gathers what is filed
 * elsewhere: what a panel is made of is settled when it is made
 * (`panelKindSchema`), and the kinds hold different things.
 *
 * **Refused here and not only hidden in the app**, because the app's scoping is
 * presentation rather than protection (architecture, "Security"). An item filed
 * onto a panel that does not draw items leaves the Inbox and is then on no
 * screen at all.
 */
export class PanelHoldsSomethingElseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PanelHoldsSomethingElseError';
  }
}

/**
 * Its own kind rather than the dashboard one, for the reason that one is not
 * the workspace one: the message is what a person reads, and it has to name the
 * thing that is actually in the way.
 */
export class PanelNameTakenError extends Error {
  constructor(name: string) {
    super(`a panel called ${name} is already on this dashboard`);
    this.name = 'PanelNameTakenError';
  }
}

/**
 * A panel asked to move to the dashboard it is already on ("Move a panel to
 * another dashboard, from its menu or by dragging it onto a tab", issue 439).
 *
 * A 400 rather than a 404 or a 409: both the panel and the dashboard are
 * exactly what the request says, and what is wrong is that moving there is
 * not a move at all. The picker never offers it and a drag onto the tab
 * already open is read as no drop, so a person only reaches this through a
 * stale client.
 */
export class PanelAlreadyOnDashboardError extends Error {
  constructor(panelName: string, dashboardName: string) {
    super(`${panelName} is already on ${dashboardName}`);
    this.name = 'PanelAlreadyOnDashboardError';
  }
}

/** A layout that is not this dashboard's - gone, or never this dashboard's to begin with. */
export class LayoutNotFoundError extends Error {
  constructor(layoutId: string) {
    super(`layout ${layoutId} is not on this dashboard`);
    this.name = 'LayoutNotFoundError';
  }
}

/**
 * An Item asked to go inside one it already holds, however deep ("Brainstorming:
 * an Item can't hold other Items", issue 1825). A 400: every Item named is
 * there, and what is asked is a thing an Item cannot be, its own ancestor.
 */
export class ItemInsideItselfError extends Error {
  constructor(childTitle: string, parentTitle: string) {
    super(`${parentTitle} is already inside ${childTitle}, so ${childTitle} can't go inside it`);
    this.name = 'ItemInsideItselfError';
  }
}

/**
 * An Item from a source asked to be merged ("Brainstorming: related loose notes
 * can't be brought together", issue 1826). A 400: it is there, and a Merge would
 * dismiss it here while its source still holds it open, which finishing it at
 * the source is what ends.
 */
export class MergeRefusedError extends Error {
  constructor(label: string, source: string) {
    super(`Can't merge ${label}: it finishes at its source, ${source}, so it can't be replaced by another Item`);
    this.name = 'MergeRefusedError';
  }
}

/**
 * A Split of words that are not the ones the dialog was drawn from, or naming a
 * block the Item does not have ("Brainstorming: a note holding several ideas
 * can't be taken apart", issue 1828). A 400: the Item is there, and what the
 * blocks named mean has changed since the dialog read them.
 */
export class SplitRefusedError extends Error {
  constructor(label: string) {
    super(`Can't split ${label}: it changed since Split was opened. Open Split again.`);
    this.name = 'SplitRefusedError';
  }
}

/**
 * An order that is not this panel's arrangement - it leaves out an item the
 * panel holds, or names one that is not on it. A conflict rather than a shape
 * problem: the request is well formed and every id in it is real, and what has
 * collided is a list against a panel that has moved on.
 */
export class PanelOrderStaleError extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'PanelOrderStaleError';
  }
}

/**
 * The dashboard a panel change is about, or the refusal that ends it.
 *
 * Both steps are here rather than repeated in each handler, and both are
 * load-bearing. The workspace is checked first because it is what the envelope
 * names and the answer for an unknown one is about the workspace; the dashboard
 * is then looked up *inside* that workspace, so a request naming a real
 * dashboard of a different workspace is a 404 rather than a change applied
 * somewhere the caller was not looking.
 */
function dashboardTheChangeIsAbout(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  dashboardId: string,
) {
  if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
  const dashboard = getDashboard(db, tenantId, workspaceId, dashboardId);
  if (!dashboard) throw new DashboardNotFoundError(dashboardId);
  return dashboard;
}

/**
 * Refuses a panel nothing is filed onto where an item is being filed - a
 * Filter, which gathers what is filed elsewhere.
 *
 * One function rather than the check written twice, because filing an item and
 * adding it to one more panel are the same act with different answers about
 * where it was before ("Ask whether to move an item to a panel or add it to
 * one", issue 142) - so they cannot be allowed to come to disagree about what
 * a panel will take.
 *
 * Takes the null a move to the Inbox carries, so the caller need not ask twice.
 *
 * The kind is compared only inside the contract's predicates, against literals
 * checked as `PanelKind`: a mistyped one compared here would compile, never
 * refuse, and quietly reopen the hole this exists to close.
 */
function refuseAPanelNothingIsFiledOn(panel: { name: string; kind: StoredPanelKind } | null) {
  const why = panel && whyNothingIsFiledOn(panel);
  if (why) throw new PanelHoldsSomethingElseError(why);
}

/**
 * Refuses a panel that is not a Filter where its conditions are being set
 * ("Add a Filter panel that shows every filed item due in a window", issue 463).
 *
 * The mirror of the guard above: what a panel is made of is settled when it is
 * made, so a command about one kind reaching another is a stale client rather
 * than a state to accept quietly.
 */
function refuseUnlessAFilter(panel: { name: string; kind: StoredPanelKind }) {
  if (!panelGathers(panel)) {
    throw new PanelHoldsSomethingElseError(`${panel.name} is not a filter`);
  }
}

/**
 * Refuses Manual for a Filter ("Choose how a Filter's rows are sorted", issue
 * 527): a Filter's rows are gathered rather than filed, so it has no order of
 * its own to go back to. Of the same family, for the same reason.
 */
function refuseUnlessSortable(
  panel: { name: string; kind: StoredPanelKind },
  sort: readonly unknown[] | null,
) {
  if (panelTakesItems(panel)) return;
  if (!panelGathers(panel)) {
    throw new PanelHoldsSomethingElseError(`${panel.name} has no rows to sort`);
  }
  if (sort === null) {
    throw new PanelHoldsSomethingElseError(`${panel.name} is a filter, which is never Manual`);
  }
}

/**
 * The panel a change names, checked all the way up: it is live, its dashboard
 * is live, and that dashboard is in the workspace the envelope names. A panel
 * is addressed by its own id alone, so without the last step a change could
 * reach across the account into a workspace the caller never opened.
 */
export function panelTheChangeIsAbout(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  panelId: string,
) {
  if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
  const panel = getPanel(db, tenantId, panelId);
  if (!panel) throw new PanelNotFoundError(panelId);
  if (!getDashboard(db, tenantId, workspaceId, panel.dashboardId)) {
    throw new PanelNotFoundError(panelId);
  }
  return panel;
}

/**
 * The Panel a routing proposal names, checked exactly as strictly as a
 * person's own filing is - the Workspace live, the Panel live, its dashboard
 * live and in that Workspace, and a Panel of items rather than a Filter -
 * except that failing any of it answers `null` rather than throwing, and that
 * a Panel flagged Never propose fails it too, though a person may still file
 * there.
 *
 * **Never trust a panel id back** ("Propose where a captured note belongs,
 * without filing it there", issue 298): the model chooses among the ids it
 * was given, and this is where what came back is checked against what is
 * actually still true, freshly, rather than against the list the prompt was
 * built from - which is what catches a Panel deleted in the moment between
 * asking and this write. Failing it is not a user's mistake to refuse, it is
 * a discarded proposal, exactly as an answer that will not parse is.
 *
 * **The Workspace check matters here in a way it would not for a person's own
 * filing.** `delete_workspace` tombstones the Workspace alone and leaves its
 * Dashboards and Panels exactly as they were - "the items stay exactly where
 * they are" - so a Panel of a deleted Workspace still passes every other
 * check in this function. A person can never reach it, because nothing
 * offers a Workspace that has gone; the Item behind this proposal can, since
 * `item.workspaceId` is read from a row that predates the deletion.
 */
function liveDestinationPanel(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  panelId: string,
): { id: string; kind: StoredPanelKind } | null {
  if (!getWorkspace(db, tenantId, workspaceId)) return null;
  const panel = getPanel(db, tenantId, panelId);
  // A panel flagged Never propose is checked here, freshly, for the reason
  // a deleted one is: it may have been flagged since the prompt was built.
  if (!panel || !panelTakesItems(panel) || panel.neverPropose) return null;
  if (!getDashboard(db, tenantId, workspaceId, panel.dashboardId)) return null;
  return panel;
}

/**
 * The suggestions of a list that could be done now, in their order ("Inbox
 * filing suggestions: a waiting note only ever gets one Panel proposed", issue
 * 2037): a Panel that is live, takes Items and is not set to Never propose
 * (`liveDestinationPanel`), an Item that is open and in the note's Workspace, a parent that has a decided Workspace, a merge only where neither the note nor the target is from a source,
 * that is neither the note nor inside it, and for a merge one that did not come
 * from a source. **Checked freshly, here**, never against the list the prompt
 * was built from, which is what catches a Panel deleted or an Item finished in
 * the moment between asking and this write. A category stays only on a Panel
 * that shows categories.
 */
function suggestionsThatCouldBeDone(
  db: AccountDb,
  tenantId: string,
  note: Item,
  suggestions: readonly FilingSuggestion[],
): FilingSuggestion[] {
  const kept: FilingSuggestion[] = [];
  for (const suggestion of suggestions) {
    if (suggestion.kind === 'panel') {
      if (!liveDestinationPanel(db, tenantId, note.workspaceId, suggestion.panelId)) continue;
      const panel = getPanel(db, tenantId, suggestion.panelId);
      kept.push(panel && showsCategories(panel) ? suggestion : { ...suggestion, category: null });
      continue;
    }
    const target = getItem(db, tenantId, suggestion.itemId);
    if (!target || !couldStillBeActedOn(target) || target.workspaceId !== note.workspaceId || target.id === note.id) continue;
    if (ancestorsAmong(db, tenantId, target.id, [note.id]).length > 0) continue;
    // Merge refuses an original from a source, whichever of the two it is, and a parent must have a decided Workspace (`add_children`, `put_inside`).
    if (suggestion.kind === 'merge' && itemFromASource([note, target])) continue;
    if (suggestion.kind === 'parent' && !target.workspaceDecided) continue;
    kept.push(suggestion);
  }
  return kept;
}

/**
 * Logs this change against the account rather than against one workspace, so
 * the stream tells *every* workspace its snapshot is stale (events.ts derives
 * invalidations from this column, and useServerEvents reads the sentinel).
 *
 * **Every change to an item that belongs to no workspace needs it**, because an
 * item that belongs to none is drawn in every workspace's Inbox ("Capture
 * something before you know which workspace it belongs to", issue 165) - so
 * finishing with one, dismissing one, or settling one changes what a tab open
 * on some other workspace should be showing. Logging it against the workspace
 * the envelope happens to name leaves that tab drawing the item until something
 * unrelated makes it read again.
 */
function everyWorkspaceSees(commandRow: { workspaceId: string }): void {
  commandRow.workspaceId = ACCOUNT_WIDE;
}

/**
 * Inside one of this store's transactions - what `db.transaction` hands its
 * callback, which is not the database itself.
 */
type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];

/**
 * Every layout of a dashboard, with a fresh placement for one panel appended
 * to each - a row of its own, under everything already there.
 *
 * Read before the transaction that writes it (`add_panel`,
 * `move_panel_to_dashboard`), because the caller's own copy of the
 * dashboard's layouts can be stale - the same reason a new workspace's colour
 * is picked here rather than sent.
 */
function appendedAcrossLayouts(
  db: AccountDb,
  tenantId: string,
  dashboardId: string,
  panelId: string,
) {
  return listLayoutIds(db, tenantId, dashboardId).map((layoutId) =>
    appendedPlacement(tenantId, layoutId, panelId, listLayoutRows(db, tenantId, layoutId)),
  );
}

/** Writes what `appendedAcrossLayouts` computed: the row first, since the placement points at it. */
function insertAppended(
  tx: InATransaction,
  appended: ReturnType<typeof appendedAcrossLayouts>,
): void {
  for (const { row, placement } of appended) {
    tx.insert(layoutRows)
      .values(row)
      .onConflictDoNothing({ target: [layoutRows.layoutId, layoutRows.rowIndex] })
      .run();
    tx.insert(panelPlacements)
      .values(placement)
      .onConflictDoNothing({ target: [panelPlacements.layoutId, panelPlacements.panelId] })
      .run();
  }
}

/**
 * Takes a panel out of every layout of the dashboard it is on: its placement
 * in each, and any row that placement leaves holding nothing.
 *
 * Shared by `delete_panel`, which tombstones the panel once this has run, and
 * `move_panel_to_dashboard`, which gives it a new dashboard instead - both
 * leave the same hole in the dashboard being left.
 */
function removedFromItsLayouts(
  tx: InATransaction,
  tenantId: string,
  dashboardId: string,
  panelId: string,
): void {
  // Out of every layout of the dashboard, in one statement: a layout is a
  // list of where the panels are, and one naming a panel nobody can see
  // would be a hole no gesture could fill. Deleted rather than
  // tombstoned, like the layouts they belong to - the reason is on
  // `panelPlacements` in schema.ts.
  tx.delete(panelPlacements)
    .where(and(eq(panelPlacements.tenantId, tenantId), eq(panelPlacements.panelId, panelId)))
    .run();
  // And any row that was holding only this panel, in the same statement
  // and the same transaction: a row is the panels across it, so one with
  // none left is not an emptier arrangement but a line nothing draws.
  // The screen drops such a row anyway (repo.ts, `rowsOf`), because a
  // browser can be holding a copy from before this delete - but a state
  // the store can be left in is a state somebody has to explain later,
  // and this one need not exist at all.
  //
  // Bounded to this dashboard's layouts, which are the only ones this
  // delete touched. Emptied by tenant it would be a sweep: deleting a
  // panel on one dashboard would quietly rewrite the arrangements of
  // every other, and whatever it found to remove there would be somebody
  // else's problem to explain.
  //
  // A join rather than the ids read out and bound in: a dashboard's
  // layouts are uncapped, and an `IN` list as long as them is a statement
  // whose parameter count grows with the data - past a hundred of them
  // every delete on that dashboard would throw, for good (architecture,
  // "No statement's parameter count grows with the data", which names a
  // workspace that stopped painting at a hundred layouts as one of the
  // instances it was written for).
  tx.delete(layoutRows)
    .where(
      and(
        eq(layoutRows.tenantId, tenantId),
        // A Section holds no panels and stays with nothing under it.
        isNull(layoutRows.title),
        // Both halves carry `tenant_id` like every other query here does
        // (architecture, "One store per account, and `tenant_id` stays").
        // A store holds one account, so nothing else could match today -
        // which is the reason to write it rather than to leave it out:
        // the column is only ever a lock if it is always turned.
        exists(
          tx
            .select({ one: sql`1` })
            .from(layouts)
            .where(
              and(
                eq(layouts.tenantId, tenantId),
                eq(layouts.id, layoutRows.layoutId),
                eq(layouts.dashboardId, dashboardId),
              ),
            ),
        ),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(panelPlacements)
            .where(
              and(
                eq(panelPlacements.tenantId, tenantId),
                eq(panelPlacements.layoutId, layoutRows.layoutId),
                eq(panelPlacements.rowIndex, layoutRows.rowIndex),
              ),
            ),
        ),
      ),
    )
    .run();
}

/** Every Item filed on the Panels `where` picks, each once: what deleting them may leave in the Inbox. */
function itemsFiledOn(db: AccountDb, tenantId: string, where: SQL | undefined): string[] {
  return db
    .selectDistinct({ itemId: panelItems.itemId })
    .from(panelItems)
    .where(and(eq(panelItems.tenantId, tenantId), where))
    .all()
    .map((row) => row.itemId);
}

/**
 * Writes an Item's row as it now stands, and counts again what every Item
 * holding it keeps (`recountHoldersOf`), since a write may have finished,
 * reopened, dismissed or restored it (issue 1824).
 */

function storeItem(tx: InATransaction, tenantId: string, item: Item): void {
  tx.update(items)
    .set(asStored(item))
    .where(and(eq(items.tenantId, tenantId), eq(items.id, item.id)))
    .run();
  recountHoldersOf(tx, tenantId, item.id);
}

/**
 * What closing or reopening an Item does to the Item that follows it
 * ("Recurring items: there is no way to make an Item repeat from the Item
 * itself", issue 2234), read before anything is written and applied by
 * `writeFollowing` in the transaction of the change itself - so the finish and
 * the next Item are both written or neither is.
 *
 * - **Closed** (finished or dismissed, from open): a repeating Item gets its next
 *   Item at once, filed at the top of the Panels it is on that follow one stage
 *   list, and inside the same parents. Where that Item is
 *   already there - the finish sent twice, two tabs, or finishing again after a
 *   reopening took it away - nothing is made: one the reopening dismissed comes
 *   back as it was, and one finished since, dismissed by a person or merged away is
 *   left alone.
 * - **Reopened** (open again, from closed): the next Item is taken away as a
 *   dismissal, changed or not, so nothing is erased and finishing again brings
 *   it back. One already finished is left alone.
 *
 * Merging an Item into another is no closing of this kind: it makes nothing.
 */
type Following =
  | { kind: 'makes'; item: Item; panels: { panelId: string; rows: FilingRow[] }[]; parents: string[]; skipped: string[] }
  | { kind: 'brings back'; item: Item; dismissedAt: string; held: string[] }
  | { kind: 'takes away'; item: Item; held: string[] };

function followingOf(db: AccountDb, tenantId: string, was: Item, now: Item, at: string): Following | null {
  const closes = !isClosed(was) && isClosed(now);
  const reopens = isClosed(was) && !isClosed(now);
  if (!closes && !reopens) return null;
  const next = getItem(db, tenantId, followingId(now.id));
  if (reopens) {
    if (next === null || isClosed(next)) return null;
    return { kind: 'takes away', held: [next.id, ...itemChildrenHeldBy(db, tenantId, [next.id])], item: { ...next, deletedAt: at, updatedAt: at > next.updatedAt ? at : next.updatedAt } };
  }
  // A schedule stopped since makes and brings back nothing.
  if (now.repeatFrequency == null) return null;
  if (next !== null) {
    // Only one the reopening dismissed comes back: the dismissal is stamped with the reopening's own moment, and that change is in the log on this
    // Item. One a person dismissed or merged away carries another stamp, so it stays as it is.
    const dismissedByAReopening =
      next.deletedAt !== null &&
      next.completedAt === null &&
      db.all<{ found: number }>(
        sql`SELECT 1 AS found FROM commands WHERE tenant_id = ${tenantId} AND issued_at = ${next.deletedAt} AND json_extract(payload, '$.itemId') = ${now.id} LIMIT 1`,
      ).length > 0;
    return dismissedByAReopening
      ? { kind: 'brings back', dismissedAt: next.deletedAt!, held: [next.id, ...itemChildrenHeldBy(db, tenantId, [next.id])], item: { ...next, deletedAt: null, updatedAt: at > next.updatedAt ? at : next.updatedAt } }
      : null;
  }
  const made = nextItemAfter(now, { at });
  if (made === null) return null;
  const named = livePanelIdsOf(db, tenantId, now.id).flatMap((panelId) => {
    const panel = panelNamedFor(db, tenantId, now.workspaceId, panelId);
    return panel && panelTakesItems(panel) ? [panel] : [];
  });
  // One flow per Item: saved filings from before it may name two stage lists, so the first files and the rest are said, as a recurring item's copy does.
  const { kept, skipped } = panelsAnAutomaticFilingKeeps(named);
  const panels = kept.map((panel) => {
    // At the top, as a recurring item's copy is: the Panel's whole order with the new Item first.
    const order = [made.id, ...panel.held.map((filing) => filing.itemId)];
    return { panelId: panel.id, rows: filingRows(tenantId, { itemId: made.id, panelId: panel.id, order, issuedAt: at }, panel.held, null) };
  });
  // Inside a parent, the next one goes inside it too: a child has no Panel row to follow.
  return { kind: 'makes', item: made, panels, parents: itemParentsHolding(db, tenantId, [now.id]), skipped: skipped.map((panel) => panel.name) };
}

/** Applies `followingOf`'s answer inside the transaction of the change that asked. */
function writeFollowing(tx: InATransaction, tenantId: string, following: Following | null, at: string): void {
  if (following === null) return;
  if (following.kind === 'makes') {
    tx.insert(items).values({ ...asStored(following.item), status: DEAD_STATUS_VALUE }).run();
    writePanelOrders(tx, tenantId, following.panels);
    for (const parentId of following.parents) putInside(tx, tenantId, parentId, [following.item.id], at);
    return;
  }
  storeItem(tx, tenantId, following.item);
  if (following.kind === 'takes away') {
    // As any dismissal ends the Item's run and takes its whiteboard cards off, so none is left on a dismissed Item.
    endTheOpenRun(tx, tenantId, following.item.id, at);
    keepNoCardInTheInbox(tx, tenantId, following.held, true, at);
  } else {
    putBack(tx, tenantId, { itemIds: following.held, stampedAt: following.dismissedAt });
  }
}

/** Writes where an item belongs, once somebody has said ("An item gets its workspace…"). */
function settleWorkspace(
  tx: InATransaction,
  tenantId: string,
  itemId: string,
  decided: { workspaceId: string; updatedAt: string },
): void {
  tx.update(items)
    .set({ workspaceId: decided.workspaceId, workspaceDecided: true, updatedAt: decided.updatedAt })
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
    .run();
}

/**
 * Everything the domain needs to decide a filing, read before it decides: the
 * store is asked, the domain answers (`decideMoveToPanel`, `decideAddToPanel`).
 * `named` is the Panels a move takes the Item off; `bySource`, a filing a
 * source made on its own.
 */
function filingFactsFor(
  db: AccountDb,
  tenantId: string,
  cmd: { workspaceId: string; itemId: string; panelId: string | null },
  named: readonly string[],
  bySource = false,
): FilingFacts {
  const item = getItem(db, tenantId, cmd.itemId);
  const found = cmd.panelId ? getPanel(db, tenantId, cmd.panelId) : null;
  // A Panel is the Workspace's only where its dashboard is.
  const panel = found && getDashboard(db, tenantId, cmd.workspaceId, found.dashboardId) ? found : null;
  return {
    item,
    workspaceExists: !!getWorkspace(db, tenantId, cmd.workspaceId),
    panel: panel ? { id: panel.id, name: panel.name, kind: panel.kind, stageListId: panel.stageListId ?? null } : null,
    held: panel ? listFilingsOnPanel(db, tenantId, panel.id) : [],
    bySource,
    // As of the store's clock now, as the Workspace's read is made: an order
    // built on any read since names at least what this leaves required.
    heldOutOfTheRead: panel ? listFilingsOnPanelOutOfTheRead(db, tenantId, panel.id, finishedKeptAfter(new Date())) : [],
    // Inside an Item counts as filed too: only a note still in the Inbox files for the first time.
    alreadyFiled: isItemFiled(db, tenantId, cmd.itemId) || !isInTheInbox(db, tenantId, cmd.itemId),
    neverProposedPanelIds: [
      ...new Set((item?.filingSuggestions ?? []).flatMap((one) => (one.kind === 'panel' ? [one.panelId] : []))),
    ].filter((id) => !!getPanel(db, tenantId, id)?.neverPropose),
    sources: named.map((id) => {
      const from = getPanel(db, tenantId, id);
      return {
        id,
        exists: !!from,
        ofTheWorkspace: !!from && !!getDashboard(db, tenantId, cmd.workspaceId, from.dashboardId),
      };
    }),
  };
}

/**
 * A Panel's whole order with `itemId` on top and every other filing below it as
 * the Panel holds them now, except the rows an order may leave out (an Item
 * finished more than a day ago, which keeps its place: `heldOutOfTheRead`). Built
 * from the Panel's rows as they are at the moment of writing, which is what
 * makes a connected app's filing never stale ("MCP changes and deletes: name
 * Panels in update_item and create_item", issue 1812); Capture's *File on* puts
 * an Item at the top the same way (`decideCaptureFiling`).
 */
export function orderWithItemOnTop(db: AccountDb, tenantId: string, panelId: string, itemId: string): string[] {
  const leftOut = new Set(
    listFilingsOnPanelOutOfTheRead(db, tenantId, panelId, finishedKeptAfter(new Date())).map((row) => row.itemId),
  );
  const below = listFilingsOnPanel(db, tenantId, panelId)
    .map((filing) => filing.itemId)
    .filter((id) => id !== itemId && !leftOut.has(id));
  return [itemId, ...below];
}

/** A filing the domain accepted as it is, or the error its refusal is. */
function refusedOrFiling(decision: FilingRefusal | FilingDecided): FilingDecided {
  switch (decision.refusal) {
    case null:
      return decision;
    case 'item-not-found':
      throw new ItemNotFoundError(decision.id);
    case 'workspace-not-found':
      throw new WorkspaceNotFoundError(decision.id);
    case 'panel-not-found':
      throw new PanelNotFoundError(decision.id);
    case 'panel-holds-something-else':
      throw new PanelHoldsSomethingElseError(decision.why);
    case 'order-stale':
      throw new PanelOrderStaleError(decision.why);
  }
}

/** Writes what a filing decided, inside the transaction of the change that made it. */
function writeFiling(
  tx: InATransaction,
  tenantId: string,
  itemId: string,
  decided: FilingDecided,
): void {
  if (decided.workspaceSettled) settleWorkspace(tx, tenantId, itemId, decided.workspaceSettled);
  // Off the Panels it is moved from first, which is what makes this a move
  // rather than an add: the item's own rows there go, and the target panel's
  // arrangement is then written whole.
  if (decided.takesItOffPanels) {
    tx.delete(panelItems)
      .where(
        and(
          eq(panelItems.tenantId, tenantId),
          eq(panelItems.itemId, itemId),
          decided.fromPanelIds ? inArray(panelItems.panelId, decided.fromPanelIds) : undefined,
        ),
      )
      .run();
  }
  if (decided.panelId) {
    // Replaced whole rather than merged: an order is the answer to "where do
    // these items go now", so a row not in it must not survive - except the rows
    // of Items finished more than a day ago, which `rows` carries as they were.
    tx.delete(panelItems)
      .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, decided.panelId)))
      .run();
    for (const batch of inBatchesOf(decided.rows, FILING_VALUES_PER_ROW)) {
      tx.insert(panelItems).values(batch).run();
    }
  }
  if (!decided.panelId || !decided.decision) return;
  tx.insert(filingDecisions).values(decided.decision).onConflictDoNothing().run();
  // The proposal is spent the moment it is read into that entry - cleared here
  // so an Item that returns to the Inbox and is filed again cannot have its
  // original proposal misattributed to a decision it was never shown for.
  tx.update(items)
    .set({ proposedPanelId: null, proposedPanelReason: null, proposedPanelFit: null, filingSuggestions: null })
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
    .run();
}

/**
 * A Panel a captured note named, as it stands now: null where it has gone, or
 * where it, its Dashboard or the Workspace is not live in the Workspace the
 * Item is in. Never propose is not read: the note chose it (issue 1116).
 */
function panelNamedFor(db: AccountDb, tenantId: string, workspaceId: string, panelId: string): NamedPanel | null {
  if (!getWorkspace(db, tenantId, workspaceId)) return null;
  const panel = getPanel(db, tenantId, panelId);
  if (!panel || !getDashboard(db, tenantId, workspaceId, panel.dashboardId)) return null;
  return { id: panel.id, name: panel.name, kind: panel.kind, stageListId: panel.stageListId ?? null, held: listFilingsOnPanel(db, tenantId, panel.id) };
}

/**
 * Writes a captured note's filing on the Panels it named, inside the
 * transaction of the change that settles it: each Panel's order whole, the one
 * decision, and the proposal withdrawn - as `writeFiling` does for a person's.
 */
function writeFilingWhereSaid(tx: InATransaction, tenantId: string, itemId: string, filed: FiledWhereSaid): void {
  writePanelOrders(tx, tenantId, filed.panels);
  tx.insert(filingDecisions).values(filed.decision).onConflictDoNothing().run();
  tx.update(items)
    .set({ proposedPanelId: null, proposedPanelReason: null, proposedPanelFit: null, filingSuggestions: null })
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
    .run();
}

/**
 * The notes among these Items a first filing is being made for: in the Inbox now
 * and still open ("Inbox filing suggestions: Cockpit learns only from Panel
 * filings", issue 2038). Read before the filing is written, as a Panel filing's
 * `alreadyFiled` is, so what a second tab files finds the first's already
 * gone from the Inbox.
 */
function notesInTheInbox(db: AccountDb, tenantId: string, candidates: readonly Item[], insideParentId?: string): Item[] {
  return candidates.filter(
    (one) =>
      one.deletedAt === null &&
      one.completedAt === null &&
      // One already inside the parent is reordered, not filed: a finished parent leaves it in the Inbox.
      (insideParentId === undefined || !isInside(db, tenantId, insideParentId, one.id)) &&
      isInTheInbox(db, tenantId, one.id),
  );
}

/**
 * The note as its suggestions were shown: a Panel flagged Never propose had no
 * chip drawn, so it is not what the person overrode, as for a Panel filing.
 */
function withoutNeverProposed(tx: InATransaction, tenantId: string, note: Item): Item {
  const named = [...(note.filingSuggestions ?? []).flatMap((one) => (one.kind === 'panel' ? [one.panelId] : [])), ...(note.proposedPanelId ? [note.proposedPanelId] : [])];
  if (named.length === 0) return note;
  const hidden = new Set(
    tx
      .select({ id: panels.id })
      .from(panels)
      .where(and(eq(panels.tenantId, tenantId), inArray(panels.id, [...new Set(named)]), eq(panels.neverPropose, true)))
      .all()
      .map((row) => row.id),
  );
  if (hidden.size === 0) return note;
  const proposedHidden = note.proposedPanelId !== null && hidden.has(note.proposedPanelId);
  return {
    ...note,
    filingSuggestions: note.filingSuggestions?.filter((one) => !(one.kind === 'panel' && hidden.has(one.panelId))) ?? null,
    ...(proposedHidden ? { proposedPanelId: null, proposedPanelReason: null, proposedPanelFit: null } : {}),
  };
}

/**
 * Records what was chosen for each of these notes, as a first filing inside or
 * into `chosenItemId`, and withdraws their suggestions in the same transaction
 * - spent the moment they are read into the record, as a Panel filing's are.
 */
function recordFilingChoices(
  tx: InATransaction,
  tenantId: string,
  kind: 'parent' | 'merge',
  notes: readonly Item[],
  cmd: { commandId: string; workspaceId: string; issuedAt: string; how?: FiledHow | undefined },
  chosenItemId: string,
): void {
  for (const note of notes) {
    tx.insert(filingDecisions).values(itemChoiceFor(kind, withoutNeverProposed(tx, tenantId, note), cmd, chosenItemId, notes.length > 1, cmd.how ?? null)).onConflictDoNothing().run();
    tx.update(items)
      .set({ proposedPanelId: null, proposedPanelReason: null, proposedPanelFit: null, filingSuggestions: null })
      .where(and(eq(items.tenantId, tenantId), eq(items.id, note.id)))
      .run();
  }
}

/** Each Panel's order written whole: its filings taken out, and the order it is left with put in. */
function writePanelOrders(tx: InATransaction, tenantId: string, panels: readonly { panelId: string; rows: FilingRow[] }[]): void {
  for (const panel of panels) {
    tx.delete(panelItems)
      .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, panel.panelId)))
      .run();
    for (const batch of inBatchesOf(panel.rows, FILING_VALUES_PER_ROW)) {
      tx.insert(panelItems).values(batch).run();
    }
  }
}

/** What a series' day comes to, read from the store before anything is written (`bring_back_occurrence`). */
type OccurrenceBrought =
  /** Stopped, or its Next on moved, since the alarm read it. */
  | { kind: 'not due' }
  /** A series holding nothing to copy, or whose Workspace is gone: it stops rather than write an Item. */
  | { kind: 'stops'; because: string; workspaceId: string | null }
  /**
   * The previous occurrence still open, or this day's Item already written:
   * Next on moves on, and nothing is added.
   */
  | { kind: 'passes over'; nextOn: string; anchorOn: string; workspaceId: string | null }
  | {
      kind: 'writes';
      nextOn: string;
      anchorOn: string;
      /** Where it is told: null for every Workspace. */
      workspaceId: string | null;
      item: Item;
      panels: { panelId: string; rows: FilingRow[] }[];
      /** The Panels it was not filed on, as they follow another stage list than the first one named. */
      skipped: string[];
    };

/**
 * Reads what a series' day comes to ("Make each copy of a recurring item from
 * its own series", issue 1448), for `bring_back_occurrence` to write in one
 * transaction.
 *
 * **A copy is made from the series, never from an earlier copy**: its title,
 * description, priority and Workspace, **at the top of each of its Panels
 * still live in that Workspace, or in the Inbox where none is**, and no files.
 * **Never more than one open**: the latest copy still To do, In progress or
 * Waiting for reply means nothing is added; finished with or dismissed, it counts as handled.
 * Either way Next on moves to the first day the series comes round after today
 * on its own calendar, so a store asleep for a week brings back one
 * occurrence, not seven, and none on a day already passed. **A day whose Item
 * is already written is passed over** - its Next on put back on it after it
 * came round - so it is never written twice. The day it is counted from is
 * kept as it was read (`countedFrom`), so a series set before it was stored
 * counts from the same day ever after.
 */
function decideOccurrence(db: AccountDb, tenantId: string, cmd: CommandPayload<'bring_back_occurrence'>): OccurrenceBrought {
  const own = getSeries(db, tenantId, cmd.seriesId);
  if (!own || own.stoppedAt !== null || own.nextOn !== cmd.day) return { kind: 'not due' };
  if (occurrenceDueAt(own) > Date.parse(cmd.issuedAt)) return { kind: 'not due' };
  const today = captureDay(cmd.issuedAt, own.timeZone);
  const { workspaceId, title } = own;
  const previous = latestOccurrence(db, tenantId, own.id);
  // Told to the series' Workspace, where its copies land, unless the latest is
  // drawn elsewhere too - filed in another, or in every Inbox - when every one is.
  const toldIn =
    previous === null || (previous.workspaceDecided && previous.workspaceId === workspaceId) ? workspaceId : null;
  if (today === null) return { kind: 'stops', because: 'its time zone cannot be read', workspaceId: toldIn };
  // Only a series an older release set after the store changed over holds nothing.
  if (title === null || workspaceId === null) {
    return { kind: 'stops', because: 'it holds nothing to copy', workspaceId: toldIn };
  }
  if (!getWorkspace(db, tenantId, workspaceId)) return { kind: 'stops', because: 'its Workspace is gone', workspaceId: toldIn };
  const anchorOn = countedFrom(own);
  const nextOn = firstDayAfter(anchorOn, own.frequency, today.date);
  // A latest copy left in a Workspace deleted since can no longer be finished, so it counts as handled.
  const previousOpen =
    previous !== null &&
    couldStillBeActedOn(previous) &&
    (!previous.workspaceDecided || previous.workspaceId === workspaceId || getWorkspace(db, tenantId, previous.workspaceId) !== null);
  if (getItem(db, tenantId, cmd.itemId) || previousOpen) {
    return { kind: 'passes over', nextOn, anchorOn, workspaceId: toldIn };
  }

  const copied = occurrenceOf({ ...own, workspaceId, title }, previous, {
    itemId: cmd.itemId,
    at: cmd.issuedAt,
    today: today.date,
  });
  const named = masterPanelIdsOf(db, tenantId, own.id).flatMap((panelId) => {
    const panel = panelNamedFor(db, tenantId, workspaceId, panelId);
    return panel && panelTakesItems(panel) ? [panel] : [];
  });
  // Saved settings from before one flow per Item may name two lists: the first one named files, the rest are said (issue 1992).
  const { kept, skipped } = panelsAnAutomaticFilingKeeps(named);
  const panels = kept.map((panel) => {
    const order = [copied.id, ...panel.held.map((filing) => filing.itemId)];
    // The recurring item's own filing, not a person's: the copy's row is not counted as a Panel used.
    const rows = filingRows(tenantId, { itemId: copied.id, panelId: panel.id, order, issuedAt: cmd.issuedAt }, panel.held, null);
    return { panelId: panel.id, rows };
  });
  return { kind: 'writes', nextOn, anchorOn, workspaceId: toldIn, item: copied, panels, skipped: skipped.map((panel) => panel.name) };
}

/**
 * The Panels a recurring item is to file each copy on, as the modal asked for
 * them: each one live in the Workspace and taking Items, once, in the order
 * given ("Make, change and delete recurring items from the Recurring items
 * modal", issue 1449). Null where any is not, which refuses the whole write
 * rather than dropping the one the person chose.
 */
function recurringPanelsOf(db: AccountDb, tenantId: string, workspaceId: string, panelIds: readonly string[]): string[] | null {
  const once = [...new Set(panelIds)];
  for (const panelId of once) {
    // Only its kind and its Dashboard's Workspace matter: not the filings `panelNamedFor` loads.
    const panel = getPanel(db, tenantId, panelId);
    if (!panel || !getDashboard(db, tenantId, workspaceId, panel.dashboardId) || !panelTakesItems(panel)) return null;
  }
  return once;
}

/**
 * Where a change to a recurring item is told: its Workspace, or every one where
 * its latest copy is drawn outside it - the copy's ↻ is drawn from the series
 * wherever the copy is (as `decideOccurrence` tells a day passed over).
 */
function recurringItemSeenIn(db: AccountDb, tenantId: string, own: MasterRow | null, commandRow: { workspaceId: string }): void {
  const previous = own === null ? null : latestOccurrence(db, tenantId, own.id);
  if (previous !== null && !(previous.workspaceDecided && previous.workspaceId === own?.workspaceId)) everyWorkspaceSees(commandRow);
}

/**
 * The command as the log keeps it, which is the command itself for all but
 * one of them.
 *
 * **`connect_source_account` is logged without its sealed credential**
 * ("Connect a Microsoft Teams source account", issue 485). The log is an
 * audit trail that outlives what it refers to, and a credential left in it
 * would still be there after the row holding it was disconnected - which
 * would make disconnecting a lie, since deleting the credential outright is
 * the whole of what it promises. What the entry still says is that a Teams
 * account was connected, which account, and when.
 *
 * **`send_item_to_claude` is logged without its prompts** ("Learn from what you
 * sent to Claude", issue 1162): up to 100,000 characters twice, kept by the
 * send's own record in the shape a proposal learns from, and not worth a second
 * copy in an audit trail that is never read for them.
 */
function forTheLog<N extends CommandName>(name: N, payload: CommandPayload<N>): object {
  if (name === 'send_item_to_claude') {
    const { prompt: _sent, proposed: _proposed, ...rest } = payload as CommandPayload<'send_item_to_claude'>;
    return rest;
  }
  if (name !== 'connect_source_account') return payload;
  const { sealedCredential: _sealed, credentialNonce: _nonce, ...rest } =
    payload as CommandPayload<'connect_source_account'>;
  return rest;
}

/**
 * Ends the Item's open run, if it has one, in the transaction of the change
 * that ends it: Done, To do or Dismiss ("End an Item's agent run from its
 * Status", issue 833). Whatever the run's state - starting, working, waiting
 * on you or refused - and nothing where there is none.
 */
function endTheOpenRun(tx: InATransaction, tenantId: string, itemId: string, at: string): void {
  tx.update(agentRuns)
    .set({ endedAt: at })
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.itemId, itemId), isNull(agentRuns.endedAt)))
    .run();
}

/**
 * The Item as a conversation's message by `by` leaves it (`applyConversationTurn`),
 * due by the turn's date - or null on a finished or dismissed Item.
 */
function turnApplied(
  db: AccountDb,
  tenantId: string,
  item: Item,
  by: ConversationTurnBy,
  issuedAt: string,
  othersOnIt: boolean | undefined,
): Item | null {
  if (item.completedAt !== null || item.deletedAt !== null) return null;
  // Your message on a conversation nobody else is on is a note (issue 1760).
  const counted = turnCountsAs(by, othersOnIt);
  const delays = { followUpDays: getFollowUpDays(db, tenantId), replyDays: getReplyDays(db, tenantId) };
  const dueDate = turnDueDate(counted, issuedAt, recentCapturedTimeZones(db, tenantId), delays);
  return applyConversationTurn(item, { by: counted, recordedAt: issuedAt }, dueDate);
}

/**
 * Writes what a conversation's message did to its Item, in the caller's
 * transaction: the Item, its date recorded as the connection's on its link -
 * the date is the source's, as a reopen's fresh one is (`givenAFreshDate`), so a
 * later reopen moves it on and a reading may still replace it - and, on their
 * message, the end of an open run, as To do ends one.
 */
function writeTurnStatus(tx: InATransaction, tenantId: string, updated: Item, by: ConversationTurnBy, at: string): void {
  storeItem(tx, tenantId, updated);
  tx.update(pulledLinks)
    .set({ givenDueDate: updated.dueDate })
    .where(and(eq(pulledLinks.tenantId, tenantId), eq(pulledLinks.itemId, updated.id)))
    .run();
  if (by === 'them') endTheOpenRun(tx, tenantId, updated.id, at);
}

/**
 * The row an Item holds for a conversation it follows, made or, where it holds one already, brought to where the source says
 * the conversation stands (`follow_conversation`, `follow_email`). Inside the caller's transaction.
 */
function writeFollowRow(
  tx: InATransaction,
  tenantId: string,
  at: { itemId: string; connectorId: string; externalAccountKey: string; conversationId: string },
  standing: {
    link: string;
    lastBy: ConversationTurnBy;
    lastFrom: string | null;
    lastAt: string;
    lastExcerpt: string;
    messageCount: number;
    startedAt: string;
    withWhom: string | null;
    stoppedAt: null;
  },
): void {
  tx.insert(itemConversations)
    .values({ tenantId, ...at, ...standing })
    .onConflictDoUpdate({
      target: [itemConversations.itemId, itemConversations.connectorId, itemConversations.externalAccountKey, itemConversations.conversationId],
      set: standing,
    })
    .run();
}

/**
 * Adds the addresses a conversation change reported to the Item, in the caller's transaction ("Inbox filing suggestions: a
 * Gmail email's addresses are dropped when it is brought in…", issue 2168): each it does not hold yet and is not yours, up to
 * `ITEM_ADDRESSES_MOST`, and none taken away (`addressesGained`). Nothing is written where nothing is new. The Item's
 * `updated_at` stays, since nothing the person sees changed, and no tab reads the column.
 */
export function gainAddresses(tx: Pick<AccountDb, 'select' | 'update'>, tenantId: string, itemId: string, reported: readonly string[] | undefined): void {
  if (!reported || reported.length === 0) return;
  const where = and(eq(items.tenantId, tenantId), eq(items.id, itemId));
  const held = tx.select({ addresses: items.addresses }).from(items).where(where).get();
  if (!held) return;
  // Yours are never kept: the addresses the tenant's connections are signed in as, and their aliases (issue 2169).
  const yours = addressesOfYours(tx, tenantId);
  const gained = addressesGained(held.addresses, reported.filter((address) => !yours.has(address)));
  if (gained !== null) tx.update(items).set({ addresses: gained }).where(where).run();
}

/** An email an Item follows, as `follow_email` says it and a capture carrying one does ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075). */
type EmailFollowed = {
  itemId: string;
  workspaceId: string;
  sourceAccountId: string;
  conversationId: string;
  link: string;
  byYou: boolean;
  person: string | null;
  at: string;
  excerpt: string;
  /** The others' addresses on it, as the list read them (issue 2169); absent from a tab from before it. */
  addresses?: readonly string[] | undefined;
  issuedAt: string;
};

/**
 * The rule *Follow an email…* gives following, read before anything is written, so that `follow_email` and a capture carrying an
 * email apply the same one ("Mail follow-up: an existing Item can't follow an email", issue 2073; "...an email picked in Capture
 * makes a second Item", issue 2075): the Item follows the conversation, which every other Item that followed it - open or
 * finished, a follow a replacing draft paused included - stops following, an open one's wait ending with it (its status and due
 * date staying, as *Stop waiting* leaves them). "One Item per conversation" is this rule's, not an index's.
 *
 * Refuses, before anything is written, an email another Item is writing a draft on, one an open Item follows through the
 * source's own mark (the next check would follow it again), and a replacement while a draft is being written on this Item or
 * its own mark keeps following. `unchanged` is a pick sent twice or from another device. `write` goes in the caller's
 * transaction, over the Item as it is stored there (`current`): a received email makes it To do whatever it was (not started, no
 * stage, no wait), one you wrote makes it Waiting; **`keepsItsDueDate`** is a capture whose due date the person chose, which
 * the turn then leaves alone.
 */
function planFollowEmail(
  db: AccountDb,
  tenantId: string,
  existing: Item,
  cmd: EmailFollowed,
  keepsItsDueDate: boolean,
): { unchanged: boolean; everyWorkspaceSees: boolean; write: (tx: InATransaction, current: Item) => void } {
  // A mailbox of this Workspace, as the list reads them.
  const connection = getSourceAccount(db, tenantId, cmd.sourceAccountId);
  if (!connection || connection.workspaceId !== cmd.workspaceId || connection.externalAccountKey === null) {
    throw new SourceAccountNotFoundError(cmd.sourceAccountId);
  }
  const at = { connectorId: connection.connectorId, externalAccountKey: connection.externalAccountKey, conversationId: cmd.conversationId };
  const here = and(
    eq(itemConversations.tenantId, tenantId),
    eq(itemConversations.connectorId, at.connectorId),
    eq(itemConversations.externalAccountKey, at.externalAccountKey),
    eq(itemConversations.conversationId, at.conversationId),
  );
  const held = db.select({ itemId: itemConversations.itemId, lastAt: itemConversations.lastAt, stoppedAt: itemConversations.stoppedAt, draftId: itemConversations.draftId, statusBeforeDraft: itemConversations.statusBeforeDraft, messageCount: itemConversations.messageCount, startedAt: itemConversations.startedAt }).from(itemConversations).where(here).all();
  const taken = held.filter((one) => one.itemId !== cmd.itemId);
  // An email another Item is writing a draft on is not taken: its row holds the draft and the status to put back when the draft ends.
  if (taken.some((one) => one.draftId !== null || one.statusBeforeDraft !== null)) {
    throw new DraftRefusedError('Another item is writing an email on that conversation. Send or delete the draft there first.');
  }
  // One an open Item follows through the source's own mark is not taken: the next check would follow it there again.
  for (const one of taken) {
    const other = getItem(db, tenantId, one.itemId);
    if (other && couldStillBeActedOn(other) && followedThroughItsMark(db, tenantId, one.itemId)) {
      throw new WaitRefusedError(followRefusedByAnothersMark(itemLabel(other)));
    }
  }
  // What this Item follows otherwise is replaced, as the last pick wins; not while a draft is being written on it, nor where its own mark keeps following.
  const others = db
    .select({ conversationId: itemConversations.conversationId, draftId: itemConversations.draftId, statusBeforeDraft: itemConversations.statusBeforeDraft })
    .from(itemConversations)
    .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, cmd.itemId), ne(itemConversations.conversationId, cmd.conversationId)))
    .all();
  if (others.some((one) => one.draftId !== null || one.statusBeforeDraft !== null || one.conversationId.startsWith(DRAFT_STARTING_PREFIX))) {
    throw new DraftRefusedError('A new email is being written on this item. Send or delete the draft first.');
  }
  if (others.length > 0 && followedThroughItsMark(db, tenantId, cmd.itemId)) throw new WaitRefusedError(FOLLOW_REFUSED_BY_OWN_MARK);
  const own = held.find((one) => one.itemId === cmd.itemId);
  const unchanged = own !== undefined && own.stoppedAt === null && own.lastAt >= cmd.at && taken.length === 0 && others.length === 0;
  // Every Workspace's tabs read it where an Item that is in none, or in another Workspace than this one's, lost its email.
  const anotherPlace = taken.some((one) => {
    const other = getItem(db, tenantId, one.itemId);
    return other !== null && (!other.workspaceDecided || other.workspaceId !== existing.workspaceId);
  });
  return {
    unchanged,
    everyWorkspaceSees: !existing.workspaceDecided || anotherPlace,
    write: (tx, current) => {
      const by = cmd.byYou ? 'you' : 'them';
      const turned = turnApplied(db, tenantId, current, by, cmd.issuedAt, undefined);
      // A received email is To do whatever the Item was (the pick's own rule; a check's turn keeps the status): not started, no stage, no wait.
      const received = turned && !cmd.byYou ? { ...turned, startedAt: null, stageId: null } : turned;
      const updated = received && keepsItsDueDate ? { ...received, dueDate: current.dueDate, dueDateSetAt: current.dueDateSetAt } : received;
      for (const one of taken) {
        const other = getItem(db, tenantId, one.itemId);
        if (other && couldStillBeActedOn(other) && other.waitingSince !== null) {
          storeItem(tx, tenantId, { ...other, waitingSince: null, updatedAt: neverBackwards(other.updatedAt, cmd.issuedAt) });
        }
      }
      // An Item whose replacing draft had paused this follow does not get it back when the draft is deleted unsent, nor the wait it had.
      for (const one of taken) {
        const drafts = tx
          .select({ conversationId: itemConversations.conversationId, statusBeforeDraft: itemConversations.statusBeforeDraft })
          .from(itemConversations)
          .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, one.itemId), isNotNull(itemConversations.statusBeforeDraft)))
          .all();
        for (const draft of drafts) {
          const replaces = statusBeforeDraftIn(draft.statusBeforeDraft)?.replaces;
          if (replaces?.connectorId !== at.connectorId || replaces.conversationId !== at.conversationId) continue;
          const { replaces: _taken, ...kept } = JSON.parse(draft.statusBeforeDraft!) as Record<string, unknown>;
          tx.update(itemConversations)
            .set({ statusBeforeDraft: JSON.stringify({ ...kept, waitingSince: null, waitEnded: false }) })
            .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, one.itemId), eq(itemConversations.conversationId, draft.conversationId)))
            .run();
        }
      }
      tx.delete(itemConversations).where(and(here, ne(itemConversations.itemId, cmd.itemId))).run();
      for (const one of others) {
        tx.delete(itemConversations)
          .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, cmd.itemId), eq(itemConversations.conversationId, one.conversationId)))
          .run();
      }
      writeFollowRow(tx, tenantId, { itemId: cmd.itemId, ...at }, {
        link: cmd.link,
        lastBy: by,
        lastFrom: cmd.byYou ? null : cmd.person,
        lastAt: cmd.at,
        lastExcerpt: cmd.excerpt,
        // A conversation this Item already follows keeps its length and start; only the latest message is replaced.
        messageCount: own && own.stoppedAt === null ? own.messageCount : 1,
        startedAt: own && own.stoppedAt === null ? own.startedAt : cmd.at,
        withWhom: cmd.person,
        stoppedAt: null,
      });
      if (updated) writeTurnStatus(tx, tenantId, updated, by, cmd.issuedAt);
      // The people on the picked email, kept for the Item's filing suggestion as a followed conversation's are (issue 2169).
      gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
    },
  };
}

/** A write's stamp, never earlier than the one on the row, which every other change measures staleness by. */
const neverBackwards = (recorded: string, issuedAt: string): string => (recorded > issuedAt ? recorded : issuedAt);

/** Clears an Item's thumbnail where its file is no longer one of the Item's own, as after a Merge or its Undo. */
function dropThumbnailNotHeld(tx: InATransaction, tenantId: string, itemId: string): void {
  tx.run(sql`UPDATE items SET thumbnail_attachment_id = NULL
              WHERE tenant_id = ${tenantId} AND id = ${itemId} AND thumbnail_attachment_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM attachments a
                                 WHERE a.tenant_id = ${tenantId} AND a.id = items.thumbnail_attachment_id AND a.item_id = ${itemId})`);
}

/**
 * What a Merge's originals leave as Additions, each naming the original it came from, in the order they were written:
 * what each captured, its own description where that is not what it captured ("Faithful text", issue 2042), then what
 * was added to it. The first original's title stays the merged Item's, so a later one's is a word where nothing it said
 * holds it.
 */
function mergedWords(db: AccountDb, tenantId: string, originals: readonly Item[]): { message: string; createdAt: string; from: string }[] {
  // Every time is written in one form (with milliseconds), since the times are compared as text: ".001Z" sorts before "Z".
  const atMs = (at: string, plus = 0) => new Date(Date.parse(at) + plus).toISOString();
  return originals.flatMap((original) => {
    const additions = db
      .select({ message: itemAdditions.message, createdAt: itemAdditions.createdAt, fromItemId: itemAdditions.fromItemId })
      .from(itemAdditions)
      .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, original.id)))
      // Written in this order, so what shares a time keeps it.
      .orderBy(itemAdditions.createdAt, sql`rowid`)
      .all();
    // A Merge of a Merge: its own captured words and its description are its originals' words joined, which its
    // Additions already hold one by one, so they are not copied again; a description the person wrote is. Only an Item
    // a Merge made: one merged into keeps its own words beside what it gained ("Merge: an Item merged into another…",
    // issue 2090), so Additions from elsewhere say nothing of how it was made.
    const isAMerge = madeByAMerge(db, tenantId, original);
    const captured = isAMerge ? undefined : original.capturedMessage;
    // Without the words a Merge into it wrote there ("Merge into an Item: the merged words show only on the Details tab…", issue 2159), which its Additions already hold.
    const own = withoutWhatWasMergedIn(db, tenantId, original);
    const description = own?.trim();
    const ownDescription = description && description !== original.capturedMessage?.trim() && (!isAMerge || original.textsSettledAt !== null) ? own : null;
    // As it is when it was typed with a title or you gave it one: the rewrite could never say it otherwise.
    const said = asRead([original.capturedMessage, ownDescription, ...additions.map((addition) => addition.message)].filter(Boolean).join(' '));
    const titleIsLost =
      original.id !== originals[0]?.id && !said.includes(asRead(original.title)) && (!original.capturedMessage || original.textsSettledAt !== null);
    return [
      ...(titleIsLost ? [{ message: original.title, createdAt: atMs(original.createdAt), from: original.id }] : []),
      ...(captured ? [{ message: captured, createdAt: atMs(original.createdAt), from: original.id }] : []),
      // The description sorts straight after what was captured: additions are read in the order of their times, which tie otherwise.
      ...(ownDescription ? [{ message: ownDescription, createdAt: atMs(original.createdAt, 1), from: original.id }] : []),
      ...additions.map((addition) => ({ message: addition.message, createdAt: atMs(addition.createdAt), from: original.id })),
    ];
  });
}

/**
 * Whether a Merge into an Item holds this Item's texts as they are ("Merge into an Item: the merged words show only on
 * the Details tab…", issue 2159): it is dismissed as merged into another, whose Undo builds its words again from them,
 * or another is dismissed as merged into it, whose words stand at the end of its description. A reading of its first
 * capture landing late would otherwise change the one, or write over the other.
 */
function heldByAMerge(db: AccountDb, tenantId: string, itemId: string): boolean {
  const row = db.select({ into: items.mergedIntoId, deletedAt: items.deletedAt }).from(items).where(and(eq(items.tenantId, tenantId), eq(items.id, itemId))).get();
  if (row?.into != null && row.deletedAt !== null) return true;
  return (
    db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.tenantId, tenantId), eq(items.mergedIntoId, itemId), isNotNull(items.deletedAt)))
      .get() !== undefined
  );
}

/**
 * An Item's description without the block each Item merged into it wrote at its end ("Merge into an Item: the merged
 * words show only on the Details tab…", issue 2159), where it still stands: what the Item said itself, when its own
 * words are copied as it is merged in turn.
 */
function withoutWhatWasMergedIn(db: AccountDb, tenantId: string, item: Item): string | null {
  if (!item.description) return item.description;
  const mergedIn = db
    .select({ title: items.title, description: items.description, capturedMessage: items.capturedMessage })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.mergedIntoId, item.id), isNotNull(items.deletedAt)))
    .all();
  return mergedIn.reduce<string | null>((left, one) => withBlockTakenOut(left, mergedBlock(one)), item.description);
}

/**
 * Whether a Merge made this Item, the rule `madeByTheMerge` reads: an Item merged into it was dismissed at the very
 * moment it was made. An Item merged into was made before anything was merged into it.
 */
function madeByAMerge(db: AccountDb, tenantId: string, item: Item): boolean {
  return db
    .select({ deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.mergedIntoId, item.id)))
    .all()
    .some((one) => one.deletedAt !== null && Date.parse(one.deletedAt) === Date.parse(item.createdAt));
}

/** The live Item any of these was merged into: what an Undo naming an Item its Merge never made means. */
function mergedIntoOneOf(db: AccountDb, tenantId: string, originalIds: readonly string[]): Item | null {
  const row = db
    .select({ into: items.mergedIntoId })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, [...originalIds]), isNotNull(items.mergedIntoId), inArray(items.mergedIntoId, [...originalIds])))
    .get();
  return row?.into ? getItem(db, tenantId, row.into) : null;
}

/**
 * Whether the Merge being undone made this Item, as every Merge did before "Merge: an Item merged into another…"
 * (issue 2090) and Combine's still does: it was made at the very moment its originals were dismissed. An Item merged
 * into was made before. With nothing left to bring back, either reading does nothing.
 */
function madeByTheMerge(db: AccountDb, tenantId: string, merged: Item, originalIds: readonly string[]): boolean {
  const back = db
    .select({ deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, [...originalIds]), eq(items.mergedIntoId, merged.id)))
    .all();
  return back.length === 0 || back.some((one) => one.deletedAt !== null && Date.parse(one.deletedAt) === Date.parse(merged.createdAt));
}

/**
 * Undo of a Merge into an Item ("Merge: an Item merged into another…", issue 2090): the originals the trail names come
 * back with their files, words, children and cards, and the Item keeps all it had but the Additions, files and child
 * links marked as theirs, a description Claude rewrote for the Merge, while it is still that rewrite, and each block of
 * their words the Merge wrote into its description, where it still stands word for word ("Merge into an Item: the merged words show only on the Details tab…", issue 2159). Sent twice,
 * the second finds nothing merged into it and changes nothing. Answers whether anything came back.
 */
function unmergeFromTheItem(
  db: AccountDb,
  tenantId: string,
  into: Item,
  cmd: CommandPayload<'unmerge_items'>,
  commandRow: typeof commands.$inferInsert,
): boolean {
  const back = db
    .select({
      id: items.id,
      workspaceDecided: items.workspaceDecided,
      deletedAt: items.deletedAt,
      updatedAt: items.updatedAt,
      title: items.title,
      description: items.description,
      capturedMessage: items.capturedMessage,
    })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, cmd.originalIds), eq(items.mergedIntoId, into.id)))
    .all();
  if (back.some((original) => !original.workspaceDecided) || !into.workspaceDecided) everyWorkspaceSees(commandRow);
  // Read before anything is written: what each was merged out of, for files that came in by an earlier Merge.
  const earlier = new Map(back.map((original) => [original.id, mergedAwayInto(db, tenantId, original.id)]));
  const reopened = back.flatMap((original) => runEndedWith(db, tenantId, original.id, original.deletedAt));
  const description = back.length > 0 ? descriptionWithoutTheMerge(into, back, descriptionBeforeTheRewrite(db, tenantId, into, back)) : undefined;
  db.transaction((tx) => {
    for (const original of back) {
      tx.update(attachments)
        .set({ itemId: original.id, movedFromItemId: null })
        .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, into.id), eq(attachments.movedFromItemId, original.id)))
        .run();
      const before = earlier.get(original.id) ?? [];
      if (before.length > 0) {
        tx.update(attachments)
          .set({ itemId: original.id })
          .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, into.id), inArray(attachments.movedFromItemId, before)))
          .run();
      }
      tx.delete(itemAdditions)
        .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, into.id), eq(itemAdditions.fromItemId, original.id)))
        .run();
      // Its children leave the Item and are under it alone again, as its own links were never taken out.
      takeOutWhatAMergeGave(tx, tenantId, into.id, original.id, cmd.issuedAt);
      tx.update(items)
        .set({ deletedAt: null, updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt), mergedIntoId: null })
        .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
        .run();
      dropThumbnailNotHeld(tx, tenantId, original.id);
      recountHoldersOf(tx, tenantId, original.id);
      if (original.deletedAt) putBack(tx, tenantId, { itemIds: [original.id], stampedAt: original.deletedAt });
    }
    if (back.length > 0) {
      // A file of theirs it stood for went back with them.
      dropThumbnailNotHeld(tx, tenantId, into.id);
      if (description !== undefined) {
        tx.update(items)
          .set({ description, updatedAt: neverBackwards(into.updatedAt, cmd.issuedAt) })
          .where(and(eq(items.tenantId, tenantId), eq(items.id, into.id)))
          .run();
      }
      for (const runId of reopened) {
        tx.update(agentRuns)
          .set({ endedAt: null })
          .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
          .run();
      }
    }
    tx.insert(commands).values(commandRow).run();
  });
  return back.length > 0;
}

/**
 * The description an Item merged into has once a Merge is undone, or undefined where it stays as it is: the one from
 * before Claude's rewrite for the Merge where that still stands, then without each merged Item's block where it still
 * stands word for word ("Merge into an Item: the merged words show only on the Details tab…", issue 2159). The block is
 * built again from the merged Item, which nothing changes while it is dismissed, so nothing from before is stored.
 */
function descriptionWithoutTheMerge(
  into: Item,
  back: readonly Pick<Item, 'title' | 'description' | 'capturedMessage'>[],
  beforeTheRewrite: string | null | undefined,
): string | null | undefined {
  let description = beforeTheRewrite === undefined ? into.description : beforeTheRewrite;
  for (const original of back) description = withBlockTakenOut(description, mergedBlock(original));
  return description === into.description ? undefined : description;
}

/**
 * The Item with the description a Merge's tickbox asked Claude for ("Merge: an Item merged into another…", issue 2090),
 * by a job queued before such a Merge asked for *Rewrite*'s own job instead ("Merge into an Item: a ticked rewrite is
 * skipped without a word…", issue 2161), or null where it is not written: the description is no longer the one it was asked about, as you edited it since; no
 * Item it names is merged into it any more, as the Merge was undone; or it says so already. Whose the texts are is left
 * as it was.
 */
function applyAskedRewrite(
  db: AccountDb,
  tenantId: string,
  holder: Item,
  story: string,
  asked: NonNullable<CommandPayload<'propose_story'>['asked']>,
): Item | null {
  if ((holder.description ?? null) !== asked.replacing || holder.description === story) return null;
  const stands = db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, asked.mergedIds), eq(items.mergedIntoId, holder.id)))
    .get();
  if (!stands) return null;
  return { ...holder, description: story, textsProposedAt: null, readings: null };
}

/**
 * Whether the original's words are what a tidy of this Split left: a tidy that landed on the words the Split left (`kept`) and wrote
 * exactly what it holds now ("Split: the new Items keep their fragments exactly as cut…", issue 2120). Read from the rewrite history
 * of this one Item through its (tenant, item, attempted) index, the newest few: a rewrite whose before text is not `kept` was not
 * queued by this Split and is not read as its tidy, and an edit since matches none.
 */
function readsAsItsTidyLeftIt(db: AccountDb, tenantId: string, original: Item, kept: string | null): boolean {
  if (original.description === null) return false;
  return descriptionTidiesOf(db, tenantId, original.id, 20).some((tidy) => (tidy.before ?? null) === kept && tidy.after === original.description);
}

/** A day, the leeway Undo of a Merge allows the clock of the tab that made it. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The description an Item had before Claude rewrote it for a Merge now being undone, or undefined where there is none
 * to put back: no rewrite was asked or none landed, or the description is no longer that rewrite, since you edited it.
 * Read from the log among the changes since the Merge, a day's leeway allowed for the clock of the tab that made it.
 *
 * **The rewrite the Merge itself asked for, and no other.** Since "Merge into an Item: a ticked rewrite is skipped without
 * a word…" (issue 2161) the Merge names the row of what Cockpit changed its rewrite is (`attemptId`), which holds the words
 * before and after; one asked on the form afterwards is not the Merge's to take back. A Merge made before that was
 * rewritten by its own change, which remembers what it replaced (`propose_story`'s `asked`), and is undone as it was.
 */
function descriptionBeforeTheRewrite(
  db: AccountDb,
  tenantId: string,
  into: Item,
  back: readonly { id: string; deletedAt: string | null }[],
): string | null | undefined {
  const mergedAt = Math.min(...back.map((one) => (one.deletedAt ? Date.parse(one.deletedAt) : Number.NaN)).filter((at) => !Number.isNaN(at)));
  if (!Number.isFinite(mergedAt)) return undefined;
  const since = new Date(mergedAt - DAY_MS).toISOString();
  const ids = new Set(back.map((one) => one.id));
  // The newest merge naming them is the one being undone: an older one's rewrite, of a merge undone since, is not its to put back.
  const merges = db.all<{ payload: string }>(
    sql`SELECT payload FROM commands
         WHERE tenant_id = ${tenantId} AND received_at >= ${since} AND name = 'merge_items'
           AND json_extract(payload, '$.into') = ${into.id}
         ORDER BY received_at DESC`,
  );
  for (const row of merges) {
    const logged = JSON.parse(row.payload) as CommandPayload<'merge_items'>;
    if (!logged.originalIds.some((id) => ids.has(id))) continue;
    if (!logged.attemptId) break;
    const rewrite = rewriteAttemptOf(db, tenantId, into.id, logged.attemptId);
    return rewrite?.status === 'rewritten' && rewrite.after !== null && into.description === rewrite.after ? rewrite.before : undefined;
  }
  const rewrites = db.all<{ payload: string }>(
    sql`SELECT payload FROM commands
         WHERE tenant_id = ${tenantId} AND received_at >= ${since} AND name = 'propose_story'
           AND json_extract(payload, '$.itemId') = ${into.id} AND json_extract(payload, '$.asked') IS NOT NULL
         ORDER BY received_at DESC`,
  );
  for (const row of rewrites) {
    const logged = JSON.parse(row.payload) as CommandPayload<'propose_story'>;
    if (!logged.asked?.mergedIds.some((id) => ids.has(id))) continue;
    return into.description === logged.story ? logged.asked.replacing : undefined;
  }
  return undefined;
}

/** Every Item merged into this one, or into one merged into it, and so on: where a file that came in by an earlier Merge was first. */
function mergedAwayInto(db: AccountDb, tenantId: string, itemId: string): string[] {
  const found: string[] = [];
  let level = [itemId];
  while (level.length > 0) {
    level = db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.tenantId, tenantId), inArray(items.mergedIntoId, level)))
      .all()
      .map((row) => row.id)
      .filter((id) => !found.includes(id) && id !== itemId);
    found.push(...level);
  }
  return found;
}

/**
 * The run a Merge ended on this original, which Undo has back on the terms a
 * Dismiss's Undo does (`runToReopen`): ended at the very moment it was
 * dismissed, nothing open on the Item now and nothing started since.
 */
function runEndedWith(db: AccountDb, tenantId: string, itemId: string, dismissedAt: string | null): string[] {
  if (dismissedAt === null || openAgentRunOn(db, tenantId, itemId)) return [];
  const run = db
    .select({ id: agentRuns.id, endedAt: agentRuns.endedAt })
    .from(agentRuns)
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.itemId, itemId)))
    .orderBy(desc(agentRuns.startedAt))
    .get();
  if (!run || run.endedAt !== dismissedAt || anotherRunStartedSince(db, tenantId, itemId, run.id, run.endedAt)) return [];
  return [run.id];
}

/**
 * The run an undo names and may have back, or null.
 *
 * **Only the run the undone change ended**: its end is the very moment the
 * Item was closed (`closedAt`), so a run To do ended earlier, or one a Done
 * never touched, stays ended. Only if the Item is open afterwards, and nothing
 * else has run on it since - a plain Status To do on a Done Item names no run
 * and so revives none.
 */
function runToReopen(
  db: AccountDb,
  tenantId: string,
  cmd: { workspaceId: string; itemId: string; reopensRunId?: string | undefined },
  closedAt: string | null,
  after: { completedAt: string | null; deletedAt: string | null },
): string | null {
  if (!cmd.reopensRunId || closedAt === null || after.completedAt !== null || after.deletedAt !== null) return null;
  const run = getAgentRun(db, tenantId, cmd.reopensRunId);
  if (!run || run.itemId !== cmd.itemId || run.workspaceId !== cmd.workspaceId) return null;
  if (run.endedAt !== closedAt) return null;
  if (openAgentRunOn(db, tenantId, cmd.itemId)) return null;
  if (anotherRunStartedSince(db, tenantId, cmd.itemId, run.id, run.endedAt)) return null;
  return run.id;
}

/**
 * The one write path (architecture, "Mutations are commands, not object
 * PUTs"): idempotency check on the client-generated command ID, pure domain
 * handler, then the data change and the command-log entry written inside one
 * transaction of the account's own store.
 *
 * Synchronous throughout, and deliberately: `db.transaction` on a Durable
 * Object's SQLite is `ctx.storage.transactionSync`, which commits when its
 * callback returns. An `await` inside it would commit the transaction before
 * the work it wraps had happened. See `client.ts`.
 *
 * **`fromTheSource`** marks a change a source reported rather than one a
 * person made (issue 728): what the source says is already so there, so it
 * asks nothing of the source in return; and a filing it makes records no
 * routing decision (issue 1146).
 *
 * **`mirroring`** is which pulled connectors mirror open state, the registry's
 * to say: a person's Done, Dismiss or their undo records the wanted state on
 * the Item's link at one of them, in the same transaction
 * (`pulled-open-state.ts`, issue 893).
 */
export function runCommand<N extends CommandName>(
  db: AccountDb,
  tenantId: string,
  name: N,
  payload: CommandPayload<N>,
  { fromTheSource = false, mirroring = [] }: { fromTheSource?: boolean; mirroring?: readonly string[] } = {},
): CommandResult {
  if (commandAlreadyApplied(db, payload.commandId)) {
    return { ok: true, applied: false };
  }

  const commandRow = {
    commandId: payload.commandId,
    tenantId,
    workspaceId: payload.workspaceId,
    name,
    payload: JSON.stringify(forTheLog(name, payload)),
    issuedAt: payload.issuedAt,
    receivedAt: new Date().toISOString(),
  };

  let applied = true;
  // Set only by `move_item_to_panel`/`add_item_to_panel`, `add_children`,
  // `put_inside` and `merge_items`, and only where they write a `filingDecisions` row - the one
  // signal the HTTP layer needs to know a routing genuinely settled just
  // now, read off this atomic call rather than by asking `isItemFiled`
  // again itself, before and separately from it, and racing whatever moves
  // the same Item in between ("Re-propose the rest of the inbox the moment
  // you file one", issue 300).
  let settledRouting = false;
  // The Panels a filing nobody typed left unfiled, as they follow another stage list than the first named (issue 1992).
  const panelsSkipped: string[] = [];
  // Set only by `set_title`/`set_description`, and only where a
  // `text_corrections` row was actually inserted or updated below - the same
  // signal the HTTP layer needs to know a correction was genuinely recorded
  // just now, read off this atomic call rather than by asking separately
  // whether `textsProposedAt` was set before this write landed ("Re-read the
  // rest of the inbox the moment you fix a title", issue 399).
  let recordedCorrection = false;
  // Set only by `propose_item_fields`, where it applied.
  let fieldsSet: FieldsSet | null = null;
  // Set only by `set_email_address`, where it replaced or dropped an address.
  let addressLetGo: string | null = null;
  // Set only by `read_pasted_link`, where it applied.
  let textsWritten: boolean | null = null;
  // What a Merge made: its description is written by the merge prompt ("Faithful text", issue 2042).
  const mergeRewriteAsked = new Set<string>();
  // The row a Merge into an Item whose tickbox asked for a rewrite opened ("Merge into an Item: a ticked rewrite is skipped
  // without a word…", issue 2161), for the route to queue its job.
  let rewriteAsked: CommandResult['rewriteAsked'] = undefined;
  // Set only by `unmerge_items`, where it took a Merge into an Item back and that Item stays.
  let unmergedFrom: string | null = null;
  // Set only by `merge_items` into an Item, where a merged Item's words would take its description past what it holds.
  let descriptionFull = false;
  /** Why an ask for a rewrite opened nothing (`ask_for_a_rewrite`, or a ticked `merge_items`), where the description may not be rewritten. */
  let notRewritten: string | null = null;
  // Set only by `split_item`, where it applied: each Item's description exactly as the Split left it.
  let splitTexts: { itemId: string; description: string | null }[] | null = null;
  const asksForClaude = (): Pick<CommandResult, 'mergeRewriteOf' | 'rewriteAsked'> => ({
    ...(mergeRewriteAsked.size > 0 ? { mergeRewriteOf: [...mergeRewriteAsked] } : {}),
    ...(rewriteAsked ? { rewriteAsked } : {}),
  });

  // A whiteboard's own changes ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829).
  if (isBoardCommand(name)) {
    return { ok: true, applied: runBoardCommand(db, tenantId, name, payload as never, commandRow), at: commandRow.receivedAt };
  }
  // Links between Items, line kinds and free lines ("Brainstorming: the whiteboard can't show how Items connect", issue 1831).
  if (isLinkCommand(name)) {
    return { ok: true, applied: runLinkCommand(db, tenantId, name, payload as never, commandRow), at: commandRow.receivedAt };
  }
  // A Panel's stages ("Board view: a Panel has no stages of its own", issue 1894).
  if (isStageCommand(name)) {
    return { ok: true, applied: runStageCommand(db, tenantId, payload as CommandPayload<'set_panel_stages'>, commandRow), at: commandRow.receivedAt };
  }
  // Whether a change that leaves an Item with cards in the Inbox takes them off every board too (`keepNoCardInTheInbox`).
  const takeCardsOff = (payload as { takeCardsOff?: boolean }).takeCardsOff === true;

  switch (name) {
    case 'create_workspace': {
      const cmd = payload as CommandPayload<'create_workspace'>;
      // One list, two questions: which colors are taken, and whether the name
      // is. The color is a function of the whole set, so it is picked here
      // rather than by the client, whose copy of that set can be stale.
      const existing = listWorkspaces(db, tenantId);
      // `workspaceNamed` is the one place a name is compared, for creating and
      // for renaming alike, and its own comment says why it folds the names it
      // is handed rather than reading the folded column.
      const alreadyCalledThat = workspaceNamed(existing, cmd.name);
      if (alreadyCalledThat) throw new WorkspaceNameTakenError(alreadyCalledThat.name);
      // Whether this is the first time this workspace has been made, which is
      // what decides whether its dashboard gets a panel below.
      const dashboardIsNew = listDashboards(db, tenantId, cmd.workspaceId).length === 0;
      // The position comes from its own query rather than from `existing`,
      // because it is decided against every workspace the account has ever had
      // and `existing` is the live ones - a new workspace goes after a deleted
      // one's place rather than into it.
      const workspace = workspaceFromCommand(
        cmd,
        tenantId,
        nextColor(existing.map((w) => w.color)),
        nextPosition(lastWorkspacePosition(db, tenantId)),
      );
      // A retried create whose command ID was lost still may not make a second
      // workspace: the id is the client's, so the replay carries the same one.
      //
      // The conflict target (`ON CONFLICT (id)` in `insertWorkspace`) is
      // load-bearing, and this is the one table where leaving it off is
      // dangerous. A bare `DO NOTHING` means *any* conflict,
      // and workspaces now carry a second unique index - the one on the name.
      // Two creates of the same name racing past the check above would then
      // both answer "done" while the second wrote nothing at all: the box
      // clears, the list is re-read, and the workspace is simply not there.
      // Named at the primary key, the id replay stays a no-op and a name
      // collision raises, which is what the index is for. (`items` and
      // `associations` have no second unique index, so their bare calls below
      // mean only what they say.)
      db.transaction((tx) => {
        insertWorkspace(tx, workspace);
        // Its first dashboard, in the same act, so "every workspace has at
        // least one dashboard" holds from the moment the workspace exists
        // rather than from the next time somebody adds one ("Add and switch
        // dashboards", issue 32). Named at the primary key for the same reason
        // the workspace above is: a replayed create must add neither a second
        // workspace nor a second dashboard.
        const dashboard = firstDashboardFor(workspace);
        tx.insert(dashboards)
          .values(dashboard)
          .onConflictDoNothing({ target: dashboards.id })
          .run();
        // And that dashboard's panel, in the same act, so the workspace has
        // somewhere to file an item into from the moment it exists rather than
        // an Inbox with no way out of it (`firstPanelFor`). There is no
        // placement to write: a dashboard this new has no layout, and the board
        // arranges an unarranged dashboard itself (`panels/arrangement.ts`).
        //
        // **Only where the dashboard is really new**, which is the one guard
        // that cannot be `onConflictDoNothing` like the two above. A replay
        // carrying a fresh request id brings the same workspace and so the same
        // derived dashboard - both no-ops - but a panel id nothing has seen, so
        // naming `panels.id` would catch nothing and the *title* index would
        // refuse a second Panel 1 and take the whole command down with it.
        if (dashboardIsNew) tx.insert(panels).values(firstPanelFor(dashboard, cmd.panelId)).run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'add_dashboard': {
      const cmd = payload as CommandPayload<'add_dashboard'>;
      // The workspace is client-supplied and only shape-validated, so this is
      // where an unknown one is caught. Live only: a dashboard cannot be added
      // to a workspace that is no longer there.
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // Scoped to this workspace, which is the whole difference from a
      // workspace name: two workspaces may each have a Research.
      const alreadyThere = listDashboards(db, tenantId, cmd.workspaceId);
      const alreadyCalledThat = dashboardNamed(alreadyThere, cmd.name);
      if (alreadyCalledThat) throw new DashboardNameTakenError(alreadyCalledThat.name);
      // The same question `create_workspace` asks, for the same reason: a
      // replay carrying this dashboard's id and a fresh request id would
      // otherwise add a second Panel 1 to it.
      const dashboardIsNew = !alreadyThere.some((one) => one.id === cmd.dashboardId);
      // After every dashboard this workspace has ever had, so a new one turns
      // up at the end of the bar rather than in the middle of it.
      const goesAfter = nextPosition(lastDashboardPosition(db, tenantId, cmd.workspaceId));
      db.transaction((tx) => {
        const dashboard = dashboardFromCommand(cmd, tenantId, goesAfter);
        tx.insert(dashboards)
          .values(dashboard)
          .onConflictDoNothing({ target: dashboards.id })
          .run();
        // Every dashboard arrives with one, not only a workspace's first:
        // otherwise the `+` in the bar makes a dashboard nothing can be filed
        // onto, one dashboard at a time.
        if (dashboardIsNew) tx.insert(panels).values(firstPanelFor(dashboard, cmd.panelId)).run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'rename_dashboard': {
      const cmd = payload as CommandPayload<'rename_dashboard'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // One list, two questions: is this dashboard still there, and is the name
      // free. Live only, so renaming one that is no longer there is a 404
      // rather than an update that quietly matches no rows.
      const existing = listDashboards(db, tenantId, cmd.workspaceId);
      if (!existing.some((d) => d.id === cmd.dashboardId)) {
        throw new DashboardNotFoundError(cmd.dashboardId);
      }
      // The same question adding asks, minus this dashboard's own row: the name
      // it already has, in any capitalization, collides with nothing.
      const alreadyCalledThat = dashboardNamed(existing, cmd.name, cmd.dashboardId);
      if (alreadyCalledThat) throw new DashboardNameTakenError(alreadyCalledThat.name);
      db.transaction((tx) => {
        tx.update(dashboards)
          // `foldedName` alongside `name`, never on its own: it is what the
          // unique index holds, so a rename writing only the name would leave
          // the index guarding the old one.
          .set({ name: cmd.name, foldedName: foldName(cmd.name) })
          .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.id, cmd.dashboardId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'delete_dashboard': {
      const cmd = payload as CommandPayload<'delete_dashboard'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      const existing = listDashboards(db, tenantId, cmd.workspaceId);
      // A dashboard already deleted is not there to delete again, so the same
      // delete sent twice deletes one dashboard whether the replay carries the
      // original request id (caught above) or a fresh one (caught here).
      if (!existing.some((d) => d.id === cmd.dashboardId)) {
        throw new DashboardNotFoundError(cmd.dashboardId);
      }
      // Counted here rather than left to a rule somewhere else: a workspace
      // with no dashboards has no view at all.
      if (existing.length === 1) throw new LastDashboardError();
      // What is filed on its Panels may be left in the Inbox, its cards with it.
      const filedThere = itemsFiledOn(db, tenantId, sql`${panelItems.panelId} IN (SELECT id FROM panels WHERE tenant_id = ${tenantId} AND dashboard_id = ${cmd.dashboardId})`);
      // Its panels and layouts go with it, and no statement here touches them:
      // every read of either joins to a live dashboard (repo.ts), so
      // tombstoning this one takes them off every screen at once. That is
      // "tombstones, not deletes" doing its job rather than being worked
      // around - restoring the dashboard by hand would bring them all back.
      db.transaction((tx) => {
        tx.update(dashboards)
          .set({ deletedAt: cmd.issuedAt })
          .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.id, cmd.dashboardId)))
          .run();
        keepNoCardInTheInbox(tx, tenantId, filedThere, takeCardsOff, cmd.issuedAt);
        settleOneFlow(tx, tenantId, filedThere);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'reorder_dashboards': {
      const cmd = payload as CommandPayload<'reorder_dashboards'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // One list, one question: is this an order of the dashboards this
      // workspace actually has? It answers "is the dashboard that moved still
      // there" at the same time, because the wire schema has already made that
      // id one of the ones in the list - and it is what refuses an order
      // naming another workspace's dashboard, since the list is read per
      // workspace.
      const live = listDashboards(db, tenantId, cmd.workspaceId);
      if (!ordersDashboardsExactly(live, cmd.dashboardIds)) throw new DashboardOrderStaleError();
      db.transaction((tx) => {
        // Every dashboard written, not only the ones that moved, for the reason
        // `reorder_workspaces` writes them all: working out which those are
        // would be a second implementation of the order that could disagree
        // with the first, and it is at most a handful of rows.
        cmd.dashboardIds.forEach((dashboardId, position) => {
          tx.update(dashboards)
            .set({ position })
            // The workspace as well as the id, though the check above has
            // already made every id one of this workspace's: it costs nothing,
            // and it means the write is scoped by itself rather than by an
            // argument about `id` being the primary key.
            .where(
              and(
                eq(dashboards.tenantId, tenantId),
                eq(dashboards.workspaceId, cmd.workspaceId),
                eq(dashboards.id, dashboardId),
              ),
            )
            .run();
        });
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'add_panel': {
      const cmd = payload as CommandPayload<'add_panel'>;
      // Refused here as well as on the request, since a Worker still on an
      // older release forwards a Panel of text unchecked, and no read would
      // ever show it (`panelIsLive`, repo.ts).
      if (!panelKindSchema.safeParse(cmd.kind).success) {
        throw new PanelHoldsSomethingElseError(`a Panel of ${String(cmd.kind)} can no longer be made`);
      }
      const dashboard = dashboardTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.dashboardId);
      // Scoped to this dashboard, which is one level further down than a
      // dashboard name: two dashboards of one workspace may each have a
      // Reading list.
      const alreadyCalledThat = panelNamed(panelNamesTaken(db, tenantId, dashboard.id), cmd.name);
      if (alreadyCalledThat) throw new PanelNameTakenError(alreadyCalledThat.name);
      // The dashboard's layout, where it has one, gets the new panel appended
      // in a row of its own, so it is drawn without anybody arranging it.
      const appended = appendedAcrossLayouts(db, tenantId, dashboard.id, cmd.panelId);
      db.transaction((tx) => {
        // Named at the primary key for the reason a workspace's insert is: a
        // replayed add whose request id was lost carries the same panel id, so
        // it must be a no-op rather than a second panel - and a *name*
        // collision has to raise, which a bare onConflictDoNothing would
        // swallow now that this table has a second unique index.
        tx.insert(panels).values(panelFromCommand(cmd, tenantId)).onConflictDoNothing({ target: panels.id }).run();
        insertAppended(tx, appended);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_panel_filter': {
      const cmd = payload as CommandPayload<'set_panel_filter'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      // A panel that is not a Filter has nothing to gather, and setting this
      // column on one would turn it into a Filter after the fact - the one
      // thing "settled when the panel is made" rules out.
      refuseUnlessAFilter(panel);
      db.transaction((tx) => {
        tx.update(panels)
          // The whole Filter, over whatever is there: the question is saved at
          // once, so the later save standing is the same answer this app gives
          // everywhere else.
          .set({
            filterConditions: panelFilterAsStored(cmd.sets, cmd.groupBy),
          })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_panel_sort': {
      const cmd = payload as CommandPayload<'set_panel_sort'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      refuseUnlessSortable(panel, cmd.sort);
      // A Panel that never had its switch set shows categories because its stored
      // sort starts with Category (issue 2017). A sort that no longer does would
      // turn them off without anyone having asked, so the answer is written as it
      // was read: on.
      const before = db
        .select({ sortCriteria: panels.sortCriteria, showCategories: panels.showCategories })
        .from(panels)
        .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
        .get();
      const keepsShowing =
        panelTakesItems(panel) &&
        before !== undefined &&
        before.showCategories === null &&
        startsWithCategory(panelSortFrom(before.sortCriteria)) &&
        !startsWithCategory(cmd.sort);
      db.transaction((tx) => {
        // The sort, and the switch where it has to be kept; the filings keep the
        // order you set, which is what going back to Manual gives back.
        tx.update(panels)
          .set({ sortCriteria: panelSortAsStored(cmd.sort), ...(keepsShowing ? { showCategories: 1 } : {}) })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_panel_colour': {
      const cmd = payload as CommandPayload<'set_panel_colour'>;
      // Any kind of Panel takes one. An id that is not a live Panel of this
      // Workspace, an Item's among them, is a 404: Items have no colour.
      panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      db.transaction((tx) => {
        tx.update(panels)
          .set({ colour: cmd.colour })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_panel_never_propose': {
      const cmd = payload as CommandPayload<'set_panel_never_propose'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      // Nothing is filed onto a Filter, so nothing proposes one, and a flag
      // nobody reads is a state to explain later.
      refuseAPanelNothingIsFiledOn(panel);
      db.transaction((tx) => {
        // The flag alone. A proposal already naming this panel is left stored:
        // the browser hides its chip, and the next refresh overwrites it.
        tx.update(panels)
          .set({ neverPropose: cmd.neverPropose })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'rename_panel': {
      const cmd = payload as CommandPayload<'rename_panel'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      // The same question adding asks, minus this panel's own row: the title it
      // already has, in any capitalization, collides with nothing.
      const alreadyCalledThat = panelNamed(
        panelNamesTaken(db, tenantId, panel.dashboardId),
        cmd.name,
        panel.id,
      );
      if (alreadyCalledThat) throw new PanelNameTakenError(alreadyCalledThat.name);
      db.transaction((tx) => {
        tx.update(panels)
          // `foldedName` alongside `name`, never on its own: it is what the
          // unique index holds, so a rename writing only the title would leave
          // the index guarding the old one.
          .set({ name: cmd.name, foldedName: foldName(cmd.name) })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_panel_settings': {
      const cmd = payload as CommandPayload<'set_panel_settings'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      // Every refusal is decided before the transaction opens, so a refused
      // field writes none of the others.
      if (cmd.neverPropose !== undefined || cmd.newSectionsAt !== undefined || cmd.showCategories !== undefined) refuseAPanelNothingIsFiledOn(panel);
      // Only items and Filters draw rows to split; not a kind this release cannot draw.
      if (cmd.columns !== undefined && !panelHoldsRows(panel)) {
        throw new PanelHoldsSomethingElseError(`${panel.name} has no rows to split into columns`);
      }
      // Likewise a view ("Board view: a Panel can only be a list", issue 1896).
      if (cmd.view !== undefined && !panelHoldsRows(panel)) {
        throw new PanelHoldsSomethingElseError(`${panel.name} has no rows to draw as a board`);
      }
      if (cmd.name !== undefined) {
        const alreadyCalledThat = panelNamed(
          panelNamesTaken(db, tenantId, panel.dashboardId),
          cmd.name,
          panel.id,
        );
        if (alreadyCalledThat) throw new PanelNameTakenError(alreadyCalledThat.name);
      }
      db.transaction((tx) => {
        tx.update(panels)
          .set({
            // `foldedName` alongside `name`, as `rename_panel` writes them.
            ...(cmd.name !== undefined ? { name: cmd.name, foldedName: foldName(cmd.name) } : {}),
            ...(cmd.neverPropose !== undefined ? { neverPropose: cmd.neverPropose } : {}),
            ...(cmd.columns !== undefined ? { columns: cmd.columns } : {}),
            // Null is the list; stored as null rather than the word, so a Panel switched back is as it began.
            ...(cmd.view !== undefined ? { view: cmd.view === 'board' || cmd.view === 'due' ? cmd.view : null } : {}),
            // Null is the bottom; stored as null rather than the word, like `view`.
            // On or off, 1 or 0: never null, which only a Panel nobody has switched is.
            ...(cmd.showCategories !== undefined ? { showCategories: cmd.showCategories ? 1 : 0 } : {}),
            ...(cmd.newSectionsAt !== undefined ? { newSectionsAt: cmd.newSectionsAt === 'top' ? 'top' : null } : {}),
          })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'delete_panel': {
      const cmd = payload as CommandPayload<'delete_panel'>;
      // A panel already deleted is not there to delete again, so the same
      // delete sent twice deletes one panel whether the replay carries the
      // original request id (caught at the top) or a fresh one (caught here).
      const going = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      const filedThere = itemsFiledOn(db, tenantId, eq(panelItems.panelId, cmd.panelId));
      // A dashboard may end up with no panels at all. The last *dashboard* of a
      // workspace is the one thing the app refuses to delete, because a
      // workspace with no dashboard has no view; a dashboard with no panels is
      // a dashboard you can put one on.
      db.transaction((tx) => {
        removedFromItsLayouts(tx, tenantId, going.dashboardId, cmd.panelId);
        tx.update(panels)
          .set({ deletedAt: cmd.issuedAt })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        keepNoCardInTheInbox(tx, tenantId, filedThere, takeCardsOff, cmd.issuedAt);
        settleOneFlow(tx, tenantId, filedThere);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    /**
     * move_panel_to_dashboard - a panel taken off the dashboard it was on and
     * given to another of the same workspace ("Move a panel to another
     * dashboard, from its menu or by dragging it onto a tab", issue 439).
     *
     * Its own dashboard is refused rather than a no-op move (`target.id ===
     * panel.dashboardId`), and a name already taken on the target is renamed
     * rather than refused: unlike adding or renaming a panel, the person
     * moving one is not the one who typed this name and has nothing to
     * retype it into. Everything else about the panel - its items and their
     * order, its kind and its settings - is untouched: this
     * changes `dashboardId` and, only where it collided, the name.
     */
    case 'move_panel_to_dashboard': {
      const cmd = payload as CommandPayload<'move_panel_to_dashboard'>;
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
      const target = dashboardTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.dashboardId);
      if (target.id === panel.dashboardId) {
        throw new PanelAlreadyOnDashboardError(panel.name, target.name);
      }
      const name = panelNameForMove(panelNamesTaken(db, tenantId, target.id), panel.name);
      // The target's layout, where it has one, gets it appended - the same
      // reason `add_panel` does.
      const appended = appendedAcrossLayouts(db, tenantId, target.id, cmd.panelId);
      db.transaction((tx) => {
        // Out of every layout of the dashboard it left, and any row that was
        // holding only this panel - `delete_panel`'s own cleanup, scoped to
        // the dashboard being left rather than the one being tombstoned.
        removedFromItsLayouts(tx, tenantId, panel.dashboardId, cmd.panelId);
        tx.update(panels)
          .set({ dashboardId: target.id, name, foldedName: foldName(name) })
          .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
          .run();
        insertAppended(tx, appended);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'save_layout': {
      const cmd = payload as CommandPayload<'save_layout'>;
      const dashboard = dashboardTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.dashboardId);
      // Loaded here, decided in the domain: which panels and layout the save may
      // name, and which layout it means, are `decideLayoutSave`'s.
      const ownLayout = layoutOfDashboard(db, tenantId, dashboard.id);
      const saved = decideLayoutSave(tenantId, dashboard.id, cmd, {
        panels: listPanels(db, tenantId, dashboard.id),
        heldLayoutDashboardId: getLayout(db, tenantId, cmd.layoutId)?.dashboardId ?? null,
        ownLayoutId: ownLayout?.id ?? null,
        // A dashboard with no layout has no rows stored; one read, and only
        // for a save that does not carry its own Sections.
        storedRows: ownLayout && !cmd.carriesSections ? storedRowsOf(db, tenantId, ownLayout.id) : [],
      });
      if (saved.refusal === 'panel-not-found') throw new PanelNotFoundError(saved.id);
      if (saved.refusal === 'layout-not-found') throw new LayoutNotFoundError(saved.id);
      const { layoutId, arrangement } = saved;
      db.transaction((tx) => {
        tx.insert(layouts)
          .values({ id: layoutId, tenantId, dashboardId: dashboard.id, createdAt: cmd.issuedAt })
          // A layout keeps the moment it was first made; changing its
          // arrangement leaves its row alone.
          .onConflictDoNothing({ target: layouts.id })
          .run();
        // Replaced whole rather than merged: an arrangement is an answer to
        // "where do these panels go now", so a panel left out of it has no
        // place in this layout and its old row must not survive - and a row it
        // no longer has is a line nothing would draw.
        //
        // Nothing enforces the order the two lists are written in - a cell
        // names its row by number, not by a foreign key - so what keeps them
        // agreeing is the transaction around both: nothing ever reads a layout
        // with its rows gone and its cells still there. A cell whose row is
        // missing all the same is a state the screen survives (repo.ts,
        // `rowsOf`) rather than one this relies on being impossible.
        tx.delete(panelPlacements)
          .where(and(eq(panelPlacements.tenantId, tenantId), eq(panelPlacements.layoutId, layoutId)))
          .run();
        tx.delete(layoutRows)
          .where(and(eq(layoutRows.tenantId, tenantId), eq(layoutRows.layoutId, layoutId)))
          .run();
        // Several inserts rather than one, and inside this transaction rather
        // than beside it - see `inBatchesOf`, which carries both reasons.
        for (const batch of inBatchesOf(arrangement.rows, LAYOUT_ROW_VALUES_PER_ROW)) {
          tx.insert(layoutRows).values(batch).run();
        }
        for (const batch of inBatchesOf(arrangement.placements, PLACEMENT_VALUES_PER_ROW)) {
          tx.insert(panelPlacements).values(batch).run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'rename_workspace': {
      const cmd = payload as CommandPayload<'rename_workspace'>;
      // One list, two questions again: is this workspace still there, and is
      // the name free. Live only, so renaming a workspace that is no longer
      // there is a 404 rather than an update that quietly matches no rows.
      const existing = listWorkspaces(db, tenantId);
      if (!existing.some((w) => w.id === cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // The same question creating asks, minus this workspace's own row: the
      // name it already has, in any capitalization, collides with nothing.
      const alreadyCalledThat = workspaceNamed(existing, cmd.name, cmd.workspaceId);
      if (alreadyCalledThat) throw new WorkspaceNameTakenError(alreadyCalledThat.name);
      db.transaction((tx) => {
        tx.update(workspaces)
          // `foldedName` alongside `name`, never on its own and never left
          // behind: it is what the unique index holds, so a rename that wrote
          // only the name would leave the index guarding the old one - the
          // workspace would still block its previous name and stop blocking
          // its current one.
          .set({ name: cmd.name, foldedName: foldName(cmd.name) })
          .where(and(eq(workspaces.tenantId, tenantId), eq(workspaces.id, cmd.workspaceId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'delete_workspace': {
      const cmd = payload as CommandPayload<'delete_workspace'>;
      // A workspace already deleted is not there to delete again, so the same
      // delete sent twice deletes one workspace whether the replay carries the
      // original request id (caught above) or a fresh one (caught here).
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // A tombstone, not a delete: the items stay exactly where they are, so
      // the router keeps the history of where things were actually filed.
      // `issuedAt` is the client's own clock, like every other timestamp a
      // command writes, so a delete queued offline records when it was made.
      db.transaction((tx) => {
        tx.update(workspaces)
          .set({ deletedAt: cmd.issuedAt })
          .where(and(eq(workspaces.tenantId, tenantId), eq(workspaces.id, cmd.workspaceId)))
          .run();
        // **The one exception to the tombstone above, in the same act**
        // ("Connect a Microsoft Teams source account", issue 485). Everything
        // else this Workspace held is kept because the history of it is the
        // product; a connection is a credential, and what makes deleting a
        // Workspace mean anything is that the credentials it connected stop
        // existing rather than sitting in a tombstoned Workspace nobody can
        // see. Inside the same transaction, so there is no moment where the
        // Workspace is gone and its credentials are not.
        tx.delete(connectorAccounts)
          .where(
            and(
              eq(connectorAccounts.tenantId, tenantId),
              eq(connectorAccounts.workspaceId, cmd.workspaceId),
            ),
          )
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'reorder_workspaces': {
      const cmd = payload as CommandPayload<'reorder_workspaces'>;
      // One list, one question: is this an order of the workspaces the account
      // actually has? It answers "is the workspace that moved still there" at
      // the same time, because the wire schema has already made that id one of
      // the ones in the list.
      const existing = listWorkspaces(db, tenantId);
      if (!ordersExactly(existing, cmd.workspaceIds)) throw new WorkspaceOrderStaleError();
      db.transaction((tx) => {
        // Every workspace written, not only the ones that moved. Working out
        // which those are would be a second implementation of the order that
        // could disagree with the first, and it is at most a handful of rows -
        // the tabs across the top of one screen.
        cmd.workspaceIds.forEach((workspaceId, position) => {
          tx.update(workspaces)
            .set({ position })
            .where(and(eq(workspaces.tenantId, tenantId), eq(workspaces.id, workspaceId)))
            .run();
        });
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_workspace_theme': {
      const cmd = payload as CommandPayload<'set_workspace_theme'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // The accent is what a theme is picked by: only a palette accent may be
      // stored, which is how "picked from designed options" holds once a wire
      // format can carry anything. The other three colours are not trusted - a
      // tab opened before the palette changed, or a pick replayed from the
      // offline queue, carries an older set - so they are ignored, and only the
      // accent is stored: the rest is the palette's, found by it on every read.
      // The day mixing your own is wanted, this check is what relaxes.
      if (!isPaletteTint(cmd.color)) {
        throw new UnknownThemeError();
      }
      db.transaction((tx) => {
        tx.update(workspaces)
          .set({ color: cmd.color })
          .where(and(eq(workspaces.tenantId, tenantId), eq(workspaces.id, cmd.workspaceId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'capture_item': {
      const cmd = payload as CommandPayload<'capture_item'>;
      // The workspace is client-supplied and only shape-validated, so this is
      // the one place an unknown id can reach a write. Checked here rather
      // than left to the foreign key: the constraint would surface a caller's
      // mistake as a 500, and this is a 404 like any other missing thing.
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      // Panels the capture names, read before it is decided and not one of them
      // a reason to refuse it (issue 1101): gone, of another Workspace or an
      // Item already made by an earlier send of this capture all read as
      // nothing to file on. A Panel is the Workspace's only where its dashboard is.
      const named = getItem(db, tenantId, cmd.itemId) ? [] : [...new Set(cmd.panelIds ?? [])];
      const targets = named.flatMap((id) => {
        const panel = getPanel(db, tenantId, id);
        if (!panel || !getDashboard(db, tenantId, cmd.workspaceId, panel.dashboardId)) return [];
        return [{ id: panel.id, name: panel.name, kind: panel.kind, stageListId: panel.stageListId ?? null, held: listFilingsOnPanel(db, tenantId, panel.id) }];
      });
      const captured = captureItem(cmd, tenantId);
      // A person's capture naming Panels of two stage lists is refused whole, and nothing is captured; a source's files on
      // the first list named ("One flow per Item", issue 1992).
      if (!fromTheSource) refuseASecondList(db, tenantId, captured, targets, 'every');
      const decidedFiling = decideCaptureFiling(captured, cmd, targets, fromTheSource);
      const { filings, skipped } = decidedFiling;
      panelsSkipped.push(...skipped.map((panel) => panel.name));
      // Inside an Item, where the capture names one ("Panels: a new Item can't be added straight inside another Item", issue 2088):
      // never a reason to refuse. A parent that is gone, dismissed or of another Workspace reads as nothing to go inside, and the
      // note lands where *File on* said. Read only while the Item is not made yet, as the Panels are.
      const inside = !cmd.parentId || getItem(db, tenantId, cmd.itemId) ? undefined : getItem(db, tenantId, cmd.parentId);
      const holder = inside && !inside.deletedAt && inside.workspaceDecided && inside.workspaceId === cmd.workspaceId ? inside : null;
      // What a heading's + and its column say: the category, and the status of the column. A stage is kept only where it is live and
      // a Panel the note is filed on follows its list, and never inside an Item, which has no stage; otherwise the Item is To do.
      const lists = listStageLists(db, tenantId, cmd.workspaceId);
      const offered = offeredListIdsOf(targets.filter((target) => filings.some((filed) => filed.panelId === target.id)));
      const stageList = cmd.stageId ? listHoldingStage(cmd.stageId, lists) : null;
      const stageIsKept =
        cmd.stageId !== undefined &&
        holder === null &&
        stageList !== null &&
        offered.includes(stageList) &&
        lists.some((list) => list.stages.some((stage) => stage.id === cmd.stageId && !stage.deleted));
      const started = holder === null && (cmd.stageId !== undefined ? stageIsKept : cmd.started === true);
      const item: Item = {
        ...decidedFiling.item,
        workspaceDecided: decidedFiling.item.workspaceDecided || holder !== null,
        ...(cmd.category !== undefined ? { category: cmd.category } : {}),
        ...(started ? { startedAt: cmd.issuedAt, stageId: stageIsKept ? (cmd.stageId ?? null) : null } : {}),
      };
      // An item belonging to no workspace shows in every workspace's Inbox, so
      // every workspace's snapshot is now stale - not only the one it was
      // captured from ("Capture something before you know which workspace it
      // belongs to", issue 165). The same sentinel a new type carries, read by
      // the stream in events.ts and by useServerEvents in the browser.
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);
      // An email the note follows (issue 2075), by the rule `follow_email` gives following, asked before anything is written: a
      // refusal is the capture's, so nothing is made. A resend whose Item is already made asks it of the Item as it stands.
      const follow = cmd.follows
        ? planFollowEmail(db, tenantId, getItem(db, tenantId, cmd.itemId) ?? item, { ...cmd.follows, itemId: cmd.itemId, workspaceId: cmd.workspaceId, issuedAt: cmd.issuedAt }, cmd.dueDate !== undefined)
        : null;
      if (follow?.everyWorkspaceSees) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        // A retried capture whose command ID was lost still may not duplicate the item.
        // `status` is the dead column being satisfied rather than used: it is
        // NOT NULL with a CHECK and nothing reads it (schema.ts).
        tx.insert(items).values({ ...asStored(item), status: DEAD_STATUS_VALUE }).onConflictDoNothing().run();
        for (const decided of filings) writeFiling(tx, tenantId, item.id, decided);
        // The parent's last child. A resend finds the Item made already, so holder is null and the one link stays.
        if (holder) putInside(tx, tenantId, holder.id, [item.id], cmd.issuedAt);
        // Last, over the Item as it is stored by then.
        if (follow && !follow.unchanged) {
          const stored = getItem(db, tenantId, item.id);
          if (stored) follow.write(tx, stored);
        } else if (follow && cmd.follows) {
          // A resend of a pick already applied: any address not held yet is still kept (issue 2169).
          gainAddresses(tx, tenantId, item.id, cmd.follows.addresses);
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'append_to_item': {
      const cmd = payload as CommandPayload<'append_to_item'>;
      // A dismissed Item is gone as far as adding to it goes; a finished one is not.
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || existing.deletedAt) throw new AdditionRefusedError(cmd.itemId);
      // Its additions are read wherever it is drawn (`listAdditionsInWorkspace`):
      // every Workspace while it belongs to none, and its own where that is not
      // the one it was captured in, which the envelope names.
      if (!existing.workspaceDecided || existing.workspaceId !== cmd.workspaceId) everyWorkspaceSees(commandRow);
      const { addition, item } = appendToItem(existing, cmd, tenantId);
      db.transaction((tx) => {
        // A resend whose command id was lost still writes one row.
        tx.insert(itemAdditions).values(addition).onConflictDoNothing().run();
        storeItem(tx, tenantId, item);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'move_item_to_panel': {
      const cmd = payload as CommandPayload<'move_item_to_panel'>;
      // Loaded here, decided in the domain (`decideMoveToPanel`): every refusal,
      // what settles the Item's Workspace and whether a routing is recorded.
      const named = cmd.panelId === null ? [] : (cmd.fromPanelIds ?? []);
      const facts = filingFactsFor(db, tenantId, cmd, named);
      const decided = refusedOrFiling(decideMoveToPanel(cmd, facts));
      // The Panels it leaves must take it off every list but the one it lands on ("One flow per Item", issue 1992): a
      // move naming too few of them is refused whole, so it never ends on two.
      if (facts.panel) {
        refuseASecondList(db, tenantId, facts.item!, [{ ...facts.panel, stageListId: facts.panel.stageListId ?? null }], decided.takesItOffPanels ? (decided.fromPanelIds ?? 'every') : []);
      }
      // The parents it leaves, which must be this Workspace's Items as put_inside's are; asked after the filing's own
      // refusals, and before anything is written, so a refused change leaves it inside them ("Drag to nest in Panels
      // and the Inbox", issue 1859). One it is not inside is left alone.
      const leaving = [...new Set(cmd.fromParentIds ?? [])];
      for (const parentId of leaving) {
        const from = getItem(db, tenantId, parentId);
        if (!from || from.deletedAt || from.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(parentId);
      }
      // It has just left every other workspace's Inbox, so their snapshots are
      // stale too - the same reason a capture with no workspace carries this.
      if (decided.workspaceSettled) everyWorkspaceSees(commandRow);
      // To the Inbox is out of every Item holding it too, or it would be in no list: whoever sends the move. A dismissed
      // one's row goes as well, or bringing that one back would take the Item out of the Inbox again.
      // Onto a Panel, out of the parents named that it is inside.
      const leftParents =
        cmd.panelId === null ? everyItemHolding(db, tenantId, cmd.itemId) : leaving.filter((parentId) => isInside(db, tenantId, parentId, cmd.itemId));

      db.transaction((tx) => {
        writeFiling(tx, tenantId, cmd.itemId, decided);
        for (const parentId of leftParents) takeOut(tx, tenantId, parentId, cmd.itemId, cmd.issuedAt);
        // After the take-out, so an Item with cards is asked about as the Inbox Item it now is.
        keepNoCardInTheInbox(tx, tenantId, [cmd.itemId], takeCardsOff, cmd.issuedAt);
        // A stage no Panel it is on offers any more goes with the Panel it left ("One flow per Item", issue 1991).
        settleOneFlow(tx, tenantId, [cmd.itemId]);
        tx.insert(commands).values(commandRow).run();
      });
      if (decided.decision) settledRouting = true;
      break;
    }
    case 'add_item_to_panel': {
      const cmd = payload as CommandPayload<'add_item_to_panel'>;
      // Reachable from every workspace while it belongs to none, and settled by
      // landing on a panel - exactly as a move, because putting an item on a
      // panel is putting it on a panel whichever of the two commands says so.
      const facts = filingFactsFor(db, tenantId, cmd, [], fromTheSource);
      const decided = refusedOrFiling(decideAddToPanel(cmd, facts));
      // One list at most ("One flow per Item", issue 1992): refused whole, but never where a source filed it, which
      // keeps the list the Item is on and says the Panel it skipped.
      if (fromTheSource) {
        const reason = secondListReason(db, tenantId, facts.item!, facts.panel ? [{ ...facts.panel, stageListId: facts.panel.stageListId ?? null }] : [], []);
        if (reason) {
          panelsSkipped.push(facts.panel!.name);
          db.insert(commands).values(commandRow).run();
          applied = false;
          break;
        }
      } else if (facts.panel) {
        refuseASecondList(db, tenantId, facts.item!, [{ ...facts.panel, stageListId: facts.panel.stageListId ?? null }], []);
      }
      if (decided.workspaceSettled) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        writeFiling(tx, tenantId, cmd.itemId, decided);
        tx.insert(commands).values(commandRow).run();
      });
      if (decided.decision) settledRouting = true;
      break;
    }
    case 'remove_item_from_panel': {
      const cmd = payload as CommandPayload<'remove_item_from_panel'>;
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item || item.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(cmd.itemId);
      const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);

      db.transaction((tx) => {
        // One row. What is left keeps the places it had: a gap in the numbering
        // is not a hole anybody can see, and renumbering would be an
        // arrangement nobody asked for.
        tx.delete(panelItems)
          .where(
            and(
              eq(panelItems.tenantId, tenantId),
              eq(panelItems.panelId, panel.id),
              eq(panelItems.itemId, cmd.itemId),
            ),
          )
          .run();
        keepNoCardInTheInbox(tx, tenantId, [cmd.itemId], takeCardsOff, cmd.issuedAt);
        settleOneFlow(tx, tenantId, [cmd.itemId]);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'add_children': {
      const cmd = payload as CommandPayload<'add_children'>;
      const parent = getItem(db, tenantId, cmd.parentId);
      // A dismissed one is gone until it is brought back, so nothing goes inside it, and it goes inside nothing.
      if (!parent || parent.deletedAt || !parent.workspaceDecided || parent.workspaceId !== cmd.workspaceId) {
        throw new ItemNotFoundError(cmd.parentId);
      }
      const children = cmd.childIds.map((id) => {
        const child = getItem(db, tenantId, id);
        // Another Workspace's Item is not one this Workspace can name, as on a Panel.
        if (!child || child.deletedAt || (child.workspaceDecided && child.workspaceId !== parent.workspaceId)) throw new ItemNotFoundError(id);
        return child;
      });
      const inside = ancestorsAmong(db, tenantId, parent.id, cmd.childIds);
      if (inside.length > 0) {
        const child = children.find((one) => one.id === inside[0])!;
        throw new ItemInsideItselfError(itemLabel(child), itemLabel(parent));
      }
      // One in every Inbox until now is this Workspace's from here, as filing settles it.
      const settling = children.filter((child) => !child.workspaceDecided);
      if (settling.length > 0) everyWorkspaceSees(commandRow);
      // A first filing of a note out of the Inbox is a choice Cockpit learns from, unless a source made it.
      const notes = fromTheSource ? [] : notesInTheInbox(db, tenantId, children, parent.id);
      db.transaction((tx) => {
        for (const child of settling) {
          // Through `decideWorkspace`, as filing settles one, so its stamp never goes backwards.
          const settled = decideWorkspace(child, parent.workspaceId, cmd.issuedAt);
          if (settled) settleWorkspace(tx, tenantId, child.id, settled);
        }
        putInside(tx, tenantId, parent.id, cmd.childIds, cmd.issuedAt);
        recordFilingChoices(tx, tenantId, 'parent', notes, cmd, parent.id);
        tx.insert(commands).values(commandRow).run();
      });
      if (notes.length > 0) settledRouting = true;
      break;
    }
    case 'put_inside': {
      const cmd = payload as CommandPayload<'put_inside'>;
      const parent = getItem(db, tenantId, cmd.parentId);
      if (!parent || parent.deletedAt || !parent.workspaceDecided || parent.workspaceId !== cmd.workspaceId) {
        throw new ItemNotFoundError(cmd.parentId);
      }
      const children = cmd.childIds.map((id) => {
        const child = getItem(db, tenantId, id);
        if (!child || child.deletedAt || (child.workspaceDecided && child.workspaceId !== parent.workspaceId)) throw new ItemNotFoundError(id);
        return child;
      });
      // What each leaves must be this Workspace's too, or the change names another's Items.
      for (const leave of cmd.leaves) {
        if (leave.panelId !== undefined) {
          panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, leave.panelId);
          continue;
        }
        const from = getItem(db, tenantId, leave.parentId!);
        if (!from || from.deletedAt || from.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(leave.parentId!);
      }
      const inside = ancestorsAmong(db, tenantId, parent.id, cmd.childIds);
      if (inside.length > 0) {
        const child = children.find((one) => one.id === inside[0])!;
        throw new ItemInsideItselfError(itemLabel(child), itemLabel(parent));
      }
      const stale = orderIsNotOfTheParent(db, tenantId, parent.id, cmd.childIds, cmd.order, finishedKeptAfter(new Date()));
      if (stale) throw new PanelOrderStaleError(stale);
      const settling = children.filter((child) => !child.workspaceDecided);
      if (settling.length > 0) everyWorkspaceSees(commandRow);
      const notes = fromTheSource ? [] : notesInTheInbox(db, tenantId, children, parent.id);
      db.transaction((tx) => {
        for (const child of settling) {
          const settled = decideWorkspace(child, parent.workspaceId, cmd.issuedAt);
          if (settled) settleWorkspace(tx, tenantId, child.id, settled);
        }
        for (const leave of cmd.leaves) {
          if (leave.panelId !== undefined) {
            tx.delete(panelItems)
              .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, leave.panelId), eq(panelItems.itemId, leave.itemId)))
              .run();
          } else {
            takeOut(tx, tenantId, leave.parentId!, leave.itemId, cmd.issuedAt);
          }
        }
        writeChildrenInOrder(tx, tenantId, parent.id, cmd.order, cmd.issuedAt);
        recordFilingChoices(tx, tenantId, 'parent', notes, cmd, parent.id);
        tx.insert(commands).values(commandRow).run();
      });
      if (notes.length > 0) settledRouting = true;
      break;
    }
    case 'remove_child': {
      const cmd = payload as CommandPayload<'remove_child'>;
      const parent = getItem(db, tenantId, cmd.parentId);
      if (!parent || parent.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(cmd.parentId);
      // Taken out already is what was asked, as a second remove from a Panel is.
      applied = isInside(db, tenantId, parent.id, cmd.childId);
      db.transaction((tx) => {
        if (applied) {
          takeOut(tx, tenantId, parent.id, cmd.childId, cmd.issuedAt);
          keepNoCardInTheInbox(tx, tenantId, [cmd.childId], takeCardsOff, cmd.issuedAt);
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'merge_items': {
      const cmd = payload as CommandPayload<'merge_items'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      // Into an Item that stays itself ("Merge: an Item merged into another…", issue 2090), however old the tab.
      if (cmd.into !== undefined) {
        const into = cmd.into;
        const named = (id: string) => {
          const one = getItem(db, tenantId, id);
          // Another Workspace's Item is not one this Workspace can name; one merged already is refused, as a second send.
          if (!one || one.deletedAt || (one.workspaceDecided && one.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(id);
          return one;
        };
        const target = named(into);
        const merged = cmd.originalIds.filter((id) => id !== into).map(named);
        const sourced = itemFromASource([target, ...merged]);
        if (sourced) throw new MergeRefusedError(itemLabel(sourced), sourced.source);
        if ([target, ...merged].some((one) => !one.workspaceDecided)) everyWorkspaceSees(commandRow);
        const mergedIds = merged.map((one) => one.id);
        // What each held goes inside the target, marked as its: never the target itself or an Item above it, which
        // would put an Item inside itself, and never another of those merged, which is dismissed with it.
        const aboveIt = new Set(ancestorsAmong(db, tenantId, target.id, itemChildrenHeldBy(db, tenantId, mergedIds)));
        const held = merged.map((one) => ({
          from: one.id,
          childIds: itemChildrenHeldBy(db, tenantId, [one.id]).filter((id) => !mergedIds.includes(id) && !aboveIt.has(id)),
        }));
        const words = mergedWords(db, tenantId, [target, ...merged]).filter((word) => word.from !== target.id);
        // Their words at the end of its description too, one block each ("Merge into an Item: the merged words show only
        // on the Details tab…", issue 2159), past what a description holds reaching Details only.
        const written = withBlocksAdded(target.description, merged.map(mergedBlock));
        const described = written.description !== target.description;
        descriptionFull = written.full;
        // A note merged into an Item out of the Inbox is a first filing, unless a source made it.
        const notes = fromTheSource ? [] : notesInTheInbox(db, tenantId, merged);
        const inTheInboxNow = [...mergedIds, ...itemChildrenHeldBy(db, tenantId, mergedIds)];
        // Ticked, the rewrite *Rewrite* asks for, of the description as the merge leaves it, its words at the end ("Merge into
        // an Item: a ticked rewrite is skipped without a word…", issue 2161): one row however many were merged, or why not.
        // Opened even where a rewrite of it is under way, since that one was asked about words this merge has just changed.
        const rewriteRow = cmd.rewrite === true ? (cmd.attemptId ?? uuidv7()) : null;
        if (rewriteRow !== null) {
          // None of the words fitted: nothing of the merge's to rewrite, and a row opened over the description as it was would
          // still be written after an Undo, which changes nothing.
          notRewritten = whyNotRewritten({ description: written.description, completedAt: target.completedAt }) ?? (described ? null : MERGED_WORDS_DID_NOT_FIT);
          // The row's id in the log only where this merge opened it, the Worker's where a tab of the release before named none:
          // Undo finds the rewrite this merge asked for by it, and never a row of the Item's that this merge did not open.
          const { attemptId: _named, ...logged } = cmd;
          commandRow.payload = JSON.stringify(notRewritten === null ? { ...logged, attemptId: rewriteRow } : logged);
        }
        db.transaction((tx) => {
          // Its children first, so a child already inside it keeps its own link, unmarked.
          for (const { from, childIds } of held) if (childIds.length > 0) putInside(tx, tenantId, target.id, childIds, cmd.issuedAt, from);
          for (const word of words) {
            tx.insert(itemAdditions)
              .values({ id: uuidv7(), tenantId, itemId: target.id, message: word.message, fromItemId: word.from, createdAt: word.createdAt })
              .run();
          }
          // Changed by the merge, so an edit of the description it held before is answered as stale. No longer what
          // Claude proposed either, as after a rewrite it was asked for: an edit of it now teaches nothing about how you
          // correct a proposal.
          if (described) {
            tx.update(items)
              .set({ description: written.description, updatedAt: neverBackwards(target.updatedAt, cmd.issuedAt), textsProposedAt: null, readings: null })
              .where(and(eq(items.tenantId, tenantId), eq(items.id, target.id)))
              .run();
          }
          for (const one of merged) {
            // Its files move, each remembering where from, as a Merge's always have.
            tx.update(attachments)
              .set({ itemId: target.id, movedFromItemId: sql`coalesce(${attachments.movedFromItemId}, ${one.id})` })
              .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, one.id)))
              .run();
            // Dismissed as merged, its Panels, parents and links kept for Undo to bring back.
            tx.update(items)
              .set({ deletedAt: cmd.issuedAt, updatedAt: neverBackwards(one.updatedAt, cmd.issuedAt), mergedIntoId: target.id })
              .where(and(eq(items.tenantId, tenantId), eq(items.id, one.id)))
              .run();
            recountHoldersOf(tx, tenantId, one.id);
            endTheOpenRun(tx, tenantId, one.id, cmd.issuedAt);
          }
          // They leave every whiteboard, and so does anything they held that is in the Inbox now; the target's cards stay.
          keepNoCardInTheInbox(tx, tenantId, inTheInboxNow, true, cmd.issuedAt);
          recordFilingChoices(tx, tenantId, 'merge', notes, cmd, into);
          // The words it is asked about are the row's before, which the job later writes only against.
          if (rewriteRow !== null && notRewritten === null) {
            queueRewriteAttempt(tx, {
              id: rewriteRow,
              tenantId,
              workspaceId: target.workspaceId,
              itemId: target.id,
              titleBefore: target.title,
              descriptionBefore: written.description,
              looksAt: 'rewrite',
              panelBeforeId: null,
              attemptedAt: commandRow.receivedAt,
            });
          }
          tx.insert(commands).values(commandRow).run();
        });
        if (notes.length > 0) settledRouting = true;
        if (rewriteRow !== null && notRewritten === null) rewriteAsked = { itemId: target.id, attemptId: rewriteRow };
        break;
      }
      // A resend whose command id was lost finds the Item made already, and merges nothing twice. Asked first: by then the originals are dismissed.
      if (getItem(db, tenantId, cmd.itemId)) {
        applied = false;
        db.insert(commands).values(commandRow).run();
        break;
      }
      const originals = cmd.originalIds.map((id) => {
        const original = getItem(db, tenantId, id);
        // Another Workspace's Item is not one this Workspace can name, as on a Panel.
        if (!original || original.deletedAt || (original.workspaceDecided && original.workspaceId !== cmd.workspaceId)) {
          throw new ItemNotFoundError(id);
        }
        return original;
      });
      const sourced = itemFromASource(originals);
      if (sourced) throw new MergeRefusedError(itemLabel(sourced), sourced.source);
      // One of them in every Inbox until now is this Workspace's from here, and gone from every Inbox.
      if (originals.some((original) => !original.workspaceDecided)) everyWorkspaceSees(commandRow);
      // Filed wherever any of them was, at the top as a capture's File on files it.
      const targets = panelsHeldBy(db, tenantId, cmd.originalIds).flatMap((id) => panelNamedFor(db, tenantId, cmd.workspaceId, id) ?? []);
      const { item, filings, skipped } = decideCaptureFiling(
        captureItem(
          { commandId: cmd.commandId, issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: cmd.itemId, message: cmd.description!, title: titleFromAnyTab(cmd.title!, originals, 'merge') },
          tenantId,
        ),
        cmd,
        targets,
      );
      panelsSkipped.push(...skipped.map((panel) => panel.name));
      // Inside what held them, unless that is one of the originals, which is dismissed with them.
      const parents = itemParentsHolding(db, tenantId, cmd.originalIds).filter((id) => !cmd.originalIds.includes(id));
      // What they held, the new Item holds: their children would otherwise fall back to the Inbox. Never one that
      // holds the new Item, which would put an Item inside itself.
      const aboveIt = new Set(parents.flatMap((parentId) => ancestorsAmong(db, tenantId, parentId, itemChildrenHeldBy(db, tenantId, cmd.originalIds))));
      const held = itemChildrenHeldBy(db, tenantId, cmd.originalIds).filter((id) => !cmd.originalIds.includes(id) && !aboveIt.has(id));
      const words = mergedWords(db, tenantId, originals);
      // The thumbnail goes with its file: the first original's that has one, in the order they are named.
      const thumbnail = originals.find((original) => original.thumbnailAttachmentId)?.thumbnailAttachmentId ?? null;
      db.transaction((tx) => {
        tx.insert(items).values({ ...asStored(item), status: DEAD_STATUS_VALUE, thumbnailAttachmentId: thumbnail }).run();
        // Filed where its originals were, by Cockpit and not by a person's choice, so nothing is learned from it.
        for (const decided of filings) writeFiling(tx, tenantId, item.id, { ...decided, decision: null });
        for (const parentId of parents) putInside(tx, tenantId, parentId, [item.id], cmd.issuedAt);
        if (held.length > 0) putInside(tx, tenantId, item.id, held, cmd.issuedAt);
        for (const word of words) {
          tx.insert(itemAdditions)
            .values({ id: uuidv7(), tenantId, itemId: item.id, message: word.message, fromItemId: word.from, createdAt: word.createdAt })
            .run();
        }
        for (const original of originals) {
          // Their files move, each remembering where from, and the original is dismissed as merged into it.
          // A file that came into the original by an earlier Merge keeps that trail, so undoing both finds it.
          tx.update(attachments)
            .set({ itemId: item.id, movedFromItemId: sql`coalesce(${attachments.movedFromItemId}, ${original.id})` })
            .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, original.id)))
            .run();
          // Its thumbnail stays on it while it is dismissed as merged: Undo brings its file back to it, which makes the
          // pointer right again, and bringing it back any other way drops a pointer at a file it no longer holds.
          tx.update(items)
            .set({ deletedAt: cmd.issuedAt, updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt), mergedIntoId: item.id })
            .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
            .run();
          recountHoldersOf(tx, tenantId, original.id);
          endTheOpenRun(tx, tenantId, original.id, cmd.issuedAt);
        }
        // Dismissed as merged, the originals leave every whiteboard; anything they held that the new Item does not is
        // in the Inbox now, and leaves too ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829).
        keepNoCardInTheInbox(tx, tenantId, [...cmd.originalIds, ...itemChildrenHeldBy(db, tenantId, cmd.originalIds)], true, cmd.issuedAt);
        // Combine names no Item it went into, so nothing is learned from it.
        tx.insert(commands).values(commandRow).run();
      });
      // Its description is written again from what the originals said, replacing the stitched one while that is Claude's.
      mergeRewriteAsked.add(item.id);
      break;
    }
    case 'unmerge_items': {
      const cmd = payload as CommandPayload<'unmerge_items'>;
      // A tab of the release before names the new Item its Merge into an Item never made ("Merge: an Item merged into
      // another…", issue 2090): the Item its originals went into is the one it means.
      const merged = getItem(db, tenantId, cmd.itemId) ?? mergedIntoOneOf(db, tenantId, cmd.originalIds);
      if (!merged || merged.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(cmd.itemId);
      // Merged into an Item that stays itself, rather than into one the Merge made: take back only what it gave.
      if (!madeByTheMerge(db, tenantId, merged, cmd.originalIds)) {
        applied = unmergeFromTheItem(db, tenantId, merged, cmd, commandRow);
        // It stays, without the words it gained: what it means and what to do with it are read again.
        if (applied) unmergedFrom = merged.id;
        break;
      }
      // Only what the trail on the row says went into this Item comes back, so a second send finds nothing to do.
      const back = db
        .select({ id: items.id, workspaceDecided: items.workspaceDecided, deletedAt: items.deletedAt, updatedAt: items.updatedAt })
        .from(items)
        .where(and(eq(items.tenantId, tenantId), inArray(items.id, cmd.originalIds), eq(items.mergedIntoId, merged.id)))
        .all();
      applied = back.length > 0;
      // Read before anything is written: what each was merged out of, for files that came in by an earlier Merge.
      const earlier = new Map(back.map((original) => [original.id, mergedAwayInto(db, tenantId, original.id)]));
      // The run the Merge ended, as Undo of a Dismiss brings it back.
      const reopened = back.flatMap((original) => runEndedWith(db, tenantId, original.id, original.deletedAt));
      if (back.some((original) => !original.workspaceDecided)) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        if (applied) {
          for (const original of back) {
            tx.update(attachments)
              .set({ itemId: original.id, movedFromItemId: null })
              .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, merged.id), eq(attachments.movedFromItemId, original.id)))
              .run();
            // Files the original held through an earlier Merge go back to it still carrying that trail.
            const before = earlier.get(original.id) ?? [];
            if (before.length > 0) {
              tx.update(attachments)
                .set({ itemId: original.id })
                .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, merged.id), inArray(attachments.movedFromItemId, before)))
                .run();
            }
            tx.delete(itemAdditions)
              .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, merged.id), eq(itemAdditions.fromItemId, original.id)))
              .run();
            tx.update(items)
              .set({ deletedAt: null, updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt), mergedIntoId: null })
              .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
              .run();
            // Its kept thumbnail, where its file was removed from the merged Item meanwhile.
            dropThumbnailNotHeld(tx, tenantId, original.id);
            recountHoldersOf(tx, tenantId, original.id);
            // Back on the whiteboards the Merge took it off ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829).
            if (original.deletedAt) putBack(tx, tenantId, { itemIds: [original.id], stampedAt: original.deletedAt });
          }
          // The Item the Merge made is dismissed, not erased, as every Item is; a thumbnail whose file went back goes with it.
          tx.update(items)
            .set({ deletedAt: cmd.issuedAt, updatedAt: cmd.issuedAt })
            .where(and(eq(items.tenantId, tenantId), eq(items.id, merged.id), isNull(items.deletedAt)))
            .run();
          dropThumbnailNotHeld(tx, tenantId, merged.id);
          recountHoldersOf(tx, tenantId, merged.id);
          endTheOpenRun(tx, tenantId, merged.id, cmd.issuedAt);
          // It leaves every whiteboard, and so does anything it held that is in the Inbox now.
          keepNoCardInTheInbox(tx, tenantId, [merged.id, ...itemChildrenHeldBy(db, tenantId, [merged.id])], true, cmd.issuedAt);
          for (const runId of reopened) {
            tx.update(agentRuns)
              .set({ endedAt: null })
              .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
              .run();
          }
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'split_item': {
      const cmd = payload as CommandPayload<'split_item'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      const original = getItem(db, tenantId, cmd.itemId);
      // Another Workspace's Item is not one this Workspace can name, as on a Panel.
      if (!original || original.deletedAt || (original.workspaceDecided && original.workspaceId !== cmd.workspaceId)) {
        throw new ItemNotFoundError(cmd.itemId);
      }
      // A resend whose command id was lost finds the Items made already, and splits nothing twice.
      if (getItem(db, tenantId, cmd.children[0]!.itemId)) {
        applied = false;
        db.insert(commands).values(commandRow).run();
        break;
      }
      const additionRows = db
        .select({ id: itemAdditions.id, message: itemAdditions.message, createdAt: itemAdditions.createdAt })
        .from(itemAdditions)
        .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, original.id)))
        .all();
      const fileRows = db
        .select({ id: attachments.id, filename: attachments.filename, contentType: attachments.contentType })
        .from(attachments)
        .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, original.id)))
        .all();
      const blocks = new Map(splitBlocksOf(original, additionRows, fileRows).map((block) => [block.id, block]));
      // The blocks named are the ones the dialog drew from these words, or none of this is what was asked.
      const keptIds = cmd.originalBlockIds;
      if (
        (original.description ?? '') !== cmd.was ||
        cmd.children.some((child) => child.blockIds.some((id) => !blocks.has(id))) ||
        (keptIds ?? []).some((id) => !blocks.has(id))
      ) {
        throw new SplitRefusedError(itemLabel(original));
      }
      const taken = new Set(cmd.children.flatMap((child) => child.blockIds));
      // What the dialog showed the original holding, in its order. A paragraph named nowhere would be lost, so it is refused.
      const named = new Set([...taken, ...(keptIds ?? [])]);
      if (keptIds && [...blocks.values()].some((block) => block.kind === 'paragraph' && !named.has(block.id))) throw new SplitRefusedError(itemLabel(original));
      const kept = keptIds
        ? keptIds.map((id) => blocks.get(id)!).filter((block) => block.kind === 'paragraph')
        : [...blocks.values()].filter((block) => block.kind === 'paragraph' && !taken.has(block.id));
      const noteOrder = [...blocks.values()].filter((block) => block.kind === 'paragraph' && !taken.has(block.id));
      const made = cmd.children.map((child) => {
        const mine = child.blockIds.map((id) => blocks.get(id)!);
        return {
          id: child.itemId,
          // Its own, as a capture's, under the title shown. A part holding no words makes an Item holding its title.
          item: {
            ...captureItem(
              { commandId: cmd.commandId, issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: child.itemId, message: wordsOfBlocks(mine) || child.title, title: child.title },
              tenantId,
            ),
            // The title is final as shown, so both texts are settled and no clean-up may replace them.
            textsSettledAt: cmd.issuedAt,
          },
          additionIds: mine.filter((block) => block.kind === 'addition').map((block) => block.id.slice('a-'.length)),
          attachmentIds: mine.filter((block) => block.kind === 'attachment').map((block) => block.id.slice('f-'.length)),
        };
      });
      const paragraphsTaken = [...blocks.values()].some((block) => block.kind === 'paragraph' && taken.has(block.id));
      // The original's words are also written again where it keeps paragraphs in another order than the note's: it received one from a part, dropped above one of its own.
      const reordered = kept.length !== noteOrder.length || kept.some((block, at) => block.id !== noteOrder[at]!.id);
      // One in every Inbox until now is this Workspace's from here, as filing settles it.
      const settled = original.workspaceDecided ? null : decideWorkspace(original, cmd.workspaceId, cmd.issuedAt);
      if (!original.workspaceDecided) everyWorkspaceSees(commandRow);
      // Beside: where the original is, through the same tables as a Merge's Item. Inside, and absent from an older tab: inside the original.
      const beside = cmd.placement === 'beside';
      const holders = beside ? itemParentsHolding(db, tenantId, [original.id]) : [];
      const onPanels = beside ? panelsHeldBy(db, tenantId, [original.id]).flatMap((id) => panelNamedFor(db, tenantId, cmd.workspaceId, id) ?? []) : [];
      const panelOrders = new Map<string, FilingRow[]>();
      if (onPanels.length > 0) {
        // The last of the parts first, each at the top of every Panel, so the Items end in the order shown above what was there.
        let held = onPanels;
        for (const child of [...made].reverse()) {
          const { filings, skipped } = decideCaptureFiling(child.item, cmd, held);
          for (const decided of filings) {
            if (!decided.panelId) continue;
            panelOrders.set(decided.panelId, decided.rows);
            held = held.map((panel) => (panel.id === decided.panelId ? { ...panel, held: decided.rows } : panel));
          }
          if (child === made[made.length - 1]) panelsSkipped.push(...skipped.map((panel) => panel.name));
        }
      }
      db.transaction((tx) => {
        for (const child of made) {
          // Inside, filed on no Panel: inside the original, which is where the Inbox rule and the Panel it is on look for them.
          tx.insert(items).values({ ...asStored(child.item), status: DEAD_STATUS_VALUE }).run();
        }
        if (settled) settleWorkspace(tx, tenantId, original.id, settled);
        if (!beside) putInside(tx, tenantId, original.id, made.map((child) => child.id), cmd.issuedAt);
        for (const parentId of holders) putInside(tx, tenantId, parentId, made.map((child) => child.id), cmd.issuedAt);
        // Filed by Cockpit for Items it made, so nothing is learned from it.
        writePanelOrders(tx, tenantId, [...panelOrders].map(([panelId, rows]) => ({ panelId, rows })));
        for (const child of made) {
          // In batches, as no statement binds more than 100 values: a card may hold every Addition and file an Item has.
          for (const ids of inBatchesOf(child.additionIds, 3)) {
            tx.update(itemAdditions)
              .set({ itemId: child.id })
              .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, original.id), inArray(itemAdditions.id, ids)))
              .run();
          }
          for (const ids of inBatchesOf(child.attachmentIds, 3)) {
            tx.update(attachments)
              .set({ itemId: child.id })
              .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, original.id), inArray(attachments.id, ids)))
              .run();
          }
          // The picture that stood for the original stands for the Item it now sits on, and the original no longer points at a file it lacks.
          if (original.thumbnailAttachmentId && child.attachmentIds.includes(original.thumbnailAttachmentId)) {
            tx.update(items).set({ thumbnailAttachmentId: original.thumbnailAttachmentId }).where(and(eq(items.tenantId, tenantId), eq(items.id, child.id))).run();
            tx.update(items).set({ thumbnailAttachmentId: null }).where(and(eq(items.tenantId, tenantId), eq(items.id, original.id))).run();
          }
        }
        // The original's description is the person's from here: Claude's clean-up may not replace it.
        tx.update(items)
          .set({ textsSettledAt: original.textsSettledAt ?? cmd.issuedAt, updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt) })
          .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
          .run();
        if (paragraphsTaken || reordered) {
          // What no part took stays, and is the person's own from here: Claude's clean-up may not read it back over the words that left.
          tx.update(items)
            .set({
              description: kept.length === 0 ? null : wordsOfBlocks(kept),
              updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt),
            })
            .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      // The words the Split left, for the tidy the route queues from them: never read back later, when an Undo may have changed them.
      splitTexts = [
        { itemId: original.id, description: paragraphsTaken || reordered ? (kept.length === 0 ? null : wordsOfBlocks(kept)) : (original.description ?? null) },
        ...made.map((child) => ({ itemId: child.id, description: child.item.description ?? null })),
      ];
      break;
    }
    case 'unsplit_item': {
      const cmd = payload as CommandPayload<'unsplit_item'>;
      const original = getItem(db, tenantId, cmd.itemId);
      if (!original || (original.workspaceDecided && original.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      // Only a Split whose Items are all still there comes apart, so a second send finds nothing to do, and an Item
      // dismissed since is not left holding words the original is given back. Where each is now does not
      // matter: the guard follows the text, not the place, so one moved to another Panel or taken out is dismissed too.
      // A part of this Split is whatever this original's own Split made, whatever it holds now, so an Item the Split never made cannot be named
      // here. The Split's command was received after its Items were created (createdAt is its issuedAt), so the log is read from a day before the
      // oldest of them (a day of margin for a clock that runs behind), over the (tenant, received_at) index: one bounded read per Undo, never the whole log.
      const createdAts = cmd.children.flatMap((child) => getItem(db, tenantId, child.itemId)?.createdAt ?? []);
      const madeHere = new Set<string>();
      const createdAtOf = new Map(cmd.children.map((child) => [child.itemId, getItem(db, tenantId, child.itemId)?.createdAt]));
      if (createdAts.length > 0) {
        const since = new Date(Date.parse(createdAts.reduce((a, b) => (a < b ? a : b))) - 24 * 60 * 60 * 1000).toISOString();
        const splits = db
          .select({ payload: commands.payload, issuedAt: commands.issuedAt })
          .from(commands)
          .where(and(eq(commands.tenantId, tenantId), gte(commands.receivedAt, since), eq(commands.name, 'split_item')))
          .all();
        for (const row of splits) {
          const split = JSON.parse(row.payload) as { itemId?: string; children?: { itemId: string }[] };
          if (split.itemId === original.id) {
            // A Split's Items are born at its issuedAt: a resent Split that made nothing is logged too, and names Items it did not make.
            for (const part of split.children ?? []) if (createdAtOf.get(part.itemId) === row.issuedAt) madeHere.add(part.itemId);
          }
        }
      }
      const back = cmd.children.filter((child) => {
        const one = getItem(db, tenantId, child.itemId);
        if (one === null || one.deletedAt !== null) return false;
        if (!madeHere.has(child.itemId)) return false;
        const gave = child.additionIds.length + child.attachmentIds.length;
        let holds = 0;
        for (const ids of inBatchesOf(child.additionIds, 3)) {
          holds += db
            .select({ id: itemAdditions.id })
            .from(itemAdditions)
            .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, child.itemId), inArray(itemAdditions.id, ids)))
            .all().length;
        }
        for (const ids of inBatchesOf(child.attachmentIds, 3)) {
          holds += db
            .select({ id: attachments.id })
            .from(attachments)
            .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, child.itemId), inArray(attachments.id, ids)))
            .all().length;
        }
        return holds === gave;
      });
      applied = back.length === cmd.children.length;
      // A child's thumbnail that is a file going back: it is cleared there, and handed to the original if that has none.
      const goingBack = back.flatMap((child) => {
        const held = getItem(db, tenantId, child.itemId)?.thumbnailAttachmentId;
        return held && child.attachmentIds.includes(held) ? [{ child: child.itemId, file: held }] : [];
      });
      const thumbnailBack = !original.thumbnailAttachmentId ? (goingBack[0] ?? null) : null;
      if (applied && !original.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        if (applied) {
          for (const child of back) {
            for (const ids of inBatchesOf(child.additionIds, 3)) {
              tx.update(itemAdditions)
                .set({ itemId: original.id })
                .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, child.itemId), inArray(itemAdditions.id, ids)))
                .run();
            }
            for (const ids of inBatchesOf(child.attachmentIds, 3)) {
              tx.update(attachments)
                .set({ itemId: original.id })
                .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, child.itemId), inArray(attachments.id, ids)))
                .run();
            }
            // Dismissed, not erased, as every Item is.
            tx.update(items)
              .set({ deletedAt: cmd.issuedAt, updatedAt: cmd.issuedAt })
              .where(and(eq(items.tenantId, tenantId), eq(items.id, child.itemId), isNull(items.deletedAt)))
              .run();
            recountHoldersOf(tx, tenantId, child.itemId);
            endTheOpenRun(tx, tenantId, child.itemId, cmd.issuedAt);
          }
          // Dismissed, they leave every whiteboard, and so does anything they held that is in the Inbox now ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829).
          const gone = back.map((child) => child.itemId);
          keepNoCardInTheInbox(tx, tenantId, [...gone, ...itemChildrenHeldBy(db, tenantId, gone)], true, cmd.issuedAt);
          for (const gone of goingBack) {
            tx.update(items).set({ thumbnailAttachmentId: null }).where(and(eq(items.tenantId, tenantId), eq(items.id, gone.child))).run();
          }
          if (thumbnailBack) {
            tx.update(items).set({ thumbnailAttachmentId: thumbnailBack.file }).where(and(eq(items.tenantId, tenantId), eq(items.id, original.id))).run();
          }
          // The words come back only where the original still reads as the Split left it, or as this Split's own tidy left it: an edit since is the person's.
          if ((original.description ?? null) === cmd.kept || readsAsItsTidyLeftIt(db, tenantId, original, cmd.kept)) {
            tx.update(items)
              .set({ description: cmd.description, updatedAt: neverBackwards(original.updatedAt, cmd.issuedAt) })
              .where(and(eq(items.tenantId, tenantId), eq(items.id, original.id)))
              .run();
          }
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'combine_under_new_parent': {
      const cmd = payload as CommandPayload<'combine_under_new_parent'>;
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      const children = cmd.childIds.map((id) => {
        const child = getItem(db, tenantId, id);
        // Another Workspace's Item is not one this Workspace can name, as on a Panel.
        if (!child || child.deletedAt || (child.workspaceDecided && child.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(id);
        return child;
      });
      // A resend whose command id was lost finds the parent made already, and holds nothing twice.
      if (getItem(db, tenantId, cmd.parentId) || getPanel(db, tenantId, cmd.parentId)) {
        applied = false;
        db.insert(commands).values(commandRow).run();
        break;
      }
      // What each leaves must be this Workspace's too, as for `put_inside` ("Panels: Items put inside a parent stay where
      // they were", issue 1876). Checked after the resend above, which has nothing left to leave.
      const leaves = cmd.leaves ?? [];
      for (const leave of leaves) {
        if (leave.panelId !== undefined) {
          panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, leave.panelId);
          continue;
        }
        const from = getItem(db, tenantId, leave.parentId!);
        if (!from || from.deletedAt || from.workspaceId !== cmd.workspaceId) throw new ItemNotFoundError(leave.parentId!);
      }
      const settling = children.filter((child) => !child.workspaceDecided);
      if (settling.length > 0) everyWorkspaceSees(commandRow);
      const settleChildren = (tx: InATransaction) => {
        for (const child of settling) {
          // Through `decideWorkspace`, as filing settles one, so its stamp never goes backwards.
          const settled = decideWorkspace(child, cmd.workspaceId, cmd.issuedAt);
          if (settled) settleWorkspace(tx, tenantId, child.id, settled);
        }
      };
      const title = titleFromAnyTab(cmd.title, children, 'parent');
      // Its description is only what was typed under *Anything to add?*, or none; the message a capture keeps is that or the title.
      const description = descriptionFromAnyTab(cmd.description);
      const story = description ?? title;
      // Where the first Item is ("Brainstorming: a Panel is an Item nobody can open", issue 1846). From a Panel: a new
      // Item filed on it, as a row there. From inside an Item: inside that Item too. From the Inbox: an Item filed
      // nowhere, so it stays in the Inbox holding them. A Dashboard an older tab names makes no Panel: a Panel is
      // never an Item.
      const nested = cmd.panelId === null ? null : panelNamedFor(db, tenantId, cmd.workspaceId, cmd.panelId);
      if (cmd.panelId !== null && !nested) throw new PanelNotFoundError(cmd.panelId);
      const { item, filings, skipped } = decideCaptureFiling(
        captureItem({ commandId: cmd.commandId, issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: cmd.parentId, message: story, title }, tenantId),
        cmd,
        nested ? [nested] : [],
      );
      panelsSkipped.push(...skipped.map((panel) => panel.name));
      // On a Panel it takes the first Item's place there, not the top: the Panel's whole order is written with it (issue 1876).
      for (const decided of filings) {
        // Only where the first Item leaves it: one that stays keeps its place, and the new parent goes where it always went.
        if (!leaves.some((leave) => leave.itemId === cmd.childIds[0] && leave.panelId === decided.panelId)) continue;
        const first = decided.rows.slice().sort((a, b) => a.position - b.position);
        const at = first.findIndex((row) => row.itemId === cmd.childIds[0]);
        if (at < 0) continue;
        const own = first.findIndex((row) => row.itemId === cmd.parentId);
        const placed = first.splice(own, 1)[0]!;
        first.splice(at, 0, placed);
        first.forEach((row, position) => {
          row.position = position;
        });
        decided.rows = first;
      }
      // Filed on no Panel (none named, or one that takes no Items), but the first Item is inside an Item: the new parent
      // goes inside that one, beside it, decided here from the stored rows, not sent. The first by when the first Item
      // was put inside it (`itemParentsHolding`), which passes over a dismissed one; also over a
      // finished one, which no list draws, one in another Workspace, and one that is, or sits inside, an Item going
      // into the new parent, which would put an Item inside itself. None left: the Inbox.
      // The one the first Item leaves, where it names one, since it was picked in that parent's list (issue 1876).
      const leftByFirst = leaves.find((leave) => leave.itemId === cmd.childIds[0] && leave.parentId !== undefined)?.parentId;
      const beside = (id: string) => {
        const holder = getItem(db, tenantId, id);
        return holder?.workspaceId === cmd.workspaceId && !holder.completedAt && ancestorsAmong(db, tenantId, id, cmd.childIds).length === 0;
      };
      const besideFirst =
        filings.length > 0
          ? undefined
          : leftByFirst && beside(leftByFirst)
            ? leftByFirst
            : itemParentsHolding(db, tenantId, cmd.childIds.slice(0, 1)).find(beside);
      db.transaction((tx) => {
        tx.insert(items).values({ ...asStored(item), description, status: DEAD_STATUS_VALUE }).run();
        // Filed by Cockpit for an Item it made, so nothing is learned from it (Combine's own dialog records nothing).
        for (const decided of filings) writeFiling(tx, tenantId, item.id, { ...decided, decision: null });
        if (besideFirst) {
          putInside(tx, tenantId, besideFirst, [item.id], cmd.issuedAt);
          // In the first Item's place inside it, rather than at the end (issue 1876).
          const held = tx
            .all<{ child_id: string }>(
              sql`SELECT child_id FROM item_children WHERE tenant_id = ${tenantId} AND parent_id = ${besideFirst} AND deleted_at IS NULL
                    AND child_id <> ${item.id} ORDER BY position, created_at`,
            )
            .map((row) => row.child_id);
          const at = held.indexOf(cmd.childIds[0]!);
          const leavesIt = leaves.some((leave) => leave.itemId === cmd.childIds[0] && leave.parentId === besideFirst);
          if (leavesIt && at >= 0) writeChildrenInOrder(tx, tenantId, besideFirst, [...held.slice(0, at), item.id, ...held.slice(at)], cmd.issuedAt);
        }
        settleChildren(tx);
        putInside(tx, tenantId, item.id, cmd.childIds, cmd.issuedAt);
        // Each Item gone from what it left, as a drop onto a row takes it (issue 1876).
        for (const leave of leaves) {
          if (leave.panelId !== undefined) {
            tx.delete(panelItems)
              .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, leave.panelId), eq(panelItems.itemId, leave.itemId)))
              .run();
          } else {
            takeOut(tx, tenantId, leave.parentId!, leave.itemId, cmd.issuedAt);
          }
        }
        // Made from an opened whiteboard: the new parent's card goes where the first Item's is (issue 1830). A tab of
        // the release before names a Dashboard instead of the Panel, and nothing is placed for it (issue 1917).
        if (cmd.onBoard?.panelId) {
          placeCombinedParent(tx, tenantId, {
            workspaceId: cmd.workspaceId,
            panelId: cmd.onBoard.panelId,
            cardId: cmd.onBoard.cardId,
            parentId: item.id,
            childIds: cmd.childIds,
            at: cmd.issuedAt,
          });
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'associate': {
      const cmd = payload as CommandPayload<'associate'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      // Its associations are read in every workspace the item is drawn in, so
      // for one that belongs to none that is all of them.
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        if (cmd.remove) {
          tx.delete(associations)
            .where(and(eq(associations.tenantId, tenantId), eq(associations.id, cmd.associationId)))
            .run();
        } else {
          tx.insert(associations)
            .values(associationFromCommand(cmd, tenantId))
            .onConflictDoNothing()
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'propose_item_texts': {
      const cmd = payload as CommandPayload<'propose_item_texts'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      // The same 404 every other command that names an item answers with, and
      // it is the ordinary case here rather than a caller's mistake: the job
      // that sends this carries an item id from minutes ago, and the item may
      // have been dismissed and erased, or may belong to another account
      // entirely - in which case this read simply matches no row, because every
      // query filters on the account ("Clean up a captured note into a clear
      // title and a fuller message", issue 296).
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      // An item belonging to no workspace is drawn in every workspace's Inbox,
      // so the two texts a row shows changing is a change every open tab has to
      // hear about, not only the one the envelope names.
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      // Never onto an Item a Merge into an Item holds as it is (`heldByAMerge`).
      const updated = heldByAMerge(db, tenantId, existing.id) ? null : applyProposedTexts(existing, cmd);
      if (updated === null) {
        // The texts are somebody's own now, or a merge holds them, so there is nothing to write. The
        // command is still logged, which is what makes a redelivery of this
        // same job a replay rather than a second decision.
        //
        // **The read that refused it cannot go stale before the write.**
        // `runCommand` is synchronous end to end and a Durable Object runs one
        // thing at a time (see this function's own note about `db.transaction`),
        // so the read above and the write below are one indivisible step: an
        // edit made while the model was thinking is already here, and one made
        // after this waits until it is done.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          // Both source columns, as the capture above (`asStored`, domain/items.ts).
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'read_pasted_link': {
      const cmd = payload as CommandPayload<'read_pasted_link'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      // The same 404, for the reason `propose_item_texts` above gives.
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      // Decided against the Item as it stands, in the same step as the write
      // (see `propose_item_texts` above): an Item that is no longer an Own note
      // - read already by a delivery before this one - is left as it is, and
      // the command logged so a redelivery is a replay ("Read pasted Teams
      // links", issue 1755).
      // Never onto an Item a Merge into an Item holds as it is (`heldByAMerge`).
      const read = heldByAMerge(db, tenantId, existing.id) ? null : applyPastedLinkRead(existing, cmd);
      if (read === null) {
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          storeItem(tx, tenantId, read);
          tx.insert(commands).values(commandRow).run();
        });
        // Decided against the Item as it stood here, not as the job read it
        // before asking the model, so an edit made meanwhile is reported.
        textsWritten = existing.textsSettledAt === null;
      }
      break;
    }
    case 'propose_item_panel': {
      const cmd = payload as CommandPayload<'propose_item_panel'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      // The same 404 every other command naming an item answers with, and the
      // ordinary case here rather than a caller's mistake - the job that sends
      // this carries an item id from minutes ago ("Propose where a captured
      // note belongs, without filing it there", issue 298).
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      // A withdrawal names no Panel to look up - `null` is the answer itself,
      // not something to resolve ("Re-propose the rest of the inbox the
      // moment you file one", issue 300).
      const panel = cmd.panelId ? liveDestinationPanel(db, tenantId, existing.workspaceId, cmd.panelId) : null;
      // Settling a routing is filing it, so an Item already on some Panel has
      // already answered the question this proposes - by hand, or by taking an
      // earlier proposal - and there is nothing left to overwrite, a
      // withdrawal included: it too would misattribute a live filing to a
      // decision that already happened.
      const usable = (cmd.panelId === null || panel !== null) && !isItemFiled(db, tenantId, cmd.itemId);

      if (!usable) {
        // Discarded, not refused: nothing a queued job sent is a mistake worth
        // reporting to anybody, and the command is still logged so a
        // redelivery of the same job is a replay rather than a second
        // decision.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        const updated = applyProposedPanel(existing, cmd);
        db.transaction((tx) => {
          // Both source columns, as the capture above (`asStored`, domain/items.ts).
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'propose_filing_suggestions': {
      const cmd = payload as CommandPayload<'propose_filing_suggestions'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      // The same 404 `propose_item_panel` answers with: the job carries an id from minutes ago.
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      // An Item already on a Panel, or put inside another Item, has answered what these suggest, so nothing is written, discarded as a stale Panel proposal is.
      const inTheInbox = (db.get<{ inbox: number }>(sql`SELECT (${withNoLiveParent(tenantId, cmd.itemId)}) AS inbox`)?.inbox ?? 1) === 1;
      if (isItemFiled(db, tenantId, cmd.itemId) || !inTheInbox || !couldStillBeActedOn(existing)) {
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        const updated = applyFilingSuggestions(existing, suggestionsThatCouldBeDone(db, tenantId, existing, cmd.suggestions));
        db.transaction((tx) => {
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    // The parent story is gone ("Parent story: Claude rewrites a parent's description from its children…", issue 2084): a tab on an
    // older release still sends these, and each is accepted and changes nothing, so it needs a reload and not an error.
    case 'set_keeps_story':
    case 'rewrite_story':
    case 'use_story':
    case 'keep_my_story': {
      db.insert(commands).values(commandRow).run();
      applied = false;
      break;
    }
    case 'tidy_description': {
      const cmd = payload as CommandPayload<'tidy_description'>;
      const holder = getItem(db, tenantId, cmd.itemId);
      // The same 404, for the reason `propose_item_texts` above gives: an Item an Undo dismissed since is not written to.
      if (!holder || holder.deletedAt) throw new ItemNotFoundError(cmd.itemId);
      if (!holder.workspaceDecided) everyWorkspaceSees(commandRow);
      // Only the words the tidy was asked about: whatever was typed since stays, and the title is never in it.
      if ((holder.description ?? null) !== cmd.was || holder.description === cmd.description) {
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        textsWritten = true;
        db.transaction((tx) => {
          storeItem(tx, tenantId, { ...holder, description: cmd.description, textsProposedAt: null, readings: null });
          // In the same change as the words, so an Undo that finds these words finds the row that says they are the tidy's.
          recordRewriteOutcome(tx, tenantId, cmd.attemptId, {
            status: 'rewritten',
            message: cmd.said ?? 'tidied the description, keeping what it says',
            titleAfter: holder.title,
            descriptionAfter: cmd.description,
          });
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'settle_a_rewrite': {
      const cmd = payload as CommandPayload<'settle_a_rewrite'>;
      // Logged with the row it settles, so the stream announces the end of a rewrite that wrote nothing: no change to the Item says so.
      db.transaction((tx) => {
        recordRewriteOutcome(tx, tenantId, cmd.attemptId, { status: cmd.status, message: cmd.message, unlessRewritten: true });
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'ask_for_a_rewrite': {
      const cmd = payload as CommandPayload<'ask_for_a_rewrite'>;
      const holder = getItem(db, tenantId, cmd.itemId);
      // Not found for an Item that is gone, and for one a Workspace of another does not hold, as it is where it is read.
      if (!holder || holder.deletedAt || (holder.workspaceDecided && holder.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      if (!holder.workspaceDecided) everyWorkspaceSees(commandRow);
      notRewritten = whyNotRewritten(holder) ?? null;
      const since = new Date(Date.parse(commandRow.receivedAt) - REWRITE_OPEN_FOR_MS).toISOString();
      // Nothing opened where it may not be, or where a rewrite of it is under way: two asks a few seconds apart cost one call.
      if (notRewritten !== null || descriptionRewriteUnderWay(db, tenantId, cmd.itemId, since)) {
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          // The words it is asked about are the row's before, which the job later writes only against.
          queueRewriteAttempt(tx, {
            id: cmd.attemptId,
            tenantId,
            workspaceId: holder.workspaceId,
            itemId: holder.id,
            titleBefore: holder.title,
            descriptionBefore: holder.description,
            looksAt: 'rewrite',
            panelBeforeId: null,
            attemptedAt: commandRow.receivedAt,
          });
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'propose_story': {
      const cmd = payload as CommandPayload<'propose_story'>;
      const holder = getItem(db, tenantId, cmd.itemId);
      // The same 404, for the reason `propose_item_texts` above gives: the Item may be gone since the job read it.
      if (!holder || holder.deletedAt) throw new ItemNotFoundError(cmd.itemId);
      if (!holder.workspaceDecided) everyWorkspaceSees(commandRow);
      // Asked for by a Merge into it (issue 2090): yours or not, while it still says what it said then and the Merge stands.
      const updated = cmd.asked ? applyAskedRewrite(db, tenantId, holder, cmd.story, cmd.asked) : applyProposedStory(holder, cmd.story);
      if (updated === null) {
        // Nothing to say that is not said, and still logged: a redelivery of this job is a replay.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        textsWritten = true;
        db.transaction((tx) => {
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    // Cockpit no longer remembers sentences ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2143): a tab on an
    // older release still sends these, and each is accepted and changes nothing, so it needs a reload and not an error.
    case 'remember_sentence':
    case 'edit_remembered_sentence':
    case 'delete_remembered_sentence': {
      db.insert(commands).values(commandRow).run();
      applied = false;
      break;
    }
    case 'propose_item_fields': {
      const cmd = payload as CommandPayload<'propose_item_fields'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      // The same 404, for the reason `propose_item_texts` above gives.
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      // Decided here, against the Item as it stands, for the reason
      // `propose_item_texts` gives: a priority the person set while the model
      // was reading is already here, and one set after this waits for it.
      const proposed = applyProposedFields(
        existing,
        cmd,
        // Live at the moment of writing, whatever it was when the model was
        // shown its name ("Settle an Any workspace capture in the workspace you
        // name", issue 1078).
        cmd.settleInWorkspaceId !== undefined && !!getWorkspace(db, tenantId, cmd.settleInWorkspaceId),
        // A date still the one its connection gave is open to the reading
        // (issue 1409).
        givenDueDateOf(db, tenantId, cmd.itemId),
      );
      // The Panels the note named, filed on in the same act as the Workspace
      // it settles, each checked as it stands now ("File a capture on the
      // panels you name, read from the spoken path", issue 1116).
      const settledItem = proposed?.item ?? existing;
      const filed =
        cmd.fileOnPanelIds === undefined || cmd.fileOnPanelIds.length === 0
          ? null
          : decideFilingWhereSaid(
              settledItem,
              cmd,
              cmd.fileOnPanelIds.map((panelId) => panelNamedFor(db, tenantId, settledItem.workspaceId, panelId)),
              // Inside an Item counts as filed, as for a move to a Panel: only a note in the Inbox files for the first time.
              isItemFiled(db, tenantId, cmd.itemId) || !isInTheInbox(db, tenantId, cmd.itemId),
            );
      if (filed !== null) panelsSkipped.push(...filed.skipped.map((panel) => panel.name));
      if (proposed === null && filed === null) {
        // Logged all the same, so a redelivery is a replay.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          if (proposed !== null) {
            storeItem(tx, tenantId, proposed.item);
          }
          if (filed !== null) writeFilingWhereSaid(tx, tenantId, cmd.itemId, filed);
          tx.insert(commands).values(commandRow).run();
        });
        fieldsSet = {
          ...(proposed?.set ?? {}),
          ...(filed === null ? {} : { filedOnPanelIds: filed.panels.map((panel) => panel.panelId) }),
        };
        if (filed !== null) settledRouting = true;
      }
      break;
    }
    case 'set_duplicate_settled': {
      const cmd = payload as CommandPayload<'set_duplicate_settled'>;
      // Both items, because a pair is a fact about two of them and either one
      // may be the one this command was sent from (`ItemForm.tsx`'s "Not a
      // duplicate" next to the *other* Item's link, the row's own menu about
      // itself).
      const one = getItem(db, tenantId, cmd.itemId);
      const other = getItem(db, tenantId, cmd.otherItemId);
      if (!one || !other) throw new ItemNotFoundError(!one ? cmd.itemId : cmd.otherItemId);
      // The same reach `move_item_to_panel` above checks for one Item, here
      // for two: a decided Item belongs to the Workspace it names, and a pair
      // is only ever drawn where both halves could be - so a settle naming a
      // Workspace either decided Item does not belong to could not have come
      // from anything this pair was actually offered in.
      const strayed = [one, other].find(
        (side) => side.workspaceDecided && side.workspaceId !== cmd.workspaceId,
      );
      if (strayed) throw new ItemNotFoundError(strayed.id);
      // A pair drawn in every Workspace either Item belongs to no Workspace
      // yet is the same reach `associate` above answers for one Item - here
      // for two, so either being undecided is enough.
      if (!one.workspaceDecided || !other.workspaceDecided) everyWorkspaceSees(commandRow);

      db.transaction((tx) => {
        settleDuplicate(tx, tenantId, pairOf(cmd.itemId, cmd.otherItemId), cmd.settled, cmd.issuedAt);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_item_form_presentation': {
      const cmd = payload as CommandPayload<'set_item_form_presentation'>;
      db.transaction((tx) => {
        // Upserted, because the row may not exist yet, which is every account's
        // starting condition (`schema.ts`'s own comment on
        // `accountItemFormPresentation`). Account-scoped, so `cmd.workspaceId`
        // is `ACCOUNT_WIDE` and never read here.
        tx.insert(accountItemFormPresentation)
          .values({ tenantId, presentation: cmd.presentation })
          .onConflictDoUpdate({
            target: accountItemFormPresentation.tenantId,
            set: { presentation: cmd.presentation },
          })
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_follow_up_days': {
      const cmd = payload as CommandPayload<'set_follow_up_days'>;
      // Every Workspace's snapshot carries it, so every one is announced as
      // changed, whichever Workspace the envelope names.
      everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        // Upserted, as the Item form's presentation is above: no account has a
        // row until it chooses. Only the number moves; no due date already given does.
        tx.insert(accountFollowUps)
          .values({ tenantId, days: cmd.days })
          .onConflictDoUpdate({ target: accountFollowUps.tenantId, set: { days: cmd.days } })
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'settle_guide': {
      const cmd = payload as CommandPayload<'settle_guide'>;
      // Refused before anything is written, the command log included.
      if (tenantId === GUEST_ACCOUNT_NAME) throw new GuideRefusedError();
      // Every Workspace's snapshot carries the account's guides, so every one is announced as changed.
      everyWorkspaceSees(commandRow);
      const settled = db.transaction((tx) => {
        // The first settle stands: a second, from a replay or another tab, writes nothing and is still accepted.
        const written = tx
          .insert(accountGuides)
          .values({ tenantId, name: cmd.name, how: cmd.how, settledAt: cmd.issuedAt })
          .onConflictDoNothing({ target: [accountGuides.tenantId, accountGuides.name] })
          .returning({ name: accountGuides.name })
          .all();
        tx.insert(commands).values(commandRow).run();
        return written.length > 0;
      });
      // Answered as not applied, so a tab whose settle lost to an earlier one can tell.
      if (!settled) applied = false;
      break;
    }
    case 'set_reply_days': {
      const cmd = payload as CommandPayload<'set_reply_days'>;
      // Every Workspace's snapshot carries it, as the Follow-ups number above.
      everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        // A row made by this alone takes the wait's own default, which it would
        // read as anyway (issue 1952); only the reply delay moves, and no due date.
        tx.insert(accountFollowUps)
          .values({ tenantId, days: FOLLOW_UP_DAYS, replyDays: cmd.days })
          .onConflictDoUpdate({ target: accountFollowUps.tenantId, set: { replyDays: cmd.days } })
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_email_address': {
      const cmd = payload as CommandPayload<'set_email_address'>;
      // Every Workspace's snapshot carries it, as the Follow-ups number above.
      everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        const held = tx
          .select({ localPart: accountEmailAddress.localPart })
          .from(accountEmailAddress)
          .where(eq(accountEmailAddress.tenantId, tenantId))
          .get();
        if (cmd.localPart === null) {
          tx.delete(accountEmailAddress).where(eq(accountEmailAddress.tenantId, tenantId)).run();
        } else {
          tx.insert(accountEmailAddress)
            .values({ tenantId, localPart: cmd.localPart, heldAt: commandRow.receivedAt })
            .onConflictDoUpdate({
              target: accountEmailAddress.tenantId,
              set: { localPart: cmd.localPart, heldAt: commandRow.receivedAt },
            })
            .run();
        }
        // The one it held stops working: the HTTP layer forgets its register
        // row, read off this same call (`addressLetGo`).
        if (held && held.localPart !== cmd.localPart) addressLetGo = held.localPart;
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'connect_source_account': {
      const cmd = payload as CommandPayload<'connect_source_account'>;
      // The Workspace is what the connection belongs to, so one that has been
      // deleted while somebody was away at Microsoft is a 404 rather than a
      // row nothing can reach - the same check every other Workspace-scoped
      // command makes, and the reason this is a command at all rather than a
      // write the callback route does itself.
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) {
        throw new WorkspaceNotFoundError(cmd.workspaceId);
      }
      db.transaction((tx) => {
        // The choice the account at this source already held in this Workspace,
        // to tell a reconnect that changes it from one that does not (issue 942).
        const heldRow = tx
          .select({ id: connectorAccounts.id, choice: connectorAccounts.choice })
          .from(connectorAccounts)
          .where(
            and(
              eq(connectorAccounts.tenantId, tenantId),
              eq(connectorAccounts.workspaceId, cmd.workspaceId),
              eq(connectorAccounts.connectorId, cmd.connectorId),
              eq(connectorAccounts.externalAccountKey, cmd.externalAccountKey),
            ),
          )
          .get();
        const decided = decideSourceConnection(
          {
            held: heldRow && {
              id: heldRow.id,
              choice: heldRow.choice,
              failing: !!tx
                .select({ id: connectionFailures.sourceAccountId })
                .from(connectionFailures)
                .where(eq(connectionFailures.sourceAccountId, heldRow.id))
                .get(),
            },
          },
          { sourceAccountId: cmd.sourceAccountId, choice: cmd.choice, issuedAt: cmd.issuedAt },
        );
        tx.insert(connectorAccounts)
          .values({
            id: decided.accountId,
            tenantId,
            workspaceId: cmd.workspaceId,
            connectorId: cmd.connectorId,
            externalAccountKey: cmd.externalAccountKey,
            displayName: cmd.displayName,
            encryptedCredential: cmd.sealedCredential,
            credentialNonce: cmd.credentialNonce,
            connectedAt: cmd.issuedAt,
            updatedAt: cmd.issuedAt,
            // A connect is only ever written once whatever proved it worked
            // has already happened - Microsoft's own identity token here,
            // Claude accepting a test session for Claude Code
            // ("Connect a workspace to Claude Code", issue 569) - so
            // `issuedAt` is as true a "last worked" as a dedicated test.
            lastTestedAt: cmd.issuedAt,
            // What the Connect window asked of a connector that declares a
            // choice (issue 942).
            choice: cmd.choice ?? null,
            // And whether it files by name, answered the same way (issue 1147).
            filesByName: cmd.filesByName ?? false,
            // And whether it gives each Item a due date, and in how many days
            // (issue 1409).
            dueInDays: cmd.dueInDays ?? null,
            // What the source granted, for a connector that asks in tiers
            // (issue 1754).
            granted: cmd.granted ? JSON.stringify(cmd.granted) : null,
            // And your Cockpit alias, for a connector that asks for one (issue 1760).
            ownAlias: cmd.ownAlias ?? null,
          })
          // **Named at the account, not at the id, and that is the rule
          // rather than a detail**: connecting the same tenant+account again
          // refreshes the row that is already there ("Connect a Microsoft
          // Teams source account", issue 485) - a fresh
          // credential, a name that may have changed, and the same id it has
          // always had, so nothing pointing at it has to move. `connectedAt`
          // is deliberately left alone: when this Workspace first connected
          // that account is not changed by connecting it again.
          .onConflictDoUpdate({
            target: [
              connectorAccounts.tenantId,
              connectorAccounts.workspaceId,
              connectorAccounts.connectorId,
              connectorAccounts.externalAccountKey,
            ],
            set: {
              displayName: cmd.displayName,
              encryptedCredential: cmd.sealedCredential,
              credentialNonce: cmd.credentialNonce,
              updatedAt: cmd.issuedAt,
              lastTestedAt: cmd.issuedAt,
              // Asked again on a reconnect, so the answer replaces the stored
              // one; a reconnect that asked nothing leaves it.
              ...(decided.choiceOnRefresh !== undefined ? { choice: decided.choiceOnRefresh } : {}),
              // Asked again as well, so the answer given on this reconnect
              // is the one kept (issue 1147).
              ...(cmd.filesByName !== undefined ? { filesByName: cmd.filesByName } : {}),
              // And the days, answered the same way (issue 1409).
              ...(cmd.dueInDays !== undefined ? { dueInDays: cmd.dueInDays } : {}),
              // Asked from the top again on a reconnect, so what it got now
              // replaces what the connection held, more or less (issue 1754).
              granted: cmd.granted ? JSON.stringify(cmd.granted) : null,
              // And the alias, answered as the days are (issue 1760).
              ...(cmd.ownAlias !== undefined ? { ownAlias: cmd.ownAlias } : {}),
            },
          })
          .run();
        // A reconnect under another choice drops what was waiting for the
        // source, as changing it does: a change made under the old choice no
        // longer applies (issue 942).
        if (decided.dropWaiting) {
          dropPulledWanted(tx, tenantId, {
            workspaceId: cmd.workspaceId,
            connectorId: cmd.connectorId,
            externalAccountKey: cmd.externalAccountKey,
          });
        }
        // Reconnecting is proof it works again, so whatever said it was
        // failing ends ("Drop an agent on an item to start a Claude Code
        // session on it", issue 571). Named by the id the account already
        // held, not `sourceAccountId`, which a reconnect's upsert leaves unused.
        if (decided.clearFailure && heldRow) {
          tx.delete(connectionFailures).where(eq(connectionFailures.sourceAccountId, heldRow.id)).run();
        }
        // A pulled connection connected again is checked now with its new
        // sign-in rather than at its next check, which may be five minutes off
        // after a run that failed for want of it (issue 944). One already
        // queued or running keeps its time: that check ends by setting the
        // next, as every run does.
        tx.update(pulledConnections)
          .set({ dueAt: decided.nextCheckDueAt })
          .where(
            and(
              eq(pulledConnections.tenantId, tenantId),
              isNull(pulledConnections.queuedAt),
              isNull(pulledConnections.runId),
              gt(pulledConnections.dueAt, cmd.issuedAt),
              inArray(
                pulledConnections.sourceAccountId,
                tx
                  .select({ id: connectorAccounts.id })
                  .from(connectorAccounts)
                  .where(
                    and(
                      eq(connectorAccounts.tenantId, tenantId),
                      eq(connectorAccounts.workspaceId, cmd.workspaceId),
                      eq(connectorAccounts.connectorId, cmd.connectorId),
                      eq(connectorAccounts.externalAccountKey, cmd.externalAccountKey),
                    ),
                  ),
              ),
            ),
          )
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'disconnect_source_account': {
      const cmd = payload as CommandPayload<'disconnect_source_account'>;
      // Deleted for real, so a disconnect naming a row that has already gone
      // is a 404 whether the replay carries the original request id (caught
      // above) or a fresh one (caught here).
      //
      // **The Workspace has to be the row's own**, and a mismatch is the same
      // 404 rather than a delete that quietly matches nothing: the id is the
      // one handle a request holds on a connection, so this is what stops one
      // Workspace disconnecting another's by naming it.
      const held = getSourceAccount(db, tenantId, cmd.sourceAccountId);
      if (!held || held.workspaceId !== cmd.workspaceId) {
        throw new SourceAccountNotFoundError(cmd.sourceAccountId);
      }
      db.transaction((tx) => {
        tx.delete(connectorAccounts)
          .where(
            and(
              eq(connectorAccounts.tenantId, tenantId),
              eq(connectorAccounts.id, cmd.sourceAccountId),
              eq(connectorAccounts.workspaceId, cmd.workspaceId),
            ),
          )
          .run();
        // Disconnecting stops the mirroring: a later connection of the
        // account never pushes what a person changed before this one went
        // (issue 893).
        if (held.externalAccountKey) {
          dropPulledWanted(tx, tenantId, {
            workspaceId: held.workspaceId,
            connectorId: held.connectorId,
            externalAccountKey: held.externalAccountKey,
          });
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_connection_choice': {
      const cmd = payload as CommandPayload<'set_connection_choice'>;
      // The same 404 Disconnect gives: a connection gone meanwhile or another
      // Workspace's is refused and nothing is stored. That the value is one of
      // the connector's options is the route's to check, the store being
      // blind to connectors ("Ask a connection's one choice on connecting, and
      // change it later", issue 942).
      const held = getSourceAccount(db, tenantId, cmd.sourceAccountId);
      if (!held || held.workspaceId !== cmd.workspaceId || !held.externalAccountKey) {
        throw new SourceAccountNotFoundError(cmd.sourceAccountId);
      }
      const externalAccountKey = held.externalAccountKey;
      db.transaction((tx) => {
        // The choice already held changes nothing, what is waiting included.
        if (held.choice !== cmd.choice) {
          tx.update(connectorAccounts)
            .set({ choice: cmd.choice, updatedAt: cmd.issuedAt })
            .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, cmd.sourceAccountId)))
            .run();
          // What was still to reach the source was decided under the old
          // choice, so it is dropped, as disconnecting drops it.
          dropPulledWanted(tx, tenantId, {
            workspaceId: held.workspaceId,
            connectorId: held.connectorId,
            externalAccountKey,
          });
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_connection_files_by_name': {
      const cmd = payload as CommandPayload<'set_connection_files_by_name'>;
      // Refused as `set_connection_choice` refuses; that the connector reports
      // names at all is the route's to check (issue 1146). Nothing already in
      // is filed: the names each link recorded are the baseline from here.
      const held = getSourceAccount(db, tenantId, cmd.sourceAccountId);
      if (!held || held.workspaceId !== cmd.workspaceId) throw new SourceAccountNotFoundError(cmd.sourceAccountId);
      db.transaction((tx) => {
        if (held.filesByName !== cmd.filesByName) {
          tx.update(connectorAccounts)
            .set({ filesByName: cmd.filesByName, updatedAt: cmd.issuedAt })
            .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, cmd.sourceAccountId)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_connection_due_in_days': {
      const cmd = payload as CommandPayload<'set_connection_due_in_days'>;
      // Refused as `set_connection_files_by_name` refuses; that the connector is
      // pulled is the route's to check (issue 1409). Counts from now: no Item
      // already in is given a date, and a date already given stays.
      const held = getSourceAccount(db, tenantId, cmd.sourceAccountId);
      if (!held || held.workspaceId !== cmd.workspaceId) throw new SourceAccountNotFoundError(cmd.sourceAccountId);
      db.transaction((tx) => {
        if (held.dueInDays !== cmd.dueInDays) {
          tx.update(connectorAccounts)
            .set({ dueInDays: cmd.dueInDays, updatedAt: cmd.issuedAt })
            .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, cmd.sourceAccountId)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_connection_own_alias': {
      const cmd = payload as CommandPayload<'set_connection_own_alias'>;
      // Refused as `set_connection_due_in_days` refuses; that the connector
      // asks for an alias is the route's to check (issue 1760). Read by the
      // next check: nothing already in is changed here.
      const held = getSourceAccount(db, tenantId, cmd.sourceAccountId);
      if (!held || held.workspaceId !== cmd.workspaceId) throw new SourceAccountNotFoundError(cmd.sourceAccountId);
      db.transaction((tx) => {
        if (held.ownAlias !== cmd.ownAlias) {
          tx.update(connectorAccounts)
            .set({ ownAlias: cmd.ownAlias, updatedAt: cmd.issuedAt })
            .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, cmd.sourceAccountId)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'add_attachment': {
      const cmd = payload as CommandPayload<'add_attachment'>;
      // Written by the upload route once a file's bytes have already
      // streamed to R2 (`addAttachmentSchema`'s own comment,
      // `@cockpit/shared`), so a missing item here means it was dismissed in
      // the moment between the route's own pre-check and this write -
      // narrow, and left as an orphaned R2 object rather than something
      // this build tries to clean up (issue 441, "Out of scope"). Checked
      // the same way the route's own pre-check does (`item.deletedAt`
      // included, `app.ts`) - an Item is tombstoned, not hard-deleted, so
      // `getItem` alone would otherwise let this race land a file on an
      // Item nothing can reach it through again (`getAttachmentForDownload`
      // excludes a deleted Item's attachments outright).
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item || item.deletedAt) throw new ItemNotFoundError(cmd.itemId);
      // Its attachments are read in every workspace the item is drawn in
      // (`listAttachmentsInWorkspace`, repo.ts), so for one that belongs to
      // none that is all of them - the same rule `associate` above carries.
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);

      const row = attachmentFromCommand(cmd, tenantId);
      const existing = getAttachment(db, tenantId, cmd.attachmentId);
      // A retried upload sharing the same attachmentId (a client that never
      // saw this call's response and tried the whole upload again) lands on
      // a row already there rather than a conflict - but only where it is
      // genuinely the same upload. `attachmentId` is client-generated, so a
      // *different* commandId naming one an account already has is refused
      // rather than silently accepted: R2 has already been written by the
      // time this runs, and a mismatched row here would leave it describing
      // an upload that never happened.
      if (
        existing &&
        (existing.itemId !== row.itemId ||
          existing.filename !== row.filename ||
          existing.size !== row.size ||
          existing.contentType !== row.contentType)
      ) {
        throw new AttachmentIdTakenError(cmd.attachmentId);
      }
      db.transaction((tx) => {
        if (!existing) tx.insert(attachments).values(row).run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'remove_attachment': {
      const cmd = payload as CommandPayload<'remove_attachment'>;
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item) throw new ItemNotFoundError(cmd.itemId);
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        // One row, deleted if it is still there - not refused if it is
        // not: a retried removal (a different commandId naming an
        // attachment this account already removed) is exactly the
        // "idempotent - no error, no second effect" issue 441 asks for,
        // the same shape `remove_item_from_panel` above already takes.
        tx.delete(attachments)
          .where(
            and(
              eq(attachments.tenantId, tenantId),
              eq(attachments.id, cmd.attachmentId),
              eq(attachments.itemId, cmd.itemId),
            ),
          )
          .run();
        // Removing the file that stands for the Item takes the thumbnail with it
        // ("Item form: there is no way to mark which image stands for an Item",
        // issue 1863); removing any other leaves it. Its small copy stays in R2,
        // as the file does.
        if (item.thumbnailAttachmentId === cmd.attachmentId) {
          tx.update(items)
            .set({ thumbnailAttachmentId: null })
            .where(and(eq(items.tenantId, tenantId), eq(items.id, cmd.itemId)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_thumbnail': {
      const cmd = payload as CommandPayload<'set_thumbnail'>;
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item || item.deletedAt) throw new ItemNotFoundError(cmd.itemId);
      if (cmd.attachmentId !== null) {
        // Only one of this Item's own pictures: a file removed since the pick
        // began, another Item's or another account's reads as not there.
        const file = getAttachment(db, tenantId, cmd.attachmentId);
        if (!file || file.itemId !== item.id) throw new AttachmentNotFoundError(cmd.attachmentId);
        if (!canBeThumbnail(file.contentType)) throw new ThumbnailRefusedError();
      }
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        // The same pick twice writes the same value; a second one writes nothing new.
        if (item.thumbnailAttachmentId !== cmd.attachmentId) {
          tx.update(items)
            .set({ thumbnailAttachmentId: cmd.attachmentId })
            .where(and(eq(items.tenantId, tenantId), eq(items.id, cmd.itemId)))
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_item_category': {
      const cmd = payload as CommandPayload<'set_item_category'>;
      // An Item of another Workspace reads as not there, as a filing's does; one the Inbox has not placed is in every Workspace's view.
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || (existing.workspaceDecided && existing.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      const updated = applySetItemCategory(existing, cmd);
      db.transaction((tx) => {
        // Stale by last-write-wins: logged, and nothing changed.
        if (updated) storeItem(tx, tenantId, updated);
        tx.insert(commands).values(commandRow).run();
      });
      if (!updated) applied = false;
      break;
    }
    case 'set_item_colour': {
      const cmd = payload as CommandPayload<'set_item_colour'>;
      // Refused for an Item of another Workspace, as the category's is.
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || (existing.workspaceDecided && existing.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      const updated = applySetItemColour(existing, cmd);
      db.transaction((tx) => {
        // Stale by last-write-wins: logged, and nothing changed.
        if (updated) storeItem(tx, tenantId, updated);
        tx.insert(commands).values(commandRow).run();
      });
      if (!updated) applied = false;
      break;
    }
    case 'set_started': {
      const cmd = payload as CommandPayload<'set_started'>;
      // The same rule `couldStillBeActedOn` already states for a possible
      // duplicate (domain/duplicates.ts): a dismissed Item is not one work can
      // be said to have started on, the same reach `add_attachment` above
      // already refuses on one - and neither is a finished one, which
      // `set_started` and `wait_for_reply` alone among the sibling commands
      // here have reason to check: left unrefused, starting an Item already done would sit
      // invisibly behind `itemStatus`'s completedAt-first reading until the
      // Item was undone, and then read as In progress from a moment nothing
      // about undoing Done ever meant to record ("Mark an item In progress,
      // and see since when", issue 568).
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || !couldStillBeActedOn(existing)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      const updated = applySetStarted(existing, cmd);
      // A stage only of the Item's own Workspace, live ("Board view: an Item's step in a process can't be recorded", issue 1895); a stale command changes nothing, so is logged rather than refused.
      if (updated !== null && cmd.stageId) {
        refuseUnlessLiveStage(db, tenantId, existing.workspaceId, cmd.stageId);
        // And only one the Item may hold: not inside another Item, and offered by a Panel it is filed on ("One flow per Item", issue 1991).
        refuseUnlessStageFollowsOneFlow(db, tenantId, existing, cmd.stageId);
      }
      if (updated === null) {
        // Stale by last-write-wins: log the command, change nothing.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          storeItem(tx, tenantId, updated);
          // To do ends the run; In progress leaves it open, and so does an undo
          // of a wait, which says so - the wait left the run open.
          if (!cmd.started && !cmd.keepsRun) endTheOpenRun(tx, tenantId, cmd.itemId, cmd.issuedAt);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'wait_for_reply': {
      const cmd = payload as CommandPayload<'wait_for_reply'>;
      // Refused on a finished or dismissed Item, for the reason `set_started`
      // above gives: a wait on one would sit unseen behind Done, and read as
      // Waiting for reply from a moment undoing Done never meant ("Set an Item
      // Waiting for reply", issue 1463). The Status control reopens one first.
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || !couldStillBeActedOn(existing)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      const today = captureDay(cmd.issuedAt, cmd.timeZone);
      if (today === null) throw new WaitRefusedError(UNKNOWN_TIME_ZONE);

      const updated = applyWaitForReply(existing, cmd, today.date);
      if (updated === null) {
        // Stale by last-write-wins: log the command, change nothing.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        // Open before and after, so nothing is mirrored at the source and no run ends.
        db.transaction((tx) => {
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'stop_waiting': {
      // The wait ends and the status stays ("Board view: setting an Item
      // waiting takes it out of In progress", issue 1893). Refused on a finished
      // or dismissed Item as `wait_for_reply` is: the wait is out of sight
      // behind Done, and Done's undo brings it back.
      const cmd = payload as CommandPayload<'stop_waiting'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || !couldStillBeActedOn(existing)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      const updated = applyStopWaiting(existing, cmd);
      if (updated === null) {
        // Stale, or nothing waiting - sent twice, or already stopped on another device: log the command, change nothing.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          storeItem(tx, tenantId, updated);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'stop_following': {
      // The Item follows nothing and its wait ends, in one transaction ("Mail
      // follow-up: an Item can't stop following an email", issue
      // 2071). The follow is removed, not marked stopped: a stopped one is still
      // drawn and replied in. The status and due date stay, as *Stop waiting*
      // leaves them. Refused on a finished or dismissed Item as it is, and on one a pulled
      // connection brought in and follows through its mark at the source.
      const cmd = payload as CommandPayload<'stop_following'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || !couldStillBeActedOn(existing)) throw new ItemNotFoundError(cmd.itemId);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      const follows = db
        .select({ itemId: itemConversations.itemId })
        .from(itemConversations)
        .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, cmd.itemId)))
        .get();
      // One the source's own mark keeps following is taken off at the source: the next check would follow it again.
      if (followedThroughItsMark(db, tenantId, cmd.itemId)) throw new WaitRefusedError('This email is followed through its mark at the source. Remove the star, flag or category there to stop following it.');
      const ended = applyStopWaiting(existing, cmd);
      if (!follows && ended === null) {
        // Sent twice, or already stopped on another device: log the command, change nothing.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        db.transaction((tx) => {
          tx.delete(itemConversations)
            .where(and(eq(itemConversations.tenantId, tenantId), eq(itemConversations.itemId, cmd.itemId)))
            .run();
          if (ended !== null) storeItem(tx, tenantId, ended);
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
    case 'follow_conversation': {
      // An Item comes to follow a conversation at its source ("A Gmail starred
      // conversation is one Item whose status follows who wrote last", issue
      // 1705): the row is made, or where the Item already follows it, where it
      // stands is replaced only by a newer latest message - a turn may already
      // have recorded one the read that sent this did not see - or where it had
      // stopped following, which this ends. Where that is new to an open Item,
      // its latest message is applied as a turn, so the status follows who wrote
      // last from the start.
      const cmd = payload as CommandPayload<'follow_conversation'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      const standing = {
        link: cmd.link,
        lastBy: cmd.latest.by,
        lastFrom: cmd.latest.from,
        lastAt: cmd.latest.at,
        lastExcerpt: cmd.latest.excerpt,
        messageCount: cmd.messageCount,
        startedAt: cmd.startedAt,
        withWhom: cmd.withWhom,
        stoppedAt: null,
      };
      if (cmd.draft) {
        // The draft Email… made, recorded (issue 1708): no turn is applied, the
        // Item staying In progress as `start_draft` left it. A new conversation
        // takes over the row that stood in for it under the click's id; a
        // followed one keeps where it stands and records the draft alone.
        const draft = cmd.draft;
        // Claude's fingerprint, or none: a draft of yours (issue 1732).
        const claudeDraftDigest = draft.claudeDigest ?? null;
        const atConnection = (conversationId: string) =>
          and(
            eq(itemConversations.tenantId, tenantId),
            eq(itemConversations.itemId, cmd.itemId),
            eq(itemConversations.connectorId, cmd.connectorId),
            eq(itemConversations.externalAccountKey, cmd.externalAccountKey),
            eq(itemConversations.conversationId, conversationId),
          );
        const standIn = atConnection(`${DRAFT_STARTING_PREFIX}${draft.startedBy}`);
        if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
        db.transaction((tx) => {
          const stoodIn = tx.select({ itemId: itemConversations.itemId }).from(itemConversations).where(standIn).get();
          const followed = tx.select({ itemId: itemConversations.itemId }).from(itemConversations).where(atConnection(cmd.conversationId)).get();
          // The draft's link kept beside it, which Open goes to while it is unsent (issue 1720).
          if (stoodIn && !followed) {
            tx.update(itemConversations)
              .set({ ...standing, conversationId: cmd.conversationId, draftId: draft.id, draftLink: draft.link, claudeDraftDigest })
              .where(standIn)
              .run();
          } else if (followed) {
            tx.update(itemConversations)
              .set({ draftId: draft.id, draftLink: draft.link, claudeDraftDigest, stoppedAt: null })
              .where(atConnection(cmd.conversationId))
              .run();
          } else {
            // The row that stood in is gone - another click on Email… took it
            // over meanwhile - so this draft's conversation gets one of its own.
            tx.insert(itemConversations)
              .values({
                tenantId,
                itemId: cmd.itemId,
                connectorId: cmd.connectorId,
                externalAccountKey: cmd.externalAccountKey,
                conversationId: cmd.conversationId,
                ...standing,
                draftId: draft.id,
                draftLink: draft.link,
                claudeDraftDigest,
                statusBeforeDraft: statusBeforeDraftOf(existing, true),
              })
              .run();
          }
          gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
          tx.insert(commands).values(commandRow).run();
        });
        break;
      }
      const held = db
        .select({ lastAt: itemConversations.lastAt, stoppedAt: itemConversations.stoppedAt })
        .from(itemConversations)
        .where(
          and(
            eq(itemConversations.tenantId, tenantId),
            eq(itemConversations.itemId, cmd.itemId),
            eq(itemConversations.connectorId, cmd.connectorId),
            eq(itemConversations.externalAccountKey, cmd.externalAccountKey),
            eq(itemConversations.conversationId, cmd.conversationId),
          ),
        )
        .get();
      // Nothing new where the row already holds this latest message or a newer
      // one: logged, and nothing else, so open tabs read nothing again. Any
      // address not held yet is still kept, which no tab reads (issue 2168).
      if (held && held.stoppedAt === null && held.lastAt >= cmd.latest.at) {
        db.transaction((tx) => {
          gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
          tx.insert(commands).values(commandRow).run();
        });
        applied = false;
        break;
      }
      const updated = turnApplied(db, tenantId, existing, cmd.latest.by, cmd.issuedAt, cmd.othersOnIt);
      if (updated && !existing.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        writeFollowRow(tx, tenantId, cmd, standing);
        if (updated) writeTurnStatus(tx, tenantId, updated, cmd.latest.by, cmd.issuedAt);
        gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'follow_email': {
      // An email picked for an existing Item ("Mail follow-up: an existing Item can't follow an email", issue 2073): the rule is
      // `planFollowEmail`'s, which Capture's pick of an email shares (issue 2075). One transaction.
      const cmd = payload as CommandPayload<'follow_email'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || !couldStillBeActedOn(existing)) throw new ItemNotFoundError(cmd.itemId);
      const plan = planFollowEmail(db, tenantId, existing, cmd, false);
      if (plan.unchanged) {
        // Sent twice, or picked on another device: logged, and nothing else changes; an address not held yet is still kept (issue 2169).
        db.transaction((tx) => {
          gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
          tx.insert(commands).values(commandRow).run();
        });
        applied = false;
        break;
      }
      if (plan.everyWorkspaceSees) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        plan.write(tx, existing);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'record_conversation_turn': {
      // A message in a conversation the Item follows (issue 1705). The
      // conversation's row takes it as its latest where it is newer than what
      // the row holds, and the Item's status follows who wrote it
      // (`applyConversationTurn`), both in one transaction with the log entry.
      // A turn no newer than the row's latest - read already by the follow
      // that made the row - changes neither. On a finished or dismissed Item it
      // changes nothing at all: Done ended the following. A `standing` turn is
      // the row's own latest applied again as the source reopens the Item: the
      // status only, the row as it is.
      const cmd = payload as CommandPayload<'record_conversation_turn'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      const where = and(
        eq(itemConversations.tenantId, tenantId),
        eq(itemConversations.itemId, cmd.itemId),
        eq(itemConversations.connectorId, cmd.connectorId),
        eq(itemConversations.externalAccountKey, cmd.externalAccountKey),
        eq(itemConversations.conversationId, cmd.conversationId),
      );
      const followed = db
        .select({
          lastAt: itemConversations.lastAt,
          messageCount: itemConversations.messageCount,
          statusBeforeDraft: itemConversations.statusBeforeDraft,
          stoppedAt: itemConversations.stoppedAt,
        })
        .from(itemConversations)
        .where(where)
        .get();
      // A follow a replacing draft has paused (issue 2072) is read all the same, so no reply is missed, but what it says is
      // kept on its row alone: the Item is not moved by an email it no longer follows. Restoring the follow applies it.
      if (followed && followed.stoppedAt !== null && cmd.standing !== true && pausedByAReplacingDraft(db, tenantId, cmd.itemId, cmd)) {
        // The people on it are kept all the same (issue 2168): they move nothing the person sees, and restoring the follow
        // reads no message again.
        const open = existing.completedAt === null && existing.deletedAt === null;
        if (cmd.at <= followed.lastAt) {
          db.transaction((tx) => {
            if (open) gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
            tx.insert(commands).values(commandRow).run();
          });
          applied = false;
          break;
        }
        db.transaction((tx) => {
          if (open) gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
          tx.update(itemConversations)
            .set({
              lastBy: cmd.by,
              lastFrom: cmd.from,
              lastAt: cmd.at,
              lastExcerpt: cmd.excerpt,
              messageCount: followed.messageCount + 1,
              ...(cmd.by === 'them' && cmd.from ? { withWhom: cmd.from } : {}),
              ...(cmd.link ? { link: cmd.link } : {}),
            })
            .where(where)
            .run();
          tx.insert(commands).values(commandRow).run();
        });
        break;
      }
      // A conversation a draft of Email… started holds nothing but the draft
      // until it is sent (issue 1708): its first message is newer than the
      // draft's own stamp whatever the two clocks say, and is its first.
      const opening = statusBeforeDraftIn(followed?.statusBeforeDraft ?? null)?.opened === true && cmd.standing !== true;
      const newer = followed !== undefined && (cmd.standing === true || opening || cmd.at > followed.lastAt);
      const turned = newer ? turnApplied(db, tenantId, existing, cmd.by, cmd.issuedAt, cmd.othersOnIt) : null;
      // The first message of yours on a draft *Email in a new child…* made titles the child with its subject,
      // unless it was renamed since; the same turn clears the marker, so no later message does (issue 1926).
      const retitled =
        turned !== null && cmd.standing !== true && cmd.by === 'you'
          ? madeChildTitledBy(existing, statusBeforeDraftIn(followed?.statusBeforeDraft ?? null), cmd.subject)
          : null;
      const updated = turned !== null && retitled !== null ? { ...turned, title: retitled } : turned;
      if (!followed || updated === null) {
        // A message the open Item follows that changes nothing else - read before, or older than its latest - still adds
        // the people on it (issue 2168); a finished or dismissed Item is changed in nothing.
        const open = existing.completedAt === null && existing.deletedAt === null;
        db.transaction((tx) => {
          if (followed && open) gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
          tx.insert(commands).values(commandRow).run();
        });
        applied = false;
        break;
      }
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      // A message in the conversation a replacing draft started is the draft sent: the email it replaced is followed no more.
      const replaced = cmd.standing === true ? null : (statusBeforeDraftIn(followed.statusBeforeDraft)?.replaces ?? null);
      db.transaction((tx) => {
        if (replaced) dropReplacedFollows(tx, tenantId, cmd.itemId, replaced);
        if (cmd.standing !== true) {
          tx.update(itemConversations)
            .set({
              lastBy: cmd.by,
              lastFrom: cmd.from,
              lastAt: cmd.at,
              lastExcerpt: cmd.excerpt,
              messageCount: opening ? 1 : followed.messageCount + 1,
              ...(opening ? { startedAt: cmd.at } : {}),
              ...(cmd.by === 'them' && cmd.from ? { withWhom: cmd.from } : {}),
              // Open goes to the newest message, where the source says where it is (issue 1720).
              ...(cmd.link ? { link: cmd.link } : {}),
              // A message in it ends the wait on a draft (issue 1708): yours is
              // the draft sent, and theirs sets the status the draft would put back.
              draftId: null,
              draftLink: null,
              claudeDraftDigest: null,
              statusBeforeDraft: null,
            })
            .where(where)
            .run();
        }
        writeTurnStatus(tx, tenantId, updated, cmd.by, cmd.issuedAt);
        gainAddresses(tx, tenantId, cmd.itemId, cmd.addresses);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'start_draft': {
      // Email… or Reply… pressed (issue 1708), logged under the click's id
      // before the source is asked: the Item In progress, the status it had kept
      // on the conversation's row so a draft never made or deleted unsent puts
      // it back. A reply's row is the followed conversation's; a new
      // conversation's is one standing in under the click's id until the draft
      // names it - an unrecorded one this Item already has is taken over, its
      // status before kept, so a click after one that stopped halfway leaves no
      // second row.
      //
      // *Email in a new child…* (issue 1925) first makes the Item - titled as
      // the Item it is inside, in its Workspace, on no Panel - and puts it
      // inside, in this one transaction. Only the Workspace's own open Item can
      // have one made. The Item and its row remember it was made for this draft.
      const cmd = payload as CommandPayload<'start_draft'>;
      const parent = cmd.childOf === undefined ? null : getItem(db, tenantId, cmd.childOf);
      if (cmd.childOf !== undefined && (!parent || !couldStillBeActedOn(parent) || !parent.workspaceDecided || parent.workspaceId !== cmd.workspaceId)) {
        throw new ItemNotFoundError(cmd.childOf);
      }
      const madeAlready = parent ? getItem(db, tenantId, cmd.itemId) : undefined;
      const made =
        parent && !madeAlready
          ? {
              ...captureItem(
                { commandId: cmd.commandId, issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: cmd.itemId, message: parent.title, title: parent.title },
                tenantId,
              ),
              // The mail is the Item's only story, and its title the parent's: nothing for Claude's clean-up to propose over.
              description: null,
              textsSettledAt: cmd.issuedAt,
            }
          : null;
      const found = made ?? madeAlready ?? getItem(db, tenantId, cmd.itemId);
      if (!found || !couldStillBeActedOn(found)) throw new ItemNotFoundError(cmd.itemId);
      // Capture's *Write…* on an empty note (issue 2075) makes the Item with its title as the message: that echo is no story, so a
      // draft deleted unsent still finds it untouched and dismisses it.
      const existing =
        cmd.madeForIt && cmd.replyIn === null && !made && found.description !== null && found.description === found.title
          ? { ...found, description: null, textsSettledAt: found.textsSettledAt ?? cmd.issuedAt }
          : found;
      const ofTheItem = and(
        eq(itemConversations.tenantId, tenantId),
        eq(itemConversations.itemId, cmd.itemId),
        eq(itemConversations.connectorId, cmd.connectorId),
        eq(itemConversations.externalAccountKey, cmd.externalAccountKey),
      );
      const row = (conversationId: string) => and(ofTheItem, eq(itemConversations.conversationId, conversationId));
      const replyingIn =
        cmd.replyIn === null
          ? null
          : db.select({ statusBeforeDraft: itemConversations.statusBeforeDraft }).from(itemConversations).where(row(cmd.replyIn)).get();
      if (cmd.replyIn !== null && !replyingIn) throw new ItemNotFoundError(cmd.itemId);
      const standingIn =
        cmd.replyIn === null
          ? db
              .select({ conversationId: itemConversations.conversationId, statusBeforeDraft: itemConversations.statusBeforeDraft })
              .from(itemConversations)
              .where(and(ofTheItem, sql`${itemConversations.conversationId} LIKE ${`${DRAFT_STARTING_PREFIX}%`}`, isNull(itemConversations.draftId)))
              .get()
          : undefined;
      const keptBefore = replyingIn?.statusBeforeDraft ?? standingIn?.statusBeforeDraft ?? null;
      // *Write…* on an Item that follows an email (issue 2072): the email it follows is paused while the draft is unsent. One a
      // click before already paused stays as that click left it; a mark at the source would follow it again, so it is refused.
      let replaced: ReplacedFollow | null = null;
      if (cmd.replaceFollowed && cmd.replyIn === null && !statusBeforeDraftIn(keptBefore)?.replaces) {
        if (followedThroughItsMark(db, tenantId, cmd.itemId)) throw new DraftRefusedError(REPLACE_REFUSED_BY_MARK);
        replaced =
          db
            .select({
              connectorId: itemConversations.connectorId,
              externalAccountKey: itemConversations.externalAccountKey,
              conversationId: itemConversations.conversationId,
              stoppedAt: itemConversations.stoppedAt,
              lastAt: itemConversations.lastAt,
            })
            .from(itemConversations)
            .where(
              and(
                eq(itemConversations.tenantId, tenantId),
                eq(itemConversations.itemId, cmd.itemId),
                sql`${itemConversations.conversationId} NOT LIKE ${`${DRAFT_STARTING_PREFIX}%`}`,
                sql`NOT ${pausedByADraft}`,
              ),
            )
            .orderBy(desc(itemConversations.lastAt))
            .get() ?? null;
      }
      const before = keptBefore
        ? replaced
          ? statusBeforeDraftReplacing(keptBefore, existing, replaced)
          : keptBefore
        : statusBeforeDraftOf(
            existing,
            cmd.replyIn === null,
            made
              ? { title: made.title, at: applyStartDraft(made, cmd.issuedAt).updatedAt }
              : // Capture's *Write…* on an empty note (issue 2075) made this Item for the email, as *Email in a new child…* does.
                cmd.madeForIt && cmd.replyIn === null
                ? { title: existing.title, at: applyStartDraft(existing, cmd.issuedAt).updatedAt }
                : undefined,
            replaced ?? undefined,
          );
      const started = applyStartDraft(existing, cmd.issuedAt);
      const updated = replaced ? applyEndWaitForReplace(started) : started;
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        if (made && parent) {
          tx.insert(items).values({ ...asStored(updated), status: DEAD_STATUS_VALUE }).run();
          putInside(tx, tenantId, parent.id, [updated.id], cmd.issuedAt);
        } else {
          storeItem(tx, tenantId, updated);
        }
        if (cmd.replyIn !== null) {
          tx.update(itemConversations)
            .set({ statusBeforeDraft: before, draftId: null, draftLink: null, claudeDraftDigest: null })
            .where(row(cmd.replyIn))
            .run();
        } else {
          const standIn = {
            conversationId: `${DRAFT_STARTING_PREFIX}${cmd.commandId}`,
            link: '',
            lastBy: 'you' as const,
            lastFrom: null,
            lastAt: cmd.issuedAt,
            lastExcerpt: '',
            messageCount: 1,
            startedAt: cmd.issuedAt,
            withWhom: null,
            draftId: null,
            draftLink: null,
            claudeDraftDigest: null,
            statusBeforeDraft: before,
            stoppedAt: null,
          };
          if (standingIn) tx.update(itemConversations).set(standIn).where(row(standingIn.conversationId)).run();
          else {
            tx.insert(itemConversations)
              .values({ tenantId, itemId: cmd.itemId, connectorId: cmd.connectorId, externalAccountKey: cmd.externalAccountKey, ...standIn })
              .run();
          }
        }
        if (replaced) {
          tx.update(itemConversations)
            .set({ stoppedAt: replaced.stoppedAt ?? cmd.issuedAt })
            .where(
              and(
                eq(itemConversations.tenantId, tenantId),
                eq(itemConversations.itemId, cmd.itemId),
                eq(itemConversations.connectorId, replaced.connectorId),
                eq(itemConversations.externalAccountKey, replaced.externalAccountKey),
                eq(itemConversations.conversationId, replaced.conversationId),
              ),
            )
            .run();
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'drop_draft': {
      // A draft never made, or deleted unsent (issue 1708): only while the row
      // still waits on that draft - `draftId` null for one never recorded - and
      // the status before put back only while the Item is still In progress as
      // the click left it (`applyDropDraft`). A conversation the draft started
      // is no longer followed: its row goes, there being no conversation left.
      const cmd = payload as CommandPayload<'drop_draft'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      const where = and(
        eq(itemConversations.tenantId, tenantId),
        eq(itemConversations.itemId, cmd.itemId),
        eq(itemConversations.connectorId, cmd.connectorId),
        eq(itemConversations.externalAccountKey, cmd.externalAccountKey),
        eq(itemConversations.conversationId, cmd.conversationId),
      );
      const held = db
        .select({ draftId: itemConversations.draftId, statusBeforeDraft: itemConversations.statusBeforeDraft })
        .from(itemConversations)
        .where(where)
        .get();
      const before = statusBeforeDraftIn(held?.statusBeforeDraft ?? null);
      if (!held || !before || held.draftId !== cmd.draftId) {
        db.insert(commands).values(commandRow).run();
        applied = false;
        break;
      }
      // The status put back, or the Item dismissed where it was made for this draft and is still as it was made (issue 1925).
      // A new draft started in the same Item (`keepItem`) is the person going on with it, so it is kept.
      const decided = decideDropDraft(existing, cmd.keepItem ? { ...before, madeForThisDraft: false } : before, cmd.issuedAt, {
        onAPanel: panelsHeldBy(db, tenantId, [cmd.itemId]).length > 0,
        onAWhiteboard: db.select({ id: boardCards.id }).from(boardCards).where(and(eq(boardCards.tenantId, tenantId), eq(boardCards.itemId, cmd.itemId), isNull(boardCards.deletedAt))).get() !== undefined,
        holdsItems: itemChildrenHeldBy(db, tenantId, [cmd.itemId]).length > 0,
        hasAttachments: db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, cmd.itemId))).get() !== undefined,
      });
      const updated = decided?.item ?? null;
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      db.transaction((tx) => {
        if (updated) {
          storeItem(tx, tenantId, updated);
          if (decided?.kind === 'dismiss') {
            // As `set_dismissed` has it: what the Item held that is in the Inbox leaves with it.
            keepNoCardInTheInbox(tx, tenantId, [cmd.itemId, ...itemChildrenHeldBy(db, tenantId, [cmd.itemId])], takeCardsOff || fromTheSource, updated.deletedAt!);
            endTheOpenRun(tx, tenantId, cmd.itemId, cmd.issuedAt);
          }
        }
        if (before.opened) tx.delete(itemConversations).where(where).run();
        else tx.update(itemConversations).set({ draftId: null, draftLink: null, claudeDraftDigest: null, statusBeforeDraft: null }).where(where).run();
        // The email a replacing draft paused is followed again, as it was: one that had stopped before stays stopped.
        if (before.replaces) {
          const pausedRow = and(
            eq(itemConversations.tenantId, tenantId),
            eq(itemConversations.itemId, cmd.itemId),
            eq(itemConversations.connectorId, before.replaces.connectorId),
            eq(itemConversations.externalAccountKey, before.replaces.externalAccountKey),
            eq(itemConversations.conversationId, before.replaces.conversationId),
          );
          const paused = tx
            .select({ stoppedAt: itemConversations.stoppedAt, lastBy: itemConversations.lastBy, lastAt: itemConversations.lastAt })
            .from(itemConversations)
            .where(pausedRow)
            .get();
          tx.update(itemConversations).set({ stoppedAt: before.replaces.stoppedAt }).where(pausedRow).run();
          // A message that came in while it was paused is applied now, as the turn it was: the status put back first, then who wrote last.
          if (paused && before.replaces.stoppedAt === null && before.replaces.lastAt !== null && paused.lastAt > before.replaces.lastAt) {
            const turned = turnApplied(db, tenantId, updated ?? existing, paused.lastBy, cmd.issuedAt, undefined);
            if (turned) writeTurnStatus(tx, tenantId, turned, paused.lastBy, cmd.issuedAt);
          }
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'set_repeat': {
      const cmd = payload as CommandPayload<'set_repeat'>;
      // Refused for an Item of another Workspace, as the category's is.
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing || (existing.workspaceDecided && existing.workspaceId !== cmd.workspaceId)) throw new ItemNotFoundError(cmd.itemId);
      // An Item a running recurring item of the old kind made has that schedule already: until the ones made in the
      // Recurring items window are carried onto their Items, no Item has two ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234).
      if (existing.seriesId !== null && getSeries(db, tenantId, existing.seriesId)?.stoppedAt === null) {
        throw new RepeatRefusedError(RECURRING_REFUSALS.useTheMenu);
      }
      if (cmd.repeat !== null && captureDay(cmd.issuedAt, cmd.repeat.timeZone) === null) throw new RepeatRefusedError(UNKNOWN_TIME_ZONE);
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);
      const updated = applySetRepeat(existing, cmd, dayOn(cmd.issuedAt, cmd.repeat?.timeZone ?? null));
      db.transaction((tx) => {
        // Stale by last-write-wins: logged, and nothing changed.
        if (updated) storeItem(tx, tenantId, updated);
        tx.insert(commands).values(commandRow).run();
      });
      if (!updated) applied = false;
      break;
    }
    case 'create_recurring_item':
    case 'write_recurring_item': {
      const cmd = payload as CommandPayload<'create_recurring_item' | 'write_recurring_item'>;
      const creating = name === 'create_recurring_item';
      const own = getSeries(db, tenantId, cmd.seriesId);
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      // A retried create under a new command id is the recurring item already made, not a second.
      if (creating && own !== null) throw new RepeatRefusedError(RECURRING_REFUSALS.alreadyMade);
      // A write to one that is gone, deleted since, or of another Workspace has nothing to write over.
      if (!creating && (own === null || own.stoppedAt !== null || own.title === null || own.workspaceId !== cmd.workspaceId)) {
        throw new RepeatRefusedError(RECURRING_REFUSALS.gone);
      }
      const filedOn = recurringPanelsOf(db, tenantId, cmd.workspaceId, cmd.panelIds);
      if (filedOn === null) throw new RepeatRefusedError(RECURRING_REFUSALS.panelGone);
      // Panels of two stage lists are refused at save, with the reason: each copy is one Item, on one list at most (issue 1992).
      const crossing = secondListRefusal(
        cmd.title,
        [],
        filedOn.map((id) => getPanel(db, tenantId, id)!),
      );
      if (crossing) throw new RepeatRefusedError(crossing);
      const decision = decideRepeat(own, cmd, tenantId);
      if (decision.kind === 'refused') throw new RepeatRefusedError(decision.why);
      if (decision.kind !== 'write') {
        // Made against an older version of it than the one stored: logged, nothing changed.
        db.insert(commands).values(commandRow).run();
        applied = false;
        break;
      }
      const { row } = decision;
      const content = {
        workspaceId: cmd.workspaceId,
        title: cmd.title,
        description: cmd.description === '' ? null : cmd.description,
        priority: cmd.priority,
      };
      recurringItemSeenIn(db, tenantId, own, commandRow);
      db.transaction((tx) => {
        if (decision.isNew) tx.insert(series).values({ ...row, ...content }).run();
        else {
          tx.update(series)
            .set({ ...row, ...content })
            .where(and(eq(series.tenantId, tenantId), eq(series.id, row.id)))
            .run();
        }
        tx.delete(seriesPanels)
          .where(and(eq(seriesPanels.tenantId, tenantId), eq(seriesPanels.seriesId, row.id)))
          .run();
        filedOn.forEach((panelId, position) =>
          tx.insert(seriesPanels).values({ tenantId, seriesId: row.id, panelId, position, createdAt: cmd.issuedAt }).run(),
        );
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'delete_recurring_item': {
      const cmd = payload as CommandPayload<'delete_recurring_item'>;
      const own = getSeries(db, tenantId, cmd.seriesId);
      if (!getWorkspace(db, tenantId, cmd.workspaceId)) throw new WorkspaceNotFoundError(cmd.workspaceId);
      if (own === null || own.title === null || own.workspaceId !== cmd.workspaceId) throw new RepeatRefusedError(RECURRING_REFUSALS.gone);
      const decision = decideStop(own, cmd.issuedAt);
      // Already deleted, or made against an older version than the one stored: logged, nothing changed.
      if (decision.kind !== 'write' || own.stoppedAt !== null) {
        db.insert(commands).values(commandRow).run();
        applied = false;
        break;
      }
      recurringItemSeenIn(db, tenantId, own, commandRow);
      db.transaction((tx) => {
        tx.update(series)
          .set({ stoppedAt: decision.row.stoppedAt, updatedAt: decision.row.updatedAt })
          .where(and(eq(series.tenantId, tenantId), eq(series.id, cmd.seriesId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'bring_back_occurrence': {
      const cmd = payload as CommandPayload<'bring_back_occurrence'>;
      const brought = decideOccurrence(db, tenantId, cmd);
      if (brought.kind === 'not due') {
        // Stopped or moved since the alarm read it: nothing happened, so nothing is logged.
        applied = false;
        break;
      }
      // Logged against the Workspace whose tabs draw the series, or every one
      // where its latest copy is drawn outside the series' own.
      if (brought.workspaceId !== null) commandRow.workspaceId = brought.workspaceId;
      // Only a written Item spends the series' day: a day passed over leaves it
      // for a Next on moved back to it, under an id of the log's own.
      if (brought.kind !== 'writes') commandRow.commandId = uuidv7();
      db.transaction((tx) => {
        if (brought.kind === 'writes') {
          tx.insert(items).values({ ...asStored(brought.item), status: DEAD_STATUS_VALUE }).run();
          writePanelOrders(tx, tenantId, brought.panels);
        }
        tx.update(series)
          .set(
            brought.kind === 'stops'
              ? { stoppedAt: cmd.issuedAt, lastOn: cmd.day }
              : { nextOn: brought.nextOn, anchorOn: brought.anchorOn, lastOn: cmd.day },
          )
          .where(and(eq(series.tenantId, tenantId), eq(series.id, cmd.seriesId)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      if (brought.kind === 'writes') panelsSkipped.push(...brought.skipped);
      if (brought.kind === 'stops') {
        console.warn(
          JSON.stringify({
            level: 'warn',
            message: 'a series stopped, as it had nothing left to bring back',
            data: { seriesId: cmd.seriesId, because: brought.because },
          }),
        );
      }
      break;
    }
    case 'send_item_to_claude': {
      const cmd = payload as CommandPayload<'send_item_to_claude'>;
      // Decided here, inside the one call the object runs at a time, so two
      // tabs sending the same Item are two of these run one after the other
      // and the second meets the first's Run ("Send an item to Cowork or
      // Claude Code with its prompt reviewed first", issue 1159). An Item
      // that belongs to no Workspace yet is sent from whichever Inbox shows it.
      const item = getItem(db, tenantId, cmd.itemId);
      if (
        !item ||
        !getWorkspace(db, tenantId, cmd.workspaceId) ||
        (item.workspaceDecided && item.workspaceId !== cmd.workspaceId)
      ) {
        throw new ItemNotFoundError(cmd.itemId);
      }
      // An Item that belongs to no Workspace is drawn in every Inbox, so every
      // tab is told its Run is there.
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);
      const open = openAgentRunOn(db, tenantId, cmd.itemId);
      // The same send again under a new command id - the window keeps one run
      // id, so a retry after a lost answer lands here - is the Run already
      // made, not a second one for Claude to be refused on.
      if (open?.id === cmd.runId) {
        db.insert(commands).values(commandRow).run();
        applied = false;
        break;
      }
      const decided = decideClaudeSend({ item, openRun: open });
      switch (decided.refusal) {
        case null:
          break;
        case 'item-not-to-be-done':
          throw new AgentRunRefusedError('Claude only takes an item still to be done.');
        case 'claude-already-on-item':
          throw new AgentRunRefusedError('Claude is already on this item.');
      }
      // The start the send names is one this account holds and that opens where the send does ("Send to Claude: a way of starting used on
      // every send has to be typed every time…", issue 2144); the window only ever offers such a one, so this is a tab on stale starts.
      const start = cmd.startId === undefined ? undefined : liveClaudeStart(db, tenantId, cmd.startId);
      if (cmd.startId !== undefined && (!start || start.destination !== cmd.destination)) {
        throw new AgentRunRefusedError('That start is no longer there. Reopen the window and send again.');
      }
      // What a send typed above the Item's words is kept only where no start was on: it is what the offer to keep one is made from.
      const typedLine = cmd.startId === undefined ? cmd.typedLine?.trim() : undefined;
      db.transaction((tx) => {
        // A run Claude refused started nothing, so a send replaces it.
        if (open) {
          tx.update(agentRuns)
            .set({ endedAt: cmd.issuedAt })
            .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, open.id)))
            .run();
        }
        tx.insert(agentRuns)
          .values({
            id: cmd.runId,
            tenantId,
            workspaceId: cmd.workspaceId,
            itemId: cmd.itemId,
            // No Agent: the column is NOT NULL and cannot be widened.
            agentId: '',
            status: 'working',
            startedAt: cmd.issuedAt,
            destination: cmd.destination,
            // The folder the send opens in is the start's, once a session has reported it (issue 2146). The folder an older tab typed is accepted and not read.
            folder: start?.folder ?? null,
            stage: 'sent',
            startId: cmd.startId ?? null,
            typedLine: typedLine === undefined || typedLine === '' ? null : typedLine,
          })
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'save_claude_start': {
      const cmd = payload as CommandPayload<'save_claude_start'>;
      // The line is the person's own and is held to the rules of a start again here, where it reaches the table: a leading `/` is
      // turned into `／` by Claude's app (issue 2144).
      const refusal = startRefusal(cmd.line);
      if (refusal !== null) throw new AgentRunRefusedError(refusal);
      // A label is a toggle's name and a button's words: held to the shape the model's answer is, so no link or path is saved as one.
      if (!isAskLabel(cmd.label)) throw new AgentRunRefusedError('A start is named by one to three plain words.');
      // Change it, after a send ("Send to Claude: a saved start has to be switched on by hand on every Item…", issue 2145): the start named
      // keeps its name and destination and takes the new line. The same line again is the same start, so a replay changes nothing.
      if (cmd.runIds.length === 0) {
        if (!liveClaudeStart(db, tenantId, cmd.startId)) throw new AgentRunRefusedError('That start is no longer there, so its line was not changed.');
        db.transaction((tx) => {
          if (changeStartLine(tx, tenantId, cmd.startId, cmd.line.trim(), cmd.issuedAt) === 0) applied = false;
          tx.insert(commands).values(commandRow).run();
        });
        break;
      }
      db.transaction((tx) => {
        // Yes sent twice, or from two tabs, is one start: once every send it names is answered there is nothing left to keep.
        const answered = answerOffer(tx, tenantId, cmd.runIds, 'yes');
        if (answered === 0) {
          tx.insert(commands).values(commandRow).run();
          applied = false;
          return;
        }
        // One start of a name for a destination: a second Yes over the same ask, from another pair, keeps nothing more.
        if (liveClaudeStartNamed(tx, tenantId, cmd.label, cmd.destination)) {
          tx.insert(commands).values(commandRow).run();
          return;
        }
        tx.insert(claudeStarts)
          .values({
            id: cmd.startId,
            tenantId,
            label: cmd.label,
            line: cmd.line.trim(),
            destination: cmd.destination,
            folder: null,
            createdAt: cmd.issuedAt,
            updatedAt: cmd.issuedAt,
          })
          .onConflictDoNothing()
          .run();
        // The two sends the offer was about are the start's first examples: Cockpit's pick judges the sort of Item a start was used on.
        useStartOnSends(tx, tenantId, cmd.runIds, cmd.startId, cmd.destination);
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'decline_claude_start': {
      const cmd = payload as CommandPayload<'decline_claude_start'>;
      // No is not asked again for the pair: both sends are answered. Answered already is as good as done.
      db.transaction((tx) => {
        if (answerOffer(tx, tenantId, cmd.runIds, 'no') === 0) applied = false;
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'report_claude_run': {
      const cmd = payload as CommandPayload<'report_claude_run'>;
      // Held to the contract here as well as at the tool: this is the one
      // place a stage or a link reaches the table ("Follow on the row what
      // Claude reports back", issue 1160).
      if (
        !CLAUDE_REPORT_STAGES.includes(cmd.stage) ||
        (cmd.sessionUrl !== undefined && claudeSessionLink(cmd.sessionUrl) === null) ||
        (cmd.resultUrl !== undefined && claudeResultLink(cmd.resultUrl) === null) ||
        (cmd.note ?? '').length > REPORT_NOTE_LIMIT ||
        (cmd.runId === undefined && cmd.conversationId === undefined)
      ) {
        throw new AgentRunRefusedError('That report is not one Cockpit takes.');
      }
      // The rule sits on the command, so no caller can store a Needs you that
      // does not say what it needs (issue 1770).
      if (!reportSaysWhatItNeeds(cmd)) throw new AgentRunRefusedError(NEEDS_YOU_WITHOUT_A_QUESTION);
      // The folder is a caller's word, so it is held to the rules of a folder here too, where it reaches the table (issue 2146).
      const folderRefusal = cmd.folder === undefined || cmd.folder.trim() === '' ? null : claudeFolderRefusal(cmd.folder);
      if (folderRefusal !== null) throw new AgentRunRefusedError(folderRefusal);
      // The Run the report names, or the open one of the conversation it
      // names that it reported on last, found through its index and never through
      // anything held beside the table ("Send to Claude: a finished or dropped task never reaches the Item", issue 2142). Only a Run sent to Claude, still open: unknown,
      // ended, another account's (this store cannot see it) and an Agent's run
      // are refused alike, so the answer tells nobody which it was.
      const runId = cmd.runId ?? openAgentRunOfConversation(db, tenantId, cmd.conversationId!);
      const run = runId === undefined ? undefined : getAgentRun(db, tenantId, runId);
      if (!run || run.endedAt !== null || !run.destination) throw new AgentRunNotFoundError(cmd.runId ?? cmd.conversationId!);
      const conversationId = cmd.conversationId ?? conversationOfAgentRun(db, tenantId, run.id);
      const sessionUrl = cmd.sessionUrl ?? run.sessionUrl;
      const resultUrl = cmd.resultUrl ?? run.resultUrl ?? null;
      const note = cmd.note === undefined || cmd.note.trim() === '' ? null : cmd.note.trim();
      // Where the session works, from *On it* alone: the repository its worktree was made from becomes where the start this Run's send used
      // opens, in the same write as the Run (decision 7 of issue 2109, issue 2146). A send with no start, a start since removed, and a
      // folder the start already opens in change nothing.
      const repository = cmd.stage === 'on_it' && cmd.folder !== undefined && cmd.folder.trim() !== '' ? repositoryOf(cmd.folder) : undefined;
      const startUsed = repository === undefined ? null : startOfAgentRun(db, tenantId, run.id);
      const startHeld = startUsed === null ? undefined : liveClaudeStart(db, tenantId, startUsed);
      const startFolderChanges = startHeld !== undefined && startHeld.folder !== repository;
      // Logged against the Run's own Workspace, or every one for an Item that
      // belongs to none, which is drawn in every Inbox.
      commandRow.workspaceId = run.workspaceId;
      const item = getItem(db, tenantId, run.itemId);
      // An Item filed in another Workspace since it was sent changes there too, so both are told.
      if (item && (!item.workspaceDecided || item.workspaceId !== run.workspaceId)) everyWorkspaceSees(commandRow);
      // The same report again is the Run as it stands: nothing is changed and
      // nothing is announced, but Claude has spoken, so the day it last did moves.
      if (
        !reportEndsTheRun(cmd.stage) &&
        run.stage === cmd.stage &&
        (run.sessionUrl ?? null) === (sessionUrl ?? null) &&
        (run.resultUrl ?? null) === resultUrl &&
        (run.note ?? null) === note &&
        conversationOfAgentRun(db, tenantId, run.id) === conversationId &&
        !startFolderChanges &&
        (!item || itemFollowingReport(item, cmd, null) === null)
      ) {
        db.update(agentRuns)
          .set({ lastReportAt: cmd.issuedAt })
          .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, run.id)))
          .run();
        applied = false;
        break;
      }
      // Decided before the transaction opens, so a refused report writes nothing:
      // a task that is not to be done closes as one of the kinds of Done the
      // Item's Panels offer, which Cockpit names and Claude picks from.
      let endingId: string | null = null;
      if (cmd.stage === 'dropped' && cmd.outcome === 'not_doing' && item && item.completedAt === null && item.deletedAt === null) {
        // An Item inside another is closed plain by the form whatever its Panels offer ("Item status: let endings replace Done in Status and the close question", issue 2138), so a report closes it the same way.
        const offered = itemParentsHolding(db, tenantId, [item.id]).length > 0 ? [] : offeredEndingsOf(db, tenantId, item.workspaceId, item.id);
        const chosen = endingForNotDoing(offered, cmd.ending);
        if (!chosen.ok) throw new AgentRunRefusedError(chosen.refusal);
        endingId = chosen.endingId;
      }
      const moved = item ? itemFollowingReport(item, cmd, endingId) : null;
      db.transaction((tx) => {
        tx.update(agentRuns)
          .set(
            reportEndsTheRun(cmd.stage)
              ? { endedAt: moved?.updatedAt ?? cmd.issuedAt, lastReportAt: cmd.issuedAt, conversationId }
              : { stage: cmd.stage, sessionUrl: sessionUrl ?? null, resultUrl, note, conversationId, lastReportAt: cmd.issuedAt },
          )
          .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, run.id)))
          .run();
        if (startFolderChanges) setStartFolder(tx, tenantId, startUsed!, repository!, cmd.issuedAt);
        // The Item follows the Run in this same write, and is announced once: the
        // way the form would set it, so a Gmail Task's label follows too (issue 944).
        if (item && moved) {
          storeItem(tx, tenantId, moved);
          wantPulledOpenStateMirrored(tx, tenantId, item, moved, mirroring);
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'end_claude_run': {
      const cmd = payload as CommandPayload<'end_claude_run'>;
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item) throw new ItemNotFoundError(cmd.itemId);
      // A run of another Item, or of another account (this store cannot see
      // it), is refused alike (issue 1770).
      const named = cmd.runId ? getAgentRun(db, tenantId, cmd.runId) : undefined;
      if (cmd.runId && (!named || named.itemId !== cmd.itemId)) throw new AgentRunNotFoundError(cmd.runId);
      if (!item.workspaceDecided) everyWorkspaceSees(commandRow);
      // What to write, or null where the run is already as asked: a replay of
      // an end, an Item with no open run, an undo that has to leave things be.
      const toEnd = cmd.reopen ? undefined : named ? (named.endedAt === null ? named.id : undefined) : openAgentRunOn(db, tenantId, cmd.itemId)?.id;
      const toReopen =
        cmd.reopen && named && named.endedAt !== null
          ? runToReopen(db, tenantId, { workspaceId: named.workspaceId, itemId: cmd.itemId, reopensRunId: named.id }, named.endedAt, item)
          : null;
      const run = toEnd ?? toReopen;
      if (!run) {
        db.insert(commands).values(commandRow).run();
        applied = false;
        break;
      }
      db.transaction((tx) => {
        tx.update(agentRuns)
          .set({ endedAt: toEnd ? cmd.issuedAt : null })
          .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, run)))
          .run();
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    case 'finish_agent_run': {
      const cmd = payload as CommandPayload<'finish_agent_run'>;
      const run = getAgentRun(db, tenantId, cmd.runId);
      if (!run || run.workspaceId !== cmd.workspaceId || run.itemId !== cmd.itemId || run.endedAt !== null) {
        throw new AgentRunNotFoundError(cmd.runId);
      }
      const item = getItem(db, tenantId, cmd.itemId);
      if (!item) throw new ItemNotFoundError(cmd.itemId);
      // Done is marking it done; Still to do is back to To do, from In
      // progress or from Done alike - the two things "Agent finished" can say
      // about the Item (issue 571, rule 4). Stale by last-write-wins leaves the
      // Item as a newer change put it, and still ends the run.
      const settled =
        cmd.outcome === 'done'
          ? applySetDone(item, { ...cmd, done: true })
          : (() => {
              const toDo = applySetStarted(item, { ...cmd, started: false });
              return toDo && { ...toDo, completedAt: null, endingId: null };
            })();
      const following = settled ? followingOf(db, tenantId, item, settled, cmd.issuedAt) : null;
      if (following?.kind === 'makes') panelsSkipped.push(...following.skipped);
      db.transaction((tx) => {
        tx.update(agentRuns)
          .set({ endedAt: cmd.issuedAt })
          .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, cmd.runId)))
          .run();
        if (settled) {
          storeItem(tx, tenantId, settled);
          writeFollowing(tx, tenantId, following, cmd.issuedAt);
          // Back to To do from Done with no place for the board, it leaves every board.
          offTheBoardsIfReopenedInTheInbox(tx, tenantId, item, settled, cmd.issuedAt);
          // As set_done records it: "Agent finished: Done" on a Gmail Task
          // takes its label off (issue 944).
          wantPulledOpenStateMirrored(tx, tenantId, item, settled, mirroring);
        }
        tx.insert(commands).values(commandRow).run();
      });
      break;
    }
    default: {
      // All remaining commands are updates to a single existing item.
      const cmd = payload as
        | CommandPayload<'set_done'>
        | CommandPayload<'set_dismissed'>
        | CommandPayload<'set_next_action'>
        | CommandPayload<'set_priority'>
        | CommandPayload<'set_due_date'>
        | CommandPayload<'set_title'>
        | CommandPayload<'set_description'>;
      const existing = getItem(db, tenantId, cmd.itemId);
      if (!existing) throw new ItemNotFoundError(cmd.itemId);
      // Finishing with an item that belongs to no workspace, or dismissing one,
      // takes it out of *every* workspace's Inbox rather than one - so every
      // one of them has to be told, not the one the envelope happens to name.
      if (!existing.workspaceDecided) everyWorkspaceSees(commandRow);

      const settled =
        name === 'set_done'
          ? applySetDone(existing, cmd as CommandPayload<'set_done'>)
          : name === 'set_dismissed'
            ? applySetDismissed(existing, cmd as CommandPayload<'set_dismissed'>)
            : name === 'set_next_action'
              ? applySetNextAction(existing, cmd as CommandPayload<'set_next_action'>)
              : name === 'set_title'
                ? applySetTitle(existing, cmd as CommandPayload<'set_title'>)
                : name === 'set_description'
                  ? applySetDescription(existing, cmd as CommandPayload<'set_description'>)
                  : name === 'set_priority'
                    ? applySetPriority(existing, cmd as CommandPayload<'set_priority'>)
                    : applySetDueDate(existing, cmd as CommandPayload<'set_due_date'>, fromTheSource);
      // A closed Item reopened lands where the store decides ("Item status: a closed Item keeps the stage it left from…", issue 2136): the
      // step named, else its list's first live step, whoever sends it. Closing already cleared the stage; one stored by a row closed
      // before that is not read.
      const landing =
        settled !== null && name === 'set_done' && !(cmd as CommandPayload<'set_done'>).done && existing.completedAt !== null
          ? reopenedAt(db, tenantId, existing, (cmd as CommandPayload<'set_done'>).stageId)
          : null;
      const updated =
        settled !== null && landing !== null
          ? { ...settled, stageId: landing.stageId, startedAt: landing.started ? (settled.startedAt ?? cmd.issuedAt) : settled.startedAt }
          : settled;

      // An ending only of a Panel the Item is filed on, live ("Endings: closing an Item records nothing about how it ended", issue 1956); a stale command changes nothing, so is logged rather than refused.
      if (updated !== null && name === 'set_done') {
        const ending = (cmd as CommandPayload<'set_done'>).endingId;
        if (ending) refuseUnlessOfferedEnding(db, tenantId, existing.workspaceId, existing.id, ending);
      }
      if (updated === null) {
        // Stale by last-write-wins: log the command, change nothing.
        db.insert(commands).values(commandRow).run();
        applied = false;
      } else {
        // A correction only for the two texts, and only where Cockpit had
        // actually proposed something to correct - an Item it never proposed
        // for teaches nothing ("Learn how you write from the titles you
        // correct", issue 394; `docs/text-learning.md`, "The rules").
        const correction =
          (name === 'set_title' || name === 'set_description') && existing.textsProposedAt !== null
            ? textCorrectionFor(existing, updated, cmd.issuedAt)
            : null;
        // Not simply `correction !== null`: where this is *not* the true
        // first edit, the write below is a documented no-op unless the true
        // first edit already created a row (see the `else` branch's own
        // comment) - and a correction nothing was recorded for is nothing
        // the re-read below has anything new to learn from.
        recordedCorrection =
          correction !== null &&
          (existing.textsSettledAt === null || textCorrectionExistsFor(db, tenantId, correction.itemId));
        const reopened =
          name === 'set_done' && !(cmd as CommandPayload<'set_done'>).done
            ? runToReopen(db, tenantId, cmd, existing.completedAt, updated)
            : name === 'set_dismissed' && !(cmd as CommandPayload<'set_dismissed'>).dismissed
              ? runToReopen(db, tenantId, cmd, existing.deletedAt, updated)
              : null;
        // A repeating Item closed has its next Item made, and one reopened has it taken away, in this same transaction ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234).
        const following = followingOf(db, tenantId, existing, updated, cmd.issuedAt);
        if (following?.kind === 'makes') panelsSkipped.push(...following.skipped);
        db.transaction((tx) => {
          // Both source columns, as the capture above (`asStored`, domain/items.ts).
          storeItem(tx, tenantId, updated);
          writeFollowing(tx, tenantId, following, cmd.issuedAt);
          // Reopened with no place for the board - a finished Item keeps its cards wherever it is - it leaves every board.
          offTheBoardsIfReopenedInTheInbox(tx, tenantId, existing, updated, cmd.issuedAt);
          // Dismissed, it leaves every whiteboard, and what it held that is in the Inbox now leaves too where the change
          // says so (a source's dismissal always does); brought back, the cards that dismissal took come back with it
          // ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829).
          if (name === 'set_dismissed' && existing.deletedAt === null && updated.deletedAt !== null) {
            const held = [cmd.itemId, ...itemChildrenHeldBy(db, tenantId, [cmd.itemId])];
            keepNoCardInTheInbox(tx, tenantId, held, takeCardsOff || fromTheSource, updated.deletedAt);
          } else if (name === 'set_dismissed' && existing.deletedAt !== null && updated.deletedAt === null) {
            putBack(tx, tenantId, { itemIds: [cmd.itemId, ...itemChildrenHeldBy(db, tenantId, [cmd.itemId])], stampedAt: existing.deletedAt });
            // An original merged away and brought back without Undo has its files on the merged Item still.
            dropThumbnailNotHeld(tx, tenantId, cmd.itemId);
          } else if (name === 'set_dismissed' && existing.deletedAt !== null && updated.deletedAt !== null && existing.deletedAt !== updated.deletedAt) {
            restampCards(tx, tenantId, [cmd.itemId, ...itemChildrenHeldBy(db, tenantId, [cmd.itemId])], existing.deletedAt, updated.deletedAt);
          }
          if (!fromTheSource) {
            wantPulledOpenStateMirrored(tx, tenantId, existing, updated, mirroring);
          }
          // The Item's Status is what ends a run, in the one transaction as the
          // change; an Undo that names a run it ended brings it back.
          if (
            (name === 'set_done' && (cmd as CommandPayload<'set_done'>).done) ||
            (name === 'set_dismissed' && (cmd as CommandPayload<'set_dismissed'>).dismissed)
          ) {
            endTheOpenRun(tx, tenantId, cmd.itemId, cmd.issuedAt);
          } else if (reopened) {
            tx.update(agentRuns)
              .set({ endedAt: null })
              .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, reopened)))
              .run();
          }
          if (correction) {
            if (existing.textsSettledAt === null) {
              // The true first edit, and the only moment `existing.title`/
              // `existing.description` are guaranteed to still be Cockpit's
              // own proposal - so this is the only moment a row may be
              // *created* from them (`docs/text-learning.md`, "The proposal
              // is frozen at your first edit; your side stays live").
              // `onConflictDoNothing` is a defensive no-op: nothing else can
              // have written a row this early, since one is only ever
              // created in this same branch.
              tx.insert(textCorrections).values(correction).onConflictDoNothing().run();
            } else {
              // A later edit updates only the settled half of a row the true
              // first edit already created - never inserts one. Without this
              // split, an edit reachable only because an earlier one (e.g.
              // clearing the title) settled the texts without itself
              // recording anything would insert a row whose frozen
              // `proposedTitle`/`proposedDescription` were read off values
              // that had already drifted from what Cockpit actually
              // proposed. A plain `UPDATE ... WHERE` simply touches nothing
              // where the true first edit never created a row - which is the
              // right outcome: a proposal this account can no longer verify
              // is not one it should teach from.
              tx.update(textCorrections)
                .set({
                  settledTitle: correction.settledTitle,
                  settledDescription: correction.settledDescription,
                  updatedAt: correction.updatedAt,
                })
                .where(and(eq(textCorrections.tenantId, tenantId), eq(textCorrections.itemId, correction.itemId)))
                .run();
            }
          }
          tx.insert(commands).values(commandRow).run();
        });
      }
      break;
    }
  }

  if (panelsSkipped.length > 0) {
    console.warn(JSON.stringify({ level: 'warn', message: 'a filing nobody typed skipped Panels of another stage list', data: { change: name, panels: panelsSkipped } }));
  }
  // No explicit broadcast: SSE connections derive invalidations from the
  // command log itself (see events.ts for why in-memory fan-out can't work).
  return {
    ok: true,
    applied,
    // The stamp the change's announcement carries (`collectInvalidations`),
    // so a tab can tell the announcement is its own.
    at: commandRow.receivedAt,
    ...(settledRouting ? { settledRouting } : {}),
    ...(applied ? asksForClaude() : {}),
    ...(unmergedFrom ? { unmergedFrom } : {}),
    ...(descriptionFull ? { descriptionFull: true as const } : {}),
    ...(splitTexts && applied ? { splitTexts } : {}),
    ...(notRewritten !== null ? { notRewritten } : {}),
    ...(recordedCorrection ? { recordedCorrection } : {}),
    ...(fieldsSet ? { fieldsSet } : {}),
    ...(addressLetGo ? { addressLetGo } : {}),
    ...(textsWritten !== null ? { textsWritten } : {}),
    ...(panelsSkipped.length > 0 ? { panelsSkipped } : {}),
  };
}
