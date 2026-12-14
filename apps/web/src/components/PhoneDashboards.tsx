import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link, useRouter } from '@tanstack/react-router';
import { paintedWorkspace } from '@cockpit/shared';

import { useSnapshot } from '../api/useSnapshot';
import { useWorkspaces } from '../api/useWorkspaces';
import { setDashboardsSheet, setPhoneFocus, useDashboardsSheet } from '../phoneFocus';
import { NewDashboardQuestion } from './AddDashboard';

// POC (phone): the header names the screen you are on; on a Dashboard its name
// opens the sheet that switches Dashboard and Workspace (canvas "Switching
// Dashboard"), which Dashboard in the bottom bar also opens while you are on one.

export function PhoneTitle({
  workspaceId,
  dashboardId,
  title,
}: {
  workspaceId: string | undefined;
  dashboardId: string | undefined;
  /** What the screen is when it is not a Dashboard: Inbox, Capture. */
  title: string | null;
}) {
  const { data } = useSnapshot(workspaceId ?? '', { enabled: !!workspaceId });
  const dashboard = dashboardId ? data?.dashboards.find((one) => one.id === dashboardId) : undefined;
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  const workspace = workspaces.find((one) => one.id === workspaceId);
  const router = useRouter();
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
          <span aria-hidden="true" className="shrink-0 text-ink-faint">▾</span>
          {workspaces.length > 1 && workspace && (
            <span className="ml-1 min-w-0 shrink truncate text-sm text-ink-faint">{workspace.name}</span>
          )}
        </button>
        <PhoneDashboardsSheet workspaceId={workspaceId} dashboardId={dashboardId ?? null} />
      </>
    );
  }
  return (
    <span className="flex min-h-11 min-w-0 flex-1 items-center gap-1 pb-1 text-lg font-semibold text-ink-strong">
      {title === 'Capture' && (
        // The way out of Capture, left of its name, where every phone form keeps it.
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? router.history.back() : void router.navigate({ to: '/' }))}
          className="-ml-2 min-h-11 px-2 text-base font-normal text-ink-soft"
        >
          Cancel
        </button>
      )}
      {/* Capture's own button in the header already says what this screen is. */}
      {title !== 'Capture' && <span className="truncate">{title ?? workspace?.name ?? ''}</span>}
    </span>
  );
}

function PhoneDashboardsSheet({ workspaceId, dashboardId }: { workspaceId: string; dashboardId: string | null }) {
  const open = useDashboardsSheet();
  const [shown, setShown] = useState(workspaceId);
  const [naming, setNaming] = useState(false);
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  const { data } = useSnapshot(shown);
  const workspace = workspaces.find((one) => one.id === shown);
  const close = () => setDashboardsSheet(false);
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
          <Dialog.Content data-sheet="" aria-describedby={undefined} className="fixed inset-0 z-floating flex flex-col gap-4 bg-surface">
            <div data-sheet-actions="">
              <Dialog.Close className="px-2 py-1.5 text-base text-ink-soft">Close</Dialog.Close>
            </div>
            <Dialog.Title className="text-lg font-semibold text-ink-strong">Dashboards</Dialog.Title>
            {workspaces.length > 1 && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 [scrollbar-width:none]" role="tablist" aria-label="Workspaces">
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
            <section className="flex flex-col gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">Dashboards in {workspace?.name ?? ''}</h2>
              {(data?.dashboards ?? []).map((dashboard) => {
                const panels = (data?.panels ?? []).filter((panel) => panel.dashboardId === dashboard.id);
                const here = dashboard.id === dashboardId && shown === workspaceId;
                return (
                  <Link
                    key={dashboard.id}
                    to="/w/$workspaceId/d/$dashboardId"
                    params={{ workspaceId: shown, dashboardId: dashboard.id }}
                    onClick={() => {
                      setPhoneFocus(null);
                      close();
                    }}
                    className={`flex min-h-14 items-center gap-3 rounded-lg border px-4 ${
                      here ? 'border-accent bg-accent-tint' : 'border-shade/10 bg-card'
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate text-base font-medium text-ink-strong">{dashboard.name}</span>
                    <span className="shrink-0 text-sm text-ink-faint">
                      {panels.length} {panels.length === 1 ? 'Panel' : 'Panels'}
                    </span>
                    {here && <span className="text-accent-deep">✓</span>}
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
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <NewDashboardQuestion
        workspaceId={shown}
        open={naming}
        onClose={() => {
          setNaming(false);
          close();
        }}
        returnFocusTo={null}
      />
    </>
  );
}
