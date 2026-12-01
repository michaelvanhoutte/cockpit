import { describe, expect, it } from 'vitest';
import { readMediaTitle } from '../../src/media/media-titles.js';
import spotify from '../recordings/media/spotify.json';
import tiktok from '../recordings/media/tiktok.json';
import vimeo from '../recordings/media/vimeo.json';
import youtubeShort from '../recordings/media/youtube-short.json';

/**
 * The contract tier for the four oEmbed services ("Capture video links", issue
 * 2099): each site is asked, live, for one public link, and answers with the
 * fields the recordings under `tests/recordings/media/` hold, which every
 * lower tier's fixtures copy. Free and keyless, so a bare run makes it with the
 * other free suites. A failure is a site having changed its answer, and
 * updating the recording comes first.
 */

const LINKS = {
  youtube: 'https://youtube.com/shorts/aeQhobXQbig',
  vimeo: 'https://vimeo.com/76979871',
  spotify: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
  tiktok: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
};

/** What the recording holds of the two fields the read uses: whether each is there as text. */
const fieldsOf = (answer: Record<string, unknown>) => ({ title: typeof answer.title === 'string', creator: typeof answer.author_name === 'string' });

/** The raw answer, asked as the Worker asks it. */
async function live(address: string, link: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${address}${encodeURIComponent(link)}`, { redirect: 'manual', headers: { accept: 'application/json' } });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('Capture', () => {
  describe('each video site still answers a public link with the fields the recordings hold', () => {
    it.each([
      { site: 'YouTube', address: 'https://www.youtube.com/oembed?format=json&url=', link: LINKS.youtube, recorded: youtubeShort },
      { site: 'Vimeo', address: 'https://vimeo.com/api/oembed.json?url=', link: LINKS.vimeo, recorded: vimeo },
      { site: 'Spotify', address: 'https://open.spotify.com/oembed?url=', link: LINKS.spotify, recorded: spotify },
      { site: 'TikTok', address: 'https://www.tiktok.com/oembed?url=', link: LINKS.tiktok, recorded: tiktok },
    ])('$site', async ({ address, link, recorded }) => {
      const answer = await live(address, link);

      expect(answer.status).toBe(200);
      // TikTok answered a public video with neither field when recorded: if it starts to, the recording and the read are still right, so this only names the change.
      expect(fieldsOf(answer.body)).toEqual(fieldsOf(recorded));
    });
  });

  describe('a link the sites cannot answer for is still an answer the read can refuse', () => {
    it('a YouTube video that does not exist is a 4xx', async () => {
      const answer = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=zzzzzzzzzzz'), { redirect: 'manual' });

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
    });

    it.each(Object.entries(LINKS))('%s is read through the Worker’s own code', async (_site, link) => {
      const read = await readMediaTitle(link, fetch);

      // TikTok has no title today, so it is unreadable; the others carry one.
      expect('media' in read || 'unreadable' in read).toBe(true);
      if (link !== LINKS.tiktok) expect(read, JSON.stringify(read)).toHaveProperty('media');
    });
  });
});
