import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { sitesAre, sitesAreAsTheyWere } from '../../../src/places/made-up-sites.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, inTheStore, keepingPanelOne, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { ANTHROPIC_API, gmailAnswersAgain, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { addsAPlace, connectGmail, daysAgo, deliver, deliversEverything, holdTheQueue, looksThroughTheMailbox, mailboxHolds, addsEvery, nextId, post, queuedJobs, releaseTheQueue } from './digest-world.js';
import { madeAt, noonDaysAgo, startsByHand } from './stories-world.js';
import { STORY_SUMMARY_PATTERN } from '../../../src/ai/story-summary.js';

/**
 * Integration level: the summary of a picked web story's article, through the real routes, queue handler and store, every site a made-up
 * one and Claude the stand-in, or faked at the network where a case asks what it was sent or how it answers ("Reading digest: you can add
 * only sites you already know…", issue 2453). What an answer may become is L1 (`tests/unit/ai/story-summary.test.ts`); what is under test here
 * is which stories are asked for, what the Item keeps and what it never loses.
 */

const WANTS = 'practical experience with coding agents';
const LONG_ADDRESS = `https://plain.example/${'x'.repeat(260)}`;

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
  sitesAre({
    'plain.example': (url) => {
      const now = Date.now(); // clock-ok: made-up posts are dated from the moment they are asked
      if (url.pathname !== '/feed') return new Response('', { status: 404 });
      const post = (title: string, link: string | null, hours: number, description = '') =>
        `<item><title>${title}</title>${link === null ? '' : `<link>${link}</link>`}<guid>${title}</guid><description>${description}</description><pubDate>${new Date(now - hours * 3_600_000).toUTCString()}</pubDate></item>`;
      return new Response(
        `<?xml version="1.0"?><rss><channel><title>Plain</title>${[
          post('With its own description', 'https://plain.example/with', 1, 'What the site says of it.'),
          post('With none', 'https://plain.example/without', 2),
          post('Far too long an address', LONG_ADDRESS, 3, 'What the site says of the long one.'),
          post('No article at all', null, 4, 'Only a post.'),
        ].join('')}</channel></rss>`,
        { headers: { 'content-type': 'application/rss+xml' } },
      );
    },
  });
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
  gmailAnswersAgain();
  sitesAreAsTheyWere();
  vi.unstubAllGlobals();
  env.ANTHROPIC_API_KEY = '';
});

/** Items of the digest by title, with the words they hold and the story behind them. */
const items = () =>
  inTheStore((sql) =>
    [
      ...sql.exec<{ id: string; title: string; description: string | null; updated_at: string; left_at: string | null; story_id: string; link: string | null; kind: string }>(
        `SELECT i.id, i.title, i.description, i.updated_at, s.left_at, s.id AS story_id, s.link, o.kind
           FROM items i JOIN digest_stories s ON s.item_id = i.id JOIN digest_editions e ON e.id = s.edition_id JOIN digest_sources o ON o.id = e.source_id ORDER BY i.title`,
      ),
    ],
  );
const itemTitled = async (title: string) => (await items()).find((one) => one.title === title)!;
const descriptionOf = async (title: string) => (await itemTitled(title)).description;

