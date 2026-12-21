import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { sitesAre, sitesAreAsTheyWere } from '../../../src/places/made-up-sites.js';
import { ACCOUNT_NAME, WORKSPACE_ID, inStoreAsItIs, inTheStore, keepingPanelOne, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { gmailAnswersAgain, gmailAnswersWith, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import {
  addsAPlace,
  addsEvery,
  connectGmail,
  daysAgo,
  deliversEveryJobTwice,
  deliversEverything,
  holdTheQueue,
  looksThroughTheMailbox,
  mailboxHolds,
  nextId,
  pageOf,
  post,
  queuedJobs,
  releaseTheQueue,
  deliver,
  dropsTheQueue,
  type Mail,
} from './digest-world.js';

/**
 * Integration level: places to watch of the reading digest, through the real routes, queue handler and store, every site a made-up one
 * ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452). Whether an address leads to a feed and
 * which posts a place puts forward are L1 (`apps/api/tests/unit/places/`); what is under test here is what the store keeps, refuses and
 * does in the morning.
 */

const WANTS = 'practical experience with coding agents';

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
  gmailAnswersAgain();
  sitesAreAsTheyWere();
});

const facts = () =>
  inTheStore((sql) => ({
    sources: [...sql.exec<{ id: string; name: string; address: string; kind: string; connector_id: string; added_at: string | null; read_at: string | null; read_failure: string | null; latest_subject: string | null }>(
      'SELECT id, name, address, kind, connector_id, added_at, read_at, read_failure, latest_subject FROM digest_sources ORDER BY created_at, name',
    )],
    stories: [...sql.exec<{ title: string; summary: string; link: string | null; item_id: string | null; pick: string | null; same_as_id: string | null; votes: number | null; kind: string }>(
      'SELECT s.title, s.summary, s.link, s.item_id, s.pick, s.same_as_id, e.votes, o.kind FROM digest_stories s JOIN digest_editions e ON e.id = s.edition_id JOIN digest_sources o ON o.id = e.source_id ORDER BY s.created_at, s.position, s.title',
    )],
    editions: [...sql.exec<{ source_id: string; read_state: string | null; split_at: string | null; kind: string }>(
      'SELECT e.source_id, e.read_state, e.split_at, o.kind FROM digest_editions e JOIN digest_sources o ON o.id = e.source_id',
    )],
    runs: [...sql.exec<{ step: string; ended_at: string | null; failure: string | null; picked: number; newsletters: number; places_read_at: string | null }>('SELECT step, ended_at, failure, picked, newsletters, places_read_at FROM digest_runs ORDER BY started_at')],
    tries: [...sql.exec('SELECT name FROM commands WHERE name = \'try_digest_place\'')].length,
  }));

const added = async (address: string) => {
  const answer = await addsAPlace(address);
  expect(answer.status).toBe(200);
  expect(answer.body.added).toBe(true);
  return answer.body as Extract<typeof answer.body, { added: true }>;
};

/** Places added, then a digest turned on with Panel 1 and no mailbox; the first digest's steps are left queued. */
async function digestOnPlaces(addresses: readonly string[]): Promise<{ panelId: string }> {
  const panelId = await keepingPanelOne();
  for (const address of addresses) await added(address);
  const answer = await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } });
  expect(answer.status).toBe(200);
  await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
  await vi.waitFor(() => expect(queuedJobs().length).toBeGreaterThan(0));
  return { panelId };
}

