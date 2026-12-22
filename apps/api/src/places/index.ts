import type { Env } from '../env.js';
import { ownHostsOf } from './address.js';
import { findPlace, readFeedAt, type Finding } from './discover.js';
import { HACKER_NEWS_ADDRESS, isHackerNewsAddress, readHackerNews } from './hacker-news.js';
import type { Post } from './feed.js';
import { madeUpSites } from './made-up-sites.js';
import { postsOfAPlace, postsOfHackerNews, type PutForward, type WhatIsKnown } from './share.js';
import { rulesFor, SITE_SECONDS, type SiteFetch } from './site.js';

/**
 * Places: the reading digest's one area that contacts a site ("Reading digest: it reads only newsletters: add sites by pasting their
 * address…", issue 2452, decision 2). It answers two questions, **which feed an address leads to**, and **what a feed holds**. Nothing
 * else in Cockpit contacts an address a person gave, and nothing else knows how a feed, or Hacker News, is read.
 *
 * Where the local stand-in is set (`DIGEST_STAND_IN`) every call goes to the made-up sites (`made-up-sites.ts`), so no test or local
 * stack reaches a real one.
 */

export interface Places {
  /**
   * Which feed an address leads to, within the 10 seconds a person waits, or within `seconds` for one of the places Claude proposed.
   * Given several addresses, the next is tried where one leads nowhere, all within the one wait.
   */
  find(typed: string | readonly string[], seconds?: number): Promise<Finding>;
  /** What one place puts forward this morning, or why it could not be read. */
  read(place: { address: string }, known: WhatIsKnown): Promise<{ ok: true; posts: PutForward[] } | { ok: false; why: string }>;
}

/** The network the places are asked through. */
export function siteFetchOf(env: Pick<Env, 'DIGEST_STAND_IN'>): SiteFetch {
  return env.DIGEST_STAND_IN === 'true' ? madeUpSites : (input, init) => fetch(input, init);
}

export function placesOf(env: Pick<Env, 'DIGEST_STAND_IN' | 'APP_ORIGIN'>, fetchWith: SiteFetch = siteFetchOf(env)): Places {
  const own = ownHostsOf([env.APP_ORIGIN]);
  const now = () => Date.now();
  return {
    async find(typed, seconds = SITE_SECONDS) {
      const rules = rulesFor(fetchWith, own, now, seconds);
      let last: Finding = { found: false, why: 'No address was given.' };
      for (const address of typeof typed === 'string' ? [typed] : typed) {
        last = await findPlace(address, rules);
        if (last.found) return last;
      }
      return last;
    },
    async read(place, known) {
      const rules = rulesFor(fetchWith, own, now, SITE_SECONDS);
      if (isHackerNewsAddress(place.address)) {
        // Seven days back the first time, else three: it is asked for the longer, and the share keeps what counts.
        const read = await readHackerNews(rules, { since: known.now.getTime() - 7 * 86_400_000 });
        return read.ok ? { ok: true, posts: postsOfHackerNews(read.posts, known) } : { ok: false, why: read.why };
      }
      const read = await readFeedAt(place.address, rules);
      return read.ok ? { ok: true, posts: postsOfAPlace(read.posts, known) } : { ok: false, why: read.why };
    },
  };
}

export { HACKER_NEWS_ADDRESS };
export type { Finding, Post, PutForward, WhatIsKnown };
export { checkProposals } from './suggest.js';
export type { Checked, Proposal } from './suggest.js';
