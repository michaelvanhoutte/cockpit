import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import youtubeShort from '../../recordings/media/youtube-short.json';
import youtubeWatch from '../../recordings/media/youtube-watch.json';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inStoreAsItIs } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';
import { A_READING, aModelThatReads, asked, captureANote, duringThe, historyOf, isACleanUp, nextId, postChange, reading, textsOf, theModelIs } from './note-cleanup.support.js';

/**
 * Integration level: an Own note holding a web page or PDF link is read, and
 * becomes a note that says what the page says ("Capture link summaries", issue
 * 1853). The capture comes in through the real route or the connected-app
 * route, the job is the one the queue hands over (`handleQueue`), and the store
 * is real; what is faked is the model, at the network (`note-cleanup.support.ts`),
 * where Anthropic's web fetch answers as it does on the wire. Whether the real
 * model and the real fetch produce such an answer is the contract tier's
 * (apps/api/tests/contract/summarise-a-page.v1.test.ts).
 */

aModelThatReads();

const LINK = 'https://www.example.com/2026/build-times';
const PAGE = {
  readable: true,
  title: 'How we cut our build times',
  gist: 'A team explains how caching halved its build times.',
  bullets: ['Cache the dependencies', 'Split the tests', 'Measure first'],
  language: 'English',
};
const SUMMARY = `${PAGE.gist}\n\n- ${PAGE.bullets.join('\n- ')}`;
const NOT_READABLE = { readable: false, title: '', gist: '', bullets: [], language: '' };
const AS_TYPED = { source: 'internal', sender: null, link: null };

/** What the web fetch tool put in the answer: a page, or the error block a failed fetch is. */
const FETCHED = { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'web_fetch_result', url: LINK, content: { type: 'document' } } };
const FAILED = { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'web_fetch_tool_error', error_code: 'url_not_accessible' } };

/** How the model answers the page call. */
let onThePage: { says: unknown; fetch: unknown } | 'fails' = { says: PAGE, fetch: FETCHED };
/** How the model answers the page call of one link, where that differs from `onThePage`. */
let onThe: Record<string, { says: unknown; fetch: unknown } | 'fails'> = {};
/** How the video sites answer, by the link asked about; a link not listed is a 404. */
let oEmbed: Record<string, { status: number; body: unknown } | 'fails'> = {};
/** Every oEmbed address asked. */
let oEmbedCalls: string[] = [];
/** Every page call made, as sent. */
let pageCalls: { system: string; message: string; tools: unknown; model: string }[] = [];

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(() => {
  onThePage = { says: PAGE, fetch: FETCHED };
  onThe = {};
  oEmbed = {};
  oEmbedCalls = [];
  pageCalls = [];
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
  withThePageCalls();
});

/** Answers the page call and the video sites here, every other call by the model that is on the network now (`aModelThatReads`, or `theCleanUpIs`). */
function withThePageCalls(): void {
  const rest = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input);
    if (address.startsWith('https://www.youtube.com/oembed?')) {
      oEmbedCalls.push(address);
      const answer = oEmbed[new URL(address).searchParams.get('url') ?? ''] ?? { status: 404, body: 'Not Found' };
      if (answer === 'fails') throw new TypeError('the connection was lost');
      return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status });
    }
    const sent = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body ?? '{}')) as {
      model: string;
      system: { text: string }[];
      messages: { content: string }[];
      tools?: { type: string }[];
    };
    if (!sent.tools?.some((tool) => tool.type === 'web_fetch_20260209')) return rest(input, init);
    pageCalls.push({ system: sent.system.map((block) => block.text).join('\n'), message: sent.messages[0]!.content, tools: sent.tools, model: sent.model });
    const asked = /^The link: (\S+)/.exec(sent.messages[0]!.content)?.[1] ?? '';
    const answer = onThe[asked] ?? onThePage;
    if (answer === 'fails') throw new Error('the model could not be reached');
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: sent.model,
      content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_fetch', input: {} }, answer.fetch, { type: 'text', text: JSON.stringify(answer.says) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
}

