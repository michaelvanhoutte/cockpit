import type { FilingSuggestion } from '@cockpit/shared';

/** The most *File…* shows under Suggested. */
export const SUGGESTIONS_SHOWN = 3;

/**
 * Which of a waiting note's stored suggestions *File…* draws ("Inbox filing
 * suggestions: putting a note inside an Item or merging it is buried in the row
 * menu", issue 2039): those whose target is still there to file on, in the
 * stored order, with no *Guess* once the first of them is *Sure*, and at most
 * three. A target that finished or went since the list was made is dropped
 * before the count, so the next one takes its place.
 */
export function shownSuggestions(
  stored: readonly FilingSuggestion[] | null | undefined,
  stillThere: (suggestion: FilingSuggestion) => boolean,
): FilingSuggestion[] {
  const left = (stored ?? []).filter(stillThere);
  const sureFirst = left[0]?.sureness === 'sure';
  return left.filter((one) => !(sureFirst && one.sureness === 'maybe')).slice(0, SUGGESTIONS_SHOWN);
}
