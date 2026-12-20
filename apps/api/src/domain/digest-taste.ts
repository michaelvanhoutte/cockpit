/**
 * What the choice is told of the person's taste ("Reading digest: a story does not show its article or newsletters and teaches
 * nothing…", issue 2447): the titles of their newest thumbs and of the stories they moved, each as interesting or not. Pure, so the
 * rules are proved without a store.
 *
 * - **Up is interesting, down is not, and moving a story is interesting.** Moving it to another Panel, a whiteboard or inside an Item
 *   (worked out where the Item is filed when the choice is made, by the store). Back to the Inbox, *Done*, *Dismiss* and expiry teach
 *   nothing, and a thumb taken off teaches nothing either.
 * - **A thumb wins over a move**: a story with a thumb is told by its thumb, even when the thumb is older than the newest sixty and
 *   is left out, so a down is never turned into interesting by a move that came before it.
 * - **The newest sixty of each**: sixty thumbs and sixty moves, thumbs first.
 */

/** How many thumbs, and how many moves, a choice is told of. */
export const TASTE_MOST = 60;

export interface Thumb {
  title: string;
  rating: 'up' | 'down';
  /** When the thumb was set, as a timestamp. */
  ratedAt: string;
}

export interface Move {
  title: string;
  /** When the story was moved, as a timestamp. */
  movedAt: string;
  /** That the story has a thumb on it now, which then decides. */
  hasAThumb: boolean;
}

export interface Taste {
  title: string;
  interesting: boolean;
}

/** Newest first, ties kept in the order given. */
function newestFirst<T>(rows: readonly T[], at: (row: T) => string): T[] {
  return rows
    .map((row, place) => ({ row, place }))
    .sort((a, b) => (at(a.row) < at(b.row) ? 1 : at(a.row) > at(b.row) ? -1 : a.place - b.place))
    .map((one) => one.row);
}

export function tasteOf(thumbs: readonly Thumb[], moves: readonly Move[]): Taste[] {
  return [
    ...newestFirst(thumbs, (one) => one.ratedAt)
      .slice(0, TASTE_MOST)
      .map((one) => ({ title: one.title, interesting: one.rating === 'up' })),
    ...newestFirst(
      moves.filter((one) => !one.hasAThumb),
      (one) => one.movedAt,
    )
      .slice(0, TASTE_MOST)
      .map((one) => ({ title: one.title, interesting: true })),
  ];
}
