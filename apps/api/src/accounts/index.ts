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
import type { Env } from '../env.js';
import { GUEST_ACCOUNT_NAME } from './new-user.js';
import {
  accountIsRegistered,
  accountOwnedBy,
  registeredAccountNames,
  endSignInsOf,
  removeFromRegister,
  whoCanBeDeleted,
  whoHoldsTheGuestAccount,
} from './register.js';
import { describeForeignRows, type AccountBackup } from './backup.js';
import { ALLOWANCE_SPENT_MESSAGE } from './allowance.js';
import type { RestoreReport } from './rpc.js';
import type { AccountSnapshot, AllOrNoneApplied, AllOrNoneCommand, Answer, ChangeToRun, ChangesApplied, CommandToRun } from './answer.js';
import type { AskedOfRun, FilingContext, FirstFiling, NoteToReplay, SplitSources, StartExample, StorySources, UnfiledCandidate } from './repo.js';
import { accountFilesPrefix, attachmentR2Key, conversationFileKey, inGroupsOf, type AttachmentForDownload } from '../domain/attachments.js';
import type { DecisionHistoryEntry } from '../domain/decision-history.js';
import { ASSISTANT_FILE_TYPES, type AssistantFailure, type AssistantKeptItem, type AssistantReplyStatus, type AssistantWhere } from '@cockpit/shared/assistant';
import type { SaidMessage, SavedChange } from '../domain/assistant.js';
import type { DashboardItemsAnswer } from '../domain/dashboard-items.js';
import type { ChangeCursor, FindAnswer, FoundItem, ItemSearch } from '../domain/item-search.js';
import type { CardAnswered, ChangeAsked, ContinueBegun, ConversationRead, MessageSent, ReplyBegun } from './assistant.js';
import type { PlaceTreeWorkspace } from '../domain/spoken-path.js';
import type { QueuedRewriteAttempt, RewriteHistoryEntryRow, RewriteOutcome } from '../domain/rewrite-history.js';
import type { TextCorrectionEntry, WhatStood } from '../domain/text-corrections.js';
import type { RefreshAsk } from './debounce.js';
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
import type { DraftClick, DraftWantedAnswer } from './drafts.js';
import type { ListingAsk, SentPick } from './sent.js';
import type { ConnectorFacts, LookStarted, LookStep } from './digest.js';
import type { ChoiceAsk, DigestMessage, DigestStart, ItemToMake, MarkAsk, SplitAsk, StorySettledToStore, StoryToStore } from './digest-run.js';
import type { DigestPage, DigestPlace } from '@cockpit/shared/digest';
import type { PlaceToAdd } from './digest-places.js';
import type { PlaceToRead, PostToStore } from './digest-places-run.js';
import type { CheckedNow, PulledRunBegun } from './pulled.js';
import type { CheckDid, NamedOn } from '../domain/connection-history.js';
import type { NameForms } from '../domain/filing-by-name.js';
import type { ReadableWorkspaceWithStages, StructureRead } from '../domain/structure-read.js';
import type { WhiteboardRead } from '../domain/whiteboard-read.js';

export type { AccountSnapshot } from './answer.js';
export type { AccountBackup } from './backup.js';
export {
  RegisterDisagreesError,
  accountOfPersonWithAddress,
  RegisterRowUnusableError,
  addUser,
  changeUser,
  nobodyHere,
  registerContents,
  registeredAccountNames,
  registeredUsers,
  restoreRegister,
  setAccess,
} from './register.js';
export type { RegisterBackup, RegisterPlan } from './register.js';

/** The account is not in the register, so it has no data and never had any. */
export class AccountNotInRegisterError extends Error {
  constructor(accountName: string) {
    super(`account ${accountName} is not in the register`);
    this.name = 'AccountNotInRegisterError';
  }
}

/** A change to the account's store could not be applied; the message says which and why. */
export class AccountNotUpToDateError extends Error {
  constructor(failure: string) {
    super(failure);
    this.name = 'AccountNotUpToDateError';
  }
}

/** The free tier's daily allowance is spent; the message names the limit and no account. */
export class AllowanceSpentError extends Error {
  constructor() {
    super(ALLOWANCE_SPENT_MESSAGE);
    this.name = 'AllowanceSpentError';
  }
}

/** Something the change would create is already in the account under that name. */
export class ConflictInAccountError extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'ConflictInAccountError';
  }
}

/** The request named something the product does not offer - not a collision, just not on the menu. */
export class RefusedByAccountError extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'RefusedByAccountError';
  }
}

/** Something a request named does not exist in the account. */
export class NotFoundInAccountError extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'NotFoundInAccountError';
  }
}

/**
 * Everything the rest of the Worker may do with an account's data. Reading and
 * writing it goes through here and nowhere else, which is what let the data
 * move stores without an excavation.
 */
