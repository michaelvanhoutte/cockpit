import { describe, expect, it } from 'vitest';
import type { AiService, PageRead } from '../../../src/ai/index.js';
import type { Env } from '../../../src/env.js';
import { NOT_COUNTED, type Admission } from '../../../src/jobs/guest-model-calls.js';
import { hostOf, namesOfTheLinks, readTheWebPages, textsOfThePage, webLinksIn } from '../../../src/jobs/web-page.js';

/**
 * L1: how the clean-up job puts a note's web page together ("Capture link
 * summaries", issue 1853): which link it reads, what it makes of the answer,
 * and what a failed read leaves. The model is the AI layer's own interface,
 * faked; what the store does with the result is held in
 * apps/api/tests/integration/http/web-page-links.test.ts.
 */

const env = {} as Env;
const PAGE = {
  title: 'How we cut our build times',
  gist: 'A team explains how caching halved its build times.',
  bullets: ['Cache the dependencies', 'Split the tests', 'Measure first'],
  language: 'English',
};
const SUMMARY = `${PAGE.gist}\n\n- ${PAGE.bullets.join('\n- ')}`;
const own = (capturedMessage: string) => ({ source: 'internal', sourceId: null, sourceLink: null, capturedMessage });
const CALL = { accountName: 'a', itemId: 'i', triggeredBy: 'captured-in-app' as const };

