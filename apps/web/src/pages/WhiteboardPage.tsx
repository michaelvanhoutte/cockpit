import { Suspense, lazy, useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { panelIsAWhiteboard } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { whiteboardRoute } from '../router';
import { LoadFailure } from '../components/LoadFailure';
import { BoardColumn } from '../components/BoardColumn';
import { WhateverTheQuestionDoes } from '../components/WhateverTheQuestionDoes';
import { useRoomForTheInbox } from '../roomForTheInbox';

/** The board itself, with `@xyflow/react`: the whiteboard's chunk, fetched once a board is opened or drawn. */
const Whiteboard = lazy(() => import('../whiteboard/Whiteboard'));

/** The first-whiteboard card, fetched only at a desk: it is a hint, so it stays out of the first paint. */
const FirstWhiteboard = lazy(() => import('../components/FirstWhiteboard'));

const barLink = 'flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-sm text-ink hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-accent';

/**
 * A whiteboard Panel opened to draw ("Whiteboard Panels: the whiteboard is a
 * pane every Dashboard carries…", issue 1917): the board fills the Dashboard
 * below its bar, with *← Dashboard*, the Panel's name, the board's tools and
 * **Close** above it, and a column of the Dashboard's Panels of items and
 * Filters at its left that scrolls by itself. Scrolling the board pans it and
 * nothing else moves. On a phone the board is only looked at, with a back
 * arrow and no column.
 *
 * **Drawn from the Workspace's read the tab holds**: opening waits on nothing
 * and sends nothing. The read that finds the Panel gone, deleted in another
 * tab, takes the tab back to the Dashboard.
 */
export function WhiteboardPage() {
  const { workspaceId, dashboardId, panelId } = whiteboardRoute.useParams();
  const { data, isLoading, error, refetch } = useSnapshot(workspaceId);
  const navigate = useNavigate();
  const atADesk = useRoomForTheInbox();
  const [toolsIn, setToolsIn] = useState<HTMLElement | null>(null);
  const dashboard = data?.dashboards.find((one) => one.id === dashboardId);
  const panel = data?.panels.find((one) => one.id === panelId && one.dashboardId === dashboardId && panelIsAWhiteboard(one));
  const gone = data !== undefined && (!dashboard || !panel);

  useEffect(() => {
    if (!gone) return;
    void navigate(
      dashboard
        ? { to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId }, replace: true }
        : { to: '/w/$workspaceId', params: { workspaceId }, replace: true },
    );
  }, [gone, dashboard, navigate, workspaceId, dashboardId]);

  if (error && !data) return <LoadFailure error={error} onRetry={() => void refetch()} />;
  if (isLoading || !data || !dashboard || !panel) return <p className="text-ink-faint">Loading…</p>;

  const back = { to: '/w/$workspaceId/d/$dashboardId' as const, params: { workspaceId, dashboardId } };
  return (
    <div data-opened-whiteboard={panel.id} className="flex h-full min-h-[420px] min-w-0 flex-col gap-1">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-sm bg-surface px-2 py-1 shadow-panel">
        <Link {...back} aria-label={atADesk ? `Back to ${dashboard.name}` : 'Back'} className={barLink}>
          <span aria-hidden="true">←</span>
          {atADesk && <span className="max-w-48 truncate">{dashboard.name}</span>}
        </Link>
        {atADesk && (
          <span aria-hidden="true" className="text-sm text-ink-faint">
            /
          </span>
        )}
        <h2 className="mr-3 min-w-0 truncate text-sm font-semibold text-ink">{panel.name}</h2>
        {/* The board's tools, drawn here by the board (`BoardToolbar`'s `toolsIn`). */}
        <div ref={setToolsIn} className="flex min-w-0 items-center" />
        <span className="flex-1" />
        {atADesk && (
          <Link {...back} className="shrink-0 rounded-md border border-shade/20 px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-accent">
            Close
          </Link>
        )}
      </div>
      <div className="flex min-h-0 flex-1 gap-1">
        {atADesk && (
          <div className="flex w-[17rem] shrink-0 flex-col overflow-hidden rounded-sm bg-surface shadow-panel">
            <BoardColumn workspaceId={workspaceId} dashboard={dashboard} data={data} />
          </div>
        )}
        <div className="relative min-h-0 min-w-0 flex-1">
          {atADesk && (
            <Suspense fallback={null}>
              <FirstWhiteboard workspaceId={workspaceId} />
            </Suspense>
          )}
          <WhateverTheQuestionDoes fallback={<p className="text-sm text-ink-faint">The whiteboard could not be drawn. Reload to try again.</p>}>
            <Suspense fallback={<p className="text-sm text-ink-faint">Loading the whiteboard…</p>}>
              <Whiteboard
                // Keyed by the Panel, so each board's camera, tool and half-drawn box are its own.
                key={panel.id}
                workspaceId={workspaceId}
                dashboardId={dashboardId}
                panelId={panel.id}
                readOnly={!atADesk}
                toolsIn={atADesk ? toolsIn : null}
              />
            </Suspense>
          </WhateverTheQuestionDoes>
        </div>
      </div>
    </div>
  );
}
