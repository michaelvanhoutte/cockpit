/**
 * Which column a Panel's one-column board is showing ("Board view: a board in a
 * narrow Panel or on a phone has no room for its columns", issue 1897):
 * **remembered per Panel in this browser and forgotten at sign-out**, the shape
 * `laterItems.ts` carries and for the same reason - it is a way of looking, so
 * it is neither shared with another device nor sent anywhere. A browser that
 * refuses storage opens on To do, the first column, each time.
 *
 * The value is the column's key (`to_do`, a stage's id, `done`, ...); one that
 * no longer names a column, as a deleted stage's, is read by the board as "none".
 */

const PREFIX = 'cockpit.board-tab.';

/** The column key stored for a Panel, or null where none is, or the store cannot be read. */
export function readBoardTab(store: Storage | undefined, panelId: string): string | null {
  try {
    return store?.getItem(PREFIX + panelId) ?? null;
  } catch {
    return null;
  }
}

/** Remembers the column a Panel shows; a refused write is a column not remembered, not an error. */
export function writeBoardTab(store: Storage | undefined, panelId: string, column: string): void {
  try {
    store?.setItem(PREFIX + panelId, column);
  } catch {
    // Not remembering the choice is a smaller thing than one that throws.
  }
}

/** Called from `session/forget.ts`: the choice is one person's way of looking. */
export function forgetEveryBoardTab(store: Storage | undefined): void {
  try {
    if (!store) return;
    const ours: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const stored = store.key(i);
      if (stored?.startsWith(PREFIX)) ours.push(stored);
    }
    for (const stored of ours) store.removeItem(stored);
  } catch {
    // A browser that refuses storage remembered nothing to forget.
  }
}
