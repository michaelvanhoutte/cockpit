import { aPlainLine } from './page-summary.js';

/**
 * Media titles ("Capture video links", issue 2099): the name and creator of a
 * pasted YouTube, Vimeo, Spotify or TikTok link, read from the site's public
 * oEmbed address. **The only code that calls these four services.** It sits in
 * Business logic, and not in the clean-up job, because the API layer may not
 * reach an outside service directly.
 *
 * Unpaid and unrecorded, so it does not go through the gateway; what bounds
 * it is that **only each site's fixed address is ever asked, chosen by the
 * link's host from the list below, the link only a query parameter, and no
 * redirect is followed**, so a link cannot send the Worker anywhere else. The
 * answer is untrusted: a title or creator that is not one plain line is refused.
 */

/** A site this reads: where it answers, which hosts are its own, and how its media is named. */
interface MediaSite {
  /** The site as a person names it, in the line under the link. */
  name: string;
  /** The hosts that are the site, each also meaning every subdomain of it. */
  hosts: readonly string[];
  /** The fixed address that answers, up to the link. */
  oEmbed: string;
  /** What the site holds, for the line naming a creator: `Video by X on YouTube`. */
  kind: string;
}

const SITES: readonly MediaSite[] = [
  { name: 'YouTube', hosts: ['youtube.com', 'youtu.be'], oEmbed: 'https://www.youtube.com/oembed?format=json&url=', kind: 'Video' },
  { name: 'Vimeo', hosts: ['vimeo.com'], oEmbed: 'https://vimeo.com/api/oembed.json?url=', kind: 'Video' },
  { name: 'Spotify', hosts: ['open.spotify.com'], oEmbed: 'https://open.spotify.com/oembed?url=', kind: 'Audio' },
  { name: 'TikTok', hosts: ['tiktok.com'], oEmbed: 'https://www.tiktok.com/oembed?url=', kind: 'Video' },
];

/** How long a site may take to answer before the read counts as not answered. */
const ANSWER_WITHIN_MS = 8_000;

/** The longest answer read: a real one is under 2,000 characters. */
const LONGEST_ANSWER = 100_000;

/** What a link's media is called, and who made it, as the site said and the checks allowed. */
export interface MediaTitle {
  title: string;
  /** The line under the link: *Video by Kurzgesagt on YouTube*, or the site alone where no creator passed. */
  line: string;
}

/** Either the media's title, or why the link is unreadable (the answer is not retried). */
export type MediaRead = { media: MediaTitle } | { unreadable: string };

/** The site a link is on, or null: only the exact host or a proper subdomain counts, never a lookalike. */
export function mediaSiteOf(link: string): MediaSite | null {
  let host: string;
  try {
    host = new URL(link).hostname.toLowerCase();
  } catch {
    return null;
  }
  return SITES.find((site) => site.hosts.some((own) => host === own || host.endsWith(`.${own}`))) ?? null;
}

/** The line under the link: who made it and where, or the site alone. */
export function creatorLine(site: Pick<MediaSite, 'name' | 'kind'>, creator: string | null): string {
  return creator === null ? `On ${site.name}` : `${site.kind} by ${creator} on ${site.name}`;
}

/**
 * The media a link names, asked of its site's oEmbed address.
 * **An answer that cannot name it is a read that says so** (a 4xx, a redirect,
 * a body that is not JSON, a title refused), and is not asked again. **A site
 * that does not answer throws** (a timeout, a lost connection, a 5xx, a 408 or a 429), so the
 * queue tries the job again.
 */
export async function readMediaTitle(link: string, fetcher: typeof fetch): Promise<MediaRead> {
  const site = mediaSiteOf(link);
  if (!site) return { unreadable: 'not a media link' };
  const response = await fetcher(`${site.oEmbed}${encodeURIComponent(link)}`, {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
  });
  if (response.status >= 500 || response.status === 429 || response.status === 408) throw new Error(`${site.name} oEmbed answered ${response.status}`);
  if (response.status < 200 || response.status >= 300) return { unreadable: `${site.name} oEmbed answered ${response.status}` };
  const text = await response.text();
  if (text.length > LONGEST_ANSWER) return { unreadable: `${site.name} oEmbed answer was too long` };
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return { unreadable: `${site.name} oEmbed answer was not JSON` };
  }
  if (typeof answer !== 'object' || answer === null) return { unreadable: `${site.name} oEmbed answer was not an object` };
  const { title, author_name: author } = answer as { title?: unknown; author_name?: unknown };
  const named = aPlainLine(title);
  if (named === null) return { unreadable: `${site.name} oEmbed answer held no usable title` };
  return { media: { title: named, line: creatorLine(site, aPlainLine(author)) } };
}