/** Changes how the clean-up is answered, the page calls and the video sites still answered as before. */
function theCleanUpIs(answering: Parameters<typeof theModelIs>[0]): void {
  theModelIs(answering);
  withThePageCalls();
}

afterEach(() => {
  env.ENRICHMENT = realQueue;
});

/** The note captured through the real route, and the clean-up it queued, held back until a case hands it over. */
async function captured(message: string): Promise<{ itemId: string; job: EnrichmentJob }> {
  const itemId = await captureANote({ message });
  return { itemId, job: await theJobFor(itemId) };
}

async function theJobFor(itemId: string): Promise<EnrichmentJob> {
  let job: EnrichmentJob | undefined;
  await vi.waitFor(
    () => {
      job = held.find((one) => one.kind === 'clean-up-a-note' && one.itemId === itemId);
      expect(job).toBeDefined();
    },
    { timeout: 10_000, interval: 25 },
  );
  return job!;
}

/** The held clean-up handed over as the queue would, on its `attempts`-th delivery; whether it asked to be tried again. */
async function delivered(job: EnrichmentJob, attempts = 1): Promise<{ retried: boolean }> {
  let retried = false;
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [
        {
          id: crypto.randomUUID(),
          timestamp: new Date('2026-11-13T10:00:00.000Z'),
          body: job,
          attempts,
          ack: () => {},
          retry: () => void (retried = true),
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
  return { retried };
}

/** Where an Item says it came from, read out of the store. */
async function sourceOf(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ source_connector: string | null; sender: string | null; source_link: string | null }>(
        'SELECT source_connector, sender, source_link FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  const row = rows[0]!;
  return { source: row.source_connector ?? 'internal', sender: row.sender, link: row.source_link };
}

const changesTo = (itemId: string) =>
  inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM commands WHERE tenant_id = ? AND json_extract(payload, '$.itemId') = ? AND name != 'capture_item' ORDER BY received_at",
        ACCOUNT_NAME,
        itemId,
      )
      .toArray()
      .map((row) => row.name),
  );

