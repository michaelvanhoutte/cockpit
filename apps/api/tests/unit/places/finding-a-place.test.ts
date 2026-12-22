import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPlace, readFeedAt, USUAL_FEEDS } from '../../../src/places/discover.js';
import { ownHostsOf } from '../../../src/places/address.js';
import { rulesFor, SITE_BYTES_MOST, SITE_SECONDS, type SiteFetch } from '../../../src/places/site.js';
import { readHackerNews } from '../../../src/places/hacker-news.js';

/**
 * Nothing real: which feed an address leads to, and what Cockpit asks of a site on the way ("Reading digest: it reads only newsletters:
 * add sites by pasting their address…", issue 2452). The sites are a table of answers; nothing is sent anywhere.
 */
const own = ownHostsOf(['https://cockpit.example.test']);
const NOW = Date.UTC(2026, 11, 20, 8, 0, 0);

const feed = (title = 'Secnotes', posts = '<item><title>Newest</title><guid>1</guid><pubDate>Sun, 20 Dec 2026 06:00:00 GMT</pubDate></item><item><title>Older</title><guid>2</guid><pubDate>Sat, 19 Dec 2026 06:00:00 GMT</pubDate></item>') =>
  `<?xml version="1.0"?><rss><channel><title>${title}</title>${posts}</channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Dev Digest</title><entry><title>Plan</title><link href="https://dev.example/plan"/><id>p1</id><updated>2026-12-20T05:00:00Z</updated></entry></feed>`;
const html = (head = '') => `<html><head>${head}</head><body>A site</body></html>`;

type Answer = { status?: number; body?: string; location?: string; hang?: boolean };

interface Sent {
  url: string;
  init: RequestInit;
}

