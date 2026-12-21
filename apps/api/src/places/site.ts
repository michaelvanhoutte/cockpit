import { judgeNamed, judgeTyped, mayContact, NOT_READ } from './address.js';

/**
 * Asking a site for one page, for the reading digest's places ("Reading digest: it reads only newsletters: add sites by pasting their
 * address…", issue 2452, decision 7). **The only code that contacts an address a person gave.**
 *
 * Only a GET, with no cookie, credential or word of the person; at most 3 redirects, each judged as the first address was; at most 2 MB
 * of the answer; and no wait past `until`. What is asked and judged is the address alone.
 */

/** The most of an answer that is read. */
export const SITE_BYTES_MOST = 2 * 1024 * 1024;
/** The most redirects followed. */
export const REDIRECTS_MOST = 3;
/** How long a person waits at most for an address to be added, and how long each place's read takes in the morning. */
export const SITE_SECONDS = 10;

/** What the network is asked with: `fetch`'s own shape, so a test or the made-up sites stand in for it. */
export type SiteFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface SiteRules {
  fetch: SiteFetch;
  /** The hosts of Cockpit itself, which are never contacted. */
  own: readonly string[];
  /** The moment, in milliseconds since the epoch, after which nothing more is waited for. */
  until: number;
  now: () => number;
}

export type Answered =
  | { ok: true; url: URL; status: number; contentType: string; text: string; truncated: boolean }
  | { ok: false; why: 'refused' | 'redirects' | 'timeout' | 'status' | 'network'; status?: number; message?: string };

/** What is asked of every site, whoever the person is: no cookie, no credential, no referrer. (A Worker keeps no cookies, and sends nothing but what is given here.) */
export const SITE_HEADERS = { accept: 'text/html,application/rss+xml,application/atom+xml,application/xml,text/xml,application/json;q=0.9,*/*;q=0.5', 'user-agent': 'Cockpit reading digest' } as const;

export class TimedOut extends Error {}

/** Waits for `promise` until the deadline; the request is told to stop when it passes. */
async function within<T>(rules: SiteRules, controller: AbortController, run: () => Promise<T>): Promise<T> {
  const left = rules.until - rules.now();
  if (left <= 0) throw new TimedOut();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Told first, so the answer is the wait that ran out and not the request it stopped.
      reject(new TimedOut());
      controller.abort();
    }, left);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The body of an answer, at most `SITE_BYTES_MOST` of it, as text. */
async function bodyOf(response: Response): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const chunks: Uint8Array[] = [];
  let length = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = SITE_BYTES_MOST - length;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      length += room;
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    length += value.byteLength;
  }
  const joined = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(joined), truncated };
}

/** One page of a site, a first address already judged. Follows redirects only to addresses that may be contacted. */
export async function readSite(first: URL, rules: SiteRules): Promise<Answered> {
  let url = first;
  for (let hops = 0; ; hops += 1) {
    if (!mayContact(url, rules.own)) return { ok: false, why: 'refused', message: NOT_READ };
    const controller = new AbortController();
    let response: Response;
    try {
      response = await within(rules, controller, () =>
        rules.fetch(url.href, { method: 'GET', headers: { ...SITE_HEADERS }, redirect: 'manual', signal: controller.signal }),
      );
    } catch (error) {
      if (error instanceof TimedOut || (error instanceof DOMException && error.name === 'TimeoutError')) return { ok: false, why: 'timeout' };
      return { ok: false, why: 'network' };
    }
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      await response.body?.cancel().catch(() => undefined);
      if (hops >= REDIRECTS_MOST) return { ok: false, why: 'redirects' };
      const next = judgeNamed(response.headers.get('location')!, url, rules.own);
      if (!next.ok) return { ok: false, why: 'refused', message: next.why };
      url = next.url;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, why: 'status', status: response.status };
    }
    try {
      const { text, truncated } = await within(rules, controller, () => bodyOf(response));
      return { ok: true, url, status: response.status, contentType: response.headers.get('content-type') ?? '', text, truncated };
    } catch (error) {
      if (error instanceof TimedOut) return { ok: false, why: 'timeout' };
      return { ok: false, why: 'network' };
    }
  }
}

/** The rules for one wait of `seconds`, from now. */
export function rulesFor(fetch: SiteFetch, own: readonly string[], now: () => number, seconds: number = SITE_SECONDS): SiteRules {
  return { fetch, own, now, until: now() + seconds * 1000 };
}

export { judgeNamed, judgeTyped };
