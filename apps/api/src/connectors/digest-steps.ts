import { SourceError } from '@cockpit/connector-sdk';
import type { Env } from '../env.js';
import type { Account } from '../accounts/index.js';
import { digestAiFor, type CallFor } from '../ai/index.js';
import { holdTheChoice } from '../domain/digest-choice.js';
import { derivedUuid } from '../domain/derived-uuid.js';
import { newsletterWords } from '../domain/newsletter-text.js';
import { SUMMARY_LENGTH, itemTitleOf } from '../domain/story-text.js';
import { logged, onDemandHost } from './drafts.js';
import { getConnector } from './registry.js';

/**
 * The morning digest's steps after the looks, in the Worker ("Reading digest: nothing reads the newsletters you added…", issue
 * 2446): splitting one email, choosing among the stories, and marking the emails a digest went through as read. The store decides
 * what is next and queues it; these only do the part that needs a credential or a model, and hand the result to the store.
 *
 * **Nothing here names a connector.** **Nothing here logs a name, a subject, a word of an email or a story**: a line says which
 * run, which email id, and what happened.
 *
 * **Only an email the store names is ever read or marked**: one stored for a newsletter added in this Workspace, which the store
 * checks before it answers. A stranger's words cannot make this ask for another.
 */

/** What a Claude call is recorded under. Both calls are for the account, never for an Item. */
function callFor(accountName: string): CallFor {
  return { accountName, itemId: null, triggeredBy: 'reading-digest' };
}

/** What the queue's delivery says about whether another is to come. */
interface Delivery {
  lastAttempt: boolean;
}

export interface SplitJob {
  workspaceId: string;
  runId: string;
  editionId: string;
  accountName: string;
}

/**
 * Reads one email, splits it into stories and stores them. An email the mailbox no longer holds, or holding no words, is split into
 * none. A failure the source worded for a person gives it up without costing it a morning; any other is thrown for the queue to try
 * again, and on the last try gives it up for the day. Where Claude cannot be asked at all, the run ends with that reason.
 */
export async function splitANewsletter(env: Env, account: Account, job: SplitJob, delivery: Delivery): Promise<void> {
  const asked = await account.digestSplitAsk(job.workspaceId, job.runId, job.editionId);
  // The run ended, moved on or stopped; or this email was split already.
  if (asked === null) return;
  if (asked === 'skip') {
    await account.giveUpDigestEdition(job.workspaceId, job.runId, job.editionId, false);
    return;
  }
  const ai = digestAiFor(env);
  if (!ai) {
    await account.failDigestRun(job.workspaceId, job.runId, 'There is no key for Claude here, so nothing can be read');
    return;
  }
  const { ask, connection } = asked;
  const connector = getConnector(env, ask.connectorId);
  if (!connector?.manifest.readsNewsletters || !connector.readNewsletterEmail) {
    await account.giveUpDigestEdition(job.workspaceId, job.runId, job.editionId, false);
    return;
  }
  const host = onDemandHost(
    env,
    account,
    ask.sourceAccountId,
    { sealedCredential: connection.sealedCredential, credentialNonce: connection.credentialNonce },
    connection.state,
    ask.connectorId,
    connection.ownAlias,
  );
  try {
    const content = await connector.readNewsletterEmail(host, ask.ref);
    const words = content === null ? { text: '', links: [] as string[] } : newsletterWords(content);
    // Gone from the mailbox, or holding nothing to read: split into no stories, so it is not asked again.
    const split =
      words.text === ''
        ? { stories: [] }
        : await ai.splitNewsletter({ name: ask.name, subject: ask.subject, text: words.text, links: words.links }, callFor(job.accountName));
    if ('discarded' in split) throw new Error(`Claude's answer to a split could not be used: ${split.discarded}`);
    const stories = await Promise.all(
      split.stories.map(async (story, position) => ({
        id: await derivedUuid(`digest-story\0${job.editionId}\0${position}`),
        title: story.title,
        summary: story.summary,
        link: story.link === null ? null : (words.links[story.link - 1] ?? null),
        advertisement: story.advertisement,
      })),
    );
    await account.recordDigestSplit(job.workspaceId, job.runId, job.editionId, stories);
    logged(ask.connectorId, 'info', 'an email of a digest was split', { runId: job.runId, editionId: job.editionId, stories: stories.length });
  } catch (error) {
    if (error instanceof SourceError) {
      await account.giveUpDigestEdition(job.workspaceId, job.runId, job.editionId, false);
      return;
    }
    logged(ask.connectorId, 'error', 'an email of a digest could not be split', { runId: job.runId, editionId: job.editionId, cause: error instanceof Error ? error.message : String(error) });
    if (!delivery.lastAttempt) throw error;
    await account.giveUpDigestEdition(job.workspaceId, job.runId, job.editionId, true);
  }
}

