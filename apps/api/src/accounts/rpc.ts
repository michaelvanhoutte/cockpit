import type { Rpc } from '@cloudflare/workers-types';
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
import type { AccountSnapshot, AllOrNoneApplied, AllOrNoneCommand, Answer, ChangeToRun, ChangesApplied, CommandToRun } from './answer.js';
import type { AccountBackup, ForeignRow } from './backup.js';
import type { AskedOfRun, FilingContext, FirstFiling, NoteToReplay, SplitSources, StartExample, StorySources, UnfiledCandidate } from './repo.js';
import type { AttachmentForDownload } from '../domain/attachments.js';
import type { NamedOn } from '../domain/connection-history.js';
import type { NameForms } from '../domain/filing-by-name.js';
import type { DecisionHistoryEntry } from '../domain/decision-history.js';
import type { AssistantFailure, AssistantKeptItem, AssistantReplyStatus, AssistantWhere } from '@cockpit/shared/assistant';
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
import type { CheckedNow, PulledRunBegun } from './pulled.js';
import type { DraftClick, DraftWantedAnswer } from './drafts.js';
import type { ListingAsk, SentPick } from './sent.js';
import type { ConnectorFacts, FoundNewsletterEmail, LookStarted, LookStep } from './digest.js';
import type { ChoiceAsk, DigestMessage, DigestStart, ItemToMake, MarkAsk, SplitAsk, StorySettledToStore, StoryToStore } from './digest-run.js';
import type { DigestPage, DigestPlace } from '@cockpit/shared/digest';
import type { PlaceToAdd } from './digest-places.js';
import type { PlaceToRead, PostToStore } from './digest-places-run.js';
import type { CheckDid } from '../domain/connection-history.js';
import type { ReadableWorkspaceWithStages, StructureRead } from '../domain/structure-read.js';
import type { WhiteboardRead } from '../domain/whiteboard-read.js';

/**
 * What one account's store answers to, as the Worker sees it across the
 * binding.
 *
 * Written out here rather than inferred from the class, for one reason that is
 * not about taste: `store.ts` imports `DurableObject` from `cloudflare:workers`,
 * a module that only exists inside the Workers runtime's own type definitions.
 * `apps/web` compiles this package's source to infer the API contract, and it
 * cannot resolve that module - so the type the binding is declared with has to
 * be reachable without it. `AccountStore implements AccountStoreRpc` is what
 * keeps the two honest.
 *
 * Every method takes the account's name. Redundant, since the object *is* the
 * account - and that is the point: it is what every query filters on, so a
 * request that reached the wrong store matches no row instead of answering with
 * somebody else's data.
 *
 * The return types allow the value or a promise for it, because the object's
 * own SQLite is synchronous while the caller always awaits across the binding.
 */