export interface Account {
  workspaces(): Promise<Workspace[]>;
  snapshot(workspaceId: string): Promise<AccountSnapshot>;
  /** One Workspace's finished Items with their filings and files ("Fetch a Workspace's finished Items the first time All items opens", issue 1434). */
  finishedItems(workspaceId: string): Promise<FinishedItems>;
  /** One page of what a Panel has closed with one ending ("Endings: the board's Done column forgets closings after a day", issue 1958). */
  closedItems(workspaceId: string, panelId: string, endingId: string | null, after: { completedAt: string; id: string } | null): Promise<ClosedItems>;
  /** The Panels Items landed on this week, with their 24-hour and 7-day counts ("Capture: offer today's and this week's most-used Panels…", issue 1743). */
  mostUsedPanels(): Promise<MostUsedPanel[]>;
  /** Every live Workspace with its Dashboards, Panels and Layouts - the list of Panels an app allowed to read is shown (issue 1445). */
  panelCatalogue(): Promise<ReadableWorkspace[]>;
  /** The same, each Workspace with its stage lists, which a change of a Panel's stages is made against ("MCP structure tools: a connected app can't set a Panel's stages, view or filter", issue 2316). */
  panelCatalogueWithStages(): Promise<ReadableWorkspaceWithStages[]>;
  /** How the account is arranged: its Workspaces and Dashboards by name, or the one named read whole; a scope matching none or several comes back as a refusal (issue 2312). */
  structure(scope: string | null): Promise<StructureRead>;
  /** One whiteboard with what it holds; throws `NotFoundInAccountError` for a Panel that is deleted, was never this account's or is not a whiteboard (issue 2298). */
  whiteboard(panelId: string): Promise<WhiteboardRead>;
  /** What one Panel is read from; throws `NotFoundInAccountError` for a Panel that is deleted or was never this account's (issue 1445). */
  panelReadInputs(panelId: string): Promise<ReadableSnapshot>;
  /**
   * One Item by its id, or null where this account holds no such Item - which
   * an id belonging to another account also is, every query filtering on the
   * account. Read by the enrichment job and by nothing else (issue 296): a
   * browser holds the whole workspace and has no reason to ask for one row.
   */
  item(itemId: string): Promise<Item | null>;
  /**
   * The title of the Item this one was merged into, or null where it was not
   * merged away: what a dismissed Item is shown as *Merged into …* by
   * ("Brainstorming: related loose notes can't be brought together", issue 1826).
   */
  mergedInto(itemId: string): Promise<string | null>;
  /**
   * One attachment by its id, with the R2 key its bytes are stored under -
   * what the download route reads ("Attach a file to an item", issue 441).
   * Null where this account holds no such attachment, the same as `item`
   * above answers for an item.
   */
  attachmentForDownload(attachmentId: string): Promise<AttachmentForDownload | null>;
  /**
   * Whether this account already has an attachment by this id - what the
   * upload route checks before it ever writes to R2 ("Attach a file to an
   * item", issue 441).
   */
  attachmentExists(attachmentId: string): Promise<boolean>;
  /** The files on one Item, oldest first, by id and name: what `update_item` removes a file by ("MCP changes and deletes: add and remove files in create_item and update_item", issue 1813). */
  attachmentsOfItem(itemId: string): Promise<{ id: string; filename: string }[]>;
  /**
   * Every live Panel of one Workspace that takes items and is not flagged
   * Never propose - what a routing proposal may choose from ("Propose where a
   * captured note belongs, without filing it there", issue 298; "Keep a Panel
   * out of proposals with Never propose", issue 848). Read by the enrichment job and by nothing
   * else.
   */
  panelsThatTakeItems(workspaceId: string): Promise<Panel[]>;
  /**
   * The names of the places a capture may reach - every live Workspace where
   * `workspaceId` is null, its own otherwise - with their live Dashboards and
   * Panels ("File a capture on the panels you name, read from the spoken
   * path", issue 1116). Read by the enrichment job and by nothing else.
   */
  placeTree(workspaceId: string | null): Promise<PlaceTreeWorkspace[]>;
  /**
   * What a routing proposal reads beside the note itself, in one round trip
   * ("Learn where notes belong from where you actually file them", issue
   * 299): the most recent 50 settled decisions for one workspace whose
   * chosen panel still exists and is not flagged Never propose, oldest first,
   * and what else it has captured
   * lately and not yet filed, most recent first, `excludeItemId` left out
   * ("Cap the routing prompt to the last 50 decisions on panels that still
   * exist, and drop the correction override", issue 450). Read by the
   * enrichment job and by nothing else.
   */
  routingContext(
    workspaceId: string,
    excludeItemId: string,
  ): Promise<{ history: DecisionHistoryEntry[]; recentlyCaptured: string[] }>;
  /**
   * What a suggestion call reads beside a waiting note: the Panels it may be
   * filed on with what each holds, the notes most like it with where they sit
   * and the lookup's ranking, and the open Items nearest it in meaning
   * (`filingContextFor`). Read by the enrichment job and by the scoring
   * replay, which passes `asOf` to read the account as it stood when a note
   * was filed.
   */
  filingContext(noteId: string, workspaceId: string, model: string, asOf?: string): Promise<FilingContext>;
  /** What the scoring command replays ("Inbox filing suggestions: there is no way to tell how often the suggestion is right", issue 2107): the last first filings, and one note with where it sits now. */
  firstFilings(count: number): Promise<FirstFiling[]>;
  noteToReplay(itemId: string): Promise<NoteToReplay | null>;
  /**
   * The distinct time zones of the account's latest captures, most recent
   * first, and none where none carried one ("Read a due date you say when you
   * capture, on your own calendar", issue 1077).
   */
  recentCapturedTimeZones(): Promise<string[]>;
  /** How many days after today ending a wait makes an Item due, from Settings › Follow-ups: 1 until chosen (issue 1952). */
  replyDays(): Promise<number>;
  /** Whether the Item is on a live Panel already or inside an open Item, so the proposal job leaves it alone (issues 1101 and 2088). */
  itemIsFiled(itemId: string): Promise<boolean>;
  /** The due date a pulled connection gave the Item, or null where it gave none (issue 1409). */
  givenDueDateOf(itemId: string): Promise<string | null>;
  /** What a Merge's description is made from, the first `limit` of what it is about; null where it is gone. */
  storySources(itemId: string, limit: number): Promise<StorySources | null>;
  /** What a Split is proposed from: the Item's words, Additions and files; null where it is gone ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828). */
  splitSources(itemId: string): Promise<SplitSources | null>;
  /**
   * What a title or description proposal reads about how this account
   * writes ("Learn how you write from the titles you correct", issue 394).
   */
  textLearningContext(): Promise<{
    promptCorrections: TextCorrectionEntry[];
    promptStood: WhatStood | null;
  }>;
  /**
   * Every item in one Workspace's Inbox with a captured note - the rest of
   * the inbox a settled filing re-proposes ("Re-propose the rest of the
   * inbox the moment you file one", issue 300). Read by the enrichment job
   * and by nothing else, the same as `panelsThatTakeItems` above.
   */
  unfiledItemsInWorkspace(
    workspaceId: string,
  ): Promise<UnfiledCandidate[]>;
  /**
   * The meaning of each candidate, and of each note filed in the Workspace
   * since `since` (`null` where `since` is) - what a filing's refresh chooses
   * which candidates to read again by ("Cut what cleaning up a captured note
   * costs", issue 887) - and the addresses each candidate holds, and those of the notes filed since, with the
   * person's own left out, which pick the candidates sharing one (issue 2170). Read by the enrichment job and by nothing else.
   */
  meaningsForRefresh(
    workspaceId: string,
    since: string | null,
    candidateIds: string[],
    model: string,
  ): Promise<{
    filings: (number[] | null)[] | null;
    candidates: { itemId: string; reading: number[] | null; addresses: string[] }[];
    filedAddresses: string[];
  }>;
  /** The account's live starts and what the Item's latest send began with, for the send window (issue 2144). */
  claudeStartsFor(itemId: string): Promise<{ starts: ClaudeStart[]; lastSend: { startId: string | null } | null }>;
  /** Each of these starts' latest Items, and the Panels the Item being sent is on, for Cockpit's pick (issue 2145). */
  startExamplesFor(itemId: string, startIds: string[]): Promise<{ panels: string[]; examples: Record<string, StartExample[]> }>;
  /** One send as the offer after it reads it, or null. */
  askedOfRun(runId: string): Promise<AskedOfRun | null>;
  /** The labels the account already uses for what a send asked. */
  knownAskLabels(): Promise<string[]>;
  /** Names what a send asked, once, and answers the earlier send of the same ask with no answer to an offer, if any. */
  recordAskLabel(runId: string, label: string): Promise<AskedOfRun | null>;
  /**
   * Records when one Workspace's refresh last ran, so the next weighs only
   * the filings made since. Advisory: losing it makes the next refresh
   * consider every candidate.
   */
  recordRefreshRan(refresh: string, at: string): Promise<null>;
  /** When one refresh last ran, or null where none is recorded. */
  lastRefreshRan(refresh: string): Promise<string | null>;
  /**
   * Records an ask for one refresh as the latest, and reads back the latest -
   * what debounces the settle-triggered refreshes ("Debounce the
   * settle-triggered repropose fan-out across a real time window", issue
   * 582). Written and read by the enrichment jobs and by nothing else.
   */
  recordRefreshAsk(refresh: string, ask: RefreshAsk): Promise<null>;
  latestRefreshAsk(refresh: string): Promise<RefreshAsk | null>;
  /**
   * Queues one rewrite attempt, "Pending" until `recordRewriteOutcome` below
   * settles it ("See the history of what Cockpit proposed for the Inbox's
   * items", issue 444). Written by the enrichment job (and the route that
   * fires it) and by nothing else.
   */
  queueRewriteAttempt(attempt: QueuedRewriteAttempt): Promise<null>;
  /**
   * Settles one queued rewrite attempt by its own id - a queue retry of the
   * same attempt calls this again with the same id, updating that one row
   * rather than adding another (issue 444). Written by the enrichment job and
   * by nothing else.
   */
  recordRewriteOutcome(attemptId: string, outcome: RewriteOutcome): Promise<null>;
  /**
   * Every rewrite attempt for one item, most recent first - the table opened
   * from that item's own menu (issue 444).
   */
  rewriteHistoryForItem(itemId: string): Promise<RewriteHistoryEntryRow[]>;
  /**
   * Writes what one Item means, and pairs it against every other Item of the
   * account that says the same thing ("Flag a captured note that says what
   * another one already said", issue 407). Written by the job that reads a note
   * and by nothing else.
   */
  rememberWhatAnItemMeans(
    itemId: string,
    model: string,
    reading: number[],
  ): Promise<'remembered' | 'no such item'>;
  /**
   * Forgets what an Item means, and every pair built on it - for an Item whose
   * two texts have been emptied and which now says nothing to compare.
   */
  forgetWhatAnItemMeans(itemId: string): Promise<null>;
  /**
   * One batch of the open Items nothing has read yet, from `after` onwards -
   * what `pnpm duplicates:backfill` walks ("Give every item already there a
   * vector", issue 409). Read by the operator's route and by nothing else.
   */
  itemsToRead(
    model: string,
    after: string | null,
    limit: number,
  ): Promise<{ id: string; title: string; description: string | null }[]>;
  /**
   * Writes what a batch of Items mean and pairs each against every Item of the
   * account that says the same thing, in one go ("Give every item already there
   * a vector", issue 409). Written by the operator's route and by nothing else.
   */
  rememberWhatTheseItemsMean(
    model: string,
    readings: readonly { itemId: string; reading: number[] }[],
  ): Promise<{ remembered: string[] }>;
  /**
   * The source accounts one Workspace has connected, oldest first, and never
   * the credential sealed in each ("Connect a Microsoft Teams source
   * account", issue 485).
   */
  sourceAccounts(workspaceId: string): Promise<SourceAccount[]>;
  /**
   * The connection one Workspace holds to an account at a source, by the key
   * that source names it with, or null ("Save a Teams message to Cockpit",
   * issue 486). What an inbound push is matched against, before anything
   * sealed is read.
   */
  connectionUnder(
    workspaceId: string,
    connectorId: string,
    externalAccountKey: string,
  ): Promise<{ id: string } | null>;
  /**
   * The sealed credential of one connection, opened by the Worker that holds
   * the key (issue 486) - read only for a push already matched to that one
   * connection.
   */
  sealedCredential(
    sourceAccountId: string,
  ): Promise<{ sealedCredential: string; credentialNonce: string; externalAccountKey: string | null } | null>;
  /** An app connected to this account calling `create_item`, `report_run`, `update_item`, `delete_item` or `restore_item`, or reading Panels (issue 1445), under one grant ("Connect Claude to Cockpit, and capture an item from it", issue 599). */
  appCaptureArrived(grantId: string, at: string): Promise<'admitted' | 'too-many'>;
  /** An app connected to this account calling `find_items`, counted apart from capture's: 10 a minute and 500 a day per grant (issue 1242). */
  appFindArrived(grantId: string, at: string): Promise<'admitted' | 'too-many-this-minute' | 'too-many-today'>;
  /**
   * One page of the Items a connected app's `find_items` matches, each with the
   * Panels it is filed on (issue 1242). The account's own Items alone: every
   * query filters on the account.
   */
  findItems(search: ItemSearch): Promise<FindAnswer>;
  /** One page of the open Items one Dashboard shows, titles and fields only, or why there is no such Dashboard (issue 2406). */
  dashboardItems(ask: { dashboard: string; today: string; after: ChangeCursor | null }): Promise<DashboardItemsAnswer>;
  /** Up to 20 Items whole, by id; a dismissed one, or one this account never held, is left out (issue 2406). */
  itemsInFull(itemIds: readonly string[]): Promise<FoundItem[]>;
  /** The assistant's conversation, which only its reply runner reads and writes (issue 2406). */
  assistant: {
    conversation(before: number | null, held: string | null): Promise<ConversationRead>;
    replyBegun(message: MessageSent): Promise<ReplyBegun>;
    replyContinued(from: string, where: AssistantWhere): Promise<ContinueBegun>;
    said(replyId: string, messages: readonly Pick<SaidMessage, 'role' | 'content'>[]): Promise<'added' | 'gone'>;
    replySettled(replyId: string, status: AssistantReplyStatus, reason: AssistantFailure | null): Promise<{ settledAt: string }>;
    /** The assistant's changes (issue 2409): saved before any is made, then each with how it went, and Yes or No on a card. */
    changesSaved(replyId: string, changes: readonly ChangeAsked[]): Promise<'added' | 'gone'>;
    changeSettled(replyId: string, change: SavedChange): Promise<'settled' | 'gone'>;
    cardAnswered(replyId: string, yes: boolean, kept?: readonly AssistantKeptItem[]): Promise<CardAnswered>;
    /** The files of the conversation named, by reply, or null where it is gone (issue 2411). */
    conversationFiles(conversation: string): Promise<{ replyId: string; files: number }[] | null>;
    /** Whether a reply of this id is saved: a message sent again, whose files are kept already. */
    replyKnown(replyId: string): Promise<boolean>;
    conversationDeleted(conversation: string): Promise<'deleted' | 'nothing'>;
    /** Whether the day has money left, and enough for a call estimated at `needs` dollars. */
    moneyLeft(at: string, needs?: number): Promise<boolean>;
    spent(at: string, dollars: number): Promise<void>;
  };
  /** A recording sent to be transcribed, counted against the account's 20 a minute (issue 1043). */
  transcriptionArrived(at: string): Promise<'admitted' | 'too-many'>;
  /** The guest account about to call the model: admitted, or refused once the UTC day's 300 are spent (the guest's model calls, `jobs/guest-model-calls.ts`). */
  guestModelCallArrived(at: string): Promise<'admitted' | 'refused'>;
  /** An admitted guest call that failed, given back to the day's count (the guest's model calls, `jobs/guest-model-calls.ts`). */
  guestModelCallFailed(at: string): Promise<'refunded' | 'nothing to give back'>;
  /** One connection of this Workspace's history, newest line first (issue 1140). */
  connectionHistory(workspaceId: string, sourceAccountId: string): Promise<ConnectionHistory>;
  /** A delivery a source pushed to one of this account's connections, filed with its history line (issue 1144). */
  capturePushed(sourceAccountId: string, capture: CommandPayload<'capture_item'>): Promise<CommandResult>;
  /** A delivery that failed after it was attributed to a connection, as its *Failed* line (issue 1144). */
  pushFailed(sourceAccountId: string, failure: { message: string; status: number | null }): Promise<void>;
  /** The newest change the account has taken (a snapshot's `upTo`), or undefined if it never has. */
  newestChange(): Promise<string | undefined>;
  changesSince(since: string): Promise<{ events: ServerEvent[]; cursor: string }>;
  applyChange<N extends CommandName>(
    name: N,
    payload: CommandPayload<N>,
  ): Promise<CommandResult>;
  /**
   * Several commands run back to back in one call to the store, each as
   * `applyChange` runs it, stopping at the first one refused and keeping what
   * applied before it - a connected app's `update_item` (issue 1811). A refusal
   * partway is in the answer's `stopped`, not thrown.
   */
  applyChanges(changes: readonly ChangeToRun[]): Promise<ChangesApplied>;
  /** A list of commands (`acceptedInAllOrNone`: a whiteboard's, its links, a Panel's rename and a Workspace's and a Dashboard's structure, adding, moving, colouring, sorting and setting up a Panel (its settings, stages and Filter), and a Section or Panel placed relative to a Panel or Section, which the store builds from the Layout as it stands) applied all or none in one transaction of the store; a refusal writes nothing and is in the answer, not thrown (issue 2299). */
  applyAllOrNone(commands: readonly AllOrNoneCommand[], watch: readonly string[]): Promise<AllOrNoneApplied>;
  /**
   * A delivered check of one pulled connection taking its lease, or learning
   * it does nothing ("Check a pulled connector on its cadence through the
   * generic host", issue 891).
   */
  beginPulledRun(sourceAccountId: string): Promise<PulledRunBegun>;
  /** *Check now* on one pulled connection of this Workspace - its check made due at once (issue 1143). */
  checkNow(workspaceId: string, sourceAccountId: string): Promise<{ status: CheckedNow; at: string }>;
  /** *Check now* on every pulled connection of the Workspace ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835). */
  checkWorkspaceNow(workspaceId: string): Promise<{ connections: { sourceAccountId: string; status: CheckedNow }[]; at: string }>;
  /** What a run that took its lease may do with its connection, until it ends (issue 891). */
  pulledRun(sourceAccountId: string, runId: string): PulledRun;
  /**
   * *Email…* and *Reply…* ("Email… makes a Gmail draft the Item then follows", issue
   * 1708): the Item In progress under the click's id and what the source needs
   * to make the draft, then the draft recorded or dropped, and a credential the
   * source rotated meanwhile saved while the stored one is still the one opened.
   */
  wantDraft(ask: { workspaceId: string; itemId: string; sourceAccountId: string; replacing?: string; childOf?: string; replaceFollowed?: boolean; madeForIt?: boolean } & DraftClick): Promise<DraftWantedAnswer>;
  recordDraft(record: { workspaceId: string; itemId: string; sourceAccountId: string; draft: DraftMade; claudeDigest?: string | null } & DraftClick): Promise<null>;
  dropDraft(drop: { workspaceId: string; itemId: string; sourceAccountId: string; replyIn: string | null } & DraftClick): Promise<null>;
  /** What the Worker needs to list one connection's recent sent mail (issue 1710). */
  listingAsk(workspaceId: string, sourceAccountId: string): Promise<ListingAsk>;
  /** Every connection of one connector in the account, oldest first, with what each was granted: the ones a pasted link may be read with ("Read pasted Teams links", issue 1755). */
  connectionsOfConnector(connectorId: string): Promise<{ id: string; workspaceId: string; granted: string[] | null }[]>;
  /** A sent email picked: the Item that follows its conversation, Waiting for reply (issue 1710). */
  followSentEmail(pick: SentPick): Promise<{ itemId: string; made: boolean }>;
  /** What *Settings › Reading digest* draws for one Workspace (issue 2445). */
  digestPage(workspaceId: string, connectors: ConnectorFacts): Promise<Omit<DigestPage, 'canRead'>>;
  /** Starts a look through each mailbox of the Workspace that is not being looked through (issue 2445). */
  startDigestLooks(workspaceId: string, connectors: ConnectorFacts): Promise<LookStarted[]>;
  /** What one step of a look asks of its connection, or null where the step is not the one to take (issue 2445). */
  digestLookAsk(workspaceId: string, sourceAccountId: string, lookId: string, page: string | null): Promise<({ from: string; until: string } & ListingAsk) | null>;
  /** Writes what one step found and moves the look on (issue 2445). */
  recordDigestLookStep(workspaceId: string, sourceAccountId: string, lookId: string, page: string | null, step: LookStep): Promise<{ next: string | null }>;
  /** Ends a look that failed, keeping why (issue 2445). */
  recordDigestLookFailure(workspaceId: string, sourceAccountId: string, lookId: string, why: string): Promise<null>;
  /** Starts a Workspace's digest now, as the timer does (issue 2446). */
  startDigestRun(workspaceId: string, reason: 'morning' | 'by-hand'): Promise<DigestStart>;
  /** The Workspaces of the account whose digest is on, by name (issue 2446). */
  digestsOn(): Promise<{ workspaceId: string; name: string }[]>;
  /** A look ended: what the run waiting on it queues next (issue 2446). */
  afterDigestLook(workspaceId: string): Promise<DigestMessage[]>;
  /** A try to add a place, counted before the site is asked (issue 2452). */
  tryDigestPlace(workspaceId: string): Promise<null>;
  /** Adds the place the Worker found, or finds the one it is (issue 2452). */
  addDigestPlace(workspaceId: string, found: PlaceToAdd): Promise<DigestPlace>;
  /** A press of *Suggest places*, counted before Claude is asked; answers the places already on the list (issue 2453). */
  trySuggestingDigestPlaces(workspaceId: string): Promise<{ name: string; address: string }[]>;
  /** The address of a picked web story's article to summarise, or null where its Item is no longer as the digest left it (issue 2453). */
  digestSummaryAsk(workspaceId: string, storyId: string): Promise<{ address: string } | null>;
  /** Writes a picked web story's summary as its Item's description, only while the Item is as the digest left it (issue 2453). */
  recordDigestSummary(workspaceId: string, storyId: string, summary: string): Promise<boolean>;
  /** The places this run is still to read (issue 2452). */
  digestPlacesAsk(workspaceId: string, runId: string): Promise<PlaceToRead[] | null>;
  /** Writes what one place gave (issue 2452). */
  recordDigestPlace(workspaceId: string, runId: string, placeId: string, result: { ok: true; posts: PostToStore[] } | { ok: false; why: string }): Promise<null>;
  /** The run's places are read: queues the choice where the mail is split too (issue 2452). */
  finishDigestPlaces(workspaceId: string, runId: string): Promise<DigestMessage[]>;
  /** The email to split, with what opens its connection, or `skip`, or null where this delivery is not the one to take (issue 2446). */
  digestSplitAsk(workspaceId: string, runId: string, editionId: string): Promise<{ ask: SplitAsk; connection: ListingAsk } | 'skip' | null>;
  /** Stores an email's stories; returns the choice where this was the last split (issue 2446). */
  recordDigestSplit(workspaceId: string, runId: string, editionId: string, stories: StoryToStore[]): Promise<DigestMessage[]>;
  /** Gives an email up for the day (issue 2446). */
  giveUpDigestEdition(workspaceId: string, runId: string, editionId: string, counts: boolean): Promise<DigestMessage[]>;
  /** Ends a run the Worker cannot go on with, in words for a person (issue 2446). */
  failDigestRun(workspaceId: string, runId: string, why: string): Promise<null>;
  /** What the choice is shown, or null where this delivery is not the one to take (issue 2446). */
  digestChoiceAsk(workspaceId: string, runId: string): Promise<ChoiceAsk | null>;
  /** Stores the choice, makes its Items and ends the run (issue 2446). */
  recordDigestChoice(workspaceId: string, runId: string, settled: StorySettledToStore[], items: ItemToMake[]): Promise<DigestMessage[]>;
  /** The emails of one connection due to be marked as read, with what opens it (issue 2446). */
  digestMarkAsk(workspaceId: string, sourceAccountId: string): Promise<{ ask: MarkAsk; connection: ListingAsk } | null>;
  /** Notes what the mailbox did with each email; whether another marking is to follow (issue 2446). */
  recordDigestMarked(workspaceId: string, sourceAccountId: string, outcomes: Record<string, 'done' | 'later' | 'refused'>): Promise<boolean>;
  resealCredential(
    sourceAccountId: string,
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Promise<'saved' | 'not saved'>;
}

/**
 * The store's half of one run of a pulled connection's check (issue 891):
 * every call names the run, and one that no longer holds its connection -
 * disconnected, or taken over after its lease ran out - files and saves
 * nothing.
 */
export interface PulledRun {
  state(): Promise<unknown>;
  saveState(state: unknown): Promise<'saved' | 'not this run'>;
  sealedCredential(): Promise<{ sealedCredential: string; credentialNonce: string } | null>;
  reseal(
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Promise<'saved' | 'not saved'>;
  fileItem(
    item: SourceItem & { sourceId: string },
    ids: { itemId: string; commandId: string; followCommandId?: string },
    forms: NameForms,
  ): Promise<{ answer: EmittedItem | 'disconnected'; named: NamedOn | null }>;
  /** Which of a connector's names name a Panel of the connection's Workspace (issue 2209); `disconnected` where the run no longer holds it. */
  namesNamingAPanel(names: readonly string[], forms: NameForms): Promise<string[] | 'disconnected'>;
  /** The conversations the connection's open Items follow, whose turns its connector reads (issue 1705). */
  followedConversations(): Promise<string[]>;
  /** Records a turn in a followed conversation under the caller's derived id, which sets the Item's status (issue 1705). */
  recordTurn(turn: ConversationTurn, commandId: string): Promise<'recorded' | 'not followed' | 'disconnected'>;
  /** The drafts Email… made that the connection's open Items still wait on (issue 1708). */
  draftsWaiting(): Promise<DraftWaiting[]>;
  /**
   * A draft found gone unsent, under the caller's derived id: the Item's status put back (issue 1708), or an Item made
   * for the draft dismissed.
   */
  draftGone(
    draft: { conversationId: string; draftId: string },
    commandId: string,
  ): Promise<{ answer: 'dropped' | 'not waited on' | 'disconnected' }>;
  /** Records an Item's names as the source reported them, filing it by the new ones (issue 1146), and answers what each name did (issue 1197). */
  reportNames(report: NamesReport, forms: NameForms): Promise<{ answer: 'recorded' | 'unknown' | 'disconnected'; named: NamedOn | null }>;
  /** Applies the day the source gives an Item as due, only while its date is still the connection's (issue 1759). */
  reportDueDay(report: DueDayReport): Promise<'recorded' | 'unchanged' | 'unknown' | 'disconnected'>;
  applySourceChange(change: SourceStateChange): Promise<{ changed: string } | 'unchanged' | 'disconnected'>;
  /** Closes the Items the connection filed under the listing's choice that it did not see, answering their ids (issues 938, 1141). */
  closeItemsNotListed(listing: CompleteListing): Promise<string[] | 'disconnected'>;
  /** Every open state a person set that the source has not confirmed (issue 893). */
  openStatesWaiting(): Promise<OpenStateWanted[]>;
  /**
   * Clears the ones the source confirmed or the connector gave up on, each only where still what was handed over,
   * answering the Item of each cleared (issues 893, 1141); a reopen given up on stops the Item following its conversation.
   */
  confirmOpenStates(
    confirmed: readonly OpenStateWanted[],
    gaveUp?: readonly OpenStateWanted[],
  ): Promise<{ cleared: { sourceId: string; itemId: string }[] } | 'not this run'>;
  /**
   * `moreToDo` asks for the next check soon, and is ignored where the run failed (issue 957).
   * `did` is what the run did, which its line of the history keeps (issue 1141).
   * `status` is the HTTP status the source answered a failure with, kept beside its message (issue 1142).
   */
  end(failing: string | null, moreToDo?: boolean, did?: CheckDid, status?: number): Promise<null>;
}

/**
 * Resolves an account to its store: check the register, then address the store
 * by name.
 *
 * **The name comes from whoever is signed in** (`src/auth/gate.ts`), which is
 * what the constant that used to stand here promised would be the only line to
 * change when signing in landed - and it was. Nothing below moved: this already
 * took the account's name as an argument, looked it up in the register and
 * addressed the store by it.
 *
 * There is deliberately no "the store is not configured" failure here.
 * Addressing a store by account name cannot fail - one binding names the whole
 * namespace and every account is a name inside it - so being absent from the
 * register is the only way to miss, which is one failure mode fewer than a
 * database per account would have had.
 */
export async function openAccount(env: Env, accountName: string): Promise<Account> {
  if (!(await accountIsRegistered(env, accountName))) {
    throw new AccountNotInRegisterError(accountName);
  }
  const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountName));

