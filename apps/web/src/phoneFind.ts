import type { Dashboard, FoundItem, Panel } from '@cockpit/shared';

/**
 * What the phone's Find screen groups ("Phone shell: the bottom bar, the
 * Dashboards sheet and Find", issue 2328): worked out over the copy of the
 * Workspace the screen already holds, so it asks for nothing.
 */

/** Found Items split into the ones on the open Dashboard (and the Inbox beside it) and the rest, each kept in the order found. */
export function groupFoundItems(rows: readonly FoundItem[]): { here: FoundItem[]; elsewhere: FoundItem[] } {
  return { here: rows.filter((row) => row.here), elsewhere: rows.filter((row) => !row.here) };
}

/** The Panels whose name holds the words, under their Dashboard: the open Dashboard first, then the rest in tab order. A Dashboard with none is left out. */
export function panelsByDashboard(
  dashboards: readonly Dashboard[],
  panels: readonly Panel[],
  query: string,
  openDashboardId: string,
): { dashboard: Dashboard; panels: Panel[] }[] {
  const needle = query.trim().toLowerCase();
  return dashboards
    .map((dashboard) => ({
      dashboard,
      panels: panels.filter((panel) => panel.dashboardId === dashboard.id && panel.name.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.panels.length > 0)
    .sort((a, b) => Number(b.dashboard.id === openDashboardId) - Number(a.dashboard.id === openDashboardId));
}
