import { useCallback } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import {
  panelHoldsRows,
  rowIsSection,
  isFiltering,
  itemIdsWithAttachments,
  itemIdsWithRun,
  dayOf,
  drawnRows,
  itemsShownOn,
} from '@cockpit/shared';
import type { Panel, Workspace, WorkspaceSnapshot } from '@cockpit/shared';
import { snapshotQuery } from './api/queries';
import { useWorkspaces } from './api/useWorkspaces';
import { useDrawnSelect } from './api/useSnapshot';
import { readDashboardFilter } from './dashboardFilter';
import { browserStore } from './lastVisited';
import { isLaterShown } from './laterItems';
import type { PanelListEntry, PanelListSection } from './panelList';

/**
 * Where Go to panel searches: every Dashboard of this Workspace, or every
 * Workspace ("Go to a Panel on any Dashboard or Workspace, the screen following
 * the highlight", issue 814). There is no scope narrower than the Workspace
 * ("Go to panel and Find item: a Panel or Item on another Dashboard is missed
 * unless Workspace scope is picked first…", issue 2257).
 */
export type Scope = 'workspace' | 'all';

/** What the column asks to have listed: a scope's Panels, or `none` while it lists no Panels (hidden, or finding an Item). */
export type Asked = Scope | 'none';

/** `entries` are its Panels in reading order, each Section standing in its place among them. */
export type ReachDashboard = { id: string; name: string; entries: readonly (PanelListEntry | PanelListSection)[] };

/** One Workspace as the list draws it: read, still being read, or not readable. */
export type ReachWorkspace = {
  id: string;
  name: string;
  color: string;
  state: 'ready' | 'loading' | 'failed';
  /** How many Dashboards it has, empty ones too, so a scope that adds nothing can say so. */
  dashboardCount: number;
  /** In tab order; a Dashboard with no Panels is left out. */
  dashboards: readonly ReachDashboard[];
};

/** Where the screen is, which Workspaces there are, and how to move the screen. */
export type Reach = {
  workspaceId: string;
  dashboardId: string;
  /** Whether the Dashboard's Panels are drawn: not while one of its whiteboard Panels is opened over them ("Whiteboard Panels: the whiteboard is a pane every Dashboard carries…", issue 1917). */
  panelsDrawn: boolean;
  /** While they are not drawn, the Dashboard's Panels in reading order, which Go to panel lists in place of the board's. */
  panelsUnderTheBoard?: readonly (PanelListEntry | PanelListSection)[] | undefined;
  /** In tab order. */
  workspaces: readonly ReachWorkspace[];
  /** The Workspace on screen as its snapshot holds it, which Find item searches; undefined until it has been read. */
  snapshot?: WorkspaceSnapshot | undefined;
  /** Says how wide the list is searching, so no other Workspace is read before *All* is chosen. */
  ask: (asked: Asked) => void;
  /** `push` adds a history entry, `replace` swaps the current one, `back` returns to the one before. */
  go: (to: { workspaceId: string; dashboardId: string }, how: 'push' | 'replace' | 'back') => void;
};

/**
 * Every Panel of every Dashboard of a Workspace, as its header would count it:
 * in the order the Layout draws them, counted by the same rule the board uses
 * (`itemsShownOn`) against the Dashboard's own stored filter - so a Panel the
 * filter leaves undrawn reads `hidden`, a Filter panel counts what it gathers
 * and a Panel of a kind this release cannot draw counts nothing.
 */