  return {
    workspaces: async () => unwrap(await store.workspaces(accountName)),
    snapshot: async (workspaceId) => unwrap(await store.snapshot(accountName, workspaceId)),
    finishedItems: async (workspaceId) => unwrap(await store.finishedItems(accountName, workspaceId)),
    closedItems: async (workspaceId, panelId, endingId, after) =>
      unwrap(await store.closedItems(accountName, workspaceId, panelId, endingId, after)),
    mostUsedPanels: async () => unwrap(await store.mostUsedPanels(accountName)),
    panelCatalogue: async () => unwrap(await store.panelCatalogue(accountName)),
    panelCatalogueWithStages: async () => unwrap(await store.panelCatalogueWithStages(accountName)),
    structure: async (scope) => unwrap(await store.structure(accountName, scope)),
    whiteboard: async (panelId) => unwrap(await store.whiteboard(accountName, panelId)),
    panelReadInputs: async (panelId) => unwrap(await store.panelReadInputs(accountName, panelId)),
    item: async (itemId) => unwrap(await store.item(accountName, itemId)),
    mergedInto: async (itemId) => unwrap(await store.mergedInto(accountName, itemId)),
    attachmentForDownload: async (attachmentId) =>
      unwrap(await store.attachmentForDownload(accountName, attachmentId)),
    attachmentExists: async (attachmentId) =>
      unwrap(await store.attachmentExists(accountName, attachmentId)),
    attachmentsOfItem: async (itemId) => unwrap(await store.attachmentsOfItem(accountName, itemId)),
    panelsThatTakeItems: async (workspaceId) =>
      unwrap(await store.panelsThatTakeItems(accountName, workspaceId)),
    placeTree: async (workspaceId) => unwrap(await store.placeTree(accountName, workspaceId)),
    filingContext: async (noteId, workspaceId, model, asOf) => unwrap(await store.filingContext(accountName, noteId, workspaceId, model, asOf)),
    firstFilings: async (count) => unwrap(await store.firstFilings(accountName, count)),
    noteToReplay: async (itemId) => unwrap(await store.noteToReplay(accountName, itemId)),
    routingContext: async (workspaceId, excludeItemId) =>
      unwrap(await store.routingContext(accountName, workspaceId, excludeItemId)),
    textLearningContext: async () => unwrap(await store.textLearningContext(accountName)),
    recentCapturedTimeZones: async () => unwrap(await store.recentCapturedTimeZones(accountName)),
    replyDays: async () => unwrap(await store.replyDays(accountName)),
    itemIsFiled: async (itemId) => unwrap(await store.itemIsFiled(accountName, itemId)),
    givenDueDateOf: async (itemId) => unwrap(await store.givenDueDateOf(accountName, itemId)),
    storySources: async (itemId, limit) => unwrap(await store.storySources(accountName, itemId, limit)),
    splitSources: async (itemId) => unwrap(await store.splitSources(accountName, itemId)),
    unfiledItemsInWorkspace: async (workspaceId) =>
      unwrap(await store.unfiledItemsInWorkspace(accountName, workspaceId)),
    meaningsForRefresh: async (workspaceId, since, candidateIds, model) =>
      unwrap(await store.meaningsForRefresh(accountName, workspaceId, since, candidateIds, model)),
    claudeStartsFor: async (itemId) => unwrap(await store.claudeStartsFor(accountName, itemId)),
    startExamplesFor: async (itemId, startIds) => unwrap(await store.startExamplesFor(accountName, itemId, startIds)),
    askedOfRun: async (runId) => unwrap(await store.askedOfRun(accountName, runId)),
    knownAskLabels: async () => unwrap(await store.knownAskLabels(accountName)),
    recordAskLabel: async (runId, label) => unwrap(await store.recordAskLabel(accountName, runId, label)),
    recordRefreshRan: async (refresh, at) => unwrap(await store.recordRefreshRan(accountName, refresh, at)),
    lastRefreshRan: async (refresh) => unwrap(await store.lastRefreshRan(accountName, refresh)),
    recordRefreshAsk: async (refresh, ask) => unwrap(await store.recordRefreshAsk(accountName, refresh, ask)),
    latestRefreshAsk: async (refresh) => unwrap(await store.latestRefreshAsk(accountName, refresh)),
    queueRewriteAttempt: async (attempt) => unwrap(await store.queueRewriteAttempt(accountName, attempt)),
    recordRewriteOutcome: async (attemptId, outcome) =>
      unwrap(await store.recordRewriteOutcome(accountName, attemptId, outcome)),
    rewriteHistoryForItem: async (itemId) => unwrap(await store.rewriteHistoryForItem(accountName, itemId)),
    rememberWhatAnItemMeans: async (itemId, model, reading) =>
      unwrap(await store.rememberWhatAnItemMeans(accountName, itemId, model, reading)),
    forgetWhatAnItemMeans: async (itemId) =>
      unwrap(await store.forgetWhatAnItemMeans(accountName, itemId)),
    itemsToRead: async (model, after, limit) =>
      unwrap(await store.itemsToRead(accountName, model, after, limit)),
    rememberWhatTheseItemsMean: async (model, readings) =>
      unwrap(await store.rememberWhatTheseItemsMean(accountName, model, readings)),
    sourceAccounts: async (workspaceId) =>
      unwrap(await store.sourceAccounts(accountName, workspaceId)),
    connectionUnder: async (workspaceId, connectorId, externalAccountKey) =>
      unwrap(await store.connectionUnder(accountName, workspaceId, connectorId, externalAccountKey)),
    sealedCredential: async (sourceAccountId) =>
      unwrap(await store.sealedCredential(accountName, sourceAccountId)),
    appCaptureArrived: async (grantId, at) => store.appCaptureArrived(grantId, at),
    appFindArrived: async (grantId, at) => store.appFindArrived(grantId, at),
    findItems: async (search) => unwrap(await store.findItems(accountName, search)),
    dashboardItems: async (ask) => unwrap(await store.dashboardItems(accountName, ask)),
    itemsInFull: async (itemIds) => unwrap(await store.itemsInFull(accountName, itemIds)),
    assistant: {
      conversation: async (before, held) => unwrap(await store.assistantConversation(accountName, before, held)),
      replyBegun: async (message) => unwrap(await store.assistantReplyBegun(accountName, message)),
      replyContinued: async (from, where) => unwrap(await store.assistantReplyContinued(accountName, from, where)),
      said: async (replyId, messages) => unwrap(await store.assistantSaid(accountName, replyId, messages)),
      replySettled: async (replyId, status, reason) => unwrap(await store.assistantReplySettled(accountName, replyId, status, reason)),
      changesSaved: async (replyId, changes) => unwrap(await store.assistantChangesSaved(accountName, replyId, changes)),
      changeSettled: async (replyId, change) => unwrap(await store.assistantChangeSettled(accountName, replyId, change)),
      cardAnswered: async (replyId, yes, kept) => unwrap(await store.assistantCardAnswered(accountName, replyId, yes, kept)),
      conversationFiles: async (conversation) => unwrap(await store.assistantConversationFiles(accountName, conversation)),
      replyKnown: async (replyId) => unwrap(await store.assistantReplyKnown(accountName, replyId)),
      conversationDeleted: async (conversation) => unwrap(await store.assistantConversationDeleted(accountName, conversation)),
      moneyLeft: async (at, needs) => store.assistantMoneyLeft(at, needs),
      spent: async (at, dollars) => store.assistantSpent(at, dollars),
    },
    transcriptionArrived: async (at) => store.transcriptionArrived(at),
    guestModelCallArrived: async (at) => store.guestModelCallArrived(at),
    guestModelCallFailed: async (at) => store.guestModelCallFailed(at),
    connectionHistory: async (workspaceId, sourceAccountId) =>
      unwrap(await store.connectionHistory(accountName, workspaceId, sourceAccountId)),
    capturePushed: async (sourceAccountId, capture) =>
      unwrap(await store.capturePushed(accountName, sourceAccountId, capture)),
    pushFailed: async (sourceAccountId, failure) => {
      unwrap(await store.pushFailed(accountName, sourceAccountId, failure));
    },
    newestChange: async () => unwrap(await store.newestChange(accountName)),
    changesSince: async (since) => unwrap(await store.changesSince(accountName, since)),
    applyChange: async (name, payload) => unwrap(await store.applyChange(accountName, name, payload)),
    applyChanges: async (changes) => unwrap(await store.applyChanges(accountName, changes)),
    applyAllOrNone: async (commands, watch) => unwrap(await store.applyAllOrNone(accountName, commands, watch)),
    beginPulledRun: async (sourceAccountId) => unwrap(await store.beginPulledRun(accountName, sourceAccountId)),
    checkNow: async (workspaceId, sourceAccountId) =>
      unwrap(await store.checkPulledConnectionNow(accountName, workspaceId, sourceAccountId)),
    checkWorkspaceNow: async (workspaceId) => unwrap(await store.checkWorkspaceConnectionsNow(accountName, workspaceId)),
    pulledRun: (sourceAccountId, runId) => ({
      state: async () => unwrap(await store.pulledState(accountName, sourceAccountId, runId)),
      saveState: async (state) => unwrap(await store.savePulledState(accountName, sourceAccountId, runId, state)),
      sealedCredential: async () =>
        unwrap(await store.pulledSealedCredential(accountName, sourceAccountId, runId)),
      reseal: async (was, sealed) =>
        unwrap(await store.resealPulledCredential(accountName, sourceAccountId, runId, was, sealed)),
      fileItem: async (item, ids, forms) =>
        unwrap(await store.filePulledItem(accountName, sourceAccountId, runId, item, ids, forms)),
      reportNames: async (report, forms) =>
        unwrap(await store.reportPulledNames(accountName, sourceAccountId, runId, report, forms)),
      reportDueDay: async (report) =>
        unwrap(await store.reportPulledDueDay(accountName, sourceAccountId, runId, report)),
      namesNamingAPanel: async (names, forms) =>
        unwrap(await store.pulledNamesNamingAPanel(accountName, sourceAccountId, runId, names, forms)),
      followedConversations: async () =>
        unwrap(await store.followedPulledConversations(accountName, sourceAccountId, runId)),
      recordTurn: async (turn, commandId) =>
        unwrap(await store.recordPulledTurn(accountName, sourceAccountId, runId, turn, commandId)),
      draftsWaiting: async () => unwrap(await store.pulledDraftsWaiting(accountName, sourceAccountId, runId)),
      draftGone: async (draft, commandId) =>
        unwrap(await store.reportPulledDraftGone(accountName, sourceAccountId, runId, draft, commandId)),
      applySourceChange: async (change) =>
        unwrap(await store.applyPulledSourceChange(accountName, sourceAccountId, runId, change)),
      closeItemsNotListed: async (listing) =>
        unwrap(await store.closePulledItemsNotListed(accountName, sourceAccountId, runId, listing)),
      openStatesWaiting: async () => unwrap(await store.pulledOpenStatesWaiting(accountName, sourceAccountId, runId)),
      confirmOpenStates: async (confirmed, gaveUp = []) =>
        unwrap(await store.confirmPulledOpenStates(accountName, sourceAccountId, runId, confirmed, gaveUp)),
      end: async (failing, moreToDo, did, status) =>
        unwrap(await store.endPulledRun(accountName, sourceAccountId, runId, failing, moreToDo, did, status)),
    }),
    wantDraft: async (ask) => unwrap(await store.wantDraft(accountName, ask)),
    recordDraft: async (record) => unwrap(await store.recordDraft(accountName, record)),
    dropDraft: async (drop) => unwrap(await store.dropDraft(accountName, drop)),
    listingAsk: async (workspaceId, sourceAccountId) => unwrap(await store.listingAsk(accountName, workspaceId, sourceAccountId)),
    connectionsOfConnector: async (connectorId) => unwrap(await store.connectionsOfConnector(accountName, connectorId)),
    followSentEmail: async (pick) => unwrap(await store.followSentEmail(accountName, pick)),
    digestPage: async (workspaceId, connectors) => unwrap(await store.digestPage(accountName, workspaceId, connectors)),
    startDigestLooks: async (workspaceId, connectors) => unwrap(await store.startDigestLooks(accountName, workspaceId, connectors)),
    digestLookAsk: async (workspaceId, sourceAccountId, lookId, page) => unwrap(await store.digestLookAsk(accountName, workspaceId, sourceAccountId, lookId, page)),
    recordDigestLookStep: async (workspaceId, sourceAccountId, lookId, page, step) =>
      unwrap(await store.recordDigestLookStep(accountName, workspaceId, sourceAccountId, lookId, page, step)),
    recordDigestLookFailure: async (workspaceId, sourceAccountId, lookId, why) =>
      unwrap(await store.recordDigestLookFailure(accountName, workspaceId, sourceAccountId, lookId, why)),
    startDigestRun: async (workspaceId, reason) => unwrap(await store.startDigestRun(accountName, workspaceId, reason)),
    digestsOn: async () => unwrap(await store.digestsOn(accountName)),
    afterDigestLook: async (workspaceId) => unwrap(await store.afterDigestLook(accountName, workspaceId)),
    tryDigestPlace: async (workspaceId) => unwrap(await store.tryDigestPlace(accountName, workspaceId)),
    addDigestPlace: async (workspaceId, found) => unwrap(await store.addDigestPlace(accountName, workspaceId, found)),
    trySuggestingDigestPlaces: async (workspaceId) => unwrap(await store.trySuggestingDigestPlaces(accountName, workspaceId)),
    digestSummaryAsk: async (workspaceId, storyId) => unwrap(await store.digestSummaryAsk(accountName, workspaceId, storyId)),
    recordDigestSummary: async (workspaceId, storyId, summary) => unwrap(await store.recordDigestSummary(accountName, workspaceId, storyId, summary)),
    digestPlacesAsk: async (workspaceId, runId) => unwrap(await store.digestPlacesAsk(accountName, workspaceId, runId)),
    recordDigestPlace: async (workspaceId, runId, placeId, result) => unwrap(await store.recordDigestPlace(accountName, workspaceId, runId, placeId, result)),
    finishDigestPlaces: async (workspaceId, runId) => unwrap(await store.finishDigestPlaces(accountName, workspaceId, runId)),
    digestSplitAsk: async (workspaceId, runId, editionId) => unwrap(await store.digestSplitAsk(accountName, workspaceId, runId, editionId)),
    recordDigestSplit: async (workspaceId, runId, editionId, stories) => unwrap(await store.recordDigestSplit(accountName, workspaceId, runId, editionId, stories)),
    giveUpDigestEdition: async (workspaceId, runId, editionId, counts) => unwrap(await store.giveUpDigestEdition(accountName, workspaceId, runId, editionId, counts)),
    failDigestRun: async (workspaceId, runId, why) => unwrap(await store.failDigestRun(accountName, workspaceId, runId, why)),
    digestChoiceAsk: async (workspaceId, runId) => unwrap(await store.digestChoiceAsk(accountName, workspaceId, runId)),
    recordDigestChoice: async (workspaceId, runId, settled, items) => unwrap(await store.recordDigestChoice(accountName, workspaceId, runId, settled, items)),
    digestMarkAsk: async (workspaceId, sourceAccountId) => unwrap(await store.digestMarkAsk(accountName, workspaceId, sourceAccountId)),
    recordDigestMarked: async (workspaceId, sourceAccountId, outcomes) => unwrap(await store.recordDigestMarked(accountName, workspaceId, sourceAccountId, outcomes)),
    resealCredential: async (sourceAccountId, was, sealed) =>
      unwrap(await store.resealCredential(accountName, sourceAccountId, was, sealed)),
  };
}

