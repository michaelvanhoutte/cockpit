import type { Message, MessageBatch, ScheduledController } from '@cloudflare/workers-types';
import type { Env } from '../env.js';
import { keepEveryAccountsAlarmArmed, openAccount, pruneEveryAccountsHistory, resetGuestAccount } from '../accounts/index.js';
import { lookStep } from '../connectors/newsletters.js';
import { chooseStories, markNewslettersRead, readPlaces, splitANewsletter, summariseAStory } from '../connectors/digest-steps.js';
import { purgeOldSignIns } from '../auth/sign-in-history.js';
import { purgeOldProviderCalls } from '../gateway/record.js';
import {
  cleanUpACapturedNote,
  enqueueCleanUp,
  enqueueLookStep,
  enqueueReadingItsMeaning,
  enrichmentJobSchema,
  proposeForClaude,
  readWhatANoteMeans,
  reproposePanels,
  suggestFilings,
  endRewriteStory,
  rewriteMerge,
  tidyADescription,
  rewriteADescription,
  type EnrichmentJob,
} from './enrichment.js';
import { captureGuestArrival } from './guest-arrival.js';
import { checkPulledConnection } from '../connectors/pulled-host.js';

export {
  cleanUpACapturedNote,
  enqueueCleanUp,
  enqueueLookStep,
  enqueueReadingItsMeaning,
  enqueueRepropose,
  enrichmentJobSchema,
  proposeForClaude,
  readWhatANoteMeans,
  reproposePanels,
  suggestFilings,
  enqueueSuggestFilings,
  endRewriteStory,
  rewriteMerge,
  enqueueMergeRewrite,
  tidyADescription,
  rewriteADescription,
  enqueueDescriptionTidies,
  enqueueDescriptionRewrite,
} from './enrichment.js';
export type {
  EnrichmentJob,
  CleanUpJob,
  ReadWhatItMeansJob,
  ReproposePanelsJob,
  ProposeForClaudeJob,
  RewriteStoryJob,
  RewriteMergeJob,
  TidyDescriptionJob,
  RewriteDescriptionJob,
  GuestArrivalJob,
} from './enrichment.js';
export { enqueueGuestArrivals } from './guest-arrival.js';
export { CannotReadMeaningError, readWhatTheseNotesMean } from './backfill-meanings.js';
export type { BatchRead } from './backfill-meanings.js';

/**
 * Background jobs (architecture, "Background jobs"): plain functions calling
 * domain/ and accounts/; the queue and cron are adapters.
 *
 * **Everything Cron Triggers run, once a night.** `wrangler.jsonc` declares a
 * single schedule, so there is nothing to dispatch on: every nightly job runs
 * on every tick, each caught on its own so that one failing costs only itself.
 * Connector sync cadences, reconciliation passes and the dead-man's-switch
 * watchdog (architecture, "Observability") dispatch from here too, added as
 * their own issues build them.
 *
 * **It queues nothing.** The nightly filing summary that once did is gone
 * ("Drop the nightly filing summary, keep the sentence you wrote", issue 392);
 * what runs is the guest reset, the sign-in history, provider call and
 * connection history purges, and re-arming any account's alarm that was lost
 * while it has a pulled connection to check - each
 * idempotent, so a tick run twice changes nothing the first did not.
 */
export async function handleScheduled(controller: ScheduledController, env: Env): Promise<void> {
  void controller;
  await resetTheGuestAccount(env);
  await purgeTheOldSignIns(env);
  await purgeTheOldProviderCalls(env);
  await pruneConnectionHistories(env);
  await keepEveryAlarmArmed(env);
}

/**
 * A connection's history is kept 30 days, and the nightly run deletes the rest
 * in every account ("Keep a connection's history 30 days, and fold a quiet
 * past day into one line", issue 1145) - one account failing is logged
 * inside, and the rest go on; an account missed keeps its older lines until
 * the next night that reaches it.
 */
