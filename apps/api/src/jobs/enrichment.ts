import { z } from 'zod';
import type { FilingSuggestion } from '@cockpit/shared';
import { REWRITE_TEXT_READ, asRead, isChatSource, wordsBesideTheLinks, type ReadPastedLinkCommand } from '@cockpit/shared';
import type { Env } from '../env.js';
import type { GuestArrivalSource } from './guest-arrival.js';
import type { Account } from '../accounts/index.js';
import {
  openAccount,
  AccountNotInRegisterError,
  NotFoundInAccountError,
} from '../accounts/index.js';
import { aiFor } from '../ai/index.js';
import { CLEAN_UP_STAND_IN } from '../ai/chat-stand-in.js';
import { noteAsRead } from '../ai/note-texts.js';
import { NOTE_MARKER_LINE } from '../ai/prompts/clean-up-a-note.v25.js';
import { imagesStored, nextWait, readImages } from './capture-images.js';
import { workOutFilings } from './filing-step.js';
import type { Trigger } from '../gateway/attempts.js';
import { hasClaudeKey, noClaudeKeyBecause } from '../gateway/environment.js';
import { GUEST_ACCOUNT_NAME } from '../accounts/new-user.js';
import { admitCall, NEVER_GIVEN_BACK, NOT_COUNTED, type Admission } from './guest-model-calls.js';
import type { ChatRead, ImageToRead, NoteTexts } from '../ai/index.js';
import { aStatedFieldIsOpen, type FieldsSet } from '../domain/items.js';
import { captureDay, type CaptureDay } from '../domain/capture-day.js';
import { resolveSpokenPath, type PlaceResolved, type PlaceTreeWorkspace } from '../domain/spoken-path.js';
import {
  asFarAsItReads,
  canReadMeaning,
  embeddingsFor,
  EMBEDDING_MODEL,
} from '../embeddings/index.js';
import { couldStillBeActedOn, whatAnItemSays } from '../domain/duplicates.js';
import { sourceNames, sourcesTitledBySubject } from '../connectors/registry.js';
import { pastedLinkIn, readsPastedLinks, readThePastedLink, type PastedLinkRead } from '../connectors/pasted-link.js';
import { namesOfTheLinks, readTheWebPages, textsOfThePage, webLinksIn, type WebRead } from './web-page.js';
import { WEB } from '../domain/named-sources.js';
import { itemsToReadAgain } from '../domain/panel-refresh.js';
import type { QueuedRewriteAttempt } from '../domain/rewrite-history.js';
import { debounceSecondsFor, isSuperseded, type RefreshAsk } from '../accounts/debounce.js';
import { childrenForStory, STORY_CHILD_TEXT_READ, STORY_CHILDREN_READ, STORY_PARENT_TEXT_READ } from '../domain/story.js';
import { TIDY_TEXT_READ } from '../ai/prompts/tidy-a-description.v1.js';
import type { RewriteBrief } from '../ai/prompts/rewrite-a-description.v1.js';
import { standInRewrite } from '../ai/rewrite-stand-in.js';

/**
 * The Panel an Item's list suggests first, which What Cockpit changed records as the one proposed. Read from the list,
 * since the proposed Panel columns are no longer written ("Inbox filing suggestions: the row's chip, groups, Enter and
 * File all only know a Panel", issue 2040).
 */
function topPanelSuggested(item: { filingSuggestions?: readonly FilingSuggestion[] | null | undefined }): { panelId: string; reason: string } | null {
  const top = (item.filingSuggestions ?? []).find((one) => one.kind === 'panel');
  return top?.kind === 'panel' ? { panelId: top.panelId, reason: top.reason } : null;
}

/**
 * Three jobs on the account's own classification: reading a captured note and
 * proposing what to call it, what it said, and which Panel it belongs on
 * ("Clean up a captured note into a clear title and a fuller message", issue
 * 296), re-reading only that last part for everything still unsettled once a
 * filing elsewhere changes what a proposal should be ("Re-propose the rest of
 * the inbox the moment you file one", issue 300), and reading an Item's two
 * texts for what they *mean* so that one saying what another one already said
 * can be flagged ("Flag a captured note that says what another one already
 * said", issue 407).
 *
 * **The third is gated on its own configuration, not on the first two's.** The
 * Claude key and the AI binding are separately set and separately absent, and
 * an environment that cannot clean a note up must still flag duplicates.
 *
 * There were three. The nightly `summarize-workspace` wrote a paragraph
 * nothing read back, and is gone ("Drop the nightly filing summary, keep the
 * sentence you wrote", issue 392) - a message naming it, written before that
 * deploy and still on the queue after it, is refused by the union below
 * rather than misread.
 *
 * Plain functions calling `accounts/` and `ai/`; the queue is the adapter
 * that hands each one a message (architecture, "Background jobs"), which is
 * why nothing here names a Cloudflare type and why every branch below is
 * reachable in a test that never opens a queue.
 */

/**
 * What is put on the queue when a note is captured.
 *
 * **An account and an item, and not the note itself.** Reading the note here
 * costs one call to a store that is warm anyway, and buys three things the
 * message could not: an item dismissed and erased in the meantime is found
 * before a model call is paid for, one whose texts have since been edited is
 * skipped for the same reason, and a note's words are not left sitting in a
 * queue as a second copy of something the account already holds.
 *
 * `kind` is what makes this queue able to carry the next job as well - the
 * connector pulls and reconciliation passes that "Background jobs" names - and
 * is what a message from before a deploy is refused by rather than
 * misinterpreted.
 */
export type EnrichmentJob =
  | CleanUpJob
  | ReproposePanelsJob
  | SuggestFilingsJob
  | ReadWhatItMeansJob
  | GuestArrivalJob
  | CheckPulledConnectionJob
  | ProposeForClaudeJob
  | RewriteStoryJob
  | RewriteMergeJob
  | TidyDescriptionJob
  | RewriteDescriptionJob;

/**
 * Asks for what to do with one Item to be proposed - Cowork, Claude Code, or
 * nothing ("Propose what to do with each item before you look", issue 1161).
 * An Item and not its words, for `CleanUpJob`'s reasons, and debounced per Item
 * the way a Workspace's refresh is, so a capture whose clean-up rewrites its
 * title, or a burst of edits, costs one call on the words it ends with.
 */
export interface ProposeForClaudeJob {
  kind: 'propose-for-claude';
  accountName: string;
  itemId: string;
  ask: RefreshAsk;
  triggeredBy?: Trigger | undefined;
}

/**
 * A queued job of the parent story, which was removed ("Parent story: Claude rewrites a parent's description from its children…", issue 2084).
 * One queued before the release that removed it reaches the new consumer and
 * ends there without a Claude call and without writing, so only the fields that
 * name it are read.
 */
export interface RewriteStoryJob {
  kind: 'rewrite-story';
  accountName: string;
  itemId: string;
}

/**
 * Asks for a Merge's description to be written from what its originals said
 * ("Faithful text", issue 2042). An Item and not its words, for `CleanUpJob`'s
 * reasons. It replaces the story's call for a Merge, one for one, and what it
 * writes replaces the stitched description only while that is still Claude's:
 * once the person edited it, the rewrite is dropped.
 */
export interface RewriteMergeJob {
  kind: 'rewrite-merge';
  accountName: string;
  itemId: string;
  ask: RefreshAsk;
  triggeredBy?: Trigger | undefined;
  /**
   * A rewrite the tickbox of *Merge into an Item* asked for ("Merge: an Item merged into another…", issue 2090): it is
   * written whoever's the description is, only while it is still `replacing` and one of `mergedIds` is still merged
   * into the Item. Absent on a job for an Item a Merge made, and on one queued before it.
   */
  asked?: { replacing: string | null; mergedIds: string[] } | undefined;
}

/**
 * Asks for one Item's description to be tidied after a Split, keeping what it says ("Split: the new Items keep their fragments
 * exactly as cut…", issue 2120). An Item and not its words, for `CleanUpJob`'s reasons, except that the words it is asked about are
 * the ones its rewrite-history row recorded when this was queued (`attemptId`): what is written is written only while the
 * description is still those, so a word typed since, or an Undo, is never written over.
 */
export interface TidyDescriptionJob {
  kind: 'tidy-a-description';
  accountName: string;
  itemId: string;
  /** The row of what Cockpit changed this was queued as, which holds the description at queue time. */
  attemptId: string;
  /** On the original's: the new Items of its Split, at least one of which must still be there, as Undo dismisses them and may leave the original's words as they were. */
  splitInto?: string[] | undefined;
  triggeredBy?: Trigger | undefined;
}

/**
 * Asks for one Item's whole description to be written again, keeping every fact (*Rewrite* on the Item's form, "Item form: a
 * description can't be rewritten once words were added at its end…", issue 2160). The words it is asked about are the ones the row
 * of what Cockpit changed holds (`attemptId`), written only while the description is still those. Queued by the ask for a rewrite,
 * and by whatever else opens such a row, since the job needs nothing but the row.
 */
export interface RewriteDescriptionJob {
  kind: 'rewrite-a-description';
  accountName: string;
  itemId: string;
  /** The row of what Cockpit changed this was queued as, which holds the description at the moment it was asked. */
  attemptId: string;
  triggeredBy?: Trigger | undefined;
}

/**
 * Asks for the ranked ways one waiting note could be filed ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037).
 * An Item and not its words, for `CleanUpJob`'s reasons: the note is read as it
 * stands when this runs, after the clean-up has written its texts. Queued by the
 * clean-up and by nothing else; a settled filing's refresh asks the same
 * question of the notes it re-reads (`reproposePanels`).
 */
export interface SuggestFilingsJob {
  kind: 'suggest-filings';
  accountName: string;
  itemId: string;
  /**
   * The row of what Cockpit changed the clean-up that queued this made: the
   * Panel it ends with is written onto that row, so a capture is one row
   * however many jobs made it. Absent for a job run by hand, which makes a row
   * of its own.
   */
  attemptId?: string | undefined;
  triggeredBy?: Trigger | undefined;
}

export interface CleanUpJob {
  kind: 'clean-up-a-note';
  accountName: string;
  itemId: string;
  /**
   * The rewrite-history row this attempt was queued as ("See the history of
   * what Cockpit proposed for the Inbox's items", issue 444) - minted by
   * `enqueueCleanUp` before this is ever sent, so a redelivery of this exact
   * message carries the same id and updates that one row rather than adding
   * another.
   *
   * **Optional, for one release.** A message this shape enqueued by the
   * Worker version before this field existed can still be sitting on the
   * queue when the new consumer starts reading it - Cloudflare Queues carry
   * no version pin to the producer, and this deploy has no drain or pause
   * (found in review) - and `enrichmentJobSchema`'s own union refuses,
   * rather than silently misreads, a shape it does not recognise. Required
   * again once a release has passed with nothing this old left to arrive.
   */
  attemptId?: string | undefined;
  /**
   * What captured the note - the app, MCP, a connector - for the record of
   * the call this job makes (issue 917). Optional for one release, for the
   * reason `attemptId` is: a message from before it existed records none.
   */
  triggeredBy?: Trigger | undefined;
  /**
   * The ids of the images the capture announced, in order, at most three ("Capture: a captured chat screenshot is never seen
   * by the reading", issue 2149): the clean-up reads them with the note, and waits for one not uploaded yet. Absent for a
   * capture with no image, an app's capture with a title of its own, and a job queued before this existed.
   */
  images?: string[] | undefined;
  /** How many times this reading has waited for an image and been queued again; absent before the first wait. */
  waited?: number | undefined;
}

