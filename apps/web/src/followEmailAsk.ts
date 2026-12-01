import { useSyncExternalStore } from 'react';

/**
 * *Follow an email…* on an Item that follows none ("Mail follow-up: an existing
 * Item can't follow an email", issue 2073): the window listing the newest
 * conversations, opened from the row's *Email ▸* or the form, one at a time. Held
 * here so either can open it and the window (`FollowEmailWindow`, mounted once)
 * draws it, as `draftAsk.ts` holds the question *Email…* asks.
 */

/** What the row's menu and the form's button are called. */
export const FOLLOW_AN_EMAIL = 'Follow an email…';

/** The Item the window is open for; `null` when it is closed. */
export interface FollowingFor {
  workspaceId: string;
  itemId: string;
  /** The Item as the row or the form calls it. */
  label: string;
}

let open: FollowingFor | null = null;
const listeners = new Set<() => void>();

function changed(next: FollowingFor | null): void {
  open = next;
  for (const listen of listeners) listen();
}

/** Opens the window for this Item, closing it for any other. */
export function askToFollowAnEmail(item: FollowingFor): void {
  changed(item);
}

/** Closes the window. */
export function stopAskingToFollowAnEmail(): void {
  changed(null);
}

/** The Item the window is open for now, for the window to draw. */
export function useFollowingFor(): FollowingFor | null {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => open,
  );
}
