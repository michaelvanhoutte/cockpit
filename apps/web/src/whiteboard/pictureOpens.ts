/**
 * What opens a whiteboard's still picture on its Dashboard ("Whiteboard: an Item
 * picked on a Panel isn't marked on the whiteboard and opening or closing the
 * board drops the pick: keep it picked and focused across both", issue 2025).
 *
 * **By the pointer, never by the width of the window**: a mouse opens it only by
 * a double-click (or *Open*), since a single click may be the start of one and a
 * click on the picture keeps what is picked; a finger has no double-click, so
 * one tap opens it.
 */
export function opensOnOnePress(pointerType: string | undefined): boolean {
  return pointerType === 'touch';
}