/**
 * Asks for every unfiled item of one Workspace to have its panel destination
 * re-proposed, the way `CleanUpJob` first proposes one - fired once a filing
 * settles a routing for the first time, against a decision history that now
 * includes it ("Re-propose the rest of the inbox the moment you file one",
 * issue 300).
 *
 * **A Workspace, not an Item.** The one item that just settled is what
 * caused this, but it is not what this job is about - it is already filed,
 * so it answers `unfiledItemsInWorkspace` itself and needs nothing further.
 */
export interface ReproposePanelsJob {
  kind: 're-propose-panels';
  accountName: string;
  workspaceId: string;
  /**
   * The ask this message was queued for, which it runs only while no later
   * one has been recorded (`isSuperseded`, `debounce.ts`). Optional for one
   * release, for the reason `CleanUpJob.attemptId` gives: a message from
   * before the debounce carries none, and simply runs.
   */
  ask?: RefreshAsk | undefined;
}

/**
 * A message is not a value from inside this program: it was written by a
 * previous version of this Worker and has been sitting on a queue, so it is
 * parsed like a request body rather than cast.
 */
/**
 * Asks for one Item's two texts to be read for what they *mean*, so that an
 * Item saying what another one already said can be flagged ("Flag a captured
 * note that says what another one already said", issue 407).
 *
 * **An Item, and not the texts themselves** - the same shape and the same
 * reason as `CleanUpJob` above: the texts are re-read inside the job, so an
 * Item edited again while this sat on the queue is read as it now stands rather
 * than as it was.
 *
 * **Its own kind rather than a second half of `CleanUpJob`.** The two are
 * gated on different configuration and fired at different moments: cleaning up
 * happens once, on capture, and only where there is a Claude key; reading for
 * meaning happens again every time the two texts change, and only where there
 * is something to read meaning with.
 */
export interface ReadWhatItMeansJob {
  kind: 'read-what-a-note-means';
  accountName: string;
  itemId: string;
  /** What started it; absent on a job queued before it was carried. */
  triggeredBy?: Trigger | undefined;
}

/**
 * Drops one Gmail mail or Teams message into the guest's Inbox, a while after a
 * guest signed in ("Drop a mail and a Teams message into the guest's Inbox
 * after each sign-in", issue 775) - `jobs/guest-arrival.ts`. The ids are the
 * message's own, so a redelivery captures nothing new.
 */
export interface GuestArrivalJob {
  kind: 'guest-arrival';
  accountName: string;
  workspaceId: string;
  source: GuestArrivalSource;
  itemId: string;
  commandId: string;
}

/**
 * Runs one check of one pulled connection ("Check a pulled connector on its
 * cadence through the generic host", issue 891) - queued by the account's own
 * alarm and run by this Worker, which opens the credential the store must not
 * (connectors/pulled-host.ts). The account and the connection, and nothing
 * of the work: the store's lease decides whether a delivery runs at all.
 */
export interface CheckPulledConnectionJob {
  kind: 'check-a-pulled-connection';
  accountName: string;
  sourceAccountId: string;
}

const refreshAskSchema = z.object({ at: z.number().int().nonnegative(), id: z.uuid() });

const triggerSchema = z.union([
  z.enum(['captured-in-app', 'mcp', 'panel-settled', 'item-changed', 'sentence-remembered', 'story-changed', 'split-in-app', 'backfill', 'agent-started', 'connection-test']),
  z.templateLiteral(['connector:', z.string().min(1).max(64)]),
]);

