import {
  NO_CONDITIONS,
  NO_DASHBOARD_FILTER,
  dayOf,
  itemIdsWithRun,
  orderedAsDrawn,
  panelGathers,
  panelHoldsRows,
  panelIsDueBoard,
  panelRows,
  type Dashboard,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import { setLaterShown, useLaterShown } from '../laterItems';
import { swatchInk, swatchTint } from '../panelColour';
import { NOTHING_CHOSEN_TO_SHOW, NOTHING_FILED_HERE, NOTHING_MATCHES_YET } from '../whatThingsAre';
import { DashboardSelection } from './DashboardSelection';
import { ItemList } from './ItemList';

/**
 * The column beside an opened whiteboard Panel ("Whiteboard Panels: the
 * whiteboard is a pane every Dashboard carries…", issue 1917): each Panel of
 * items and each Filter of the Dashboard, in the order its Layout draws them,
 * their rows to drag onto the board and to pick, which selects their cards.
 * Panels of text and other whiteboards are left out, having no rows to drag.
 * Drawn from the Workspace's read the tab already holds, so opening a board
 * waits on nothing.
 */
export function BoardColumn({ workspaceId, dashboard, data }: { workspaceId: string; dashboard: Dashboard; data: WorkspaceSnapshot }) {
  const onIt = data.panels.filter((panel) => panel.dashboardId === dashboard.id);
  const layout = data.layouts.find((one) => one.dashboardId === dashboard.id) ?? null;
  const panels = orderedAsDrawn(onIt, layout).filter(panelHoldsRows);
  const today = dayOf(new Date());
  // Each Panel's rows as the Dashboard draws them, its later Items shown only where it shows them there.
  const laterShownOn = useLaterShown();
  const contents = {
    items: data.items,
    filings: data.filings,
    panelsInWorkspace: data.panels,
    dashboards: data.dashboards,
    // The Dashboard filter narrows its Panels, not the rows a board is drawn from.
    filter: NO_DASHBOARD_FILTER,
    withAttachments: new Set<string>(),
    withRun: itemIdsWithRun(data.agentRuns),
    today,
    children: data.children ?? [],
  };
  return (
    <aside aria-label={`Panels on ${dashboard.name}`} className="flex min-h-0 flex-col">
      <p className="px-3 pt-2 pb-1.5 text-xs font-semibold tracking-[0.11em] text-ink-soft uppercase">Panels on {dashboard.name}</p>
      <div data-drag-scroll="panel" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-1.5 pb-2">
        {panels.length === 0 && <p className="px-2 py-3 text-sm text-ink-faint">No Panel of items on this Dashboard to drag rows from.</p>}
        {panels.map((panel) => {
          const filter = panelGathers(panel) ? (panel.filter ?? NO_CONDITIONS) : null;
          const colour = panel.colour ?? null;
          // A board by due date shows them all, as it does on the Dashboard.
          const laterHidden = !laterShownOn(panel.id) && !panelIsDueBoard(panel);
          const { rows, later } = panelRows(panel, { ...contents, hideLater: laterHidden });
          return (
            <section
              key={panel.id}
              aria-label={panel.name}
              data-panel-cell={panel.id}
              style={colour ? { borderColor: swatchInk(colour), borderStyle: 'solid', borderWidth: 2 } : undefined}
              className="flex shrink-0 flex-col rounded-sm border border-dotted border-shade/15"
            >
              <div className="flex items-baseline gap-2 px-3 pt-2.5 pb-1.5" style={colour ? { background: swatchTint(colour) } : undefined}>
                <h3
                  className="min-w-0 truncate text-xs font-semibold tracking-[0.11em] text-accent-deep uppercase"
                  style={colour ? { color: swatchInk(colour) } : undefined}
                >
                  {panel.name}
                </h3>
                {/* What the Panel sets aside on the Dashboard, and a way to show it, as its header there has. */}
                {later > 0 && laterHidden && (
                  <button type="button" onClick={() => setLaterShown(panel.id, true)} className="shrink-0 text-xs tabular-nums text-ink-faint hover:text-ink">
                    · {later} later
                  </button>
                )}
              </div>
              <div className="well m-1">
                <ItemList
                  workspaceId={workspaceId}
                  items={rows}
                  openDashboardId={dashboard.id}
                  panelId={panel.id}
                  gathered={filter !== null}
                  sorted
                  emptyMessage={filter ? (filter.sets.length === 0 ? NOTHING_CHOSEN_TO_SHOW : NOTHING_MATCHES_YET) : NOTHING_FILED_HERE}
                />
              </div>
            </section>
          );
        })}
      </div>
      <DashboardSelection workspaceId={workspaceId} dashboardId={dashboard.id} />
    </aside>
  );
}
