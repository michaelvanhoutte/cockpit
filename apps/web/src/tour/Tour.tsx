import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { ACCOUNT_WIDE, CORE_GUIDE, uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { useStanding } from '../offline';
import type { ConnectOutcome } from '../connections';
import {
  clearPendingSettle,
  guestRemembers,
  hasSavedPosition,
  pendingSettle,
  startsByItself,
  whatTheMarkerAsks,
  type TourTrip,
} from './theStart';

/**
 * The core tour's door ("Getting started: a new account on a computer is left to
 * read the written guide…", issue 2192): the ? button and its menu, the rule that
 * says whether the tour starts by itself, and the resend of a finish or skip the
 * server was not told of. The tour itself (`TourWindow.tsx`, its steps in
 * `whatTheTourAsks.ts`) is a chunk, fetched only when it is about to start, was
 * left half-walked in this tab, or is asked for from ?, so an account that never
 * sees it pays nothing for it. A phone is given the same guide in its own chunk
 * (`PhoneTourWindow.tsx`): one start rule, one settle, one place saved.
 */
const TourWindow = lazy(() => import('./TourWindow').then((module) => ({ default: module.TourWindow })));
/** The same guide for a phone ("Getting started on a phone…", issue 2193), a chunk of its own: the card and its steps differ, the rule does not. */
const PhoneTourWindow = lazy(() => import('./PhoneTourWindow').then((module) => ({ default: module.PhoneTourWindow })));

/** A chunk that cannot be fetched (a deploy took it away from a tab left open) leaves no tour, not a broken page. */
class WithoutTheTour extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    console.error('The tour could not be shown', error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function Tour({
  workspaceId,
  account,
  guest,
  phone,
  askedFor,
  openConnections,
  back = null,
  onBackTaken,
}: {
  workspaceId: string;
  account: string;
  /** The shared guest account, whose tours are remembered in this browser and never settled on the server. */
  guest: boolean;
  /** No room for the Inbox beside the Dashboards: the first run on a phone is drawn, not the tour. */
  phone?: boolean;
  /**
   * How many times the profile menu has asked for the guide to be offered again. A phone has no floating ? (it would sit over
   * the last row's actions), so its menu asks by raising this.
   */
  askedFor?: number;
  openConnections: () => void;
  /** How the first run's own trip out to a mail sign-in ended, where the browser has just come back from it (`PhoneTourWindow.tsx`). */
  back?: (TourTrip & { outcome: ConnectOutcome }) | null;
  onBackTaken?: () => void;
}) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const [menu, setMenu] = useState(false);
  /** Offered again from ?: the tour is fetched and starts at Welcome. */
  const [asked, setAsked] = useState(false);
  /** Each press of the menu entry is a tour of its own, so one pressed mid-way starts again. */
  const [presses, setPresses] = useState(0);
  /** A tour ended on this mounting: whatever the copy says meanwhile starts nothing. */
  const [endedHere, setEndedHere] = useState(false);
  const guides = data?.guides;

  const fetched =
    asked ||
    hasSavedPosition(sessionStorage, account, workspaceId) ||
    (!endedHere &&
      startsByItself({
        guides,
        guest,
        rememberedHere: guestRemembers(localStorage),
        settlePending: pendingSettle(localStorage, account) !== null,
      }));

  // A finish or skip the server has not been told of (it was made offline, or the send was lost) is sent once the app is
  // online and the copy holds no core row, and the marker goes once the copy has one. One attempt per mount and per
  // change of standing, never per render: a refused send is drawn back, which changes the copy again. A signed-in account
  // only; the guest settles nothing on the server.
  const offline = useStanding();
  const isOff = offline.found || offline.chosen;
  const attempted = useRef(false);
  // The copy shows the core row the moment a settle is sent, which says nothing yet of the server having it: after a send
  // from this mount, only its answer takes the marker away.
  const sendSettle = (how: 'finished' | 'skipped', issuedAt = new Date().toISOString()) => {
    attempted.current = true;
    send({ name: 'settle_guide', payload: { commandId: uuidv7(), issuedAt, workspaceId: ACCOUNT_WIDE, name: CORE_GUIDE, how } })
      .then(() => clearPendingSettle(localStorage, account))
      .catch(() => {});
  };
  useEffect(() => {
    attempted.current = false;
  }, [isOff]);
  useEffect(() => {
    if (guest) return;
    const pending = pendingSettle(localStorage, account);
    const asks = whatTheMarkerAsks({ guides, pending, offline: isOff });
    if (asks === 'clear') {
      if (!attempted.current) clearPendingSettle(localStorage, account);
    } else if (asks === 'send' && pending && !attempted.current) sendSettle(pending.how, pending.at);
    // send is the hook's stable callback; what moves this is the copy and the standing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guides, isOff, guest, account]);

  const ended = () => {
    setAsked(false);
    setEndedHere(true);
  };

  const ask = () => {
    setEndedHere(false);
    setAsked(true);
    setPresses((n) => n + 1);
    setMenu(false);
  };
  // A count already raised when this mounted (the page moved to another Workspace, which remounts this) was answered then.
  const answered = useRef(askedFor);
  useEffect(() => {
    if (!askedFor || askedFor === answered.current) return;
    answered.current = askedFor;
    ask();
    // ask only writes this component's own state; what moves this is the menu's count.
  }, [askedFor]);

  return (
    <>
      {!phone && (
        <button
          type="button"
          aria-label="Tours"
          onClick={() => setMenu((m) => !m)}
          className="pointer-events-auto fixed bottom-4 right-4 z-floating h-9 w-9 rounded-full bg-accent text-sm font-semibold text-white shadow-lg"
        >
          ?
        </button>
      )}
      {menu && !phone && (
        <div className="pointer-events-auto fixed bottom-16 right-4 z-floating min-w-56 rounded-md border border-shade/10 bg-surface p-1 text-sm text-ink shadow-lg">
          <button
            type="button"
            className="block w-full rounded px-3 py-2 text-left hover:bg-shade/5"
            onClick={ask}
          >
            Getting started · 2 min
          </button>
        </div>
      )}
      {fetched && (
        <WithoutTheTour>
          <Suspense fallback={null}>
            {phone ? (
              <PhoneTourWindow
                key={presses}
                workspaceId={workspaceId}
                account={account}
                guest={guest}
                back={back}
                onBackTaken={() => onBackTaken?.()}
                replay={asked}
                settle={sendSettle}
                onEnd={ended}
              />
            ) : (
              <TourWindow
                key={presses}
                workspaceId={workspaceId}
                account={account}
                guest={guest}
                openConnections={openConnections}
                replay={asked}
                settle={sendSettle}
                onEnd={ended}
              />
            )}
          </Suspense>
        </WithoutTheTour>
      )}
    </>
  );
}
