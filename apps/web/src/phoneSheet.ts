import { useSyncExternalStore } from 'react';
import type { Workspace } from '@cockpit/shared';

import type { MenuEntry } from './components/Menu';

/**
 * Whether the phone's Dashboards sheet is open ("Phone shell: the bottom bar,
 * the Dashboards sheet and Find", issue 2328). **Held in memory and nowhere
 * else**: the header's name, the bar's Dashboard button and the sheet are far
 * apart in the tree and all three read it, and it is a way of looking at the
 * screen in hand, so a reload closes it.
 */
let open = false;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function setDashboardsSheet(next: boolean) {
  if (next === open) return;
  open = next;
  listeners.forEach((listener) => listener());
}

export function useDashboardsSheet(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => open,
    () => false,
  );
}

/** The Dashboard each Workspace was last on this visit, which the bar's Dashboard button returns to from the Inbox or Capture. */
const lastDashboard = new Map<string, string>();

export function rememberPhoneDashboard(workspaceId: string, dashboardId: string) {
  lastDashboard.set(workspaceId, dashboardId);
}

export function phoneDashboardOf(workspaceId: string): string | undefined {
  return lastDashboard.get(workspaceId);
}

/**
 * What a Workspace's menu holds, published by the shell, which also draws the
 * windows its entries open: the sheet closes with a delete of the Workspace on
 * screen, and the windows must not (`useWorkspaceActions`).
 */
type WorkspaceMenu = {
  entriesFor: (workspace: Workspace) => MenuEntry[];
  /** Asks for a new Workspace, which the sheet's last chip does. */
  makeWorkspace: () => void;
};
let workspaceMenu: WorkspaceMenu | null = null;

export function publishWorkspaceMenu(next: WorkspaceMenu | null) {
  workspaceMenu = next;
  listeners.forEach((listener) => listener());
}

export function useWorkspaceMenu(): WorkspaceMenu | null {
  return useSyncExternalStore(
    subscribe,
    () => workspaceMenu,
    () => null,
  );
}