describe('Reading digest', () => {
  describe('Adding a place to watch', () => {
    it('adds a site by its address: the place on the list is named, with its latest post, and no feed is asked of the person', async () => {
      const answer = await added('secnotes.example');

      expect(answer.place).toMatchObject({ name: 'Secnotes', address: 'https://secnotes.example/feed.xml', latestSubject: 'Hidden text in a pull request fooled a review bot', unreadable: false });
      const page = (await pageOf()).body;
      expect(page.places.map((one) => one.name)).toEqual(['Secnotes']);
      expect((await facts()).sources).toMatchObject([{ kind: 'place', connector_id: '', added_at: expect.any(String) }]);
    });

    it('finds a feed at a usual address where the page names none, and in spite of a page that refuses', async () => {
      await added('devdigest.example');
      await added('blocked.example');

      expect((await pageOf()).body.places.map((one) => one.name).sort()).toEqual(['Blocked Weekly', 'Dev Digest']);
    });

    it('is the same place where its site’s address, its feed’s address, or a redirect to it is added again', async () => {
      const first = await added('secnotes.example');
      const second = await added('https://secnotes.example/feed.xml');
      const third = await added('moved.example');

      expect([second.place.id, third.place.id]).toEqual([first.place.id, first.place.id]);
      expect((await facts()).sources).toHaveLength(1);
    });

    it.each([
      { situation: 'a site with no feed', address: 'nofeed.example', why: 'No news feed was found on nofeed.example, so it can’t be added.' },
      { situation: 'a site that redirects to a local address', address: 'sneaky.example', why: expect.stringContaining('does not read that address') },
      { situation: 'a bare IP address', address: 'http://93.184.216.34/feed', why: expect.stringContaining('does not read that address') },
      { situation: 'a site that cannot be reached', address: 'unknown-site.example', why: 'unknown-site.example could not be reached.' },
      { situation: 'words that are no address', address: 'my favourite site', why: expect.stringContaining('not a web address') },
    ])('says why $situation cannot be added, and adds nothing', async ({ address, why }) => {
      const answer = await addsAPlace(address);

      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ added: false, why });
      expect((await facts()).sources).toEqual([]);
    });

    it('takes Hacker News by its address, as a place of its own', async () => {
      const answer = await added('news.ycombinator.com');

      expect(answer.place).toMatchObject({ name: 'Hacker News', address: 'https://news.ycombinator.com/' });
    });

    it('is taken off with Remove and put back with Add, as a newsletter is', async () => {
      const { place } = await added('secnotes.example');

      expect((await post('set_newsletter_read', { sourceId: place.id, read: false })).status).toBe(200);
      expect((await pageOf()).body.places).toEqual([]);
      expect((await post('set_newsletter_read', { sourceId: place.id, read: true })).status).toBe(200);
      expect((await pageOf()).body.places.map((one) => one.id)).toEqual([place.id]);
    });

    it('holds 30 places in a Workspace, says so for the 31st, and takes it once one is taken off', async () => {
      const first = await added('secnotes.example');
      await inTheStore((sql) => {
        for (let at = 1; at < 30; at += 1) {
          sql.exec(
            `INSERT INTO digest_sources (id, tenant_id, workspace_id, connector_id, external_account_key, address, name, kind, created_at, added_at)
             SELECT ?, tenant_id, workspace_id, '', '', ?, ?, 'place', created_at, added_at FROM digest_sources WHERE id = ?`,
            `018f0000-0000-7000-8000-9${String(at).padStart(11, '0')}`,
            `https://filler${at}.example/feed`,
            `Filler ${at}`,
            first.place.id,
          );
        }
      });
      expect((await pageOf()).body.places).toHaveLength(30);

      const refused = await addsAPlace('devdigest.example');
      expect(refused.body).toMatchObject({ added: false, why: expect.stringContaining('30') });

      await post('set_newsletter_read', { sourceId: first.place.id, read: false });
      expect((await addsAPlace('devdigest.example')).body.added).toBe(true);
    });

    it('allows 60 tries an hour from one account, counted before the site is asked, and refuses the 61st without asking it', async () => {
      let asked = 0;
      sitesAre({
        'counted.example': (url) => {
          // A try asks the address itself first, then the five usual ones.
          if (url.pathname === '/') asked += 1;
          return new Response('<html></html>', { status: 404 });
        },
      });

      for (let at = 0; at < 60; at += 1) {
        const answer = await addsAPlace('counted.example');
        expect(answer.body).toMatchObject({ added: false });
      }
      const sixtyFirst = await addsAPlace('counted.example');

      expect(asked).toBe(60);
      expect(sixtyFirst.body).toMatchObject({ added: false, why: expect.stringContaining('Too many addresses') });
      expect((await facts()).tries).toBe(60);
    });

    it('refuses the guest, though the switch is set, and stores nothing', async () => {
      const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = back.headers.getSetCookie().map((one) => one.split(';')[0]!).find((one) => one.startsWith('cockpit_session='))!;
      const workspaces = (await (await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } })).json()) as { workspaces: { id: string }[] };

      const answer = await SELF.fetch(`http://cockpit.test/v1/workspaces/${workspaces.workspaces[0]!.id}/digest/places`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ address: 'secnotes.example' }),
      });

      expect(answer.status).toBe(403);
      expect(await inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) => [...sql.exec('SELECT * FROM digest_sources')].length)).toBe(0);
    });
  });

  describe('A digest’s morning reads the places', () => {
    it('makes a digest from places alone, with no mailbox connected, and files the stories on the Panel', async () => {
      const { panelId } = await digestOnPlaces(['secnotes.example', 'devdigest.example']);

      await deliversEverything();

      const held = await facts();
      expect(held.runs).toMatchObject([{ ended_at: expect.any(String), failure: null, places_read_at: expect.any(String) }]);
      expect(held.runs[0]!.picked).toBeGreaterThan(0);
      expect(held.stories.filter((one) => one.item_id !== null).length).toBe(held.runs[0]!.picked);
      expect(await inTheStore((sql) => [...sql.exec('SELECT item_id FROM panel_items WHERE panel_id = ?', panelId)].length)).toBe(held.runs[0]!.picked);
      // No post is ever due to be marked read in a mailbox.
      expect(held.editions.every((one) => one.read_state !== 'due')).toBe(true);
      expect((await pageOf()).body.digest?.last).toMatchObject({ state: 'made', places: 2, newsletters: 0 });
    });

    it('reads at most the 20 newest posts of a place, and only those of the last 7 days', async () => {
      sitesAre({
        'busy.example': (url) => {
          const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
          if (url.pathname !== '/feed') return new Response('', { status: 404 });
          const items = Array.from({ length: 30 }, (_, at) => `<item><title>Busy post ${at}</title><guid>b${at}</guid><pubDate>${new Date(now - (at + 1) * 3_600_000).toUTCString()}</pubDate></item>`).join('');
          const stale = `<item><title>Stale post</title><guid>stale</guid><pubDate>${new Date(now - 9 * 86_400_000).toUTCString()}</pubDate></item>`;
          return new Response(`<?xml version="1.0"?><rss><channel><title>Busy</title>${items}${stale}</channel></rss>`);
        },
      });
      await digestOnPlaces(['busy.example']);

      await deliversEverything();

      const titles = (await facts()).stories.map((one) => one.title);
      expect(titles).toHaveLength(20);
      expect(titles).not.toContain('Stale post');
    });

    it('is the same stories, once, where every step is delivered twice', async () => {
      await digestOnPlaces(['secnotes.example']);
      await deliversEveryJobTwice();
      const once = (await facts()).stories.length;

      await storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');
      await deliversEverything();

      expect((await facts()).stories.length).toBe(once);
    });

    it('says a place was not read, and tries it again the next morning, while the digest is made from the rest', async () => {
      await digestOnPlaces(['secnotes.example', 'devdigest.example']);
      sitesAre({ 'devdigest.example': () => new Response('Internal error', { status: 500 }) });

      await deliversEverything();

      const held = await facts();
      expect(held.runs).toMatchObject([{ ended_at: expect.any(String), failure: null }]);
      expect(held.stories.length).toBeGreaterThan(0);
      expect(held.sources.find((one) => one.name === 'Dev Digest')?.read_failure).toEqual(expect.any(String));
      expect((await pageOf()).body.places.find((one) => one.name === 'Dev Digest')?.unreadable).toBe(true);
      expect((await pageOf()).body.places.find((one) => one.name === 'Secnotes')?.unreadable).toBe(false);

      sitesAreAsTheyWere();
      await storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');
      await deliversEverything();

      expect((await pageOf()).body.places.every((one) => !one.unreadable)).toBe(true);
    });

    it('is made without a place that is taken off while the run is going, and reads no more of it', async () => {
      await digestOnPlaces(['secnotes.example', 'devdigest.example']);
      const devdigest = (await pageOf()).body.places.find((one) => one.name === 'Dev Digest')!;
      expect((await post('set_newsletter_read', { sourceId: devdigest.id, read: false })).status).toBe(200);

      await deliversEverything();

      const held = await facts();
      expect(held.runs).toMatchObject([{ ended_at: expect.any(String), failure: null }]);
      expect(held.stories.length).toBeGreaterThan(0);
      expect(held.stories.every((one) => !one.title.includes('terminal assistants') && !one.title.includes('ten minutes'))).toBe(true);
    });

    it('puts one Item for a story that two places report, naming both, and keeps the votes of Hacker News', async () => {
      await digestOnPlaces(['secnotes.example', 'news.ycombinator.com']);

      await deliversEverything();

      const held = await facts();
      const same = held.stories.filter((one) => one.title === 'Hidden text in a pull request fooled a review bot');
      expect(same).toHaveLength(2);
      // The stand-in answers one story for the one title; the other is its repeat.
      expect(same.filter((one) => one.item_id !== null)).toHaveLength(1);
      expect(same.filter((one) => one.same_as_id !== null)).toHaveLength(1);
      expect(same.map((one) => one.votes ?? 0).sort((a, b) => a - b)).toEqual([0, 1699]);
    });

    it('reads only the stories of Hacker News with 60 votes or more, most votes first', async () => {
      await digestOnPlaces(['news.ycombinator.com']);

      await deliversEverything();

      const stories = (await facts()).stories;
      expect(stories.map((one) => one.votes).sort((a, b) => b! - a!)).toEqual([1699, 412, 188, 96]);
      expect(stories.some((one) => one.title.startsWith('Ask HN'))).toBe(true);
    });

    it('waits until the emails are split and the places are read before it chooses, and chooses once', async () => {
      const panelId = await keepingPanelOne();
      await connectGmail('anna@example.com');
      const mails: Mail[] = [
        { id: 'n1', from: 'Data Notes <news@datanotes.example>', at: daysAgo(1), subject: 'Issue n1', newsletter: true },
        { id: 'n2', from: 'Weekly <hi@weekly.example>', at: daysAgo(1), subject: 'Issue n2', newsletter: true },
      ];
      mailboxHolds(mails);
      await addsEvery(await looksThroughTheMailbox());
      await added('secnotes.example');
      expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));

      const kinds = await deliversEverything();

      expect(kinds.filter((kind) => kind === 'choose-stories')).toHaveLength(1);
      expect(kinds.indexOf('choose-stories')).toBeGreaterThan(kinds.lastIndexOf('read-places'));
      expect(kinds.indexOf('choose-stories')).toBeGreaterThan(kinds.lastIndexOf('split-a-newsletter'));
      const held = await facts();
      expect(held.runs).toMatchObject([{ ended_at: expect.any(String), failure: null, newsletters: 2 }]);
      expect(new Set(held.stories.map((one) => one.kind))).toEqual(new Set(['newsletter', 'place']));
      expect((await pageOf()).body.digest?.last).toMatchObject({ places: 1, newsletters: 2 });
    });

    it('says the morning failed where no email could be split, though the places are read last and hold nothing new', async () => {
      const panelId = await keepingPanelOne();
      await connectGmail('anna@example.com');
      mailboxHolds([{ id: 'n1', from: 'The Daily Sample <daily@dailysample.example>', at: daysAgo(1), subject: 'The Daily Sample: a sandbox for agent shells, and a fix for the review bot', newsletter: true }]);
      await addsEvery(await looksThroughTheMailbox());
      sitesAre({ 'quiet.example': (url) => (url.pathname === '/feed' ? new Response('<?xml version="1.0"?><rss><channel><title>Quiet</title></channel></rss>') : new Response('', { status: 404 })) });
      await added('quiet.example');
      expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));

      await deliversEverything({ holding: ['read-places', 'split-a-newsletter', 'choose-stories'] });
      const split = queuedJobs().find((job) => job.kind === 'split-a-newsletter')!;
      const places = queuedJobs().find((job) => job.kind === 'read-places')!;
      dropsTheQueue();
      // Claude's answer cannot be used on the last try, and the places are the last to finish.
      await deliver(split, { attempts: 4 });
      await deliver(places);
      await deliversEverything();

      expect((await pageOf()).body.digest?.last).toMatchObject({ state: 'failed', failure: expect.stringContaining('could be read') });
    });

    it('says the morning failed where no mailbox could be looked through, though the places are read last and hold nothing new', async () => {
      const panelId = await keepingPanelOne();
      await connectGmail('anna@example.com');
      mailboxHolds([{ id: 'n1', from: 'The Daily Sample <daily@dailysample.example>', at: daysAgo(1), subject: 'Issue n1', newsletter: true }]);
      await addsEvery(await looksThroughTheMailbox());
      sitesAre({ 'quiet.example': (url) => (url.pathname === '/feed' ? new Response('<?xml version="1.0"?><rss><channel><title>Quiet</title></channel></rss>') : new Response('', { status: 404 })) });
      await added('quiet.example');
      expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      gmailAnswersWith(500, (call) => call.startsWith('messages'), { once: false });
      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));

      await deliversEverything({ holding: ['read-places'] });
      await deliversEverything();

      expect((await pageOf()).body.digest?.last).toMatchObject({ state: 'failed', failure: expect.any(String) });
    });

    it('leaves a place’s posts out of the emails to mark as read', async () => {
      await digestOnPlaces(['secnotes.example']);

      const kinds = await deliversEverything();

      expect(kinds).not.toContain('mark-newsletters-read');
    });
  });

  describe('A store from before places keeps what it had', () => {
    it('lists the newsletters it had, with no place, and turns the digest on from them', async () => {
      const panelId = await keepingPanelOne();
      await connectGmail('anna@example.com');
      mailboxHolds([{ id: 'n1', from: 'Data Notes <news@datanotes.example>', at: daysAgo(1), subject: 'Issue n1', newsletter: true }]);
      await addsEvery(await looksThroughTheMailbox());

      const page = (await pageOf()).body;
      expect(page.places).toEqual([]);
      expect(page.sources).toHaveLength(1);
      expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      expect(nextId()).toBeTruthy();
    });
  });
});
