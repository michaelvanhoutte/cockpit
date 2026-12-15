import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { useSnapshot } from '../api/useSnapshot';
import { phoneFocused, setPhoneFocus } from '../phoneFocus';
import { phoneDashboardOf, publishWorkspaceMenu, rememberPhoneDashboard } from '../phoneSheet';
import { clearDashboardFilter } from '../dashboardFilter';
import { browserStore } from '../lastVisited';
import { entriesIn, type PanelListing } from '../panelList';
import { useInboxCount } from './InboxPanel';
import { PhoneFind } from './PhoneFind';
import { PhoneNav, type PhonePlace } from './PhoneNav';
import { useWorkspaceActions } from './useWorkspaceActions';

/**
 * What a phone draws at the foot of every screen: the bottom bar, and Find as a
 * whole screen over everything above it ("Phone shell: the bottom bar, the
 * Dashboards sheet and Find", issue 2328). Drawn in place of the desk's
 * Workspace tabs, Capture button and Dashboard row, from the same held copy of
 * the Workspace they read.
 */
export function PhoneShell({
  workspaceId,
  dashboardId,
  onCapture,
  onAllItems,
  unsent,
  listing,
}: {
  /** The Workspace on screen, or on Capture the one it was opened from. */
  workspaceId: string | undefined;
  dashboardId: string | undefined;
  onCapture: boolean;
  onAllItems: boolean;
  unsent: number;
  /** What the open board publishes, whose jump brings a Panel's header to the top. */
  listing: PanelListing | null;
}) {
  const [finding, setFinding] = useState(false);
  // What the Dashboards sheet's Workspace menu does, and the windows it opens, which outlive the sheet.
  const actions = useWorkspaceActions(null);
  useEffect(() => {
    publishWorkspaceMenu({
      entriesFor: actions.entriesFor,
      makeWorkspace: () => actions.startMaking('workspace', null),
    });
  });
  useEffect(() => () => publishWorkspaceMenu(null), []);
  const navigate = useNavigate();
  const inboxCount = useInboxCount(workspaceId ?? '', { enabled: !!workspaceId });
  const { data } = useSnapshot(workspaceId ?? '', { enabled: !!workspaceId });
  useEffect(() => {
    if (workspaceId && dashboardId) rememberPhoneDashboard(workspaceId, dashboardId);
  }, [workspaceId, dashboardId]);
  // An open Panel belongs to its Dashboard: going to another screen or Dashboard shows the cards again when you come back.
  useEffect(() => {
    if (phoneFocused() && phoneFocused()?.dashboardId !== dashboardId) setPhoneFocus(null);
  }, [dashboardId]);

  /** The Panel Find was asked to go to, held until its Dashboard's board has drawn and published. */
  const going = useRef<{ dashboardId: string; panelId: string } | null>(null);
  /** Brings the wanted Panel's header to the top once its board is the one published; a filter that hides it is cleared first, as Go to panel does. */
  const settle = (published: PanelListing) => {
    const want = going.current;
    if (want === null || published.dashboardId !== want.dashboardId) return;
    const entry = entriesIn(published.rows).find((one) => one.panelId === want.panelId);
    if (entry?.hidden) {
      clearDashboardFilter(browserStore(), want.dashboardId);
      return;
    }
    going.current = null;
    if (entry) published.jumpTo(want.panelId);
  };
  useEffect(() => {
    if (listing) settle(listing);
  }, [listing]);
  // A Panel asked for but not yet reached is forgotten once the screen goes anywhere but its Dashboard.
  useEffect(() => {
    if (going.current && going.current.dashboardId !== dashboardId) going.current = null;
  }, [dashboardId]);
  const goToPanel = (to: { dashboardId: string; panelId: string }) => {
    if (!workspaceId) return;
    going.current = to;
    if (to.dashboardId === dashboardId && listing) settle(listing);
    else void navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId: to.dashboardId } });
  };

  const remembered = workspaceId ? phoneDashboardOf(workspaceId) : undefined;
  const on: PhonePlace = finding
    ? 'find'
    : onCapture
      ? 'capture'
      : dashboardId || onAllItems
        ? 'dashboard'
        : workspaceId
          ? 'inbox'
          : null;
  return (
    <>
      {finding && workspaceId && (
        <PhoneFind
          workspaceId={workspaceId}
          dashboardId={dashboardId}
          onClose={() => setFinding(false)}
          onGoToPanel={goToPanel}
        />
      )}
      <PhoneNav
        workspaceId={workspaceId}
        dashboardId={
          remembered && (!data || data.dashboards.some((one) => one.id === remembered)) ? remembered : data?.dashboards[0]?.id
        }
        sheetOpens={!!dashboardId}
        on={on}
        inboxCount={inboxCount}
        unsent={unsent}
        onLeaveFind={() => setFinding(false)}
        onFind={workspaceId ? () => setFinding((now) => !now) : null}
      />
      {actions.dialogs}
    </>
  );
}
