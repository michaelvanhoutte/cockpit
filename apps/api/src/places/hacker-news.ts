import { DIGEST_HN_VOTES_LEAST } from '@cockpit/shared/digest';
import type { Post } from './feed.js';
import { readSite, type SiteRules } from './site.js';

/**
 * Hacker News, read through its public search service ("Reading digest: it reads only newsletters: add sites by pasting their
 * address…", issue 2452, decision 6), because its own feed has no votes. It is a place by its address like any other: nothing outside
 * `places/` names it.
 */

/** What the place is known by, whichever address of Hacker News was typed. */
export const HACKER_NEWS_ADDRESS = 'https://news.ycombinator.com/';
export const HACKER_NEWS_SEARCH = 'https://hn.algolia.com/api/v1/search_by_date';
/** The most stories one question asks for; the newest of those with enough votes come first. */
const ASKED_FOR = 500;

export const isHackerNews = (url: URL): boolean => url.hostname.toLowerCase() === 'news.ycombinator.com';

/** Whether a stored place's address is Hacker News. */
export function isHackerNewsAddress(address: string): boolean {
  try {
    return isHackerNews(new URL(address));
  } catch {
    return false;
  }
}

interface Hit {
  objectID?: unknown;
  title?: unknown;
  url?: unknown;
  points?: unknown;
  created_at_i?: unknown;
}

function webAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** The stories with at least the votes a place counts, posted after `since` (milliseconds), newest first, as the service gave them. */
export async function readHackerNews(rules: SiteRules, { since }: { since: number }): Promise<{ ok: true; posts: Post[] } | { ok: false; why: 'timeout' | 'network' | 'refused' | 'redirects' | 'status' }> {
  const asked = new URL(HACKER_NEWS_SEARCH);
  asked.searchParams.set('tags', 'story');
  asked.searchParams.set('numericFilters', `points>=${DIGEST_HN_VOTES_LEAST},created_at_i>${Math.floor(since / 1000)}`);
  asked.searchParams.set('hitsPerPage', String(ASKED_FOR));
  const answer = await readSite(asked, rules);
  if (!answer.ok) return { ok: false, why: answer.why };
  let hits: Hit[];
  try {
    const body = JSON.parse(answer.text) as { hits?: unknown };
    hits = Array.isArray(body.hits) ? (body.hits as Hit[]) : [];
  } catch {
    return { ok: false, why: 'network' };
  }
  const posts: Post[] = [];
  for (const hit of hits) {
    const id = typeof hit.objectID === 'string' ? hit.objectID : typeof hit.objectID === 'number' ? String(hit.objectID) : '';
    const title = typeof hit.title === 'string' ? hit.title.replace(/\s+/g, ' ').trim() : '';
    if (id === '' || title === '' || typeof hit.points !== 'number' || typeof hit.created_at_i !== 'number' || !Number.isFinite(new Date(hit.created_at_i * 1000).getTime())) continue;
    posts.push({
      id,
      title,
      link: webAddress(hit.url),
      description: '',
      at: new Date(hit.created_at_i * 1000).toISOString(),
      votes: Math.floor(hit.points),
      discussion: `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}`,
    });
  }
  return { ok: true, posts };
}
