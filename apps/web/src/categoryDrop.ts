/**
 * Where a row let go among a Panel's category headings lands ("Item categories: a
 * Panel can't be grouped by category", issue 1998), for a Panel sorted by Category
 * alone, where the order you set decides inside each heading.
 *
 * **The deciding is here, and pure, for the reason `dropAt.ts` gives**: jsdom
 * reports every rectangle as zero, so what can be proved without a browser is the
 * arithmetic, given where the headings and rows are and where the pointer is.
 */

/** A heading as the screen has it: its category's key (null for *No category*) and where its top is. */
export interface HeadingBox {
  key: string | null;
  top: number;
}

/** A row as the screen has it: which heading it is under and where its middle is. */
export interface RowAmongHeadings {
  id: string;
  key: string | null;
  middle: number;
}

/** One heading and the rows under it, as drawn. */
export interface HeadedRows {
  key: string | null;
  /** What the heading says; null for *No category*. */
  name: string | null;
  ids: readonly string[];
}

/** The heading the pointer is in, and the gap among that heading's rows it is over. */
export interface Aim {
  key: string | null;
  gap: number;
}

/**
 * The heading under the pointer and the gap it is over among that heading's rows,
 * the row in the air not counted: **the last heading whose top is above the
 * pointer** (the first, above all of them), so the bottom of one heading's rows is
 * still that heading's, never the next one's. Null where no heading is drawn.
 */
export function aimAmongHeadings(headings: readonly HeadingBox[], rows: readonly RowAmongHeadings[], y: number, movingId: string): Aim | null {
  if (headings.length === 0) return null;
  const into = [...headings].reverse().find((heading) => heading.top <= y) ?? headings[0]!;
  const gap = rows.filter((row) => row.key === into.key && row.id !== movingId && y > row.middle).length;
  return { key: into.key, gap };
}

/** What a drop among the headings changes. */
export interface HeadingDrop {
  /** The category the Item takes: null clears it, undefined leaves it as it is. */
  category: string | null | undefined;
  /** The Panel's filed order afterwards. */
  order: string[];
}

/**
 * What letting a row go at `aim` changes: the category of the heading it is over
 * (cleared under *No category*, left alone where it was already under that
 * heading, moving.key being the heading its category is under), and the place it takes in the order the Panel holds, which is
 * immediately before the row of that heading it was dropped above, or after the
 * heading's last row where it was dropped below them all. `held` is the filed
 * order, which can hold Items that are not drawn.
 */
export function whatAHeadingDropDecides(
  held: readonly string[],
  headings: readonly HeadedRows[],
  moving: { id: string; key: string | null },
  aim: Aim,
): HeadingDrop {
  const movingId = moving.id;
  const target = headings.find((heading) => heading.key === aim.key);
  const without = held.filter((id) => id !== movingId);
  const under = (target?.ids ?? []).filter((id) => id !== movingId);
  let at: number;
  if (under.length === 0) at = held.indexOf(movingId) === -1 ? without.length : held.indexOf(movingId);
  else if (aim.gap < under.length) {
    const anchor = without.indexOf(under[aim.gap]!);
    at = anchor === -1 ? without.length : anchor;
  } else {
    const last = without.indexOf(under[under.length - 1]!);
    at = last === -1 ? without.length : last + 1;
  }
  const order = [...without.slice(0, at), movingId, ...without.slice(at)];
  const category = target === undefined || target.key === moving.key ? undefined : target.name;
  return { category, order };
}