export const enrichmentJobSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('clean-up-a-note'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    attemptId: z.uuid().optional(),
    triggeredBy: triggerSchema.optional(),
    images: z.array(z.uuid()).max(3).optional(),
    waited: z.number().int().min(0).max(6).optional(),
  }),
  z.object({
    kind: z.literal('suggest-filings'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    attemptId: z.uuid().optional(),
    triggeredBy: triggerSchema.optional(),
  }),
  z.object({
    kind: z.literal('read-what-a-note-means'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    triggeredBy: triggerSchema.optional(),
  }),
  z.object({
    kind: z.literal('re-propose-panels'),
    accountName: z.string().min(1),
    // A plain string, not `z.uuid()`: a Workspace's id is whatever the
    // client that created it generated (`commandEnvelopeSchema.workspaceId`,
    // packages/shared), and this is carried straight from there.
    workspaceId: z.string().min(1),
    ask: refreshAskSchema.optional(),
  }),
  z.object({
    kind: z.literal('guest-arrival'),
    accountName: z.string().min(1),
    workspaceId: z.string().min(1),
    // Typed as the arrival's own sources, checked by `captureGuestArrival`,
    // which drops one it does not know: the list stays in `jobs/guest-arrival.ts`.
    source: z.custom<GuestArrivalSource>((value) => typeof value === 'string' && value.length > 0),
    itemId: z.uuid(),
    commandId: z.uuid(),
  }),
  z.object({
    kind: z.literal('check-a-pulled-connection'),
    accountName: z.string().min(1),
    sourceAccountId: z.string().min(1),
  }),
  z.object({
    kind: z.literal('rewrite-story'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
  }),
  z.object({
    kind: z.literal('rewrite-merge'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    ask: refreshAskSchema,
    triggeredBy: triggerSchema.optional(),
    asked: z.object({ replacing: z.string().nullable(), mergedIds: z.array(z.uuid()).min(1) }).optional(),
  }),
  z.object({
    kind: z.literal('tidy-a-description'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    attemptId: z.uuid(),
    splitInto: z.array(z.uuid()).max(100).optional(),
    triggeredBy: triggerSchema.optional(),
  }),
  z.object({
    kind: z.literal('rewrite-a-description'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    attemptId: z.uuid(),
    triggeredBy: triggerSchema.optional(),
  }),
  z.object({
    kind: z.literal('propose-for-claude'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    ask: refreshAskSchema,
    triggeredBy: triggerSchema.optional(),
  }),
]);

/**
 * Asks for a captured note to be cleaned up, without making the capture wait
 * for it or fail with it.
 *
 * **The only thing that enqueues one.** That is what decides what this feature
 * runs on: notes captured from this release onwards and nothing else. No sweep
 * exists and there is no backfill, so a title somebody wrote by hand before
 * this shipped is unreachable rather than merely skipped (issue 296, "What does
 * it run on?").
 *
 * **A queue that will not take the message loses the enrichment, not the
 * note.** Capture is the one thing in this product that may never fail for a
 * reason the person capturing cannot act on - it is what somebody does in a car
 * - and the Item is already written and already carries the mechanical title by
 * the time this runs. So the failure is logged and swallowed.
 */
/**
 * Writes a rewrite-history row, never letting a failure to write it change
 * what the caller itself reports - the record is a courtesy kept beside the
 * real work, and a store that could not take it must not turn an enrichment
 * that actually succeeded into one the queue redelivers for nothing new, nor
 * one that was already declined into a throw the queue treats as worth
 * retrying.
 */
async function recordHistory(write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `a rewrite-history row was not written: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

export async function enqueueCleanUp(
  env: Env,
  accountName: string,
  itemId: string,
  triggeredBy: Trigger,
  /** The ids of the images the capture announced, which the reading reads and waits for (`imagesToRead`). */
  images: readonly string[] = [],
): Promise<void> {
  /**
   * **Read before anything here awaits, not after.** An async function's own
   * body runs synchronously up to its first `await`, so this is read at
   * exactly the moment capture calls this - the same moment the original,
   * single-line guard read it. Reading it any later - after opening the
   * account below, say - would decide "queue nothing" or "queue for real"
   * against whatever the environment happens to say by *then*, which in a
   * deployed Worker never moves but in this very suite does: several cases
   * flip this key a line after capturing, on the assumption that a capture's
   * own enrichment has already decided its fate.
   *
   * **An environment that cannot read a note queues nothing**, rather than
   * queueing work its consumer will discard a moment later. That is local
   * development without a key, and it is every test in the suite - and the
   * queue round trip per capture is real: it cost the backend tiers a minute
   * and tipped two unrelated bulk cases past their timeouts before this line
   * existed. What says an environment is in that state is `/health`, not a log
   * line on every capture.
   */
  const hasKey = hasClaudeKey(env);

  // Opened regardless of whether a key is configured - unlike the rest of
  // this function before this line existed. What a captured note's cleanup
  // did is now a durable row from the very first capture ("See the history
  // of what Cockpit proposed for the Inbox's items", issue 444), and an
  // environment with no key still owes that row a reason, not silence.
  //
  // **Both reads share one try, and any failure here is logged and
  // swallowed** - the same contract the lone `env.ENRICHMENT.send` below
  // already keeps, extended to cover what this function now does before it
  // (found in review). This runs from `waitUntil`, after the response has
  // already gone, so nothing else stands between a transient failure here
  // and a note that never gets cleaned up: capture may never fail for a
  // reason the person capturing cannot act on, and that has to hold for a
  // store hiccup opening the account or reading the item just as much as it
  // already does for a hiccup putting the job on the queue.
  let account;
  let item;
  try {
    account = await openAccount(env, accountName);
    item = await account.item(itemId);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return;
    console.error(
      JSON.stringify({
        level: 'error',
        message: `item ${itemId} was captured but not queued for cleaning up: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
    return;
  }
  // Dismissed and erased already, or captured by some other door that never
  // reaches this queue - nothing to show a history of.
  if (!item) return;
  // A note holding a link a connector can read is queued without a key too:
  // the read makes it what the source's own save makes, which needs no model
  // ("Read pasted Teams links", issue 1755).
  const readsALink = readsPastedLinks(accountName) && pastedLinkIn(env, item) !== null;

  const attemptId = crypto.randomUUID();
  const attempt: QueuedRewriteAttempt = {
    id: attemptId,
    tenantId: accountName,
    workspaceId: item.workspaceId,
    itemId,
    titleBefore: item.title,
    descriptionBefore: item.description,
    // A capture's first pass proposes the texts and, in a job of its own after them, where it could be filed (`suggestFilings`).
    looksAt: 'texts-and-panel',
    panelBeforeId: topPanelSuggested(item)?.panelId ?? null,
    attemptedAt: new Date().toISOString(),
  };
  await recordHistory(() => account.queueRewriteAttempt(attempt));

  /**
   * **Settled here, straight to left-as-is, rather than queued Pending.**
   * Nothing downstream will ever pick this attempt up, so a row left at
   * Pending would sit there for ever, unlike the true race `cleanUpACapturedNote`
   * itself still checks for (a key removed between here and there).
   */
  // The browser tier's stand-in reads a capture of images alone where there is no key (issue 2149); no other capture.
  const standIn = env.CLEAN_UP_STAND_IN === 'true' && images.length > 0 && !item.capturedMessage;
  if (!hasKey && !readsALink && !standIn) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: `nothing was enriched: ${noClaudeKeyBecause(env)}`,
      }),
    );
    return;
  }
  const job: EnrichmentJob = { kind: 'clean-up-a-note', accountName, itemId, attemptId, triggeredBy, ...(images.length > 0 ? { images: [...images] } : {}) };
  try {
    await env.ENRICHMENT.send(job);
  } catch (error) {
    // Nothing will ever settle this attempt otherwise - the row just queued
    // above would sit at Pending for ever, indistinguishable from one still
    // genuinely in flight.
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    console.error(
      JSON.stringify({
        level: 'error',
        message: `item ${itemId} was captured but not queued for cleaning up: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * Runs one job.
 *
 * **Every way this can decline is a return, and every way it can fail is a
 * throw**, because the two mean opposite things to the queue: a note nobody can
 * enrich must not be delivered again for ever, and a model that was rate-limited
 * must. So a missing key, a missing item, a note with nothing in it and a
 * proposal that will not validate all end here quietly with the Item keeping the
 * mechanical title capture wrote; only a call that failed is left to throw.
 */
export async function cleanUpACapturedNote(
  env: Env,
  job: CleanUpJob,
  delivery: { lastAttempt: boolean } = { lastAttempt: false },
): Promise<void> {
  // A fresh id stands in for a message enqueued before `attemptId` existed
  // (found in review, on the same deploy-skew window `enrichmentJobSchema`'s
  // own `.optional()` now allows through) - no queued row exists to update
  // under it, so every `recordRewriteOutcome` call below is a harmless no-op
  // for exactly this one case, and the enrichment itself proceeds exactly as
  // it always has.
  const attemptId = job.attemptId ?? crypto.randomUUID();

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    // The account has left the register - somebody's access was taken away
    // while a note of theirs was queued. Nothing will make this job work, so it
    // declines rather than being redelivered until its retries run out.
    //
    // Nothing is recorded onto `attemptId` here: the row it names lives in
    // the very account this could not open, so there is nowhere to write the
    // outcome to. The row is left at Pending - an administrative rarity, and
    // no rarer than the account being gone leaves every other read of it.
    if (error instanceof AccountNotInRegisterError) {
      return say(job.itemId, 'nothing was enriched: the account is no longer in the register');
    }
    throw error;
  }

  /** Asks for one paid call: always for a signed-in account, and for the guest while the day's calls are not spent (the guest's model calls, `jobs/guest-model-calls.ts`). */
  const mayCall = () => admitCall(env, job.accountName, account);
  const found = await account.item(job.itemId);
  // First, for an Own note holding a link a connector declared: the message it
  // names, read from its source ("Read pasted Teams links", issue 1755). A
  // source not answering throws here, before anything is written, so the
  // retry starts over; on the last try the note is read as typed.
  const fromLink = found && readsPastedLinks(job.accountName) ? await readThePastedLink(env, account, found, delivery.lastAttempt) : null;
  if (fromLink) say(job.itemId, `read the message its pasted link names from ${fromLink.capturedFrom.source}`);
  // From here the note is the read one: her message, then your words as its note.
  const item = found && fromLink ? { ...found, capturedMessage: fromLink.capturedMessage } : found;
  /**
   * The web pages the note's first 3 links name, asked of the model while the note
   * is cleaned up, which never sees it ("Capture link summaries", issue 1853).
   * Null where the note holds no link to read. A call that fails rejects, and
   * is awaited wherever the page is written, so the job fails whole and the
   * queue tries it again.
   */
  let webPage: Promise<WebRead | null> | null = null;
  /** The page, or the failure of its call, which fails the attempt as every other throw here does. */
  const pageOrFail = async () => {
    try {
      return await webPage;
    } catch (error) {
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, { status: 'failed', message: error instanceof Error ? error.message : String(error) }),
      );
      throw error;
    }
  };
  /**
   * The read written with nothing else, where no reading of the note goes with it.
   * **Without the page where the job will be tried again**: a page read lands
   * with texts, which the retry would then take for a proposal already made and
   * never read the note's fields.
   */
  const readAlone = async (withThePage = true) => {
    if (item && fromLink) await writeThePastedLinkRead(env, account, job, item, fromLink);
    const web = withThePage ? await pageOrFail() : null;
    if (item && web) {
      // No clean-up wrote a title, so a note with words keeps the one capture wrote; a bare link is titled by its first link.
      const texts = textsOfThePage(web, { description: web.wordsBeside, readings: [] }, item.title);
      await writeThePastedLinkRead(env, account, job, item, { capturedFrom: web.capturedFrom, capturedMessage: web.capturedMessage }, texts);
    }
  };

  // The stand-in only for a job holding images and no words, so any other capture is read, or left, as it is with no key.
  const ai = env.CLEAN_UP_STAND_IN === 'true' && (job.images?.length ?? 0) > 0 && !found?.capturedMessage ? CLEAN_UP_STAND_IN : aiFor(env);
  if (!ai) {
    // The race `enqueueCleanUp`'s own guard cannot close: a key can go away
    // between there and here, and the job is entered from a queue rather than
    // only from there. A note queued for its link alone arrives here too.
    await readAlone();
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: `nothing was enriched: ${noClaudeKeyBecause(env)}`,
      }),
    );
    return say(job.itemId, `nothing was enriched: ${noClaudeKeyBecause(env)}`);
  }

  // Not an error and not worth retrying: an item can be dismissed and erased
  // between capture and here, and an id that belongs to another account matches
  // no row because every query in the store filters on the account. Nothing is
  // recorded either, for the same reason the register check above records
  // nothing: there is no item left to describe a before/after against.
  if (!item) return say(job.itemId, 'nothing was enriched: no such item in this account');
  // The images the capture announced, which are read with its words ("Capture: a captured chat screenshot is never seen by the
  // reading", issue 2149): only for an Own note a capture made, never one a Teams link already made another source's. One not
  // uploaded yet is waited for by sending this job to the queue again with a delay, not by failing it, so its retries stay
  // for a call that fails.
  let images: ImageToRead[] = [];
  if ((job.images?.length ?? 0) > 0 && !fromLink && isAnOwnNote(item)) {
    // Dismissed while it waited: nothing is read and nothing is written, as an Item that has gone.
    if (item.deletedAt !== null) {
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, { status: 'left-as-is', message: 'nothing was enriched: the item was dismissed' }),
      );
      return say(job.itemId, 'nothing was enriched: the item was dismissed');
    }
    const stored = await imagesStored(account, item.id, job.images ?? []);
    const wait = stored.notYet > 0 ? nextWait(job.waited ?? 0) : null;
    if (wait !== null) {
      await env.ENRICHMENT.send({ ...job, waited: (job.waited ?? 0) + 1 }, { delaySeconds: wait });
      return say(job.itemId, `waiting for ${stored.notYet} image(s) to be uploaded`);
    }
    images = await readImages(env, stored.rows);
  }
  // Where the Teams step read nothing, the first 3 web pages or PDFs the note links.
  const links = fromLink ? [] : webLinksIn(env, item);
  /** Whether the person typed words beside the links, which the clean-up titles from (a bare link is titled in the Worker). */
  const wordsBesideLinks = links.length > 0 && wordsBesideTheLinks(item.capturedMessage ?? '', links) !== '';
  if (links.length > 0) {
    webPage = readTheWebPages(ai, item, links, { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null }, delivery.lastAttempt, mayCall, (input, init) => fetch(input, init));
    webPage.catch(() => {});
  }
  // Nothing to read. Only capture writes this column, and it writes what was
  // typed, so this is an Item that arrived by some other door.
  // A capture of images alone has none, and is read from them where any could be read.
  if (!item.capturedMessage && images.length === 0) {
    const why = (job.images?.length ?? 0) > 0 ? 'the capture has no words and no image could be read' : 'the item has no captured note';
    await recordHistory(() => account.recordRewriteOutcome(attemptId, { status: 'left-as-is', message: `nothing was enriched: ${why}` }));
    return say(job.itemId, `nothing was enriched: ${why}`);
  }
  // A redelivery after a proposal landed for an email: the first proposal was written from the subject
  // and the text together, and reading the body alone now would replace it ("Mail Items: an email whose
  // only text is a phone signature is titled with that signature…", issue 1836).
  // The same for a page already read: its texts were written from the page and the words together, and a redelivered job must not
  // ask again or write them over ("Capture link summaries", issue 1853).
  if (item.textsProposedAt !== null && item.textsSettledAt === null && item.source === WEB) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was proposed: the texts were already proposed from the page and the note',
      }),
    );
    return say(job.itemId, 'nothing was proposed: the texts were already proposed from the page and the note');
  }
  if (item.textsProposedAt !== null && item.textsSettledAt === null && isChatSource(item.source)) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was proposed: the texts were already proposed from the images and the note',
      }),
    );
    return say(job.itemId, 'nothing was proposed: the texts were already proposed from the images and the note');
  }
  if (item.textsProposedAt !== null && item.textsSettledAt === null && sourcesTitledBySubject(env).has(item.source)) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was proposed: the texts were already proposed from the subject and the text',
      }),
    );
    return say(job.itemId, 'nothing was proposed: the texts were already proposed from the subject and the text');
  }
  // Somebody edited the title or the description while this was queued, so the
  // two texts are theirs, and every field the note could state is already
  // theirs or already filled - or, for the due date, has no day to count from
  // (`applyStatedFields` drops it). The store would refuse every write for
  // the same reasons - this is what stops a model call being paid for to be
  // refused.
  // Texts settled alone are no reason to skip it: each field is decided on its
  // own, so a person's title never blocks a stated priority ("Read the
  // priority, due date and workspace you say when you capture", issue 1073,
  // its Technical design).
  const day = await captureDayOf(account, item);
  // A date still the one its connection gave is open to the reading, so it is
  // asked only where the texts are settled and that would decide (issue 1409).
  const connectionGave = item.textsSettledAt === null ? null : await account.givenDueDateOf(item.id);
  // With images to read, a chat's source is still open to it, so the texts being settled is no reason to stop.
  if (item.textsSettledAt !== null && images.length === 0 && !aStatedFieldIsOpen(item, day !== null, connectionGave)) {
    await readAlone();
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was proposed: the texts are already edited and every field is already set',
      }),
    );
    return say(job.itemId, 'nothing was proposed: the texts are already edited and every field is already set');
  }

  // Per account, not per Workspace - how this person writes is not a
  // property of which Workspace a note landed in ("Learn how you write from
  // the titles you correct", issue 394; `docs/text-learning.md`, "Scope: per
  // account").
  const { promptCorrections, promptStood } = await account.textLearningContext();

  // A note with words beside its links is cleaned up once its links are read, and is given their names ("Capture link
  // summaries: a title keeps the intent in your own words…", issue 2125). A page that failed to read throws here, before the
  // clean-up is paid for; on the last try the clean-up runs with the names that were read. Where the guest's last call was
  // spent on a page, the clean-up below is refused and the note keeps the title capture wrote.
  const linkNames = wordsBesideLinks ? namesOfTheLinks(await pageOrFail()) : [];

  // The guest's own call is asked for once the note has been looked at and every
  // reason to decline has passed, so a call is never spent to be refused. Where
  // the day's calls are spent the capture keeps its raw words, as for an
  // environment with no key (the guest's model calls, `jobs/guest-model-calls.ts`).
  const admission = await mayCall();
  if (!admission.admitted) {
    await readAlone();
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, { status: 'left-as-is', message: `nothing was enriched: ${admission.why}` }),
    );
    return say(job.itemId, `nothing was enriched: ${admission.why}`);
  }

  // Built before the call, where `item` is known to hold a note.
  const noteRead = noteAsRead(item, item.capturedMessage ?? '', sourcesTitledBySubject(env));
  let read;
  try {
    read = await admission.run(() => ai.cleanUpNote(
      noteRead,
      promptCorrections,
      promptStood,
      day,
      { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null },
      linkNames,
      images,
    ));
  } catch (error) {
    // The read is kept rather than paid for again: the retry finds the Item
    // already the source's save, and reads it as one.
    await readAlone(delivery.lastAttempt);
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
  if (!('proposal' in read)) {
    await readAlone();
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: `nothing was proposed: ${read.discarded}`,
      }),
    );
    return say(job.itemId, `nothing was proposed: ${read.discarded}`);
  }

  // The page, if the note had one to read: a failed call throws here, before anything is written.
  const web = await pageOrFail();
  if (web) say(job.itemId, `read the page its pasted link names from ${web.capturedFrom.sourceLink}`);
  // What the Item holds once written, which is what the history records: the page's title and the summary where a page was read.
  let writtenTexts = { title: read.proposal.title, description: read.proposal.message };
  let written;
  try {
    const proposed = {
      title: read.proposal.title,
      description: read.proposal.message,
      // Left out where the note states no next step (issue 1791).
      ...(read.proposal.nextAction === null ? {} : { nextAction: read.proposal.nextAction }),
      // Translated onto the wire shape the Item's own form uses, the same way
      // the main proposal's `message` becomes `description` above ("Offer the
      // other readings when a captured note says two things", issue 297).
      readings: read.proposal.readings.map((candidate) => ({
        title: candidate.title,
        description: candidate.message,
        meaning: candidate.meaning,
      })),
    };
    const texts = web
      ? textsOfThePage(web, { title: proposed.title, description: proposed.description, readings: proposed.readings, ...(proposed.nextAction === undefined ? {} : { nextAction: proposed.nextAction }) }, item.title)
      : proposed;
    writtenTexts = { title: texts.title, description: texts.description };
    const envelope = {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      // The Workspace the Item is in, which is the envelope's and not a
      // decision: an Item belonging to none is still in the one it was captured
      // from, and the store is what tells every other Workspace it changed.
      workspaceId: item.workspaceId,
      itemId: item.id,
    };
    // A note read from its pasted link has the read and the texts written in
    // one change, so the device hears of it once ("Read pasted Teams links",
    // issue 1755); the texts land only where nobody has made them their own,
    // as any reading's do, which the store says as it writes.
    // A chat screenshot makes the Item a chat's only where no link made it another source's, and only where it showed a sender.
    const chat = read.proposal.chat;
    const chatRead =
      !fromLink && !web && chat !== null && chat.sender !== null && isAnOwnNote(item)
        ? {
            capturedFrom: { source: chat.app.id, sourceId: item.id, sender: chat.sender },
            capturedMessage: capturedMessageOfChat(chat, item.capturedMessage ?? '', texts.description),
          }
        : null;
    const sourceRead = fromLink ?? (web ? { capturedFrom: web.capturedFrom, capturedMessage: web.capturedMessage } : null) ?? chatRead;
    written = sourceRead
      ? await account
          .applyChange('read_pasted_link', { ...envelope, capturedFrom: sourceRead.capturedFrom, capturedMessage: sourceRead.capturedMessage, texts })
          .then((result) => ({ ...result, applied: result.textsWritten === true, readLanded: result.applied }))
      : { ...(await account.applyChange('propose_item_texts', { ...envelope, ...texts })), readLanded: false };
  } catch (error) {
    // The item went between the read above and this write. The same
    // not-worth-retrying case as above, arriving by the other door.
    if (error instanceof NotFoundInAccountError) {
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, {
          status: 'left-as-is',
          message: 'nothing was written: the item went while the note was being read',
        }),
      );
      return say(job.itemId, 'nothing was written: the item went while the note was being read');
    }
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
  // Where the note said it goes, read by a second call only where it said
  // anything, and settled by the server ("File a capture on the panels you
  // name, read from the spoken path", issue 1116).
  const whereSaid =
    read.proposal.place === null
      ? null
      : await whereTheNoteSays(account, ai, mayCall, item, read.proposal.place, {
          accountName: job.accountName,
          itemId: item.id,
          triggeredBy: job.triggeredBy ?? null,
        });
  // The fields the note stated, each set only where the person has not set it
  // and it holds nothing yet - decided by the store, independently of whether
  // the texts above landed ("Read a priority you say when you capture", issue
  // 1076) - and the Panels it named, filed on in the same act.
  let fieldsSet: FieldsSet;
  try {
    fieldsSet = await applyStatedFields(account, item, read.proposal, day, whereSaid);
  } catch (error) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
  // The Workspace the store settled the Item in, by name, for the history.
  const settledIn = whereSaid?.tree.find((workspace) => workspace.id === fieldsSet.workspaceId) ?? null;
  const panelsAsNamed = whereSaid?.tree.flatMap((w) => w.dashboards.flatMap((d) => d.panels)) ?? [];
  const textsOutcome = {
    titleAfter: written.applied ? writtenTexts.title : null,
    descriptionAfter: written.applied ? writtenTexts.description : null,
    message: written.applied
      ? `proposed in ${read.proposal.language}`
      : 'nothing was written: the texts are already edited',
    prioritySet: fieldsSet.priority ?? null,
    dueDateSet: fieldsSet.dueDate ?? null,
    workspaceSet: settledIn?.name ?? null,
    // The Panels it filed on, by the names they had when filed (issue 1117).
    panelsFiledOn: (fieldsSet.filedOnPanelIds ?? []).flatMap((id) => {
      const panel = panelsAsNamed.find((p) => p.id === id);
      return panel ? [panel.name] : [];
    }),
  };
  const fieldChanged = Object.keys(fieldsSet).length > 0;
  // Recorded the moment the texts settle, with the Panel as the item had it,
  // so nothing after this - the Panel write below, the queue - can leave the
  // row without what the texts did. The Panel step overwrites it whole.
  await recordHistory(() =>
    account.recordRewriteOutcome(attemptId, {
      ...textsOutcome,
      status: written.applied || fieldChanged ? 'rewritten' : 'left-as-is',
      proposedPanelId: topPanelSuggested(item)?.panelId ?? null,
    }),
  );
  // Which language it answered in, said out loud, because that is the rule
  // this prompt is most likely to break quietly and the only place a
  // deployment can be watched for it (issue 296, "The language rule needs a
  // structural answer").
  say(job.itemId, `proposed in ${read.proposal.language}`);
  // The two texts have just been replaced, so whatever was worked out about
  // what this Item means is about words nobody can see any more ("Flag a
  // captured note that says what another one already said", issue 407). The
  // same re-read an edit fires, from the other of the two things that rewrite
  // an Item's texts - and only where the write actually landed, so a
  // redelivered job whose proposal the store refused costs no second reading.
  if (written.applied) await enqueueReadingItsMeaning(env, job.accountName, job.itemId, job.triggeredBy);
  // What to do with it is proposed again from the words, Workspace and Panels
  // it now has, taking the place of the ask capture made (issue 1161) - asked
  // once everything below has landed, so the Panel proposal is never held up
  // behind it. A read that landed without the texts asks it too, since the
  // proposal reads where the Item came from and who sent it.
  const proposeAgain = async () => {
    const moved = fieldsSet.workspaceId !== undefined || (fieldsSet.filedOnPanelIds ?? []).length > 0;
    if (written.applied || written.readLanded || moved) await enqueueProposalForClaude(env, job.accountName, job.itemId, job.triggeredBy);
  };

  // Filed where the note said, as the person's own filing: the routing has
  // settled, so no Panel is proposed (the store withdrew any), and the rest of
  // the Workspace's Inbox is re-proposed as after a person's first filing
  // (issue 1116).
  const filedOn = fieldsSet.filedOnPanelIds ?? [];
  if (filedOn.length > 0) {
    // Where the Panels are, which the store filed on only because the Item is
    // there now - not `item.workspaceId`, read before the person may have
    // settled it there themselves. Never null once Panels are filed on.
    const filedIn = whereSaid?.workspaceId ?? item.workspaceId;
    say(job.itemId, `filed on ${filedOn.length} panel(s) the note named`);
    await enqueueRepropose(env, job.accountName, filedIn);
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        ...textsOutcome,
        status: 'rewritten',
        proposedPanelId: null,
        proposedPanelReason: null,
      }),
    );
    await proposeAgain();
    return;
  }

  // Where it could be filed is a job of its own, asked once everything above
  // has landed so the texts are never held up behind a second call, and read
  // against the Workspace the Item is in by then - which a note that named one
  // other than where it sat has moved it to ("Inbox filing suggestions: a waiting note only ever gets one Panel proposed").
  await enqueueSuggestFilings(env, job.accountName, job.itemId, job.triggeredBy, attemptId);
  await proposeAgain();
}

/**
 * Whether an Item is still an Own note, which a read may make another source's: typed in Cockpit, shared from the Android app
 * or captured over MCP, and holding no link of its own - `applyPastedLinkRead`'s own test.
 */
function isAnOwnNote(item: { source: string; sourceId: string | null; sourceLink: string | null }): boolean {
  return ((item.source === 'internal' && item.sourceId === null) || item.source === 'mcp') && item.sourceLink === null;
}

/**
 * What a chat screenshot's read keeps as the Item's captured message, as a Teams read keeps its message: the sender's
 * messages as the screenshot showed them, then the person's own words under the marker the prompt reads them by. Where the
 * model gave no messages the description it wrote stands in. Held to what a captured message may be.
 */
function capturedMessageOfChat(chat: ChatRead, words: string, description: string): string {
  const said = (chat.messages !== '' ? chat.messages : description).slice(0, 30_000);
  return (words === '' ? said : `${said}

${NOTE_MARKER_LINE}
${words}`).slice(0, 60_000);
}

/**
 * The day a note was captured on, on the calendar of whoever captured it
 * ("Read a due date you say when you capture, on your own calendar", issue
 * 1077): the instant it was captured, read in the zone it carried - or, where
 * it carried none this runtime can read (the Claude connector, a connector's
 * capture, an outbox entry kept before captures carried one, a zone the
 * browser knows and the Worker does not), in the zone of the account's most
 * recent capture that carried one this runtime can read. Null where there is
 * none: then no due date is asked for.
 */
async function captureDayOf(
  account: Account,
  item: { createdAt: string; capturedTimeZone: string | null },
): Promise<CaptureDay | null> {
  const own = captureDay(item.createdAt, item.capturedTimeZone);
  if (own !== null) return own;
  for (const zone of await account.recentCapturedTimeZones()) {
    const day = captureDay(item.createdAt, zone);
    if (day !== null) return day;
  }
  return null;
}

/**
 * The read of a pasted link written alone, where no reading of the note goes
 * with it - no key, the reading failed or proposed nothing, or the texts are
 * the person's already ("Read pasted Teams links", issue 1755). The title and
 * description become what a capture makes of the new captured message, unless
 * the person made them their own. Where it landed, what to do with it is asked
 * again, and what it means where its texts changed.
 */
async function writeThePastedLinkRead(
  env: Env,
  account: Account,
  job: CleanUpJob,
  item: { id: string; workspaceId: string },
  read: PastedLinkRead,
  texts?: ReadPastedLinkCommand['texts'],
): Promise<void> {
  let written;
  try {
    written = await account.applyChange('read_pasted_link', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: item.id,
      capturedFrom: read.capturedFrom,
      capturedMessage: read.capturedMessage,
      ...(texts ? { texts } : {}),
    });
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return;
    throw error;
  }
  if (!written.applied) return;
  // What it means is read from the title and description alone, so only where they changed.
  if (written.textsWritten) await enqueueReadingItsMeaning(env, job.accountName, job.itemId, job.triggeredBy);
  await enqueueProposalForClaude(env, job.accountName, job.itemId, job.triggeredBy);
}

/**
 * Sends the fields a note stated, where it stated any, and answers which the
 * store set - none where it stated nothing, where the person set each one
 * already, or where the item went while the note was being read, which the
 * Panel step after this notices and says for itself.
 */
async function applyStatedFields(
  account: Account,
  item: { id: string; workspaceId: string },
  proposal: NoteTexts,
  day: CaptureDay | null,
  whereSaid: PlaceResolved | null,
): Promise<FieldsSet> {
  // A date is taken only where the call was told the day it counts from.
  const dueDate = day === null ? null : proposal.dueDate;
  // A place only where the server found the names pointing to one; any other
  // name is ignored and nothing is created (issue 1116).
  const workspaceId = whereSaid?.workspaceId ?? null;
  const panelIds = whereSaid?.panelIds ?? [];
  if (proposal.priority === null && dueDate === null && workspaceId === null && panelIds.length === 0) return {};
  try {
    const written = await account.applyChange('propose_item_fields', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: item.id,
      ...(proposal.priority === null ? {} : { priority: proposal.priority }),
      ...(dueDate === null ? {} : { dueDate }),
      ...(workspaceId === null ? {} : { settleInWorkspaceId: workspaceId }),
      ...(panelIds.length === 0 ? {} : { fileOnPanelIds: panelIds }),
    });
    return written.fieldsSet ?? {};
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return {};
    throw error;
  }
}

/**
 * Where a note's place words point, among the Workspaces the capture may
 * reach - every live one for a capture to *Any workspace*, its own otherwise -
 * with the tree it was read against, for naming what settled ("File a capture
 * on the panels you name, read from the spoken path", issue 1116).
 *
 * **A call that fails, or an answer that is not a place, settles nothing**
 * rather than failing the attempt: the texts and fields beside it still land,
 * and the note stays in the Inbox with its usual proposal.
 */
async function whereTheNoteSays(
  account: Account,
  ai: NonNullable<ReturnType<typeof aiFor>>,
  mayCall: () => Promise<Admission>,
  item: { id: string; workspaceId: string; workspaceDecided: boolean },
  words: string,
  callFor: Parameters<typeof ai.resolvePlace>[2],
): Promise<(PlaceResolved & { tree: PlaceTreeWorkspace[] }) | null> {
  try {
    const tree = await account.placeTree(item.workspaceDecided ? item.workspaceId : null);
    if (tree.length === 0) return null;
    // A call the guest's day cannot pay for settles nothing, as one that failed does.
    const admission = await mayCall();
    if (!admission.admitted) return null;
    const read = await admission.run(() => ai.resolvePlace(words, tree, callFor));
    if (!('named' in read)) {
      say(item.id, `no place was read: ${read.discarded}`);
      return null;
    }
    return { ...resolveSpokenPath(tree, read.named), tree };
  } catch (error) {
    say(item.id, `no place was read: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Asks for a settled filing to re-propose the panel for the rest of its
 * Workspace's Inbox, without making the filing wait for it ("Re-propose the
 * rest of the inbox the moment you file one", issue 300) - the same shape as
 * `enqueueCleanUp` above, and the same guard: an environment with no key
 * queues nothing its consumer would only discard.
 */
export async function enqueueRepropose(env: Env, accountName: string, workspaceId: string): Promise<void> {
  // The guest's Inbox is not refreshed after a filing: its calls go to the notes it captures (the guest's model calls, `jobs/guest-model-calls.ts`).
  if (accountName === GUEST_ACCOUNT_NAME) return;
  await askForRefresh(
    env,
    accountName,
    panelsRefresh(workspaceId),
    (ask) => ({ kind: 're-propose-panels', accountName, workspaceId, ask }),
    `the refresh of workspace ${workspaceId}'s Inbox, asked for by a settled filing,`,
  );
}

/** Which refresh a Workspace's panel re-proposal is, to the record of asks: one per Workspace. */
function panelsRefresh(workspaceId: string): string {
  return `re-propose-panels:${workspaceId}`;
}

/**
 * Queues one refresh, delayed by the debounce window, and then records it as
 * the latest ask for that refresh ("Debounce the settle-triggered repropose
 * fan-out across a real time window", issue 582) - sent first and recorded
 * second, for the reason `isSuperseded` gives. Neither failing fails whatever
 * asked: the filing or the correction has already happened, and a refresh
 * lost or run twice is the whole cost.
 */
async function askForRefresh(
  env: Env,
  accountName: string,
  refresh: string,
  jobFor: (ask: RefreshAsk) => EnrichmentJob,
  whatWasAsked: string,
): Promise<void> {
  if (!hasClaudeKey(env)) return;
  const ask: RefreshAsk = { at: Date.now(), id: crypto.randomUUID() };
  try {
    await env.ENRICHMENT.send(jobFor(ask), {
      delaySeconds: debounceSecondsFor(env.REPROPOSE_DEBOUNCE_SECONDS),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `${whatWasAsked} was not queued: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
    return;
  }
  try {
    const account = await openAccount(env, accountName);
    await account.recordRefreshAsk(refresh, ask);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `${whatWasAsked} was queued and not recorded as the latest ask, so an earlier one may run as well: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * Whether a later ask has taken this refresh's place - checked once the
 * account is open and before anything is read, so a refresh that runs reads
 * the backlog as it stands then.
 */
async function aLaterAskTookItsPlace(account: Account, refresh: string, ask: RefreshAsk | undefined): Promise<boolean> {
  if (ask === undefined) return false;
  return isSuperseded(await account.latestRefreshAsk(refresh), ask);
}

/**
 * Runs one refresh: every unfiled Item of one Workspace with a captured note
 * gets its panel destination read again, against the history and recent
 * captures as they stand right now - which is what makes this worth firing
 * on every settle rather than only when the Inbox is opened, unbuilt as that
 * still is (`docs/routing-learning.md`, "The decision moments").
 *
 * **Only where it could be filed is re-read.** The two texts were settled on
 * the way in and nothing here calls `propose_item_texts` - `suggestFilings`
 * ranks the ways to file the note and nothing else ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037);
 * a second opinion on wording nobody asked for would be the app editing notes
 * at random.
 *
 * **One Item's failure does not cost the rest.** A refresh that fails costs
 * nothing - the Item keeps the proposal it had - so a rate limit or a
 * refusal on Item 3 of 10 is logged and the loop moves on to Item 4, rather
 * than the whole job being retried and Items 1 and 2 classified a second
 * time for nothing new.
 *
 * **Sequential, not parallel.** Nobody is waiting on the job as a whole. What
 * this actually buys is an ordering guarantee, not a rendering one: each
 * candidate is classified against whatever the previous one just wrote,
 * never against a state two writes are still in flight to produce. Rendering
 * is a separate matter the client's own 3-second poll already coarsens on
 * its own (`collectInvalidations`, `apps/api/src/accounts/events.ts`
 * collapses several changes to one Workspace into the latest), and a chip
 * only ever changing below wherever triage has reached is
 * `docs/routing-learning.md`, "Moment 3 in slow motion"'s own proposal for
 * the inbox-open trigger this job fires instead of - unimplemented
 * client-side, not a property this job's own ordering provides.
 */
export async function reproposePanels(env: Env, job: ReproposePanelsJob): Promise<void> {
  if (job.accountName === GUEST_ACCOUNT_NAME) {
    return sayForWorkspace(job.workspaceId, 'nothing was refreshed: the guest account is not refreshed after a filing');
  }
  const ai = aiFor(env);
  if (!ai) return sayForWorkspace(job.workspaceId, `nothing was refreshed: ${noClaudeKeyBecause(env)}`);

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) {
      return sayForWorkspace(job.workspaceId, 'nothing was refreshed: the account is no longer in the register');
    }
    throw error;
  }

  if (await aLaterAskTookItsPlace(account, panelsRefresh(job.workspaceId), job.ask)) {
    return sayForWorkspace(job.workspaceId, 'nothing was refreshed yet: a later filing queued the refresh that will');
  }

  const waiting = await account.unfiledItemsInWorkspace(job.workspaceId);
  if (waiting.length === 0) return sayForWorkspace(job.workspaceId, 'nothing was waiting to be refreshed');

  // Only the Items a filing since the previous refresh could have changed, at
  // most the 20 most recently captured; the rest keep the proposal they have
  // ("Cut what cleaning up a captured note costs", issue 887). **The run's
  // time is taken before the filings are read**, so one made while this runs
  // is weighed again next time rather than by nobody. **It is recorded only
  // where no call failed**, so the filings a failed call was weighing are
  // weighed again by the next refresh rather than dropped. A filing's time is
  // the client's (`decidedAt` is the change's `issuedAt`), which is why
  // finding no filing at all reads every candidate (`itemsToReadAgain`).
  const startedAt = new Date().toISOString();
  const refresh = panelsRefresh(job.workspaceId);
  const previousRun = await account.lastRefreshRan(refresh);
  const meanings = await account.meaningsForRefresh(
    job.workspaceId,
    previousRun,
    waiting.map((candidate) => candidate.id),
    EMBEDDING_MODEL,
  );
  const chosen = new Set(itemsToReadAgain(meanings.candidates, meanings.filings));
  const candidates = waiting.filter((candidate) => chosen.has(candidate.id));
  const recordThatItRan = async () => {
    try {
      await account.recordRefreshRan(refresh, startedAt);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: `workspace ${job.workspaceId}'s refresh ran and was not recorded as having, so the next also weighs the filings this one did: ${
            error instanceof Error ? error.message : String(error)
          }`,
        }),
      );
    }
  };
  if (candidates.length === 0) {
    await recordThatItRan();
    return sayForWorkspace(job.workspaceId, 'nothing waiting is close to what was filed, so nothing was refreshed');
  }

  let aCallFailed = false;
  for (const candidate of candidates) {
    // Queued before the model is asked, for the same reason and with the same
    // fresh id every time: every call this refresh pays for is a row in the
    // history ("Give reproposePanels the same rewrite-history logging
    // reproposeTexts already had", issue 581).
    const attemptId = crypto.randomUUID();
    try {
      await recordHistory(() =>
        account.queueRewriteAttempt({
          id: attemptId,
          tenantId: job.accountName,
          workspaceId: candidate.workspaceId,
          itemId: candidate.id,
          titleBefore: candidate.title,
          descriptionBefore: candidate.description,
          looksAt: 'panel',
          panelBeforeId: topPanelSuggested(candidate)?.panelId ?? null,
          attemptedAt: new Date().toISOString(),
        }),
      );

      // Panels, similar notes and open Items are each read fresh, and against the
      // candidate's own Workspace rather than the one this refresh was
      // triggered from - an Item still undecided between Workspaces is read
      // exactly as `cleanUpACapturedNote` reads it, not as if it already
      // belonged where the settle that triggered this happened to be.
      // Nothing retries a refresh, so a failed call leaves the list a note has, and gives Guesses only to one with none yet.
      const suggested = await suggestFilingsFor(
        account,
        ai,
        async () => NOT_COUNTED,
        candidate,
        { accountName: job.accountName, itemId: candidate.id, triggeredBy: 'panel-settled' },
        candidate.filingSuggestions === null,
      );
      // The Panel the item carries now where the list landed, and the one it started with where it did not: never one it was refused.
      const carried = await account.item(candidate.id);
      const was = topPanelSuggested(candidate)?.panelId ?? null;
      const panelNow = suggested.landed ? (topPanelSuggested(carried ?? { filingSuggestions: null })?.panelId ?? null) : was;
      const changed = suggested.landed && panelNow !== was;
      const message = !suggested.landed
        ? suggested.message
        : panelNow === null && was !== null
          ? 'withdrew the panel proposed before: nothing fits any more'
          : changed
            ? 'proposed a panel'
            : suggested.message;
      // The texts are never written here, so `titleAfter` and
      // `descriptionAfter` stay empty: a withdrawal is a change too, recorded
      // as one with no Panel named.
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, {
          status: changed ? 'rewritten' : 'left-as-is',
          proposedPanelId: panelNow,
          proposedPanelReason: panelNow === null ? null : (topPanelSuggested(carried ?? { filingSuggestions: null })?.reason ?? null),
          message,
        }),
      );
      say(candidate.id, message);
    } catch (error) {
      // Worth trying again another time, but not worth losing the rest of
      // this refresh over: the queue's own retry is for the whole job, and a
      // model that was rate-limited on Item 3 will be rate-limited on Items
      // 4 through N too, redelivered or not.
      aCallFailed = true;
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, {
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      console.error(
        JSON.stringify({
          level: 'error',
          message: `item ${candidate.id} was not refreshed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        }),
      );
    }
  }
  if (!aCallFailed) await recordThatItRan();
}

/**
 * Asks for a waiting note's filing suggestions to be worked out, without making
 * the capture wait for them ("Inbox filing suggestions: a waiting note only
 * ever gets one Panel proposed", issue 2037). Not debounced: one is asked for
 * per clean-up, and a job run twice writes one list, the second replacing the
 * first. **A queue that will not take the message loses the suggestions, not
 * the note**, as for `enqueueCleanUp`: logged and swallowed.
 */
export async function enqueueSuggestFilings(
  env: Env,
  accountName: string,
  itemId: string,
  triggeredBy?: Trigger | undefined,
  attemptId?: string,
): Promise<void> {
  if (!hasClaudeKey(env)) return;
  const job: EnrichmentJob = { kind: 'suggest-filings', accountName, itemId, attemptId, triggeredBy };
  try {
    await env.ENRICHMENT.send(job);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `item ${itemId} was not queued for filing suggestions: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }
}

/**
 * Works out the ranked ways one waiting note could be filed and stores them on
 * it, replacing the list it had (`suggest-a-filing.v2`).
 *
 * **A decision is a return and a failure is a throw**, as `cleanUpACapturedNote`
 * splits them: no key, an Item gone, finished with, dismissed or already on a
 * Panel and the guest's day spent all end quietly with the Item keeping the
 * list it had; a call that fails or answers outside the schema leaves the
 * lookup's Guesses and throws, to be retried.
 */
export async function suggestFilings(env: Env, job: SuggestFilingsJob): Promise<void> {
  const ai = aiFor(env);
  if (!ai) return say(job.itemId, `nothing was suggested: ${noClaudeKeyBecause(env)}`);

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return say(job.itemId, 'nothing was suggested: the account is no longer in the register');
    throw error;
  }
  const item = await account.item(job.itemId);
  if (!item) return say(job.itemId, 'nothing was suggested: no such item in this account');
  if (!item.capturedMessage) return say(job.itemId, 'nothing was suggested: the item has no captured note');
  if (!couldStillBeActedOn(item)) return say(job.itemId, 'nothing was suggested: the item is finished with or dismissed');
  // Filed already, by hand or on the Panels the note named: the question is answered.
  if (await account.itemIsFiled(item.id)) return say(job.itemId, 'nothing was suggested: the item is on a panel or inside another item already');

  // A capture's clean-up made the row this belongs on; anything else makes one of its own.
  const ownRow = job.attemptId === undefined;
  const attemptId = job.attemptId ?? crypto.randomUUID();
  if (ownRow) {
    await recordHistory(() =>
      account.queueRewriteAttempt({
        id: attemptId,
        tenantId: job.accountName,
        workspaceId: item.workspaceId,
        itemId: item.id,
        titleBefore: item.title,
        descriptionBefore: item.description,
        looksAt: 'panel',
        panelBeforeId: topPanelSuggested(item)?.panelId ?? null,
        attemptedAt: new Date().toISOString(),
      }),
    );
  }
  try {
    const suggested = await suggestFilingsFor(
      account,
      ai,
      () => admitCall(env, job.accountName, account),
      { ...item, capturedMessage: item.capturedMessage },
      { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null },
      // The queue retries this job, and a later answer replaces the Guesses.
      true,
    );
    const carried = suggested.landed ? await account.item(item.id) : null;
    const before = topPanelSuggested(item)?.panelId ?? null;
    const changed = carried !== null && (topPanelSuggested(carried)?.panelId ?? null) !== before;
    // The clean-up's own row keeps what it settled and gains the Panel only where one landed.
    if (ownRow || carried !== null) {
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, {
          status: changed ? 'rewritten' : 'left-as-is',
          ...(ownRow ? { message: suggested.message } : { onlyThePanel: true, message: null }),
          proposedPanelId: carried ? (topPanelSuggested(carried)?.panelId ?? null) : before,
          proposedPanelReason: carried ? (topPanelSuggested(carried)?.reason ?? null) : null,
        }),
      );
    }
    say(job.itemId, suggested.message);
  } catch (error) {
    if (ownRow) {
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, { status: 'failed', message: error instanceof Error ? error.message : String(error) }),
      );
    }
    throw error;
  }
}

/**
 * Works out one note's ways to be filed and stores them, shared by the job a
 * capture queues and a settled filing's refresh of the rest of an Inbox
 * ("Inbox filing suggestions: the suggestion ignores where similar notes sit
 * and what Panels hold", issue 2128).
 *
 * Read fresh, against the Workspace the note is in (`filingContext`): its
 * Panels with their Dashboards and what they hold, the notes most like it with
 * where they sit and the lookup's ranking, the 40 open Items nearest it. Then
 * the shared step (`workOutFilings`). **With nothing to file it on or under, no
 * call is made** and an empty list is stored, so a list left standing for what
 * has since gone is withdrawn. A call the guest's day cannot pay for stores
 * nothing and leaves the list the note had. **A call that fails, or answers
 * outside the schema, throws**, and where `guessOnFailure` says so first
 * stores the lookup's ranking as Guesses: the capture's job, which the queue
 * retries so a later answer replaces them, and a refresh only for a note with
 * no list yet, since nothing retries a refresh. With no ranking (the note has
 * no reading yet) nothing is stored. `landed` says whether the store
 * was written to; what the store then drops as undoable is its own to decide
 * (`suggestionsThatCouldBeDone`).
 */
async function suggestFilingsFor(
  account: Account,
  ai: NonNullable<ReturnType<typeof aiFor>>,
  mayCall: () => Promise<Admission>,
  note: { id: string; workspaceId: string; capturedMessage: string; title: string; description: string | null },
  callFor: Parameters<typeof ai.suggestFilings>[2],
  guessOnFailure: boolean,
): Promise<{ landed: boolean; message: string }> {
  const context = await account.filingContext(note.id, note.workspaceId, EMBEDDING_MODEL);
  const store = async (suggestions: FilingSuggestion[]) => {
    try {
      const written = await account.applyChange('propose_filing_suggestions', {
        commandId: crypto.randomUUID(),
        issuedAt: new Date().toISOString(),
        workspaceId: note.workspaceId,
        itemId: note.id,
        suggestions,
      });
      return written.applied ? null : 'the item was filed, put inside another item, or finished while it was being read';
    } catch (error) {
      if (error instanceof NotFoundInAccountError) return 'the item went while it was being read';
      throw error;
    }
  };
  // Said of what the store kept, which can be less than what the model offered.
  const report = async (refused: string | null) => {
    if (refused !== null) return { landed: false, message: `nothing was suggested: ${refused}` };
    const count = (await account.item(note.id))?.filingSuggestions?.length ?? 0;
    return { landed: true, message: count === 0 ? 'nothing fits: no suggestions' : `suggested ${count} way(s) to file it` };
  };

  // No Panel to offer: nothing could lead the list (`settleFilings`), so no call is made.
  if (context.panels.length === 0) return report(await store([]));

  const admission = await mayCall();
  if (!admission.admitted) return { landed: false, message: `nothing was suggested: ${admission.why}` };
  const worked = await workOutFilings(context, () => admission.run(() => ai.suggestFilings(note, context, callFor)));
  if (!worked.answered) {
    if (guessOnFailure && worked.guess.length > 0) await store(worked.guess);
    throw worked.error;
  }
  return report(await store(worked.suggestions));
}

/**
 * Asks for what to do with one Item to be proposed again, without making
 * whatever changed it wait ("Propose what to do with each item before you
 * look", issue 1161): on capture, when its words are rewritten - by the person
 * or by the clean-up - and when it is filed. Debounced per Item by
 * `askForRefresh`, which also queues nothing without a key.
 */
export async function enqueueProposalForClaude(
  env: Env,
  accountName: string,
  itemId: string,
  triggeredBy?: Trigger | undefined,
): Promise<void> {
  await askForRefresh(
    env,
    accountName,
    claudeProposalRefresh(itemId),
    (ask) => ({ kind: 'propose-for-claude', accountName, itemId, ask, triggeredBy }),
    `the proposal for item ${itemId}`,
  );
}

/**
 * Asks for the open Items a newly remembered sentence may fit to be proposed
 * for again ("Remember an edit as a sentence you confirm", issue 1163): those
 * from the same kind of source, in its Workspace where it names one, the newest
 * `ITEMS_PROPOSED_AGAIN` of them. **The rest are untouched**, and each ask goes
 * through the same debounced queue as any other, so a long Inbox is redone
 * behind the work already there rather than all at once.
 */
export async function enqueueProposalsForSentence(
  env: Env,
  accountName: string,
  sourceKind: string,
  workspaceId: string | null,
): Promise<void> {
  if (!hasClaudeKey(env) || accountName === GUEST_ACCOUNT_NAME) return;
  const account = await openAccount(env, accountName);
  for (const itemId of await account.openItemsASentenceMayFit(sourceKind, workspaceId)) {
    await enqueueProposalForClaude(env, accountName, itemId, 'sentence-remembered');
  }
}

/** Which refresh an Item's proposal is, to the record of asks: one per Item. */
function claudeProposalRefresh(itemId: string): string {
  return `propose-for-claude:${itemId}`;
}

/**
 * Proposes what to do with one Item and writes it onto the Item, replacing what
 * it carried ("Propose what to do with each item before you look", issue 1161).
 *
 * **A decision is a return and a failure is a throw**, as `cleanUpACapturedNote`
 * splits them: the guest's day spent, no key, a later ask, an Item gone, finished with or
 * dismissed, and an answer that will not validate all end quietly with the Item
 * keeping what it had; only the call itself is left to throw and be retried.
 */
export async function proposeForClaude(env: Env, job: ProposeForClaudeJob): Promise<void> {
  const ai = aiFor(env);
  if (!ai) return say(job.itemId, `nothing was proposed: ${noClaudeKeyBecause(env)}`);

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) {
      return say(job.itemId, 'nothing was proposed: the account is no longer in the register');
    }
    throw error;
  }
  if (await aLaterAskTookItsPlace(account, claudeProposalRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'nothing was proposed yet: a later change queued the proposal that will');
  }

  // Read as it stands now, so a change made while this waited is what is read.
  const item = await account.item(job.itemId);
  if (!item) return say(job.itemId, 'nothing was proposed: no such item in this account');
  if (!couldStillBeActedOn(item)) return say(job.itemId, 'nothing was proposed: the item is finished with or dismissed');

  // The past sends closest to it are found by what it means, as read for duplicates.
  const context = await account.claudeProposalContext(item.id, EMBEDDING_MODEL);
  // Asked for once the Item is known to be worth a call, and before it (the guest's model calls, `jobs/guest-model-calls.ts`).
  const admission = await admitCall(env, job.accountName, account);
  if (!admission.admitted) return say(job.itemId, `nothing was proposed: ${admission.why}`);
  const read = await admission.run(() => ai.proposeForClaude(
    {
      title: item.title,
      description: item.description,
      // Where it came from by the name the row shows; a note captured here is from nowhere.
      source: item.source === 'internal' ? null : (sourceNames(env)[item.source] ?? item.source),
      sender: item.sender,
      workspace: context.workspace,
      filedOn: context.filedOn,
    },
    context.folders,
    context.pastSends,
    context.remembered,
    { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null },
  ));
  if (!('proposals' in read)) return say(job.itemId, `nothing was proposed: ${read.discarded}`);
  // Asked again once the answer is in, because `madeFrom` cannot tell: the
  // clean-up's rewrite and a filing leave `updatedAt` alone, so a later ask
  // that ran while this one waited on the model would be written over.
  if (await aLaterAskTookItsPlace(account, claudeProposalRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'nothing was written: a later change queued the proposal that will');
  }

  let written;
  try {
    written = await account.applyChange('propose_item_for_claude', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: item.id,
      proposals: read.proposals,
      madeFrom: item.updatedAt,
      // Counted as used once the proposal is written, not before (issue 1163).
      ...(context.remembered.length > 0 ? { usedSentenceIds: context.remembered.map((one) => one.id) } : {}),
    });
  } catch (error) {
    if (error instanceof NotFoundInAccountError) {
      return say(job.itemId, 'nothing was written: the item went while it was being read');
    }
    throw error;
  }
  if (written.applied) return say(job.itemId, `proposed ${read.proposals.map((one) => one.destination).join(', ')}`);
  // Asked again, because most changes that move `updatedAt` - a priority, a
  // due date, a start - queue no proposal of their own, and the Item would
  // otherwise keep none. One finished with or dismissed since ends the next
  // run before the model is called.
  say(job.itemId, 'nothing was written: the item changed while it was being read, so it is asked again');
  await enqueueProposalForClaude(env, job.accountName, job.itemId, job.triggeredBy);
}