/** A store held a row belonging to another account, so nothing was backed up. */
export class RowsFromAnotherAccountError extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'RowsFromAnotherAccountError';
  }
}

/**
 * One account's store as it stands, for a backup.
 *
 * Separate from `openAccount` rather than a sixth method on `Account`, for the
 * two reasons that make a backup different from use: it must not bring the
 * account up to date (`backup.ts`), and it names the account it wants instead
 * of taking whoever is signed in - there being nobody signed in when an
 * operator takes a backup.
 *
 * The register is still what says an account is real, exactly as it does for
 * `openAccount`: a store is addressed by name and `idFromName` hands back an
 * empty one for a name nobody ever created, so without this a typo would back
 * up an account that does not exist and report nothing wrong.
 */
export async function backUpAccount(env: Env, accountName: string): Promise<AccountBackup> {
  if (!(await accountIsRegistered(env, accountName))) {
    throw new AccountNotInRegisterError(accountName);
  }
  const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountName));
  const { backup, foreign } = await store.exportAsItStands(accountName);
  if (foreign.length > 0) {
    throw new RowsFromAnotherAccountError(describeForeignRows(foreign, accountName));
  }
  return backup;
}

/**
 * How many live workspaces somebody's account holds, and whether it holds
 * anything at all, for the question asked before they are deleted - or null
 * for somebody the register does not hold. Counted as the store stands
 * (`rpc.ts`), so looking opens nothing.
 */
