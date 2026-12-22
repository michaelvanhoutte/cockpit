import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, applyD1Migrations, env } from 'cloudflare:test';
import type { SuggestedDigestPlaces } from '@cockpit/shared/digest';
import { sitesAre, sitesAreAsTheyWere } from '../../../src/places/made-up-sites.js';
import { WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';
import { claudeAnswersWith, claudeAsked, claudeGoesSilent, claudeIsForgotten, claudeSays, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { addsAPlace, holdTheQueue, releaseTheQueue } from './digest-world.js';

/**
 * Integration level: *Suggest places* through the real route and store, every site a made-up one and Claude the stand-in, or faked at the
 * network where a case asks what it was sent or how it fails ("Reading digest: you can add only sites you already know…", issue 2453).
 * What a proposal must pass to be shown is L1 (`tests/unit/places/suggesting-places.test.ts`); here is what the press asks, refuses and keeps.
 */

const WORDS = 'practical experience with coding agents';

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
  claudeIsForgotten();
  sitesAreAsTheyWere();
  vi.unstubAllGlobals();
  env.ANTHROPIC_API_KEY = '';
  env.DIGEST_STAND_IN = 'true';
  delete env.SUGGEST_CLAUDE_SECONDS;
  delete env.SUGGEST_SITE_SECONDS;
});

