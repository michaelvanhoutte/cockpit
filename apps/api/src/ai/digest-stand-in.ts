import { RECORDED_NEWSLETTERS, type RecordedStory } from './digest-stand-in-recordings.js';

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
 * for every new story, the earlier story it repeats, its topic, and whether it is
 * picked.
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
  /** The person's topics, in their own spelling. */
  readonly topics: readonly string[];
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
  /** One of the person's topics, in their spelling, or null for a story outside them. */
  readonly topic: string | null;
  readonly pick: boolean;
}

export interface StoriesChosen {
  readonly stories: readonly StoryChosen[];
}

/** The most stories picked on the person's topics, and the most from outside them. */
export const PICKS_ON_TOPICS = 8;
export const PICKS_OUTSIDE_TOPICS = 2;
/** The most picked where the person has given no topics, so every story is outside them. */
export const PICKS_WITHOUT_TOPICS = 10;

const recordedStories = new Map<string, RecordedStory>(RECORDED_NEWSLETTERS.flatMap((one) => one.stories.map((story) => [story.title, story] as const)));

/**
 * The choice for every new story. Stories are known by their recorded title and
 * are the same story when the recording says so, or, where a title is not
 * recorded, when it is the same title. A repeat is never picked, nor an
 * advertisement; of the rest, in list order, up to eight on the person's topics and
 * two outside them, or ten where the person has no topics.
 */
export function standInChoice({ topics, stories, earlier }: StoriesToChoose): StoriesChosen {
  const sameStory = (title: string) => recordedStories.get(title)?.same ?? `title:${title}`;
  let onTopics = 0;
  let outside = 0;
  const chosen: StoryChosen[] = [];
  stories.forEach((story, at) => {
    if (at < earlier) return;
    const known = recordedStories.get(story.title);
    const repeated = stories.findIndex((other) => sameStory(other.title) === sameStory(story.title));
    const sameAs = repeated < at ? repeated + 1 : null;
    const topic = known?.topic ? (topics.find((one) => one.toLowerCase() === known.topic?.toLowerCase()) ?? null) : null;
    let pick = false;
    if (sameAs === null && !known?.advertisement) {
      if (topics.length === 0) {
        if (outside < PICKS_WITHOUT_TOPICS) {
          pick = true;
          outside += 1;
        }
      } else if (topic !== null && onTopics < PICKS_ON_TOPICS) {
        pick = true;
        onTopics += 1;
      } else if (topic === null && outside < PICKS_OUTSIDE_TOPICS) {
        pick = true;
        outside += 1;
      }
    }
    chosen.push({ story: at + 1, sameAs, topic, pick });
  });
  return { stories: chosen };
}