export async function accountHoldings(
  env: Env,
  userId: string,
): Promise<{ workspaces: number; empty: boolean } | null> {
  const accountId = await accountOwnedBy(env, userId);
  if (!accountId) return null;
  return env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId)).holdings(accountId);
}

/** Somebody was deleted, or was not and this is why - `because` as a change's (`register.ts`). */
export type Deleted =
  | { deleted: true }
  | { deleted: false; refused: string; because: 'nobody' | 'a rule' };

/**
 * Deletes somebody, and destroys the account they owned ("Delete a user, and
 * the account they owned with them", issue 234) - the one operation in the
 * product that empties an account, and one only a backup taken beforehand can
 * undo.
 *
 * **The order is the answer to stopping halfway**: sign-ins, then the reply the
 * assistant may be writing, then the account's files, then its data, then the
 * register.
 *
 * | Stopped | What is left |
 * |---|---|
 * | before the sign-ins end | nothing has happened |
 * | after the sign-ins, before the files | they are signed out of an account that is still whole |
 * | after the files, before the data | the same, but its Items and the assistant's conversation name files that are gone, and deleting again finishes it |
 * | after the data, before the register | they can sign in, to an empty account - visible, and finished by deleting again |
 *
 * The other order leaves an account nobody can see, holding data, under a name
 * `addUser` derives again - handing one person's work to the next person of
 * that name, which is the failure this exists to prevent.
 *
 * **Run a second time, it answers that there is nobody** and touches nothing:
 * the register no longer holds them. An account nobody ever opened holds no
 * data, and destroying it is a change with no effect rather than a failure.
 *
 * **Two windows are left open knowingly**, as `changeUser` leaves its own,
 * because no request can be timed to prove a lock on either: two admins
 * deleting each other in the same instant both pass the refusals and leave no
 * admin at all; and anything already holding the account when this starts - a
 * request past the gate before their sign-ins end, or a background job midway
 * through a model call, like the nightly summary - can reach the store after
 * it is destroyed, rebuilding it with whatever it writes, which the next
 * person given this account would inherit. Closing that means a store refusing
 * to rebuild itself for an account the register no longer holds.
 */
