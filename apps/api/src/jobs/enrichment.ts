import { z } from 'zod';
import { NAME_MAX_LENGTH, type ReadPastedLinkCommand } from '@cockpit/shared';
import type { Env } from '../env.js';
import type { GuestArrivalSource } from './guest-arrival.js';
import type { Account } from '../accounts/index.js';
import {
  openAccount,
  AccountNotInRegisterError,
  NotFoundInAccountError,
} from '../accounts/index.js';
import { aiFor } from '../ai/index.js';
import { noteAsRead } from '../ai/note-texts.js';
import type { Trigger } from '../gateway/attempts.js';
import { hasClaudeKey, noClaudeKeyBecause } from '../gateway/environment.js';
import { GUEST_ACCOUNT_NAME } from '../accounts/new-user.js';
import { admitCall, NEVER_GIVEN_BACK, NOT_COUNTED, type Admission } from './guest-model-calls.js';
import type { NoteTexts, PanelRead, RoutingCandidate } from '../ai/index.js';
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
import { readTheWebPages, textsOfThePage, webLinksIn, type WebRead } from './web-page.js';
import { WEB } from '../domain/named-sources.js';
import { itemsToReadAgain } from '../domain/panel-refresh.js';
import type { QueuedRewriteAttempt } from '../domain/rewrite-history.js';
import { debounceSecondsFor, isSuperseded, type RefreshAsk } from '../accounts/debounce.js';
import { childrenForStory, STORY_CHILD_TEXT_READ, STORY_CHILDREN_READ, STORY_PARENT_TEXT_READ } from '../domain/story.js';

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
  | ReadWhatItMeansJob
  | GuestArrivalJob
  | CheckPulledConnectionJob
  | ProposeForClaudeJob
  | RewriteStoryJob
  | RewriteMergeJob;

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
 * Asks for a parent's story - its description - to be written again from the
 * Items it holds ("Keep its story up to date", issue 1827). A parent and not
 * its words, for `CleanUpJob`'s reasons, and debounced per parent the way a
 * proposal for Claude is, so five Items added in a burst cost one call on the
 * Items it ends with.
 *
 * **`anyway`** is for the asks that do not wait on the setting: *Rewrite from
 * its children*, and the first story of what Combine makes. Every other ask is
 * checked against *Keep its story up to date* again when it runs, so an Item
 * turned off in the window is left as it is.
 */
