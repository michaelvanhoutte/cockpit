import { useCallback, useSyncExternalStore } from 'react';

/**
 * Which Panel of which Dashboard a phone has open full screen ("Phone shell:
 * Panel cards that open a Panel full screen", issue 2329); none means the
 * Dashboard is its list of Panel cards. **Held in memory and nowhere else**:
 * the board, the bottom bar and Find's jump to a Panel are far apart in the
 * tree and all three read it, and it is a way of looking at the screen in
 * hand, so a reload shows the cards.
 */
let focused: { dashboardId: string; panelId: string } | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function phoneFocused(): { dashboardId: string; panelId: string } | null {
  return focused;
}

export function setPhoneFocus(next: { dashboardId: string; panelId: string } | null) {
  if (next?.dashboardId === focused?.dashboardId && next?.panelId === focused?.panelId) return;
  focused = next;
  listeners.forEach((listener) => listener());
}

/** The Panel open on this Dashboard, if any, and the ways to open one and to go back to the cards. */
export function usePhoneFocus(dashboardId: string) {
  const now = useSyncExternalStore(
    subscribe,
    () => focused,
    () => null,
  );
  const open = useCallback((panelId: string) => setPhoneFocus({ dashboardId, panelId }), [dashboardId]);
  const back = useCallback(() => setPhoneFocus(null), []);
  return { panelId: now?.dashboardId === dashboardId ? now.panelId : null, open, back };
}
