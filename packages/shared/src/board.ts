/**
 * A whiteboard Panel's board and the swatches its boxes take ("Whiteboard
 * Panels: the whiteboard is a pane every Dashboard carries…", issue 1917), in an entry point
 * of their own (`@cockpit/shared/board`) so the app's initial bundle carries
 * none of it: the whiteboard is a chunk fetched when it is drawn.
 */
export * from './domain/board.js';
export * from './domain/swatches.js';
