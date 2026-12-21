import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { AccountDb } from './client.js';
import { afterTheSplits, logRun, runStillGoing, toSplit, type DigestMessage } from './digest-run.js';
import { digestEditions, digestRuns, digestSources, digestStories } from './schema.js';

/**
 * The morning digest's reading of the places ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue
 * 2452): one step of the run beside the look through the mail. The Worker reads each place, and the store writes each in a transaction
 * of its own, so a step that runs again goes on with the places not yet read and reads none twice. **A post is an email already
 * split**: one row for the post and one story, whose ids the Worker works out from the place and the post's own id.
 *
 * Nothing here logs a name, a title or an address: the command log says how many places were read.
 */

const DAY = 86_400_000;
/** How far back the posts a place already put forward are remembered: long enough that a feed with no times, which lists the same posts for weeks, does not put them forward again. */
const REMEMBERED_DAYS = 60;

/** A place to read this morning, and what is known of it. */
export interface PlaceToRead {
  id: string;
  /** The feed's address. */
  address: string;
  /** The ids of the posts it put forward in the last 60 days. */
  known: string[];
  /** When the newest of them was posted, or null where there is none. */
  newestStoredAt: string | null;
}

/**
 * The places this run is still to read: those on the list that were not read since it began. Null where this delivery is not the one to
 * take (the run ended, moved on to the choice, or was stopped).
 */
export function placesAsk(db: AccountDb, tenantId: string, workspaceId: string, runId: string, now: Date): PlaceToRead[] | null {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, ['look', 'split'], now);
    if (!run) return null;
    const places = tx
      .select()
      .from(digestSources)
      .where(
        and(
          eq(digestSources.tenantId, tenantId),
          eq(digestSources.workspaceId, workspaceId),
          eq(digestSources.kind, 'place'),
          isNotNull(digestSources.addedAt),
          lte(digestSources.createdAt, run.startedAt),
          or(isNull(digestSources.readAt), lt(digestSources.readAt, run.startedAt)),
        ),
      )
      .orderBy(digestSources.createdAt, digestSources.id)
      .all();
    if (places.length === 0) return [];
    const since = new Date(now.getTime() - REMEMBERED_DAYS * DAY).toISOString();
    const stored = tx
      .select({ sourceId: digestEditions.sourceId, ref: digestEditions.sourceRef, receivedAt: digestEditions.receivedAt })
      .from(digestEditions)
      .where(
        and(
          eq(digestEditions.tenantId, tenantId),
          eq(digestEditions.workspaceId, workspaceId),
          gte(digestEditions.receivedAt, since),
          inArray(
            digestEditions.sourceId,
            places.map((one) => one.id),
          ),
        ),
      )
      .all();
    return places.map((one) => {
      const mine = stored.filter((row) => row.sourceId === one.id);
      return {
        id: one.id,
        address: one.address,
        known: mine.map((row) => row.ref),
        newestStoredAt: mine.reduce<string | null>((newest, row) => (newest === null || row.receivedAt > newest ? row.receivedAt : newest), null),
      };
    });
  });
}

/** One post to keep, its ids worked out by the Worker from the place and the post's own id. */
export interface PostToStore {
  editionId: string;
  storyId: string;
  /** The post's own id. */
  ref: string;
  title: string;
  description: string;
  /** When it was posted, or, for one with no time, when it was first seen. */
  at: string;
  /** Where the post is: its page, or for Hacker News the discussion. */
  link: string;
  /** The article it leads to, or null where there is none (a post of Hacker News with no article). */
  article: string | null;
  votes: number | null;
}

/**
 * Writes what one place gave, in one transaction: its posts as stories already split, its latest post, and that it was read. A place that
 * could not be read keeps why, and nothing else changes. Nothing is written for a place taken off, or where the run is no longer at this
 * step. Posts already stored are left as they are, so a place read twice writes the same rows.
 */
export function recordPlace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  runId: string,
  placeId: string,
  result: { ok: true; posts: readonly PostToStore[] } | { ok: false; why: string },
  now: Date,
): void {
  db.transaction((tx) => {
    if (!runStillGoing(tx, tenantId, workspaceId, runId, ['look', 'split'], now)) return;
    const place = tx
      .select()
      .from(digestSources)
      .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), eq(digestSources.id, placeId), eq(digestSources.kind, 'place'), isNotNull(digestSources.addedAt)))
      .get();
    if (!place) return;
    const at = now.toISOString();
    if (!result.ok) {
      tx.update(digestSources).set({ readAt: at, readFailure: result.why.slice(0, 200) }).where(eq(digestSources.id, placeId)).run();
      return;
    }
    let newest: PostToStore | null = null;
    for (const post of result.posts) {
      tx.insert(digestEditions)
        .values({
          id: post.editionId,
          tenantId,
          workspaceId,
          sourceId: placeId,
          sourceRef: post.ref,
          subject: post.title,
          receivedAt: post.at,
          link: post.link,
          splitAt: at,
          votes: post.votes,
          createdAt: at,
        })
        .onConflictDoNothing({ target: digestEditions.id })
        .run();
      tx.insert(digestStories)
        .values({ id: post.storyId, tenantId, workspaceId, editionId: post.editionId, position: 0, title: post.title, summary: post.description, link: post.article, advertisement: false, createdAt: at })
        .onConflictDoNothing()
        .run();
      if (newest === null || post.at > newest.at) newest = post;
    }
    tx.update(digestSources)
      .set({
        readAt: at,
        readFailure: null,
        ...(newest !== null && (place.latestAt === null || newest.at > place.latestAt) ? { latestSubject: newest.title, latestAt: newest.at } : {}),
      })
      .where(eq(digestSources.id, placeId))
      .run();
  });
}

/**
 * The Worker has been through the run's places, whatever came of each: the run's places are read. Where the mail is split too, this is
 * the last thing the choice waited on, and the choice is returned; where the mail is not, the end of the mail's last step queues it.
 * Called twice, it changes nothing the second time.
 */
export function finishPlaces(db: AccountDb, tenantId: string, workspaceId: string, runId: string, now: Date): DigestMessage[] {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, ['look', 'split'], now);
    if (!run) return [];
    if (run.placesReadAt === null) {
      tx.update(digestRuns).set({ placesReadAt: now.toISOString() }).where(eq(digestRuns.id, run.id)).run();
      logRun(tx, tenantId, workspaceId, { placesRead: true }, now);
    }
    const read = { ...run, placesReadAt: now.toISOString() };
    // The mail is still being looked through or split: the end of that moves the run on.
    if (run.step === 'look' || toSplit(tx, read).length > 0) return [];
    return afterTheSplits(tx, read, now, run.failure);
  });
}
