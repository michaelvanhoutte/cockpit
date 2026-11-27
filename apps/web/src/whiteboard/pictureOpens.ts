/** The window event the whiteboard Panel's *Fit in window* button sends, naming the Panel. */
export const FIT_BOARD_IN_PANEL = 'cockpit:fit-board-in-panel';

/**
 * What opens a whiteboard's still picture on its Dashboard ("Whiteboard: an Item
 * picked on a Panel isn't marked on the whiteboard and opening or closing the
 * board drops the pick: keep it picked and focused across both", issue 2025).
 *
 * **By the pointer, never by the width of the window**: a mouse opens it only by
 * a double-click (or *Open*), since a single click may be the start of one and a
 * click on the picture keeps what is picked; a finger has no double-click, so
 * one tap opens it. The picture is what a phone and a window narrower than the
 * Inbox breakpoint draw; at a desk the Panel holds the live board ("Whiteboard
 * Panel: on a Dashboard it is a still picture you cannot pick, unpick or drop on
 * like other Panels", issue 2031).
 */
export function opensOnOnePress(pointerType: string | undefined): boolean {
  return pointerType === 'touch';
}
