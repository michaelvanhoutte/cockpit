import { firstMessageLink, TITLE_LENGTH, webLinks, wordsBesideTheLinks, type Item, type ReadPastedLinkCommand } from '@cockpit/shared';
import type { AiService, CallFor, PageSummary } from '../ai/index.js';
import type { Env } from '../env.js';
import { messageLinks } from '../connectors/registry.js';
import { mediaSiteOf, readMediaTitle, type MediaTitle } from '../ai/media-titles.js';
import { WEB } from '../domain/named-sources.js';
import type { Admission } from './guest-model-calls.js';

/**
 * Reading the web page or PDF a pasted link names, as a step of the clean-up
 * job ("Capture link summaries", issue 1853), after the step that reads a Teams
 * link. The model fetches nothing here and sees the note only as a hint for the
 * summary's language: the summary call carries the link, and the job puts the description
 * together from its answer and the clean-up's, so a page can change its own
 * summary and nothing else.
 */

/** How long an Item's own link may be (`capturedFromSchema.sourceLink`). */
const SOURCE_LINK_LENGTH = 2_000;

/** How many of a note's links are read: the first three, the rest stay plain. */
const MOST_LINKS_READ = 3;

/**
 * The links of a note the job would read as pages: the first 3 web links of an
 * Own note - typed, shared from the Android browser or captured over MCP, never
 * an app's capture - that hold no link a connector declared, whether or not it
 * can read them, less any an Item's own link could not hold. A note with a
 * source link is never read again.
 */
export function webLinksIn(
  env: Env,
  item: Pick<Item, 'source' | 'capturedMessage' | 'sourceId' | 'sourceLink'>,
): string[] {
  const own = (item.source === 'internal' && item.sourceId === null) || item.source === 'mcp';
  if (!own || item.sourceLink !== null) return [];
  // A note typed here holding a Teams link is read from Teams, or left as typed: its web links stay plain.
  if (item.source === 'internal' && firstMessageLink(item.capturedMessage, messageLinks(env))) return [];
  return webLinks(item.capturedMessage, messageLinks(env), MOST_LINKS_READ).filter((link) => link.length <= SOURCE_LINK_LENGTH);
}

/**
 * What a note's link named, and what it said: a page, summarised, or a video or
 * track on YouTube, Vimeo, Spotify or TikTok, which has a title and a creator
 * line and no summary ("Capture video links", issue 2099).
 */
export type PageOfTheNote = { link: string; page: PageSummary } | { link: string; media: MediaTitle };

/** The title the Item takes from what a link said. */
const titleOfThe = (read: PageOfTheNote): string => ('page' in read ? read.page.title : read.media.title);

/** What sits under the link's title: a page's summary, or a media link's own address with its line under it. */
const textOfThe = (read: PageOfTheNote, words = ''): string =>
  'page' in read ? summaryText(read.page) : linkIsIn(words, read.link) ? read.media.line : `${read.link}\n\n${read.media.line}`;

