import { RECORDED_NEWSLETTERS, type RecordedStory } from './digest-stand-in-recordings.js';
import type { Proposal } from '../places/suggest.js';

/**
 * What the two local stacks answer for the reading digest's two Claude calls, in
 * place of Claude (`DIGEST_STAND_IN`, "Local development: the made-up mailbox has no
 * newsletters…", issue 2440): scripts/dev.mjs and scripts/e2e-stack.mjs hold no key
 * worth spending, as they hold a stand-in for a reply (`reply-stand-in.ts`).
 * **Nothing is asked of a model**, and the answers are written by hand for the
 * newsletters in scripts/lib/stub-newsletters.mjs (`digest-stand-in-recordings.ts`),
 * not recorded from the model, because the prompts belong to the digest. They prove
 * that the digest's path works, not that Claude chooses well, and they ignore any
 * rating a person gave.
 *
 * **Split**, one call for each newsletter: its stories, each with the number of the
 * article's link as the caller numbered them. **Choose**, one call for each digest:
 * for every new story, the earlier story it repeats, its category, and whether it is
 * picked (it fits, it is a little outside, or no).
 */

/** What a newsletter's split is given: its name and subject find the answer, its links number the article. */
export interface NewsletterToSplit {
  readonly name: string;
  readonly subject: string;
  readonly text: string;
  /** The newsletter's links in the order the caller numbered them: the first is 1. */
  readonly links: readonly string[];
}

export interface StorySplit {
  readonly title: string;
  readonly summary: string;
  /** The number of the article's link in `links`, or null where the story has no article. */
  readonly link: number | null;
  readonly advertisement: boolean;
}

export interface NewsletterSplit {
  readonly stories: readonly StorySplit[];
}

/** The characters of a newsletter's text kept as the summary of one the stand-in does not know. */
const UNKNOWN_SUMMARY_LENGTH = 200;

const recordedFor = (name: string, subject: string) => RECORDED_NEWSLETTERS.find((one) => one.name === name && one.subject === subject);

/**
 * A newsletter's stories as recorded. A recorded link missing from `links` throws,
 * naming it and the newsletter, so an extraction that lost a link fails loudly
 * rather than turning a story into one with no article.
 */
export function standInSplit(newsletter: NewsletterToSplit): NewsletterSplit {
  const recorded = recordedFor(newsletter.name, newsletter.subject);
  if (!recorded) {
    // A newsletter the list does not know is one story: its subject, the start of its text, its first link.
    return {
      stories: [
        {
          title: newsletter.subject,
          summary: newsletter.text.replace(/\s+/g, ' ').trim().slice(0, UNKNOWN_SUMMARY_LENGTH).trim(),
          link: newsletter.links.length > 0 ? 1 : null,
          advertisement: false,
        },
      ],
    };
  }
  return {
    stories: recorded.stories.map((story) => {
      const at = story.link === null ? -1 : newsletter.links.indexOf(story.link);
      if (story.link !== null && at < 0) {
        throw new Error(`The recorded story "${story.title}" of the newsletter "${newsletter.name}" names the link ${story.link}, which is not among the links given`);
      }
      return { title: story.title, summary: story.summary, link: at < 0 ? null : at + 1, advertisement: story.advertisement };
    }),
  };
}

/** A story as the choice reads it: by its title. A real model is shown the summary too. */
export interface StoryToChoose {
  readonly title: string;
  readonly summary?: string;
}

export interface StoriesToChoose {
  /** The most stories a digest picks. */
  readonly atMost: number;
  /** The most of those that may lie a little outside what the person wants to read. */
  readonly outsideAtMost: number;
  /** The person's categories, in their own spelling. */
  readonly categories: readonly string[];
  /** Every story in one list, earlier days' first, then the new ones. Story 1 is the first. */
  readonly stories: readonly StoryToChoose[];
  /** How many of the first stories are earlier days'; the choice answers for the rest. */
  readonly earlier: number;
}

export interface StoryChosen {
  /** The story's number in the list, from 1. */
  readonly story: number;
  /** The lowest-numbered story it repeats, or null. */
  readonly sameAs: number | null;
  /** One of the person's categories, in their spelling, or null. It never changes what is picked. */
  readonly category: string | null;
  readonly pick: 'fits' | 'outside' | 'no';
}

export interface StoriesChosen {
  readonly stories: readonly StoryChosen[];
}

const recordedStories = new Map<string, RecordedStory>(RECORDED_NEWSLETTERS.flatMap((one) => one.stories.map((story) => [story.title, story] as const)));

