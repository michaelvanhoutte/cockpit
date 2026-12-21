import type { SiteFetch } from './site.js';

/**
 * The sites every call to a place goes to locally ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue
 * 2452, decision 11), as Gmail's go to a made-up mailbox: the two local stacks (`DIGEST_STAND_IN`, scripts/dev.mjs and scripts/e2e-stack.mjs)
 * and every test with storage use it, so none contacts a real site. Their names end in `.example`, which no real site has.
 *
 * Posts are dated from the moment they are asked, so a morning always finds some new. `hn.algolia.com` is Hacker News's search service.
 * A test says how a site answers differently with `sitesAre`, and puts them back with `sitesAreAsTheyWere`.
 */

type Answer = (url: URL, init: RequestInit) => Response | Promise<Response>;

const HOUR = 3_600_000;

const xml = (body: string, status = 200): Response => new Response(body, { status, headers: { 'content-type': 'application/rss+xml; charset=utf-8' } });
const page = (body: string, status = 200): Response => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const missing = (): Response => page('<html><body>Not found</body></html>', 404);

interface MadeUpPost {
  title: string;
  link: string;
  description: string;
  hoursAgo: number;
}

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An RSS feed whose posts are dated from now. */
export function rssOf(title: string, posts: readonly MadeUpPost[], now: number): string {
  const items = posts
    .map(
      (one) =>
        `<item><title>${escape(one.title)}</title><link>${one.link}</link><guid>${one.link}</guid><description>${escape(one.description)}</description><pubDate>${new Date(now - one.hoursAgo * HOUR).toUTCString()}</pubDate></item>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escape(title)}</title>${items}</channel></rss>`;
}

/** An Atom feed whose posts are dated from now. */
export function atomOf(title: string, posts: readonly MadeUpPost[], now: number): string {
  const entries = posts
    .map(
      (one) =>
        `<entry><title>${escape(one.title)}</title><link rel="alternate" href="${one.link}"/><id>${one.link}</id><summary>${escape(one.description)}</summary><updated>${new Date(now - one.hoursAgo * HOUR).toISOString()}</updated></entry>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${escape(title)}</title>${entries}</feed>`;
}

const SECNOTES: readonly MadeUpPost[] = [
  { title: 'Hidden text in a pull request fooled a review bot', link: 'https://secnotes.example/hidden-text-review-bot', description: 'White-on-white instructions in a code change were followed by an automated reviewer.', hoursAgo: 3 },
  { title: 'Rotating signing keys without a maintenance window', link: 'https://secnotes.example/rotating-signing-keys', description: 'Publish the new key beside the old one, switch, and retire the old one a week later.', hoursAgo: 20 },
];

const DEVDIGEST: readonly MadeUpPost[] = [
  { title: 'Reviewing a pull request in ten minutes', link: 'https://devdigest.example/review-in-ten-minutes', description: 'Read the tests first, then the one file the change is about.', hoursAgo: 5 },
  { title: 'A small habit for safer terminal assistants', link: 'https://devdigest.example/safer-terminal-assistants', description: 'Give the assistant a way to use a key, never the key itself.', hoursAgo: 30 },
  { title: 'What a flaky test is trying to tell you', link: 'https://devdigest.example/flaky-test-message', description: 'Most of them wait on something nobody wrote down.', hoursAgo: 50 },
];

const sites: Record<string, Answer> = {
  'secnotes.example': (url) => {
    const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
    if (url.pathname === '/') return page('<html><head><title>Secnotes</title><link rel="alternate" type="application/rss+xml" title="Secnotes" href="/feed.xml"></head><body>Secnotes</body></html>');
    if (url.pathname === '/feed.xml') return xml(rssOf('Secnotes', SECNOTES, now));
    return missing();
  },
  'devdigest.example': (url) => {
    const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
    // Its page names no feed; its feed is at a usual address.
    if (url.pathname === '/') return page('<html><head><title>Dev Digest</title></head><body>Dev Digest</body></html>');
    if (url.pathname === '/feed') return xml(atomOf('Dev Digest', DEVDIGEST, now));
    return missing();
  },
  'blocked.example': (url) => {
    const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
    // Its page refuses Cockpit while its feed answers.
    if (url.pathname === '/feed') return xml(rssOf('Blocked Weekly', [{ title: 'A post from a site that blocks robots on its page', link: 'https://blocked.example/post', description: '', hoursAgo: 8 }], now));
    return page('<html><body>Forbidden</body></html>', 403);
  },
  'quiet.example': (url) => {
    const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
    if (url.pathname === '/feed.xml') return xml(rssOf('A Quiet Site', [{ title: 'The last post, a long time ago', link: 'https://quiet.example/last', description: '', hoursAgo: 40 * 24 }], now));
    if (url.pathname === '/') return page('<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>');
    return missing();
  },
  'nofeed.example': (url) => (url.pathname === '/' ? page('<html><head><title>No feed here</title></head><body>Hello</body></html>') : missing()),
  'moved.example': (url) => new Response(null, { status: 301, headers: { location: `https://secnotes.example${url.pathname === '/' ? '/feed.xml' : url.pathname}` } }),
  'sneaky.example': () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
  'slow.example': (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
    }),
  'hn.algolia.com': () => {
    const now = Date.now(); // clock-ok: made-up stories are dated from the moment they are asked
    const story = (id: string, title: string, url: string | null, points: number, hoursAgo: number) => ({
      objectID: id,
      title,
      url,
      points,
      created_at_i: Math.floor((now - hoursAgo * HOUR) / 1000),
    });
    return Response.json({
      hits: [
        story('42000001', 'Show HN: A tiny database that fits in a single file', 'https://tinydb.example/launch', 412, 4),
        story('42000002', 'Ask HN: How do you keep up with security news?', null, 188, 9),
        story('42000003', 'Hidden text in a pull request fooled a review bot', 'https://secnotes.example/hidden-text-review-bot', 1699, 14),
        story('42000004', 'The case for boring technology, again', 'https://boring.example/again', 96, 30),
      ],
    });
  },
};

let overrides: Record<string, Answer> = {};

/** From now on these hosts answer as given, over the made-up ones. */
export function sitesAre(answers: Record<string, Answer>): void {
  overrides = { ...overrides, ...answers };
}

export function sitesAreAsTheyWere(): void {
  overrides = {};
}

/** The made-up sites as the network the places are asked through. A name no made-up site has cannot be reached, as an unknown name cannot. */
export const madeUpSites: SiteFetch = async (input, init) => {
  const url = new URL(input);
  const answer = overrides[url.hostname] ?? sites[url.hostname];
  if (!answer) throw new TypeError(`${url.hostname} could not be reached`);
  return answer(url, init);
};