async function pruneConnectionHistories(env: Env): Promise<void> {
  try {
    await pruneEveryAccountsHistory(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `connections' old history was not removed tonight: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * The record of paid provider calls is kept 12 months too ("Record every
 * Claude call Cockpit makes, and keep the record for 12 months", issue 917),
 * caught on its own for the same reason.
 */
async function purgeTheOldProviderCalls(env: Env): Promise<void> {
  try {
    await purgeOldProviderCalls(env, new Date());
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `old provider call records were not removed tonight: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * Every account holding a pulled connection has its alarm armed again where it
 * was lost ("Check a pulled connector on its cadence through the generic
 * host", issue 891) - one account failing is logged inside, and the rest go
 * on.
 */
async function keepEveryAlarmArmed(env: Env): Promise<void> {
  try {
    await keepEveryAccountsAlarmArmed(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `accounts' alarms were not looked at tonight: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * The sign-in history is kept 12 months and the nightly run removes the rest
 * ("Record every sign-in, with guest activity, for 12 months", issue 653).
 * Caught on its own like the reset beside it: one failing costs only itself,
 * and the next night removes what this one left.
 */
async function purgeTheOldSignIns(env: Env): Promise<void> {
  try {
    await purgeOldSignIns(env, new Date());
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `old sign-in history was not removed tonight: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * The nightly half of the guest reset; `pnpm guest:reset` is the other, and
 * both are `resetGuestAccount`. An environment with no guest account - staging
 * - is not a failure, so it passes without a word.
 */
async function resetTheGuestAccount(env: Env): Promise<void> {
  try {
    await resetGuestAccount(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `the guest account was not reset tonight, and holds what it held: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
  }
}

/**
 * Everything on the enrichment queue, one message at a time.
 *
 * **Acknowledged and retried per message, not per batch.** Throwing out of here
 * would put every other message in the batch back on the queue along with the
 * one that failed, so a single rate-limited call would re-run notes that had
 * already been written - and `propose_item_texts` refusing the second write is
 * a guard, not a licence to spend the model call twice.
 *
 * **A message that is not a job it recognises is dropped, not retried.** It can
 * only have been written by a version of this Worker that is no longer
 * deployed, and no number of redeliveries will make this one understand it.
 *
 * **The batch is worked through at once, not one after another.** Every job in
 * it waits seconds on a model, and the jobs are independent - different items,
 * and the account's own store serialises the writes itself - so a batch of five
 * taken in turn is half a minute of a consumer doing nothing but waiting. Each
 * message still decides its own outcome inside its own callback, which is what
 * keeps the acknowledgement per message rather than per batch.
 *
 * **Several refreshes of one Workspace's panels are not collapsed here.**
 * Each carries the ask it was queued for, and every one but the latest finds itself superseded once it runs and does nothing
 * (`src/accounts/debounce.ts`) - across the whole debounce window rather than
 * only within one batch ("Debounce the settle-triggered repropose fan-out
 * across a real time window", issue 582).
 *
 * **A `re-propose-texts` message still queued is dropped as one this version
 * does not know.** A correction used to re-read the rest of the Inbox and no
 * longer does (issue 887), so the message is neither run nor retried.
 */
export async function handleQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  await Promise.all(batch.messages.map((message) => workThrough(message, env)));
}

async function workThrough(message: Message<unknown>, env: Env): Promise<void> {
  const job = enrichmentJobSchema.safeParse(message.body);
  if (!job.success) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `a queued job was not one this version knows: ${job.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ')}`,
      }),
    );
    message.ack();
    return;
  }

  try {
    await run(env, job.data, { lastAttempt: message.attempts > QUEUE_RETRIES });
    message.ack();
  } catch (error) {
    // Worth trying again: everything the job itself decides ends in a return,
    // so what reaches here is a call that failed - a model that was
    // rate-limited, a store that could not be brought up to date.
    console.error(
      JSON.stringify({
        level: 'error',
        message: `job ${job.data.kind}, ${describe(job.data)}, will be tried again: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    );
    /**
     * **After a minute, not at once.** Cloudflare's own default delay is zero,
     * so a bare `retry()` redelivers immediately - and the thing most likely to
     * bring a job here is a rate limit, which three instant redeliveries burn
     * inside the same window that caused them. Nothing is enriched and the
     * message is then dropped, there being no dead-letter queue, which is the
     * one outcome the gateway's single retry is capped for
     * (`CLAUDE_RETRIES`, `ai/index.ts`): the queue is the retry that is
     * supposed to wait.
     *
     * Chosen here rather than as `retry_delay` in wrangler.jsonc, so the delay
     * sits beside the reason for it and there is one number rather than one per
     * environment.
     */
    message.retry({ delaySeconds: 60 });
  }
}

/**
 * How many times the queue delivers a message again after a failure: the
 * consumer's `max_retries` in every environment of wrangler.jsonc. A message's
 * `attempts` counts from 1, so the delivery after the last retry is the one
 * past this - where a job that would wait on a source for another try does
 * without it ("Read pasted Teams links", issue 1755). Held equal to
 * `max_retries` by scripts/lib/queue-retries.test.mjs.
 */
export const QUEUE_RETRIES = 3;

/** One page of a look through a mailbox, and the next page queued where there is one (issue 2445). */
async function lookForNewsletters(env: Env, job: Extract<EnrichmentJob, { kind: 'look-for-newsletters' }>, delivery: { lastAttempt: boolean }): Promise<void> {
  const account = await openAccount(env, job.accountName);
  const next = await lookStep(env, account, job, delivery);
  if (next !== null) {
    await enqueueLookStep(env, next);
    return;
  }
  // The look is over, failed or was replaced: a morning's run waiting on its looks moves on, and the store queues its next step (issue 2446).
  await account.afterDigestLook(job.workspaceId);
}

/** Which job a message is, dispatched on the discriminant `kind` names. */
async function run(env: Env, job: EnrichmentJob, delivery: { lastAttempt: boolean }): Promise<void> {
  switch (job.kind) {
    case 'clean-up-a-note':
      return cleanUpACapturedNote(env, job, delivery);
    case 're-propose-panels':
      return reproposePanels(env, job);
    case 'suggest-filings':
      return suggestFilings(env, job);
    case 'propose-for-claude':
      return proposeForClaude(env, job);
    case 'rewrite-story':
      return endRewriteStory(job);
    case 'rewrite-merge':
      return rewriteMerge(env, job);
    case 'tidy-a-description':
      return tidyADescription(env, job);
    case 'rewrite-a-description':
      return rewriteADescription(env, job, delivery);
    case 'read-what-a-note-means':
      return readWhatANoteMeans(env, job);
    case 'guest-arrival':
      return captureGuestArrival(env, job);
    case 'look-for-newsletters':
      return lookForNewsletters(env, job, delivery);
    case 'split-a-newsletter':
      return splitANewsletter(env, await openAccount(env, job.accountName), job, delivery);
    case 'read-places':
      return readPlaces(env, await openAccount(env, job.accountName), job, delivery);
    case 'summarise-a-story':
      return summariseAStory(env, await openAccount(env, job.accountName), job, delivery);
    case 'choose-stories':
      return chooseStories(env, await openAccount(env, job.accountName), job, delivery);
    case 'mark-newsletters-read':
      return markNewslettersRead(env, await openAccount(env, job.accountName), job);
    case 'check-a-pulled-connection':
      return checkPulledConnection(
        env,
        job,
        async (accountName, itemId, connectorId) => {
          await enqueueCleanUp(env, accountName, itemId, `connector:${connectorId}`);
          await enqueueReadingItsMeaning(env, accountName, itemId, `connector:${connectorId}`);
        },
      );
  }
}

/** What a job is about, for the retry log line above - the one thing a job's own `kind` does not say. */
function describe(job: EnrichmentJob): string {
  switch (job.kind) {
    case 'clean-up-a-note':
    case 'read-what-a-note-means':
    case 'suggest-filings':
    case 'propose-for-claude':
    case 'rewrite-story':
    case 'rewrite-merge':
    case 'tidy-a-description':
    case 'rewrite-a-description':
      return `item ${job.itemId}`;
    case 're-propose-panels':
      return `workspace ${job.workspaceId}`;
    case 'guest-arrival':
      return `${job.source} arrival ${job.itemId}`;
    case 'look-for-newsletters':
    case 'mark-newsletters-read':
      return `connection ${job.sourceAccountId} of account ${job.accountName}`;
    case 'split-a-newsletter':
      return `email ${job.editionId} of run ${job.runId}`;
    case 'summarise-a-story':
      return `story ${job.storyId} of account ${job.accountName}`;
    case 'read-places':
    case 'choose-stories':
      return `run ${job.runId} of account ${job.accountName}`;
    case 'check-a-pulled-connection':
      return `connection ${job.sourceAccountId} of account ${job.accountName}`;
  }
}
