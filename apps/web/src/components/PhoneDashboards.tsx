import { useEffect, useLayoutEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from '@tanstack/react-router';
import { paintedWorkspace, type Workspace } from '@cockpit/shared';

import { useSnapshot } from '../api/useSnapshot';
import { keepingTheOpenItem } from '../itemForm';
import { useWorkspaces } from '../api/useWorkspaces';
import { setDashboardsSheet, useDashboardsSheet, useWorkspaceMenu } from '../phoneSheet';
import { NewDashboardQuestion } from './AddDashboard';
import { SurfaceMenu, SurfaceMenuButton, type MenuEntry } from './Menu';

/**
 * The phone header's name for the screen, and on a Dashboard the sheet it
 * opens ("Phone shell: the bottom bar, the Dashboards sheet and Find", issue
 * 2328): the Workspace's Dashboards with their Panel counts, a ✓ on the open
 * one, chips to switch Workspace and New Dashboard. Dashboard in the bottom
 * bar opens it too while you are on a Dashboard.
 */
export function PhoneTitle({
  workspaceId,
  dashboardId,
  title,
}: {
  workspaceId: string | undefined;
  dashboardId: string | undefined;
  /** What the screen is when it is not a Dashboard: Inbox, Capture, All items. */
  title: string | null;
}) {
  const { data } = useSnapshot(workspaceId ?? '', { enabled: !!workspaceId });
  const dashboard = dashboardId ? data?.dashboards.find((one) => one.id === dashboardId) : undefined;
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  const workspace = workspaces.find((one) => one.id === workspaceId);
  if (dashboard && workspaceId) {
    return (
      <>
        <button
          type="button"
          onClick={() => setDashboardsSheet(true)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 pb-1 text-left"
          aria-haspopup="dialog"
        >
          <span className="min-w-0 truncate text-lg font-semibold text-ink-strong">{dashboard.name}</span>
          <span aria-hidden="true" className="shrink-0 text-ink-faint">
            ▾
          </span>
          {workspaces.length > 1 && workspace && (
            <span className="ml-1 min-w-0 shrink-[4] truncate text-sm text-ink-faint">{workspace.name}</span>
          )}
        </button>
        <DashboardsSheet workspaceId={workspaceId} dashboardId={dashboard.id} />
      </>
    );
  }
  return (
    <span className="flex min-h-11 min-w-0 flex-1 items-center pb-1 text-lg font-semibold text-ink-strong">
      <span className="truncate">{title ?? workspace?.name ?? ''}</span>
    </span>
  );
}

function DashboardsSheet({ workspaceId, dashboardId }: { workspaceId: string; dashboardId: string }) {
  const open = useDashboardsSheet();
  /** The Workspace whose Dashboards are listed: this one until a chip says otherwise. */
  const [shown, setShown] = useState(workspaceId);
  const [naming, setNaming] = useState(false);
  // Each time the sheet opens, and when the Workspace on screen changes, it starts on this Workspace again.
  useLayoutEffect(() => {
    if (open) setShown(workspaceId);
  }, [open, workspaceId]);
  // The sheet leaves with its Dashboard (Back, a resize to a desk, a deleted Dashboard): the flag must not outlive it.
  useEffect(() => () => setDashboardsSheet(false), []);
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  // This Workspace's is the copy already held; another's is read once, when its chip is pressed.
  const { data } = useSnapshot(shown);
  const workspace = workspaces.find((one) => one.id === shown);
  const menu = useWorkspaceMenu();
  /** The desk tab's menu for a Workspace, each entry that opens a window closing the sheet first: the window is drawn by the shell, over the screen. */
  const entriesOf = (one: Workspace): MenuEntry[] =>
    (menu?.entriesFor(one) ?? []).map((entry) =>
      entry.keepsFocus
        ? entry
        : {
            ...entry,
            onSelect: (from: HTMLElement | null) => {
              setDashboardsSheet(false);
              entry.onSelect(from);
            },
          },
    );
  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(now) => {
          setDashboardsSheet(now);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-0 z-floating flex flex-col bg-surface"
            style={{ paddingTop: 'var(--edge-top)', paddingBottom: 'var(--edge-bottom)' }}
          >
            <div
              className="flex min-h-14 shrink-0 items-center border-b border-shade/10 px-2"
              style={{ paddingInline: 'calc(0.5rem + var(--edge-left)) calc(0.5rem + var(--edge-right))' }}
            >
              <Dialog.Close className="min-h-11 px-2 text-base text-ink-soft">Close</Dialog.Close>
              <Dialog.Title className="flex-1 pr-14 text-center text-base font-semibold text-ink-strong">Dashboards</Dialog.Title>
            </div>
            <div
              className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
              style={{ paddingInline: 'calc(1rem + var(--edge-left)) calc(1rem + var(--edge-right))' }}
            >
              <div className="-mx-1 flex shrink-0 items-center gap-2 overflow-x-auto px-1 [scrollbar-width:none]" role="tablist" aria-label="Workspaces">
                {workspaces.map((one) => {
                  const chip = (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={one.id === shown}
                      onClick={() => setShown(one.id)}
                      className={`flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-sm ${
                        one.id === shown ? 'border-accent bg-accent-tint font-medium text-accent-deep' : 'border-shade/15 text-ink-soft'
                      }`}
                    >
                      <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: paintedWorkspace(one).color }} />
                      {one.name}
                    </button>
                  );
                  // The one shown carries the Workspace menu, on a ⋯ and on a long press.
                  return one.id === shown && menu ? (
                    <SurfaceMenu key={one.id} label={`Actions for ${one.name}`} heading={one.name} entries={entriesOf(one)}>
                      <div className="flex shrink-0 items-center">
                        {chip}
                        <SurfaceMenuButton label={`Actions for ${one.name}`} className="-ml-1" />
                      </div>
                    </SurfaceMenu>
                  ) : (
                    <div key={one.id} className="flex shrink-0 items-center">
                      {chip}
                    </div>
                  );
                })}
                {menu && (
                  <button
                    type="button"
                    onClick={() => {
                      setDashboardsSheet(false);
                      menu.makeWorkspace();
                    }}
                    className="flex min-h-10 shrink-0 items-center rounded-full border border-dashed border-shade/20 px-3 text-sm font-medium text-accent-deep"
                  >
                    + New Workspace
                  </button>
                )}
              </div>
              <section className="flex shrink-0 flex-col gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">
                  Dashboards in {workspace?.name ?? ''}
                </h2>
                {(data?.dashboards ?? []).map((dashboard) => {
                  const count = (data?.panels ?? []).filter((panel) => panel.dashboardId === dashboard.id).length;
                  const here = dashboard.id === dashboardId && shown === workspaceId;
                  return (
                    <Link
                      key={dashboard.id}
                      to="/w/$workspaceId/d/$dashboardId"
                      params={{ workspaceId: shown, dashboardId: dashboard.id }}
                      search={keepingTheOpenItem}
                      onClick={() => setDashboardsSheet(false)}
                      aria-current={here ? 'page' : undefined}
                      className={`flex min-h-14 items-center gap-3 rounded-lg border px-4 ${
                        here ? 'border-accent bg-accent-tint' : 'border-shade/10 bg-card'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate text-base font-medium text-ink-strong">{dashboard.name}</span>
                      <span className="shrink-0 text-sm text-ink-faint">
                        {count} {count === 1 ? 'Panel' : 'Panels'}
                      </span>
                      {here && (
                        <span aria-label="Open" className="text-accent-deep">
                          ✓
                        </span>
                      )}
                    </Link>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setNaming(true)}
                  className="min-h-14 rounded-lg border border-dashed border-shade/20 text-base font-medium text-accent-deep"
                >
                  + New Dashboard
                </button>
              </section>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <NewDashboardQuestion
        workspaceId={shown}
        open={naming}
        onClose={() => setNaming(false)}
        onAdded={() => setDashboardsSheet(false)}
        returnFocusTo={null}
      />
    </>
  );
}