/**
 * Asks for an Item's two texts to be read for what they mean, without making
 * whoever wrote them wait for it ("Flag a captured note that says what another
 * one already said", issue 407).
 *
 * **Gated on being able to read meaning at all, and on nothing else.**
 * `enqueueCleanUp` above returns early without a Claude key; an environment
 * that cannot clean a note up must still flag duplicates, so this asks
 * `canReadMeaning` instead - which is the AI binding, separately configured
 * and separately absent.
 *
 * **A queue that will not take the message loses the flagging, not the note**,
 * exactly as above: capture may never fail for a reason the person capturing
 * cannot act on, and an edit that saved must not report a failure because a
 * follow-up could not be queued.
 */
export async function enqueueReadingItsMeaning(
  env: Env,
  accountName: string,
  itemId: string,
  triggeredBy?: Trigger | undefined,
): Promise<void> {
  if (!canReadMeaning(env)) return;

  const job: EnrichmentJob = { kind: 'read-what-a-note-means', accountName, itemId, triggeredBy };
  try {
    await env.ENRICHMENT.send(job);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `item ${itemId} was not queued to be read for what it means: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * Reads one Item's two texts for what they mean, and has the account work out
 * which of its other Items say the same thing ("Flag a captured note that says
 * what another one already said", issue 407).
 *
 * **A decision is a return and a failure is a throw**, the same split
 * `cleanUpACapturedNote` above makes and for the same reason: an Item nobody
 * can read must not be delivered for ever, and a model call that failed must
 * be. So an environment with nothing to read meaning with, an Item that has
 * gone, one finished with or dismissed since it was queued, an account no
 * longer in the register and a note with nothing in it all end here quietly;
 * only the call itself is left to throw.
 */
export async function readWhatANoteMeans(env: Env, job: ReadWhatItMeansJob): Promise<void> {
  const embeddings = embeddingsFor(env);
  if (!embeddings) {
    return say(job.itemId, 'nothing was read: this environment cannot read what a note means');
  }

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) {
      return say(job.itemId, 'nothing was read: the account is no longer in the register');
    }
    throw error;
  }

  // Read fresh rather than carried on the message, so an Item edited again
  // while this waited is read as it now stands - and one dealt with in the
  // meantime costs no call at all.
  const item = await account.item(job.itemId);
  if (!item) return say(job.itemId, 'nothing was read: no such item in this account');

  const said = whatAnItemSays(item);
  // An Item whose Title and Description are empty or only whitespace has
  // nothing to mean. Asking anyway spends a call to be told so, and would pair
  // every such Item with every other - so nothing is read, and whatever it
  // meant while it still said something is forgotten along with the marks built
  // on it, rather than left standing over words nobody can see any more. This
  // runs before the dismissed/finished check below: a note emptied and then
  // dismissed or completed before this job ran must still lose its stale mark.
  if (!said) {
    await account.forgetWhatAnItemMeans(job.itemId);
    return say(job.itemId, 'nothing was read: the item has nothing written on it');
  }
  // A note is dismissed rather than erased, so it is still here to be read -
  // and reading it would spend a call on a note nothing can draw a mark on
  // (`listDuplicatesInWorkspace`, accounts/repo.ts, leaves it out either way).
  // One finished with is the same case by the same rule.
  if (!couldStillBeActedOn(item)) {
    return say(job.itemId, 'nothing was read: the item is finished with or dismissed');
  }

  // The guest's reading is one of its day's calls, asked for before it is made
  // (the guest's model calls, `jobs/guest-model-calls.ts`); the stand-in is no paid call. A reading refused leaves no mark
  // standing over words that have changed, as an empty Item does.
  const admission = env.EMBEDDINGS_STAND_IN === 'true' ? NOT_COUNTED : await admitCall(env, job.accountName, account);
  if (!admission.admitted) {
    await account.forgetWhatAnItemMeans(job.itemId);
    return say(job.itemId, `nothing was read: ${admission.why}`);
  }
  const reading = await admission.run(() =>
    embeddings.readMeaning(asFarAsItReads(said), {
      accountName: job.accountName,
      itemId: job.itemId,
      triggeredBy: job.triggeredBy ?? null,
    }),
    // Workers AI's failures say nothing of whether a reading was billed.
    NEVER_GIVEN_BACK,
  );
  const remembered = await account.rememberWhatAnItemMeans(job.itemId, EMBEDDING_MODEL, reading);
  say(
    job.itemId,
    remembered === 'remembered'
      ? 'read, and compared against the rest of the account'
      : 'nothing was written: the item went while it was being read',
  );
}

/** One line in the logs, saying what happened and to which item/workspace/account. */
function sayAbout(label: string, id: string, what: string): void {
  console.info(JSON.stringify({ level: 'info', message: `${what} (${label} ${id})` }));
}

/** One line in the logs, saying which item and what happened to it. */
function say(itemId: string, what: string): void {
  sayAbout('item', itemId, what);
}

/** One line in the logs, saying which workspace's refresh and what happened to it. */
function sayForWorkspace(workspaceId: string, what: string): void {
  sayAbout('workspace', workspaceId, what);
}


/**
 * Ends a queued `rewrite-story` job: the parent story is gone ("Parent story: Claude rewrites a parent's description from its children…", issue 2084),
 * so one queued before the release that removed it makes no Claude call and
 * writes nothing.
 */
export async function endRewriteStory(job: RewriteStoryJob): Promise<void> {
  say(job.itemId, 'no story was written: the parent story is gone');
}

/**
 * Asks for a Merge's description to be written from what its originals said,
 * behind the answer ("Faithful text", issue 2042). Debounced per Item.
 */
export async function enqueueMergeRewrite(env: Env, accountName: string, itemId: string, asked?: RewriteMergeJob['asked']): Promise<void> {
  await askForRefresh(
    env,
    accountName,
    mergeRefresh(itemId),
    (ask) => ({ kind: 'rewrite-merge', accountName, itemId, ask, triggeredBy: 'story-changed', ...(asked ? { asked } : {}) }),
    `the rewrite of the description of the merged item ${itemId}`,
  );
}

/** Which refresh a Merge's description is, to the record of asks: one per merged Item. */
function mergeRefresh(itemId: string): string {
  return `rewrite-merge:${itemId}`;
}

/**
 * Writes a Merge's description from what its originals said ("Faithful text",
 * issue 2042): it replaces the stitched description while that is still
 * Claude's, and is dropped once it is the person's, with no Review. **A decision
 * is a return and a failure is a throw**, as `proposeForClaude` splits them.
 */
export async function rewriteMerge(env: Env, job: RewriteMergeJob): Promise<void> {
  const ai = aiFor(env);
  if (!ai) return say(job.itemId, `no merged text was written: ${noClaudeKeyBecause(env)}`);

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) {
      return say(job.itemId, 'no merged text was written: the account is no longer in the register');
    }
    throw error;
  }
  if (await aLaterAskTookItsPlace(account, mergeRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'no merged text was written yet: a later change queued the rewrite that will');
  }

  const sources = await account.storySources(job.itemId, STORY_CHILDREN_READ);
  if (!sources) return say(job.itemId, 'no merged text was written: the item is gone');
  // Asked for by a Merge into it: yours or not, but only the description it was asked about, so an edit since stays.
  if (job.asked && (sources.description ?? null) !== job.asked.replacing) {
    return say(job.itemId, 'no merged text was written: the description was edited since the merge');
  }
  // Yours already: the stitched text stays, and nothing is spent.
  if (!job.asked && sources.textsSettled) return say(job.itemId, "no merged text was written: the description is the person's own");
  if (sources.left.length === 0) return say(job.itemId, 'no merged text was written: the originals left no words');
  // More than the brief can carry: a rewrite would leave out what it cannot see, so the stitched text, which holds every word, stays.
  if (
    sources.leftInAll > sources.left.length ||
    sources.left.some((word) => word.trim().length > STORY_CHILD_TEXT_READ) ||
    // What it says now ends with what the person added while merging, which no original holds: a cut would lose it.
    // Where it ends with an original's own words there is no note, so a long Merge of long notes still reads. Not for a
    // Merge into an Item: its description now always ends with the merged words ("Merge into an Item: the merged words
    // show only on the Details tab…", issue 2159), and what comes before them is the person's own, which a cut would lose.
    ((sources.description?.trim().length ?? 0) > STORY_PARENT_TEXT_READ &&
      (job.asked !== undefined || !sources.left.some((word) => asRead(sources.description ?? '').endsWith(asRead(word)))))
  ) {
    return say(job.itemId, 'no merged text was written: there is more than one call can read, so the stitched text stays');
  }
  const admission = await admitCall(env, job.accountName, account);
  if (!admission.admitted) return say(job.itemId, `no merged text was written: ${admission.why}`);
  const written = await admission.run(() =>
    ai.mergeItems(
      { title: sources.title, description: sources.description, words: sources.left, held: sources.leftInAll },
      { accountName: job.accountName, itemId: job.itemId, triggeredBy: job.triggeredBy ?? null },
    ),
  );
  if (!('description' in written)) return say(job.itemId, `no merged text was written: ${written.discarded}`);
  if (await aLaterAskTookItsPlace(account, mergeRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'nothing was written: a later change queued the rewrite that will');
  }
  try {
    const result = await account.applyChange('propose_story', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: sources.workspaceId,
      itemId: job.itemId,
      story: written.description,
      ...(job.asked ? { asked: job.asked } : {}),
    });
    say(job.itemId, result.applied ? 'wrote the merged text' : "the merged text already said so, or the description is the person's own");
    // A description replaced is new words, so what they mean and what to do with the Item are read again, as after a clean-up.
    if (result.applied && result.textsWritten) {
      await enqueueReadingItsMeaning(env, job.accountName, job.itemId, job.triggeredBy ?? 'story-changed');
      await enqueueProposalForClaude(env, job.accountName, job.itemId, 'item-changed');
    }
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return say(job.itemId, 'nothing was written: the item went while it was being read');
    throw error;
  }
}

/**
 * Queues one description-only rewrite for each Item the Split left, as a Split with its tidy ticked asks ("Split: the new Items keep their
 * fragments exactly as cut…", issue 2120): the words the Split left are recorded as the row of what Cockpit changed
 * the tidy is, which the job later writes only against. **The words are the ones the Split left, handed in by the route that applied it**
 * and not read now, so an Undo that came first (or comes after) has changed them and the job writes nothing. An Item with no words is
 * left out, and where there is no key the row says so and nothing is queued, as a capture's does. A queue that will not take the
 * message settles its row as failed, and costs the Split nothing: the text stays as cut. **One read of one Item each** (for its title and
 * Workspace), never a scan.
 */
export async function enqueueDescriptionTidies(
  env: Env,
  accountName: string,
  left: readonly { itemId: string; description: string | null }[],
  triggeredBy: Trigger,
): Promise<void> {
  const hasKey = hasClaudeKey(env);
  let account;
  try {
    account = await openAccount(env, accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return;
    console.error(JSON.stringify({ level: 'error', message: `the descriptions of a Split were not queued to be tidied: ${error instanceof Error ? error.message : String(error)}` }));
    return;
  }
  // The original is the first, and its job asks that a new Item of the Split still stands when it runs.
  const splitInto = left.slice(1).map((one) => one.itemId);
  for (const [at, { itemId, description }] of left.entries()) {
    try {
      const item = await account.item(itemId);
      if (!item || item.deletedAt !== null || !description?.trim()) continue;
      // A part holding no words has its title for them: nothing there to tidy.
      if (at > 0 && description.trim() === item.title.trim()) continue;
      const attemptId = crypto.randomUUID();
      await account.queueRewriteAttempt({
        id: attemptId,
        tenantId: accountName,
        workspaceId: item.workspaceId,
        itemId,
        titleBefore: item.title,
        descriptionBefore: description,
        looksAt: 'description',
        panelBeforeId: null,
        attemptedAt: new Date().toISOString(),
      });
      if (!hasKey) {
        await recordHistory(() => account.recordRewriteOutcome(attemptId, { status: 'left-as-is', message: `nothing was tidied: ${noClaudeKeyBecause(env)}` }));
        continue;
      }
      const job: EnrichmentJob = { kind: 'tidy-a-description', accountName, itemId, attemptId, ...(at === 0 && splitInto.length > 0 ? { splitInto } : {}), triggeredBy };
      try {
        await env.ENRICHMENT.send(job);
      } catch (error) {
        await recordHistory(() =>
          account.recordRewriteOutcome(attemptId, { status: 'failed', message: error instanceof Error ? error.message : String(error) }),
        );
        console.error(JSON.stringify({ level: 'error', message: `item ${itemId} was split but its description was not queued to be tidied: ${error instanceof Error ? error.message : String(error)}` }));
      }
    } catch (error) {
      // A store that hiccups on one Item leaves that Item's text as cut and the rest still queued.
      console.error(JSON.stringify({ level: 'error', message: `item ${itemId} was split but its description was not queued to be tidied: ${error instanceof Error ? error.message : String(error)}` }));
    }
  }
}

/**
 * Tidies one Item's description after a Split, behind the answer ("Split: the new Items keep their fragments exactly as cut…",
 * issue 2120). **Written only if the description is still what it was when the tidy was queued**, so a word typed since, or an
 * Undo, is never written over; the title is never touched, and the row of what Cockpit changed says what happened either way.
 * **A decision is a return and a failure is a throw**, as `rewriteMerge` splits them.
 */
export async function tidyADescription(env: Env, job: TidyDescriptionJob): Promise<void> {
  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return say(job.itemId, 'no text was tidied: the account is no longer in the register');
    throw error;
  }
  /** Settles the row, never over one that already says the words were tidied: a redelivery of a tidy that landed finds them changed. */
  const settle = (status: 'left-as-is' | 'failed', message: string) =>
    recordHistory(() => account.recordRewriteOutcome(job.attemptId, { status, message, unlessRewritten: true }));
  const leave = async (why: string) => {
    await settle('left-as-is', `nothing was tidied: ${why}`);
    say(job.itemId, `no text was tidied: ${why}`);
  };

  const ai = aiFor(env);
  if (!ai) return leave(noClaudeKeyBecause(env));

  // The one row this was queued as holds the words it was asked about: one Item's attempts, never the account's.
  const attempt = (await account.rewriteHistoryForItem(job.itemId)).find((row) => row.id === job.attemptId);
  if (!attempt) return say(job.itemId, 'no text was tidied: the attempt is not recorded');
  if (attempt.status === 'rewritten') return say(job.itemId, 'no text was tidied: it was tidied already');
  const was = attempt.descriptionBefore;
  if (was === null || was.trim() === '') return leave('there were no words');
  const item = await account.item(job.itemId);
  if (!item || item.deletedAt !== null) return leave('the item is gone');
  if ((item.description ?? null) !== was) return leave('the description was changed since the Split');
  // More than one call can read: a rewrite would leave out what it cannot see, so the words stay as cut.
  if (was.length > TIDY_TEXT_READ) return leave('there is more than one call can read, so the text stays as cut');
  // An Undo of the Split that left the original's words as they were: no new Item stands, and nothing of this Split is left to tidy.
  if (job.splitInto) {
    let stands = false;
    for (const id of job.splitInto) {
      const one = await account.item(id);
      if (one && one.deletedAt === null) {
        stands = true;
        break;
      }
    }
    if (!stands) return leave('the Split was undone');
  }

  const admission = await admitCall(env, job.accountName, account);
  if (!admission.admitted) return leave(admission.why);
  let written;
  try {
    written = await admission.run(() =>
      ai.tidyADescription({ title: item.title, description: was }, { accountName: job.accountName, itemId: job.itemId, triggeredBy: job.triggeredBy ?? null }),
    );
  } catch (error) {
    await settle('failed', error instanceof Error ? error.message : String(error));
    throw error;
  }
  if (!('description' in written)) return leave(written.discarded);
  try {
    const result = await account.applyChange('tidy_description', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: job.itemId,
      was,
      description: written.description,
      attemptId: job.attemptId,
    });
    if (!result.applied) return leave('the description changed while Claude was reading it, or it already said so');
    say(job.itemId, 'tidied the description');
    // New words: what they mean and what to do with the Item are read again, as after a clean-up.
    if (result.textsWritten) {
      await enqueueReadingItsMeaning(env, job.accountName, job.itemId, job.triggeredBy ?? 'split-in-app');
      await enqueueProposalForClaude(env, job.accountName, job.itemId, 'item-changed');
    }
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return leave('the item went while it was being read');
    throw error;
  }
}

/**
 * Settles a rewrite that wrote nothing, as a logged change, so the stream announces it: the Item is the same, so nothing else would
 * tell a tab reading *Rewriting…* ("Item form: a description can't be rewritten once words were added at its end…", issue 2160).
 * Never over a row that says the words were rewritten. An Item that cannot be found settles the row without the announcement.
 */
async function settleARewrite(account: Account, itemId: string, attemptId: string, status: 'left-as-is' | 'failed', message: string): Promise<void> {
  await recordHistory(async () => {
    const held = await account.item(itemId);
    if (!held) return account.recordRewriteOutcome(attemptId, { status, message, unlessRewritten: true });
    return account.applyChange('settle_a_rewrite', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: held.workspaceId,
      itemId,
      attemptId,
      status,
      message: message.slice(0, 1000),
    });
  });
}

/**
 * Queues the job that rewrites one Item's description, for a row of what Cockpit changed already opened for it ("Item form: a
 * description can't be rewritten once words were added at its end…", issue 2160). Where there is no key the row says so and
 * nothing is queued; a queue that will not take the message settles the row as failed, and costs the description nothing.
 * **Everything the job needs is the row**, so the route that opens it (the form's ask today) is the only thing that differs.
 */
export async function enqueueDescriptionRewrite(env: Env, accountName: string, itemId: string, attemptId: string, triggeredBy: Trigger): Promise<void> {
  let account;
  try {
    account = await openAccount(env, accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return;
    console.error(JSON.stringify({ level: 'error', message: `the description of item ${itemId} was not queued to be rewritten: ${error instanceof Error ? error.message : String(error)}` }));
    return;
  }
  try {
    if (!hasClaudeKey(env) && env.REWRITE_STAND_IN !== 'true') {
      await settleARewrite(account, itemId, attemptId, 'left-as-is', `not rewritten: ${noClaudeKeyBecause(env)}`);
      return;
    }
    const job: EnrichmentJob = { kind: 'rewrite-a-description', accountName, itemId, attemptId, triggeredBy };
    try {
      await env.ENRICHMENT.send(job);
    } catch (error) {
      await settleARewrite(account, itemId, attemptId, 'failed', `not rewritten: ${error instanceof Error ? error.message : String(error)}`);
      console.error(JSON.stringify({ level: 'error', message: `the description of item ${itemId} was not queued to be rewritten: ${error instanceof Error ? error.message : String(error)}` }));
    }
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', message: `the description of item ${itemId} was not queued to be rewritten: ${error instanceof Error ? error.message : String(error)}` }));
  }
}

/**
 * Rewrites one Item's description in the background (*Rewrite*, issue 2160). **Written only if the description is still what it was
 * when it was asked**, so a word typed since, or an Undo, is never written over; the title is never touched, and the row of what Cockpit
 * changed says what happened either way. **A decision is a return and a failure is a throw**, as `tidyADescription` splits them: a
 * redelivery of a rewrite that landed finds the row settled and writes nothing twice.
 */
export async function rewriteADescription(env: Env, job: RewriteDescriptionJob): Promise<void> {
  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) return say(job.itemId, 'the description was not rewritten: the account is no longer in the register');
    throw error;
  }
  /** Settles the row, never over one that already says the words were rewritten. */
  const settle = (status: 'left-as-is' | 'failed', message: string) => settleARewrite(account, job.itemId, job.attemptId, status, message);
  const leave = async (why: string) => {
    await settle('left-as-is', `not rewritten: ${why}`);
    say(job.itemId, `the description was not rewritten: ${why}`);
  };

  const attempt = (await account.rewriteHistoryForItem(job.itemId)).find((row) => row.id === job.attemptId);
  if (!attempt) return say(job.itemId, 'the description was not rewritten: the attempt is not recorded');
  // Settled already: a redelivery of a job that landed, or that left the words as they were.
  if (attempt.status !== 'pending') return say(job.itemId, 'the description was not rewritten again: the attempt is settled already');
  const ai = env.REWRITE_STAND_IN === 'true' ? { rewriteADescription: async (asked: RewriteBrief) => standInRewrite(asked) } : aiFor(env);
  if (!ai) return leave(noClaudeKeyBecause(env));
  const was = attempt.descriptionBefore;
  if (was === null || was.trim() === '') return leave('there was no description');
  const item = await account.item(job.itemId);
  if (!item || item.deletedAt !== null) return leave('the Item is gone');
  if (item.completedAt) return leave('the Item was finished');
  if ((item.description ?? null) !== was) return leave('you changed the description since it was asked for');
  // Measured as the ask measures it (`whyNotRewritten`), so words the ask let through are never turned away here.
  if (was.trim().length > REWRITE_TEXT_READ) return leave('the description is more than Claude can rewrite in one go');

  const admission = await admitCall(env, job.accountName, account);
  if (!admission.admitted) return leave(admission.why);
  let written;
  try {
    written = await admission.run(() =>
      ai.rewriteADescription({ title: item.title, description: was }, { accountName: job.accountName, itemId: job.itemId, triggeredBy: job.triggeredBy ?? null }),
    );
  } catch (error) {
    await settle('failed', `not rewritten: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
  if (!('description' in written)) return leave(written.discarded);
  try {
    const result = await account.applyChange('tidy_description', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: job.itemId,
      was,
      description: written.description,
      attemptId: job.attemptId,
      said: 'rewrote the description, keeping what it says',
    });
    if (!result.applied) return leave('the description changed while Claude was reading it, or it already said so');
    say(job.itemId, 'rewrote the description');
    // New words: what they mean and what to do with the Item are read again, as after a clean-up.
    if (result.textsWritten) {
      await enqueueReadingItsMeaning(env, job.accountName, job.itemId, job.triggeredBy ?? 'item-changed');
      await enqueueProposalForClaude(env, job.accountName, job.itemId, 'item-changed');
    }
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return leave('the Item went while it was being read');
    throw error;
  }
}
