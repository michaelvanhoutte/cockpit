import { z } from 'zod';
import { DIGEST_SUGGESTED_PROPOSED } from '@cockpit/shared/digest';
import type { ChoiceEntry } from '../domain/digest-choice.js';
import type { Proposal } from '../places/suggest.js';

/**
 * Reading what Claude answered to the reading digest's two questions ("Reading digest: nothing reads the newsletters you added…",
 * issue 2446). Pure and apart from the calls, as `ask-label.ts` is: every way an answer can be unusable ends in a discard, which
 * the job reads as a split given up for the day or a choice that fails the run, never as a half-used answer.
 *
 * **Nothing here makes the answer trusted.** A link number outside the list is dropped to no article; an entry that is not the
 * shape asked for is left out. What the numbers of the person allow is held by `domain/digest-choice.ts`.
 */

/** One story of a newsletter, as Claude gave it. */
export interface StorySplit {
  title: string;
  summary: string;
  /** The number of the article's link in the list the call was given, or null where the story has none. */
  link: number | null;
  advertisement: boolean;
}

export type SplitRead = { stories: StorySplit[] } | { discarded: string };
export type ChoiceRead = { entries: ChoiceEntry[] } | { discarded: string };

/** A text kept to one line, as Claude gave it: whitespace folded, control characters gone. */
function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
}

/** The most stories one email gives, and the most characters kept of a title and a summary: a limit on what Claude can make us store. */
const STORIES_PER_EMAIL = 60;
const TITLE_KEPT = 1_000;
const SUMMARY_KEPT = 4_000;

function parsed(raw: string | undefined): { json: unknown } | { discarded: string } {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  try {
    return { json: JSON.parse(raw) };
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
}

const splitShape = z.object({ stories: z.array(z.unknown()) });
const storyShape = z.object({
  title: z.string(),
  summary: z.string(),
  link: z.number().nullable(),
  advertisement: z.boolean(),
});

/** The stories in an answer to the split, with a link number outside what was given taken for no article. */
export function readSplit(raw: string | undefined, linkCount: number): SplitRead {
  const got = parsed(raw);
  if ('discarded' in got) return got;
  const answer = splitShape.safeParse(got.json);
  if (!answer.success) return { discarded: 'the answer was not a list of stories' };
  const stories: StorySplit[] = [];
  for (const one of answer.data.stories.slice(0, STORIES_PER_EMAIL)) {
    const story = storyShape.safeParse(one);
    if (!story.success) continue;
    const title = oneLine(story.data.title).slice(0, TITLE_KEPT);
    if (title === '') continue;
    const link = story.data.link;
    stories.push({
      title,
      summary: oneLine(story.data.summary).slice(0, SUMMARY_KEPT),
      link: link !== null && Number.isInteger(link) && link >= 1 && link <= linkCount ? link : null,
      advertisement: story.data.advertisement,
    });
  }
  return { stories };
}

const choiceShape = z.object({ stories: z.array(z.unknown()) });
const entryShape = z.object({
  story: z.number().int(),
  sameAs: z.number().int().nullable(),
  category: z.string().nullable(),
  pick: z.enum(['fits', 'outside', 'no']),
});

/** The entries in an answer to the choice, in the order answered; an entry that is not the shape asked for is left out. */
export function readChoice(raw: string | undefined): ChoiceRead {
  const got = parsed(raw);
  if ('discarded' in got) return got;
  const answer = choiceShape.safeParse(got.json);
  if (!answer.success) return { discarded: 'the answer was not a list of choices' };
  const entries: ChoiceEntry[] = [];
  for (const one of answer.data.stories) {
    const entry = entryShape.safeParse(one);
    if (entry.success) entries.push(entry.data);
  }
  return { entries };
}

export type ProposalsRead = { places: Proposal[] } | { discarded: string };

/** The longest a place's name, an address and a reason are kept: a limit on what Claude can make us show. */
const NAME_KEPT = 100;
const ADDRESS_KEPT = 2_000;
const WHY_KEPT = 300;

const placesShape = z.object({ places: z.array(z.unknown()) });
const placeShape = z.object({ name: z.string(), feed: z.string(), site: z.string(), why: z.string() });

/** The places proposed in an answer to *Suggest places*, at most 12; one with no name, or neither address, is left out. */
export function readProposals(raw: string | undefined): ProposalsRead {
  const got = parsed(raw);
  if ('discarded' in got) return got;
  const answer = placesShape.safeParse(got.json);
  if (!answer.success) return { discarded: 'the answer was not a list of places' };
  const places: Proposal[] = [];
  for (const one of answer.data.places) {
    const place = placeShape.safeParse(one);
    if (!place.success) continue;
    const name = oneLine(place.data.name).slice(0, NAME_KEPT).trim();
    const feed = oneLine(place.data.feed).slice(0, ADDRESS_KEPT);
    const site = oneLine(place.data.site).slice(0, ADDRESS_KEPT);
    if (name === '' || (feed === '' && site === '')) continue;
    places.push({ name, feed, site, why: oneLine(place.data.why).slice(0, WHY_KEPT).trim() });
    if (places.length === DIGEST_SUGGESTED_PROPOSED) break;
  }
  return { places };
}
