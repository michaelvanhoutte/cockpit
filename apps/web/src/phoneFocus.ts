import { useCallback, useSyncExternalStore } from 'react';

// POC (phone): which Panel of which Dashboard is open full screen; none means the Dashboard is its list of Panels.
let focused: { dashboardId: string; panelId: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export function setPhoneFocus(next: { dashboardId: string; panelId: string } | null) {
  focused = next;
  listeners.forEach((listener) => listener());
}
export function usePhoneFocus(dashboardId: string) {
  const now = useSyncExternalStore(subscribe, () => focused, () => null);
  const open = useCallback((panelId: string) => setPhoneFocus({ dashboardId, panelId }), [dashboardId]);
  const back = useCallback(() => setPhoneFocus(null), []);
  return { panelId: now?.dashboardId === dashboardId ? now.panelId : null, open, back };
}
