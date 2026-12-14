import { Link } from '@tanstack/react-router';

import { captureStateFor } from '../captureState';
import { phoneFocused, setDashboardsSheet, setPhoneFocus } from '../phoneFocus';

// POC (phone): one bar at the foot of every screen - Capture, Inbox, Dashboard, Find - in the order work flows.
const lastDashboard = new Map<string, string>();
export function rememberPhoneDashboard(workspaceId: string, dashboardId: string) {
  lastDashboard.set(workspaceId, dashboardId);
}

type On = 'capture' | 'inbox' | 'dashboard' | 'find' | null;

const cell = 'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium';
const tone = (lit: boolean) => (lit ? 'text-accent' : 'text-ink-faint');

export function PhoneNav({
  workspaceId,
  on,
  inboxCount,
  unsent,
  onFind,
  onLeaveFind,
}: {
  workspaceId: string | undefined;
  on: On;
  inboxCount: number | null;
  unsent: number;
  onFind: (() => void) | null;
  /** Any other place in the bar was chosen: Find gives way to it. */
  onLeaveFind?: () => void;
}) {
  const dashboardId = workspaceId ? lastDashboard.get(workspaceId) : undefined;
  return (
    <nav
      aria-label="Phone"
      data-phone-nav=""
      onClickCapture={(event) => {
        if (!(event.target as HTMLElement).closest('[data-phone-find]')) onLeaveFind?.();
      }}
      className="flex shrink-0 border-t border-shade/10 bg-card"
      style={{ paddingBottom: 'var(--edge-bottom)', paddingInline: 'var(--edge-left) var(--edge-right)' }}
    >
      <Link to="/capture" state={captureStateFor(workspaceId)} className={`${cell} ${tone(on === 'capture')}`}>
        <span className="relative flex h-7 w-11 items-center justify-center rounded-full bg-accent text-lg leading-none text-on-accent">
          +
          {unsent > 0 && (
            <span className="absolute -top-1.5 -right-2 rounded-full bg-accent-deep px-1 text-[10px] tabular-nums">{unsent}</span>
          )}
        </span>
        Capture
      </Link>
      {workspaceId ? (
        <Link to="/w/$workspaceId/inbox" params={{ workspaceId }} className={`${cell} ${tone(on === 'inbox')}`}>
          <span className="relative text-xl leading-7" aria-hidden="true">
            ⌂
            {inboxCount !== null && inboxCount > 0 && (
              <span className="absolute -top-1 left-4 rounded-full bg-accent px-1.5 text-[10px] leading-4 tabular-nums text-on-accent">
                {inboxCount}
              </span>
            )}
          </span>
          Inbox
        </Link>
      ) : (
        <span className={`${cell} opacity-40`}>Inbox</span>
      )}
      {workspaceId ? (
        dashboardId ? (
          <Link
            to="/w/$workspaceId/d/$dashboardId"
            params={{ workspaceId, dashboardId }}
            onClick={(event) => {
              // Already on the Dashboard's list: Dashboard again opens the sheet that switches it.
              if (on === 'dashboard' && phoneFocused() === null) {
                event.preventDefault();
                setDashboardsSheet(true);
                return;
              }
              setPhoneFocus(null);
            }}
            className={`${cell} ${tone(on === 'dashboard')}`}
          >
            <span className="text-xl leading-7" aria-hidden="true">▦</span>
            Dashboard
          </Link>
        ) : (
          <Link to="/w/$workspaceId" params={{ workspaceId }} onClick={() => setPhoneFocus(null)} className={`${cell} ${tone(on === 'dashboard')}`}>
            <span className="text-xl leading-7" aria-hidden="true">▦</span>
            Dashboard
          </Link>
        )
      ) : (
        <span className={`${cell} opacity-40`}>Dashboard</span>
      )}
      <button
        type="button"
        data-phone-find=""
        disabled={!onFind}
        onClick={() => onFind?.()}
        className={`${cell} ${tone(on === 'find')} disabled:opacity-40`}
      >
        <span className="text-xl leading-7" aria-hidden="true">⌕</span>
        Find
      </button>
    </nav>
  );
}
