import {
  DIGEST_HN_DAYS,
  DIGEST_HN_POSTS_MOST,
  DIGEST_HN_VOTES_LEAST,
  DIGEST_PLACE_DAYS,
  DIGEST_PLACE_POSTS_MOST,
} from '@cockpit/shared/digest';
import type { Post } from './feed.js';

/**
 * How much of a place one morning puts forward ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue
 * 2452): its newest new posts of the last 7 days, at most 20; Hacker News, most votes first, of those with enough votes and not too old,
 * at most 60. Pure. **A post is new where it was not stored before**, and a place already read puts forward nothing older than what it
 * put forward last, so the posts left out the first morning are not found again the next. (A feed with no times has no such guard: the posts left out follow on the next mornings, 20 at a time.)
 */

const DAY = 86_400_000;

/** A post that is put forward, with the time it counts as having: a post with no time counts as new when it is first seen. */
export interface PutForward extends Post {
  at: string;
}

export interface WhatIsKnown {
  now: Date;
  /** The ids of the posts this place has stored lately. */
  known: ReadonlySet<string>;
  /** When the newest post stored for it was posted, or null where none was: a place read for the first time looks 7 days back. */
  newestStoredAt: string | null;
}

/** The posts of an ordinary place to put forward. */
export function postsOfAPlace(posts: readonly Post[], { now, known, newestStoredAt }: WhatIsKnown): PutForward[] {
  const sevenDays = now.getTime() - DIGEST_PLACE_DAYS * DAY;
  const since = newestStoredAt === null ? sevenDays : Math.max(sevenDays, Date.parse(newestStoredAt));
  return posts
    .filter((post) => !known.has(post.id))
    .map((post, listed) => ({ ...post, listed, at: post.at !== null && Date.parse(post.at) <= now.getTime() ? post.at : now.toISOString() }))
    .filter((post) => Date.parse(post.at) >= since)
    // Posts of one time (every post of a feed with no times) keep the order the feed lists them, newest first.
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.listed - b.listed))
    .slice(0, DIGEST_PLACE_POSTS_MOST)
    .map(({ listed: _listed, ...post }) => post);
}

/** The stories of Hacker News to put forward: enough votes, not too old, most votes first. */
export function postsOfHackerNews(posts: readonly Post[], { now, known, newestStoredAt }: WhatIsKnown): PutForward[] {
  const reach = now.getTime() - (newestStoredAt === null ? DIGEST_PLACE_DAYS : DIGEST_HN_DAYS) * DAY;
  return posts
    .filter((post) => !known.has(post.id) && (post.votes ?? 0) >= DIGEST_HN_VOTES_LEAST && post.at !== null && Date.parse(post.at) >= reach)
    .map((post) => ({ ...post, at: post.at! }))
    .sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0) || (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, DIGEST_HN_POSTS_MOST);
}