/** A digest of the places, made up to the point where the summaries are queued and not yet delivered. */
async function digestIsMade(addresses: readonly string[] = ['plain.example'], { most = 10, outside = 2 }: { most?: number; outside?: number } = {}): Promise<void> {
  const panelId = await keepingPanelOne();
  for (const address of addresses) expect((await addsAPlace(address)).body.added).toBe(true);
  expect((await post('turn_on_digest', { wants: WANTS, most, outside, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
  await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
  await vi.waitFor(() => expect(queuedJobs().length).toBeGreaterThan(0));
  await deliversEverything({ holding: ['summarise-a-story'] });
  // The capture leaves each Item written a moment after it was made, ahead of the real clock: written long ago here, so a change a case makes now is not older than the Item.
  await inTheStore((sql) => {
    sql.exec('UPDATE items SET updated_at = created_at WHERE id IN (SELECT item_id FROM digest_stories WHERE item_id IS NOT NULL)');
    sql.exec('UPDATE digest_stories SET left_at = (SELECT updated_at FROM items WHERE items.id = digest_stories.item_id) WHERE item_id IS NOT NULL');
  });
}

const summaryJobs = () => queuedJobs().filter((job) => job.kind === 'summarise-a-story');
const delivered = async () => void (await deliversEverything());

/** Claude at the network, answering each article as `says` does, and keeping what it was sent. */
function claudeReadsArticles(says: (address: string) => Response | object | 'fails' | Promise<Response | object | 'fails'>) {
  const sent: { model: string; message: string; system: string; tools: unknown[]; maxTokens: number; summarySchema: { pattern?: string } }[] = [];
  env.DIGEST_STAND_IN = '';
  env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
  const before = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== ANTHROPIC_API) return before(input, init);
    const body = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body)) as { model: string; system: { text: string }[]; messages: { content: string }[]; tools: unknown[]; max_tokens: number; output_config: { format: { schema: { properties: { summary: { pattern?: string } } } } } };
    sent.push({ model: body.model, message: body.messages[0]!.content, system: body.system.map((block) => block.text).join('\n'), tools: body.tools, maxTokens: body.max_tokens, summarySchema: body.output_config.format.schema.properties.summary });
    const address = /The article: (\S+)/.exec(body.messages[0]!.content)![1]!;
    const answer = await says(address);
    if (answer === 'fails') return Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529, headers: { 'retry-after-ms': '1' } }); // as an overloaded API asks, so the one retry does not wait out the gateway's half second
    if (answer instanceof Response) return answer;
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [
        { type: 'server_tool_use', id: 'srv_1', name: 'web_fetch', input: { url: address } },
        { type: 'web_fetch_tool_result', tool_use_id: 'srv_1', content: { type: 'web_fetch_result', url: address, content: { type: 'document' } } },
        { type: 'text', text: JSON.stringify(answer) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 900, output_tokens: 90 },
    });
  });
  return sent;
}