export async function deleteUser(env: Env, userId: string, askedBy: string): Promise<Deleted> {
  const who = await whoCanBeDeleted(env, userId, askedBy);
  if (!who.deletable) return { deleted: false, refused: who.refused, because: who.because };

  await endSignInsOf(env, userId);
  // Before the data: a reply still being written would save its next message and so begin the store again.
  await env.REPLY_RUNNER?.get(env.REPLY_RUNNER.idFromName(who.accountId)).stop();
  // Before the register, so a deletion that stops here can be run again. A file put by a request already past the sign-in check can come after.
  await deleteAllFiles(env, who.accountId);
  await env.ACCOUNT.get(env.ACCOUNT.idFromName(who.accountId)).destroy();
  await removeFromRegister(env, { userId, accountId: who.accountId });
  return { deleted: true };
}

/**
 * Puts one account's store back from a backup.
 *
 * **The register is deliberately not consulted**, which is the one place this
 * differs from `backUpAccount` beside it. An account's store is restored
 * *before* its register row is written, so that a user never exists pointing at
 * data that has not arrived - which means at this moment the account is
 * routinely not in the register yet, and requiring it would make restoring into
 * an empty environment impossible.
 *
 * **What stands in for that check is the route, not this function.** A backup
 * carries the name it was taken from, and `http/app.ts` refuses one whose name
 * is not the account it is going into. That is what stops a file reaching the
 * wrong store; the rows' own `tenant_id` (`foreignRows`) is a second lock
 * behind it and not a substitute, because it can only disagree with rows that
 * exist - a backup of an account nobody has opened has none, and used to pass
 * straight through into whichever store was named.
 */
