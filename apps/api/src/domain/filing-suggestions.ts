import { howAlike } from './duplicates.js';

/**
 * How many open Items a suggestion call reads beside the note ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037):
 * a bound on what Claude is sent, whatever the account's size.
 */
export const OPEN_ITEMS_READ = 40;

/** The most category headings listed beside one Panel. */
export const CATEGORIES_LISTED_PER_PANEL = 12;

/** An open Item a note could be filed inside or into, with the meaning stored for it (`null` where nothing has read it). */
export interface OpenItemMeaning {
  id: string;
  reading: readonly number[] | null;
  updatedAt: string;
}

/**
 * The Items nearest the note in meaning, nearest first, at most `limit`.
 *
 * **Falls back to recency rather than failing**: with no meaning for the note,
 * or none for any Item, the most recently changed come instead, newest first.
 * An Item with no meaning where others have one ranks after every one that
 * has, newest first among themselves, so with forty read Items an Item the
 * reading has not reached yet is left out until it is read. Ties go to the more recently
 * changed Item, then the id, so the same Workspace always answers the same.
 */
export function nearestOpenItems<T extends OpenItemMeaning>(
  note: readonly number[] | null,
  candidates: readonly T[],
  limit: number = OPEN_ITEMS_READ,
): T[] {
  const newestFirst = (one: T, other: T) => (one.updatedAt < other.updatedAt ? 1 : one.updatedAt > other.updatedAt ? -1 : one.id < other.id ? -1 : 1);
  const read = note !== null && note.length > 0;
  const scored = candidates.map((candidate) => ({
    candidate,
    score: read && candidate.reading !== null && candidate.reading.length > 0 ? howAlike(note, candidate.reading) : null,
  }));
  return scored
    .sort((one, other) => {
      if (one.score !== null && other.score !== null && one.score !== other.score) return other.score - one.score;
      if ((one.score === null) !== (other.score === null)) return one.score === null ? 1 : -1;
      return newestFirst(one.candidate, other.candidate);
    })
    .slice(0, limit)
    .map((each) => each.candidate);
}
