import { describe, expect, it } from 'vitest';
import { mediaSiteOf, readMediaTitle } from '../../../src/ai/media-titles.js';
import spotify from '../../recordings/media/spotify.json';
import tiktok from '../../recordings/media/tiktok.json';
import vimeo from '../../recordings/media/vimeo.json';
import youtubeShort from '../../recordings/media/youtube-short.json';
import youtubeWatch from '../../recordings/media/youtube-watch.json';

/**
 * L1: how a pasted video or audio link is named from its site's oEmbed answer
 * ("Capture video links", issue 2099). The answers are recorded from the real
 * sites (`tests/recordings/media/`, checked against the live ones by
 * `tests/contract/media-titles.test.ts`) and handed in through `fetch`.
 */

const answering = (body: unknown, init: ResponseInit = { status: 200 }) => {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetcher = (async (input: RequestInfo | URL, requestInit?: RequestInit) => {
    asked.push({ url: String(input), init: requestInit });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
  }) as typeof fetch;
  return { fetcher, asked };
};

const WATCH = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

describe('Capture', () => {
  describe('a media link is named by its site, with its creator and the site under the link', () => {
    it.each([
      { situation: 'a YouTube watch link', link: WATCH, answer: youtubeWatch, title: 'Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)', line: 'Video by Rick Astley on YouTube' },
      { situation: 'a YouTube Short link', link: 'https://youtube.com/shorts/aeQhobXQbig', answer: youtubeShort, title: 'if SpaceX and Tesla both died, this is what Elon would do.', line: 'Video by My First Million on YouTube' },
      { situation: 'a Vimeo link', link: 'https://vimeo.com/76979871', answer: vimeo, title: 'The New Vimeo Player (You Know, For Videos)', line: 'Video by Vimeo on Vimeo' },
      { situation: 'a Spotify track, whose answer names no creator: the line names the site alone', link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', answer: spotify, title: 'Never Gonna Give You Up', line: 'On Spotify' },
    ])('$situation', async ({ link, answer, title, line }) => {
      expect(await readMediaTitle(link, answering(answer).fetcher)).toEqual({ media: { title, line } });
    });

    it('a creator that is not one plain line is left out: the title is kept and the line names the site alone', async () => {
      const read = await readMediaTitle(WATCH, answering({ ...youtubeWatch, author_name: 'Rick\nAstley' }).fetcher);

      expect(read).toEqual({ media: { title: youtubeWatch.title, line: 'On YouTube' } });
    });

    it('a creator holding a link is left out as well', async () => {
      const read = await readMediaTitle(WATCH, answering({ ...youtubeWatch, author_name: 'see https://example.com' }).fetcher);

      expect(read).toEqual({ media: { title: youtubeWatch.title, line: 'On YouTube' } });
    });
  });

  describe('only the four sites’ links are media links', () => {
    it.each([
      { link: 'https://youtube.com/shorts/aeQhobXQbig', site: 'YouTube' },
      { link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', site: 'YouTube' },
      { link: 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', site: 'YouTube' },
      { link: 'https://youtu.be/dQw4w9WgXcQ', site: 'YouTube' },
      { link: 'https://vimeo.com/76979871', site: 'Vimeo' },
      { link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', site: 'Spotify' },
      { link: 'https://www.tiktok.com/@scout2015/video/6718335390845095173', site: 'TikTok' },
      { link: 'https://VIMEO.com/76979871', site: 'Vimeo' },
    ])('$link is on $site', ({ link, site }) => {
      expect(mediaSiteOf(link)?.name).toBe(site);
    });

    it.each([
      { situation: 'another site', link: 'https://example.com/watch' },
      { situation: 'a host that only starts with a media site’s', link: 'https://youtube.com.example.net/watch?v=a' },
      { situation: 'a host that only ends like a media site’s', link: 'https://notyoutube.com/watch?v=a' },
      { situation: 'a media site named in the path', link: 'https://example.com/youtube.com/watch?v=a' },
      { situation: 'a media site named in the user part', link: 'https://youtube.com@example.com/watch?v=a' },
      { situation: 'Spotify’s other hosts', link: 'https://spotify.com/track/1' },
      { situation: 'a text that is no link', link: 'youtube.com' },
    ])('$situation is read as a page, never from oEmbed', ({ link }) => {
      expect(mediaSiteOf(link)).toBeNull();
    });
  });

  describe('the Worker asks only the site’s own address, with the link as one parameter, and follows no redirect', () => {
    it.each([
      { site: 'YouTube', link: WATCH, address: 'https://www.youtube.com/oembed?format=json&url=' },
      { site: 'Vimeo', link: 'https://vimeo.com/76979871', address: 'https://vimeo.com/api/oembed.json?url=' },
      { site: 'Spotify', link: 'https://open.spotify.com/track/1', address: 'https://open.spotify.com/oembed?url=' },
      { site: 'TikTok', link: 'https://www.tiktok.com/@a/video/1', address: 'https://www.tiktok.com/oembed?url=' },
    ])('$site is asked at its own address', async ({ link, address }) => {
      const { fetcher, asked } = answering(youtubeWatch);

      await readMediaTitle(link, fetcher);

      expect(asked.map((one) => one.url)).toEqual([`${address}${encodeURIComponent(link)}`]);
      expect(asked[0]!.init?.redirect).toBe('manual');
    });

    it('a link holding & # and ? is sent whole, as the one url parameter', async () => {
      const link = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=a#b';
      const { fetcher, asked } = answering(youtubeWatch);

      await readMediaTitle(link, fetcher);

      const sent = new URL(asked[0]!.url);
      expect(sent.origin + sent.pathname).toBe('https://www.youtube.com/oembed');
      expect([...sent.searchParams.keys()]).toEqual(['format', 'url']);
      expect(sent.searchParams.get('url')).toBe(link);
      expect(sent.hash).toBe('');
    });

    it('an answer that redirects leaves the link unreadable, and nothing else is fetched', async () => {
      const { fetcher, asked } = answering('', { status: 302, headers: { location: 'https://evil.example.com/' } });

      expect(await readMediaTitle(WATCH, fetcher)).toHaveProperty('unreadable');
      expect(asked).toHaveLength(1);
    });
  });

  describe('an answer without a usable title leaves the link unreadable, and is not asked again', () => {
    it.each([
      { situation: 'a deleted video (404)', body: '{"error":"not found"}', status: 404 },
      { situation: 'a private video (401)', body: 'Unauthorized', status: 401 },
      { situation: 'a bad request (400), as recorded from YouTube', body: 'Bad Request', status: 400 },
      { situation: 'a 200 with no title, as TikTok answers a public video', body: tiktok, status: 200 },
      { situation: 'a body that is not JSON', body: '<html>Sign in</html>', status: 200 },
      { situation: 'JSON that is not an object', body: '["a"]', status: 200 },
      { situation: 'a title holding Markdown emphasis', body: { title: 'Read **this**' }, status: 200 },
      { situation: 'a title holding a Markdown link', body: { title: 'a [b](https://example.com)' }, status: 200 },
      { situation: 'a title holding an address', body: { title: 'Watch https://example.com now' }, status: 200 },
      { situation: 'a title that is a heading', body: { title: '# Big' }, status: 200 },
      { situation: 'a title holding a line break', body: { title: 'one\ntwo' }, status: 200 },
      { situation: 'a title over the page title’s length', body: { title: 'a'.repeat(201) }, status: 200 },
      { situation: 'a title that is not text', body: { title: 7 }, status: 200 },
      { situation: 'an empty title', body: { title: '   ' }, status: 200 },
    ])('$situation', async ({ body, status }) => {
      expect(await readMediaTitle(WATCH, answering(body, { status }).fetcher)).toHaveProperty('unreadable');
    });

    it('a title that merely starts with a hash or holds a number and a dot is kept', async () => {
      const read = await readMediaTitle(WATCH, answering({ title: '#shorts 3.5 million views' }).fetcher);

      expect(read).toEqual({ media: { title: '#shorts 3.5 million views', line: 'On YouTube' } });
    });

    it('a title that starts with a number and a dot is kept', async () => {
      const read = await readMediaTitle(WATCH, answering({ title: '1. Introduction to Algorithms' }).fetcher);

      expect(read).toEqual({ media: { title: '1. Introduction to Algorithms', line: 'On YouTube' } });
    });

    it('a title at the page title’s length is kept', async () => {
      const read = await readMediaTitle(WATCH, answering({ title: 'a'.repeat(200) }).fetcher);

      expect(read).toHaveProperty('media');
    });
  });

  describe('a site that does not answer is a failure to retry, not an unreadable link', () => {
    it.each([429, 408, 500, 502, 503])('an answer of %i', async (status) => {
      await expect(readMediaTitle(WATCH, answering('down', { status }).fetcher)).rejects.toThrow(String(status));
    });

    it('a lost connection or a timeout', async () => {
      const lost = (async () => {
        throw new TypeError('network connection lost');
      }) as typeof fetch;

      await expect(readMediaTitle(WATCH, lost)).rejects.toThrow('network connection lost');
    });
  });
});
