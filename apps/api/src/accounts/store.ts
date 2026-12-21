import { DurableObject } from 'cloudflare:workers';
import type {
  CommandName,
  CommandPayload,
  ClaudeStart,
  CommandResult,
  ConnectionHistory,
  ClosedItems,
  FinishedItems,
  MostUsedPanel,
  Item,
  Panel,
  ReadableSnapshot,
  ReadableWorkspace,
  ServerEvent,
  SourceAccount,
  Workspace,
} from '@cockpit/shared';
import {
  CLOSED_PAGE_SIZE,
  endingNamed,
  itemStatus,
  itemStatusLabel,
  statusGroupName,
  itemIdsWithRun,
  itemLabel,
  panelIsBoard,
  panelTakesItems,
  placesFiledOn,
} from '@cockpit/shared';
import { liveEndings } from '@cockpit/shared/stages';
import type { Env } from '../env.js';
import type { AccountSnapshot, AllOrNoneApplied, AllOrNoneCommand, Answer, ChangeToRun, ChangesApplied, CommandToRun } from './answer.js';
import { inGroupsOf, thumbnailR2Key } from '../domain/attachments.js';
import type { AttachmentForDownload } from '../domain/attachments.js';
import type { AccountStoreRpc, RestoreReport } from './rpc.js';
import { GUEST_DEMO_SEED, accountChanges, guestDemoFiles } from './changes.js';
import { runStep } from './rebuild.js';
import { allowanceSpent } from './allowance.js';
import { laterOf, type RefreshAsk } from './debounce.js';
import {
  CHANGE_LEDGER,
  accountTables,
  countForeignRows,
  describeForeignRowsInBackup,
  foreignRows,
  readStoreAsItStands,
  type AccountBackup,
  type ForeignRow,
} from './backup.js';
import { GUEST_ACCOUNT_NAME } from './new-user.js';
import {
  APP_CAPTURES_PER_MINUTE,
  TRANSCRIPTIONS_PER_MINUTE,
  admittedCalls,
  admittedFind,
  admittedGuestCall,
  givenBackGuestCall,
  type GuestModelCalls,
  countedCalls,
  type FindCalls,
} from './call-window.js';
import { PULLED_CHECK_EVERY_MS } from '../domain/pulled-checks.js';
import { bringPulledCheckForward } from './pulled-open-state.js';
import { capturePushed, connectionHistoryOf, pruneConnectionHistory, recordPushFailed } from './connection-history.js';
import { historyKeptFrom, type CheckDid, type NamedOn } from '../domain/connection-history.js';
import type { NameForms } from '../domain/filing-by-name.js';
import {
  applyPulledSourceChange,
  closePulledItemsNotListed,
  beginPulledRun,
  confirmPulledOpenStates,
  endPulledRun,
  filePulledItem,
  followedPulledConversations,
  pulledNamesNamingAPanel,
  pulledDraftsWaiting,
  recordPulledTurn,
  reportPulledDraftGone,
  reportPulledNames,
  reportPulledDueDay,
  pulledSealedCredential,
  pulledState,
  pulledOpenStatesWaiting,
  queueDuePulledChecks,
  resealPulledCredential,
  savePulledState,
  schedulePulledChecks,
  checkPulledConnectionNow,
  checkWorkspaceConnectionsNow,
  type CheckedNow,
  type PulledRunBegun,
} from './pulled.js';
import type {
  CompleteListing,
  ConversationTurn,
  DraftMade,
  DraftWaiting,
  EmittedItem,
  DueDayReport,
  NamesReport,
  OpenStateWanted,
  SourceItem,
  SourceStateChange,
} from '@cockpit/connector-sdk';
import { dropDraft, recordDraft, resealCredential, wantDraft, type DraftClick, type DraftWantedAnswer } from './drafts.js';
import { followSentEmail, listingAsk, type ListingAsk, type SentPick } from './sent.js';
import { DigestNotFoundError, DigestRefusedError, digestPage, lookStepAsk, recordLookFailure, recordLookStep, startLooks, type ConnectorFacts, type LookStarted, type LookStep } from './digest.js';
import {
  afterALook,
  choiceAsk,
  digestTimerWork,
  digestWakesAt,
  failTheRun,
  giveUpAnEdition,
  markAsk,
  recordChoice,
  recordMarked,
  recordSplit,
  splitAsk,
  startDigestRun,
  workspacesWithADigestOn,
  type ChoiceAsk,
  type DigestMessage,
  type DigestStart,
  type ItemToMake,
  type MarkAsk,
  type SplitAsk,
  type StorySettledToStore,
  type StoryToStore,
} from './digest-run.js';
import type { DigestPage, DigestPlace } from '@cockpit/shared/digest';
import { addAPlace, tryAPlace, trySuggesting, type PlaceToAdd } from './digest-places.js';
import { recordSummary, summaryAsk } from './digest-summaries.js';
import { finishPlaces, placesAsk, recordPlace, type PlaceToRead, type PostToStore } from './digest-places-run.js';
import { digestPanelIdOf, storiesInWorkspace } from './digest-stories.js';
import { ownAmong, storiesAChangeMayRelease, unreadAmong } from './digest-own.js';
import { digestCanRead } from '../gateway/environment.js';
import {
  deleteAllRows,
  dropAccountTables,
  storeHoldsAnything,
  tablesParentsFirst,
  writeRows,
} from './restore.js';
import { createAccountDb, type AccountDb } from './client.js';
import { collectInvalidations, watermark } from './events.js';
import {
  AgentRunNotFoundError,
  AgentRunRefusedError,
  AttachmentIdTakenError,
  AttachmentNotFoundError,
  ThumbnailRefusedError,
  DashboardNameTakenError,
  DashboardNotFoundError,
  DashboardOrderStaleError,
  ItemNotFoundError,
  LastDashboardError,
  RepeatRefusedError,
  WaitRefusedError,
  GuideRefusedError,
  DraftRefusedError,
  LayoutNotFoundError,
  PanelAlreadyOnDashboardError,
  PanelHoldsSomethingElseError,
  PanelNameTakenError,
  PanelNotFoundError,
  PanelOrderStaleError,
  ItemInsideItselfError,
  MergeRefusedError,
  SplitRefusedError,
  SourceAccountNotFoundError,
  UnknownThemeError,
  WorkspaceNameTakenError,
  WorkspaceNotFoundError,
  WorkspaceOrderStaleError,
  orderWithItemOnTop,
  runCommand,
} from './command-service.js';
import {
  workspaceOfPanel,
  connectionUnder,
  decisionHistoryForWorkspace,
  everyMeaning,
  addressesForRefresh,
  filingMeaningsSince,
  forgetMeaning,
  listOpenAgentRuns,
  getAttachment,
  getAttachmentForDownload,
  getItem,
  mergedIntoTitle,
  getItemFormPresentation,
  getFollowUpDays,
  getReplyDays,
  listSettledGuides,
  getWorkspace,
  isInTheInbox,
  isItemFiled,
  storySources,
  splitSources,
  type StorySources,
  type SplitSources,
  itemsToRead,
  judgeableItemsForAccount,
  givenDueDateOf,
  countClosedLeftOut,
  countFinishedLeftOut,
  listClosedPage,
  type ClosedCursor,
  listAssociationsForWorkspace,
  attachmentsOfItems,
  listAttachmentsOfItem,
  listAttachmentsInWorkspace,
  listAdditionsInWorkspace,
  listConversationsInWorkspace,
  listDuplicatesInWorkspace,
  listDashboards,
  listLayoutsInWorkspace,
  listFilingsInWorkspace,
  listChildRowsInWorkspace,
  meaningsOfItems,
  listItemsToSearch,
  listOpenItems,
  listPanelsInWorkspace,
  listFinishedItems,
  listMostUsedPanels,
  listWorkspaces,
  meaningsToCompareWith,
  placesOfItems,
  itemsInTheInboxNow,
  queueRewriteAttempt,
  recentlyCapturedUnfiled,
  recentCapturedTimeZones,
  recordRewriteOutcome,
  rememberMeaning,
  replaceDuplicatesOf,
  rewriteHistoryForItem,
  sealedCredentialOf,
  sourceAccountsIn,
  connectionsOfConnector,
  textCorrectionsForAccount,
  unfiledItemsInWorkspace,
  filingContextFor,
  firstFilingsOf,
  noteToReplay,
  askedOfRun,
  earlierUnansweredSend,
  knownAskLabels,
  latestSendOfItem,
  liveClaudeStarts,
  panelNamesOfItem,
  startExamples,
  type StartExample,
  setAskLabel,
  type AskedOfRun,
  type FirstFiling,
  type NoteToReplay,
  type UnfiledCandidate,
  type FilingContext,
} from './repo.js';
import { couldStillBeActedOn, pairOf, saidAgainBy } from '../domain/duplicates.js';
import { foundItem, pageOfMatches, type ChangeCursor, type FindAnswer, type FoundItem, type ItemSearch } from '../domain/item-search.js';
import { distinctPanelNames, itemsOnPanelsNamed, panelsNamed, type WorkspaceBoard } from '../domain/panel-search.js';
import { ITEMS_BY_ID_LIMIT, itemsOfDashboard, type DashboardItemsAnswer } from '../domain/dashboard-items.js';
import { affords, spentAlso, spentOn, type AssistantSpending, type SaidMessage, type SavedChange } from '../domain/assistant.js';
import {
  addToReply,
  answerCard,
  beginReply,
  continueReply,
  conversationFiles,
  replyKnown,
  deleteConversation,
  readConversation,
  saveChanges,
  settleChange,
  settleReply,
  type CardAnswered,
  type ChangeAsked,
  type ContinueBegun,
  type ConversationRead,
  type MessageSent,
  type ReplyBegun,
} from './assistant.js';
import type { DecisionHistoryEntry } from '../domain/decision-history.js';
import type { PlaceTreeWorkspace } from '../domain/spoken-path.js';
import type { QueuedRewriteAttempt, RewriteHistoryEntryRow, RewriteOutcome } from '../domain/rewrite-history.js';
import {
  correctionStillVisible,
  deriveWhatStoodForPrompt,
  textLearningWindowCutoff,
  withinTextLearningWindow,
  type TextCorrectionEntry,
  type WhatStood,
} from '../domain/text-corrections.js';
import { finishedKeptAfter } from '../domain/workspace-read.js';
import { readWhiteboard } from './whiteboard-read.js';
import { describeNames, findPlace, type ReadableWorkspaceWithStages, type StructureNames, type StructureRead } from '../domain/structure-read.js';
import { LayoutEditRefusedError, layoutSaveFor } from './layout-edit.js';
import { NothingToRestoreError, RestoreRefusedError } from './structure-restore.js';
import { CHANGES_THE_ALARM, PERSON_OPENS_OR_CLOSES, acceptedInAllOrNone } from './change-kinds.js';
import type { WhiteboardRead } from '../domain/whiteboard-read.js';
import { BoxInsideItselfError, BoxNotFoundError, CardNotFoundError, cardsOfTheBoards, listWhiteboards } from './board.js';
import { WhiteboardMovedError } from './whiteboard-panels.js';
import { FixedLineKindError, HeldEndNotOnTheBoardError, LineKindNameTakenError, LineKindNotFoundError, LineNotFoundError, LinkEndRefusedError, LinkNotFoundError, LinkNotOnTheBoardError } from './links.js';
import type { StageList } from '@cockpit/shared/stages';
import type { AssistantFailure, AssistantKeptItem, AssistantReplyStatus, AssistantWhere } from '@cockpit/shared/assistant';
import { StagesRefusedError, listStageLists, stageNameForApp } from './stages.js';
import { bringUpToDate, type Change } from './up-to-date.js';
import { retireAgents, whyItFailed } from './retire-agents.js';

/** R2's own limit on how many keys one `delete()` call accepts ("Attach a file to an item", issue 441). */
const R2_DELETE_BATCH = 1000;

/** One Workspace with its Dashboards, Panels and Layouts: what `panelCatalogue` and `panelCatalogueWithStages` both read. */
function readableWorkspace(db: AccountDb, accountName: string, workspace: ReturnType<typeof listWorkspaces>[number]): ReadableWorkspace {
  return {
    workspace,
    dashboards: listDashboards(db, accountName, workspace.id),
    panels: listPanelsInWorkspace(db, accountName, workspace.id),
    layouts: listLayoutsInWorkspace(db, accountName, workspace.id),
  };
}

/**
 * The answer for a spent daily allowance, with what Cloudflare said in the log:
 * the answer names no cause, so this is the only place that says which limit
 * ran out.
 */
function spentAllowance(error: unknown): Answer<never> {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'the daily Durable Objects allowance is spent',
      cause: error instanceof Error ? error.message : String(error),
    }),
  );
  return { status: 'allowance-spent' };
}

/**
 * One account's data, in one Durable Object: its workspaces, items,
 * associations and change log. Reached by account name at runtime
 * (`env.ACCOUNT.idFromName(name)`), created on first touch, named nowhere in
 * configuration - which is the whole reason this shape was chosen over a
 * database per account (see
 * [account-storage-options.md](../../../../docs/account-storage-options.md)).
 *
 * **Nothing outside `src/accounts/` talks to an account's data.** The HTTP
 * layer holds a handle from `openAccount` and calls the operations below; it
 * never reaches a table. That is what made moving the data here mechanical,
 * and it is what keeps the next move cheap.
 *
 * Every call brings the account up to date first. It costs nothing after the
 * first one - the object stays in memory and remembers - and on the first call
 * after a deploy it is the only moment an outstanding change can be applied,
 * because no deploy step can reach an object that does not exist yet.
 *
 * **Completed by the composition root** (`worker.ts`, which deploys it as
 * `AccountStore`): which connectors are pulled is the registry's to say, and
 * an account's store may not import a connector.
 */
export abstract class AccountStoreBase extends DurableObject<Env> implements AccountStoreRpc {
  /** The connectors Cockpit pulls from, whose connections this store keeps a check armed for ("Check a pulled connector on its cadence through the generic host", issue 891). */
  protected abstract pulledConnectorIds(): readonly string[];
  /** Which connectors mirror an Item's open state back to their source - the registry's to say (issue 893). */
  protected abstract mirroringConnectorIds(): readonly string[];
  /** What each connector is called and whether it reads newsletters, which the reading digest asks and the store may not read off the registry (issue 2446). */
  protected abstract digestConnectorFacts(): ConnectorFacts;

  #db: AccountDb | null = null;
  #upToDate = false;
  /** Whether this account's Agents are all retired and its routine connections gone - see `#retireAgents`. */
  #agentsRetired = false;
  /** The calls each app's grant was admitted for, newest last - see `appCaptureArrived`. */
  #appCaptures = new Map<string, number[]>();
  /** The `find_items` calls each app's grant was admitted for - see `appFindArrived`. */
  #appFinds = new Map<string, FindCalls>();
  /** The transcriptions this account was sent, refused ones included, newest last - see `transcriptionArrived`. */
  #transcriptions: number[] = [];

  /** All workspaces of the account. */
  workspaces(accountName: string): Answer<Workspace[]> {
    return this.#answer(accountName, (db) => listWorkspaces(db, accountName));
  }