export function dashboardsOf(snapshot: WorkspaceSnapshot, store: Storage | undefined): ReachDashboard[] {
  const panelsInWorkspace = snapshot.panels;
  const layouts = snapshot.layouts;
  const today = dayOf(new Date());
  const withAttachments = itemIdsWithAttachments(snapshot.attachments);
  const withRun = itemIdsWithRun(snapshot.agentRuns);
  const found: ReachDashboard[] = [];
  for (const dashboard of snapshot.dashboards) {
    const filter = readDashboardFilter(store, dashboard.id);
    const onDashboard = panelsInWorkspace.filter((panel) => panel.dashboardId === dashboard.id);
    const byId = new Map(onDashboard.map((panel) => [panel.id, panel]));
    // Each Section in its place among the Panels, as the board draws them.
    const drawn = drawnRows(layouts.find((layout) => layout.dashboardId === dashboard.id) ?? null, onDashboard, 1200);
    const entryOf = (panel: Panel): PanelListEntry => {
      const shown = itemsShownOn(panel, {
        items: snapshot.items,
        filings: snapshot.filings,
        panelsInWorkspace,
        dashboards: snapshot.dashboards,
        filter,
        withAttachments,
        withRun,
        today,
        hideLater: !isLaterShown(panel.id),
        children: snapshot.children,
      });
      return {
        panelId: panel.id,
        title: panel.name,
        count: panelHoldsRows(panel) ? shown.length : null,
        hidden: shown.length === 0 && isFiltering(filter),
      };
    };
    const entries = drawn.flatMap((row): (PanelListEntry | PanelListSection)[] =>
      rowIsSection(row)
        ? [{ section: row.title }]
        : row.cells.flatMap((cell) => {
            const panel = byId.get(cell.panelId);
            return panel ? [entryOf(panel)] : [];
          }),
    );
    // A Dashboard with Sections and no Panel has nothing to go to.
    if (entries.some((one) => 'panelId' in one)) found.push({ id: dashboard.id, name: dashboard.name, entries });
  }
  return found;
}

/**
 * What the list searches beyond the Dashboard on screen. **The Workspace on
 * screen is drawn from the copy the board already holds and never asked for**,
 * so opening the list causes no read; **another Workspace's snapshot is read
 * only once *All* is chosen**.
 */
export function useReach(asked: Asked, ask: (asked: Asked) => void): Reach {
  const params = useParams({ strict: false });
  const router = useRouter();
  const navigate = useNavigate();
  const workspaceId = params.workspaceId ?? '';
  const dashboardId = params.dashboardId ?? '';
  const panelsDrawn = params.panelId === undefined;
  const { data: list } = useWorkspaces();
  const workspaces: readonly Workspace[] = list?.workspaces ?? [];
  // Drawn, so a Panel's count agrees with the board the moment an Item is filed.
  const select = useDrawnSelect();
  const snapshots = useQueries({
    queries: workspaces.map((workspace) => ({
      ...snapshotQuery(workspace.id),
      select,
      enabled: asked === 'all' && workspace.id !== workspaceId,
    })),
  });

  // Worked out each render, since a Dashboard's filter lives in the browser's
  // storage and says nothing when another board changes it; only while Panels are listed.
  const reaching = workspaces.map((workspace, at): ReachWorkspace => {
    const read = snapshots[at];
    const snapshot = read?.data;
    const wanted = asked === 'all' || (asked === 'workspace' && workspace.id === workspaceId);
    return {
      id: workspace.id,
      name: workspace.name,
      color: workspace.color,
      state: snapshot ? 'ready' : read?.isError ? 'failed' : 'loading',
      dashboardCount: snapshot?.dashboards.length ?? 0,
      dashboards: snapshot && wanted ? dashboardsOf(snapshot, browserStore()) : [],
    };
  });

  const go = useCallback<Reach['go']>(
    (to, how) => {
      if (how === 'back') router.history.back();
      else {
        void navigate({
          to: '/w/$workspaceId/d/$dashboardId',
          params: { workspaceId: to.workspaceId, dashboardId: to.dashboardId },
          replace: how === 'replace',
        });
      }
    },
    [router, navigate],
  );

  const snapshot = snapshots[workspaces.findIndex((workspace) => workspace.id === workspaceId)]?.data;
  // Read from the copy the opened whiteboard already holds, so listing them asks for nothing.
  const panelsUnderTheBoard =
    !panelsDrawn && snapshot ? (dashboardsOf(snapshot, browserStore()).find((one) => one.id === dashboardId)?.entries ?? []) : undefined;
  return { workspaceId, dashboardId, panelsDrawn, panelsUnderTheBoard, workspaces: reaching, snapshot, ask, go };
}
