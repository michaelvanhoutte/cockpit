import { CORE_GUIDE, type GuideHow, type SettledGuide } from '@cockpit/shared';

/**
 * What the page asks of the tour before it is fetched ("Getting started: a new
 * account on a computer…", issue 2192): whether a copy of the account starts it,
 * whether this tab left one half-walked, and what the device remembers of a
 * finish or skip. Kept apart from the tour itself (`TourWindow.tsx`,
 * `whatTheTourAsks.ts`), which is a chunk fetched only when one of these says
 * so, so an account that never sees the tour pays nothing for it.
 */

/**
 * Whether the core tour starts by itself on a Workspace just opened ("Getting
 * started…", issue 2192).
 *
 * **Never on a copy that does not say**: one saved by a release before the
 * account carried its guides knows nothing either way, and reading that as
 * "settled nothing" would start a tour on an account that already had one. The
 * shared guest account settles nothing on the server, so it is asked what this
 * browser remembers.
 */
export function startsByItself(input: {
  guides: SettledGuide[] | undefined;
  guest: boolean;
  rememberedHere: boolean;
  /** This device holds a finish or skip the server has not been told of (`pendingSettle`): settled, as far as this device goes. */
  settlePending?: boolean;
}): boolean {
  if (input.guest) return !input.rememberedHere;
  if (!input.guides || input.settlePending) return false;
  return !input.guides.some((guide) => guide.name === CORE_GUIDE);
}

export const sessionKey = (account: string) => `cockpit-tour:${account}`;
const guestKey = 'cockpit-tour-guest';

/** The part of a browser's storage the tour uses, so a test brings its own. */
export type Memory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Whether this tab left a tour half-walked on this Workspace: only the Workspace is read, never the steps. */
export function hasSavedPosition(session: Memory, account: string, workspaceId: string): boolean {
  try {
    const raw = session.getItem(sessionKey(account));
    return raw !== null && (JSON.parse(raw) as { workspaceId?: string }).workspaceId === workspaceId;
  } catch {
    return false;
  }
}

/**
 * The trip out to Google's or Microsoft's sign-in that the first run on a phone started from its mail card, kept in the tab
 * while the browser is away. What brings the browser back reads it to tell this trip from one Settings started: this one
 * lands in the first run with Settings shut, that one in Settings.
 */
export interface TourTrip {
  connectorId: string;
  /** The answer the card gave the connector's one question, which says what to mark in the mailbox. */
  choice: string;
  at: number;
}

/** How a trip ended, as the page that came back from it tells the first run: the connector's code for a refusal, where it gave one. */
export type TourBack = TourTrip & { outcome: 'connected' | 'refused'; because?: { connectorId: string; code: string } };

const tripKey = 'cockpit-tour-trip';
/** A trip not come back from within this long is forgotten: a later connect from Settings is not the first run's. */
const TRIP_MAX_AGE_MS = 30 * 60_000;

export function startTourTrip(session: Memory, trip: TourTrip): void {
  try {
    session.setItem(tripKey, JSON.stringify(trip));
  } catch {
    // Not kept: the trip returns to Settings, which is where it came from before the first run took it over.
  }
}

/**
 * Drops a trip that was started and never come back from (Back on the sign-in page): called when Settings starts a connect of
 * its own and when the first run moves on or ends, so that connect's return opens Settings.
 */
export function forgetTourTrip(session: Memory): void {
  try {
    session.removeItem(tripKey);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** The trip this tab is back from, once: reading it takes it. */
export function takeTourTrip(session: Memory, now: number): TourTrip | null {
  try {
    const raw = session.getItem(tripKey);
    if (!raw) return null;
    session.removeItem(tripKey);
    const kept = JSON.parse(raw) as Partial<TourTrip>;
    return typeof kept.connectorId === 'string' && typeof kept.choice === 'string' && typeof kept.at === 'number' && now - kept.at <= TRIP_MAX_AGE_MS
      ? { connectorId: kept.connectorId, choice: kept.choice, at: kept.at }
      : null;
  } catch {
    return null;
  }
}

/** What the shared guest account remembers in this browser: whether the core tour was finished or skipped here. */
export function guestRemembers(local: Memory): boolean {
  try {
    return local.getItem(guestKey) !== null;
  } catch {
    return false;
  }
}

export function guestRemember(local: Memory, how: GuideHow): void {
  try {
    local.setItem(guestKey, how);
  } catch {
    // Not kept: the tour is offered again in this browser, which costs a tour.
  }
}

/**
 * What a signed-in account's finish or skip leaves on this device until the server has it, so a tour ended offline (changes
 * are refused there, and no write queue outlives the tab) does not come back on the next open. Kept before the settle is
 * sent; cleared once a snapshot carries the core row. The practice-note dismissals are not kept: one that failed offline is
 * not retried.
 */
export interface PendingSettle {
  how: Extract<GuideHow, 'finished' | 'skipped'>;
  at: string;
}

const settleKey = (account: string) => `cockpit-tour-settle:${account}`;

export function pendingSettle(local: Memory, account: string): PendingSettle | null {
  try {
    const raw = local.getItem(settleKey(account));
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<PendingSettle>;
    return (kept.how === 'finished' || kept.how === 'skipped') && typeof kept.at === 'string' ? { how: kept.how, at: kept.at } : null;
  } catch {
    return null;
  }
}

export function keepPendingSettle(local: Memory, account: string, pending: PendingSettle): void {
  try {
    local.setItem(settleKey(account), JSON.stringify(pending));
  } catch {
    // Not kept: an offline finish brings the tour back once, which costs a tour.
  }
}

export function clearPendingSettle(local: Memory, account: string): void {
  try {
    local.removeItem(settleKey(account));
  } catch {
    // Nothing kept, nothing to clear.
  }
}

/**
 * What a copy of the account asks of the held marker: `clear` where it carries the core row, `send` the marker's `how`
 * where it says nothing of core and the app is online, else nothing.
 */
export function whatTheMarkerAsks(input: {
  guides: SettledGuide[] | undefined;
  pending: PendingSettle | null;
  offline: boolean;
}): 'clear' | 'send' | null {
  if (!input.guides || !input.pending) return null;
  if (input.guides.some((guide) => guide.name === CORE_GUIDE)) return 'clear';
  return input.offline ? null : 'send';
}