  /**
   * The read model for one workspace, or `missing` when there is no such
   * workspace: its open Items and those finished in the last day, with their
   * rows, and how many finished ones it leaves out ("Open a Workspace without
   * its finished Items", issue 1435).
   */
  snapshot(accountName: string, workspaceId: string): Answer<AccountSnapshot> {
    return this.#answer(accountName, (db) => {
      // POC (own-event refetch): before every row this answer carries, the
      // workspace included - `watermark` says why the order is the whole safety
      // argument, and the workspace is as much a row it vouches for as the
      // items are.
      const upTo = watermark(db, accountName);
      const workspace = getWorkspace(db, accountName, workspaceId);
      if (!workspace) throw new WorkspaceNotFoundError(workspaceId);
      const finishedAfter = finishedKeptAfter(new Date());
      const ofTheRead = { finishedAfter };
      const panelsRead = listPanelsInWorkspace(db, accountName, workspaceId);
      const stageListsRead = listStageLists(db, accountName, workspaceId);
      // The Panels whose board has a Closed column: of items, drawn as a board, with a list that has endings.
      const closedBoards = panelsRead
        .filter((panel) => panelTakesItems(panel) && panelIsBoard(panel))
        .filter((panel) => stageListsRead.some((list) => list.id === panel.stageListId && liveEndings(list).length > 0))
        .map((panel) => panel.id);
      return {
        upTo,
        workspace,
        items: listOpenItems(db, accountName, workspaceId, ofTheRead),
        finishedItemsLeftOut: countFinishedLeftOut(db, accountName, workspaceId, finishedAfter),
        dashboards: listDashboards(db, accountName, workspaceId),
        closedCounts: countClosedLeftOut(db, accountName, workspaceId, closedBoards, finishedAfter),
        panels: panelsRead,
        layouts: listLayoutsInWorkspace(db, accountName, workspaceId),
        filings: listFilingsInWorkspace(db, accountName, workspaceId, ofTheRead),
        children: listChildRowsInWorkspace(db, accountName, workspaceId, ofTheRead),
        associations: listAssociationsForWorkspace(db, accountName, workspaceId, ofTheRead),
        attachments: listAttachmentsInWorkspace(db, accountName, workspaceId, ofTheRead),
        additions: listAdditionsInWorkspace(db, accountName, workspaceId, ofTheRead),
        conversations: listConversationsInWorkspace(db, accountName, workspaceId, ofTheRead),
        // Which of them *Email…* may use is the Worker's to say, knowing the
        // connectors (issue 1708); the store names its connections and no more.
        connections: sourceAccountsIn(db, accountName, workspaceId).map(({ id, connectorId, displayName, follows }) => ({
          id,
          connectorId,
          displayName,
          follows: follows ?? null,
        })),
        itemFormPresentation: getItemFormPresentation(db, accountName),
        followUpDays: getFollowUpDays(db, accountName),
        replyDays: getReplyDays(db, accountName),
        guides: listSettledGuides(db, accountName),
        duplicates: listDuplicatesInWorkspace(db, accountName, workspaceId),
        agentRuns: listOpenAgentRuns(db, accountName, workspaceId),
        whiteboards: listWhiteboards(db, accountName, workspaceId, ofTheRead),
        stageLists: stageListsRead,
        // The story of each Item this read carries, found by Item id, and the Panel the digest files them on (issue 2447).
        stories: storiesInWorkspace(db, accountName, workspaceId, ofTheRead),
        digestPanelId: digestPanelIdOf(db, accountName, workspaceId),
      };
    });
  }

  /**
   * One page of what a Panel has closed with one ending, newest first, with the filings and files of those Items
   * ("Endings: the board's Done column forgets closings after a day", issue 1958): the read an ending row of the board
   * opens with. `missing` where there is no such Workspace, or no such Panel in it, as `snapshot` and `finishedItems`
   * answer. Read from the Panel's filings, never the Workspace's Items (`closedPageQuery`).
   */
  closedItems(
    accountName: string,
    workspaceId: string,
    panelId: string,
    endingId: string | null,
    after: ClosedCursor | null,
  ): Answer<ClosedItems> {
    return this.#answer(accountName, (db) => {
      const upTo = watermark(db, accountName);
      if (!getWorkspace(db, accountName, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
      if (workspaceOfPanel(db, accountName, panelId) !== workspaceId) throw new PanelNotFoundError(panelId);
      const page = listClosedPage(db, accountName, workspaceId, panelId, endingId, after, CLOSED_PAGE_SIZE);
      const ofTheRead = { itemIds: page.items.map((item) => item.id) };
      return {
        upTo,
        items: page.items,
        more: page.more,
        filings: listFilingsInWorkspace(db, accountName, workspaceId, ofTheRead),
        attachments: listAttachmentsInWorkspace(db, accountName, workspaceId, ofTheRead),
        additions: listAdditionsInWorkspace(db, accountName, workspaceId, ofTheRead),
        children: listChildRowsInWorkspace(db, accountName, workspaceId, ofTheRead),
        stories: storiesInWorkspace(db, accountName, workspaceId, ofTheRead),
      };
    });
  }

  /**
   * One Workspace's finished Items with their filings and files ("Fetch a
   * Workspace's finished Items the first time All items opens", issue 1434): its
   * own read rather than a slice of the snapshot, since only *All items* draws
   * them. `missing` where there is no such Workspace, as `snapshot` answers.
   * Stamped before any row it carries, for the reason `snapshot`'s is.
   */
  finishedItems(accountName: string, workspaceId: string): Answer<FinishedItems> {
    return this.#answer(accountName, (db) => {
      const upTo = watermark(db, accountName);
      if (!getWorkspace(db, accountName, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
      return {
        upTo,
        items: listFinishedItems(db, accountName, workspaceId),
        filings: listFilingsInWorkspace(db, accountName, workspaceId, 'finished'),
        attachments: listAttachmentsInWorkspace(db, accountName, workspaceId, 'finished'),
        additions: listAdditionsInWorkspace(db, accountName, workspaceId, 'finished'),
        children: listChildRowsInWorkspace(db, accountName, workspaceId, 'finished'),
        stories: storiesInWorkspace(db, accountName, workspaceId, 'finished'),
      };
    });
  }

  /**
   * The Panels Items landed on this week, by the store's clock, with their
   * counts for the last 24 hours and 7 days: what Capture ranks its buttons
   * under *File on* from ("Capture: offer today's and this week's most-used
   * Panels…", issue 1743).
   */
  mostUsedPanels(accountName: string): Answer<MostUsedPanel[]> {
    return this.#answer(accountName, (db) => listMostUsedPanels(db, accountName, new Date()));
  }

  /**
   * Every live Workspace with its Dashboards, Panels and Layouts and nothing
   * of the Items - what the list of Panels an app allowed to read is made from
   * ("Read a Panel from an app allowed only to read", issue 1445).
   */
  panelCatalogue(accountName: string): Answer<ReadableWorkspace[]> {
    return this.#answer(accountName, (db) => listWorkspaces(db, accountName).map((workspace) => readableWorkspace(db, accountName, workspace)));
  }

  /** `panelCatalogue` with each Workspace's stage lists: what a change of a Panel's stages is planned against ("MCP structure tools: a connected app can't set a Panel's stages, view or filter", issue 2316). */
  panelCatalogueWithStages(accountName: string): Answer<ReadableWorkspaceWithStages[]> {
    return this.#answer(accountName, (db) =>
      listWorkspaces(db, accountName).map((workspace) => ({
        ...readableWorkspace(db, accountName, workspace),
        stageLists: listStageLists(db, accountName, workspace.id),
      })),
    );
  }

  /**
   * How the account is arranged ("MCP structure tools: a connected app can't see
   * how Cockpit is arranged", issue 2312), in one call: with no scope the live
   * Workspaces and their Dashboards, names and ids alone and nothing per Panel;
   * with a scope the one Workspace or Dashboard it names, read whole (its
   * Dashboards, Panels, Layouts and stage lists), or the refusal where it names
   * none or several. Nothing is read per Item.
   */
  structure(accountName: string, scope: string | null): Answer<StructureRead> {
    return this.#answer(accountName, (db) => {
      const names = this.#names(db, accountName);
      if (scope === null) return { shown: 'names', workspaces: names };
      const found = findPlace(names, scope);
      if (!found.ok) return { shown: 'refused', refusal: found.refusal };
      const workspace = getWorkspace(db, accountName, found.workspaceId)!;
      return {
        shown: 'place',
        workspace: {
          workspace,
          dashboards: listDashboards(db, accountName, workspace.id),
          panels: listPanelsInWorkspace(db, accountName, workspace.id),
          layouts: listLayoutsInWorkspace(db, accountName, workspace.id),
        },
        stageLists: listStageLists(db, accountName, workspace.id),
        dashboardId: found.dashboardId,
      };
    });
  }

  /**
   * One whiteboard with what it holds, bounded by that board ("Whiteboard Panels
   * over MCP", issue 2298). `missing` for a Panel that is deleted, never held, in a
   * deleted Workspace or not a whiteboard, the same answer for each.
   */
  whiteboard(accountName: string, panelId: string): Answer<WhiteboardRead> {
    return this.#answer(accountName, (db) => readWhiteboard(db, accountName, panelId));
  }

  /**
   * What one Panel is read from: its Workspace's rows without the ones a Panel
   * never draws (associations, attachments, duplicates and the Item
   * form's presentation), so a widget's refresh every half hour does not pay
   * for the whole snapshot. `missing` for a Panel that is deleted, one never
   * held, and one in a deleted Workspace, which are the same answer.
   */
  panelReadInputs(accountName: string, panelId: string): Answer<ReadableSnapshot> {
    return this.#answer(accountName, (db) => {
      const workspaceId = workspaceOfPanel(db, accountName, panelId);
      const workspace = workspaceId && getWorkspace(db, accountName, workspaceId);
      if (!workspaceId || !workspace) throw new PanelNotFoundError(panelId);
      return {
        workspace,
        items: listOpenItems(db, accountName, workspaceId),
        dashboards: listDashboards(db, accountName, workspaceId),
        panels: listPanelsInWorkspace(db, accountName, workspaceId),
        layouts: listLayoutsInWorkspace(db, accountName, workspaceId),
        filings: listFilingsInWorkspace(db, accountName, workspaceId),
        agentRuns: listOpenAgentRuns(db, accountName, workspaceId),
      };
    });
  }

  /**
   * Writes what an Item means now, and works out which of this account's other
   * Items say the same thing ("Flag a captured note that says what another one
   * already said", issue 407).
   *
   * **The reading arrives, the pairing happens here.** Reading a note is a call
   * to a model and belongs in a job (`jobs/enrichment.ts`); comparing one
   * reading against every other is a query, and a query belongs where the rows
   * are - which is also what keeps a thousand numbers per Item from crossing
   * the binding more than once.
   *
   * **The write and the pairing are one transaction**, so an Item is never left
   * carrying a meaning nothing has been compared against.
   *
   * Answers whether there was an Item to read, rather than `missing`: the job
   * that calls this holds an id from minutes ago, and an Item dismissed and
   * erased in the meantime is the ordinary case (`item` above answers null for
   * the same reason).
   */
  rememberWhatAnItemMeans(
    accountName: string,
    itemId: string,
    model: string,
    reading: number[],
  ): Answer<'remembered' | 'no such item'> {
    return this.#answer(accountName, (db) => {
      const item = getItem(db, accountName, itemId);
      if (!item) return 'no such item' as const;

      const at = new Date().toISOString();
      db.transaction((tx) => {
        rememberMeaning(tx, accountName, itemId, model, reading, at);
        const same = saidAgainBy(reading, meaningsToCompareWith(tx, accountName, itemId, model));
        replaceDuplicatesOf(
          tx,
          accountName,
          itemId,
          same.map((other) => ({ ...pairOf(itemId, other.itemId), howAlike: other.howAlike })),
          at,
        );
      });
      return 'remembered' as const;
    });
  }

  /**
   * The open Items nothing has read yet, from `after` onwards - one batch of
   * what `pnpm duplicates:backfill` walks ("Give every item already there a
   * vector", issue 409).
   *
   * Their two texts come back with them, so deciding whether there is anything
   * to read is the caller's and stays where the rule lives (`whatAnItemSays`,
   * domain/duplicates.ts) rather than being a second spelling of it in SQL.
   */
  itemsToRead(
    accountName: string,
    model: string,
    after: string | null,
    limit: number,
  ): Answer<{ id: string; title: string; description: string | null }[]> {
    return this.#answer(accountName, (db) => itemsToRead(db, accountName, model, after, limit));
  }

  /**
   * Writes what a batch of Items mean, and works out which of this account's
   * Items say the same thing ("Give every item already there a vector", issue
   * 409).
   *
   * **The batch's readings go in before any of them is paired**, so two notes
   * read in the same batch find each other - and every reading this account
   * holds is read once for the whole batch rather than once per Item, which is
   * what keeps a backfill over a few thousand notes from being quadratic
   * (`everyMeaning`, repo.ts).
   *
   * **Pairs are worked out from the readings rather than carried in**, which is
   * what makes a reading whose pairs were never written repair itself: the next
   * reading that matches it writes the pair from both readings, without either
   * note being read again.
   *
   * **One transaction for the batch**, so a run that stops leaves whole batches
   * behind it and never an Item carrying a meaning nothing was compared against.
   *
   * Answers which Items were written. One that has gone, or been finished with
   * or dismissed, since the reading was asked for is left out rather than
   * refused - the ordinary case for a batch read a moment ago, exactly as
   * `rememberWhatAnItemMeans` above answers for one.
   */
  rememberWhatTheseItemsMean(
    accountName: string,
    model: string,
    readings: readonly { itemId: string; reading: number[] }[],
  ): Answer<{ remembered: string[] }> {
    return this.#answer(accountName, (db) => {
      const stillThere = readings.filter((one) => {
        const item = getItem(db, accountName, one.itemId);
        return item !== null && couldStillBeActedOn(item);
      });
      if (stillThere.length === 0) return { remembered: [] };

      const at = new Date().toISOString();
      db.transaction((tx) => {
        for (const one of stillThere) {
          rememberMeaning(tx, accountName, one.itemId, model, one.reading, at);
        }
        const held = everyMeaning(tx, accountName, model);
        for (const one of stillThere) {
          const same = saidAgainBy(
            one.reading,
            held.filter((other) => other.itemId !== one.itemId),
          );
          replaceDuplicatesOf(
            tx,
            accountName,
            one.itemId,
            same.map((other) => ({ ...pairOf(one.itemId, other.itemId), howAlike: other.howAlike })),
            at,
          );
        }
      });
      return { remembered: stillThere.map((one) => one.itemId) };
    });
  }

  /**
   * Forgets what an Item means, and every pair built on it - for an Item whose
   * two texts have been emptied, which now says nothing to compare.
   *
   * Its own method rather than a null reading handed to the one above, because
   * it is a different thing happening: not "this is what it means now" but
   * "there is nothing here to mean".
   *
   * **The forgetting is stamped with the time like a reading is**, which is
   * what tells the tabs already drawing the mark to drop it (`forgetMeaning`,
   * repo.ts).
   */
  forgetWhatAnItemMeans(accountName: string, itemId: string): Answer<null> {
    return this.#answer(accountName, (db) => {
      forgetMeaning(db, accountName, itemId, new Date().toISOString());
      return null;
    });
  }

  /**
   * One item by its id, or null where this account holds no such item.
   *
   * The one read that names an item without a workspace beside it, which is
   * safe for the reason every method here takes the account's name: the query
   * filters on the account, so an id belonging to somebody else matches no row.
   */
  item(accountName: string, itemId: string): Answer<Item | null> {
    return this.#answer(accountName, (db) => getItem(db, accountName, itemId));
  }

  /** The title of the Item this one was merged into, or null where it was not merged away. */
  mergedInto(accountName: string, itemId: string): Answer<string | null> {
    return this.#answer(accountName, (db) => mergedIntoTitle(db, accountName, itemId));
  }

  /**
   * One attachment by its id, with the R2 key its bytes are stored under -
   * what the download route reads (`apps/api/src/http/app.ts`; "Attach a
   * file to an item", issue 441). Null rather than `missing`, the same
   * choice `item` above makes: the caller answers 404 either way, and there
   * is nothing this account failed to have brought up to date over an id
   * that never named a row here.
   */
  attachmentForDownload(
    accountName: string,
    attachmentId: string,
  ): Answer<AttachmentForDownload | null> {
    return this.#answer(accountName, (db) => getAttachmentForDownload(db, accountName, attachmentId));
  }

  /**
   * Whether this account already has an attachment by this id - what the
   * upload route checks *before* ever writing to R2 ("Attach a file to an
   * item", issue 441). An id reusing an existing attachment's must never
   * reach `ATTACHMENTS.put`: `add_attachment`'s own handler
   * (`command-service.ts`) decides whether reusing it is a genuine replay
   * or a refusal, and both of those are only safe to decide *before* a
   * second upload's bytes could have overwritten the object the existing
   * row names.
   */
  attachmentExists(accountName: string, attachmentId: string): Answer<boolean> {
    return this.#answer(accountName, (db) => getAttachment(db, accountName, attachmentId) !== null);
  }

  /** The files on one Item, oldest first: what `update_item` names a file to remove by ("MCP changes and deletes: add and remove files in create_item and update_item", issue 1813). */
  attachmentsOfItem(accountName: string, itemId: string): Answer<{ id: string; filename: string }[]> {
    return this.#answer(accountName, (db) =>
      listAttachmentsOfItem(db, accountName, itemId).map(({ id, filename }) => ({ id, filename })),
    );
  }

  /**
   * Every live Panel of one Workspace that takes items - what a routing
   * proposal may choose from ("Propose where a captured note belongs, without
   * filing it there", issue 298). A Filter is excluded here rather than left
   * to the caller, the same rule the File… window applies client-side:
   * nothing is ever filed on one, so proposing one would be a chip that can
   * never be taken. A Panel flagged Never propose is excluded too ("Keep a
   * Panel out of proposals with Never propose", issue 848), read here at
   * proposal time so clearing the flag offers it again.
   *
   * `missing` where the Workspace itself has gone, the same as `snapshot`
   * above answers for the same reason: a Workspace's own tombstone leaves its
   * Dashboards and Panels untouched, so without this check a deleted
   * Workspace's Panels would still read as live.
   */
  panelsThatTakeItems(accountName: string, workspaceId: string): Answer<Panel[]> {
    return this.#answer(accountName, (db) => {
      if (!getWorkspace(db, accountName, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
      return listPanelsInWorkspace(db, accountName, workspaceId).filter(
        (panel) => panelTakesItems(panel) && !panel.neverPropose,
      );
    });
  }

  /**
   * The names of the places a capture may reach - every live Workspace, or
   * only `workspaceId` where it is given - with each one's live Dashboards and
   * their live Panels, of every kind and Never propose or not ("File a capture
   * on the panels you name, read from the spoken path", issue 1116). What a
   * place the note names is read against. Empty where `workspaceId` has gone.
   */
  placeTree(accountName: string, workspaceId: string | null): Answer<PlaceTreeWorkspace[]> {
    return this.#answer(accountName, (db) =>
      listWorkspaces(db, accountName)
        .filter((workspace) => workspaceId === null || workspace.id === workspaceId)
        .map((workspace) => {
          const panels = listPanelsInWorkspace(db, accountName, workspace.id);
          return {
            id: workspace.id,
            name: workspace.name,
            dashboards: listDashboards(db, accountName, workspace.id).map((dashboard) => ({
              id: dashboard.id,
              name: dashboard.name,
              panels: panels
                .filter((panel) => panel.dashboardId === dashboard.id)
                .map((panel) => ({ id: panel.id, name: panel.name, kind: panel.kind })),
            })),
          };
        }),
    );
  }

  /**
   * What a routing proposal reads beside the note itself, in one round trip
   * ("Learn where notes belong from where you actually file them", issue
   * 299): the most recent 50 settled decisions for one workspace whose chosen
   * panel still exists, and what else it has captured lately and not yet
   * filed. No longer reads the Workspace's own correction ("Cap the routing
   * prompt to the last 50 decisions on panels that still exist, and drop the
   * correction override", issue 450).
   */
  routingContext(
    accountName: string,
    workspaceId: string,
    excludeItemId: string,
  ): Answer<{ history: DecisionHistoryEntry[]; recentlyCaptured: string[] }> {
    return this.#answer(accountName, (db) => ({
      history: decisionHistoryForWorkspace(db, accountName, workspaceId),
      recentlyCaptured: recentlyCapturedUnfiled(db, accountName, workspaceId, excludeItemId),
    }));
  }

  /**
   * What a suggestion call reads beside a waiting note: the Panels it may be
   * filed on with what each holds, the notes most like it with where they sit
   * and the lookup's ranking, and the open Items nearest it in meaning
   * (`filingContextFor`).
   */
  filingContext(accountName: string, noteId: string, workspaceId: string, model: string, asOf?: string): Answer<FilingContext> {
    return this.#answer(accountName, (db) => filingContextFor(db, accountName, { id: noteId, workspaceId }, model, asOf));
  }

  /**
   * The last `count` notes filed out of the Inbox for the first time, newest
   * first - what the scoring command replays ("Inbox filing suggestions: there is no way to tell how often the suggestion is right", issue 2107). Reads only.
   */
  firstFilings(accountName: string, count: number): Answer<FirstFiling[]> {
    return this.#answer(accountName, (db) => firstFilingsOf(db, accountName, count));
  }

  /** One note to replay, with where it sits now (see `firstFilings`). Reads only. */
  noteToReplay(accountName: string, itemId: string): Answer<NoteToReplay | null> {
    return this.#answer(accountName, (db) => noteToReplay(db, accountName, itemId));
  }

  /**
   * The distinct time zones of the account's latest captures, most recent
   * first - the calendars a capture without a readable one of its own is read
   * on ("Read a due date you say when you capture, on your own calendar", issue
   * 1077).
   */
  recentCapturedTimeZones(accountName: string): Answer<string[]> {
    return this.#answer(accountName, (db) => recentCapturedTimeZones(db, accountName));
  }

  /** How many days after today ending a wait makes an Item due, from Settings › Follow-ups (issue 1952). */
  replyDays(accountName: string): Answer<number> {
    return this.#answer(accountName, (db) => getReplyDays(db, accountName));
  }

  /** What a Merge's description is made from. */
  storySources(accountName: string, itemId: string, limit: number): Answer<StorySources | null> {
    return this.#answer(accountName, (db) => storySources(db, accountName, itemId, limit));
  }

  /** What a Split is proposed from ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828). */
  splitSources(accountName: string, itemId: string): Answer<SplitSources | null> {
    return this.#answer(accountName, (db) => splitSources(db, accountName, itemId));
  }

  /** Whether the Item is on a live Panel already, or inside an open Item: no Inbox suggestion is asked for it ("File a note on Panels from Capture, skipping the Inbox", issue 1101; issue 2088). */
  itemIsFiled(accountName: string, itemId: string): Answer<boolean> {
    return this.#answer(accountName, (db) => isItemFiled(db, accountName, itemId) || !isInTheInbox(db, accountName, itemId));
  }

  /** The due date a pulled connection gave the Item, or null (issue 1409). */
  givenDueDateOf(accountName: string, itemId: string): Answer<string | null> {
    return this.#answer(accountName, (db) => givenDueDateOf(db, accountName, itemId));
  }

  /**
   * What a title or description proposal reads about how this account
   * writes ("Learn how you write from the titles you correct", issue 394;
   * `docs/text-learning.md`, "What goes into the prompt"). Per account rather
   * than per Workspace, deliberately unlike `routingContext` above (`docs/
   * text-learning.md`, "Scope: per account").
   *
   * **Bounded to the last 30 days**: the corrections, and the ratio of
   * corrected to judgeable items, which is `null` below a floor of 3 unchanged
   * texts ("Cap the text-learning prompt to the last 30 days, and drop rules
   * and pinned examples as inputs", issue 451).
   */
  textLearningContext(accountName: string): Answer<{
    promptCorrections: TextCorrectionEntry[];
    promptStood: WhatStood | null;
  }> {
    return this.#answer(accountName, (db) => {
      const corrections = textCorrectionsForAccount(db, accountName);
      const items = judgeableItemsForAccount(db, accountName);
      const cutoff = textLearningWindowCutoff(new Date());
      const promptCorrections = corrections.filter((entry) => withinTextLearningWindow(entry.recordedAt, cutoff));
      // Windowed the same way `promptCorrections` is:
      // `deriveWhatStoodForPrompt` has to agree with exactly what
      // `promptCorrections` shows, or a text corrected today whose proposal is
      // otherwise stale would read as corrected in one section and uncounted
      // in the other. The same test `renderOneTextCorrection` renders by, so a
      // correction later edited back to Cockpit's own words counts nowhere.
      const promptCorrectedItemIds = new Set(
        promptCorrections.filter(correctionStillVisible).map((entry) => entry.itemId),
      );
      return {
        promptCorrections,
        promptStood: deriveWhatStoodForPrompt(items, promptCorrectedItemIds, cutoff),
      };
    });
  }

  /**
   * Every item in one Workspace's Inbox with a captured note - the rest of
   * the inbox a settled filing re-proposes ("Re-propose the rest of the
   * inbox the moment you file one", issue 300).
   */
  unfiledItemsInWorkspace(
    accountName: string,
    workspaceId: string,
  ): Answer<UnfiledCandidate[]> {
    return this.#answer(accountName, (db) => unfiledItemsInWorkspace(db, accountName, workspaceId));
  }

  /**
   * What a filing's refresh weighs its candidates by: the meaning of each
   * candidate, and of each note filed in the Workspace since `since` - `null`
   * for the latter where `since` is, the previous refresh being unknown
   * ("Cut what cleaning up a captured note costs", issue 887).
   */
  meaningsForRefresh(
    accountName: string,
    workspaceId: string,
    since: string | null,
    candidateIds: string[],
    model: string,
  ): Answer<{
    filings: (number[] | null)[] | null;
    candidates: { itemId: string; reading: number[] | null; addresses: string[] }[];
    filedAddresses: string[];
  }> {
    return this.#answer(accountName, (db) => {
      const shared = addressesForRefresh(db, accountName, workspaceId, since, candidateIds);
      return {
        filings: since === null ? null : filingMeaningsSince(db, accountName, workspaceId, since, model),
        candidates: meaningsOfItems(db, accountName, candidateIds, model).map((one) => ({
          ...one,
          addresses: shared.candidates.get(one.itemId) ?? [],
        })),
        filedAddresses: shared.filed,
      };
    });
  }

  claudeStartsFor(accountName: string, itemId: string): Answer<{ starts: ClaudeStart[]; lastSend: { startId: string | null } | null }> {
    return this.#answer(accountName, (db) => ({ starts: liveClaudeStarts(db, accountName), lastSend: latestSendOfItem(db, accountName, itemId) }));
  }

  startExamplesFor(accountName: string, itemId: string, startIds: string[]): Answer<{ panels: string[]; examples: Record<string, StartExample[]> }> {
    return this.#answer(accountName, (db) => ({
      panels: panelNamesOfItem(db, accountName, itemId),
      examples: Object.fromEntries(startExamples(db, accountName, startIds, itemId)),
    }));
  }

  askedOfRun(accountName: string, runId: string): Answer<AskedOfRun | null> {
    return this.#answer(accountName, (db) => askedOfRun(db, accountName, runId) ?? null);
  }

  knownAskLabels(accountName: string): Answer<string[]> {
    return this.#answer(accountName, (db) => knownAskLabels(db, accountName));
  }

  recordAskLabel(accountName: string, runId: string, label: string): Answer<AskedOfRun | null> {
    return this.#answer(accountName, (db) => {
      setAskLabel(db, accountName, runId, label);
      const run = askedOfRun(db, accountName, runId);
      return run ? (earlierUnansweredSend(db, accountName, run) ?? null) : null;
    });
  }

  /**
   * Records when one Workspace's refresh last ran, and reads it back. **Beside
   * the refresh asks, in the same key-value storage and for the same reason**
   * (`recordRefreshAsk`): it is a hint about which filings a refresh has
   * already weighed, and losing it only makes the next refresh consider every
   * candidate instead of the close ones.
   */
  recordRefreshRan(accountName: string, refresh: string, at: string): Answer<null> {
    this.ctx.storage.kv.put(refreshRanKey(accountName, refresh), at);
    return { status: 'ok', value: null };
  }

  /** When one refresh last ran, or null where none is recorded. */
  lastRefreshRan(accountName: string, refresh: string): Answer<string | null> {
    return { status: 'ok', value: this.ctx.storage.kv.get<string>(refreshRanKey(accountName, refresh)) ?? null };
  }

  /**
   * Records an ask for one refresh as the latest, unless a later one is
   * already recorded ("Debounce the settle-triggered repropose fan-out across
   * a real time window", issue 582).
   *
   * **In the object's key-value storage, not a table.** It is a scheduling
   * hint rather than the account's data: nothing reads it but the refresh it
   * gates, a backup skips it with the rest of `_cf_` (`backup.ts`), and
   * losing it costs one refresh running twice. Synchronous, so the read and
   * the write below cannot have another ask land between them.
   */
  recordRefreshAsk(accountName: string, refresh: string, ask: RefreshAsk): Answer<null> {
    const key = refreshAskKey(accountName, refresh);
    this.ctx.storage.kv.put(key, laterOf(this.ctx.storage.kv.get<RefreshAsk>(key) ?? null, ask));
    return { status: 'ok', value: null };
  }

  /** The latest ask recorded for one refresh, or null where none ever was. */
  latestRefreshAsk(accountName: string, refresh: string): Answer<RefreshAsk | null> {
    return { status: 'ok', value: this.ctx.storage.kv.get<RefreshAsk>(refreshAskKey(accountName, refresh)) ?? null };
  }

  /**
   * Queues one rewrite attempt, "Pending" until `recordRewriteOutcome` below
   * settles it ("See the history of what Cockpit proposed for the Inbox's
   * items", issue 444). Written by the enrichment job (and the route that
   * fires it) and by nothing else.
   */
  queueRewriteAttempt(accountName: string, attempt: QueuedRewriteAttempt): Answer<null> {
    return this.#answer(accountName, (db) => {
      queueRewriteAttempt(db, attempt);
      return null;
    });
  }

  /**
   * Settles one queued rewrite attempt by its own id - a queue retry of the
   * same attempt calls this again with the same id, updating that one row
   * rather than adding another (issue 444). Written by the enrichment job and
   * by nothing else.
   */
  recordRewriteOutcome(accountName: string, attemptId: string, outcome: RewriteOutcome): Answer<null> {
    return this.#answer(accountName, (db) => {
      recordRewriteOutcome(db, accountName, attemptId, outcome);
      return null;
    });
  }

  /** Every rewrite attempt for one item, most recent first - the table opened from that item's own menu (issue 444). */
  rewriteHistoryForItem(accountName: string, itemId: string): Answer<RewriteHistoryEntryRow[]> {
    return this.#answer(accountName, (db) => rewriteHistoryForItem(db, accountName, itemId));
  }

  /**
   * The source accounts one Workspace has connected, oldest first ("Connect a
   * Microsoft Teams source account", issue 485) - without the credential
   * sealed in each, which `sourceAccountsIn` (repo.ts) says why it never
   * carries.
   *
   * Its own read rather than a slice of the Workspace's snapshot, because the window that shows it is
   * opened now and then, and every other device on the Workspace would
   * otherwise carry this on every read of it.
   */
  sourceAccounts(accountName: string, workspaceId: string): Answer<SourceAccount[]> {
    return this.#answer(accountName, (db) => {
      // Asked rather than assumed, so a Workspace deleted in another tab is a
      // 404 rather than an empty list that reads as "nothing connected".
      if (!getWorkspace(db, accountName, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
      return sourceAccountsIn(db, accountName, workspaceId);
    });
  }

  /**
   * The connection one Workspace holds to an account at a source, by the key
   * that source names it with - what an inbound push is matched against ("Save
   * a Teams message to Cockpit", issue 486). Null where this Workspace holds
   * no such connection, which is what a push naming nobody gets.
   *
   * **No Workspace check, unlike `sourceAccounts` above.** Nobody typed this
   * Workspace's id: it comes from the directory the connection itself wrote,
   * so a Workspace that has gone is "no such connection" rather than a 404
   * anybody could tell apart from one.
   */
  connectionUnder(
    accountName: string,
    workspaceId: string,
    connectorId: string,
    externalAccountKey: string,
  ): Answer<{ id: string } | null> {
    return this.#answer(
      accountName,
      (db) => connectionUnder(db, accountName, workspaceId, connectorId, externalAccountKey) ?? null,
    );
  }

  /**
   * The sealed credential of one connection, for the connector about to use it
   * (issue 486) - opened by nothing here, this being the store rather than the
   * Worker that holds the key.
   */
  sealedCredential(
    accountName: string,
    sourceAccountId: string,
  ): Answer<{ sealedCredential: string; credentialNonce: string; externalAccountKey: string | null } | null> {
    return this.#answer(
      accountName,
      (db) => sealedCredentialOf(db, accountName, sourceAccountId) ?? null,
    );
  }

  /**
   * An app connected to this account calling `create_item` ("Connect Claude
   * to Cockpit, and capture an item from it", issue 599): admitted, or refused
   * as one of too many calls from that one grant in a minute.
   *
   * **Counted here, in memory**: every `create_item` call a grant makes passes
   * through this one object one at a time,
   * since a grant acts for one person and so for one account. A count lost to
   * the object being evicted starts a flood's window over, which is all it
   * costs. Nothing is read or written, so it answers before the account is
   * brought up to date rather than waiting on that.
   */
  appCaptureArrived(grantId: string, at: string): 'admitted' | 'too-many' {
    const calls = admittedCalls(
      this.#appCaptures.get(grantId) ?? [],
      Date.parse(at),
      APP_CAPTURES_PER_MINUTE,
    );
    if (!calls) return 'too-many';
    this.#appCaptures.set(grantId, calls);
    return 'admitted';
  }

  /**
   * An app connected to this account calling `find_items` ("Find items in
   * Cockpit by text and condition, over MCP", issue 1242): admitted, or refused
   * as one of too many from that one grant in a minute or in a UTC day.
   *
   * **Counted here, in memory, apart from capture's count**, for the reason
   * `appCaptureArrived` is counted here: a grant acts for one person and so for
   * one account, and a count lost to the object being evicted starts the
   * windows over, which is all it costs.
   */
  appFindArrived(grantId: string, at: string): 'admitted' | 'too-many-this-minute' | 'too-many-today' {
    const { answer, calls } = admittedFind(this.#appFinds.get(grantId), Date.parse(at));
    this.#appFinds.set(grantId, calls);
    return answer;
  }

  /**
   * One page of the Items matching a connected app's `find_items` ("Find items
   * in Cockpit by text and condition, over MCP", issue 1242).
   *
   * **Where each Item is filed, and its files' names, are read for the page's
   * Items only**, after the page is cut ("Give attachment links with found
   * items, over MCP", issue 1244), so what a search costs is the account's Items
   * (`listItemsToSearch`) and not their filings or files.
   *
   * **Naming a Panel reads the Panels and filings of the Workspaces in scope,
   * and only then** ("Find items on a panel, over MCP", issue 1243): the Items
   * are those of the Workspaces having a Panel of that name (`itemsOnPanelsNamed`),
   * and where no Workspace in scope has one the answer is the names there are.
   */
  findItems(accountName: string, search: ItemSearch): Answer<FindAnswer> {
    return this.#answer(accountName, (db) => {
      const panelName = search.panel;
      let candidates: Item[];
      if (panelName === null) {
        candidates = listItemsToSearch(db, accountName, search.workspaceId, search.includeDone);
      } else {
        // A Panel is named, so the Panels and filings of the Workspaces in scope
        // are read now and not before ("Find items on a panel, over MCP", issue 1243).
        const inScope = listWorkspaces(db, accountName).filter(
          (workspace) => search.workspaceId === null || workspace.id === search.workspaceId,
        );
        const panelsOf = inScope.map((workspace) => ({
          workspaceId: workspace.id,
          panels: listPanelsInWorkspace(db, accountName, workspace.id),
        }));
        const withTheName = panelsOf.filter(({ panels }) => panelsNamed(panels, panelName).length > 0);
        if (withTheName.length === 0) {
          return { noSuchPanel: true as const, panelNames: distinctPanelNames(panelsOf.flatMap(({ panels }) => panels)) };
        }
        // An Item belonging to no Workspace yet is in every one's list but filed on no Panel.
        const found = new Map<string, Item>();
        for (const { workspaceId, panels } of withTheName) {
          const board = this.#board(db, accountName, workspaceId, panels);
          for (const item of itemsOnPanelsNamed(board, panelName, search.today)) found.set(item.id, item);
        }
        candidates = [...found.values()];
      }
      const page = pageOfMatches(candidates, search);
      return { items: this.#asFound(db, accountName, page.items), next: page.next };
    });
  }

  /** These Items as a reply carries them, each with where it is filed, its stage and its files' names. */
  #asFound(db: AccountDb, accountName: string, found: readonly Item[]): FoundItem[] {
    // In groups, since a statement takes 100 bound values and the account's name is bound beside the ids.
    return inGroupsOf(found, 30).flatMap((some) => {
      const ids = some.map((item) => item.id);
      const where = placesOfItems(db, accountName, ids);
      const files = attachmentsOfItems(db, accountName, ids);
      // Each stage is named from its own Workspace's lists, read only for the Workspaces whose Items on this page sit in one or were closed with an ending.
      const listsOf = new Map<string, StageList[]>();
      const listsFor = (workspaceId: string) => {
        if (!listsOf.has(workspaceId)) listsOf.set(workspaceId, listStageLists(db, accountName, workspaceId));
        return listsOf.get(workspaceId)!;
      };
      const stageOf = (item: Item) => (item.stageId ? stageNameForApp(item.stageId, listsFor(item.workspaceId)) : null);
      return some.map((item) =>
        foundItem(
          item,
          [
            ...placesFiledOn(item, where.filings, where.panels, where.dashboards),
            // Inside an Item rather than on a Panel ("Brainstorming: an Item can't hold other Items", issue 1825): not in the Inbox either.
            ...where.parents.filter((parent) => parent.childId === item.id).map((parent) => `inside ${itemLabel(parent)}`),
          ],
          files.filter((file) => file.itemId === item.id).map(({ id, filename }) => ({ id, filename })),
          stageOf(item),
          item.endingId ? endingNamed(item.endingId, listsFor(item.workspaceId)) : null,
          // Plain To do, In progress or Done need no list read.
          item.stageId || item.endingId ? itemStatusLabel(item, listsFor(item.workspaceId)) : statusGroupName(itemStatus(item)),
        ),
      );
    });
  }

  /**
   * One page of the open Items one Dashboard shows, titles and fields only
   * ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a
   * chat beside the Dashboard and get an answer about your Items", issue 2406).
   * `dashboard` is its name, or `Workspace ▸ Dashboard`; a name that matches none
   * or several is refused with the names there are, as `structure` refuses one.
   */
  dashboardItems(accountName: string, ask: { dashboard: string; today: string; after: ChangeCursor | null }): Answer<DashboardItemsAnswer> {
    return this.#answer(accountName, (db) => {
      const names = this.#names(db, accountName);
      const place = findPlace(names, ask.dashboard);
      if (!place.ok) return { found: false as const, refusal: place.refusal };
      const { workspaceId, dashboardId } = place;
      const workspace = names.find((one) => one.id === workspaceId)!;
      if (dashboardId === null) {
        return { found: false as const, refusal: `${JSON.stringify(workspace.name)} is a Workspace. Name one of its Dashboards. ${describeNames([workspace])}` };
      }
      const { total, page, next } = itemsOfDashboard(this.#board(db, accountName, workspaceId), dashboardId, ask.today, ask.after);
      const panels = new Map(page.map((one) => [one.item.id, one.panels]));
      return {
        found: true as const,
        workspace: workspace.name,
        dashboard: workspace.dashboards.find((one) => one.id === dashboardId)!.name,
        total,
        items: this.#asFound(db, accountName, page.map((one) => one.item)).map(
          ({ description, attachments: _files, places: _places, workspaceDecided: _decided, ...fields }) => ({
            ...fields,
            panels: panels.get(fields.id)!,
            described: (description ?? '').trim() !== '',
          }),
        ),
        next,
      };
    });
  }

  /** Up to `ITEMS_BY_ID_LIMIT` Items whole, finished ones included, in the order asked (issue 2406). One that is dismissed, or that this account never held, is left out. */
  itemsInFull(accountName: string, itemIds: readonly string[]): Answer<FoundItem[]> {
    return this.#answer(accountName, (db) => {
      const ids = [...new Set(itemIds)].slice(0, ITEMS_BY_ID_LIMIT);
      const found = ids.map((id) => getItem(db, accountName, id)).filter((item) => item !== null && item.deletedAt === null);
      return this.#asFound(db, accountName, found as Item[]);
    });
  }

  /** One page of the assistant's conversation (`assistant.ts`). `held` is the reply the runner is writing, if any: any other saved as running was cut off. */
  assistantConversation(accountName: string, before: number | null, held: string | null): Answer<ConversationRead> {
    return this.#answer(accountName, (db) => readConversation(db, accountName, before, held, new Date().toISOString()));
  }

  /** A message to the assistant saved with its reply, running, or the reply it already has (`assistant.ts`). */
  assistantReplyBegun(accountName: string, message: MessageSent): Answer<ReplyBegun> {
    return this.#answer(accountName, (db) => beginReply(db, accountName, message, new Date().toISOString()));
  }

  /** *Continue*: the reply that goes on from an interrupted or failed-continuation `from`, saved running; or the reply an earlier press began; or why none is (`assistant.ts`). */
  assistantReplyContinued(accountName: string, from: string, where: AssistantWhere): Answer<ContinueBegun> {
    return this.#answer(accountName, (db) => {
      const at = new Date().toISOString();
      return continueReply(db, accountName, from, where, this.assistantMoneyLeft(at), at);
    });
  }

  /** What was said in a running reply, saved; `gone` where the conversation was deleted meanwhile. */
  assistantSaid(accountName: string, replyId: string, messages: readonly Pick<SaidMessage, 'role' | 'content'>[]): Answer<'added' | 'gone'> {
    return this.#answer(accountName, (db) => addToReply(db, accountName, replyId, messages, new Date().toISOString()));
  }

  /** A running reply ended. */
  assistantReplySettled(accountName: string, replyId: string, status: AssistantReplyStatus, reason: AssistantFailure | null): Answer<{ settledAt: string }> {
    return this.#answer(accountName, (db) => {
      const settledAt = new Date().toISOString();
      settleReply(db, accountName, replyId, status, reason, settledAt);
      return { settledAt };
    });
  }

  /** Changes saved before any is made, or `gone` where the reply no longer runs (`assistant.ts`). */
  assistantChangesSaved(accountName: string, replyId: string, changes: readonly ChangeAsked[]): Answer<'added' | 'gone'> {
    return this.#answer(accountName, (db) => saveChanges(db, accountName, replyId, changes, new Date().toISOString()));
  }

  /** A change begun, made or refused. */
  assistantChangeSettled(accountName: string, replyId: string, change: SavedChange): Answer<'settled' | 'gone'> {
    return this.#answer(accountName, (db) => settleChange(db, accountName, replyId, change, new Date().toISOString()));
  }

  /** Yes or No on a card (`assistant.ts`). */
  assistantCardAnswered(accountName: string, replyId: string, yes: boolean, kept?: readonly AssistantKeptItem[]): Answer<CardAnswered> {
    return this.#answer(accountName, (db) => answerCard(db, accountName, replyId, yes, kept, new Date().toISOString()));
  }

  /** *New conversation*, first: the files of the conversation named, or null where it is not the one there now (`assistant.ts`). */
  assistantConversationFiles(accountName: string, conversation: string): Answer<{ replyId: string; files: number }[] | null> {
    return this.#answer(accountName, (db) => conversationFiles(db, accountName, conversation));
  }

  /** Whether a reply of this id is saved: a message sent again (`assistant.ts`). */
  assistantReplyKnown(accountName: string, replyId: string): Answer<boolean> {
    return this.#answer(accountName, (db) => replyKnown(db, accountName, replyId));
  }

  /** *New conversation*: the whole conversation named goes, or nothing (`assistant.ts`). */
  assistantConversationDeleted(accountName: string, conversation: string): Answer<'deleted' | 'nothing'> {
    return this.#answer(accountName, (db) => deleteConversation(db, accountName, conversation));
  }

  /**
   * Whether the account may spend more on the assistant in the UTC day `at`
   * falls in. **In the object's key-value storage**, as the guest's count is, so
   * an evicted object wakes holding the same amount and *New conversation* does
   * not start the day over.
   */
  assistantMoneyLeft(at: string, needs = 0): boolean {
    return affords(spentOn(at, this.ctx.storage.kv.get<AssistantSpending>(ASSISTANT_SPENDING) ?? undefined), needs);
  }

  /** What one call to Claude cost, added to the day's. */
  assistantSpent(at: string, dollars: number): void {
    this.ctx.storage.kv.put(ASSISTANT_SPENDING, spentAlso(at, dollars, this.ctx.storage.kv.get<AssistantSpending>(ASSISTANT_SPENDING) ?? undefined));
  }

  /** Every live Workspace with its Dashboards, names and ids only. */
  #names(db: AccountDb, accountName: string): StructureNames[] {
    return listWorkspaces(db, accountName).map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      colour: workspace.color,
      dashboards: listDashboards(db, accountName, workspace.id).map((dashboard) => ({ id: dashboard.id, name: dashboard.name })),
    }));
  }

  /** What says which open Item each Panel of a Workspace shows. */
  #board(db: AccountDb, accountName: string, workspaceId: string, panels: readonly Panel[] = listPanelsInWorkspace(db, accountName, workspaceId)): WorkspaceBoard {
    return {
      // Open Items only: a finished one is on no Panel, so its row is not worth reading.
      items: listItemsToSearch(db, accountName, workspaceId, false),
      filings: listFilingsInWorkspace(db, accountName, workspaceId),
      panels,
      dashboards: listDashboards(db, accountName, workspaceId),
      withRun: itemIdsWithRun(listOpenAgentRuns(db, accountName, workspaceId)),
      cards: cardsOfTheBoards(db, accountName, workspaceId).all(),
    };
  }

  /**
   * A recording sent to be transcribed ("Hold each account to 20
   * transcriptions a minute", issue 1043): admitted, or refused as one of too
   * many from this account in a minute - and counted either way, so an account
   * that keeps asking stays refused.
   *
   * **Counted here, in memory, for the reason `appCaptureArrived` is**: every
   * request for one account passes through this one object one at a time. A
   * count lost to the object being evicted starts a flood's window over, which
   * is all it costs. Nothing is read or written, so it answers before the
   * account is brought up to date.
   */
  transcriptionArrived(at: string): 'admitted' | 'too-many' {
    const { admitted, calls } = countedCalls(this.#transcriptions, Date.parse(at), TRANSCRIPTIONS_PER_MINUTE);
    this.#transcriptions = calls;
    return admitted ? 'admitted' : 'too-many';
  }

  /**
   * The guest account being about to call the model ("Guest demo: the guest
   * never calls the model…", issue 1971): admitted, or refused once the UTC
   * day's 300 are spent across every guest. Asked once per call, before it is
   * made, and never inside the gateway's own retries.
   *
   * **In the object's key-value storage, so the nightly reset does not drop it**
   * (`resetGuest` drops the tables only) and an evicted object wakes holding the
   * same count. Synchronous, so two calls arriving together are admitted one at
   * a time and the last one left is given to exactly one of them.
   */
  guestModelCallArrived(at: string): 'admitted' | 'refused' {
    const { admitted, calls } = admittedGuestCall(this.ctx.storage.kv.get<GuestModelCalls>(GUEST_MODEL_CALLS) ?? undefined, Date.parse(at));
    if (admitted) this.ctx.storage.kv.put(GUEST_MODEL_CALLS, calls);
    return admitted ? 'admitted' : 'refused';
  }

  /**
   * A call admitted by `guestModelCallArrived` that then failed, given back to
   * the day's count (the guest's model calls, `jobs/guest-model-calls.ts`): only
   * on the day `at` - the time the call was admitted - falls in, when that is the
   * day the count is of, and never below none. Which failures are given back is
   * `answeredBeforeWork`'s to say, not this method's.
   */
  guestModelCallFailed(at: string): 'refunded' | 'nothing to give back' {
    const calls = givenBackGuestCall(this.ctx.storage.kv.get<GuestModelCalls>(GUEST_MODEL_CALLS) ?? undefined, Date.parse(at));
    if (!calls) return 'nothing to give back';
    this.ctx.storage.kv.put(GUEST_MODEL_CALLS, calls);
    return 'refunded';
  }

  /**
   * One connection's history, newest line first - refused as not found unless
   * it is a live connection of this Workspace ("See when a pulled connection
   * was checked, and why it failed, from its row's History…", issue 1140).
   */
  connectionHistory(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
  ): Answer<ConnectionHistory> {
    return this.#answer(accountName, (db) => connectionHistoryOf(db, accountName, workspaceId, sourceAccountId));
  }

  /**
   * Deletes the account's connections' history lines older than 30 days, and
   * answers how many went - what the nightly run asks of every account ("Keep
   * a connection's history 30 days, and fold a quiet past day into one line",
   * issue 1145).
   */
  pruneConnectionHistory(accountName: string): Answer<number> {
    return this.#answer(accountName, (db) =>
      pruneConnectionHistory(db, accountName, historyKeptFrom(new Date())),
    );
  }

  /** The newest change the account has taken, as a snapshot's `upTo` names it; what the live-updates stream announces when it opens. */
  newestChange(accountName: string): Answer<string | undefined> {
    return this.#answer(accountName, (db) => watermark(db, accountName));
  }

  /** What has changed since `since`, for the live-updates stream the Worker holds open. */
  changesSince(
    accountName: string,
    since: string,
  ): Answer<{ events: ServerEvent[]; cursor: string }> {
    return this.#answer(accountName, (db) => collectInvalidations(db, accountName, since));
  }

  /**
   * Applies one change to the account, idempotently - and keeps the account's
   * alarm armed exactly while it holds a pulled connection to check: a
   * connection just made is due at once, and the last one going takes the alarm
   * with it ("Check a pulled connector on its cadence through the generic host",
   * issue 891).
   */
  async applyChange<N extends CommandName>(
    accountName: string,
    name: N,
    payload: CommandPayload<N>,
  ): Promise<Answer<CommandResult>> {
    const answer = this.#answer(accountName, (db) => this.#runCommandNamingStoriesMoved(db, accountName, name, payload));
    if (answer.status === 'ok' && CHANGES_THE_ALARM.has(name)) await this.#arm(accountName);
    // A pulled source that mirrors has its check made due now, and the alarm
    // set for it, so a person's change reaches it within seconds rather than
    // at the next five-minute check (issue 893).
    if (
      answer.status === 'ok' &&
      answer.value.applied &&
      PERSON_OPENS_OR_CLOSES.has(name) &&
      bringPulledCheckForward(this.#database(), accountName, (payload as { itemId: string }).itemId, new Date())
    ) {
      await this.#arm(accountName);
    }
    return answer;
  }

  /**
   * Several commands run back to back in one call - what a connected app's
   * `update_item` is made of ("MCP changes and deletes: add update_item",
   * issue 1811) - so it waits on one round trip to the store and the tabs hear
   * of it as one change.
   *
   * **Each command is `applyChange` itself**, so each keeps its own rules, its
   * own transaction and its own line in the command log, and the alarm and the
   * pulled-check bring-forward are decided per command exactly as for a tab's.
   * Nothing else runs on the object between them: what is awaited between two
   * commands is the object's own storage, which holds every other call until
   * it is done.
   *
   * **A command refused partway stops the list and keeps what applied before
   * it** (`ChangesApplied.stopped`), which is a value rather than an
   * exception for the reason `Answer` is one. A command that is logged but not
   * applied (older than what the Item already reflects) ends the list the same
   * way, since what follows would be stale by the same clock.
   */
  async applyChanges(accountName: string, changes: readonly ChangeToRun[]): Promise<Answer<ChangesApplied>> {
    const results: ChangesApplied['results'] = [];
    for (const [at, change] of changes.entries()) {
      const answer = await this.#applyOne(accountName, change);
      if (answer.status === 'ok') {
        results.push(answer.value);
        if (answer.value.applied) continue;
        return {
          status: 'ok',
          value: { results, stopped: { at, because: 'conflict', what: 'it was changed a moment ago' } },
        };
      }
      if (answer.status === 'missing' || answer.status === 'conflict' || answer.status === 'refused') {
        return { status: 'ok', value: { results, stopped: { at, because: answer.status, what: answer.what } } };
      }
      // The store could not be used at all. Before anything applied that is the
      // call's own answer; after, the caller is told what applied.
      if (results.length === 0) return answer;
      return { status: 'ok', value: { results, stopped: { at, because: 'unavailable', what: 'Cockpit could not go on' } } };
    }
    return { status: 'ok', value: { results } };
  }

  /**
   * `runCommand`, naming the reading digest's stories it took out of the digest's hold: once moved they are read for what they mean, as a
   * new capture is, which is what duplicates and similar notes work from ("Reading digest: unread stories pile up and disturb filing
   * suggestions…", issue 2448). **Every change a person or a connected app makes comes here**, so none skips it: one, a batch and a list.
   */
  #runCommandNamingStoriesMoved<N extends CommandName>(db: AccountDb, accountName: string, name: N, payload: CommandPayload<N>): CommandResult {
    const held = storiesAChangeMayRelease(db, accountName, name, payload);
    const result = runCommand(db, accountName, name, payload, { mirroring: this.mirroringConnectorIds() });
    if (held.length === 0 || !result.applied) return result;
    const still = new Set(ownAmong(db, accountName, held));
    const moved = unreadAmong(db, accountName, held.filter((id) => !still.has(id)));
    return moved.length === 0 ? result : { ...result, storiesMoved: moved };
  }

  /**
   * A list of commands that applies all or none ("Whiteboard Panels
   * over MCP", issue 2299): **every command is `runCommand` inside one
   * `transactionSync`**, so the first that is refused (it throws) rolls back the
   * ones before it, with their lines in the command log, and nothing is
   * announced to the tabs, which learn of a change from that log. The nested
   * transaction each command opens is a savepoint of this one.
   *
   * Only a whiteboard's own commands, renaming a Panel, the Workspace and
   * Dashboard structure commands, adding, moving, colouring, sorting, setting up, deleting and restoring a Panel, deleting and restoring a Dashboard, and a Section or Panel placed in a Layout are accepted (`acceptedInAllOrNone`): none arms the alarm or reaches a pulled source, which
   * a rollback could not take back. A command that applies nothing (a card for an
   * Item already on the board) is no refusal. `watch` names the Items whose place
   * the caller asks about: those with no Panel, card or holding Item once the list
   * has applied, which is the Inbox.
   */
  applyAllOrNone(accountName: string, commands: readonly AllOrNoneCommand[], watch: readonly string[]): Answer<AllOrNoneApplied> {
    const bad = commands.find((command) => !('edit' in command) && !acceptedInAllOrNone(command.name));
    if (bad) return { status: 'refused', what: `${bad.name} is not a change a list that applies all or none may hold` };
    let at = 0;
    const answer = this.#answer(accountName, (db) =>
      this.ctx.storage.transactionSync(() => {
        const results: CommandResult[] = [];
        for (at = 0; at < commands.length; at += 1) {
          const command = commands[at]!;
          // A Layout change is built here, from the Layout as the transaction sees it, so a tab's own save landing after the caller read is built on (issue 2314).
          if ('edit' in command) {
            results.push(runCommand(db, accountName, 'save_layout', layoutSaveFor(db, accountName, command), { mirroring: this.mirroringConnectorIds() }));
          } else {
            results.push(this.#runCommandNamingStoriesMoved(db, accountName, command.name, command.payload as never));
          }
        }
        return {
          applied: true as const,
          results,
          inInbox: itemsInTheInboxNow(db, accountName, watch),
        };
      }),
    );
    if (answer.status === 'ok') return answer;
    if (answer.status === 'missing' || answer.status === 'conflict' || answer.status === 'refused') {
      return { status: 'ok', value: { applied: false, stopped: { at, because: answer.status, what: answer.what } } };
    }
    return answer;
  }

  /**
   * One change of `applyChanges`. **A filing on top has its order built here, in
   * the same turn it is applied**: nothing is awaited between reading the Panel
   * and the command reading it again to check the order, so no other change can
   * land between them (issue 1812).
   */
  #applyOne(accountName: string, change: ChangeToRun): Promise<Answer<CommandResult>> | Answer<CommandResult> {
    if (!('onTop' in change)) return this.applyChange(accountName, change.name, change.payload);
    const built = this.#answer(accountName, (db) =>
      orderWithItemOnTop(db, accountName, change.payload.panelId, change.payload.itemId),
    );
    if (built.status !== 'ok') return built;
    return change.name === 'add_item_to_panel'
      ? this.applyChange(accountName, change.name, { ...change.payload, order: built.value })
      : this.applyChange(accountName, change.name, { ...change.payload, order: built.value });
  }

  /**
   * Files a delivery a source pushed, attributed to one connection, with the
   * line naming the Item it made in the same transaction (issue 1144).
   */
  capturePushed(
    accountName: string,
    sourceAccountId: string,
    capture: CommandPayload<'capture_item'>,
  ): Answer<CommandResult> {
    return this.#answer(accountName, (db) =>
      capturePushed(db, accountName, sourceAccountId, capture, new Date().toISOString()),
    );
  }

  /** Writes the *Failed* line of a delivery that failed after it was attributed to a connection (issue 1144). */
  pushFailed(
    accountName: string,
    sourceAccountId: string,
    failure: { message: string; status: number | null },
  ): Answer<null> {
    return this.#answer(accountName, (db) => {
      recordPushFailed(db, accountName, sourceAccountId, failure, new Date().toISOString());
      return null;
    });
  }

  /**
   * Arms the alarm where the account holds a pulled connection to check and
   * nothing has it armed - the nightly guard against a lost alarm, which would
   * otherwise stop the checks without a word ("Check a pulled connector on its
   * cadence through the generic host", issue 891).
   */
  async keepTheAlarmArmed(accountName: string): Promise<Answer<'armed' | 'already armed' | 'nothing to arm'>> {
    const wanted = this.#answer(
      accountName,
      (db) =>
        schedulePulledChecks(db, accountName, this.pulledConnectorIds(), new Date()) !== null ||
        digestWakesAt(db, accountName, this.#digestCanRead()) !== null,
    );
    if (wanted.status !== 'ok') return wanted;
    if (!wanted.value) return { status: 'ok', value: 'nothing to arm' };
    if ((await this.ctx.storage.getAlarm()) !== null) return { status: 'ok', value: 'already armed' };
    await this.#arm(accountName);
    return { status: 'ok', value: 'armed' };
  }

  /**
   * *Check now* on one pulled connection (issue 1143): its check made due at
   * once and the alarm armed - or, with a check already queued or running, no
   * more than that check relabelled or left, since the alarm is armed for it.
   */
  async checkPulledConnectionNow(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
  ): Promise<Answer<{ status: CheckedNow; at: string }>> {
    const now = new Date();
    const answer = this.#answer(accountName, (db) => ({
      status: checkPulledConnectionNow(db, accountName, workspaceId, sourceAccountId, this.pulledConnectorIds(), now),
      // On the clock the check's history line is stamped by, which is how the press knows the check ended (issue 1720).
      at: now.toISOString(),
    }));
    if (answer.status === 'ok' && answer.value.status === 'queued') await this.#arm(accountName);
    return answer;
  }

  /**
   * *Check now* on every pulled connection of one Workspace ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835), in one
   * transaction, and the alarm armed where any check was made due.
   */
  async checkWorkspaceConnectionsNow(
    accountName: string,
    workspaceId: string,
  ): Promise<Answer<{ connections: { sourceAccountId: string; status: CheckedNow }[]; at: string }>> {
    const now = new Date();
    const answer = this.#answer(accountName, (db) => ({
      connections: checkWorkspaceConnectionsNow(db, accountName, workspaceId, this.pulledConnectorIds(), now),
      at: now.toISOString(),
    }));
    if (answer.status === 'ok' && answer.value.connections.some((one) => one.status === 'queued')) {
      await this.#arm(accountName);
    }
    return answer;
  }

  /**
   * *Email…* or *Reply…* pressed (issue 1708): the Item In progress under the
   * click's id and what the Worker needs to ask the source for the draft - or
   * the draft that click already made, or the news that it failed.
   */
  wantDraft(
    accountName: string,
    ask: { workspaceId: string; itemId: string; sourceAccountId: string; replacing?: string; childOf?: string; replaceFollowed?: boolean; madeForIt?: boolean } & DraftClick,
  ): Answer<DraftWantedAnswer> {
    return this.#answer(accountName, (db) => wantDraft(db, accountName, ask, new Date().toISOString()));
  }

  /** The draft the source made, recorded: the Item follows its conversation, waiting on it (issue 1708). */
  recordDraft(
    accountName: string,
    record: { workspaceId: string; itemId: string; sourceAccountId: string; draft: DraftMade; claudeDigest?: string | null } & DraftClick,
  ): Answer<null> {
    return this.#answer(accountName, (db) => {
      recordDraft(db, accountName, record, new Date().toISOString());
      return null;
    });
  }

  /** A draft the source would not make: the Item's status put back (issue 1708). */
  dropDraft(
    accountName: string,
    drop: { workspaceId: string; itemId: string; sourceAccountId: string; replyIn: string | null } & DraftClick,
  ): Answer<null> {
    return this.#answer(accountName, (db) => dropDraft(db, accountName, drop, new Date().toISOString()));
  }

  /** Saves a credential the source rotated while a draft was made, while the stored one is still the one opened (issue 1708). */
  resealCredential(
    accountName: string,
    sourceAccountId: string,
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Answer<'saved' | 'not saved'> {
    return this.#answer(accountName, (db) => resealCredential(db, accountName, sourceAccountId, was, sealed));
  }

  /** Every connection of one connector in the account, with what each was granted: the ones a pasted link may be read with ("Read pasted Teams links", issue 1755). */
  connectionsOfConnector(
    accountName: string,
    connectorId: string,
  ): Answer<{ id: string; workspaceId: string; granted: string[] | null }[]> {
    return this.#answer(accountName, (db) => connectionsOfConnector(db, accountName, connectorId));
  }

  /** What the Worker needs to list one connection's recent sent mail (issue 1710). */
  listingAsk(accountName: string, workspaceId: string, sourceAccountId: string): Answer<ListingAsk> {
    return this.#answer(accountName, (db) => listingAsk(db, accountName, workspaceId, sourceAccountId));
  }

  /** A sent email picked: the Item that follows its conversation, Waiting for reply (issue 1710). */
  followSentEmail(accountName: string, pick: SentPick): Answer<{ itemId: string; made: boolean }> {
    return this.#answer(accountName, (db) => followSentEmail(db, accountName, pick, new Date().toISOString()));
  }

  /** What *Settings › Reading digest* draws for one Workspace (issue 2445). */
  digestPage(accountName: string, workspaceId: string, connectors: ConnectorFacts): Answer<Omit<DigestPage, 'canRead'>> {
    return this.#answer(accountName, (db) => digestPage(db, accountName, workspaceId, connectors, new Date()));
  }

  /** Starts a look through each mailbox of the Workspace that is not being looked through (issue 2445). */
  startDigestLooks(accountName: string, workspaceId: string, connectors: ConnectorFacts): Answer<LookStarted[]> {
    return this.#answer(accountName, (db) => startLooks(db, accountName, workspaceId, connectors, new Date()));
  }

  /** What one step of a look asks of its connection, with what the connection is opened by, or null where the step is not the one to take (issue 2445). */
  digestLookAsk(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
    lookId: string,
    page: string | null,
  ): Answer<({ from: string; until: string } & ListingAsk) | null> {
    return this.#answer(accountName, (db) => {
      const ask = lookStepAsk(db, accountName, workspaceId, sourceAccountId, lookId, page);
      return ask === null ? null : { ...ask, ...listingAsk(db, accountName, workspaceId, sourceAccountId) };
    });
  }

  /** Writes what one step found and moves the look on (issue 2445). */
  recordDigestLookStep(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
    lookId: string,
    page: string | null,
    step: LookStep,
  ): Answer<{ next: string | null }> {
    return this.#answer(accountName, (db) => recordLookStep(db, accountName, workspaceId, sourceAccountId, lookId, page, step, new Date()));
  }

  /** Ends a look that failed, keeping why (issue 2445). */
  recordDigestLookFailure(accountName: string, workspaceId: string, sourceAccountId: string, lookId: string, why: string): Answer<null> {
    return this.#answer(accountName, (db) => {
      recordLookFailure(db, accountName, workspaceId, sourceAccountId, lookId, why, new Date());
      return null;
    });
  }

  /**
   * Starts a Workspace's digest now, through the start the timer uses, and arms the timer for its 20 minutes. Queues the looks that start it.
   * The local address and the timer both come here (issue 2446).
   */
  async startDigestRun(accountName: string, workspaceId: string, reason: 'morning' | 'by-hand'): Promise<Answer<DigestStart>> {
    const answer = this.#answer(accountName, (db) => startDigestRun(db, accountName, workspaceId, this.digestConnectorFacts(), reason, new Date()));
    if (answer.status === 'ok' && answer.value.started) {
      await this.#arm(accountName);
      await this.#queueDigest(accountName, workspaceId, answer.value.messages);
    }
    return answer;
  }

  /** The Workspaces whose digest is on, by name, for the local address that starts them (issue 2446). */
  digestsOn(accountName: string): Answer<{ workspaceId: string; name: string }[]> {
    return this.#answer(accountName, (db) => workspacesWithADigestOn(db, accountName));
  }

  /** A look ended: what the run waiting on it queues next, which is queued here too, so the Worker has nothing to send (issue 2446). */
  async afterDigestLook(accountName: string, workspaceId: string): Promise<Answer<DigestMessage[]>> {
    const answer = this.#answer(accountName, (db) => afterALook(db, accountName, workspaceId, this.digestConnectorFacts(), new Date()));
    return this.#thenQueue(accountName, workspaceId, answer);
  }

  /** A try to add a place, counted before the site is asked; refused where the Workspace is full or the account has tried too often (issue 2452). */
  tryDigestPlace(accountName: string, workspaceId: string): Answer<null> {
    return this.#answer(accountName, (db) => {
      tryAPlace(db, accountName, workspaceId, new Date());
      return null;
    });
  }

  /** Adds the place the Worker found, or finds the one it is (issue 2452). */
  addDigestPlace(accountName: string, workspaceId: string, found: PlaceToAdd): Answer<DigestPlace> {
    return this.#answer(accountName, (db) => addAPlace(db, accountName, workspaceId, found, new Date()));
  }

  /** A press of *Suggest places*, counted before Claude is asked; refused after the 10th in an hour (issue 2453). */
  trySuggestingDigestPlaces(accountName: string, workspaceId: string): Answer<{ name: string; address: string }[]> {
    return this.#answer(accountName, (db) => trySuggesting(db, accountName, workspaceId, new Date()));
  }

  /** The article of a picked web story to summarise, or null where its Item is no longer as the digest left it (issue 2453). */
  digestSummaryAsk(accountName: string, workspaceId: string, storyId: string): Answer<{ address: string } | null> {
    return this.#answer(accountName, (db) => summaryAsk(db, accountName, workspaceId, storyId));
  }

  /** Writes a picked web story's summary as its Item's description, only while the Item is as the digest left it (issue 2453). */
  recordDigestSummary(accountName: string, workspaceId: string, storyId: string, summary: string): Answer<boolean> {
    return this.#answer(accountName, (db) => recordSummary(db, accountName, workspaceId, storyId, summary, new Date()));
  }

  /** The places this run is still to read (issue 2452). */
  digestPlacesAsk(accountName: string, workspaceId: string, runId: string): Answer<PlaceToRead[] | null> {
    return this.#answer(accountName, (db) => placesAsk(db, accountName, workspaceId, runId, new Date()));
  }

  /** Writes what one place gave (issue 2452). */
  recordDigestPlace(accountName: string, workspaceId: string, runId: string, placeId: string, result: { ok: true; posts: PostToStore[] } | { ok: false; why: string }): Answer<null> {
    return this.#answer(accountName, (db) => {
      recordPlace(db, accountName, workspaceId, runId, placeId, result, new Date());
      return null;
    });
  }

  /** The run's places are read: queues the choice where the mail is split too (issue 2452). */
  async finishDigestPlaces(accountName: string, workspaceId: string, runId: string): Promise<Answer<DigestMessage[]>> {
    return this.#thenQueue(accountName, workspaceId, this.#answer(accountName, (db) => finishPlaces(db, accountName, workspaceId, runId, new Date())));
  }

  /** The email to split, with what opens its connection (issue 2446). */
  digestSplitAsk(accountName: string, workspaceId: string, runId: string, editionId: string): Answer<{ ask: SplitAsk; connection: ListingAsk } | 'skip' | null> {
    return this.#answer(accountName, (db) => {
      const asked = splitAsk(db, accountName, workspaceId, runId, editionId, new Date());
      if (asked === null || asked === 'skip') return asked;
      return { ask: asked.ask, connection: listingAsk(db, accountName, workspaceId, asked.ask.sourceAccountId) };
    });
  }

  /** Stores an email's stories, and queues the choice where this was the last split (issue 2446). */
  async recordDigestSplit(accountName: string, workspaceId: string, runId: string, editionId: string, stories: StoryToStore[]): Promise<Answer<DigestMessage[]>> {
    return this.#thenQueue(accountName, workspaceId, this.#answer(accountName, (db) => recordSplit(db, accountName, workspaceId, runId, editionId, stories, new Date())));
  }

  /** Gives an email up for the day (issue 2446). */
  async giveUpDigestEdition(accountName: string, workspaceId: string, runId: string, editionId: string, counts: boolean): Promise<Answer<DigestMessage[]>> {
    return this.#thenQueue(accountName, workspaceId, this.#answer(accountName, (db) => giveUpAnEdition(db, accountName, workspaceId, runId, editionId, counts, new Date())));
  }

  /** Ends a run the Worker cannot go on with (issue 2446). */
  failDigestRun(accountName: string, workspaceId: string, runId: string, why: string): Answer<null> {
    return this.#answer(accountName, (db) => {
      failTheRun(db, accountName, workspaceId, runId, why, new Date());
      return null;
    });
  }

  /** What the choice is shown (issue 2446). */
  digestChoiceAsk(accountName: string, workspaceId: string, runId: string): Answer<ChoiceAsk | null> {
    return this.#answer(accountName, (db) => choiceAsk(db, accountName, workspaceId, runId, new Date()));
  }

  /** Stores the choice and makes its Items in one transaction, then queues the marking of the emails the digest went through (issue 2446). */
  async recordDigestChoice(accountName: string, workspaceId: string, runId: string, settled: StorySettledToStore[], items: ItemToMake[]): Promise<Answer<DigestMessage[]>> {
    return this.#thenQueue(accountName, workspaceId, this.#answer(accountName, (db) => recordChoice(db, accountName, workspaceId, runId, settled, items, new Date())));
  }

  /** The emails of one connection due to be marked as read, with what opens it (issue 2446). */
  digestMarkAsk(accountName: string, workspaceId: string, sourceAccountId: string): Answer<{ ask: MarkAsk; connection: ListingAsk } | null> {
    return this.#answer(accountName, (db) => {
      const ask = markAsk(db, accountName, workspaceId, sourceAccountId);
      return ask === null ? null : { ask, connection: listingAsk(db, accountName, workspaceId, sourceAccountId) };
    });
  }

  /** Notes what the mailbox did with each email (issue 2446). */
  async recordDigestMarked(accountName: string, workspaceId: string, sourceAccountId: string, outcomes: Record<string, 'done' | 'later' | 'refused'>): Promise<Answer<boolean>> {
    const answer = this.#answer(accountName, (db) => recordMarked(db, accountName, workspaceId, sourceAccountId, outcomes, new Date()));
    // More are due than one message holds: the next is queued here, as every step's is.
    if (answer.status === 'ok' && answer.value) await this.#queueDigest(accountName, workspaceId, [{ kind: 'mark-newsletters-read', workspaceId, sourceAccountId }]);
    return answer;
  }

  /**
   * Queues what a step of a digest's run says is next, naming the account and the run and never a word of an email, and arms the timer for
   * the run's 20 minutes. A split or choice the queue will not take is queued again when the run's 20 minutes run out; a look is not, and a marking waits for the next morning's.
   */
  async #thenQueue(accountName: string, workspaceId: string, answer: Answer<DigestMessage[]>): Promise<Answer<DigestMessage[]>> {
    if (answer.status !== 'ok') return answer;
    await this.#arm(accountName);
    await this.#queueDigest(accountName, workspaceId, answer.value);
    return answer;
  }

  async #queueDigest(accountName: string, workspaceId: string, messages: readonly DigestMessage[]): Promise<void> {
    for (const message of messages) {
      try {
        await this.env.ENRICHMENT.send({ accountName, ...message });
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            message: `a step of the reading digest of workspace ${workspaceId} was not queued, and is when the run's lease runs out`,
            cause: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  /** Whether this environment can read newsletters: it holds a key for Claude, or the stand-in that answers in its place (issue 2446). */
  #digestCanRead(): boolean {
    return digestCanRead(this.env);
  }

  /** The drafts this connection's open Items still wait on, for the run holding it (issue 1708). */
  pulledDraftsWaiting(accountName: string, sourceAccountId: string, runId: string): Answer<DraftWaiting[]> {
    return this.#answer(accountName, (db) => pulledDraftsWaiting(db, accountName, sourceAccountId, runId));
  }

  /** A draft the run's connector found gone unsent, which puts the Item's status back (issue 1708). */
  reportPulledDraftGone(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    draft: { conversationId: string; draftId: string },
    commandId: string,
  ): Answer<{ answer: 'dropped' | 'not waited on' | 'disconnected' }> {
    return this.#answer(accountName, (db) =>
      reportPulledDraftGone(db, accountName, sourceAccountId, runId, draft, commandId, new Date().toISOString()),
    );
  }

  /**
   * A delivered check of one pulled connection taking its lease, or doing
   * nothing because a run holds it or no check is waiting (issue 891).
   */
  beginPulledRun(accountName: string, sourceAccountId: string): Answer<PulledRunBegun> {
    return this.#answer(accountName, (db) =>
      beginPulledRun(db, accountName, sourceAccountId, crypto.randomUUID(), new Date()),
    );
  }

  /** The connector's private state for this connection, as the run holding it reads it (issue 891). */
  pulledState(accountName: string, sourceAccountId: string, runId: string): Answer<unknown> {
    return this.#answer(accountName, (db) => pulledState(db, accountName, sourceAccountId, runId));
  }

  /** Saves the connector's private state, while the run still holds its connection (issue 891). */
  savePulledState(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    state: unknown,
  ): Answer<'saved' | 'not this run'> {
    return this.#answer(accountName, (db) => savePulledState(db, accountName, sourceAccountId, runId, state));
  }

  /**
   * The sealed credential of the connection a run holds, opened by the Worker
   * that holds the key and never here (issue 891).
   */
  pulledSealedCredential(
    accountName: string,
    sourceAccountId: string,
    runId: string,
  ): Answer<{ sealedCredential: string; credentialNonce: string } | null> {
    return this.#answer(accountName, (db) => pulledSealedCredential(db, accountName, sourceAccountId, runId));
  }

  /** Saves a rotated credential the Worker sealed, while the stored one is still the one the run opened (issue 891). */
  resealPulledCredential(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Answer<'saved' | 'not saved'> {
    return this.#answer(accountName, (db) =>
      resealPulledCredential(db, accountName, sourceAccountId, runId, was, sealed),
    );
  }

  /** Files an Item a pulled connector emitted, once per source id (issue 891). */
  filePulledItem(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    item: SourceItem & { sourceId: string },
    ids: { itemId: string; commandId: string; followCommandId?: string },
    forms: NameForms,
  ): Answer<{ answer: EmittedItem | 'disconnected'; named: NamedOn | null }> {
    return this.#answer(accountName, (db) =>
      filePulledItem(db, accountName, sourceAccountId, runId, item, ids, new Date().toISOString(), forms),
    );
  }

  /** Records the names a pulled connector reported for an Item it filed, filing it by the new ones (issue 1146). */
  reportPulledNames(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    report: NamesReport,
    forms: NameForms,
  ): Answer<{ answer: 'recorded' | 'unknown' | 'disconnected'; named: NamedOn | null }> {
    return this.#answer(accountName, (db) =>
      reportPulledNames(db, accountName, sourceAccountId, runId, report, new Date().toISOString(), forms),
    );
  }

  /** Applies the day a pulled connector reports its source gives an Item as due (issue 1759). */
  reportPulledDueDay(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    report: DueDayReport,
  ): Answer<'recorded' | 'unchanged' | 'unknown' | 'disconnected'> {
    return this.#answer(accountName, (db) =>
      reportPulledDueDay(db, accountName, sourceAccountId, runId, report, new Date().toISOString()),
    );
  }

  /** Which of a connector's names name a Panel of the connection's Workspace, by the shared rule (issue 2209). */
  pulledNamesNamingAPanel(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    names: readonly string[],
    forms: NameForms,
  ): Answer<string[] | 'disconnected'> {
    return this.#answer(accountName, (db) =>
      pulledNamesNamingAPanel(db, accountName, sourceAccountId, runId, names, forms),
    );
  }

  /** The conversations a pulled connection's open Items follow, whose turns its connector reads (issue 1705). */
  followedPulledConversations(accountName: string, sourceAccountId: string, runId: string): Answer<string[]> {
    return this.#answer(accountName, (db) => followedPulledConversations(db, accountName, sourceAccountId, runId));
  }

  /** Records a turn a pulled connector reported in a followed conversation, which sets the Item's status (issue 1705). */
  recordPulledTurn(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    turn: ConversationTurn,
    commandId: string,
  ): Answer<'recorded' | 'not followed' | 'disconnected'> {
    return this.#answer(accountName, (db) =>
      recordPulledTurn(db, accountName, sourceAccountId, runId, turn, commandId, new Date().toISOString()),
    );
  }

  /** Applies a pulled connector's source-state change to the Item it filed for that source id (issue 891). */
  applyPulledSourceChange(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    change: SourceStateChange,
  ): Answer<{ changed: string } | 'unchanged' | 'disconnected'> {
    return this.#answer(accountName, (db) =>
      applyPulledSourceChange(db, accountName, sourceAccountId, runId, change),
    );
  }

  /** Closes the Items a pulled connector's complete listing no longer sees (issue 938). */
  closePulledItemsNotListed(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    listing: CompleteListing,
  ): Answer<string[] | 'disconnected'> {
    return this.#answer(accountName, (db) =>
      closePulledItemsNotListed(db, accountName, sourceAccountId, runId, listing, new Date().toISOString()),
    );
  }

  /** The open states waiting for the source of the connection a run holds (issue 893). */
  pulledOpenStatesWaiting(accountName: string, sourceAccountId: string, runId: string): Answer<OpenStateWanted[]> {
    return this.#answer(accountName, (db) => pulledOpenStatesWaiting(db, accountName, sourceAccountId, runId));
  }

  /** Clears the open states the connector confirmed or gave up on (issue 893); a reopen given up on stops the Item following its conversation. */
  confirmPulledOpenStates(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    confirmed: readonly OpenStateWanted[],
    gaveUp: readonly OpenStateWanted[] = [],
  ): Answer<{ cleared: { sourceId: string; itemId: string }[] } | 'not this run'> {
    return this.#answer(accountName, (db) =>
      confirmPulledOpenStates(db, accountName, sourceAccountId, runId, confirmed, gaveUp),
    );
  }

  /**
   * Ends a run of a pulled connection's check, saying why it failed where it
   * did, and arms the alarm for the next one (issue 891).
   */
  async endPulledRun(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    failing: string | null,
    moreToDo = false,
    did?: CheckDid,
    status?: number,
  ): Promise<Answer<null>> {
    const ended = this.#answer(accountName, (db) => {
      endPulledRun(db, accountName, sourceAccountId, runId, failing, new Date(), moreToDo, did, status);
      return null;
    });
    if (ended.status === 'ok') await this.#arm(accountName);
    return ended;
  }

  /**
   * The account's one alarm: it queues a check of each pulled connection that
   * is due ("Check a pulled connector on its cadence through the generic host",
   * issue 891), which the Worker's queue consumer then runs, and is set for the
   * next one due. **It opens no credential**: the Worker running the check does
   * (docs/architecture.md, "Connectors"). It looks at no schedule: the next
   * Item of a repeating one is made when it is finished or dismissed.
   *
   * **A check is due by when the alarm was set for, not by when it fired**, so
   * a run forced early does what the alarm was armed to do.
   *
   * **Always re-armed while a connection remains, whatever the run did**, since
   * an alarm nobody sets again stops silently.
   */
  async alarm(): Promise<void> {
    const accountName = this.ctx.storage.kv.get<string>(CHECKS_ACCOUNT);
    if (!accountName) return;
    const setFor = this.ctx.storage.kv.get<number>(ALARM_SET_FOR);
    const dueBy = new Date(Math.max(Date.now(), setFor ?? 0));
    await this.#queueDuePulledChecks(accountName, dueBy);
    await this.#doDigestWork(accountName);
    await this.#arm(accountName);
  }

  /**
   * What the reading digest needs of the timer: queues again the step of a run whose 20 minutes ran out, ends one open for 3 hours,
   * and starts the digests that are due (issue 2446). **It opens no credential and reads no mail**: the Worker's consumer does.
   */
  async #doDigestWork(accountName: string): Promise<void> {
    let work: { workspaceId: string; message: DigestMessage }[] = [];
    try {
      this.#bringUpToDate(accountName);
      work = digestTimerWork(this.#database(), accountName, this.digestConnectorFacts(), this.#digestCanRead(), new Date());
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: `the reading digests of account ${accountName} were not looked at, and are next time`,
          cause: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    for (const one of work) await this.#queueDigest(accountName, one.workspaceId, [one.message]);
  }

  /**
   * Queues a check of every pulled connection due by `dueBy` - naming the
   * account and the connection and nothing else, the Worker's consumer doing
   * the work (issue 891). A message the queue will not take is queued again
   * when its lease would have run out.
   */
  async #queueDuePulledChecks(accountName: string, dueBy: Date): Promise<void> {
    let due: string[] = [];
    try {
      this.#bringUpToDate(accountName);
      due = queueDuePulledChecks(this.#database(), accountName, this.pulledConnectorIds(), dueBy, new Date());
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: `the pulled connections of account ${accountName} were not looked at, and are next time`,
          cause: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    for (const sourceAccountId of due) {
      try {
        await this.env.ENRICHMENT.send({ kind: 'check-a-pulled-connection', accountName, sourceAccountId });
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            message: `a check of connection ${sourceAccountId} was not queued, and is when its lease runs out`,
            cause: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  /**
   * Sets the alarm for the next pulled connection's check - a connection just
   * made being due now - and clears it where there is none. Where the store
   * cannot be read just now, it is tried again at the cadence, so a passing
   * failure costs one run rather than the check. The account's name is kept
   * beside the alarm, since an alarm arrives naming nothing.
   */
  async #arm(accountName: string): Promise<void> {
    let next: number | null;
    try {
      this.#bringUpToDate(accountName);
      const pulledDue = schedulePulledChecks(this.#database(), accountName, this.pulledConnectorIds(), new Date());
      const digestAt = digestWakesAt(this.#database(), accountName, this.#digestCanRead());
      // One timer serves both: the earlier of the next check and the next thing a digest waits on.
      next = pulledDue === null ? digestAt : digestAt === null ? Date.parse(pulledDue) : Math.min(Date.parse(pulledDue), digestAt);
    } catch {
      next = Date.now() + PULLED_CHECK_EVERY_MS;
    }
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    this.ctx.storage.kv.put(CHECKS_ACCOUNT, accountName);
    this.ctx.storage.kv.put(ALARM_SET_FOR, next);
    await this.ctx.storage.setAlarm(next);
  }

  /**
   * The store as it stands, for a backup - the one way in that does **not**
   * bring the account up to date first.
   *
   * Every other method here starts by applying whatever changes are
   * outstanding, which is right when somebody is about to use their data and
   * wrong when a backup is being taken: backing up every account would then
   * wake and migrate all of them at once, turning a read into the riskiest
   * write there is. The reasoning, and what the recorded change list is then
   * for, is in `backup.ts`.
   */
  exportAsItStands(accountName: string): { backup: AccountBackup; foreign: ForeignRow[] } {
    const backup = readStoreAsItStands(this.ctx.storage.sql);
    return { backup, foreign: foreignRows(backup, accountName) };
  }

  /**
   * Puts the account back from a backup, replacing whatever is there.
   *
   * **All of it or none of it.** The drop, the replay, the emptying and the
   * rows are one `transactionSync`, so a restore that fails partway leaves the
   * account exactly as it was - which is the difference between a failed
   * restore and an account holding half of two states with nothing able to say
   * which half.
   *
   * The order is the whole design. Dropping first clears both the rows and the
   * *shape*, since the backup carries a shape of its own. Replaying the change
   * list the backup recorded rebuilds that shape - and puts a new account's
   * starting data in on the way, which is why the tables are emptied before the
   * backup's own rows go in. Bringing the account up to date happens last and
   * outside the transaction, because it is the ordinary path every account
   * takes after a deploy: if it fails there, the store sits at the backup's
   * shape and the next request tries again, which is exactly what would happen
   * to an account nobody had opened yet.
   */
  restoreFrom(
    accountName: string,
    backup: AccountBackup,
    force: boolean,
  ): Answer<RestoreReport> {
    const changes = accountChanges(accountName);
    const unknown = backup.changesApplied.filter(
      (name) => !changes.some((change) => change.name === name),
    );
    if (unknown.length > 0) {
      return {
        status: 'refused',
        what:
          `the backup was taken from a newer version than this one is running: it records ` +
          `${unknown.join(', ')}, which this version does not have. Restore it into a ` +
          `deployment that has them.`,
      };
    }

    const wrong = foreignRows(backup, accountName);
    if (wrong.length > 0) {
      return { status: 'refused', what: describeForeignRowsInBackup(wrong, accountName) };
    }

    const sql = this.ctx.storage.sql;
    const held = accountTables(sql);
    if (!force && storeHoldsAnything(sql, held)) {
      return {
        status: 'conflict',
        what: `account ${accountName} already holds data - restoring over it has to be asked for`,
      };
    }

    // **Counted by whatever did the writing**, not worked out from the file
    // beforehand. The first version of this counted `backup.tables` here, which
    // read as the same number right up until the two disagreed: a table the
    // replayed changes do not create is one `writeRows` cannot write, so a file
    // whose rows outlive their schema was answered with a count saying they had
    // been. `writeRows` now refuses that outright and returns what it did.
    let written = { tablesWritten: 0, rowsWritten: 0 };
    try {
      this.ctx.storage.transactionSync(() => {
        dropAccountTables(sql, tablesParentsFirst(sql, held));
        sql.exec(`DROP TABLE IF EXISTS ${CHANGE_LEDGER}`);

        for (const change of changes.filter((one) => backup.changesApplied.includes(one.name))) {
          for (const statement of change.statements) {
            runStep(sql, statement, { replaying: true });
          }
        }

        // Worked out once and used three ways - to empty in child-first order
        // and to write in parent-first - rather than rebuilt from the foreign
        // keys for each, which asked SQLite the same question three times over
        // inside an open write transaction.
        const order = tablesParentsFirst(sql, accountTables(sql));
        deleteAllRows(sql, order);
        written = writeRows(sql, backup, order);

        sql.exec(
          `CREATE TABLE IF NOT EXISTS ${CHANGE_LEDGER} (
             name text PRIMARY KEY NOT NULL,
             applied_at text NOT NULL
           ) STRICT`,
        );
        const at = new Date().toISOString();
        for (const name of backup.changesApplied) {
          sql.exec(`INSERT INTO ${CHANGE_LEDGER} (name, applied_at) VALUES (?, ?)`, name, at);
        }
      });
    } catch (error) {
      // **Logged as well as answered.** The body reaching here has been through
      // the route's schema, so what is left to fail is a constraint the rows
      // break - a file somebody edited - and that is the caller's to fix, which
      // is why it answers as a refusal. But it is also where a fault of ours
      // would surface, indistinguishable from the outside, so the underlying
      // error goes to the logs rather than only into somebody's terminal.
      console.error(
        JSON.stringify({
          level: 'error',
          message: `restoring ${accountName} was undone: ${(error as Error).message}`,
        }),
      );
      return { status: 'refused', what: `the restore was undone: ${(error as Error).message}` };
    }

    // The store now believes whatever the backup believed, so the memory of
    // being up to date has to go with it, or the outstanding changes are never
    // applied to what was just written.
    this.#upToDate = false;
    this.#agentsRetired = false;

    // **A backup of an account nobody had opened restores to one nobody has
    // opened**, rather than to one that has been brought up to date. Bringing
    // it up to date here would create the tables *and* give a new account the
    // workspace, dashboard and panel it starts with, and its standard types -
    // so restoring nothing would produce five rows, and the account would no
    // longer be what the backup held. Left alone, the first request creates it
    // exactly as it does for any account that has never been touched, which is
    // what it was.
    //
    // Found by running the command rather than by a test: the case only shows
    // when a backup covers an account that exists in the register and has never
    // been opened, which is the ordinary state of a newly added user.
    if (backup.changesApplied.length === 0) return { status: 'ok', value: written };

    // **The rows are in, so this answers `ok` however this goes.** Bringing an
    // account up to date is the ordinary path every account takes after a
    // deploy, and it failing here says the change list will not apply - which
    // is true of every account, restored or not, and is fixed by fixing the
    // change list rather than by restoring again.
    //
    // Answering with a failure instead would be the dangerous lie: the drop,
    // the replay and the rows have already committed, so a caller told this
    // account was not restored would re-run believing its data untouched, when
    // it has in fact already been replaced. The warning says what is pending;
    // the next request retries it, exactly as it would for an account nobody
    // had opened yet.
    try {
      this.#bringUpToDate(accountName);
    } catch (error) {
      return {
        status: 'ok',
        value: { ...written, notUpToDate: (error as Error).message },
      };
    }
    return { status: 'ok', value: written };
  }

  /**
   * How many live workspaces the store holds, and whether it holds anything at
   * all, read as it stands (`rpc.ts`). Both, because a deleted workspace keeps
   * what was in it - so none left live is not the same as nothing held.
   */
  holdings(accountName: string): { workspaces: number; empty: boolean } {
    const sql = this.ctx.storage.sql;
    const tables = accountTables(sql);
    const empty = !storeHoldsAnything(sql, tables);
    if (!tables.includes('workspaces')) return { workspaces: 0, empty };
    const [counted] = sql
      .exec<{ workspaces: number }>(
        'SELECT count(*) AS workspaces FROM workspaces WHERE tenant_id = ? AND deleted_at IS NULL',
        accountName,
      )
      .toArray();
    return { workspaces: counted?.workspaces ?? 0, empty };
  }

  /**
   * Destroys everything the store holds (`rpc.ts`).
   *
   * **The memory of being up to date goes with it**, for the reason a restore
   * forgets it: the object stays in memory after its storage is gone, and would
   * otherwise serve the next request over tables that are no longer there
   * rather than creating them afresh.
   */
  async destroy(): Promise<void> {
    // An alarm outlives `deleteAll`, and would wake an emptied store.
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.#db = null;
    this.#upToDate = false;
    this.#agentsRetired = false;
  }

  /**
   * Puts the shared guest account back to the demonstration it opens on
   * ("Reset the guest account to its seeded state", issue 356), and whatever
   * guests did to it is gone.
   *
   * **A new account's own path, run over an emptied store**, rather than a
   * restore from a file. The demonstration is a change like any other
   * (`0026-guest-demo-seed`, changes.ts), so dropping every table and applying
   * the whole change list is exactly what the guest account holds the first
   * time anybody opens it - with no seed file beside the code to drift from it.
   *
   * **Names its account itself, and checks it is in the right store.** There is
   * only one account this may be asked of, so no caller gets to say which. What
   * is left to go wrong is the Worker addressing the wrong store, and the rows
   * answer that: a store holding any other account's row is refused before
   * anything is dropped - the `foreignRows` lock a backup is read through - so
   * a real account's data cannot be wiped by being mistaken for the guest's.
   *
   * **All of it or none of it, for the rows** - for the reason `restoreFrom`
   * gives: the drop and every change are one `transactionSync`, so a reset
   * that fails partway leaves the account as it was. Two arriving at once -
   * the nightly run and an operator - cannot interleave *there* either:
   * that whole transaction is synchronous and the object serves one call at
   * a time, so the second resets what the first put back.
   *
   * **What is left over is R2, best-effort, after the transaction above has
   * already committed** ("Attach a file to an item", issue 441). Deleting a
   * guest's attached files is the one exception this build's own
   * tombstone-not-delete stance for R2 objects carries - unlike an ordinary
   * `remove_attachment`, the guest account is reset nightly, so leaving
   * every day's uploads behind forever is a real, compounding leak rather
   * than the rare orphan the product accepts elsewhere. The keys are read
   * before the drop, since the rows naming them go with it; the delete
   * itself is awaited after the transaction, not inside it - R2 cannot be
   * part of a Durable Object's own transaction, and a reset whose rows
   * already committed must not be reported as failed over a cleanup step
   * that is not the reason anyone calls this. A failure here is logged and
   * swallowed, the same as any other orphaned object; the DB-side failure a
   * caller can act on is still thrown, because nothing a caller sent can
   * cause one and the callers log it.
   *
   * **The demo's pictures are copied in after those deletes**, each file and
   * its thumbnail under the keys the seeded attachment rows name
   * (`guestDemoFiles`), for the same reasons and with the same best-effort: a
   * copy that fails is logged, the rows stand, and the Item shows its file
   * missing until the next night's reset. The seed is checked before anything
   * is dropped, so a demonstration the checks refuse changes nothing.
   */
  async resetGuest(): Promise<Answer<null>> {
    const sql = this.ctx.storage.sql;
    const wrong = foreignRows(readStoreAsItStands(sql), GUEST_ACCOUNT_NAME);
    if (wrong.length > 0) {
      return {
        status: 'conflict',
        what: `this is not the guest account, so nothing was reset: ${countForeignRows(wrong)}`,
      };
    }

    // Each stored file once, however many rows name it: occurrences brought
    // back before a copy was made from its series each carry a row naming the
    // same file ("Bring a repeating Item back on its day", issue 1407).
    // The demo's own keys go with the rest, so a copy that fails leaves the
    // picture missing rather than whatever a guest put under a predictable key.
    const files = guestDemoFiles();
    const orphanedKeys = accountTables(sql).includes('attachments')
      ? sql
          .exec<{ r2_key: string }>('SELECT DISTINCT r2_key FROM attachments')
          .toArray()
          // A picked thumbnail's small copy sits beside its file (`thumbnailR2Key`).
          .flatMap((row) => [row.r2_key, thumbnailR2Key(row.r2_key)])
      : [];

    // Built before anything is dropped: a demonstration the checks refuse
    // ("Guest demo: the seed can't hold whiteboards, stages, nesting…", issue
    // 1972) throws here, with every row still where it was.
    const changes = accountChanges(GUEST_ACCOUNT_NAME);

    this.ctx.storage.transactionSync(() => {
      // The asks the guest's captures left, one key per Item that nothing else deletes; the day's call count is not among them.
      for (const key of [...this.ctx.storage.kv.list({ prefix: `refresh-ask:${GUEST_ACCOUNT_NAME}:` })].map(([key]) => key)) {
        this.ctx.storage.kv.delete(key);
      }
      dropAccountTables(sql, tablesParentsFirst(sql, accountTables(sql)));
      sql.exec(`DROP TABLE IF EXISTS ${CHANGE_LEDGER}`);
      this.#createLedger();
      // `#apply` straight, not `#bringUpToDate`'s one transaction per change:
      // this whole reset is the one transaction.
      bringUpToDate(GUEST_ACCOUNT_NAME, changes, [], (change) => this.#apply(change));
    });
    // Every change there is has just been applied, so there is nothing left
    // for the next call to bring up to date.
    this.#upToDate = true;

    // R2's own bulk `delete()` accepts at most 1000 keys in one call - chunked
    // here, each batch in its own `try`, so a guest day busy enough to hit
    // that cap loses cleanup for one batch of objects rather than for all of
    // them, and so one batch's failure cannot swallow every other batch's.
    for (const batch of inGroupsOf(orphanedKeys, R2_DELETE_BATCH)) {
      try {
        await this.env.ATTACHMENTS.delete(batch);
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            message: `resetting the guest account left ${batch.length} R2 object(s) behind`,
            cause: error instanceof Error ? error.message : String(error),
            keys: batch,
          }),
        );
      }
    }

    // The demo's own pictures, last: the rows that name them have committed.
    await this.#copyDemoPictures(files);
    // The alarm set, or cleared, for what the rebuilt store holds, as a dropped
    // store no longer has it armed.
    await this.#arm(GUEST_ACCOUNT_NAME);
    return { status: 'ok', value: null };
  }

  /**
   * Copies the demo's pictures into attachment storage, each file and its
   * thumbnail in a `try` of its own, so one that fails leaves that Item showing
   * its file missing until the next night's reset rather than failing a reset
   * (or an account opening) whose rows stand.
   */
  async #copyDemoPictures(files: ReturnType<typeof guestDemoFiles>): Promise<void> {
    for (const file of files) {
      try {
        await this.env.ATTACHMENTS.put(file.key, file.bytes, { httpMetadata: { contentType: file.contentType } });
        await this.env.ATTACHMENTS.put(file.thumbnailKey, file.thumbnail, { httpMetadata: { contentType: file.contentType } });
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'could not copy a demo picture into the guest account’s storage',
            cause: error instanceof Error ? error.message : String(error),
            keys: [file.key, file.thumbnailKey],
          }),
        );
      }
    }
  }

  /**
   * Brings the account up to date, then does the work - and turns the two
   * things a caller has to be able to tell apart into an answer rather than an
   * exception, because a Durable Object's exceptions reach the Worker as an
   * `Error` with nothing left on it to branch on.
   */
  #answer<T>(accountName: string, work: (db: AccountDb) => T): Answer<T> {
    try {
      this.#bringUpToDate(accountName);
    } catch (error) {
      if (allowanceSpent(error)) return spentAllowance(error);
      return { status: 'not-up-to-date', failure: (error as Error).message };
    }
    this.#retireAgents(accountName);
    try {
      return { status: 'ok', value: work(this.#database()) };
    } catch (error) {
      if (
        error instanceof ItemNotFoundError ||
        error instanceof AttachmentNotFoundError ||
        error instanceof AgentRunNotFoundError ||
        error instanceof WorkspaceNotFoundError ||
        error instanceof DashboardNotFoundError ||
        error instanceof PanelNotFoundError ||
        error instanceof LayoutNotFoundError ||
        error instanceof SourceAccountNotFoundError ||
        // A digest or a newsletter this Workspace does not have (issue 2445).
        error instanceof DigestNotFoundError ||
        error instanceof BoxNotFoundError ||
        error instanceof CardNotFoundError ||
        error instanceof LinkNotFoundError ||
        error instanceof LineKindNotFoundError ||
        error instanceof LineNotFoundError ||
        error instanceof HeldEndNotOnTheBoardError ||
        error instanceof LinkNotOnTheBoardError ||
        // A restore naming a Panel or Dashboard the account never held, another account's ids included ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…", issue 2317).
        error instanceof NothingToRestoreError
      ) {
        return { status: 'missing', what: error.message };
      }
      if (
        error instanceof WorkspaceNameTakenError ||
        error instanceof DashboardNameTakenError ||
        error instanceof PanelNameTakenError ||
        error instanceof AttachmentIdTakenError ||
        // Said to the person who dropped the agent, in the words it carries.
        error instanceof AgentRunRefusedError ||
        // A refusal to say out loud rather than a shape problem: the request is
        // well formed and names a dashboard that exists, and the answer is that
        // this one may not go.
        error instanceof LastDashboardError ||
        // Not a missing workspace, even though a deleted one is the likeliest
        // way to get here: what has collided is the whole list against a list
        // of workspaces that has moved on.
        error instanceof WorkspaceOrderStaleError ||
        error instanceof DashboardOrderStaleError ||
        // Same kind of collision one level down: a whole order sent against a
        // panel whose items have moved on.
        error instanceof PanelOrderStaleError ||
        // A kind named as one the Workspace has, as a Panel's name can be taken.
        error instanceof LineKindNameTakenError ||
        // A link's end moved onto the Item at its other end, or onto one linked to it that way already ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
        error instanceof LinkEndRefusedError
      ) {
        return { status: 'conflict', what: error.message };
      }
      if (
        error instanceof UnknownThemeError ||
        // A 400 as well: the Item is there, and the rule asked for is one it cannot take.
        error instanceof RepeatRefusedError ||
        error instanceof WaitRefusedError ||
        // A 400 as well: the request is well formed, and the shared guest account keeps no guide.
        error instanceof GuideRefusedError ||
        error instanceof ThumbnailRefusedError ||
        error instanceof DraftRefusedError ||
        // A 400 as well: what the digest is asked to be is what it cannot be, in the words the person is told (issue 2445).
        error instanceof DigestRefusedError ||
        // A 400 rather than a 404 or a 409: the panel exists and nothing is in
        // the way - it is simply not the kind of panel that takes this.
        error instanceof PanelHoldsSomethingElseError ||
        // Same reason: the panel and the dashboard are both exactly what the
        // request says, and what is wrong is that moving there is not a move.
        error instanceof PanelAlreadyOnDashboardError ||
        // Same again: every Item is there, and an Item cannot be its own ancestor.
        error instanceof ItemInsideItselfError ||
        // A 400 as well: every Item is there, and one from a source is finished at its source.
        error instanceof MergeRefusedError ||
        // A 400 as well: the Item is there, and its words are not the ones the blocks named were read from.
        error instanceof SplitRefusedError ||
        // Same again: every box is there, and a box cannot be inside itself.
        error instanceof BoxInsideItselfError ||
        // Same again: the kind is there, and Leads to and Related are every Workspace's.
        error instanceof FixedLineKindError ||
        // Same again: the Panel is there, and names stages it cannot share.
        error instanceof StagesRefusedError ||
        // A 400 as well: the change names a Dashboard's whiteboard, which a release before this one had.
        error instanceof WhiteboardMovedError ||
        // A 400 as well: the Dashboard is there, and the Panel or Section a relative place names is not on it.
        error instanceof LayoutEditRefusedError ||
        // A 400 as well: what a restore names is there, and is live already or on something deleted ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…", issue 2317).
        error instanceof RestoreRefusedError
      ) {
        return { status: 'refused', what: error.message };
      }
      // After the errors above, whose messages can carry a name somebody typed.
      if (allowanceSpent(error)) return spentAllowance(error);
      throw error;
    }
  }

  /**
   * Retires the account's Agents and then its Claude Code routine connections
   * ("Retire the agents' dock and routines, keeping what each agent knew",
   * issue 1165; `retireAgents`), on every call until a pass finds nothing left
   * to do. **Never fails the call it runs in**: what it cannot do is logged
   * and tried again on the next call, and the account answers as it would
   * have - a retirement that threw on an odd row would otherwise stop the
   * account opening, which is exactly what a change that throws does.
   */
  #retireAgents(accountName: string): void {
    if (this.#agentsRetired) return;
    try {
      this.#agentsRetired = retireAgents(
        this.#database(),
        accountName,
        () => new Date().toISOString(),
        this.mirroringConnectorIds(),
      ).done;
    } catch (error) {
      if (allowanceSpent(error)) return;
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'retiring the Agents stopped, and will be tried again',
          cause: whyItFailed(error),
        }),
      );
    }
  }

  #database(): AccountDb {
    this.#db ??= createAccountDb(this.ctx.storage);
    return this.#db;
  }

  /**
   * Applies every change this account has not applied yet, one transaction per
   * change, so a change that fails leaves nothing of itself behind and is
   * retried whole next time. The record of what has run is this store's own,
   * created before the first change because nothing else can create it.
   */
  #bringUpToDate(accountName: string): void {
    if (this.#upToDate) return;

    this.#createLedger();
    const applied = this.ctx.storage.sql
      .exec<{ name: string }>('SELECT name FROM account_changes')
      .toArray()
      .map((row) => row.name);

    const justApplied = bringUpToDate(accountName, accountChanges(accountName), applied, (change) => {
      const report = this.ctx.storage.transactionSync(() => this.#apply(change));
      // Logged once the change has committed, so a line never claims rows a rollback put back.
      if (report) console.info(report);
    });

    this.#upToDate = true;

    // The guest's first opening writes the seeded attachment rows, and the
    // files they name are copied in as a reset copies them: nothing waits on it
    // (this is a synchronous path), and one that fails shows its file missing
    // until the next reset.
    if (accountName === GUEST_ACCOUNT_NAME && justApplied.includes(GUEST_DEMO_SEED)) {
      this.ctx.waitUntil(this.#copyDemoPictures(guestDemoFiles()));
      this.ctx.waitUntil(this.#arm(accountName));
    }
  }

  /** The record of which changes have run, which nothing but this store can create. */
  #createLedger(): void {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS ${CHANGE_LEDGER} (
         name text PRIMARY KEY NOT NULL,
         applied_at text NOT NULL
       ) STRICT`,
    );
  }

  /** Applies one change and records it; returns the line its `reports` counts make, where any is above 0, for the caller to log once committed. */
  #apply(change: Change): string | null {
    if (change.leavesAlone) {
      const { count, because } = change.leavesAlone;
      const rows = this.ctx.storage.sql.exec<{ n: number }>(count.sql, ...(count.params ?? [])).one().n;
      // The count alone: nothing a row holds belongs in a log.
      if (rows > 0) console.warn(JSON.stringify({ level: 'warn', message: because, data: { change: change.name, rows } }));
    }
    // Read before the statements change the rows they count.
    const counts = Object.entries(change.reports?.counts ?? {}).map(
      ([name, count]) => [name, this.ctx.storage.sql.exec<{ n: number }>(count.sql, ...(count.params ?? [])).one().n] as const,
    );
    for (const statement of change.statements) {
      runStep(this.ctx.storage.sql, statement);
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO account_changes (name, applied_at) VALUES (?, ?)',
      change.name,
      new Date().toISOString(),
    );
    // The counts alone, as for `leavesAlone`: nothing a row holds belongs in a log.
    if (!change.reports || !counts.some(([, n]) => n > 0)) return null;
    return JSON.stringify({ level: 'info', message: change.reports.message, data: { change: change.name, ...Object.fromEntries(counts) } });
  }
}

/**
 * Where the account the alarm's checks are for is kept, in the
 * object's key-value storage beside its alarm. Named for the first check,
 * Gmail's own, and kept so: every store armed before the pulled checks holds
 * its name here, and a store whose alarm was armed by that check is checked
 * through the generic host when it next fires.
 */
const CHECKS_ACCOUNT = 'gmail-check-account';

/** The time the alarm was last set for, which is what its checks are due by when it fires. */
const ALARM_SET_FOR = 'alarm-set-for';

/** Where the guest's model calls of the day are kept in the object's key-value storage. */
const GUEST_MODEL_CALLS = 'guest-model-calls';

/** Where what the day's assistant calls cost is kept in the object's key-value storage. */
const ASSISTANT_SPENDING = 'assistant-spending';

/** Where the time one refresh last ran is kept - named for the account for the same reason. */
function refreshRanKey(accountName: string, refresh: string): string {
  return `refresh-ran:${accountName}:${refresh}`;
}

/** Where one refresh's latest ask is kept - carrying the account's name for the reason every query filters on it (`rpc.ts`). */
function refreshAskKey(accountName: string, refresh: string): string {
  return `refresh-ask:${accountName}:${refresh}`;
}

