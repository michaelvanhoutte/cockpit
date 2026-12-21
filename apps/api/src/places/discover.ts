import { judgeNamed, judgeTyped } from './address.js';
import { feedsNamedBy, newestOf, parseFeed, type Feed, type Post } from './feed.js';
import { readHackerNews, HACKER_NEWS_ADDRESS, isHackerNews } from './hacker-news.js';
import { readSite, type Answered, type SiteRules } from './site.js';

/**
 * Which feed an address leads to ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452,
 * decision 5): the address itself, the feed its page names, then five usual addresses. All within the one wait the person is given.
 */

/** Where a site usually keeps its feed, tried in this order when its page names none. */
export const USUAL_FEEDS = ['/feed', '/rss', '/atom.xml', '/feed.xml', '/rss.xml'] as const;

export interface PlaceFound {
  /** The feed's own address, after redirects: what the place is known by, so the site's address and its feed's are one place. */
  address: string;
  name: string;
  /** The newest post, or null where the feed holds none. */
  latest: { title: string; at: string | null } | null;
}

export type Finding = { found: true; place: PlaceFound } | { found: false; why: string };

/** A wait that ran out, or an address Cockpit may not contact, ends the search: nothing more is asked of that site. */
const stops = (answer: Answered): boolean => !answer.ok && (answer.why === 'timeout' || answer.why === 'refused');

const looksLikeFeed = (answer: Extract<Answered, { ok: true }>): Feed | null => parseFeed(answer.text);

const isNotFound = (answer: Answered): boolean => !answer.ok && answer.why === 'status' && (answer.status === 404 || answer.status === 410);

/** What a person is told where the site could not be asked or answered with nothing to read. */
function whyNot(host: string, outcome: Answered | null): string {
  if (outcome && !outcome.ok) {
    if (outcome.why === 'timeout') return `${host} did not answer in time.`;
    if (outcome.why === 'refused') return outcome.message ?? 'Cockpit does not read that address.';
    if (outcome.why === 'redirects') return `${host} sent Cockpit around too many times.`;
    if (outcome.why === 'status' && (outcome.status === 404 || outcome.status === 410)) return 'Nothing was found at that address.';
    if (outcome.why === 'network') return `${host} could not be reached.`;
  }
  return `No news feed was found on ${host}, so it can’t be added.`;
}

/**
 * The place an address leads to, or why there is none. Contacts only addresses `decision 7` allows, and gives up where the person's wait
 * (`rules.until`) is spent. Hacker News is read through its own search service, since its feed has no votes.
 */
export async function findPlace(typed: string, rules: SiteRules): Promise<Finding> {
  const judged = judgeTyped(typed, rules.own);
  if (!judged.ok) return { found: false, why: judged.why };
  const host = judged.url.hostname.replace(/^www\./i, '');

  if (isHackerNews(judged.url)) {
    const read = await readHackerNews(rules, { since: rules.now() - 7 * 86_400_000 });
    if (!read.ok) return { found: false, why: whyNot(host, { ok: false, why: read.why }) };
    const newest = read.posts.slice().sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0] ?? null;
    return { found: true, place: { address: HACKER_NEWS_ADDRESS, name: 'Hacker News', latest: newest ? { title: newest.title, at: newest.at } : null } };
  }

  const fromFeed = (answer: Extract<Answered, { ok: true }>, feed: Feed): Finding => {
    // A time in the future counts as now, so a feed cannot hold a place's latest post at a date that never passes.
    const now = rules.now();
    const newest = newestOf(feed.posts.map((post) => (post.at !== null && Date.parse(post.at) > now ? { ...post, at: new Date(now).toISOString() } : post)));
    return {
      found: true,
      place: { address: answer.url.href, name: feed.title !== '' ? feed.title : host, latest: newest ? { title: newest.title, at: newest.at } : null },
    };
  };

  // 1. The address itself.
  const first = await readSite(judged.url, rules);
  if (first.ok) {
    const feed = looksLikeFeed(first);
    if (feed) return fromFeed(first, feed);
  }
  if (stops(first)) return { found: false, why: whyNot(host, first) };

  // 2. The feed its page names: the first, where it names several, by its own address or a relative one.
  if (first.ok) {
    const named = feedsNamedBy(first.text)[0];
    if (named !== undefined) {
      const target = judgeNamed(named, first.url, rules.own);
      if (target.ok) {
        const second = await readSite(target.url, rules);
        if (second.ok) {
          const feed = looksLikeFeed(second);
          if (feed) return fromFeed(second, feed);
        } else if (stops(second)) return { found: false, why: whyNot(host, second) };
      }
    }
  }

  // 3. Five usual addresses, which also serves a page that refuses Cockpit while its feed answers.
  // What a person is told is the most telling answer: the page's own, unless that was only "not found" and a usual address sent Cockpit around in circles.
  let told: Answered | null = first.ok ? null : first;
  for (const path of USUAL_FEEDS) {
    const usual = judgeNamed(path, judged.url, rules.own);
    if (!usual.ok) continue;
    const answer = await readSite(usual.url, rules);
    if (answer.ok) {
      const feed = looksLikeFeed(answer);
      if (feed) return fromFeed(answer, feed);
    } else if (stops(answer)) return { found: false, why: whyNot(host, answer) };
    else if (told !== null && isNotFound(told) && answer.why === 'redirects') told = answer;
  }
  // Said by the page itself where it could not be had: not found, refused, unreachable. Otherwise nothing was a feed.
  return { found: false, why: whyNot(host, told) };
}

/** The posts of a feed at an address, or why they could not be had: the morning's read of one place. */
export async function readFeedAt(address: string, rules: SiteRules): Promise<{ ok: true; posts: Post[]; title: string } | { ok: false; why: string }> {
  const judged = judgeTyped(address, rules.own);
  if (!judged.ok) return { ok: false, why: judged.why };
  const answer = await readSite(judged.url, rules);
  if (!answer.ok) return { ok: false, why: whyUnread(answer) };
  const feed = parseFeed(answer.text);
  if (!feed) return { ok: false, why: 'Its answer is no longer a feed' };
  return { ok: true, posts: feed.posts, title: feed.title };
}

/** Why a place could not be read, as a short sentence for the row it is kept on. */
function whyUnread(answer: Extract<Answered, { ok: false }>): string {
  if (answer.why === 'status') return `The site answered ${answer.status}`;
  if (answer.why === 'timeout') return 'The site did not answer in time';
  if (answer.why === 'redirects') return 'The site sent Cockpit around too many times';
  if (answer.why === 'refused') return 'The site sent Cockpit to an address it does not read';
  return 'The site could not be reached';
}