/** Whether the words hold the link whole, not as the start of a longer link: a full stop or question mark ends a sentence, and a word character after it means the address goes on. */
function linkIsIn(words: string, link: string): boolean {
  for (let at = words.indexOf(link); at !== -1; at = words.indexOf(link, at + 1)) {
    if (!/^(?:[\w/&=#%~+-]|[.?,;:!]+[\w/&=#%~+-])/.test(words.slice(at + link.length))) return true;
  }
  return false;
}

/** What the pages make of the Item, for `read_pasted_link`, with what they said. */
export interface WebRead extends Pick<ReadPastedLinkCommand, 'capturedFrom' | 'capturedMessage'> {
  /** The pages that were read, in the order their links appear: at least one. */
  pages: PageOfTheNote[];
  /** What the person typed beside the links that were read, empty where the note was only those: a link not read stays in it. */
  wordsBeside: string;
  /** What the person typed beside every link the note held, empty for bare links. */
  words: string;
}

/**
 * The pages the note's links name, or null where none can be read, which leaves
 * the note as typed. **A call that fails throws, so the queue tries the job
 * again, unless this is its last try**: then that page counts as not readable,
 * as a Teams read does, and the others are still written. The calls run
 * together; **`mayCall` is asked once per link, before its call**, and a link it
 * refuses stays plain. **A media link is read from its site's oEmbed address
 * by `fetcher` and never asked of `mayCall` or the model**: it costs nothing,
 * so the guest gets its titles whatever is left of its day.
 */
export async function readTheWebPages(
  ai: AiService,
  item: Pick<Item, 'capturedMessage'>,
  links: readonly string[],
  callFor: CallFor,
  lastAttempt: boolean,
  mayCall: () => Promise<Admission>,
  fetcher: typeof fetch,
): Promise<WebRead | null> {
  const captured = item.capturedMessage ?? links[0] ?? '';
  const words = wordsBesideTheLinks(captured, links);
  const read = await Promise.all(links.map((link) => readOne(ai, link, words, callFor, lastAttempt, mayCall, fetcher)));
  const pages = read.filter((one): one is PageOfTheNote => one !== null);
  const first = pages[0];
  if (!first) return null;
  return {
    capturedFrom: {
      source: WEB,
      sourceId: await idOfThe(first.link),
      sourceLink: first.link,
      sender: hostOf(first.link),
    },
    capturedMessage: captured,
    pages,
    wordsBeside: wordsBesideTheLinks(
      captured,
      pages.map((one) => one.link),
    ),
    words,
  };
}

/** One link's page, or null where it is not readable; a call that fails throws unless this is the last try. */
async function readOne(
  ai: AiService,
  link: string,
  words: string,
  callFor: CallFor,
  lastAttempt: boolean,
  mayCall: () => Promise<Admission>,
  fetcher: typeof fetch,
): Promise<PageOfTheNote | null> {
  if (mediaSiteOf(link)) return readOneMedia(link, lastAttempt, fetcher);
  // Each link asks for its own call, so a day with two left reads two of three and leaves the third bare (the guest's model calls, `jobs/guest-model-calls.ts`).
  const admission = await mayCall();
  if (!admission.admitted) return null;
  let read;
  try {
    read = await admission.run(() => ai.summarisePage(link, words, callFor));
  } catch (error) {
    if (!lastAttempt) throw error;
    console.log(
      JSON.stringify({ level: 'warn', message: 'a pasted link was not read on the last try', data: error instanceof Error ? error.message : String(error) }),
    );
    return null;
  }
  return 'page' in read ? { link, page: read.page } : null;
}

/** One media link's title, or null where its site names nothing; a site that does not answer throws unless this is the last try. */
async function readOneMedia(link: string, lastAttempt: boolean, fetcher: typeof fetch): Promise<PageOfTheNote | null> {
  try {
    const read = await readMediaTitle(link, fetcher);
    return 'media' in read ? { link, media: read.media } : null;
  } catch (error) {
    if (!lastAttempt) throw error;
    console.log(
      JSON.stringify({ level: 'warn', message: 'a pasted media link was not read on the last try', data: error instanceof Error ? error.message : String(error) }),
    );
    return null;
  }
}

/** The site, without a leading `www.`. */
export function hostOf(link: string): string {
  return new URL(link).hostname.replace(/^www\./i, '');
}

/** The link's own id: an Item's source id is at most 500 characters and a link may be 2,000. */
async function idOfThe(link: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(link));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The summary as Markdown: the gist, then the bullets as a list. */
export function summaryText(page: PageSummary): string {
  return `${page.gist}\n\n${page.bullets.map((bullet) => `- ${bullet}`).join('\n')}`;
}

/** A page's title in bold, the characters that would break the bold kept as text. */
function boldTitle(title: string): string {
  return `**${title.replace(/[*\\]/g, '\\$&')}**`;
}

/** The summaries of the pages read: one alone as it stands, several each under its page's title in bold. */
export function summariesText(pages: readonly PageOfTheNote[], words = ''): string {
  if (pages.length === 1) return textOfThe(pages[0]!, words);
  return pages.map((one) => `${boldTitle(titleOfThe(one))}\n\n${textOfThe(one, words)}`).join('\n\n');
}

/**
 * The names of the links that were read, for the clean-up's prompt: a page's own
 * title or a media link's, in the order the links appear. They only fill in what
 * the person's words point at ("Capture link summaries: a title keeps the intent
 * in your own words…", issue 2125).
 */
export function namesOfTheLinks(read: Pick<WebRead, 'pages'> | null): string[] {
  return (read?.pages ?? []).map(titleOfThe);
}

/**
 * The word a bare link's title starts with, in English whatever the page's
 * language, so every bare link starts alike: a page or PDF is read, a video
 * watched and a track listened to.
 */
const prefixOfThe = (read: PageOfTheNote): 'Read' | 'Watch' | 'Listen' =>
  'page' in read ? 'Read' : mediaSiteOf(read.link)?.kind === 'Audio' ? 'Listen' : 'Watch';

/** A bare link's title: its prefix and its name, the name cut where the whole would be longer than a title may be. */
function titleOfABareLink(read: PageOfTheNote): string {
  const prefix = `${prefixOfThe(read)}: `;
  return `${prefix}${titleOfThe(read).slice(0, TITLE_LENGTH - prefix.length).trimEnd()}`;
}

/**
 * The texts the read pages make: the title, and a description of the person's
 * cleaned-up words, then the summaries. **A note with words keeps the title the
 * clean-up wrote from them, or `keptTitle`, the one capture wrote, where no
 * clean-up ran; a note of links alone is titled by its first read link**
 * (`Read: …`, `Watch: …`, `Listen: …`), made here and never by the model. A note
 * of links alone has no words to put first, so its
 * description is the summaries alone, whatever the clean-up made of it; one
 * with a link not read keeps what the clean-up made, that link in it.
 */
export function textsOfThePage(
  read: Pick<WebRead, 'pages' | 'wordsBeside' | 'words'>,
  cleaned: { title?: string; description: string; readings: ReadPastedLinkTexts['readings']; nextAction?: string },
  keptTitle: string,
): ReadPastedLinkTexts {
  const words = read.wordsBeside === '' ? '' : cleaned.description.trim();
  // The clean-up often keeps the link in your words; a media link then adds only its line, so the link shows once.
  const summaries = summariesText(read.pages, words);
  return {
    title: read.words === '' ? titleOfABareLink(read.pages[0]!) : (cleaned.title ?? '').trim() || keptTitle,
    description: words === '' ? summaries : `${words}\n\n${summaries}`,
    readings: cleaned.readings,
    ...(cleaned.nextAction === undefined ? {} : { nextAction: cleaned.nextAction }),
  };
}

type ReadPastedLinkTexts = NonNullable<ReadPastedLinkCommand['texts']>;