export async function restoreAccount(
  env: Env,
  accountName: string,
  backup: AccountBackup,
  force: boolean,
): Promise<RestoreReport> {
  const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountName));
  return unwrap(await store.restoreFrom(accountName, backup, force));
}

/**
 * Puts the guest account back to its demonstration - the one reset both the
 * operator's route and the nightly run call ("Reset the guest account to its
 * seeded state", issue 356).
 *
 * **Takes no account, so no caller can point it at one.** The guest's store is
 * the only one this addresses, and two locks stand in front of wiping it: the
 * register has to say the guest's id is the guest's rather than somebody's
 * added under that name (`whoHoldsTheGuestAccount`), and the store has to hold
 * nothing but the guest's rows (`resetGuest`, store.ts). Either failing is a
 * conflict, and nothing is dropped.
 *
 * **An environment with no guest account resets nothing and creates nothing.**
 * Addressing a store by name makes one, so without the register check the
 * nightly run would build a demonstration in staging - where guest sign-in is
 * refused (`GUEST_SIGN_IN`) - for nobody to open.
 */
export async function resetGuestAccount(env: Env): Promise<'reset' | 'no guest account'> {
  const holder = await whoHoldsTheGuestAccount(env);
  if (holder === 'nobody') return 'no guest account';
  if (holder === 'somebody real') {
    throw new ConflictInAccountError(
      `${GUEST_ACCOUNT_NAME} belongs to somebody added under the name Guest rather than to the guest, so nothing was reset`,
    );
  }
  const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(GUEST_ACCOUNT_NAME));
  unwrap(await store.resetGuest());
  return 'reset';
}

/**
 * Re-arms the alarm of every account holding a pulled connection whose alarm
 * is not armed ("Check a pulled connector on its cadence through the generic
 * host", issue 891) - the nightly guard against an alarm that was lost, which
 * would otherwise stop the checks without a word. Answers
 * how many it armed; one account failing is logged and costs only itself.
 */
export async function keepEveryAccountsAlarmArmed(env: Env): Promise<number> {
  let armed = 0;
  for (const accountName of await registeredAccountNames(env)) {
    try {
      const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountName));
      if (unwrap(await store.keepTheAlarmArmed(accountName)) === 'armed') armed += 1;
    } catch (error) {
      notLookedAt(accountName, 'alarm', error);
    }
  }
  return armed;
}