describe('Reading digest', () => {
  describe('A picked web story gets its article’s summary', () => {
    it('replaces the place’s own description, or none, once the Items are made, and the Item still opens the article', async () => {
      await digestIsMade();
      expect(await descriptionOf('With its own description')).toContain('What the site says of it');
      expect(summaryJobs()).toHaveLength(2);

      await delivered();

      expect(await descriptionOf('With its own description')).toBe('A summary of the article at plain\\.example, written by the stand\\-in\\.');
      expect(await descriptionOf('With none')).toContain('A summary of the article at plain');
      expect((await itemTitled('With none')).link).toBe('https://plain.example/without');
      const source = await inTheStore((sql) => [...sql.exec<{ source_link: string }>("SELECT source_link FROM items WHERE title = 'With none'")][0]!.source_link);
      expect(source).toBe('https://plain.example/without');
    });

    it('queues one job for each, naming the account, the Workspace and the story and nothing of its words or address', async () => {
      await digestIsMade();

      expect(summaryJobs()).toHaveLength(2);
      for (const job of summaryJobs()) expect(Object.keys(job).sort()).toEqual(['accountName', 'kind', 'storyId', 'workspaceId']);
      expect(JSON.stringify(summaryJobs())).not.toContain('plain.example');
    });

    it('asks for no summary of a story that was not picked, which has no Item to write it in', async () => {
      await digestIsMade(['plain.example'], { most: 1, outside: 0 });

      expect((await items()).map((one) => one.title)).toEqual(['With its own description']);
      expect(summaryJobs()).toHaveLength(1);
    });

    it('keeps the place’s description where the address is over 250 characters, and where the post has no article', async () => {
      await digestIsMade();

      await delivered();

      expect(await descriptionOf('Far too long an address')).toContain('What the site says of the long one');
      expect(await descriptionOf('No article at all')).toContain('Only a post');
    });

    it('asks for no summary of a newsletter’s story, nor of a story a newsletter reported too, whose summary the Item keeps', async () => {
      const panelId = await keepingPanelOne();
      await connectGmail('anna@example.com');
      mailboxHolds([
        { id: 'n1', from: 'Data Notes <news@datanotes.example>', at: daysAgo(1), subject: 'Hidden text in a pull request fooled a review bot', newsletter: true },
        { id: 'n2', from: 'Weekly <hi@weekly.example>', at: daysAgo(1), subject: 'A story only a newsletter has', newsletter: true },
      ]);
      await addsEvery(await looksThroughTheMailbox());
      expect((await addsAPlace('secnotes.example')).body.added).toBe(true);
      expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));

      await deliversEverything({ holding: ['summarise-a-story'] });

      const made = await items();
      expect(made.map((one) => one.kind).sort()).toEqual(['newsletter', 'place', 'place']);
      // Of the three Items, one is a newsletter's and one a place's story that a newsletter told too; only 'Rotating signing keys…' is the place's alone.
      const asked = summaryJobs().map((job) => (job as { storyId: string }).storyId);
      expect(asked.map((id) => made.find((one) => one.story_id === id)?.title)).toEqual(['Rotating signing keys without a maintenance window']);
      await delivered();
      expect((await itemTitled('Hidden text in a pull request fooled a review bot')).description).not.toContain('A summary of the article');
    });

    it('sends only the article’s address, to Haiku 5.5, and nothing of the person, the place or the story', async () => {
      await digestIsMade();
      const sent = claudeReadsArticles(() => ({ readable: true, language: 'English', summary: 'What the article says.' }));

      await delivered();

      expect(sent.map((one) => one.message).sort()).toEqual(['The article: https://plain.example/with', 'The article: https://plain.example/without']);
      expect(new Set(sent.map((one) => one.model))).toEqual(new Set(['claude-haiku-5-5']));
      for (const one of sent) {
        expect(one.system).not.toContain(WANTS);
        expect(one.system + one.message).not.toMatch(/With its own description|What the site says|Plain|plain-text|anna/);
        expect(one.maxTokens).toBe(2_000);
        expect(one.summarySchema.pattern).toBe(STORY_SUMMARY_PATTERN);
        expect(one.tools).toEqual([{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 1, max_content_tokens: 20_000, allowed_callers: ['direct'] }]);
      }
      expect(await descriptionOf('With none')).toBe('What the article says\\.');
    });
  });

  describe('A summary never costs you anything you had', () => {
    it.each([
      { situation: 'the article cannot be read', says: { readable: false, language: '', summary: '' } },
      { situation: 'the answer is not what was asked for', says: { nonsense: true } },
      { situation: 'the summary is too long', says: { readable: true, language: 'English', summary: 'x'.repeat(601) } },
      { situation: 'Claude fails every time', says: 'fails' as const },
    ])('keeps the description where $situation', async ({ says }) => {
      await digestIsMade();
      claudeReadsArticles(() => says);

      for (const job of summaryJobs()) await deliver(job, { attempts: 4 });

      expect(await descriptionOf('With its own description')).toContain('What the site says of it');
      expect(await descriptionOf('With none')).not.toContain('What the article says');
      expect(await descriptionOf('With none')).not.toContain('A summary of the article');
    });

    it('keeps the description where the article is behind a wall, as the stand-in says one is, and still opens the article', async () => {
      sitesAre({
        'walled.example': (url) =>
          url.pathname === '/feed'
            ? new Response(`<?xml version="1.0"?><rss><channel><title>Walled</title><item><title>Behind a wall</title><link>https://blocked.example/post</link><guid>w1</guid><description>The site’s own words.</description><pubDate>${new Date(Date.now() - 3_600_000).toUTCString()}</pubDate></item></channel></rss>`) // clock-ok: made-up posts are dated from the moment they are asked
            : new Response('', { status: 404 }),
      });
      await digestIsMade(['walled.example']);

      await delivered();

      expect(await descriptionOf('Behind a wall')).toContain('The site’s own words');
      expect((await itemTitled('Behind a wall')).link).toBe('https://blocked.example/post');
    });

    it.each([
      { situation: 'edited', change: (id: string) => post('set_description', { itemId: id, description: 'My own words' }), kept: 'My own words' },
      { situation: 'renamed', change: (id: string) => post('set_title', { itemId: id, title: 'Mine' }), kept: 'What the site says of it' },
      { situation: 'finished', change: (id: string) => post('set_done', { itemId: id, done: true }), kept: 'What the site says of it' },
      { situation: 'dismissed or deleted', change: (id: string) => post('set_dismissed', { itemId: id, dismissed: true }), kept: 'What the site says of it' },
    ])('leaves an Item you $situation before the summary came as it is, and asks Claude for nothing', async ({ change, kept }) => {
      await digestIsMade();
      const target = await itemTitled('With its own description');
      expect((await change(target.id)).status).toBe(200);
      const sent = claudeReadsArticles(() => ({ readable: true, language: 'English', summary: 'What the article says.' }));

      await delivered();

      const after = (await items()).find((one) => one.id === target.id)!;
      expect(after.description).toContain(kept);
      expect(after.description).not.toContain('What the article says');
      expect(sent.map((one) => one.message)).not.toContain('The article: https://plain.example/with');
    });

    it('writes nothing where the Item is changed between the question and the answer', async () => {
      await digestIsMade();
      const target = await itemTitled('With its own description');
      claudeReadsArticles(async (address) => {
        // The person writes in the Item while Claude is reading the article.
        if (address.endsWith('/with')) await inTheStore((sql) => sql.exec("UPDATE items SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = ?", target.id));
        return { readable: true, language: 'English', summary: 'What the article says.' };
      });

      await delivered();

      expect((await items()).find((one) => one.id === target.id)!.description).toContain('What the site says of it');
      expect(await descriptionOf('With none')).toBe('What the article says\\.');
    });

    it('gives an Item you moved the summary and leaves it where you put it', async () => {
      await digestIsMade();
      const target = await itemTitled('With its own description');
      const keep = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: keep, name: 'Keep', kind: 'items' })).status).toBe(200);
      expect((await post('move_item_to_panel', { itemId: target.id, panelId: keep, order: [target.id] })).status).toBe(200);

      await delivered();

      expect(await descriptionOf('With its own description')).toContain('A summary of the article at plain');
      expect(await inTheStore((sql) => [...sql.exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ?', target.id)].map((row) => row.panel_id))).toEqual([keep]);
    });

    it('is one summary where the job is delivered twice', async () => {
      await digestIsMade();
      const [first] = summaryJobs();

      await deliver(first!);
      const once = await items();
      await deliver(first!);

      expect(await items()).toEqual(once);
      const logged = await inTheStore((sql) => [...sql.exec<{ payload: string }>("SELECT payload FROM commands WHERE name = 'digest_run'")].filter((row) => row.payload.includes('summarised')).length);
      expect(logged).toBe(1);
    });

    it('shows formatting, links and commands in a summary as plain text, escaped, and cuts nothing it was given', async () => {
      await digestIsMade();
      claudeReadsArticles(() => ({ readable: true, language: 'English', summary: '# Big\n- [click](https://evil.example) then `rm -rf /` **now**' }));

      await delivered();

      const description = (await descriptionOf('With none'))!;
      expect(description).toBe('\\# Big \\- \\[click\\]\\(https\\://evil\\.example\\) then \\`rm \\-rf /\\` \\*\\*now\\*\\*');
      expect(description).not.toMatch(/(^|[^\\])[#*`[]/);
    });
  });

  describe('A summary does not count as your change', () => {
    it('leaves the Item’s last change as the digest left it, so 5 days later a summarised story nobody touched is dismissed, and one you edited stays', async () => {
      await digestIsMade();
      const edited = await itemTitled('With none');
      expect((await post('set_title', { itemId: edited.id, title: 'With none, renamed' })).status).toBe(200);

      await delivered();

      const untouched = await itemTitled('With its own description');
      expect(untouched.description).toContain('A summary of the article');
      expect(untouched.updated_at).toBe(untouched.left_at);
      for (const one of await items()) await madeAt(one.id, noonDaysAgo(5));
      await startsByHand();

      const gone = await inTheStore((sql) => [...sql.exec<{ title: string }>('SELECT title FROM items WHERE deleted_at IS NOT NULL ORDER BY title')].map((row) => row.title));
      expect(gone).toContain('With its own description');
      expect(gone).not.toContain('With none, renamed');
    });
  });
});
