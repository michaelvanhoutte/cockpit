/**
 * Holding Claude's choice to the person's numbers ("Reading digest: nothing reads the newsletters you added…", issue 2446, its
 * decision 10). Pure: the model answers for every new story, and what of that answer counts is settled here, so the rules are
 * proved without a model in the room.
 *
 * **A story, link or category Claude was not shown is ignored**, and a story it left out counts as *no*. The picks are kept in
 * the order answered: at most the first number in all, at most the second of those marked `outside`, never an advertisement and
 * never a repeat. A repeat of a repeat counts as a repeat of the first.
 */

export type Pick = 'fits' | 'outside' | 'no';

/** One entry of Claude's answer, as it parsed. Nothing of it is trusted. */
export interface ChoiceEntry {
  story: number;
  sameAs: number | null;
  category: string | null;
  pick: Pick;
}

export interface ChoiceAsked {
  /** The most stories a digest picks. */
  atMost: number;
  /** The most of those that may be a little outside what the person wrote. */
  outsideAtMost: number;
  /** The person's categories, in their own spelling. */
  categories: readonly string[];
  /** Every story shown, in the order numbered: earlier days' first, then the new ones. Story 1 is the first. */
  shown: readonly { advertisement: boolean }[];
  /** How many of the first stories are earlier days' stories, which the choice does not answer for. */
  earlier: number;
}

/** What counts for one new story. */
export interface StorySettled {
  /** The story's number in the list, from 1. */
  story: number;
  /** The first story it repeats, whatever the answer named in between, or null. */
  sameAs: number | null;
  /** One of the person's categories in their spelling, or null. */
  category: string | null;
  pick: Pick;
}

export interface ChoiceSettled {
  /** One for every new story, in the order of the list. */
  stories: StorySettled[];
  /** The numbers of the picked stories, in the order answered: the first is the one to put on top. */
  picked: number[];
}

/** A whole number, or null for anything else an answer put there. */
function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

export function holdTheChoice(asked: ChoiceAsked, entries: readonly ChoiceEntry[]): ChoiceSettled {
  const total = asked.shown.length;
  const answered = new Map<number, ChoiceEntry>();
  const order: number[] = [];
  for (const entry of entries) {
    const story = whole(entry.story);
    // A story never shown, one of an earlier day, and a second answer for one already answered, are ignored.
    if (story === null || story <= asked.earlier || story > total || answered.has(story)) continue;
    answered.set(story, entry);
    order.push(story);
  }

  /** The lower-numbered story an entry says it repeats, if it names one that was shown. */
  const repeatOf = (story: number): number | null => {
    const named = whole(answered.get(story)?.sameAs);
    return named !== null && named >= 1 && named < story ? named : null;
  };
  /** Where a repeat leads to the end: the first, never another repeat. */
  const firstOf = (story: number): number => {
    let at = story;
    for (let hops = 0; hops < total; hops += 1) {
      const next = repeatOf(at);
      if (next === null) return at;
      at = next;
    }
    return at;
  };

  const spelled = (category: string | null | undefined): string | null => {
    if (typeof category !== 'string') return null;
    const wanted = category.trim().toLowerCase();
    return asked.categories.find((one) => one.trim().toLowerCase() === wanted) ?? null;
  };

  const pickedStories = new Map<number, 'fits' | 'outside'>();
  let outside = 0;
  for (const story of order) {
    const entry = answered.get(story)!;
    if (entry.pick !== 'fits' && entry.pick !== 'outside') continue;
    if (repeatOf(story) !== null || asked.shown[story - 1]!.advertisement) continue;
    if (pickedStories.size >= asked.atMost) continue;
    if (entry.pick === 'outside') {
      if (outside >= asked.outsideAtMost) continue;
      outside += 1;
    }
    pickedStories.set(story, entry.pick);
  }

  const stories: StorySettled[] = [];
  for (let story = asked.earlier + 1; story <= total; story += 1) {
    const entry = answered.get(story);
    stories.push({
      story,
      sameAs: entry && repeatOf(story) !== null ? firstOf(story) === story ? null : firstOf(story) : null,
      category: spelled(entry?.category),
      pick: pickedStories.get(story) ?? 'no',
    });
  }
  return { stories, picked: [...pickedStories.keys()] };
}