export interface ChooseJob {
  workspaceId: string;
  runId: string;
  accountName: string;
}

/**
 * Asks Claude which of the stories waiting to pick, holds the answer to the person's numbers, and has the store make the Items and
 * end the run in one transaction. A failure is thrown for the queue to try again, and on the last try ends the run, the stories
 * waiting for the next morning's choice.
 */
export async function chooseStories(env: Env, account: Account, job: ChooseJob, delivery: Delivery): Promise<void> {
  const asked = await account.digestChoiceAsk(job.workspaceId, job.runId);
  if (asked === null) return;
  const ai = digestAiFor(env);
  if (!ai) {
    await account.failDigestRun(job.workspaceId, job.runId, 'There is no key for Claude here, so nothing can be read');
    return;
  }
  try {
    const read = await ai.chooseStories(
      {
        wants: asked.wants,
        atMost: asked.most,
        outsideAtMost: asked.outside,
        categories: asked.categories,
        // A title and a summary are shown as far as an Item shows them, so a long answer of the split cannot swell the choice's prompt.
        stories: asked.shown.map((one) => ({ title: itemTitleOf(one.title), summary: one.summary === null ? null : [...one.summary.trim()].slice(0, SUMMARY_LENGTH).join('') })),
        earlier: asked.earlier,
        // What the thumbs and moves say they like, as titles, like every title the prompt carries.
        rated: asked.rated.map((one) => ({ title: itemTitleOf(one.title), interesting: one.interesting })),
      },
      callFor(job.accountName),
    );
    if ('discarded' in read) throw new Error(`Claude's answer to a choice could not be used: ${read.discarded}`);
    const held = holdTheChoice(
      { atMost: asked.most, outsideAtMost: asked.outside, categories: asked.categories, shown: asked.shown, earlier: asked.earlier },
      read.entries,
    );
    const idOf = (story: number) => asked.shown[story - 1]!.id;
    const settled = held.stories.map((one) => ({
      id: idOf(one.story),
      sameAsId: one.sameAs === null ? null : idOf(one.sameAs),
      category: one.category,
      pick: one.pick,
    }));
    const items = await Promise.all(
      held.picked.map(async (story) => ({
        storyId: idOf(story),
        itemId: await derivedUuid(`digest-item\0${idOf(story)}`),
        commandId: await derivedUuid(`digest-capture\0${idOf(story)}`),
      })),
    );
    await account.recordDigestChoice(job.workspaceId, job.runId, settled, items);
    logged('digest', 'info', 'the stories of a digest were chosen', { runId: job.runId, stories: settled.length, picked: items.length });
  } catch (error) {
    logged('digest', 'error', 'the stories of a digest could not be chosen', { runId: job.runId, cause: error instanceof Error ? error.message : String(error) });
    if (!delivery.lastAttempt) throw error;
    await account.failDigestRun(job.workspaceId, job.runId, 'Claude could not choose among the stories. The next digest tries again.');
  }
}

export interface MarkJob {
  workspaceId: string;
  sourceAccountId: string;
}

/**
 * Marks the emails of one mailbox that are due as read, and notes what it did with each. It comes after the run, so it asks the store
 * only which emails are due. A mailbox that could not be asked leaves them due for the next morning.
 */
export async function markNewslettersRead(env: Env, account: Account, job: MarkJob): Promise<void> {
  const asked = await account.digestMarkAsk(job.workspaceId, job.sourceAccountId);
  if (asked === null) return;
  const { ask, connection } = asked;
  const connector = getConnector(env, connection.connectorId);
  if (!connector?.manifest.readsNewsletters || !connector.markNewslettersRead) return;
  const host = onDemandHost(
    env,
    account,
    job.sourceAccountId,
    { sealedCredential: connection.sealedCredential, credentialNonce: connection.credentialNonce },
    connection.state,
    connection.connectorId,
    connection.ownAlias,
  );
  let marked;
  try {
    marked = await connector.markNewslettersRead(host, ask.emails.map((one) => one.ref));
  } catch (error) {
    // Nothing could be asked: the emails stay due, and the next morning's marking takes them along.
    logged(connection.connectorId, error instanceof SourceError ? 'warn' : 'error', 'emails of a digest could not be marked as read', { sourceAccountId: job.sourceAccountId });
    return;
  }
  const outcomes = Object.fromEntries(ask.emails.map((one) => [one.editionId, marked[one.ref] ?? 'later'] as const));
  await account.recordDigestMarked(job.workspaceId, job.sourceAccountId, outcomes);
  logged(connection.connectorId, 'info', 'emails of a digest were marked as read', { sourceAccountId: job.sourceAccountId, asked: ask.emails.length });
}