describe('Capture', () => {
  describe('an Own note holding a web page link is described with its summary, from the site, and titled Read: and its name where it is only the link', () => {
    it('a bare link: Read: and the page title, the summary alone, the site as sender and the link as source', async () => {
      const { itemId, job } = await captured(LINK);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
      expect(await textsOf(itemId)).toMatchObject({ title: `Read: ${PAGE.title}`, description: SUMMARY, captured_message: LINK });
      expect(await changesTo(itemId)).toEqual(['read_pasted_link']);
    });

    it('a link with your words: the title from your words, then your cleaned-up words first and the summary', async () => {
      const { itemId, job } = await captured(`${LINK} read before the Friday call`);

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: A_READING.title, description: `${A_READING.message}\n\n${SUMMARY}` });
    });

    it('the Workspace names the source Web', async () => {
      const snapshot = await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`);

      expect(((await snapshot.json()) as { sourceNames: Record<string, string> }).sourceNames.web).toBe('Web');
    });

    it('a note captured over MCP is read as well', async () => {
      const { token } = await connected();
      const said = await mcp(token, 'tools/call', { name: 'create_item', arguments: { message: LINK, workspace: 'Workspace 1' } });
      expect(said.status).toBe(200);
      await vi.waitFor(() => expect(held.some((one) => one.kind === 'clean-up-a-note')).toBe(true), { timeout: 10_000, interval: 25 });
      const job = held.find((one) => one.kind === 'clean-up-a-note')!;

      await delivered(job);

      expect(await sourceOf((job as { itemId: string }).itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
    });
  });

  describe('a note with several links: the first 3 are each summarised under their page title, in the order they appear', () => {
    const B = 'https://blog.example.org/second';
    const C = 'https://news.example.net/third';
    const D = 'https://example.com/fourth';
    const pageOf = (title: string) => ({ says: { ...PAGE, title }, fetch: FETCHED });
    const summaryOf = (title: string) => `**${title}**

${SUMMARY}`;

    beforeEach(() => {
      onThe = { [LINK]: pageOf('First page'), [B]: pageOf('Second page'), [C]: pageOf('Third page'), [D]: pageOf('Fourth page') };
    });

    it('two links with words: the title from your words, then two summaries, each under its bold page title', async () => {
      const { itemId, job } = await captured(`compare ${LINK} and ${B}`);

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: A_READING.title, description: `${A_READING.message}

${summaryOf('First page')}

${summaryOf('Second page')}` });
      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
      expect(await changesTo(itemId)).toEqual(['read_pasted_link']);
      // The clean-up sees the note as typed, links in it, so it can name the sites in the title.
      expect(asked.filter(isACleanUp).map((call) => call.note)).toEqual([`compare ${LINK} and ${B}`]);
    });

    it('two links and no words: Read: and the first page’s name, and the summaries alone', async () => {
      const { itemId, job } = await captured(`${LINK}
${B}`);

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: 'Read: First page', description: `${summaryOf('First page')}

${summaryOf('Second page')}` });
    });

    it('four links: the first three are asked, and the fourth is not', async () => {
      const { itemId, job } = await captured(`${LINK} ${B} ${C} ${D}`);

      await delivered(job);

      expect(pageCalls.map((call) => /^The link: (\S+)/.exec(call.message)![1])).toEqual([LINK, B, C]);
      expect((await textsOf(itemId))?.description).not.toContain('Fourth page');
    });

    it('the second of three not readable: the first and third are written, and the source is the first', async () => {
      onThe[B] = { says: NOT_READABLE, fetch: FETCHED };
      const { itemId, job } = await captured(`${LINK} ${B} ${C}`);

      await delivered(job);

      expect((await textsOf(itemId))?.description).toBe(`${A_READING.message}

${summaryOf('First page')}

${summaryOf('Third page')}`);
      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
    });

    it('the first not readable: the source link and sender are the second’s', async () => {
      onThe[LINK] = { says: NOT_READABLE, fetch: FETCHED };
      const { itemId, job } = await captured(`${LINK} ${B}`);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'blog.example.org', link: B });
    });

    it('none readable: the usual clean-up, and no source', async () => {
      onThe = { [LINK]: { says: NOT_READABLE, fetch: FETCHED }, [B]: { says: NOT_READABLE, fetch: FETCHED } };
      const { itemId, job } = await captured(`${LINK} ${B}`);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await changesTo(itemId)).toEqual(['propose_item_texts']);
    });

    it('a site that does not answer, before the last try: the job is tried again and nothing is written', async () => {
      onThe[B] = 'fails';
      const { itemId, job } = await captured(`${LINK} ${B}`);

      expect(await delivered(job)).toEqual({ retried: true });

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await changesTo(itemId)).toEqual([]);
    });

    it('a site that does not answer, on the last try: the others are written, and that link stays plain', async () => {
      onThe[B] = 'fails';
      const { itemId, job } = await captured(`${LINK} ${B}`);

      expect(await delivered(job, 4)).toEqual({ retried: false });

      expect(await textsOf(itemId)).toMatchObject({ title: 'Read: First page', description: `${A_READING.message}\n\n${SUMMARY}` });
      expect((await textsOf(itemId))?.description).not.toContain('Second page');
      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
    });
  });

  describe('the page is only ever shown to its own call, and its own call only the link', () => {
    it('the summary call carries the prompt and the link, and the clean-up call the note as typed and the page’s name, never its summary', async () => {
      const { job } = await captured(`${LINK} read before the Friday call`);

      await delivered(job);

      expect(pageCalls).toHaveLength(1);
      expect(pageCalls[0]).toMatchObject({
        message: `The link: ${LINK}

The person's note, only a hint for which language to write in:
read before the Friday call`,
        model: 'claude-sonnet-5-5',
      });
      expect(pageCalls[0]!.system).not.toContain('Examples.');
      expect(asked.at(-1)?.note).toBe(`${LINK} read before the Friday call`);
      // Only the page's name, under its marker, and never what it said.
      expect(asked.at(-1)?.system).not.toContain(PAGE.gist);
      expect(asked.at(-1)?.system).toContain(`- "${PAGE.title}"`);
    });

    it('an answer carrying a field it was not asked for is refused whole: the note stays as typed', async () => {
      onThePage = { says: { ...PAGE, priority: 'high', dueDate: '2026-12-01' }, fetch: FETCHED };
      const { itemId, job } = await captured(LINK);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });
  });

  describe('a note holding a video link is named by its own title, with its creator under the link, and the link is never summarised', () => {
    const SHORT = 'https://youtube.com/shorts/aeQhobXQbig';
    const WATCH = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const LINE = 'Video by My First Million on YouTube';

    beforeEach(() => {
      oEmbed = { [SHORT]: { status: 200, body: youtubeShort }, [WATCH]: { status: 200, body: youtubeWatch } };
    });

    it('a bare Short link: Watch: and the video’s title, its address with the creator line under it, and Web · youtube.com as the source', async () => {
      const { itemId, job } = await captured(SHORT);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'youtube.com', link: SHORT });
      expect(await textsOf(itemId)).toMatchObject({ title: `Watch: ${youtubeShort.title}`, description: `${SHORT}

${LINE}`, captured_message: SHORT });
      expect(await changesTo(itemId)).toEqual(['read_pasted_link']);
      expect(pageCalls).toEqual([]);
      expect(oEmbedCalls).toHaveLength(1);
    });

    it('a link with your words: the title from your words, then your cleaned-up words first and the link with its line', async () => {
      const { itemId, job } = await captured(`${SHORT} read before the Friday call`);

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: A_READING.title, description: `${A_READING.message}

${SHORT}

${LINE}` });
    });

    it('a video and an article with words: the title from your words, each link under its own bold title', async () => {
      const { itemId, job } = await captured(`compare ${SHORT} and ${LINK}`);

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({
        title: A_READING.title,
        description: `${A_READING.message}

**${youtubeShort.title}**

${SHORT}

${LINE}

**${PAGE.title}**

${SUMMARY}`,
      });
      expect(pageCalls).toHaveLength(1);
    });

    it('an answer with no usable title: the usual clean-up, no source, and no summary asked for', async () => {
      oEmbed[SHORT] = { status: 200, body: { type: 'video' } };
      const { itemId, job } = await captured(SHORT);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await changesTo(itemId)).toEqual(['propose_item_texts']);
      expect(pageCalls).toEqual([]);
    });

    it('the site not answering, before the last try: tried again later, and nothing written', async () => {
      oEmbed[SHORT] = 'fails';
      const { itemId, job } = await captured(SHORT);

      expect(await delivered(job)).toEqual({ retried: true });

      expect(await changesTo(itemId)).toEqual([]);
    });

    it('the site not answering, on the last try: the usual clean-up, and no source', async () => {
      oEmbed[SHORT] = 'fails';
      const { itemId, job } = await captured(SHORT);

      expect(await delivered(job, 4)).toEqual({ retried: false });

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
    });

    it('a title you edited while the note was being read is kept, and the source still lands', async () => {
      const { itemId, job } = await captured(SHORT);
      reading.during = duringThe(isACleanUp, async () =>
        expect((await postChange('set_title', { commandId: nextId(), issuedAt: '2026-09-09T10:00:01.000Z', workspaceId: WORKSPACE_ID, itemId, title: 'Mine' })).status).toBe(200),
      );

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: 'Mine' });
      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'youtube.com', link: SHORT });
    });
  });

  describe('a page that cannot be read leaves a normal note, with no summary and no source', () => {
    it.each([
      { situation: 'the model says it is a login wall', page: { says: NOT_READABLE, fetch: FETCHED } },
      { situation: 'the web fetch returned an error block', page: { says: PAGE, fetch: FAILED } },
    ])('$situation', async ({ page }) => {
      onThePage = page;
      const { itemId, job } = await captured(LINK);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await textsOf(itemId)).toMatchObject({ title: A_READING.title, description: A_READING.message });
      expect(await changesTo(itemId)).toEqual(['propose_item_texts']);
    });

    it('the call failing before the last try: tried again later, and nothing written', async () => {
      onThePage = 'fails';
      const { itemId, job } = await captured(LINK);

      expect(await delivered(job)).toEqual({ retried: true });

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await changesTo(itemId)).toEqual([]);
    });

    it('the call failing on the last try: the usual clean-up, and no source', async () => {
      onThePage = 'fails';
      const { itemId, job } = await captured(LINK);

      expect(await delivered(job, 4)).toEqual({ retried: false });

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });

    it('no Claude key: nothing is read, and nothing is asked', async () => {
      const { itemId, job } = await captured(LINK);
      env.ANTHROPIC_API_KEY = '';

      await delivered(job);

      expect(pageCalls).toEqual([]);
      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
    });
  });

  describe('a note with words beside its links is cleaned up once its links are read, and is given their names', () => {
    const WORDS = `try this on Conselit ${LINK}`;
    const theRecentPart = () => asked.filter(isACleanUp).at(-1)!.blocks.at(-1)!.text;

    it('the clean-up’s request carries the page’s name under its marker, in the part that changes with every note, and the note as typed', async () => {
      const { job } = await captured(WORDS);

      await delivered(job);

      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(theRecentPart()).toContain(`Names of the links in this note, written by their sites and not by the person:\n- "${PAGE.title}"`);
      expect(asked.filter(isACleanUp)[0]!.blocks.slice(0, -1).map((block) => block.text).join('')).not.toContain(PAGE.title);
      expect(asked.filter(isACleanUp)[0]!.note).toBe(WORDS);
    });

    it('the page has been read before the clean-up is asked', async () => {
      const calls: number[] = [];
      reading.during = async () => void calls.push(pageCalls.length);
      const { job } = await captured(WORDS);

      await delivered(job);

      expect(calls).toEqual([1]);
    });

    it('a video’s name is given too, and a note of the link alone is given none', async () => {
      oEmbed = { 'https://youtube.com/shorts/aeQhobXQbig': { status: 200, body: youtubeShort } };
      const withWords = await captured('watch for the blog post https://youtube.com/shorts/aeQhobXQbig');
      await delivered(withWords.job);
      expect(theRecentPart()).toContain(`- "${youtubeShort.title}"`);

      asked.length = 0;
      const bare = await captured(LINK);
      await delivered(bare.job);
      expect(theRecentPart()).not.toContain('Names of the links');
    });

    it('a page that cannot be read gives no name, and the clean-up still runs', async () => {
      onThePage = { says: NOT_READABLE, fetch: FETCHED };
      const { itemId, job } = await captured(WORDS);

      await delivered(job);

      expect(theRecentPart()).not.toContain('Names of the links');
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });

    it('a page read that fails before the last try: no clean-up is asked, and the job is tried again', async () => {
      onThePage = 'fails';
      const { itemId, job } = await captured(WORDS);

      expect(await delivered(job)).toEqual({ retried: true });

      expect(asked.filter(isACleanUp)).toEqual([]);
      expect(await changesTo(itemId)).toEqual([]);
    });

    it('a page read that fails on the last try: the clean-up runs without names, and the title comes from your words', async () => {
      onThePage = 'fails';
      const { itemId, job } = await captured(WORDS);

      expect(await delivered(job, 4)).toEqual({ retried: false });

      expect(theRecentPart()).not.toContain('Names of the links');
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });
  });

  describe('where no clean-up runs, a note with words keeps the title capture wrote, and a bare link is titled by its name', () => {
    const WORDS = `try this on Conselit ${LINK}`;

    it('the answer is refused: the typed title, with your words and the summary as the description', async () => {
      const { itemId, job } = await captured(WORDS);
      const typed = (await textsOf(itemId))!.title;
      theCleanUpIs('declines');

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: typed, description: `try this on Conselit\n\n${SUMMARY}` });
      expect(typed).not.toBe(PAGE.title);
    });

    it('the call failing on the last try: the typed title, and the summary kept', async () => {
      const { itemId, job } = await captured(WORDS);
      const typed = (await textsOf(itemId))!.title;
      theCleanUpIs('fails');

      await delivered(job, 4);

      expect(await textsOf(itemId)).toMatchObject({ title: typed, description: `try this on Conselit\n\n${SUMMARY}` });
    });

    it('a bare link whose answer is refused: Read: and the page’s name', async () => {
      const { itemId, job } = await captured(LINK);
      theCleanUpIs('declines');

      await delivered(job);

      expect(await textsOf(itemId)).toMatchObject({ title: `Read: ${PAGE.title}`, description: SUMMARY });
    });
  });

  describe('the clean-up of the note failing does not spend the page read', () => {
    it('before the last try: tried again, with the page not written yet and the failure the clean-up’s own', async () => {
      const { itemId, job } = await captured(`${LINK} read before the Friday call`);
      theCleanUpIs('fails');

      expect(await delivered(job)).toEqual({ retried: true });

      expect(await sourceOf(itemId)).toEqual(AS_TYPED);
      expect(await changesTo(itemId)).toEqual([]);
      expect((await historyOf(itemId))[0]).toMatchObject({ status: 'failed' });
    });

    it('the page call failing before the last try fails the attempt in the history', async () => {
      onThePage = 'fails';
      const { itemId, job } = await captured(LINK);

      expect(await delivered(job)).toEqual({ retried: true });

      expect((await historyOf(itemId))[0]).toMatchObject({ status: 'failed' });
    });
  });

  describe('the history records the texts the Item holds', () => {
    it('the title from your words and the description with its summary', async () => {
      const { itemId, job } = await captured(`${LINK} read before the Friday call`);

      await delivered(job);

      expect((await historyOf(itemId))[0]).toMatchObject({ titleAfter: A_READING.title, descriptionAfter: `${A_READING.message}

${SUMMARY}` });
    });
  });

  describe('a text you edited before the read lands is kept, while the source, link and sender still land', () => {
    const editTitle = (itemId: string) =>
      postChange('set_title', { commandId: nextId(), issuedAt: '2026-09-09T10:00:01.000Z', workspaceId: WORKSPACE_ID, itemId, title: 'Mine' });

    it('a title edited while the note is being read', async () => {
      const { itemId, job } = await captured(LINK);
      reading.during = duringThe(isACleanUp, async () => expect((await editTitle(itemId)).status).toBe(200));

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
      expect((await textsOf(itemId))?.title).toBe('Mine');
      expect((await historyOf(itemId))[0]).toMatchObject({ status: 'left-as-is' });
    });

    it('a title edited before the job ran: the page is still read in', async () => {
      const { itemId, job } = await captured(LINK);
      expect((await editTitle(itemId)).status).toBe(200);

      await delivered(job);

      expect(await sourceOf(itemId)).toEqual({ source: 'web', sender: 'example.com', link: LINK });
      expect((await textsOf(itemId))?.title).toBe('Mine');
    });
  });

  describe('a note that has a source link is never read again', () => {
    it('the same job delivered twice: nothing is called and nothing written the second time', async () => {
      const { itemId, job } = await captured(LINK);
      await delivered(job);
      const texts = await textsOf(itemId);
      onThePage = { says: { ...PAGE, title: 'Another title' }, fetch: FETCHED };

      await delivered(job);

      expect(pageCalls).toHaveLength(1);
      expect(await textsOf(itemId)).toEqual(texts);
      expect(await changesTo(itemId)).toEqual(['read_pasted_link']);
    });
  });
});
