import type { CommandPayload, SaveLayoutCommand } from '@cockpit/shared';
import { WorkspaceNotFoundError, DashboardNotFoundError } from './command-service.js';
import { editedRows, rowsAsDrawn, type LayoutEdit } from '../domain/layout-edit.js';
import { getDashboard, getWorkspace, layoutOfDashboard, listPanels, storedRowsOf } from './repo.js';
import type { AccountDb } from './client.js';

/**
 * A Layout change the store builds from the Layout as it stands where it is
 * applied ("MCP structure tools: a connected app can't add, rename or reorder a
 * Dashboard or its Sections", issue 2314), as `FilingOnTop` has its order built:
 * the `save_layout` envelope and the edit, with the rows left to the store.
 */
export interface LayoutEditToRun {
  name: 'save_layout';
  edit: LayoutEdit;
  payload: Omit<CommandPayload<'save_layout'>, 'rows' | 'layoutId' | 'carriesSections'> & { layoutId: string };
}

/** A relative place or a Section that matches nothing here, in the words it is told in. The change is refused and nothing is written. */
export class LayoutEditRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutEditRefusedError';
  }
}

/**
 * The `save_layout` a relative change comes to, built from the Dashboard's
 * Layout and Panels **as the transaction it is called in sees them**, so a tab's
 * own save landing between the caller's read and this apply is built on, not
 * overwritten. Throws `WorkspaceNotFoundError` / `DashboardNotFoundError` for a
 * place that is gone and `LayoutEditRefusedError` for one that matches nothing.
 */
export function layoutSaveFor(db: AccountDb, tenantId: string, change: LayoutEditToRun): SaveLayoutCommand {
  const { workspaceId, dashboardId } = change.payload;
  if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
  if (!getDashboard(db, tenantId, workspaceId, dashboardId)) throw new DashboardNotFoundError(dashboardId);
  const panels = listPanels(db, tenantId, dashboardId);
  const own = layoutOfDashboard(db, tenantId, dashboardId);
  const rows = rowsAsDrawn(own ? storedRowsOf(db, tenantId, own.id) : null, panels);
  const edited = editedRows(rows, change.edit, panels);
  if (!edited.ok) throw new LayoutEditRefusedError(edited.refusal);
  return { ...change.payload, layoutId: own?.id ?? change.payload.layoutId, carriesSections: true, rows: edited.rows };
}