/**
 * The choice for every new story. Stories are known by their recorded title and
 * are the same story when the recording says so, or, where a title is not
 * recorded, when it is the same title. A story that is not recorded fits and has no
 * category. A repeat, an advertisement and a story the recording rules out are never
 * picked. Of the rest, in list order, the first `outsideAtMost` outside stories
 * hold their places, and fitting stories fill what is left of `atMost`, so the
 * total never goes over it.
 */
export function standInChoice({ atMost, outsideAtMost, categories, stories, earlier }: StoriesToChoose): StoriesChosen {
  const sameStory = (title: string) => recordedStories.get(title)?.same ?? `title:${title}`;
  const answers = stories.flatMap((story, at) => {
    if (at < earlier) return [];
    const known = recordedStories.get(story.title);
    const repeated = stories.findIndex((other) => sameStory(other.title) === sameStory(story.title));
    const sameAs = repeated < at ? repeated + 1 : null;
    const category = known?.category ? (categories.find((one) => one.toLowerCase() === known.category?.toLowerCase()) ?? null) : null;
    const open = sameAs === null && !known?.advertisement ? (known?.fit ?? 'fits') : 'no';
    return [{ story: at + 1, sameAs, category, open }];
  });
  const outside = answers.filter((one) => one.open === 'outside').slice(0, Math.max(0, Math.min(outsideAtMost, atMost)));
  const fitting = answers.filter((one) => one.open === 'fits').slice(0, Math.max(0, atMost - outside.length));
  const picked = new Map<number, 'fits' | 'outside'>([...outside.map((one) => [one.story, 'outside'] as const), ...fitting.map((one) => [one.story, 'fits'] as const)]);
  return { stories: answers.map(({ story, sameAs, category }) => ({ story, sameAs, category, pick: picked.get(story) ?? 'no' })) };
}

/**
 * **Suggest places**, in place of Claude: the same eight proposals for anybody's words, which every made-up site (`places/made-up-sites.ts`)
 * answers to, so the path from the press to the list is worked by hand. Some cannot be read, or are quiet, or are on the person's list
 * already, as a real answer's would be: the page shows the four that work. Like Claude's, an address may be a site's or a feed's.
 */
export function standInProposals(_brief: { readonly wants: string }): { readonly places: readonly Proposal[] } {
  return {
    places: [
      { name: 'Hacker News', feed: '', site: 'https://news.ycombinator.com/', why: 'what developers share and vote on' },
      { name: 'Secnotes', feed: '', site: 'https://secnotes.example/', why: 'short notes on security that affects software you run' },
      { name: 'Dev Digest', feed: 'https://devdigest.example/feed', site: 'https://devdigest.example/', why: 'habits for working with code and terminal assistants' },
      { name: 'Quiet Site', feed: 'https://quiet.example/feed.xml', site: '', why: 'a site that has said nothing for a long time' },
      { name: 'Blocked Weekly', feed: '', site: 'https://blocked.example/', why: 'a weekly with a page that turns robots away' },
      { name: 'Nofeed', feed: '', site: 'https://nofeed.example/', why: 'a site that offers no news feed' },
      { name: 'Nowhere', feed: '', site: 'https://nowhere.example/', why: 'a site that cannot be reached' },
      { name: 'Made Up Again', feed: 'https://secnotes.example/feed.xml', site: '', why: 'the same feed as Secnotes, told a second way' },
    ],
  };
}

/** What the stand-in says of each made-up article, by its address; any other address gets a plain sentence naming its site. */
const RECORDED_SUMMARIES: Readonly<Record<string, string>> = {
  'https://secnotes.example/hidden-text-review-bot':
    'White-on-white instructions in a code change were followed by an automated reviewer. The article shows the change, what the bot did and how to make a reviewer ignore hidden text.',
  'https://secnotes.example/rotating-signing-keys': 'Publish the new signing key beside the old one, switch over, and retire the old one a week later, so no release is ever unsigned.',
  'https://tinydb.example/launch': 'A small database that fits in one file is launched, with its design, what it leaves out and how fast it is on a laptop.',
};

/** The addresses the stand-in cannot read, as an article behind a sign-in or a paywall cannot be. */
const UNREADABLE_ARTICLES: ReadonlySet<string> = new Set(['https://blocked.example/post']);

/** **Summarise a picked story**, in place of Claude: recorded for the made-up articles, and not readable for one behind a wall. */
export function standInStorySummary(address: string): { summary: string; language: string } | { notReadable: string } {
  if (UNREADABLE_ARTICLES.has(address)) return { notReadable: 'the page could not be fetched' };
  const recorded = RECORDED_SUMMARIES[address];
  if (recorded !== undefined) return { summary: recorded, language: 'English' };
  let host = address;
  try {
    host = new URL(address).hostname;
  } catch {
    // An address that is no address is named as it is.
  }
  return { summary: `A summary of the article at ${host}, written by the stand-in.`, language: 'English' };
}
