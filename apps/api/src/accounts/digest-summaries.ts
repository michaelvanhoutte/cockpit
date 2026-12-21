import { and, eq, inArray } from 'drizzle-orm';
import type { AccountDb } from './client.js';
import { getItem } from './repo.js';
import { digestEditions, digestSources, digestStories, items } from './schema.js';
import { logRun, type InATransaction } from './digest-run.js';
import { ARTICLE_ADDRESS_LENGTH_MOST, itemDescriptionOf, webAddressOf } from '../domain/story-text.js';

/**
 * The summary of a picked web story's article ("Reading digest: you can add only sites you already know…", issue 2453, decisions 9 and 10).
 * **The store alone says whether a story may be summarised and where**: the queue's message names the story and never an address, and the
 * address sent to Claude is the one the store holds for a story it made an Item of, so nothing a message says can make Cockpit ask about
 * another. A summary is wanted of a story that came from a place alone, has an article whose address Anthropic can fetch, and has no
 * repeat in a newsletter, whose summary the Item keeps.
 *
 * **The summary changes the Item's description and nothing else**, not even its last-changed time, which the 5 days read (`left_at`,
 * `dismissOldStories`), so it is never a change of the person's. And only while the Item is as the digest left it.
 *
 * Nothing here logs an address, a title or a word of an article: the command log says how many Items were summarised.
 */

/** A story to summarise, with the Item it belongs to as the digest left it. */
interface Wanted {
  storyId: string;
  itemId: string;
  address: string;
  leftAt: string;
}

/** The stories among `ids` that are picked web stories to summarise, in the order given. */
function wanted(db: AccountDb | InATransaction, tenantId: string, workspaceId: string, ids: readonly string[]): Wanted[] {
  if (ids.length === 0) return [];
  const rows = db
    .select({
      id: digestStories.id,
      itemId: digestStories.itemId,
      link: digestStories.link,
      pick: digestStories.pick,
      leftAt: digestStories.leftAt,
      kind: digestSources.kind,
    })
    .from(digestStories)
    .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, workspaceId), inArray(digestStories.id, [...ids])))
    .all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const fromANewsletter = new Set(
    db
      .select({ first: digestStories.sameAsId })
      .from(digestStories)
      .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
      .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
      .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, workspaceId), inArray(digestStories.sameAsId, [...ids]), eq(digestSources.kind, 'newsletter')))
      .all()
      .map((row) => row.first),
  );
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row || row.kind !== 'place' || row.itemId === null || row.leftAt === null || (row.pick !== 'fits' && row.pick !== 'outside')) return [];
    const address = webAddressOf(row.link);
    // A longer address is one Anthropic's fetch refuses, so the story keeps its place's description.
    if (address === null || address.length > ARTICLE_ADDRESS_LENGTH_MOST || fromANewsletter.has(id)) return [];
    return [{ storyId: id, itemId: row.itemId, address, leftAt: row.leftAt }];
  });
}

/** Of the stories a choice just made Items of, the ones to summarise: one message each is queued, after the run has ended. */
export function storiesToSummarise(tx: InATransaction, tenantId: string, workspaceId: string, ids: readonly string[]): string[] {
  return wanted(tx, tenantId, workspaceId, ids).map((one) => one.storyId);
}

/** Whether the Item is as the digest left it: there, open, not dismissed, and written by nobody since. */
function untouched(item: ReturnType<typeof getItem>, leftAt: string): boolean {
  return item !== null && item !== undefined && item.deletedAt === null && item.completedAt === null && item.updatedAt === leftAt;
}

/**
 * The address of the article to summarise, or null where the story is not one to summarise any more: its Item was edited, finished,
 * dismissed or deleted, so Claude is not asked for a summary nothing could take.
 */
export function summaryAsk(db: AccountDb, tenantId: string, workspaceId: string, storyId: string): { address: string } | null {
  const [story] = wanted(db, tenantId, workspaceId, [storyId]);
  if (!story || !untouched(getItem(db, tenantId, story.itemId), story.leftAt)) return null;
  return { address: story.address };
}

/**
 * Writes the summary as the Item's description, in one transaction with the check that the Item is still as the digest left it, so an
 * edit that lands between the two is never written over. A story delivered twice is written once: the second finds the description
 * already the summary. **Drawn as plain text** (`itemDescriptionOf`), so formatting, a link or a command in it is only words. Returns
 * whether it was written.
 */
export function recordSummary(db: AccountDb, tenantId: string, workspaceId: string, storyId: string, summary: string, now: Date): boolean {
  return db.transaction((tx) => {
    const [story] = wanted(tx, tenantId, workspaceId, [storyId]);
    if (!story) return false;
    const item = getItem(tx as unknown as AccountDb, tenantId, story.itemId);
    if (!untouched(item, story.leftAt)) return false;
    const description = itemDescriptionOf(summary);
    if (description === '' || item!.description === description) return false;
    // Only the description: `updated_at` stays where the digest left it, which is what `left_at` holds.
    tx.update(items).set({ description }).where(and(eq(items.tenantId, tenantId), eq(items.id, story.itemId))).run();
    logRun(tx, tenantId, workspaceId, { summarised: 1 }, now);
    return true;
  });
}
