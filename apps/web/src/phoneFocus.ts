import { useCallback, useSyncExternalStore } from 'react';

// POC (phone): which Panel of which Dashboard is open full screen; none means the Dashboard is its list of Panels.
let focused: { dashboardId: string; panelId: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export function phoneFocused() {
  return focused;
}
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

// POC (phone): whether the sheet that switches Dashboards (and Workspaces) is open.
let sheetOpen = false;
const sheetListeners = new Set<() => void>();
export function setDashboardsSheet(open: boolean) {
  sheetOpen = open;
  sheetListeners.forEach((listener) => listener());
}
export function useDashboardsSheet(): boolean {
  return useSyncExternalStore(
    (listener) => {
      sheetListeners.add(listener);
      return () => sheetListeners.delete(listener);
    },
    () => sheetOpen,
    () => false,
  );
}