export interface AccountStoreRpc extends Rpc.DurableObjectBranded {
  workspaces(accountName: string): Awaitable<Answer<Workspace[]>>;
  snapshot(accountName: string, workspaceId: string): Awaitable<Answer<AccountSnapshot>>;
  /** One Workspace's finished Items with their filings and files, `missing` for no such Workspace ("Fetch a Workspace's finished Items the first time All items opens", issue 1434). */
  finishedItems(accountName: string, workspaceId: string): Awaitable<Answer<FinishedItems>>;
  /** One page of what a Panel has closed with one ending, `missing` for no such Workspace or Panel in it ("Endings: the board's Done column forgets closings after a day", issue 1958). */
  closedItems(
    accountName: string,
    workspaceId: string,
    panelId: string,
    endingId: string | null,
    after: { completedAt: string; id: string } | null,
  ): Awaitable<Answer<ClosedItems>>;
  /** The Panels Items landed on this week, with their 24-hour and 7-day counts ("Capture: offer today's and this week's most-used Panels…", issue 1743). */
  mostUsedPanels(accountName: string): Awaitable<Answer<MostUsedPanel[]>>;
  /** Every live Workspace with its Dashboards, Panels and Layouts, for the list of Panels an app allowed to read is shown (issue 1445). */
  panelCatalogue(accountName: string): Awaitable<Answer<ReadableWorkspace[]>>;
  /** The same with each Workspace's stage lists, for a change of a Panel's stages (issue 2316). */
  panelCatalogueWithStages(accountName: string): Awaitable<Answer<ReadableWorkspaceWithStages[]>>;
  /** How the account is arranged: its Workspaces and Dashboards by name, or one of them read whole (issue 2312). */
  structure(accountName: string, scope: string | null): Awaitable<Answer<StructureRead>>;
  /** One whiteboard with what it holds, `missing` for a Panel deleted, never held or not a whiteboard (issue 2298). */
  whiteboard(accountName: string, panelId: string): Awaitable<Answer<WhiteboardRead>>;
  /** What one Panel is read from, `missing` for one deleted or never held (issue 1445). */
  panelReadInputs(accountName: string, panelId: string): Awaitable<Answer<ReadableSnapshot>>;
  /**
   * One Item by its id, or null where the account holds no such Item.
   *
   * Null rather than `missing`, unlike every read above that names something:
   * the only caller is a background job holding an id from minutes ago (issue
   * 296), for which an Item that has since been dismissed and erased - or one
   * that was never in this account, which matches no row because every query
   * filters on the account - is the ordinary case and not a failure to report.
   */
  item(accountName: string, itemId: string): Awaitable<Answer<Item | null>>;
  /** The title of the Item this one was merged into, null where it was not merged away ("Brainstorming: related loose notes can't be brought together", issue 1826). */
  mergedInto(accountName: string, itemId: string): Awaitable<Answer<string | null>>;
  /**
   * One attachment by its id, with the R2 key its bytes are stored under -
   * what the download route reads ("Attach a file to an item", issue 441).
   * Null rather than `missing`, for the same reason `item` above answers
   * null: the download route answers 404 either way.
   */
  attachmentForDownload(
    accountName: string,
    attachmentId: string,
  ): Awaitable<Answer<AttachmentForDownload | null>>;
  /**
   * Whether this account already has an attachment by this id, checked by
   * the upload route before it ever writes to R2 ("Attach a file to an
   * item", issue 441) - see `store.ts`'s own comment on why.
   */
  attachmentExists(accountName: string, attachmentId: string): Awaitable<Answer<boolean>>;
  /** The files on one Item, oldest first, by id and name ("MCP changes and deletes: add and remove files in create_item and update_item", issue 1813). */
  attachmentsOfItem(accountName: string, itemId: string): Awaitable<Answer<{ id: string; filename: string }[]>>;
  /**
   * Every live Panel that takes items and is not flagged Never propose, in one
   * Workspace - what a routing proposal may choose from ("Propose where a
   * captured note belongs, without filing it there", issue 298; "Keep a Panel
   * out of proposals with Never propose", issue 848). Read by the enrichment job and by nothing
   * else: a browser already has the full snapshot, Filters included.
   */
  panelsThatTakeItems(accountName: string, workspaceId: string): Awaitable<Answer<Panel[]>>;
  /**
   * The names of the places a capture may reach - every live Workspace, or
   * the one given - with their Dashboards and Panels ("File a capture on the
   * panels you name, read from the spoken path", issue 1116). Read by the
   * enrichment job and by nothing else.
   */
  placeTree(accountName: string, workspaceId: string | null): Awaitable<Answer<PlaceTreeWorkspace[]>>;
  /**
   * What a routing proposal reads beside the note itself: the most recent 50
   * settled decisions for one workspace whose chosen panel still exists and
   * is not flagged Never propose, oldest first, and what else it has captured lately and not yet filed,
   * most recent first, `excludeItemId` left out ("Learn where notes belong
   * from where you actually file them", issue 299; "Cap the routing prompt
   * to the last 50 decisions on panels that still exist, and drop the
   * correction override", issue 450). One round trip for both, since nothing
   * ever reads one without the other - the same reasoning `snapshot` above
   * already carries several reads in one answer. Read by the enrichment job
   * and by nothing else, the same as `panelsThatTakeItems` beside it.
   */
  routingContext(
    accountName: string,
    workspaceId: string,
    excludeItemId: string,
  ): Awaitable<Answer<{ history: DecisionHistoryEntry[]; recentlyCaptured: string[] }>>;
  /**
   * What a suggestion call reads beside a waiting note ("Inbox filing
   * suggestions: a waiting note only ever gets one Panel proposed", issue
   * 2037). Read by the enrichment job and by the scoring replay, which passes `asOf`
   * to read the Items open at the moment a note was filed, and where each sat then.
   */
  filingContext(accountName: string, noteId: string, workspaceId: string, model: string, asOf?: string): Awaitable<Answer<FilingContext>>;
  /**
   * The last `count` first filings out of the Inbox, newest first, and one note
   * with where it sits now: what the scoring command replays ("Inbox filing suggestions: there is no way to tell how often the suggestion is right", issue 2107). Read
   * by the operator's scoring route and by nothing else.
   */
  firstFilings(accountName: string, count: number): Awaitable<Answer<FirstFiling[]>>;
  noteToReplay(accountName: string, itemId: string): Awaitable<Answer<NoteToReplay | null>>;
  /**
   * The distinct time zones of the account's latest captures, most recent
   * first ("Read a due date you say when you capture, on your own calendar",
   * issue 1077). Read by the enrichment job and by nothing else.
   */
  recentCapturedTimeZones(accountName: string): Awaitable<Answer<string[]>>;
  /** How many days after today ending a wait makes an Item due (issue 1952). Read by a connected app's `update_item` and by nothing else. */
  replyDays(accountName: string): Awaitable<Answer<number>>;
  /**
   * Whether the Item is on a live Panel already - what the proposal job reads so
   * a note filed at capture is not asked a Panel ("File a note on Panels from
   * Capture, skipping the Inbox", issue 1101). Read by the enrichment job and by
   * nothing else.
   */
  itemIsFiled(accountName: string, itemId: string): Awaitable<Answer<boolean>>;
  /**
   * The due date a pulled connection gave the Item, or null: what the proposal
   * job reads so a date still the connection's is open to the reading (issue
   * 1409). Read by the enrichment job and by nothing else.
   */
  givenDueDateOf(accountName: string, itemId: string): Awaitable<Answer<string | null>>;
  storySources(accountName: string, itemId: string, limit: number): Awaitable<Answer<StorySources | null>>;
  splitSources(accountName: string, itemId: string): Awaitable<Answer<SplitSources | null>>;
  /**
   * What a title or description proposal reads about how this account
   * writes ("Learn how you write from the titles you correct", issue 394). Per
   * account, not per workspace. Read by the enrichment job for the prompt,
   * the same as `routingContext` above.
   */
  textLearningContext(accountName: string): Awaitable<
    Answer<{
      promptCorrections: TextCorrectionEntry[];
      promptStood: WhatStood | null;
    }>
  >;
  /**
   * Every item in one workspace's Inbox with a captured note - what a
   * settled filing re-proposes the panel for ("Re-propose the rest of the
   * inbox the moment you file one", issue 300). Read by that job and by
   * nothing else, the same as `panelsThatTakeItems` and `routingContext`
   * above.
   */
  unfiledItemsInWorkspace(
    accountName: string,
    workspaceId: string,
  ): Awaitable<Answer<UnfiledCandidate[]>>;
  /**
   * The meaning of each candidate, and of each note filed in the Workspace
   * since `since` (`null` where `since` is) - what a filing's refresh chooses
   * which candidates to read again by ("Cut what cleaning up a captured note
   * costs", issue 887) - and the addresses each candidate holds, and those of the notes filed since, with the
   * person's own left out, which pick the candidates sharing one (issue 2170). Read by that job and by nothing else.
   */
  meaningsForRefresh(
    accountName: string,
    workspaceId: string,
    since: string | null,
    candidateIds: string[],
    model: string,
  ): Awaitable<Answer<{
    filings: (number[] | null)[] | null;
    candidates: { itemId: string; reading: number[] | null; addresses: string[] }[];
    filedAddresses: string[];
  }>>;
  /**
   * The starts the send window offers and what the Item's latest send began with
   * ("Send to Claude: a way of starting used on every send has to be typed every
   * time…", issue 2144): every live start with how many sends used it, and the
   * start that send used (null for none), null where the Item was never sent.
   */
  claudeStartsFor(accountName: string, itemId: string): Awaitable<Answer<{ starts: ClaudeStart[]; lastSend: { startId: string | null } | null }>>;
  /**
   * What Cockpit's pick reads of these starts ("Send to Claude: a saved start has to be switched on by hand on every Item…", issue 2145):
   * each one's eight latest Items by title with the Panels they are filed on, and the Panels the Item being sent is filed on.
   */
  startExamplesFor(accountName: string, itemId: string, startIds: string[]): Awaitable<Answer<{ panels: string[]; examples: Record<string, StartExample[]> }>>;
  /** One send as the offer after it reads it, or null where this account holds none by that id. */
  askedOfRun(accountName: string, runId: string): Awaitable<Answer<AskedOfRun | null>>;
  /** The labels this account already uses for what a send asked, which a new send is given one of where the ask is the same. */
  knownAskLabels(accountName: string): Awaitable<Answer<string[]>>;
  /**
   * Names what a send asked, once, and answers the latest earlier send of the same
   * ask, on another Item, that has no answer to an offer: the pair a start is
   * offered over. Null where there is none.
   */
  recordAskLabel(accountName: string, runId: string, label: string): Awaitable<Answer<AskedOfRun | null>>;
  /**
   * Records when one Workspace's refresh last ran, so the next weighs only
   * the filings made since - kept beside the asks, and only advisory.
   */
  recordRefreshRan(accountName: string, refresh: string, at: string): Awaitable<Answer<null>>;
  /** When one refresh last ran, or null where none is recorded. */
  lastRefreshRan(accountName: string, refresh: string): Awaitable<Answer<string | null>>;
  /**
   * Records an ask for one refresh as the latest, unless a later one is
   * already recorded ("Debounce the settle-triggered repropose fan-out across
   * a real time window", issue 582). `refresh` names which refresh - a
   * Workspace's panels, or the account's texts.
   */
  recordRefreshAsk(accountName: string, refresh: string, ask: RefreshAsk): Awaitable<Answer<null>>;
  /** The latest ask recorded for one refresh, or null where none ever was. */
  latestRefreshAsk(accountName: string, refresh: string): Awaitable<Answer<RefreshAsk | null>>;
  /**
   * Queues one rewrite attempt, "Pending" until `recordRewriteOutcome` below
   * settles it ("See the history of what Cockpit proposed for the Inbox's
   * items", issue 444). Written by the enrichment job (and the route that
   * fires it) and by nothing else.
   */
  queueRewriteAttempt(accountName: string, attempt: QueuedRewriteAttempt): Awaitable<Answer<null>>;
  /**
   * Settles one queued rewrite attempt by its own id - a queue retry of the
   * same attempt calls this again with the same id, updating that one row
   * rather than adding another (issue 444). Written by the enrichment job and
   * by nothing else.
   */
  recordRewriteOutcome(
    accountName: string,
    attemptId: string,
    outcome: RewriteOutcome,
  ): Awaitable<Answer<null>>;
  /**
   * Every rewrite attempt for one item, most recent first - the table opened
   * from that item's own menu (issue 444).
   */
  rewriteHistoryForItem(accountName: string, itemId: string): Awaitable<Answer<RewriteHistoryEntryRow[]>>;
  /**
   * Writes what one Item means and pairs it against every other Item of the
   * account that says the same thing ("Flag a captured note that says what
   * another one already said", issue 407). Written by the job that reads a
   * note and by nothing else.
   *
   * A plain answer rather than `missing`, for the reason `item` above answers
   * null: the caller holds an id from minutes ago, and an Item dismissed and
   * erased in the meantime is the ordinary case rather than a failure.
   */
  rememberWhatAnItemMeans(
    accountName: string,
    itemId: string,
    model: string,
    reading: number[],
  ): Awaitable<Answer<'remembered' | 'no such item'>>;
  /**
   * Forgets what an Item means, and every pair built on it - for an Item whose
   * two texts have been emptied and which now says nothing to compare.
   */
  forgetWhatAnItemMeans(accountName: string, itemId: string): Awaitable<Answer<null>>;
  /**
   * One batch of the open Items nothing has read yet, from `after` onwards -
   * what `pnpm duplicates:backfill` walks ("Give every item already there a
   * vector", issue 409). Read by the operator's route and by nothing else.
   */
  itemsToRead(
    accountName: string,
    model: string,
    after: string | null,
    limit: number,
  ): Awaitable<Answer<{ id: string; title: string; description: string | null }[]>>;
  /**
   * Writes what a batch of Items mean and works out which of this account's
   * Items say the same thing ("Give every item already there a vector", issue
   * 409). Written by the operator's route and by nothing else.
   *
   * Answers which of them were written: one gone, finished with or dismissed
   * since its reading was asked for is left out rather than refused, for the
   * reason `rememberWhatAnItemMeans` above answers plainly.
   */
  rememberWhatTheseItemsMean(
    accountName: string,
    model: string,
    readings: readonly { itemId: string; reading: number[] }[],
  ): Awaitable<Answer<{ remembered: string[] }>>;
  /**
   * The source accounts one Workspace has connected, oldest first, and never
   * the credential sealed in each ("Connect a Microsoft Teams source
   * account", issue 485). `missing` where there is no such Workspace.
   */
  sourceAccounts(accountName: string, workspaceId: string): Awaitable<Answer<SourceAccount[]>>;
  /**
   * The connection one Workspace holds to an account at a source, by the key
   * that source names it with, or null ("Save a Teams message to Cockpit",
   * issue 486) - identifiers only, and never the credential sealed in it.
   */
  connectionUnder(
    accountName: string,
    workspaceId: string,
    connectorId: string,
    externalAccountKey: string,
  ): Awaitable<Answer<{ id: string } | null>>;
  /**
   * The sealed credential of one connection, for the connector about to use it
   * (issue 486), with the key the source names the account by - what a
   * disconnect asks whether another Workspace still holds.
   */
  sealedCredential(
    accountName: string,
    sourceAccountId: string,
  ): Awaitable<Answer<{ sealedCredential: string; credentialNonce: string; externalAccountKey: string | null } | null>>;
  /** An app connected to this account calling `create_item` ("Connect Claude to Cockpit, and capture an item from it", issue 599) - admitted, or one of too many from that grant. */
  appCaptureArrived(grantId: string, at: string): Awaitable<'admitted' | 'too-many'>;
  /** An app connected to this account calling `find_items`, counted apart from capture's (issue 1242) - admitted, or one of too many from that grant in a minute or a day. */
  appFindArrived(grantId: string, at: string): Awaitable<'admitted' | 'too-many-this-minute' | 'too-many-today'>;
  /** One page of the Items a connected app's `find_items` matches, with where each is filed (issue 1242). */
  findItems(accountName: string, search: ItemSearch): Awaitable<Answer<FindAnswer>>;
  /** One page of the open Items one Dashboard shows, titles and fields only (issue 2406). */
  dashboardItems(accountName: string, ask: { dashboard: string; today: string; after: ChangeCursor | null }): Awaitable<Answer<DashboardItemsAnswer>>;
  /** Up to 20 Items whole, by id; a dismissed one, or one this account never held, is left out (issue 2406). */
  itemsInFull(accountName: string, itemIds: readonly string[]): Awaitable<Answer<FoundItem[]>>;
  /** One page of the assistant's conversation, oldest first (issue 2406). */
  assistantConversation(accountName: string, before: number | null, held: string | null): Awaitable<Answer<ConversationRead>>;
  /** A message to the assistant saved with its reply, or the reply it already has (issue 2406). */
  assistantReplyBegun(accountName: string, message: MessageSent): Awaitable<Answer<ReplyBegun>>;
  /** *Continue*: the reply that goes on from the interrupted one, or why there is none. */
  assistantReplyContinued(accountName: string, from: string, where: AssistantWhere): Awaitable<Answer<ContinueBegun>>;
  /** What was said in a running reply, saved; `gone` where its conversation was deleted meanwhile. */
  assistantSaid(accountName: string, replyId: string, messages: readonly Pick<SaidMessage, 'role' | 'content'>[]): Awaitable<Answer<'added' | 'gone'>>;
  /** A running reply ended. */
  assistantReplySettled(accountName: string, replyId: string, status: AssistantReplyStatus, reason: AssistantFailure | null): Awaitable<Answer<{ settledAt: string }>>;
  /** Changes saved before any is made; `gone` where the reply no longer runs (issue 2409). */
  assistantChangesSaved(accountName: string, replyId: string, changes: readonly ChangeAsked[]): Awaitable<Answer<'added' | 'gone'>>;
  /** A change begun, made or refused (issue 2409). */
  assistantChangeSettled(accountName: string, replyId: string, change: SavedChange): Awaitable<Answer<'settled' | 'gone'>>;
  /** Yes or No on a card (issue 2409). */
  assistantCardAnswered(accountName: string, replyId: string, yes: boolean, kept?: readonly AssistantKeptItem[]): Awaitable<Answer<CardAnswered>>;
  /** The files of the conversation of this first reply, by reply, or null where it is gone (issue 2411). */
  assistantConversationFiles(accountName: string, conversation: string): Awaitable<Answer<{ replyId: string; files: number }[] | null>>;
  /** Whether a reply of this id is saved: a message sent again, whose files are kept already. */
  assistantReplyKnown(accountName: string, replyId: string): Awaitable<Answer<boolean>>;
  /** *New conversation*: the conversation of this first reply goes whole, or nothing does. */
  assistantConversationDeleted(accountName: string, conversation: string): Awaitable<Answer<'deleted' | 'nothing'>>;
  /** Whether the account may spend more on the assistant in the UTC day `at` falls in, `needs` dollars more where given. */
  assistantMoneyLeft(at: string, needs?: number): Awaitable<boolean>;
  /** What one of the assistant's calls cost, added to the day's. */
  assistantSpent(at: string, dollars: number): Awaitable<void>;
  /** A recording sent to be transcribed ("Hold each account to 20 transcriptions a minute", issue 1043) - admitted, or one of too many from this account. */
  transcriptionArrived(at: string): Awaitable<'admitted' | 'too-many'>;
  /** The guest account about to call the model: admitted, or refused once the UTC day's calls are spent (the guest's model calls, `jobs/guest-model-calls.ts`). */
  guestModelCallArrived(at: string): Awaitable<'admitted' | 'refused'>;
  /** An admitted guest call that failed, given back to the day's count (the guest's model calls, `jobs/guest-model-calls.ts`). */
  guestModelCallFailed(at: string): Awaitable<'refunded' | 'nothing to give back'>;
  /** One connection's history, newest line first (issue 1140). */
  connectionHistory(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
  ): Awaitable<Answer<ConnectionHistory>>;
  /**
   * Deletes the account's connections' history lines older than 30 days,
   * answering how many went ("Keep a connection's history 30 days, and fold a
   * quiet past day into one line", issue 1145) - what the nightly run asks of
   * every account.
   */
  pruneConnectionHistory(accountName: string): Awaitable<Answer<number>>;
  /** A delivery a source pushed to one connection, filed with its history line in one transaction (issue 1144). */
  capturePushed(
    accountName: string,
    sourceAccountId: string,
    capture: CommandPayload<'capture_item'>,
  ): Awaitable<Answer<CommandResult>>;
  /** A delivery that failed after it was attributed to a connection, as its *Failed* line (issue 1144). */
  pushFailed(
    accountName: string,
    sourceAccountId: string,
    failure: { message: string; status: number | null },
  ): Awaitable<Answer<null>>;
  newestChange(accountName: string): Awaitable<Answer<string | undefined>>;
  changesSince(
    accountName: string,
    since: string,
  ): Awaitable<Answer<{ events: ServerEvent[]; cursor: string }>>;
  applyChange<N extends CommandName>(
    accountName: string,
    name: N,
    payload: CommandPayload<N>,
  ): Awaitable<Answer<CommandResult>>;
  /** Several commands run back to back in one call, stopping at the first refused and keeping what applied before it (issue 1811). */
  applyChanges(accountName: string, changes: readonly ChangeToRun[]): Awaitable<Answer<ChangesApplied>>;
  /** A list of commands (`acceptedInAllOrNone`) that applies all or none, in one transaction (issue 2299). */
  applyAllOrNone(accountName: string, commands: readonly AllOrNoneCommand[], watch: readonly string[]): Awaitable<Answer<AllOrNoneApplied>>;
  /**
   * The store as it stands, for a backup.
   *
   * **Not an `Answer`, unlike everything above.** The three things an `Answer`
   * exists to carry cannot happen here: nothing is named that could be missing,
   * nothing is created that could collide, and there is no bringing up to date
   * to fail - this deliberately skips it, so that backing up every account does
   * not migrate every account (`backup.ts`).
   *
   * `foreign` is separate from the backup rather than thrown, because what to
   * do about a row belonging to somebody else is the caller's to decide and the
   * rows are worth naming either way.
   */
  exportAsItStands(accountName: string): Awaitable<{
    backup: AccountBackup;
    foreign: ForeignRow[];
  }>;
  /**
   * Puts the account back from a backup, replacing whatever is there.
   *
   * An `Answer` again, unlike the export beside it, because every one of its
   * states can happen: a store that already holds data is a `conflict`, a
   * backup from a newer version or carrying another account's rows is
   * `refused`, and the changes still outstanding after the rows go in can fail
   * to apply exactly as they can for any other account.
   */
  restoreFrom(
    accountName: string,
    backup: AccountBackup,
    force: boolean,
  ): Awaitable<Answer<RestoreReport>>;
  /**
   * Puts the shared guest account back to the demonstration it opens on
   * ("Reset the guest account to its seeded state", issue 356).
   *
   * **No account name, like `destroy` below**, because there is only one
   * account it may be asked of and it names that itself. A store holding any
   * other account's rows answers `conflict` and drops nothing - see
   * `resetGuest` in `store.ts`.
   */
  resetGuest(): Awaitable<Answer<null>>;
  /**
   * How many live workspaces the store holds, and whether it holds anything at
   * all, for the question asked before its owner is deleted ("Delete a user,
   * and the account they owned with them", issue 234). Both, because a
   * deleted workspace keeps what was in it - so none left live is not the
   * same as nothing held.
   *
   * **Counted as it stands, like the export**: an admin looking at somebody's
   * row must not be what creates or migrates their account. One nobody ever
   * opened has no tables, and holds nothing.
   */
  holdings(accountName: string): Awaitable<{ workspaces: number; empty: boolean }>;
  /**
   * Destroys everything the store holds - every table and the record of which
   * changes ran - so the next time anything opens it, it starts as a new
   * account does (issue 234).
   *
   * **No account name, like `resetGuest` above, and for the opposite reason**:
   * nothing is filtered, the whole object goes. Only `deleteUser` reaches it,
   * and only after the register has named whose account this is.
   */
  destroy(): Awaitable<void>;
  /**
   * Arms the account's alarm where it holds a pulled connection to check and
   * nothing has it armed ("Check a pulled connector on its cadence through the
   * generic host", issue 891) - what the nightly run asks of every account.
   */
  keepTheAlarmArmed(accountName: string): Awaitable<Answer<'armed' | 'already armed' | 'nothing to arm'>>;
  /**
   * *Check now* on one pulled connection of this Workspace (issue 1143): its
   * check made due at once and the alarm armed, or relabelled where already
   * queued, or left where running. Refused as not found otherwise.
   */
  checkPulledConnectionNow(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
  ): Awaitable<Answer<{ status: CheckedNow; at: string }>>;
  /**
   * *Check now* on every pulled connection of this Workspace ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835), in
   * one transaction; each answers as `checkPulledConnectionNow` does. Refused as
   * not found for the guest and for a Workspace this account does not have.
   */
  checkWorkspaceConnectionsNow(
    accountName: string,
    workspaceId: string,
  ): Awaitable<Answer<{ connections: { sourceAccountId: string; status: CheckedNow }[]; at: string }>>;
  /**
   * The calls a run of one pulled connection's check makes, each naming the
   * run so the store can refuse one that no longer holds its connection
   * (issue 891). `beginPulledRun` is what a delivered check takes the lease
   * with, or learns it does nothing; `endPulledRun` gives it back.
   */
  beginPulledRun(accountName: string, sourceAccountId: string): Awaitable<Answer<PulledRunBegun>>;
  pulledState(accountName: string, sourceAccountId: string, runId: string): Awaitable<Answer<unknown>>;
  savePulledState(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    state: unknown,
  ): Awaitable<Answer<'saved' | 'not this run'>>;
  pulledSealedCredential(
    accountName: string,
    sourceAccountId: string,
    runId: string,
  ): Awaitable<Answer<{ sealedCredential: string; credentialNonce: string } | null>>;
  resealPulledCredential(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Awaitable<Answer<'saved' | 'not saved'>>;
  filePulledItem(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    item: SourceItem & { sourceId: string },
    ids: { itemId: string; commandId: string; followCommandId?: string },
    forms: NameForms,
  ): Awaitable<Answer<{ answer: EmittedItem | 'disconnected'; named: NamedOn | null }>>;
  followedPulledConversations(accountName: string, sourceAccountId: string, runId: string): Awaitable<Answer<string[]>>;
  pulledNamesNamingAPanel(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    names: readonly string[],
    forms: NameForms,
  ): Awaitable<Answer<string[] | 'disconnected'>>;
  pulledDraftsWaiting(accountName: string, sourceAccountId: string, runId: string): Awaitable<Answer<DraftWaiting[]>>;
  reportPulledDraftGone(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    draft: { conversationId: string; draftId: string },
    commandId: string,
  ): Awaitable<Answer<{ answer: 'dropped' | 'not waited on' | 'disconnected' }>>;
  /**
   * *Email…* and *Reply…* (issue 1708): the Item In progress under the click's
   * id, then the draft the Worker had the source make recorded, or dropped
   * where it could not; and a credential rotated meanwhile saved while the
   * stored one is still the one opened.
   */
  wantDraft(
    accountName: string,
    ask: { workspaceId: string; itemId: string; sourceAccountId: string; replacing?: string; childOf?: string; replaceFollowed?: boolean; madeForIt?: boolean } & DraftClick,
  ): Awaitable<Answer<DraftWantedAnswer>>;
  recordDraft(
    accountName: string,
    record: { workspaceId: string; itemId: string; sourceAccountId: string; draft: DraftMade; claudeDigest?: string | null } & DraftClick,
  ): Awaitable<Answer<null>>;
  dropDraft(
    accountName: string,
    drop: { workspaceId: string; itemId: string; sourceAccountId: string; replyIn: string | null } & DraftClick,
  ): Awaitable<Answer<null>>;
  /** What the Worker needs to list one connection's recent sent mail (issue 1710). */
  listingAsk(accountName: string, workspaceId: string, sourceAccountId: string): Awaitable<Answer<ListingAsk>>;
  /** Every connection of one connector in the account, with what each was granted ("Read pasted Teams links", issue 1755). */
  connectionsOfConnector(
    accountName: string,
    connectorId: string,
  ): Awaitable<Answer<{ id: string; workspaceId: string; granted: string[] | null }[]>>;
  /** A sent email picked: the Item that follows its conversation, Waiting for reply (issue 1710). */
  followSentEmail(accountName: string, pick: SentPick): Awaitable<Answer<{ itemId: string; made: boolean }>>;
  /** What *Settings › Reading digest* draws for one Workspace (issue 2445). */
  digestPage(accountName: string, workspaceId: string, connectors: ConnectorFacts): Awaitable<Answer<Omit<DigestPage, 'canRead'>>>;
  /** Starts a look through each mailbox of the Workspace that is not being looked through (issue 2445). */
  startDigestLooks(accountName: string, workspaceId: string, connectors: ConnectorFacts): Awaitable<Answer<LookStarted[]>>;
  /** What one step of a look asks of its connection, or null where the step is not the one to take (issue 2445). */
  digestLookAsk(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
    lookId: string,
    page: string | null,
  ): Awaitable<Answer<({ from: string; until: string } & ListingAsk) | null>>;
  /** Writes what one step found and moves the look on (issue 2445). */
  recordDigestLookStep(
    accountName: string,
    workspaceId: string,
    sourceAccountId: string,
    lookId: string,
    page: string | null,
    step: LookStep,
  ): Awaitable<Answer<{ next: string | null }>>;
  /** Ends a look that failed, keeping why (issue 2445). */
  recordDigestLookFailure(accountName: string, workspaceId: string, sourceAccountId: string, lookId: string, why: string): Awaitable<Answer<null>>;
  /** Starts a Workspace's digest now, as the timer does (issue 2446). */
  startDigestRun(accountName: string, workspaceId: string, reason: 'morning' | 'by-hand'): Awaitable<Answer<DigestStart>>;
  /** The Workspaces of the account whose digest is on, by name (issue 2446). */
  digestsOn(accountName: string): Awaitable<Answer<{ workspaceId: string; name: string }[]>>;
  /** A look ended: what the run waiting on it queues next (issue 2446). */
  afterDigestLook(accountName: string, workspaceId: string): Awaitable<Answer<DigestMessage[]>>;
  /** A try to add a place, counted before the site is asked (issue 2452). */
  tryDigestPlace(accountName: string, workspaceId: string): Awaitable<Answer<null>>;
  /** Adds the place the Worker found, or finds the one it is (issue 2452). */
  addDigestPlace(accountName: string, workspaceId: string, found: PlaceToAdd): Awaitable<Answer<DigestPlace>>;
  /** A press of *Suggest places*, counted before Claude is asked; answers the places already on the list (issue 2453). */
  trySuggestingDigestPlaces(accountName: string, workspaceId: string): Awaitable<Answer<{ name: string; address: string }[]>>;
  /** The address of a picked web story's article to summarise, or null where its Item is no longer as the digest left it (issue 2453). */
  digestSummaryAsk(accountName: string, workspaceId: string, storyId: string): Awaitable<Answer<{ address: string } | null>>;
  /** Writes a picked web story's summary as its Item's description, only while the Item is as the digest left it (issue 2453). */
  recordDigestSummary(accountName: string, workspaceId: string, storyId: string, summary: string): Awaitable<Answer<boolean>>;
  /** The places this run is still to read (issue 2452). */
  digestPlacesAsk(accountName: string, workspaceId: string, runId: string): Awaitable<Answer<PlaceToRead[] | null>>;
  /** Writes what one place gave (issue 2452). */
  recordDigestPlace(accountName: string, workspaceId: string, runId: string, placeId: string, result: { ok: true; posts: PostToStore[] } | { ok: false; why: string }): Awaitable<Answer<null>>;
  /** The run's places are read: queues the choice where the mail is split too (issue 2452). */
  finishDigestPlaces(accountName: string, workspaceId: string, runId: string): Awaitable<Answer<DigestMessage[]>>;
  /** The email to split, with what opens its connection, or `skip`, or null where this delivery is not the one to take (issue 2446). */
  digestSplitAsk(accountName: string, workspaceId: string, runId: string, editionId: string): Awaitable<Answer<{ ask: SplitAsk; connection: ListingAsk } | 'skip' | null>>;
  /** Stores an email's stories; returns the choice where this was the last split (issue 2446). */
  recordDigestSplit(accountName: string, workspaceId: string, runId: string, editionId: string, stories: StoryToStore[]): Awaitable<Answer<DigestMessage[]>>;
  /** Gives an email up for the day (issue 2446). */
  giveUpDigestEdition(accountName: string, workspaceId: string, runId: string, editionId: string, counts: boolean): Awaitable<Answer<DigestMessage[]>>;
  /** Ends a run the Worker cannot go on with, in words for a person (issue 2446). */
  failDigestRun(accountName: string, workspaceId: string, runId: string, why: string): Awaitable<Answer<null>>;
  /** What the choice is shown, or null where this delivery is not the one to take (issue 2446). */
  digestChoiceAsk(accountName: string, workspaceId: string, runId: string): Awaitable<Answer<ChoiceAsk | null>>;
  /** Stores the choice, makes its Items and ends the run (issue 2446). */
  recordDigestChoice(accountName: string, workspaceId: string, runId: string, settled: StorySettledToStore[], items: ItemToMake[]): Awaitable<Answer<DigestMessage[]>>;
  /** The emails of one connection due to be marked as read, with what opens it (issue 2446). */
  digestMarkAsk(accountName: string, workspaceId: string, sourceAccountId: string): Awaitable<Answer<{ ask: MarkAsk; connection: ListingAsk } | null>>;
  /** Notes what the mailbox did with each email; whether another marking is to follow (issue 2446). */
  recordDigestMarked(accountName: string, workspaceId: string, sourceAccountId: string, outcomes: Record<string, 'done' | 'later' | 'refused'>): Awaitable<Answer<boolean>>;
  resealCredential(
    accountName: string,
    sourceAccountId: string,
    was: { sealedCredential: string; credentialNonce: string },
    sealed: { sealedCredential: string; credentialNonce: string },
  ): Awaitable<Answer<'saved' | 'not saved'>>;
  recordPulledTurn(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    turn: ConversationTurn,
    commandId: string,
  ): Awaitable<Answer<'recorded' | 'not followed' | 'disconnected'>>;
  reportPulledDueDay(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    report: DueDayReport,
  ): Awaitable<Answer<'recorded' | 'unchanged' | 'unknown' | 'disconnected'>>;
  reportPulledNames(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    report: NamesReport,
    forms: NameForms,
  ): Awaitable<Answer<{ answer: 'recorded' | 'unknown' | 'disconnected'; named: NamedOn | null }>>;
  applyPulledSourceChange(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    change: SourceStateChange,
  ): Awaitable<Answer<{ changed: string } | 'unchanged' | 'disconnected'>>;
  closePulledItemsNotListed(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    listing: CompleteListing,
  ): Awaitable<Answer<string[] | 'disconnected'>>;
  pulledOpenStatesWaiting(
    accountName: string,
    sourceAccountId: string,
    runId: string,
  ): Awaitable<Answer<OpenStateWanted[]>>;
  confirmPulledOpenStates(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    confirmed: readonly OpenStateWanted[],
    gaveUp?: readonly OpenStateWanted[],
  ): Awaitable<Answer<{ cleared: { sourceId: string; itemId: string }[] } | 'not this run'>>;
  endPulledRun(
    accountName: string,
    sourceAccountId: string,
    runId: string,
    failing: string | null,
    moreToDo?: boolean,
    did?: CheckDid,
    status?: number,
  ): Awaitable<Answer<null>>;
}

type Awaitable<T> = T | Promise<T>;

/**
 * What a restore did.
 *
 * `notUpToDate` is a warning on a success rather than a failure: by the time it
 * can be set, the rows are already committed. Saying the restore failed would
 * send somebody to re-run it believing the account untouched, when it has
 * already been replaced - see `restoreFrom` in `store.ts`.
 */
export interface RestoreReport {
  tablesWritten: number;
  rowsWritten: number;
  /** Why the account is still behind the current version, where it is. */
  notUpToDate?: string;
}
