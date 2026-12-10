import { and, eq, isNull } from 'drizzle-orm';
import { panelIsAWhiteboard } from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { dashboards, panels } from './schema.js';
import { PanelHoldsSomethingElseError, PanelNotFoundError } from './command-service.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;

/**
 * The whiteboard Panel a card, box or free line belongs to ("Whiteboard Panels:
 * the whiteboard is a pane every Dashboard carries…", issue 1917), as every
 * whiteboard change asks after it: whether it is this Workspace's, and whether
 * it is live, a whiteboard, on a live Dashboard.
 */

/**
 * A change from a tab of the release before whiteboards were Panels, which
 * named a Dashboard's whiteboard: `place_card`, `draw_box` or `draw_line`
 * without a Panel, or the Dashboard's view or divider. A 400 saying so; nothing
 * is written, and the newer-version banner offers the reload.
 */
export class WhiteboardMovedError extends Error {
  constructor() {
    super('Cockpit was updated: whiteboards are Panels now. Reload to carry on.');
    this.name = 'WhiteboardMovedError';
  }
}

export interface WhiteboardPanel {
  id: string;
  name: string;
  kind: string;
  deletedAt: string | null;
  dashboardId: string;
  dashboardName: string;
  dashboardDeletedAt: string | null;
  /** How wide its cards are drawn, as stored: `wide`, or null for Standard ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302). */
  cardSize: string | null;
}

/** A Panel of this account with its Dashboard, deleted or not, of any kind; undefined where it holds none by that id. */
export function panelWithItsDashboard(db: Db, tenantId: string, panelId: string): (WhiteboardPanel & { workspaceId: string }) | undefined {
  return db
    .select({
      id: panels.id,
      name: panels.name,
      kind: panels.kind,
      deletedAt: panels.deletedAt,
      dashboardId: dashboards.id,
      dashboardName: dashboards.name,
      dashboardDeletedAt: dashboards.deletedAt,
      workspaceId: dashboards.workspaceId,
      cardSize: panels.cardSize,
    })
    .from(panels)
    .innerJoin(dashboards, eq(dashboards.id, panels.dashboardId))
    .where(and(eq(panels.tenantId, tenantId), eq(panels.id, panelId)))
    .get();
}

/** Whether a whiteboard's rows are drawn: its Panel live, a whiteboard, on a live Dashboard. */
export function isLiveWhiteboard(panel: Pick<WhiteboardPanel, 'kind' | 'deletedAt' | 'dashboardDeletedAt'> | undefined): boolean {
  return panel !== undefined && panel.deletedAt === null && panel.dashboardDeletedAt === null && panelIsAWhiteboard(panel);
}

/** Whether a Panel, deleted or not, is this Workspace's: what a resend is asked against, its Panel maybe having gone since. */
export function isTheWorkspaces(db: Db, tenantId: string, workspaceId: string, panelId: string): boolean {
  return panelWithItsDashboard(db, tenantId, panelId)?.workspaceId === workspaceId;
}

/** Whether a Panel is a live whiteboard of this Workspace. */
export function isALiveWhiteboardOf(db: Db, tenantId: string, workspaceId: string, panelId: string): boolean {
  const panel = panelWithItsDashboard(db, tenantId, panelId);
  return panel?.workspaceId === workspaceId && isLiveWhiteboard(panel);
}

/**
 * The live whiteboard Panel a `place_card`, `draw_box` or `draw_line` names, or
 * the refusal that ends it: none named is a tab of the release before (400,
 * `WhiteboardMovedError`); a Panel deleted, on a deleted Dashboard or of
 * another Workspace is a 404; one of another kind is a 400, since it is there
 * and simply holds something else.
 */
export function whiteboardTheChangeNames(db: Db, tenantId: string, workspaceId: string, panelId: string | undefined): WhiteboardPanel {
  if (panelId === undefined) throw new WhiteboardMovedError();
  const panel = panelWithItsDashboard(db, tenantId, panelId);
  if (!panel || panel.workspaceId !== workspaceId || panel.deletedAt !== null || panel.dashboardDeletedAt !== null) throw new PanelNotFoundError(panelId);
  if (!panelIsAWhiteboard(panel)) throw new PanelHoldsSomethingElseError(`${panel.name} is not a whiteboard, so nothing can be placed or drawn on it`);
  return panel;
}

/**
 * The live whiteboard Panels of a Workspace's live Dashboards, each read through
 * `panels_tenant_dashboard`: what the read's boxes, cards and free lines are
 * joined to, so a deleted Panel or Dashboard takes its board out of the read.
 */
export function liveWhiteboardsOf(tenantId: string, workspaceId: string) {
  return and(
    eq(dashboards.tenantId, tenantId),
    eq(dashboards.workspaceId, workspaceId),
    isNull(dashboards.deletedAt),
    eq(panels.tenantId, dashboards.tenantId),
    eq(panels.dashboardId, dashboards.id),
    isNull(panels.deletedAt),
    eq(panels.kind, 'whiteboard'),
  );
}
