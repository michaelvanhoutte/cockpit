/**
 * Where a list that floats over a form goes (`FileOnSearch.tsx`): the sums,
 * with no DOM in them, so the room it is given can be tested.
 *
 * Every span is a band of the screen in the same coordinates, top and bottom.
 */
export interface Span {
  top: number;
  bottom: number;
}

/** What two bands share; a band with `bottom` not below `top` is none. */
export function overlap(a: Span, b: Span): Span {
  return { top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) };
}

/** Whether none of `field` is inside `band`: a field scrolled out of sight. */
export function isOutside(field: Span, band: Span): boolean {
  return field.bottom <= band.top || field.top >= band.bottom;
}

/**
 * Under the field when the whole list fits there, or when there is more room
 * under it than above; otherwise above it. The list is as tall as it wants,
 * cut to the room on the side chosen, and scrolls within itself past that.
 */
export function placeBelowOrAbove(
  field: Span,
  room: Span,
  natural: number,
  gap: number,
  edge: number,
): { underneath: boolean; height: number; top: number } {
  const below = room.bottom - field.bottom - gap - edge;
  const above = field.top - room.top - gap - edge;
  const underneath = natural <= below || below >= above;
  const height = Math.max(0, Math.min(natural, underneath ? below : above));
  return { underneath, height, top: underneath ? field.bottom + gap : field.top - gap - height };
}
