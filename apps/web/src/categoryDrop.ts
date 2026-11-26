/**
 * What a row let go among a Panel's category headings changes ("Item categories: a
 * card can't be dragged to another category on a sorted Panel…", issue 2018): the
 * category of the heading the pointer is over. Where it lands under that heading is
 * the Panel's sort's to decide, so a drop never names a place.
 *
 * **The deciding is here, and pure, for the reason `dropAt.ts` gives**: jsdom
 * reports every rectangle as zero, so what can be proved without a browser is the
 * arithmetic, given where the headings are and where the pointer is.
 */

/** A heading as the screen has it: its category's key (null for *No category*) and the room its group takes, from its own top to the bottom of its last row. */
export interface HeadingBox {
  key: string | null;
  top: number;
  bottom: number;
}

/** One heading as drawn: its category's key, and what it says (null for *No category*). */
export interface HeadingDrawn {
  key: string | null;
  name: string | null;
}

/** The heading the pointer is over. */
export interface Aim {
  key: string | null;
}

/**
 * The heading under the pointer: **the last heading whose top is above it**, so the
 * space between one group's last row and the next heading is still that group's.
 * None above the first heading (a column's own title) nor below the last group's
 * last row (the room under a column's cards), which a drop means for the column
 * alone, never for a category. Null too where no heading is drawn.
 */
export function headingUnder(headings: readonly HeadingBox[], y: number): Aim | null {
  const into = [...headings].reverse().find((heading) => heading.top <= y);
  if (!into) return null;
  if (into === headings[headings.length - 1] && y > into.bottom) return null;
  return { key: into.key };
}

/**
 * The category an Item takes when let go over `aim`: the heading's own spelling
 * (null under *No category*, which clears it), or undefined where it is already
 * under that heading, which is no change. `moving` is the key of the Item's
 * category, null where it has none.
 */
export function categoryOfDrop(headings: readonly HeadingDrawn[], moving: string | null, aim: Aim): string | null | undefined {
  if (aim.key === moving) return undefined;
  const target = headings.find((heading) => heading.key === aim.key);
  return target === undefined ? undefined : target.name;
}