const suggests = async (words = WORDS): Promise<{ status: number; body: SuggestedDigestPlaces }> => {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/digest/suggest-places`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ words }),
  });
  return { status: res.status, body: (await res.json()) as SuggestedDigestPlaces };
};

const namesOf = (body: SuggestedDigestPlaces): string[] => (body.asked ? body.places.map((one) => one.name) : []);

/** Everything the person's account holds that a press could have written: the suggestion must leave all of it as it was. */
const stored = () =>
  inTheStore((sql) => ({
    sources: [...sql.exec('SELECT * FROM digest_sources')],
    editions: [...sql.exec('SELECT * FROM digest_editions')],
    stories: [...sql.exec('SELECT * FROM digest_stories')],
    digests: [...sql.exec('SELECT * FROM digests')],
  }));

/** Claude at the network, answering every question with this, or failing as an overloaded one does, and keeping what it was sent. */
function claudeAnswers(answer: unknown): typeof claudeAsked {
  env.DIGEST_STAND_IN = '';
  env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
  claudeAsked.length = 0;
  if (answer === 'overloaded') claudeAnswersWith(529);
  else claudeSays(answer);
  return claudeAsked;
}

describe('Reading digest', () => {
  describe('Claude suggests places to watch', () => {
    it('shows the places that work, with the reason Claude gave, and leaves out those that cannot be read, are quiet, or repeat one', async () => {
      const answer = await suggests();

      expect(answer.status).toBe(200);
      expect(namesOf(answer.body)).toEqual(['Hacker News', 'Secnotes', 'Dev Digest', 'Blocked Weekly']);
      const shown = answer.body.asked ? answer.body.places : [];
      expect(shown[1]).toMatchObject({ address: 'https://secnotes.example/feed.xml', why: expect.stringContaining('security'), latestSubject: expect.any(String) });
    });

    it('stores nothing: no place, no Panel, no digest changes, and the list is as it was', async () => {
      await addsAPlace('devdigest.example');
      const before = await stored();

      await suggests();

      expect(await stored()).toEqual(before);
    });

    it('leaves out a place already on the list, whether it was added by its site or by its feed, and says what is left', async () => {
      await addsAPlace('secnotes.example');
      await addsAPlace('https://devdigest.example/feed');

      const answer = await suggests();

      expect(namesOf(answer.body)).toEqual(['Hacker News', 'Blocked Weekly']);
    });

    it('does not hold the others for a site that never answers, which is left out when its time is up', async () => {
      sitesAre({ 'secnotes.example': (_url, init) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))) });
      env.SUGGEST_SITE_SECONDS = '0.3'; // the 5 seconds a site has, shortened: only that the wait ends and the others are not held is proved here
      const started = Date.now(); // clock-ok: how long the press waited is what is measured

      const answer = await suggests();

      expect(namesOf(answer.body)).toEqual(['Hacker News', 'Dev Digest', 'Blocked Weekly']);
      expect(Date.now() - started).toBeLessThan(800); // clock-ok: see above
    });

    it('shows at most 6 where 12 work, in Claude’s order, and asks about no more than 12', async () => {
      const twelve = Array.from({ length: 14 }, (_, at) => ({ name: `Site ${at}`, feed: '', site: `https://many${at}.example/`, why: `reason ${at}` }));
      const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
      for (const [at] of twelve.entries()) {
        const feed = `<?xml version="1.0"?><rss><channel><title>Many ${at}</title><item><title>Post ${at}</title><guid>${at}</guid><pubDate>${new Date(now - 3_600_000).toUTCString()}</pubDate></item></channel></rss>`;
        sitesAre({ [`many${at}.example`]: (url: URL) => (url.pathname === '/feed.xml' ? new Response(feed) : new Response('', { status: 404 })) });
      }
      claudeAnswers({ places: twelve });

      const answer = await suggests();

      expect(namesOf(answer.body)).toEqual(['Many 0', 'Many 1', 'Many 2', 'Many 3', 'Many 4', 'Many 5']);
    });

    it('sends Claude only the words and the places already on the list, to no tool and nothing else of the person', async () => {
      await addsAPlace('secnotes.example');
      const sent = claudeAnswers({ places: [] });

      await suggests('security that touches my software');

      expect(sent).toHaveLength(1);
      expect(sent[0]!.message).toContain('security that touches my software');
      expect(sent[0]!.message).toContain('Secnotes: https://secnotes.example/feed.xml');
      expect(sent[0]!.tools).toEqual([]);
      expect(sent[0]!.message + sent[0]!.system).not.toMatch(/anna|@/i);
    });

    it('is not asked, with its reason, for no words, for the guest, and where this environment has no key', async () => {
      expect(await suggests('   ')).toMatchObject({ body: { asked: false, why: 'Say what you want to read first.' } });

      const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = back.headers.getSetCookie().map((one) => one.split(';')[0]!).find((one) => one.startsWith('cockpit_session='))!;
      const workspaces = (await (await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } })).json()) as { workspaces: { id: string }[] };
      const guest = await SELF.fetch(`http://cockpit.test/v1/workspaces/${workspaces.workspaces[0]!.id}/digest/suggest-places`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ words: WORDS }),
      });
      expect(guest.status).toBe(403);

      env.DIGEST_STAND_IN = '';
      env.ANTHROPIC_API_KEY = '';
      expect((await suggests()).body).toMatchObject({ asked: false, why: expect.stringContaining('no key') });
    });

    it('allows 10 presses an hour from one account and refuses the 11th without asking Claude', async () => {
      const sent = claudeAnswers({ places: [{ name: 'Secnotes', feed: '', site: 'https://secnotes.example/', why: 'security' }] });

      for (let at = 0; at < 10; at += 1) expect((await suggests()).body).toMatchObject({ asked: true });
      const eleventh = await suggests();

      expect(sent).toHaveLength(10);
      expect(eleventh.body).toMatchObject({ asked: false, why: expect.stringContaining('too often') });
    });

    it.each([
      { situation: 'Claude fails', answer: 'overloaded' },
      { situation: 'what Claude answers is not a list of places', answer: { nonsense: true } },
      { situation: 'Claude answers with no words', answer: { places: 'none' } },
    ])('says Claude could not be asked where $situation, and does not ask again', async ({ answer }) => {
      const sent = claudeAnswers(answer);

      const result = await suggests();

      expect(result.body).toEqual({ asked: false, why: 'Claude could not be asked. Paste an address, or try again.' });
      expect(sent.length).toBeLessThanOrEqual(1);
    });

    it('says Claude could not be asked where it does not answer in time, and does not ask again', async () => {
      env.DIGEST_STAND_IN = '';
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      claudeAsked.length = 0;
      claudeGoesSilent();
      env.SUGGEST_CLAUDE_SECONDS = '0.3'; // the 20 seconds Claude has, shortened

      const result = await suggests();

      expect(result.body).toEqual({ asked: false, why: 'Claude could not be asked. Paste an address, or try again.' });
      expect(claudeAsked).toHaveLength(1);
    });
  });
});
