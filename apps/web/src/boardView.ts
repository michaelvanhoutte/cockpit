/**
 * Where a whiteboard Panel's board was left on its Dashboard ("Whiteboard Panel:
 * on a Dashboard it is a still picture you cannot pick, unpick or drop on like
 * other Panels", issue 2031): **remembered per Panel in this browser and
 * forgotten at sign-out**, the shape `boardTab.ts` carries and for the same
 * reason - it is a way of looking, so it is neither shared with another device
 * nor sent anywhere. A browser that refuses storage, or holds a value that is
 * not a view, shows the whole board each time.
 */

export interface BoardView {
  x: number;
  y: number;
  zoom: number;
}

const PREFIX = 'cockpit.board-view.';

function isAView(value: unknown): value is BoardView {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Record<string, unknown>;
  return [view.x, view.y, view.zoom].every((part) => typeof part === 'number' && Number.isFinite(part)) && (view.zoom as number) > 0;
}

/** The view stored for a Panel, or null where none is, it does not parse, or the store cannot be read. */
export function readBoardView(store: Storage | undefined, panelId: string): BoardView | null {
  try {
    const kept = store?.getItem(PREFIX + panelId);
    if (!kept) return null;
    const parsed: unknown = JSON.parse(kept);
    return isAView(parsed) ? { x: parsed.x, y: parsed.y, zoom: parsed.zoom } : null;
  } catch {
    return null;
  }
}

/** Remembers where a Panel's board was left; a refused write is a view not remembered, not an error. */
export function writeBoardView(store: Storage | undefined, panelId: string, view: BoardView): void {
  try {
    store?.setItem(PREFIX + panelId, JSON.stringify({ x: view.x, y: view.y, zoom: view.zoom }));
  } catch {
    // Not remembering the view is a smaller thing than one that throws.
  }
}

/** Forgets where one Panel's board was left, as *Fit in window* does: its next visit fits the whole board. */
export function forgetBoardView(store: Storage | undefined, panelId: string): void {
  try {
    store?.removeItem(PREFIX + panelId);
  } catch {
    // A browser that refuses storage remembered nothing to forget.
  }
}

/** Called from `session/forget.ts`: the view is one person's way of looking. */
export function forgetEveryBoardView(store: Storage | undefined): void {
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