/** A network of sites: each address answers as the table says, and one not in it is not found. */
function sites(table: Record<string, Answer>) {
  const sent: Sent[] = [];
  const fetchFrom: SiteFetch = (input, init) => {
    sent.push({ url: input, init });
    const answer = table[input] ?? { status: 404, body: 'Not found' };
    if (answer.hang) {
      return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    if (answer.location) return Promise.resolve(new Response(null, { status: answer.status ?? 302, headers: { location: answer.location } }));
    return Promise.resolve(new Response(answer.body ?? '', { status: answer.status ?? 200 }));
  };
  return { sent, rules: () => rulesFor(fetchFrom, own, () => NOW) };
}

afterEach(() => vi.useRealTimers());

describe('Reading digest', () => {
  describe('An address leads to the news it has', () => {
    it.each([
      { situation: 'a feed’s own address, RSS', table: { 'https://secnotes.example/feed.xml': { body: feed() } }, typed: 'https://secnotes.example/feed.xml', name: 'Secnotes', latest: 'Newest' },
      { situation: 'a feed’s own address, Atom', table: { 'https://dev.example/atom': { body: atom } }, typed: 'dev.example/atom', name: 'Dev Digest', latest: 'Plan' },
      {
        situation: 'a page naming one feed',
        table: { 'https://secnotes.example/': { body: html('<link rel="alternate" type="application/rss+xml" href="https://secnotes.example/rss.xml">') }, 'https://secnotes.example/rss.xml': { body: feed() } },
        typed: 'secnotes.example',
        name: 'Secnotes',
        latest: 'Newest',
      },
      {
        situation: 'a page naming a feed by a relative address',
        table: { 'https://secnotes.example/blog/': { body: html('<link rel="alternate" type="application/atom+xml" href="../feed.atom">') }, 'https://secnotes.example/feed.atom': { body: atom } },
        typed: 'https://secnotes.example/blog/',
        name: 'Dev Digest',
        latest: 'Plan',
      },
      {
        situation: 'a page naming two feeds, which is the first',
        table: {
          'https://secnotes.example/': { body: html('<link rel="alternate" type="application/rss+xml" href="/first.xml"><link rel="alternate" type="application/rss+xml" href="/second.xml">') },
          'https://secnotes.example/first.xml': { body: feed('First feed') },
          'https://secnotes.example/second.xml': { body: feed('Second feed') },
        },
        typed: 'secnotes.example',
        name: 'First feed',
        latest: 'Newest',
      },
      {
        situation: 'a page naming none, with a feed at a usual address',
        table: { 'https://devdigest.example/': { body: html() }, 'https://devdigest.example/atom.xml': { body: atom } },
        typed: 'devdigest.example',
        name: 'Dev Digest',
        latest: 'Plan',
      },
      {
        situation: 'a page that refuses Cockpit while its feed answers',
        table: { 'https://blocked.example/': { status: 403, body: 'Forbidden' }, 'https://blocked.example/feed': { body: feed('Blocked Weekly') } },
        typed: 'blocked.example',
        name: 'Blocked Weekly',
        latest: 'Newest',
      },
      {
        situation: 'a feed with no posts',
        table: { 'https://empty.example/feed': { body: feed('Quiet', '') } },
        typed: 'empty.example/feed',
        name: 'Quiet',
        latest: null,
      },
    ])('finds the place from $situation', async ({ table, typed, name, latest }) => {
      const found = await findPlace(typed, sites(table).rules());

      expect(found).toMatchObject({ found: true, place: { name } });
      expect(found.found && found.place.latest?.title).toBe(latest ?? undefined);
    });

    it('knows a site’s address and its feed’s address as one place', async () => {
      const net = sites({
        'https://secnotes.example/': { body: html('<link rel="alternate" type="application/rss+xml" href="/feed.xml">') },
        'https://secnotes.example/feed.xml': { body: feed() },
      });

      const bySite = await findPlace('secnotes.example', net.rules());
      const byFeed = await findPlace('https://secnotes.example/feed.xml', net.rules());

      expect(bySite.found && byFeed.found && bySite.place.address).toBe(byFeed.found && byFeed.place.address);
    });

    it('names the place by its address where its feed has no title', async () => {
      const found = await findPlace('https://untitled.example/feed', sites({ 'https://untitled.example/feed': { body: feed('') } }).rules());

      expect(found).toMatchObject({ found: true, place: { name: 'untitled.example' } });
    });

    it('asks the five usual addresses, in order, and no more', async () => {
      const net = sites({ 'https://plain.example/': { body: html() } });

      const found = await findPlace('plain.example', net.rules());

      expect(found).toEqual({ found: false, why: 'No news feed was found on plain.example, so it can’t be added.' });
      expect(net.sent.map((one) => one.url)).toEqual(['https://plain.example/', ...USUAL_FEEDS.map((path) => `https://plain.example${path}`)]);
    });

    it('counts a post dated in the future, or in a year no store can hold, as no later than now', async () => {
      const posts = '<item><title>Future</title><guid>1</guid><pubDate>Fri, 01 Jan 2100 00:00:00 GMT</pubDate></item><item><title>Far</title><guid>2</guid><pubDate>Sat, 01 Jan 12345 00:00:00 GMT</pubDate></item>';

      const found = await findPlace('https://secnotes.example/feed.xml', sites({ 'https://secnotes.example/feed.xml': { body: feed('Secnotes', posts) } }).rules());

      expect(found).toMatchObject({ found: true, place: { latest: { title: 'Future', at: new Date(NOW).toISOString() } } });
    });

    it('tells a page that is not found what a usual address said instead, where that was more telling', async () => {
      const net = sites({ 'https://loop.example/feed': { status: 302, location: 'https://loop.example/feed' } });

      const found = await findPlace('loop.example/old-page', net.rules());

      expect(found).toEqual({ found: false, why: 'loop.example sent Cockpit around too many times.' });
    });

    it('says a page that is not found is not found, apart from there being no feed', async () => {
      const found = await findPlace('gone.example/old-page', sites({}).rules());

      expect(found).toEqual({ found: false, why: 'Nothing was found at that address.' });
    });

    it('says a site that did not answer in time did not, after the 10 seconds a person waits', async () => {
      vi.useFakeTimers();
      const net = sites({ 'https://slow.example/': { hang: true } });

      const waiting = findPlace('slow.example', net.rules());
      await vi.advanceTimersByTimeAsync(SITE_SECONDS * 1000);

      expect(await waiting).toEqual({ found: false, why: 'slow.example did not answer in time.' });
      expect(net.sent).toHaveLength(1);
    });

    it('says a site that cannot be reached cannot', async () => {
      const unreachable: SiteFetch = () => Promise.reject(new TypeError('no such host'));

      const found = await findPlace('nowhere.example', rulesFor(unreachable, own, () => NOW));

      expect(found).toMatchObject({ found: false, why: expect.stringContaining('could not be reached') });
    });

    it.each([
      { situation: 'is not an address', typed: 'not an address' },
      { situation: 'is a bare IP address', typed: 'http://192.168.1.1/' },
      { situation: 'is Cockpit’s own address', typed: 'https://cockpit.example.test/' },
    ])('asks nothing of what $situation', async ({ typed }) => {
      const net = sites({});

      const found = await findPlace(typed, net.rules());

      expect(found.found).toBe(false);
      expect(net.sent).toEqual([]);
    });

    it('takes Hacker News by any of its addresses, as one place with the newest story that has votes', async () => {
      const day = Math.floor(NOW / 1000);
      const search = JSON.stringify({ hits: [{ objectID: '1', title: 'Newest with votes', url: 'https://a.example/x', points: 90, created_at_i: day - 3600 }, { objectID: '2', title: 'Older', url: null, points: 400, created_at_i: day - 7200 }] });
      const net = sites({});
      const rules = rulesFor((input, init) => (new URL(input).hostname === 'hn.algolia.com' ? Promise.resolve(new Response(search)) : net.rules().fetch(input, init)), own, () => NOW);

      const a = await findPlace('news.ycombinator.com', rules);
      const b = await findPlace('https://news.ycombinator.com/newest', rules);

      expect(a).toMatchObject({ found: true, place: { name: 'Hacker News', latest: { title: 'Newest with votes' } } });
      expect(a.found && b.found && a.place.address).toBe(b.found && b.place.address);
      expect(net.sent).toEqual([]);
    });
  });

  describe('Cockpit contacts only public addresses', () => {
    it.each([
      { situation: 'a bare IP address', to: 'http://169.254.169.254/latest/' },
      { situation: 'localhost', to: 'http://localhost/admin' },
      { situation: 'Cockpit’s own address', to: 'https://cockpit.example.test/v1/me' },
      { situation: 'another port', to: 'https://secnotes.example:8443/feed' },
      { situation: 'an address holding a password', to: 'https://u:p@secnotes.example/feed' },
    ])('refuses a site that redirects to $situation, and never asks it', async ({ to }) => {
      const net = sites({ 'https://secnotes.example/': { location: to } });

      const found = await findPlace('secnotes.example', net.rules());

      expect(found).toMatchObject({ found: false, why: expect.stringContaining('does not read that address') });
      expect(net.sent.map((one) => one.url)).toEqual(['https://secnotes.example/']);
    });

    it('follows three redirects and refuses a fourth', async () => {
      const chain = (hops: number) => {
        const table: Record<string, Answer> = {};
        for (let at = 0; at < hops; at += 1) table[`https://hop${at}.example/`] = { location: `https://hop${at + 1}.example/` };
        table[`https://hop${hops}.example/`] = { body: feed() };
        return table;
      };

      const three = await findPlace('hop0.example', sites(chain(3)).rules());
      const four = await findPlace('hop0.example', sites(chain(4)).rules());

      expect(three).toMatchObject({ found: true });
      expect(four).toMatchObject({ found: false, why: 'hop0.example sent Cockpit around too many times.' });
    });

    it('sends only a GET with no cookie, credential or body, and never a word of the person', async () => {
      const net = sites({ 'https://secnotes.example/feed': { body: feed() } });

      await findPlace('secnotes.example/feed', net.rules());
      await readFeedAt('https://secnotes.example/feed', net.rules());

      for (const call of net.sent) {
        const headers = new Headers(call.init.headers);
        expect(call.init.method).toBe('GET');
        expect(call.init.body).toBeUndefined();
        expect(call.init.redirect).toBe('manual');
        expect([...headers.keys()].sort()).toEqual(['accept', 'user-agent']);
        expect(headers.get('cookie')).toBeNull();
        expect(headers.get('authorization')).toBeNull();
        expect(call.url).not.toContain('?');
      }
    });

    it('reads at most 2 MB of an answer, and the posts that arrived whole in it', async () => {
      const post = (id: number) => `<item><title>Post ${id}</title><guid>${id}</guid><description>${'x'.repeat(5_000)}</description></item>`;
      const whole = Array.from({ length: 600 }, (_, at) => post(at)).join('');
      const body = `<?xml version="1.0"?><rss><channel><title>Big</title>${whole}`;
      expect(body.length).toBeGreaterThan(SITE_BYTES_MOST);

      const read = await readFeedAt('https://big.example/feed', sites({ 'https://big.example/feed': { body } }).rules());

      expect(read.ok && read.posts.length).toBeGreaterThan(300 - 1);
      expect(read.ok && read.posts.at(-1)?.title).toMatch(/^Post \d+$/);
    });

    it('reads Hacker News through its search service only, asking for stories with votes', async () => {
      const net = sites({ 'https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points%3E%3D60%2Ccreated_at_i%3E1': { body: '{"hits":[]}' } });

      await readHackerNews(net.rules(), { since: 1_500 });

      const asked = new URL(net.sent[0]!.url);
      expect(asked.origin + asked.pathname).toBe('https://hn.algolia.com/api/v1/search_by_date');
      expect(asked.searchParams.get('numericFilters')).toBe('points>=60,created_at_i>1');
    });

    it.each([
      { situation: 'has no url field, as an Ask HN story has none', hit: { objectID: '7', title: 'Ask HN: what do you use?', points: 120, created_at_i: 10 } },
      { situation: 'has a null url', hit: { objectID: '7', title: 'Ask HN: what do you use?', url: null, points: 120, created_at_i: 10 } },
    ])('takes a story that $situation as a discussion with no link', async ({ hit }) => {
      const rules = rulesFor(() => Promise.resolve(new Response(JSON.stringify({ hits: [hit] }))), own, () => NOW);

      const read = await readHackerNews(rules, { since: 1_500 });

      expect(read.ok && read.posts).toEqual([
        { id: '7', title: 'Ask HN: what do you use?', link: null, description: '', at: '1970-01-01T00:00:10.000Z', votes: 120, discussion: 'https://news.ycombinator.com/item?id=7' },
      ]);
    });
  });
});