const answering = (read: PageRead | Error | ((link: string) => PageRead | Error)): AiService =>
  ({
    summarisePage: async (link: string) => {
      const answer = typeof read === 'function' ? read(link) : read;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  }) as unknown as AiService;

const anyone = async (): Promise<Admission> => NOT_COUNTED;
/** A fetch that is never reached: no link of these cases is a media link. */
const offline: typeof fetch = async () => {
  throw new Error('no media link is read here');
};
const pageTitled = (title: string) => ({ ...PAGE, title });
const under = (title: string) => `**${title}**\n\n${SUMMARY}`;
const A = 'https://a.example.com/x';
const B = 'https://www.b.example.org/y';
const C = 'https://c.example.net/z';
/** The title capture wrote from the typed note. */
const TYPED = 'Typed title';

describe('Capture', () => {
  describe('only an Own note’s first 3 web links are read', () => {
    it.each([
      { situation: 'a typed note', item: own('read https://example.com/a'), links: ['https://example.com/a'] },
      { situation: 'a PDF link', item: own('https://example.com/report.pdf'), links: ['https://example.com/report.pdf'] },
      { situation: 'a note with two web links', item: own('https://a.example.com/x https://b.example.com/y'), links: ['https://a.example.com/x', 'https://b.example.com/y'] },
      { situation: 'a note with four web links: the first three', item: own('https://a.example.com/1 https://a.example.com/2 https://a.example.com/3 https://a.example.com/4'), links: ['https://a.example.com/1', 'https://a.example.com/2', 'https://a.example.com/3'] },
      { situation: 'a note captured over MCP with a Teams link, which no Teams read reaches', item: { ...own('https://teams.microsoft.com/l/message/19:a/1 https://example.com/a'), source: 'mcp', sourceId: 'client-1' }, links: ['https://example.com/a'] },
      { situation: 'a note captured over MCP', item: { ...own('read https://example.com/a'), source: 'mcp', sourceId: 'client-1' }, links: ['https://example.com/a'] },
      { situation: 'an app’s capture', item: { ...own('read https://example.com/a'), source: 'gmail', sourceId: 'msg-1' }, links: [] },
      { situation: 'a note with a Teams link and a web link: the web link stays plain', item: own('https://teams.microsoft.com/l/message/19:a/1 https://example.com/a'), links: [] },
      { situation: 'a note already read', item: { ...own('https://example.com/a'), source: 'web', sourceLink: 'https://example.com/a' }, links: [] },
      { situation: 'a link longer than 2,000 characters', item: own(`https://example.com/${'a'.repeat(2_000)}`), links: [] },
      { situation: 'a note with no link', item: own('call the dentist'), links: [] },
    ])('$situation', ({ item, links }) => {
      expect(webLinksIn(env, item)).toEqual(links);
    });
  });

  describe('a note with one web link is described with your words, then the summary', () => {
    it.each([
      { situation: 'a bare link', words: '', cleaned: 'https://example.com/a', description: SUMMARY },
      { situation: 'a link with words beside it', words: 'call her back Friday', cleaned: 'Call her back on Friday.', description: `Call her back on Friday.\n\n${SUMMARY}` },
    ])('$situation', ({ words, cleaned, description }) => {
      const texts = textsOfThePage({ pages: [{ link: A, page: PAGE }], wordsBeside: words, words }, { description: cleaned, readings: [] }, TYPED);

      expect(texts.description).toBe(description);
    });

    it('a link with words beside it keeps the title the clean-up wrote from them, never the page’s name', () => {
      const texts = textsOfThePage({ pages: [{ link: A, page: PAGE }], wordsBeside: 'try this on Conselit', words: 'try this on Conselit' }, { title: 'Try this on Conselit', description: 'Try this on Conselit.', readings: [] }, TYPED);

      expect(texts.title).toBe('Try this on Conselit');
    });

    it('a link with words beside it, where no clean-up ran, keeps the title capture wrote', () => {
      const texts = textsOfThePage({ pages: [{ link: A, page: PAGE }], wordsBeside: 'try this on Conselit', words: 'try this on Conselit' }, { description: 'try this on Conselit', readings: [] }, TYPED);

      expect(texts.title).toBe(TYPED);
    });

    it('keeps the Next action and the other readings the words made', () => {
      const readings = [{ title: 'Other', description: '', meaning: 'm' }];

      expect(textsOfThePage({ pages: [{ link: A, page: PAGE }], wordsBeside: 'words', words: 'words' }, { description: 'Words.', readings, nextAction: 'Call' }, TYPED)).toMatchObject({ readings, nextAction: 'Call' });
    });
  });

  describe('a read page names its source as the site, without a leading www.', () => {
    it.each([
      { link: 'https://www.example.com/a', host: 'example.com' },
      { link: 'https://blog.example.com/a', host: 'blog.example.com' },
      { link: 'http://Example.com/a?x=1', host: 'example.com' },
    ])('$link is $host', ({ link, host }) => {
      expect(hostOf(link)).toBe(host);
    });

    it('is Web, with the link as its source link and the typed note left as it was', async () => {
      const read = await readTheWebPages(answering({ page: PAGE }), { capturedMessage: 'read https://www.example.com/a today' }, ['https://www.example.com/a'], CALL, false, anyone, offline);

      expect(read).toMatchObject({
        capturedFrom: { source: 'web', sourceLink: 'https://www.example.com/a', sender: 'example.com' },
        capturedMessage: 'read https://www.example.com/a today',
        wordsBeside: 'read today',
      });
    });
  });

  describe('a page that cannot be read leaves a normal note', () => {
    const typed = { capturedMessage: 'https://example.com/a' };

    it.each([false, true])('an answer that says it is not readable, on the last try %s: nothing is read', async (last) => {
      expect(await readTheWebPages(answering({ notReadable: 'a login wall' }), typed, [typed.capturedMessage], CALL, last, anyone, offline)).toBeNull();
    });

    it('a call that fails on the last try: nothing is read', async () => {
      expect(await readTheWebPages(answering(new Error('down')), typed, [typed.capturedMessage], CALL, true, anyone, offline)).toBeNull();
    });

    it('a call that fails before the last try: the job fails, so the queue tries it again', async () => {
      await expect(readTheWebPages(answering(new Error('down')), typed, [typed.capturedMessage], CALL, false, anyone, offline)).rejects.toThrow('down');
    });
  });

  describe('several pages: each summary sits under its page’s title, in the order the links appear', () => {
    const both = [
      { link: A, page: pageTitled('First') },
      { link: B, page: pageTitled('Second') },
    ];

    it.each([
      {
        situation: 'two links with words: the title from your words',
        words: 'compare them',
        cleaned: { title: 'Compare a and b', description: 'Compare them.' },
        expected: { title: 'Compare a and b', description: `Compare them.\n\n${under('First')}\n\n${under('Second')}` },
      },
      {
        situation: 'two links with no words: Read: and the first page’s name, and the summaries alone',
        words: '',
        cleaned: { title: 'Two links', description: `${A} ${B}` },
        expected: { title: 'Read: First', description: `${under('First')}\n\n${under('Second')}` },
      },
    ])('$situation', ({ words, cleaned, expected }) => {
      const texts = textsOfThePage({ pages: both, wordsBeside: words, words }, { ...cleaned, readings: [] }, TYPED);

      expect(texts).toEqual({ ...expected, readings: [] });
    });

    it('a page title with asterisks stays inside its bold', () => {
      const texts = textsOfThePage({ pages: [{ link: A, page: pageTitled('a **b**') }, both[1]!], wordsBeside: '', words: '' }, { description: '', readings: [] }, TYPED);

      expect(texts.description).toContain('**a \\*\\*b\\*\\***');
    });

    it('two links of which one is not readable, with words: the title is still from your words', () => {
      const texts = textsOfThePage({ pages: [both[0]!], wordsBeside: `compare ${B}`, words: 'compare' }, { title: 'Compare a and b', description: `Compare ${B}`, readings: [] }, TYPED);

      expect(texts.title).toBe('Compare a and b');
    });

    it('a link not read stays in your cleaned-up words, which still come first', () => {
      const texts = textsOfThePage({ pages: [both[0]!], wordsBeside: B, words: '' }, { description: B, readings: [] }, TYPED);

      expect(texts.description).toBe(`${B}\n\n${SUMMARY}`);
      expect(texts.title).toBe('Read: First');
    });
  });

  describe('what was read lands, and what was not stays plain', () => {
    const captured = { capturedMessage: `${A} ${B} ${C}` };
    const links = [A, B, C];

    it('the second of three not readable: the first and third are read, in order', async () => {
      const ai = answering((link) => (link === B ? { notReadable: 'a login wall' } : { page: pageTitled(link) }));

      const read = await readTheWebPages(ai, captured, links, CALL, false, anyone, offline);

      expect(read?.pages.map((one) => one.link)).toEqual([A, C]);
      expect(read?.wordsBeside).toBe(B);
      expect(read?.words).toBe('');
    });

    it('the first not readable: the source link and sender are the second’s', async () => {
      const ai = answering((link) => (link === A ? { notReadable: 'a login wall' } : { page: PAGE }));

      const read = await readTheWebPages(ai, captured, links, CALL, false, anyone, offline);

      expect(read?.capturedFrom).toMatchObject({ source: 'web', sourceLink: B, sender: 'b.example.org' });
    });

    it('none readable: nothing is read', async () => {
      expect(await readTheWebPages(answering({ notReadable: 'a login wall' }), captured, links, CALL, false, anyone, offline)).toBeNull();
    });
  });

  describe('a site that does not answer retries the whole job, until its last try', () => {
    const captured = { capturedMessage: `${A} ${B}` };
    const oneDown = answering((link) => (link === B ? new Error('down') : { page: PAGE }));

    it('before the last try: the job throws', async () => {
      await expect(readTheWebPages(oneDown, captured, [A, B], CALL, false, anyone, offline)).rejects.toThrow('down');
    });

    it('on the last try: the others are read, and that link stays plain', async () => {
      const read = await readTheWebPages(oneDown, captured, [A, B], CALL, true, anyone, offline);

      expect(read?.pages.map((one) => one.link)).toEqual([A]);
      expect(read?.wordsBeside).toBe(B);
    });
  });

  describe('each link asks for its own call, and one that is refused stays plain', () => {
    const captured = { capturedMessage: `${A} ${B} ${C}` };

    it('three links with two calls left: the first two are read, the third is never asked about', async () => {
      let left = 2;
      const asked: string[] = [];
      const ai = answering((link) => {
        asked.push(link);
        return { page: PAGE };
      });

      const read = await readTheWebPages(ai, captured, [A, B, C], CALL, false, async (): Promise<Admission> => (left-- > 0 ? NOT_COUNTED : { admitted: false, why: 'spent' }), offline);

      expect(read?.pages.map((one) => one.link)).toEqual([A, B]);
      expect(read?.wordsBeside).toBe(C);
      expect(asked).toEqual([A, B]);
    });

    it('no call left: nothing is read, and nothing is asked', async () => {
      const asked: string[] = [];
      const ai = answering((link) => {
        asked.push(link);
        return { page: PAGE };
      });

      expect(await readTheWebPages(ai, captured, [A, B, C], CALL, false, async (): Promise<Admission> => ({ admitted: false, why: 'spent' }), offline)).toBeNull();
      expect(asked).toEqual([]);
    });
  });

  describe('a note of links alone is titled Read:, Watch: or Listen: and the name of the first link read', () => {
    const media = (link: string, title: string) => ({ link, media: { title, line: 'line' } });
    const bare = (...pages: Parameters<typeof textsOfThePage>[0]['pages']) =>
      textsOfThePage({ pages, wordsBeside: '', words: '' }, { title: 'Link on example.com', description: '', readings: [] }, TYPED).title;

    it.each([
      { situation: 'a web page', pages: [{ link: A, page: PAGE }], title: 'Read: How we cut our build times' },
      { situation: 'a PDF', pages: [{ link: 'https://example.com/report.pdf', page: pageTitled('Annual report') }], title: 'Read: Annual report' },
      { situation: 'a YouTube link', pages: [media('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'A talk')], title: 'Watch: A talk' },
      { situation: 'a youtu.be link', pages: [media('https://youtu.be/dQw4w9WgXcQ', 'A talk')], title: 'Watch: A talk' },
      { situation: 'a Vimeo link', pages: [media('https://vimeo.com/76979871', 'A film')], title: 'Watch: A film' },
      { situation: 'a TikTok link', pages: [media('https://www.tiktok.com/@a/video/7000000000000000000', 'A clip')], title: 'Watch: A clip' },
      { situation: 'a Spotify link', pages: [media('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'A track')], title: 'Listen: A track' },
      { situation: 'a Dutch page: the prefix stays English', pages: [{ link: A, page: pageTitled('Zo verkorten we onze bouwtijd') }], title: 'Read: Zo verkorten we onze bouwtijd' },
      { situation: 'several links, the first not read and the second a video', pages: [media('https://vimeo.com/76979871', 'The second')], title: 'Watch: The second' },
      { situation: 'several links read: the first one’s kind and name', pages: [{ link: A, page: pageTitled('First') }, media('https://vimeo.com/76979871', 'Second')], title: 'Read: First' },
    ])('$situation', ({ pages, title }) => {
      expect(bare(...pages)).toBe(title);
    });

    it('a name so long that the prefix would push the title past what a title may hold is cut', () => {
      const title = bare({ link: A, page: pageTitled('x'.repeat(200)) });

      expect(title).toBe(`Read: ${'x'.repeat(194)}`);
      expect(title).toHaveLength(200);
    });

    it('is the same whatever the clean-up wrote', () => {
      const texts = textsOfThePage({ pages: [{ link: A, page: PAGE }], wordsBeside: '', words: '' }, { title: 'Something the model made', description: A, readings: [] }, TYPED);

      expect(texts.title).toBe('Read: How we cut our build times');
    });
  });

  describe('the clean-up is given the names of the links that were read', () => {
    it('a page’s title or a media link’s title each, in the order the links appear, and none where none were read', () => {
      const pages = [{ link: A, page: pageTitled('A page') }, { link: 'https://vimeo.com/76979871', media: { title: 'A film', line: 'line' } }];

      expect(namesOfTheLinks({ pages })).toEqual(['A page', 'A film']);
      expect(namesOfTheLinks(null)).toEqual([]);
    });
  });

  describe('a video or audio link is named by its own title, with its creator under the link, and is never summarised', () => {
    const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const OTHER = 'https://www.vimeo.com/76979871';
    const LINE = 'Video by Rick Astley on YouTube';
    const media = { link: VIDEO, media: { title: 'Never Gonna Give You Up', line: LINE } };
    const oEmbed = (answer: (url: string) => Response | Error) =>
      (async (input: RequestInfo | URL) => {
        const result = answer(String(input));
        if (result instanceof Error) throw result;
        return result;
      }) as typeof fetch;
    const titled = (title: string) => oEmbed(() => Response.json({ title, author_name: 'Rick Astley' }));
    /** A page call that must not happen, and the day's calls that must not be asked. */
    const neverSummarised = answering(() => {
      throw new Error('a media link was sent to the page summary');
    });
    const never = async (): Promise<Admission> => {
      throw new Error('a media link asked for a model call');
    };

    it.each([
      { situation: 'a bare link: its address, then the line', words: '', cleaned: VIDEO, description: `${VIDEO}\n\n${LINE}` },
      { situation: 'a link with words beside it: your words first, then the link and its line', words: 'for the talk', cleaned: 'For the talk.', description: `For the talk.\n\n${VIDEO}\n\n${LINE}` },
    ])('$situation', ({ words, cleaned, description }) => {
      const texts = textsOfThePage({ pages: [media], wordsBeside: words, words }, { description: cleaned, readings: [] }, TYPED);

      expect(texts).toEqual({ title: words === '' ? 'Watch: Never Gonna Give You Up' : TYPED, description, readings: [] });
    });

    it('a link with words that already hold the link: the link shows once, with its line under your words', () => {
      const words = `Check ${VIDEO} before Friday.`;

      const texts = textsOfThePage({ pages: [media], wordsBeside: 'Check before Friday', words: 'Check before Friday' }, { description: words, readings: [] }, TYPED);

      expect(texts.description).toBe(`${words}

${LINE}`);
      expect(texts.description.split(VIDEO)).toHaveLength(2);
    });

    it('several links: a video whose link is in your words shows it once, a link that only starts a longer one does not count', () => {
      const article = { link: A, page: pageTitled('The article') };

      const held = textsOfThePage({ pages: [media, article], wordsBeside: 'Watch and read', words: 'Watch and read' }, { description: `Watch ${VIDEO} and read ${A}`, readings: [] }, TYPED);
      const longer = textsOfThePage({ pages: [media, article], wordsBeside: 'Watch', words: 'Watch' }, { description: `Watch ${VIDEO}1234`, readings: [] }, TYPED);

      expect(held.description.split(VIDEO)).toHaveLength(2);
      expect(longer.description.split(VIDEO)).toHaveLength(3);
    });

    it.each(['.', '?', '!', ','])('a link that ends a sentence with %s in your words shows once', (stop) => {
      const texts = textsOfThePage({ pages: [media], wordsBeside: 'Watch', words: 'Watch' }, { description: `Watch ${VIDEO}${stop} Then reply`, readings: [] }, TYPED);

      expect(texts.description.split(VIDEO)).toHaveLength(2);
    });

    it('a video and an article with words: the title is from your words, each link’s text under its own bold title', () => {
      const article = { link: A, page: pageTitled('The article') };

      const texts = textsOfThePage({ pages: [media, article], wordsBeside: 'compare', words: 'compare' }, { title: 'Compare the talk and the article', description: 'Compare.', readings: [] }, TYPED);

      expect(texts).toEqual({
        title: 'Compare the talk and the article',
        description: `Compare.\n\n**Never Gonna Give You Up**\n\n${VIDEO}\n\n${LINE}\n\n${under('The article')}`,
        readings: [],
      });
    });

    it('is read through its own site, as Web with its host as the sender, and the model is never asked', async () => {
      const read = await readTheWebPages(neverSummarised, { capturedMessage: VIDEO }, [VIDEO], CALL, false, never, titled('Never Gonna Give You Up'));

      expect(read).toMatchObject({
        capturedFrom: { source: 'web', sourceLink: VIDEO, sender: 'youtube.com' },
        pages: [{ link: VIDEO, media: { title: 'Never Gonna Give You Up', line: LINE } }],
      });
    });

    it('a video and an article: the article asks for its call, the video does not', async () => {
      let asked = 0;
      const read = await readTheWebPages(answering({ page: PAGE }), { capturedMessage: `${VIDEO} ${A}` }, [VIDEO, A], CALL, false, async () => {
        asked += 1;
        return NOT_COUNTED;
      }, titled('Never Gonna Give You Up'));

      expect(read?.pages.map((one) => one.link)).toEqual([VIDEO, A]);
      expect(asked).toBe(1);
    });

    it('a guest whose day is spent still gets the video’s title, and not the article’s', async () => {
      const read = await readTheWebPages(answering({ page: PAGE }), { capturedMessage: `${VIDEO} ${A}` }, [VIDEO, A], CALL, false, async (): Promise<Admission> => ({ admitted: false, why: 'spent' }), titled('Never Gonna Give You Up'));

      expect(read?.pages.map((one) => one.link)).toEqual([VIDEO]);
    });

    it.each([
      { situation: 'a title the site never gave', fetcher: oEmbed(() => Response.json({})) },
      { situation: 'a link the site no longer has', fetcher: oEmbed(() => new Response('', { status: 404 })) },
    ])('$situation: nothing is read, and no summary is asked for', async ({ fetcher }) => {
      expect(await readTheWebPages(neverSummarised, { capturedMessage: VIDEO }, [VIDEO], CALL, false, never, fetcher)).toBeNull();
    });

    describe('a site that does not answer retries the whole job, until its last try', () => {
      const captured = { capturedMessage: `${VIDEO} ${OTHER}` };
      const oneDown = oEmbed((url) => (url.includes('vimeo') ? new Response('down', { status: 503 }) : Response.json({ title: 'Never Gonna Give You Up' })));

      it.each([
        { situation: 'a 5xx', fetcher: oneDown },
        { situation: 'a timeout', fetcher: oEmbed((url) => (url.includes('vimeo') ? new DOMException('timed out', 'TimeoutError') : Response.json({ title: 'Never Gonna Give You Up' }))) },
      ])('before the last try, $situation: the job throws', async ({ fetcher }) => {
        await expect(readTheWebPages(neverSummarised, captured, [VIDEO, OTHER], CALL, false, never, fetcher)).rejects.toThrow();
      });

      it('on the last try: that link stays plain, and the other still lands', async () => {
        const read = await readTheWebPages(neverSummarised, captured, [VIDEO, OTHER], CALL, true, never, oneDown);

        expect(read?.pages.map((one) => one.link)).toEqual([VIDEO]);
        expect(read?.wordsBeside).toBe(OTHER);
      });
    });
  });
});
