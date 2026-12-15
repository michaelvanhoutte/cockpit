import { Link } from '@tanstack/react-router';
import { useLayoutEffect, useRef } from 'react';

import { captureStateFor } from '../captureState';
import { openItemPage } from '../phoneItemPage';
import { phoneFocused, setPhoneFocus } from '../phoneFocus';
import { setDashboardsSheet } from '../phoneSheet';

/**
 * The bar at the foot of every phone screen: Capture, Inbox, Dashboard, Find,
 * in the order work flows ("Phone shell: the bottom bar, the Dashboards sheet
 * and Find", issue 2328). Fixed in place by the shell's own column, so it is
 * the same on every screen.
 */

export type PhonePlace = 'capture' | 'inbox' | 'dashboard' | 'find' | null;

const cell = 'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium';
const tone = (lit: boolean) => (lit ? 'text-accent' : 'text-ink-faint');

export function PhoneNav({
  workspaceId,
  dashboardId,
  on,
  sheetOpens,
  inboxCount,
  unsent,
  onFind,
  onLeaveFind,
}: {
  workspaceId: string | undefined;
  /** The Dashboard the bar's Dashboard button goes to; none while the Workspace has not been read. */
  dashboardId: string | undefined;
  on: PhonePlace;
  /** A Dashboard is on screen, so the sheet is drawn: All items has none, and Dashboard there just goes to a Dashboard. */
  sheetOpens: boolean;
  inboxCount: number | null;
  unsent: number;
  onFind: (() => void) | null;
  /** Any other place in the bar was chosen: Find gives way to it. */
  onLeaveFind: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  /** Whether an Item page was open when the press now being handled began. */
  const itemPageWasOpen = useRef(false);
  // The undo offer and the shortcut tip are drawn along the foot of the window, which is where this bar is:
  // publish its height so they lift above it rather than cover the middle of it.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--phone-bar-h', `calc(${el.offsetHeight}px - var(--edge-bottom))`);
    publish();
    // Turning the phone changes the edge the bar stands clear of, and with it the bar's height.
    const watching = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null;
    watching?.observe(el);
    return () => {
      watching?.disconnect();
      root.style.removeProperty('--phone-bar-h');
    };
  }, []);
  return (
    <nav
      ref={bar}
      aria-label="Phone"
      data-phone-nav=""
      onClickCapture={(event) => {
        // An Item page open over the screen is left by any press on the bar: asked first where it holds changes
        // not yet saved ("Discard N changes?"), and the press replayed once the answer is Discard (issue 2330).
        const page = openItemPage();
        itemPageWasOpen.current = page !== null;
        if (page) {
          if (page.changes > 0) {
            event.preventDefault();
            event.stopPropagation();
            const pressed = event.target as HTMLElement;
            page.ask(() => pressed.click());
            return;
          }
          // A link leaves the page by its own address, which carries no Item; the rest close it here.
          if (!(event.target as HTMLElement).closest('a')) page.close();
        }
        if (!(event.target as HTMLElement).closest('[data-phone-find]')) onLeaveFind();
      }}
      className="flex shrink-0 border-t border-shade/10 bg-card"
      style={{ paddingBottom: 'var(--edge-bottom)', paddingInline: 'var(--edge-left) var(--edge-right)' }}
    >
      <Link
        to="/capture"
        state={captureStateFor(workspaceId)}
        title="Capture (C)"
        data-shortcut-tip="capture"
        className={`${cell} ${tone(on === 'capture')}`}
      >
        <span className="relative flex h-7 w-11 items-center justify-center rounded-full bg-accent text-lg leading-none text-on-accent">
          +
          {/* Only while something has not landed, a refusal included: it needs you. */}
          {unsent > 0 && (
            <span
              title={`${unsent} not sent yet`}
              className="absolute -top-1.5 -right-2 rounded-full bg-accent-deep px-1 text-[10px] tabular-nums"
            >
              {unsent}
            </span>
          )}
        </span>
        Capture
      </Link>
      {workspaceId ? (
        <Link to="/w/$workspaceId/inbox" params={{ workspaceId }} search={{}} className={`${cell} ${tone(on === 'inbox')}`}>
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
        <Link
          to={dashboardId ? '/w/$workspaceId/d/$dashboardId' : '/w/$workspaceId'}
          params={dashboardId ? { workspaceId, dashboardId } : { workspaceId }}
          search={{}}
          onClick={(event) => {
            // On a Panel opened from the cards: Dashboard goes back to the cards; on the cards, it opens the sheet that switches the Dashboard.
            // Over an Item page it only leaves the page, which the capture handler above has just closed.
            if (on === 'dashboard' && sheetOpens && !itemPageWasOpen.current) {
              event.preventDefault();
              if (phoneFocused()) setPhoneFocus(null);
              else setDashboardsSheet(true);
            }
          }}
          className={`${cell} ${tone(on === 'dashboard')}`}
        >
          <span className="text-xl leading-7" aria-hidden="true">
            ▦
          </span>
          Dashboard
        </Link>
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
        <span className="text-xl leading-7" aria-hidden="true">
          ⌕
        </span>
        Find
      </button>
    </nav>
  );
}
