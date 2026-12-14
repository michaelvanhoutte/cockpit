import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from '@tanstack/react-router';
import { paintedWorkspace } from '@cockpit/shared';

import { useSnapshot } from '../api/useSnapshot';
import { keepingTheOpenItem } from '../itemForm';
import { useWorkspaces } from '../api/useWorkspaces';
import { setDashboardsSheet, useDashboardsSheet } from '../phoneSheet';
import { NewDashboardQuestion } from './AddDashboard';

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
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  // This Workspace's is the copy already held; another's is read once, when its chip is pressed.
  const { data } = useSnapshot(shown);
  const workspace = workspaces.find((one) => one.id === shown);
  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(now) => {
          if (now) setShown(workspaceId);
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
              {workspaces.length > 1 && (
                <div className="-mx-1 flex shrink-0 gap-2 overflow-x-auto px-1 [scrollbar-width:none]" role="tablist" aria-label="Workspaces">
                  {workspaces.map((one) => (
                    <button
                      key={one.id}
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
                  ))}
                </div>
              )}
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
        onClose={() => {
          setNaming(false);
          setDashboardsSheet(false);
        }}
        returnFocusTo={null}
      />
    </>
  );
}
