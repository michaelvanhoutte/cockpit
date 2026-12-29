/**
 * What the choice is told of the person's taste ("Reading digest: thumbs up is the only quick way to mark a story read, and it
 * teaches too much", issue 2501): the titles of their newest thumbs, liked and disliked apart. Pure, so the rules are proved
 * without a store.
 *
 * - **Only a thumb teaches.** Reading a story, filing it, dismissing it and expiry say nothing, and a thumb taken off says nothing.
 * - **The newest sixty of each**, so many likes never leave out what was disliked among those looked at.
 */

/** How many liked titles, and how many disliked, a choice is told of. */
export const TASTE_MOST = 60;
/** How many of the newest thumbs are looked at for them. */
export const THUMBS_LOOKED_AT = 500;

export interface Thumb {
  title: string;
  rating: 'up' | 'down';
}

export interface Taste {
  liked: string[];
  disliked: string[];
}

/** `thumbs` newest first. */
export function tasteOf(thumbs: readonly Thumb[]): Taste {
  const newest = (rating: Thumb['rating']) =>
    thumbs
      .filter((one) => one.rating === rating)
      .slice(0, TASTE_MOST)
      .map((one) => one.title);
  return { liked: newest('up'), disliked: newest('down') };
}