export interface RewriteStoryJob {
  kind: 'rewrite-story';
  accountName: string;
  itemId: string;
  ask: RefreshAsk;
  anyway?: boolean | undefined;
  /** Also ask for a title, for what Combine made: it replaces the first Item's only while the texts are Claude's ("Faithful text", issue 2042). */
  withTitle?: boolean | undefined;
  triggeredBy?: Trigger | undefined;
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
    ask: refreshAskSchema,
    anyway: z.boolean().optional(),
    withTitle: z.boolean().optional(),
    triggeredBy: triggerSchema.optional(),
  }),
  z.object({
    kind: z.literal('rewrite-merge'),
    accountName: z.string().min(1),
    itemId: z.uuid(),
    ask: refreshAskSchema,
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
    // A capture's first pass proposes both texts and a Panel.
    looksAt: 'texts-and-panel',
    panelBeforeId: item.proposedPanelId,
    attemptedAt: new Date().toISOString(),
  };
  await recordHistory(() => account.queueRewriteAttempt(attempt));

  /**
   * **Settled here, straight to left-as-is, rather than queued Pending.**
   * Nothing downstream will ever pick this attempt up, so a row left at
   * Pending would sit there for ever, unlike the true race `cleanUpACapturedNote`
   * itself still checks for (a key removed between here and there).
   */
  if (!hasKey && !readsALink) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: `nothing was enriched: ${noClaudeKeyBecause(env)}`,
      }),
    );
    return;
  }
  const job: EnrichmentJob = { kind: 'clean-up-a-note', accountName, itemId, attemptId, triggeredBy };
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
      const texts = textsOfThePage(web, { description: web.wordsBeside, readings: [] });
      await writeThePastedLinkRead(env, account, job, item, { capturedFrom: web.capturedFrom, capturedMessage: web.capturedMessage }, texts);
    }
  };

  const ai = aiFor(env);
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
  // Where the Teams step read nothing, the first 3 web pages or PDFs the note links.
  const links = fromLink ? [] : webLinksIn(env, item);
  if (links.length > 0) {
    webPage = readTheWebPages(ai, item, links, { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null }, delivery.lastAttempt, mayCall);
    webPage.catch(() => {});
  }
  // Nothing to read. Only capture writes this column, and it writes what was
  // typed, so this is an Item that arrived by some other door.
  if (!item.capturedMessage) {
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was enriched: the item has no captured note',
      }),
    );
    return say(job.itemId, 'nothing was enriched: the item has no captured note');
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
  if (item.textsSettledAt !== null && !aStatedFieldIsOpen(item, day !== null, connectionGave)) {
    await readAlone();
    await recordHistory(() =>
      account.recordRewriteOutcome(attemptId, {
        status: 'left-as-is',
        message: 'nothing was proposed: the texts are already edited and every field is already set',
      }),
    );
    return say(job.itemId, 'nothing was proposed: the texts are already edited and every field is already set');
  }

  // Read fresh, for this call: the Panels this call may propose among are
  // this account's own and change from one note to the next, which is why
  // `cleanUpNote` takes them rather than closing over a fixed list ("Propose
  // where a captured note belongs, without filing it there", issue 298).
  //
  // Falls back to none rather than declining the whole job - see
  // `panelsOrEmpty`'s own comment for why - and the text cleanup below has no
  // such dependency and must not be held hostage to a read the routing half
  // alone needs.
  //
  // **None for an Item already on a Panel**, which is a note filed at capture:
  // the person has answered what a proposal would ask ("File a note on Panels
  // from Capture, skipping the Inbox", issue 1101), and the store would discard
  // the answer anyway.
  const panels = (await account.itemIsFiled(item.id)) ? [] : await panelsOrEmpty(account, item.workspaceId);

  // This Workspace's decision history, capped and filtered to Panels that
  // still exist, and what else it has captured lately and not yet filed -
  // the two inputs that let a proposal learn from where notes actually get
  // filed ("Learn where notes belong from where you actually file them",
  // issue 299; "Cap the routing prompt to the last 50 decisions on panels
  // that still exist, and drop the correction override", issue 450), read
  // together in one round trip since nothing ever needs one without the
  // other. Neither checks the Workspace still exists: an empty answer is
  // already the right one for a Workspace this far gone, exactly as an empty
  // `panels` list is above.
  const { history, recentlyCaptured } = await account.routingContext(item.workspaceId, item.id);
  // Per account, not per Workspace - how this person writes is not a
  // property of which Workspace a note landed in ("Learn how you write from
  // the titles you correct", issue 394; `docs/text-learning.md`, "Scope: per
  // account").
  const { promptCorrections, promptStood } = await account.textLearningContext();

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
  const noteRead = noteAsRead(item, item.capturedMessage, sourcesTitledBySubject(env));
  let read;
  try {
    read = await admission.run(() => ai.cleanUpNote(
      noteRead,
      panels,
      history,
      recentlyCaptured,
      promptCorrections,
      promptStood,
      day,
      { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null },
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
      ? textsOfThePage(web, { title: proposed.title, description: proposed.description, readings: proposed.readings, ...(proposed.nextAction === undefined ? {} : { nextAction: proposed.nextAction }) })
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
    const sourceRead = fromLink ?? (web ? { capturedFrom: web.capturedFrom, capturedMessage: web.capturedMessage } : null);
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
      proposedPanelId: item.proposedPanelId,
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

  // A second, independent write, factored out because a settled filing's own
  // re-proposal ("Re-propose the rest of the inbox the moment you file one",
  // issue 300) writes the same thing from a call of its own that never
  // touches the two texts above.
  //
  // **Settled before the outcome is recorded**, so the row names the Panel
  // the item actually carries rather than one the store refused because the
  // item was filed in the meantime ("Rename Rewrite history to Smart
  // refinements, and show each field's change", issue 614).
  //
  // **Where the Item moved, the Panel read above was chosen among another
  // Workspace's Panels**, so it is not used, and a proposal the Item already
  // carries is withdrawn with it: the Panel is asked for again among the new
  // Workspace's own, which is a second call, made only on a capture that named
  // a Workspace other than the one the Item sat in ("Settle an Any workspace
  // capture in the workspace you name", issue 1078).
  //
  // **A second call that fails proposes no Panel rather than failing the
  // attempt**: the Item has already moved, and a retry would find it decided
  // and never record the move, so the row keeps what the texts and fields did.
  let proposedPanel = read.proposal.panel;
  const itemNow = { id: item.id, workspaceId: fieldsSet.workspaceId ?? item.workspaceId };
  if (itemNow.workspaceId !== item.workspaceId) {
    try {
      proposedPanel = await panelInTheNewWorkspace(
        mayCall,
        account,
        ai,
        itemNow.workspaceId,
        {
          id: item.id,
          capturedMessage: item.capturedMessage,
          title: written.applied ? read.proposal.title : item.title,
          description: written.applied ? read.proposal.message : item.description,
        },
        { accountName: job.accountName, itemId: item.id, triggeredBy: job.triggeredBy ?? null },
      );
    } catch (error) {
      say(job.itemId, `no panel was asked for in the new workspace: ${error instanceof Error ? error.message : String(error)}`);
      proposedPanel = null;
    }
  }
  const routed = await applyProposedPanelIfAny(account, itemNow, proposedPanel, item.proposedPanelId);
  if (routed === 'the item went while it was being read') {
    say(job.itemId, `nothing was routed: ${routed}`);
  }
  const panelChanged = routed === 'routed' || routed === 'withdrawn';
  await recordHistory(() =>
    account.recordRewriteOutcome(attemptId, {
      ...textsOutcome,
      status: written.applied || fieldChanged || panelChanged ? 'rewritten' : 'left-as-is',
      proposedPanelId: panelItCarries(routed, proposedPanel, item.proposedPanelId),
      proposedPanelReason: routed === 'routed' ? (proposedPanel?.reason ?? null) : null,
    }),
  );
  await proposeAgain();
}

/**
 * The Panel a note belongs on among the Panels of the Workspace it was just
 * settled in, or none - asked with the same call a settled filing's refresh
 * uses (`choosePanel`), and not asked at all where the Workspace has no Panel
 * that takes items. An answer the model gave that cannot be used reads as none:
 * the proposal the Item carried was about another Workspace, and is withdrawn
 * all the same.
 */
async function panelInTheNewWorkspace(
  mayCall: () => Promise<Admission>,
  account: Account,
  ai: NonNullable<ReturnType<typeof aiFor>>,
  workspaceId: string,
  item: { id: string; capturedMessage: string; title: string; description: string | null },
  callFor: Parameters<typeof ai.choosePanel>[4],
): Promise<RoutingCandidate | null> {
  const panels = await panelsOrEmpty(account, workspaceId);
  if (panels.length === 0) return null;
  // A call the guest's day cannot pay for proposes no Panel, as one that failed does.
  // Read before the call is asked for, so a read that throws spends nothing.
  const { history, recentlyCaptured } = await account.routingContext(workspaceId, item.id);
  const admission = await mayCall();
  if (!admission.admitted) return null;
  const read = await admission.run(() => ai.choosePanel(item, panels, history, recentlyCaptured, callFor));
  return 'panel' in read ? read.panel : null;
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
 * The suggested Panel an item carries once `applyProposedPanelIfAny` has
 * answered: the one proposed where it landed, none where it was withdrawn,
 * and otherwise the one it already had - a proposal the store refused
 * changed nothing.
 */
function panelItCarries(
  routed: Awaited<ReturnType<typeof applyProposedPanelIfAny>>,
  panel: RoutingCandidate | null,
  current: string | null,
): string | null {
  if (routed === 'routed') return panel?.panelId ?? null;
  if (routed === 'withdrawn') return null;
  return current;
}

/**
 * Every live Panel that takes items, in one Workspace - or none, rather than
 * declining the whole job, where the Workspace itself has gone between
 * whatever read found this Workspace id and this one: a tombstone leaves its
 * Dashboards and Panels untouched, so this is the one place that race is
 * visible at all. An empty list is a safe answer to hand the model: its
 * schema's `panelId` enum then holds only the empty string, so it can
 * propose nothing but "no panel fits" - which is also what
 * `liveDestinationPanel` would answer for any Panel of a Workspace this far
 * gone, were one proposed anyway.
 *
 * Shared by `cleanUpACapturedNote` (moment 2) and `reproposePanels` below,
 * for the same reason `applyProposedPanelIfAny` beside it is: the read and
 * its one race are the same regardless of which call needs the Panels.
 */
async function panelsOrEmpty(
  account: Account,
  workspaceId: string,
): Promise<Awaited<ReturnType<Account['panelsThatTakeItems']>>> {
  try {
    return await account.panelsThatTakeItems(workspaceId);
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return [];
    throw error;
  }
}

/**
 * Writes a proposed Panel onto an Item, withdraws its current one, or does
 * neither - naming no Panel is the common, welcome answer ("Proposing
 * nothing is a real answer and often the right one", issue 298), and where
 * the Item had no proposal already there is simply nothing to send, rather
 * than a value saying so. `command-service.ts` is where this is checked once
 * more, freshly, against the Panel and the Item as they actually stand by the
 * time this write lands - which is what makes this safe to call from a
 * refresh running well after the read that produced `panel`, and not only
 * from the same call that read it.
 *
 * **`currentProposedPanelId` is what tells "nothing new fits" apart from
 * "nothing ever did".** A freshly captured Item has no proposal to lose
 * either way, so moment 2 passing this always answers `null` here is a true
 * no-op, unchanged from before this parameter existed. A settled filing's
 * refresh of the rest of its Workspace's Inbox ("Re-propose the rest of the
 * inbox the moment you file one", issue 300) reads Items that may already
 * carry an earlier proposal, and where its own fresh read concludes nothing
 * fits any more, that proposal is exactly as wrong to leave standing as one
 * naming the wrong Panel would be (`docs/routing-learning.md`, "The rule": a
 * proposed routing may be replaced by the system at any time, without
 * asking) - replaced here with nothing, via `propose_item_panel`'s own
 * `panelId: null` withdrawal, rather than left for someone to notice.
 *
 * Shared by `cleanUpACapturedNote` (moment 2) and `reproposePanels` below
 * (the settle-triggered refresh), because the write and its one race are the
 * same regardless of which call proposed the Panel.
 *
 * **A write the store discarded answers so**, rather than `routed`: the Item
 * was filed, or the Panel went, since the read - and a rewrite-history row
 * must not claim a proposal nobody will see.
 */
async function applyProposedPanelIfAny(
  account: Account,
  item: { id: string; workspaceId: string },
  panel: RoutingCandidate | null,
  currentProposedPanelId: string | null,
): Promise<
  | 'routed'
  | 'withdrawn'
  | 'no panel fit'
  | 'the item went while it was being read'
  | 'the item was filed or the panel went while it was being read'
> {
  if (!panel && currentProposedPanelId === null) return 'no panel fit';
  try {
    const written = await account.applyChange('propose_item_panel', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      workspaceId: item.workspaceId,
      itemId: item.id,
      panelId: panel?.panelId ?? null,
      reason: panel?.reason ?? '',
      // Only where the call said how sure it is (issue 1107); none reads as clear.
      ...(panel?.fit ? { fit: panel.fit } : {}),
    });
    if (!written.applied) return 'the item was filed or the panel went while it was being read';
    return panel ? 'routed' : 'withdrawn';
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return 'the item went while it was being read';
    throw error;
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
 * **Only the destination is re-read.** The two texts were settled on the way
 * in and nothing here calls `propose_item_texts` - `choosePanel` asks for a
 * Panel and nothing else, on a cheaper model than the one that writes texts
 * ("Use a cheaper model for panel-only re-proposal", issue 583); a second
 * opinion on wording nobody asked for would be the app editing notes at
 * random.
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
          panelBeforeId: candidate.proposedPanelId,
          attemptedAt: new Date().toISOString(),
        }),
      );

      // Panels, history and recent captures are each read fresh, and against
      // the candidate's own Workspace rather than the one this refresh was
      // triggered from - an Item still undecided between Workspaces is read
      // exactly as `cleanUpACapturedNote` reads it, not as if it already
      // belonged where the settle that triggered this happened to be.
      const panels = await panelsOrEmpty(account, candidate.workspaceId);
      // With no Panel to offer, "none fits" is the only possible answer, so it
      // is given without asking - still withdrawing any proposal left standing.
      let read: PanelRead = { panel: null };
      if (panels.length > 0) {
        const { history, recentlyCaptured } = await account.routingContext(candidate.workspaceId, candidate.id);
        read = await ai.choosePanel(candidate, panels, history, recentlyCaptured, {
          accountName: job.accountName,
          itemId: candidate.id,
          triggeredBy: 'panel-settled',
        });
      }
      if (!('panel' in read)) {
        await recordHistory(() =>
          account.recordRewriteOutcome(attemptId, {
            status: 'left-as-is',
            message: `nothing was refreshed: ${read.discarded}`,
          }),
        );
        say(candidate.id, `nothing was refreshed: ${read.discarded}`);
        continue;
      }
      const panel = read.panel;
      const routed = await applyProposedPanelIfAny(account, candidate, panel, candidate.proposedPanelId);
      const changed = routed === 'routed' || routed === 'withdrawn';
      // The texts are never written here, so `titleAfter` and
      // `descriptionAfter` stay empty: a withdrawal is a change too, recorded
      // as one with no Panel named.
      await recordHistory(() =>
        account.recordRewriteOutcome(attemptId, {
          status: changed ? 'rewritten' : 'left-as-is',
          proposedPanelId: panelItCarries(routed, panel, candidate.proposedPanelId),
          proposedPanelReason: routed === 'routed' ? (panel?.reason ?? null) : null,
          message:
            routed === 'routed'
              ? 'proposed a panel'
              : routed === 'withdrawn'
                ? 'withdrew the panel proposed before: nothing fits any more'
                : `nothing was refreshed: ${routed}`,
        }),
      );
      say(candidate.id, changed ? routed : `nothing was refreshed: ${routed}`);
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
 * Asks for a parent's story to be written again, without making whatever
 * changed it wait ("Keep its story up to date", issue 1827): a child joined or
 * left, a Merge or Combine made it, or *Rewrite from its children* was pressed.
 * Debounced per parent by `askForRefresh`, which also queues nothing without a
 * key.
 */
export async function enqueueStoryRewrite(
  env: Env,
  accountName: string,
  itemId: string,
  { anyway = false, withTitle = false, triggeredBy = 'story-changed' }: { anyway?: boolean; withTitle?: boolean; triggeredBy?: Trigger } = {},
): Promise<void> {
  await askForRefresh(
    env,
    accountName,
    storyRefresh(itemId),
    (ask) => ({ kind: 'rewrite-story', accountName, itemId, ask, anyway, ...(withTitle ? { withTitle } : {}), triggeredBy }),
    `the rewrite of the story of item ${itemId}`,
  );
}

/** Which refresh a parent's story is, to the record of asks: one per parent. */
function storyRefresh(itemId: string): string {
  return `rewrite-story:${itemId}`;
}

/**
 * Writes a parent's description again from the Items it holds ("Keep its story
 * up to date", issue 1827): replaced where it is still Claude's, kept as a
 * Review where it is the person's (`applyProposedStory`).
 *
 * **A decision is a return and a failure is a throw**, as `proposeForClaude`
 * splits them: the guest's day spent, no key, a later ask, a parent gone or no longer keeping
 * its story, and an answer that will not validate all end quietly with the
 * description as it was; only the call itself is left to throw and be retried,
 * which changes nothing meanwhile.
 */
export async function rewriteStory(env: Env, job: RewriteStoryJob): Promise<void> {
  const ai = aiFor(env);
  if (!ai) return say(job.itemId, `no story was written: ${noClaudeKeyBecause(env)}`);

  let account;
  try {
    account = await openAccount(env, job.accountName);
  } catch (error) {
    if (error instanceof AccountNotInRegisterError) {
      return say(job.itemId, 'no story was written: the account is no longer in the register');
    }
    throw error;
  }
  if (await aLaterAskTookItsPlace(account, storyRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'no story was written yet: a later change queued the rewrite that will');
  }

  // Read as it stands now, so a child that joined while this waited is read.
  const sources = await account.storySources(job.itemId, STORY_CHILDREN_READ);
  if (!sources) return say(job.itemId, 'no story was written: the item is gone');
  if (!job.anyway && !sources.keepsStory) return say(job.itemId, 'no story was written: it no longer keeps its story up to date');
  // Nothing held, so nothing to say, asked by name or not: the story waits for what comes next rather than being replaced by "empty for now".
  if (sources.children.length === 0) return say(job.itemId, 'no story was written: it holds nothing now');
  const { read } = childrenForStory(sources.children);
  const admission = await admitCall(env, job.accountName, account);
  if (!admission.admitted) return say(job.itemId, `no story was written: ${admission.why}`);
  const written = await admission.run(() =>
    ai.writeAStory(
      { title: sources.title, description: sources.description, children: read, held: sources.held, ...(job.withTitle ? { proposeTitle: true } : {}) },
      { accountName: job.accountName, itemId: job.itemId, triggeredBy: job.triggeredBy ?? null },
    ),
  );
  if (!('story' in written)) return say(job.itemId, `no story was written: ${written.discarded}`);
  // Asked again once the answer is in, as a proposal is: a later ask that ran while this waited on the model has read more.
  if (await aLaterAskTookItsPlace(account, storyRefresh(job.itemId), job.ask)) {
    return say(job.itemId, 'nothing was written: a later change queued the rewrite that will');
  }
  try {
    const result = await account.applyChange('propose_story', {
      commandId: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      // The envelope's Workspace is the parent's own, read now.
      workspaceId: sources.workspaceId,
      itemId: job.itemId,
      story: written.story,
      ...(written.title ? { title: written.title } : {}),
    });
    say(job.itemId, result.applied ? 'wrote the story' : 'the story already said so');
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
 * Asks for a Merge's description to be written from what its originals said,
 * behind the answer ("Faithful text", issue 2042). Debounced per Item, as the
 * story is.
 */
export async function enqueueMergeRewrite(env: Env, accountName: string, itemId: string): Promise<void> {
  await askForRefresh(
    env,
    accountName,
    mergeRefresh(itemId),
    (ask) => ({ kind: 'rewrite-merge', accountName, itemId, ask, triggeredBy: 'story-changed' }),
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
 * is a return and a failure is a throw**, as `rewriteStory` splits them.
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
  // Yours already: the stitched text stays, and nothing is spent.
  if (sources.textsSettled) return say(job.itemId, "no merged text was written: the description is the person's own");
  if (sources.left.length === 0) return say(job.itemId, 'no merged text was written: the originals left no words');
  // More than the brief can carry: a rewrite would leave out what it cannot see, so the stitched text, which holds every word, stays.
  if (
    sources.leftInAll > sources.left.length ||
    sources.left.some((word) => word.trim().length > STORY_CHILD_TEXT_READ) ||
    // What it says now carries what the person added while merging, which no original holds: a cut would lose it.
    // Its length beyond the words (and a title label and a break each) is that, so a long Merge of long notes still reads.
    ((sources.description?.trim().length ?? 0) > STORY_PARENT_TEXT_READ &&
      (sources.description?.trim().length ?? 0) > sources.left.reduce((sum, word) => sum + word.length + NAME_MAX_LENGTH + 4, 0))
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
      dropIfYours: true,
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