/**
 * Deletes every account's connection history older than 30 days ("Keep a
 * connection's history 30 days, and fold a quiet past day into one line",
 * issue 1145), reaching each account the way `keepEveryAccountsAlarmArmed` does.
 * Answers how many lines went; one account failing is logged and costs only
 * itself, keeping its lines until a later night works.
 */
export async function pruneEveryAccountsHistory(env: Env): Promise<number> {
  let pruned = 0;
  for (const accountName of await registeredAccountNames(env)) {
    try {
      const store = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountName));
      pruned += unwrap(await store.pruneConnectionHistory(accountName));
    } catch (error) {
      notLookedAt(accountName, 'connection history', error);
    }
  }
  return pruned;
}

function notLookedAt(accountName: string, what: string, error: unknown): void {
  console.error(
    JSON.stringify({
      level: 'error',
      message: `account ${accountName}'s ${what} was not looked at tonight`,
      cause: error instanceof Error ? error.message : String(error),
    }),
  );
}

/** Turns the store's answer back into a value or the error that belongs to it. */
function unwrap<T>(answer: Answer<T>): T {
  switch (answer.status) {
    case 'ok':
      return answer.value;
    case 'missing':
      throw new NotFoundInAccountError(answer.what);
    case 'conflict':
      throw new ConflictInAccountError(answer.what);
    case 'refused':
      throw new RefusedByAccountError(answer.what);
    case 'not-up-to-date':
      throw new AccountNotUpToDateError(answer.failure);
    case 'allowance-spent':
      throw new AllowanceSpentError();
  }
}

/**
 * Opens an account the register has just made, and says whether it opened -
 * for adding somebody, and for somebody's first sign-in making them one.
 *
 * **Opened straight away**, so a change that will not apply is met by whoever
 * made the account rather than by its owner's first request.
 *
 * **Never throws.** After the register and never before it: a store opened for
 * an account nobody owns is an object nothing can reach, while a person whose
 * account is not ready simply has it made on their first request. So what a
 * failure here costs is a log line, not the answer.
 */
export async function accountOpened(env: Env, accountId: string, who: string): Promise<boolean> {
  try {
    await (await openAccount(env, accountId)).workspaces();
    return true;
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `${who} but their account would not open`,
        cause: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}

/**
 * Puts one file's bytes into the attachments bucket under the Item's key and
 * answers the size R2 says it stored, which is what `add_attachment` records
 * ("MCP changes and deletes: add and remove files in create_item and
 * update_item", issue 1813). Called by the MCP endpoint before its store call,
 * as the upload route puts its stream before its own: a store call refused
 * afterwards leaves the object orphaned, the cost the upload route accepts.
 */
export async function putAttachment(
  env: Env,
  where: { accountName: string; itemId: string; attachmentId: string },
  bytes: Uint8Array,
  contentType: string,
): Promise<number> {
  const object = await env.ATTACHMENTS.put(attachmentR2Key(where.accountName, where.itemId, where.attachmentId), bytes, {
    httpMetadata: { contentType },
  });
  return object.size;
}

/**
 * An attachment's bytes, or null where R2 no longer holds them or they are over `mostBytes`, which the object's own size says
 * before any byte is read ("Capture: a captured chat screenshot is never seen by the reading", issue 2149). What the reading
 * of an image goes through, so the jobs never reach the bucket themselves.
 */
export async function readAttachmentBytes(env: Env, attachment: Pick<AttachmentForDownload, 'r2Key'>, mostBytes: number): Promise<Uint8Array | null> {
  const object = await env.ATTACHMENTS.get(attachment.r2Key);
  if (object === null || object.size > mostBytes) return null;
  return new Uint8Array(await object.arrayBuffer());
}

/**
 * An attachment's bytes as a response, or null where R2 no longer holds them
 * - what the signed-in download and an agent's link both answer with.
 */
export async function serveAttachment(env: Env, attachment: AttachmentForDownload): Promise<Response | null> {
  const object = await env.ATTACHMENTS.get(attachment.r2Key);
  return object && servedFile(object, attachment);
}

/**
 * Puts one file of a message to the assistant into the attachments bucket, under
 * the conversation's name for it and never an Item's ("Assistant: a photo of a
 * whiteboard or a PDF has to be typed over before it can become Items: let the
 * chat take pictures and PDFs", issue 2411). Its type and name go with it, which
 * is all serving it back needs. Put before the message is saved: a message then
 * refused leaves it behind unseen, the cost the upload of an Item's file accepts.
 */
export async function putConversationFile(env: Env, where: { accountName: string; replyId: string; n: number }, bytes: Uint8Array, file: { name: string; type: string }): Promise<void> {
  await env.ATTACHMENTS.put(conversationFileKey(where.accountName, where.replyId, where.n), bytes, {
    httpMetadata: { contentType: file.type },
    customMetadata: { name: file.name },
  });
}

/** A file of a message to the assistant, as bytes for Claude, or null where it is no longer kept or is over `mostBytes`. */
export function readConversationFile(env: Env, where: { accountName: string; replyId: string; n: number }, mostBytes: number): Promise<Uint8Array | null> {
  return readAttachmentBytes(env, { r2Key: conversationFileKey(where.accountName, where.replyId, where.n) }, mostBytes);
}

/** A file of a message to the assistant as the chat shows it, or null where this account keeps none by that name. Only a kind the assistant takes is served. */
export async function serveConversationFile(env: Env, where: { accountName: string; replyId: string; n: number }): Promise<Response | null> {
  const object = await env.ATTACHMENTS.get(conversationFileKey(where.accountName, where.replyId, where.n));
  const contentType = object?.httpMetadata?.contentType ?? '';
  if (!object || !(ASSISTANT_FILE_TYPES as readonly string[]).includes(contentType)) return null;
  return servedFile(object, { filename: object.customMetadata?.name ?? 'file', contentType });
}

/** Deletes files of the assistant's conversation by reply and count, as many at once as the bucket takes. Deleting one already gone does nothing. */
export async function deleteConversationFiles(env: Env, accountName: string, files: readonly { replyId: string; files: number }[]): Promise<void> {
  const keys = files.flatMap(({ replyId, files: count }) => Array.from({ length: count }, (_, n) => conversationFileKey(accountName, replyId, n)));
  for (const batch of inGroupsOf(keys, 1000)) await env.ATTACHMENTS.delete(batch);
}

/**
 * Deletes every file kept for an account, its Items' and the assistant's ("Deleting a user leaves the files attached to their
 * Items in storage", issue 2438). Found by name and not from the rows, since an upload that was refused leaves a file no row names.
 */
export async function deleteAllFiles(env: Env, accountName: string): Promise<void> {
  for (;;) {
    const listed = await env.ATTACHMENTS.list({ prefix: accountFilesPrefix(accountName), limit: 1000 });
    if (listed.objects.length === 0) return;
    await env.ATTACHMENTS.delete(listed.objects.map((object) => object.key));
    if (!listed.truncated) return;
  }
}

/** A stored file as a response, served as the type it was stored as and never sniffed. */
function servedFile(object: NonNullable<Awaited<ReturnType<Env['ATTACHMENTS']['get']>>>, attachment: Pick<AttachmentForDownload, 'filename' | 'contentType'>): Response {
  // The same DOM-lib-vs-workers-types conflict the upload route's own
  // comment explains - `unknown` bridges this one cleanly, unlike the
  // upload route's `.put()` call, whose own parameter type needed `any`
  // instead: the two sides of that conflict don't fail identically.
  return new Response(object.body as unknown as ReadableStream, {
    status: 200,
    headers: {
      // The stored, allowlisted type - never a passthrough of whatever the
      // upload claimed (issue 441's own download test case), even though
      // `add_attachment`'s own write already made the two agree.
      // A text file is served as plain text whatever it was stored as: a browser
      // downloads `text/markdown` rather than showing it ("Attachments refuse
      // Markdown and plain text files", issue 1659). Never sniffed.
      'Content-Type': attachment.contentType.startsWith('text/') ? 'text/plain; charset=utf-8' : attachment.contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
    },
  });
}
