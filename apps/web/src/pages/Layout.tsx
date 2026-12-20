import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Link, Outlet, useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ADMIN, GUEST_USER_ID, paintedWorkspace, shellColours } from '@cockpit/shared';
import { useAllItemsOnScreen } from '../allItemsTab';
import { useAppearance } from '../appearance';
import { NotSignedIn, signOut } from '../api/client';
import { meQuery, snapshotQuery } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { useServerEvents } from '../api/useServerEvents';
// Out of the initial bundle - the same boundary `ManageConnections` draws
// around itself in WorkspaceTabs.tsx - the Panel list column; its published
// store (panelList.ts) stays in the bundle, since the board feeds it.
// The Item's form, fetched once the page has drawn rather than with it, so the initial bundle does not carry it.
const ItemForm = lazy(() => import('../components/ItemForm').then((loaded) => ({ default: loaded.ItemForm })));
const PanelList = lazy(() => import('../components/PanelList'));
// Out of the initial bundle too: Settings and Platform settings, and what they
// hold, are fetched when first opened, and each section when it is first shown
// (components/SettingsWindow.tsx).
const SettingsWindow = lazy(() => import('../components/SettingsWindow'));
const PlatformSettingsWindow = lazy(() => import('../components/PlatformSettingsWindow'));
// And the shortcut tip's toast and wording, fetched with the first tip.
const ShortcutTip = lazy(() => import('../components/ShortcutTip'));
// The Keyboard shortcuts window and its list, fetched when first opened.
const KeyboardShortcutsWindow = lazy(() => import('../components/KeyboardShortcutsWindow'));
// The saving sign shows only once a change has waited half a second, so it is
// fetched after the first paint; the queue and its leave-site guard stay in the bundle.
const SavingMark = lazy(() => import('../components/SavingMark'));
// The assistant's chat, fetched when it is first opened and never kept on the device.
// Not asked for while offline: a browser that failed to fetch a module once can refuse it until a reload.
const Assistant = lazy(() => (isOffline() ? import('../assistant/Unreachable') : import('../assistant/AssistantHere').catch(() => import('../assistant/Unreachable'))));
import { useKeepsScroll } from '../keepsScroll';
import { DASHBOARD_BESIDE_CHAT_PX, assistantWidth, readAssistantOpen, togglesTheAssistant, writeAssistantOpen } from '../assistant/open';
import { StageQuestionHost } from '../components/StageQuestionHost';
import { DashboardBar } from '../components/DashboardBar';
import { GoOnlineOffer, OfflineMark } from '../components/OfflineMark';
import { goOnline, workOffline } from '../opening';
import { useEndingTheSelection } from '../selection';
import { isOffline, useIsOffline } from '../offline';
import { InboxChip, InboxHeading, InboxPanel } from '../components/InboxPanel';
import { discardKeptCapture, peekKeptCapture } from '../keptCapture';
import { tabMemory } from '../updating';
import { CaptureWindow } from '../components/CaptureWindow';
import { LoadFailure } from '../components/LoadFailure';
import { MenuContent, menuItemClass, menuItemSplitClass, type MenuEntry } from '../components/Menu';
import { KEY_CAP } from '../components/keyCap';
import { creditLine } from '../credit';
import { WorkspaceTabs, stripTabClass } from '../components/WorkspaceTabs';
import { PhoneTitle } from '../components/PhoneDashboards';
import { PhoneShell } from '../components/PhoneShell';
import { AssistantTakes, OpensItemForms, useDockedItem } from '../itemForm';
import { Logo } from '../components/Logo';
import { opensCapture } from '../captureShortcut';
import { SHORTCUTS_KEY, opensTheShortcuts } from '../keyboardShortcuts';
import { useShortcutTip } from '../shortcutTip';
import { captureStateFor } from '../captureState';
import { CaptureOpenerContext, type CaptureOpening } from '../captureOpener';
import { browserStore, workspaceToCaptureFrom } from '../lastVisited';
import { clampInboxWidth, readInboxWidth, writeInboxWidth } from '../inboxWidth';
import { useMeasuredWidth, useScreenWidth } from '../panels/useScreenWidth';
import {
  isTypedInto,
  readInboxCollapsed,
  somethingIsOpenOverThePage,
  togglesTheInbox,
  writeInboxCollapsed,
} from '../inboxCollapsed';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { useLanding } from '../landOnItem';
import { usePanelListCollapsed, usePanelListing } from '../panelList';
import { useConnections } from '../connections';
import { ConnectionHistoryOpener, ReadingDigestOpener } from '../settingsOpener';
import type { ConnectOutcomeFor, SettingsKey } from '../components/SettingsWindow';
import { useScrollWhileDraggingAnItem } from '../dragScroll';
import { useOutbox, useSendingCaptures, useWaitingCaptures } from '../captureOutboxSender';
import { useKeepingRecordings, useKeptRecordings, useWaitingRecordings } from '../keptRecordings';
import { loadCaptureForms, loadCaptureNote, loadCapturePage } from '../captureForm';
import { DeleteQuestion } from '../components/DeleteQuestion';
import { DragKeyLabel } from '../components/DragKeyLabel';

/**
 * The id of the Inbox's heading, which names the column it is at the top of.
 * Fixed rather than generated, because the two are in different components and
 * only one of them can own a `useId`.
 */
const INBOX_HEADING = 'the-inbox';

/** What the profile control shows in place of a photograph nobody has set. */
function initialOf(name: string | undefined): string {
  return name?.trim().charAt(0).toUpperCase() || '?';
}

/** The question before a sign-out that deletes what waits on this device: captures not sent, recordings not transcribed. */
function whatSigningOutLoses(captures: number, recordings: number): string {
  const lost = [
    ...(captures > 0 ? [captures === 1 ? "1 capture hasn't been sent" : `${captures} captures haven't been sent`] : []),
    ...(recordings > 0
      ? [recordings === 1 ? "1 recording hasn't been transcribed" : `${recordings} recordings haven't been transcribed`]
      : []),
  ];
  if (lost.length === 0) return '';
  return lost.length === 1 ? `${lost[0]} and will be lost` : `${lost.join(', and ')}; all will be lost`;
}

/**
 * The app shell: workspace tabs on top (the workspace color identity from the
 * functional definition's container hierarchy), the active workspace below.
 *
 * **The Inbox is part of the shell, not part of a page** ("Show the Inbox
 * beside the dashboards instead of as a tab", issue 117). Inside a workspace,
 * and where there is room for it, it is a column down the left of every screen
 * - the dashboards and the Inbox's own alike - because it is the thing
 * everything else flows out of rather than one more view to switch to.
 * Capture is the one screen under the shell that is in no workspace, so it
 * has no column: there is no Inbox to show.
 */
/**
 * The shell, and the one thing that wraps it: every row drawn below here can
 * ask for an Item's form, which is a change of address (`itemForm.tsx`).
 */
export function Layout() {
  return (
    <OpensItemForms>
      <TheShell />
    </OpensItemForms>
  );
}

function TheShell() {
  useServerEvents();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data } = useWorkspaces();
  const params = useParams({ strict: false });
  /**
   * Whether the Capture page is the page you are on, which is the only thing
   * that may fill its tab.
   *
   * Asked of the address rather than of `params`: Capture is the one screen
   * under the shell that is in no workspace, so there is nothing in `params` to
   * read it off. The page and anything under it, rather than that one string,
   * so a child route added later does not empty the tab while its own page is
   * on screen.
   */
  const onCapture = useRouterState({
    select: (state) => {
      const { pathname } = state.location;
      return pathname === '/capture' || pathname.startsWith('/capture/');
    },
  });
  /** *All items* is the page on screen (`router.tsx`), which the bar marks in place of a dashboard. */
  const onAllItems = useAllItemsOnScreen() !== null;
  useScrollWhileDraggingAnItem();
  useEndingTheSelection();
  const roomForTheInbox = useRoomForTheInbox();
  const shortcutTip = useShortcutTip(roomForTheInbox);

  /**
   * Whether Capture is open as a window over the screen ("Capture over the
   * screen you are on, and open it with C", issue 536). Only at a desk, which
   * is where there is a screen to leave visible behind it - the room the Inbox
   * asks for is the same room; on a phone the tab and `C` go to the page.
   * Never on the page itself, which already is Capture.
   */
  const [capturing, setCapturing] = useState(false);
  // Shrinking to a phone shuts the window for good, rather than leaving it to
  // reopen when the screen widens again.
  useEffect(() => {
    if (!roomForTheInbox) setCapturing(false);
  }, [roomForTheInbox]);
  // An update's reload that came from the Capture window reopens it over this
  // same screen, and the note is put back by the Capture inside it
  // (keptCapture.ts). Where there is no room for a window nothing reopens it,
  // so the kept note is dropped rather than waiting for a later Capture.
  useEffect(() => {
    if (peekKeptCapture(tabMemory())?.shownAs !== 'window') return;
    if (roomForTheInbox) setCapturing(true);
    else discardKeptCapture(tabMemory());
    // Once, on this load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** The Panel a + on its header opened the window for; empty for the tab and `C`. */
  const [capturePanel, setCapturePanel] = useState<CaptureOpening | null>(null);
  const openCapture = () => {
    if (onCapture) return;
    setCapturePanel(null);
    if (roomForTheInbox) setCapturing(true);
    else
      void navigate({
        to: '/capture',
        state: captureStateFor(params.workspaceId),
      });
  };
  /** A Panel's + or **Add an item…**: Capture with that Panel in *File on* (issue 1105). */
  const openCaptureOn = useCallback(
    (panel: CaptureOpening) => {
      if (onCapture) return;
      if (roomForTheInbox) {
        setCapturePanel(panel);
        setCapturing(true);
      } else {
        void navigate({ to: '/capture', state: captureStateFor(panel.workspaceId, panel) });
      }
    },
    [onCapture, roomForTheInbox, navigate],
  );
  // Read at press time through a ref, so the one listener never goes stale
  // and is not taken off and put back on every render.
  const openCaptureNow = useRef(openCapture);
  openCaptureNow.current = openCapture;
  const hasWorkspaces = (data?.workspaces.length ?? 0) > 0;
  useEffect(() => {
    if (!hasWorkspaces) return;
    const onKey = (event: KeyboardEvent) => {
      if (!opensCapture(event)) return;
      event.preventDefault();
      openCaptureNow.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasWorkspaces]);

  /**
   * Whether the Inbox column is collapsed to a chip in the bar ("Collapse the
   * Inbox to its heading, and open it again with one press", issue 535).
   * Read once, like the width, and kept for this visit even where the browser
   * refuses the write. The width is untouched by it, so reopening is the width
   * it had.
   */
  const [inboxCollapsed, setInboxCollapsed] = useState(() => readInboxCollapsed(browserStore()));
  const collapseInbox = useCallback((collapsed: boolean) => {
    setInboxCollapsed(collapsed);
    writeInboxCollapsed(browserStore(), collapsed);
  }, []);
  const collapsedRef = useRef(inboxCollapsed);
  collapsedRef.current = inboxCollapsed;
  const inWorkspace = params.workspaceId !== undefined;
  // Find landing on an Item of the Inbox opens a collapsed one first (issue 828).
  const landingOnTheInbox = useLanding()?.place.kind === 'inbox';
  useEffect(() => {
    if (landingOnTheInbox && roomForTheInbox && inWorkspace && collapsedRef.current) collapseInbox(false);
  }, [landingOnTheInbox, roomForTheInbox, inWorkspace, collapseInbox]);
  useEffect(() => {
    if (!roomForTheInbox || !inWorkspace) return;
    const onKey = (event: KeyboardEvent) => {
      const toggles = togglesTheInbox(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          repeat: event.repeat,
          defaultPrevented: event.defaultPrevented,
          typing: isTypedInto(event.target),
        },
        somethingIsOpenOverThePage(),
      );
      if (toggles) collapseInbox(!collapsedRef.current);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [roomForTheInbox, inWorkspace, collapseInbox]);

  /**
   * The Panel list at the right of a Dashboard ("Show a Dashboard's Panels in a
   * collapsible column at its right, and jump to one", issue 803): drawn where
   * the Inbox has room and a Dashboard is open - *All items* has no Panels to
   * list. What it lists is what the open board publishes, held back until it is
   * this Dashboard's own so a switch never shows the one just left.
   */
  const showsPanelList = roomForTheInbox && params.dashboardId !== undefined && !onAllItems;
  const [panelListCollapsed, collapsePanelList] = usePanelListCollapsed(browserStore());
  const published = usePanelListing();
  const panelListing = published?.dashboardId === params.dashboardId ? published : null;

  /**
   * How wide the Inbox column is drawn - the chosen preference, and the drag
   * in progress where there is one ("Let the Inbox column be resized
   * horizontally", issue 331).
   *
   * **Read once, from a lazy initializer, rather than an effect.** An effect
   * would paint the automatic width first and jump to the stored one a frame
   * later, which is exactly the flash `roomForTheInbox` itself exists to
   * avoid for the column's presence.
   */
  const [inboxWidth, setInboxWidth] = useState<number | null>(() =>
    readInboxWidth(browserStore()),
  );
  /**
   * The drag's own live number, kept apart from `inboxWidth` so an
   * interrupted drag - the browser taking the gesture back, or Escape - has
   * nothing committed to undo: it just stops updating and `inboxWidth` was
   * never touched.
   */
  const [dragPreview, setDragPreview] = useState<number | null>(null);
  /**
   * `startWidth` and `startX` never change once a drag is picked up: `latest`
   * is always `startWidth` clamped by however far `clientX` has moved from
   * `startX`, recomputed from those two fixed points on every move rather
   * than carried forward from the previous one.
   *
   * **Tried carrying it forward first, and that was the bug** (found in
   * review): clamping an accumulating total is not invertible - overshoot the
   * ceiling and bring the pointer back to exactly where the drag began, and
   * the clamped total does not come back to exactly `startWidth` with it, so
   * a round trip that visibly changed nothing still committed a different
   * number. Recomputing from the two fixed points instead is what a plain
   * `Math.min`/`Math.max` already is everywhere else in this file: `clamp(x)`
   * for the same `x` is always the same answer, so retracing a drag exactly
   * retraces what it showed - at the cost of the handle staying wherever it
   * clamped to until the pointer has retraced the *whole* overshoot, not
   * just enough of it to be back in range. That half is not a bug being
   * accepted here so much as it is every other drag-to-resize in this app,
   * native `resize: both` included (`itemFormSize.ts`): a size a drag pushed
   * past its limit stays at the limit until the pointer earns its way back.
   */
  const resizingFrom = useRef<
    { startWidth: number; startX: number; latest: number; pointerId: number } | null
  >(null);
  const inboxColumnRef = useRef<HTMLElement>(null);
  /**
   * Who is signed in - and, when it comes back refused, that nobody is.
   *
   * **Nothing waits for it.** The open has already had the server answer (or
   * not) by the time this mounts (`opening.tsx`), and the screen below does not
   * hold on this read: a sign-in that has gone is refused by the Workspace list
   * that open waited on, and by this one behind the screen, where it ends here.
   */
  const { data: me, error: sessionFailure } = useQuery(meQuery);
  const signedOut = sessionFailure instanceof NotSignedIn;
  // The server refuses a guest too.
  const hasAssistant = me !== undefined && me.user.id !== GUEST_USER_ID;
  /** Whether the assistant's column is open ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a chat beside the Dashboard and get an answer about your Items", issue 2406), and whether a reload found it so. */
  const [assisting, setAssisting] = useState(() => ({ open: readAssistantOpen(browserStore()), justOpened: false }));
  const assist = useCallback((open: boolean) => {
    setAssisting({ open, justOpened: open });
    writeAssistantOpen(browserStore(), open);
  }, []);

  /**
   * How wide the row the column shares with the dashboard actually is - what
   * the cap in `inboxWidth.ts` is half of. Measured rather than derived, for
   * the reason `useMeasuredWidth`'s own doc comment gives: showing or hiding
   * the Inbox resizes the row without the window moving at all, and writing
   * the shell's own layout a second time in JavaScript is what this avoids.
   * The screen's width stands in until the row has been measured once. What the
   * assistant's column takes is off it, so beside the chat the columns are still
   * held to what is left for them and the Dashboard.
   */
  const [measureRow, rowWidth] = useMeasuredWidth();
  const screenWidth = useScreenWidth();
  const assistantTakes = assisting.open && hasAssistant && roomForTheInbox ? assistantWidth(screenWidth) : 0;
  /** An Item is docked open beside the chat, on a screen too small to hold the Inbox and Dashboard as well: they give way until it is closed. */
  const dockedItem = useDockedItem().openId;
  const dashboardGivesWay = assistantTakes > 0 && dockedItem !== null && screenWidth < DASHBOARD_BESIDE_CHAT_PX;
  const keepsPlace = useKeepsScroll(dashboardGivesWay);
  /**
   * Beside the chat and a docked Item, Go to Panel folds to its strip, whatever it was left as. It is
   * folded in memory only, so the remembered choice never changes and comes back when either closes;
   * a press on the strip opens it until then.
   */
  const besideBoth = assistantTakes > 0 && dockedItem !== null;
  const [panelListOpenedByHand, setPanelListOpenedByHand] = useState(false);
  useEffect(() => {
    if (!besideBoth) setPanelListOpenedByHand(false);
  }, [besideBoth]);
  const foldPanelListBesideBoth = useCallback((collapsed: boolean) => setPanelListOpenedByHand(!collapsed), []);
  const availableRowWidth = (rowWidth ?? screenWidth) - assistantTakes;
  /**
   * The same number, in a ref that is always this render's - read by the
   * drag's own `pointermove` handler below, which is declared once per drag
   * rather than once per render and would otherwise go stale exactly the way
   * a plain `useCallback` closing over `availableRowWidth` did (found in
   * review): a window resized while the pointer was still down left the
   * clamp comparing against the row's width from the moment the drag began.
   */
  const availableRowWidthRef = useRef(availableRowWidth);
  availableRowWidthRef.current = availableRowWidth;

  /** What picking the drag back up to nothing means, shared by every way out of one. */
  const clearInboxDrag = useCallback(() => {
    resizingFrom.current = null;
    setDragPreview(null);
  }, []);

  const takeInboxHandle = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // A second, distinct pointer landing on the handle while the first is
    // still down is not a second drag - `resizingFrom` has one owner, and
    // overwriting it here would leave the first pointer's moves and release
    // computed against this one's baseline instead of its own.
    if (resizingFrom.current) return;
    const column = inboxColumnRef.current;
    if (!column) return;
    event.preventDefault();
    const startWidth = column.getBoundingClientRect().width;
    resizingFrom.current = {
      startWidth,
      startX: event.clientX,
      latest: startWidth,
      pointerId: event.pointerId,
    };
    setDragPreview(startWidth);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Allowed to fail, as the panel resize's own capture is (PanelBoard.tsx):
      // the moves still arrive while the pointer is over the handle, which is
      // nearly all of the gesture.
    }
  }, []);

  /**
   * Let go: what is drawn is what is kept, verbatim.
   *
   * **Nothing is clamped here.** `onMove` below already brings every update
   * inside the floor and the row's current ceiling as it happens - clamping
   * again on release would be the same arithmetic a second time, and reading
   * the row's width to do it is exactly what went stale before (see
   * `availableRowWidthRef` above). A release with no `pointermove` in between
   * - a click, or a drag let go where it started - is the one case `onMove`
   * never touched `latest` at all, still equal to `startWidth`; that is not a
   * choice to pin a number, and must leave the automatic sizing exactly as
   * untouched as never having pressed the handle would have.
   */
  const commitInboxHandle = useCallback(() => {
    const held = resizingFrom.current;
    clearInboxDrag();
    if (!held || held.latest === held.startWidth) return;
    setInboxWidth(held.latest);
    writeInboxWidth(browserStore(), held.latest);
  }, [clearInboxDrag]);

  const resetInboxWidth = useCallback(() => {
    clearInboxDrag();
    setInboxWidth(null);
    writeInboxWidth(browserStore(), null);
  }, [clearInboxDrag]);

  /**
   * The gesture's other two ends, for the reason the panel resize's own are
   * (PanelBoard.tsx): once picked up, the moves and the release have to keep
   * arriving even where the pointer has left the handle - over the dashboard,
   * or off the window - and Escape abandons it the way it abandons the
   * innermost open thing everywhere else in the app.
   *
   * **Every handler here checks the event's own `pointerId` against the one
   * the drag was picked up with**, except Escape, which is a keyboard event
   * and has no pointer of its own (found in review): `resizingFrom`'s own
   * re-entrancy guard above only refuses a *second* `pointerdown` on the
   * handle, but nothing stopped a second pointer's `pointermove` or
   * `pointerup` firing here too - a second touch landing anywhere else on the
   * page while this drag was live would have been read as this drag's own
   * motion or release.
   *
   * Safe to gate the subscription on the boolean alone, unlike a first
   * version of this that gated the same way while `commitInboxHandle` still
   * closed over the row's measured width: every handler wired below is now
   * stable across a drag's whole lifetime, so which one is listening never
   * goes stale between the `pointerdown` that subscribes it and the
   * `pointerup` that fires it.
   */
  const draggingInbox = dragPreview !== null;
  useEffect(() => {
    if (!draggingInbox) return;
    const pointerId = resizingFrom.current?.pointerId;
    const ownsPointer = (event: PointerEvent) => event.pointerId === pointerId;
    const onMove = (event: PointerEvent) => {
      if (!ownsPointer(event)) return;
      const held = resizingFrom.current;
      if (!held) return;
      // From the two fixed points, not the previous move - see `resizingFrom`
      // above for why carrying `latest` forward instead was the bug.
      held.latest = clampInboxWidth(
        held.startWidth + (event.clientX - held.startX),
        availableRowWidthRef.current,
      );
      setDragPreview(held.latest);
    };
    const onUp = (event: PointerEvent) => {
      if (ownsPointer(event)) commitInboxHandle();
    };
    const onCancel = (event: PointerEvent) => {
      if (ownsPointer(event)) clearInboxDrag();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Claimed, so the same key does not also drop the selection.
      event.preventDefault();
      clearInboxDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [draggingInbox, commitInboxHandle, clearInboxDrag]);

  /**
   * What the column is drawn at: the drag's own number while one is running,
   * the stored preference otherwise - both brought inside the row's current
   * bounds, and neither is `null` (the automatic sizing) while the other
   * holds a number.
   */
  const resolvedInboxWidth = dragPreview ?? inboxWidth;
  const inboxColumnStyle: React.CSSProperties | undefined =
    resolvedInboxWidth === null
      ? undefined
      : { width: clampInboxWidth(resolvedInboxWidth, availableRowWidth) };
  /**
   * `min-w-70` (280px, the same floor `INBOX_WIDTH_FLOOR` names in
   * inboxWidth.ts) stays in both cases - `clampInboxWidth` already guarantees
   * it once a width is chosen, but it is the only thing enforcing it for the
   * automatic sizing, which never goes near that function at all. `max-w-105`
   * (420px, the automatic sizing's own fixed ceiling) drops once there is a
   * chosen width: `inboxColumnStyle` already carries a ceiling of its own by
   * then, and a manual choice past 420px must not be fought by a class still
   * capping it there.
   */
  const inboxColumnClassName = `min-w-70 shrink-0${resolvedInboxWidth === null ? ' w-1/5 max-w-105' : ''}`;

  /**
   * Whether a management window is open over the workspace, and the
   * control it was opened from - the workspace's "…", which has nothing to
   * return the focus to by itself.
   *
   * Over the workspace rather than at an address of its own
   * (`components/ManageWindow.tsx`): the shell has one state, which is being
   * inside a workspace, and a page reached without one made it degrade into a
   * header wearing none of the workspace's colour, control or selected tab.
   */
  const [managing, setManaging] = useState<'settings' | 'platform' | null>(null);
  /** The section Settings opens on, and how a trip out to Microsoft ended where that is what opened it. */
  const [settingsOn, setSettingsOn] = useState<SettingsKey>('connections');
  const [connectOutcome, setConnectOutcome] = useState<ConnectOutcomeFor | undefined>(undefined);
  /** The connection whose history Settings opens on, where the Inbox's ↻ named it as failed ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835). */
  const [settingsConnection, setSettingsConnection] = useState<{ workspaceId: string; sourceAccountId: string } | undefined>(undefined);
  /** The profile control, which the focus returns to when Settings closes. */
  const profileControl = useRef<HTMLButtonElement>(null);
  /** Open from outside too, since the Offline mark opens the same menu. */
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  /**
   * The Keyboard shortcuts window, and what had the keyboard when it opened -
   * which gets it back, the window having no trigger of its own to return it to
   * (issue 1408). Only at a desk: a phone has no keys.
   */
  const [shortcutsFrom, setShortcutsFrom] = useState<{ control: HTMLElement | null } | null>(null);
  useEffect(() => {
    if (!roomForTheInbox) {
      setShortcutsFrom(null);
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (!opensTheShortcuts(event)) return;
      event.preventDefault();
      setShortcutsFrom({ control: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [roomForTheInbox]);
  const offline = useIsOffline();
  const openSettings = useCallback((on: SettingsKey, outcome?: ConnectOutcomeFor) => {
    setSettingsOn(on);
    setConnectOutcome(outcome);
    setSettingsConnection(undefined);
    setManaging('settings');
  }, []);
  /** Settings › Connections on one connection's history, over the Inbox that named it ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835). */
  const openConnectionHistory = useCallback((workspaceId: string, sourceAccountId?: string) => {
    setSettingsOn('connections');
    setConnectOutcome(undefined);
    setSettingsConnection(sourceAccountId ? { workspaceId, sourceAccountId } : undefined);
    setManaging('settings');
  }, []);

  /** Settings › Reading digest, on the Workspace open: the header link of the digest's own Panel (issue 2447). */
  const openReadingDigest = useCallback(() => openSettings('digest'), [openSettings]);

  useEffect(() => {
    if (!hasAssistant) return;
    const onKey = (event: KeyboardEvent) => {
      const { key, ctrlKey, altKey, metaKey, shiftKey, repeat, defaultPrevented } = event;
      const press = { key, ctrlKey, altKey, metaKey, shiftKey, repeat, defaultPrevented, typing: isTypedInto(event.target) };
      if (!togglesTheAssistant(press, somethingIsOpenOverThePage())) return;
      event.preventDefault();
      assist(!assisting.open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasAssistant, assisting.open, assist]);

  /**
   * Coming back from Microsoft or Google after connecting reopens Settings on
   * Connections, for the workspace it was started from, saying how it went.
   * The redirect keeps its address (`/w/<workspace>?connections=...`,
   * `connections.ts`); this reads it once and clears it, so Back does not
   * open Settings again. A workspace
   * this person cannot see gets no window - the parameter is cleared either way.
   */
  const { outcome: backFromTheSource, because: refusedBecause, forget: forgetTheTrip } = useConnections();
  useEffect(() => {
    if (!backFromTheSource || !data) return;
    const workspaceId = params.workspaceId;
    if (workspaceId && data.workspaces.some((ws) => ws.id === workspaceId)) {
      openSettings('connections', {
        workspaceId,
        outcome: backFromTheSource,
        ...(refusedBecause ? { because: refusedBecause } : {}),
      });
    }
    forgetTheTrip();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backFromTheSource, data, params.workspaceId]);

  /**
   * The capture outbox is sent for as long as somebody is signed in, and its
   * entries are theirs: whoever signs in next sees and sends none of them
   * ("Keep a capture made offline, and send it once a connection gets
   * through", issue 610). Who that is comes from the saved read offline, which
   * is when it matters most.
   */
  useSendingCaptures(signedOut ? null : (me?.user.id ?? null));
  const outbox = useOutbox();
  const unsent = useWaitingCaptures().length;
  // A recording Write could not transcribe is theirs on the same terms ("Keep a
  // recording Write could not transcribe, with Retry", issue 1044).
  useKeepingRecordings(signedOut ? null : (me?.user.id ?? null));
  const keptRecordings = useKeptRecordings();
  const untranscribed = useWaitingRecordings().length;
  /** The question asked before signing out loses captures that have not been sent. */
  const [askingToSignOut, setAskingToSignOut] = useState(false);
  // Fetched once the shell has painted, so Capture opens on a form already here.
  useEffect(() => {
    loadCaptureNote().catch(() => {});
    loadCaptureForms().catch(() => {});
    loadCapturePage().catch(() => {});
  }, []);

  /**
   * The workspace you are in, failing to be read - said once here for the whole
   * window rather than by each thing reading it.
   *
   * **Three components read this same snapshot** - the Inbox column, the
   * dashboard and the list its dashboards are managed in - and each used to
   * render its own notice, so one failed read put the same words on screen two
   * or three times,
   * in whatever width the box holding them happened to be. It is one read
   * (architecture, "The read model: persisted snapshot, revalidate, push") and
   * so it is one notice, and a screen added later gets it without knowing.
   *
   * Costs no request: it is the same query key those three already subscribe
   * to, so this is another reader of a cache entry rather than another fetch.
   *
   * **Only where there is a read held behind it.** With nothing to draw, the
   * route itself could not resolve and the failure screen already has the page
   * (router.tsx, `defaultErrorComponent`); adding this would be the duplicate
   * all over again, one column to its left.
   */
  const workspace = useQuery({
    ...snapshotQuery(params.workspaceId ?? ''),
    enabled: Boolean(params.workspaceId),
  });
  const workspaceUnread = Boolean(workspace.error) && workspace.data !== undefined;
  /** The way into Settings › Reading digest from the digest's own Panel: none for the guest, who has no digest, nor where the Workspace has none (issue 2447). */
  const digestPanelId = workspace.data?.digestPanelId ?? null;
  const readingDigestLink = useMemo(
    () => (digestPanelId !== null && me !== undefined && me.user.id !== GUEST_USER_ID ? { panelId: digestPanelId, open: openReadingDigest } : null),
    [digestPanelId, me, openReadingDigest],
  );

  useEffect(() => {
    if (!signedOut) return;
    void navigate({ to: '/signin' });
  }, [signedOut, navigate]);

  const leave = useMutation({
    // What was shared into Cockpit and not yet claimed has no owner to keep it
    // for, so the explicit way out empties it whether or not captures wait.
    mutationFn: async () => {
      // Its code fetched now, and never in the way of signing out if that fails.
      await import('../shareClaim').then((claim) => claim.emptyHoldingArea()).catch(() => {});
      await signOut();
    },
    // `onSettled`, not `onSuccess`. Somebody who asked to sign out on a shared
    // machine has to end up signed out of *this browser* whether or not the
    // request reached the server - and if it did not, the sign-in it failed to
    // end expires on its own.
    //
    // Emptying the stored copy and what else the browser holds of the session
    // is not done here but on the logon page, which is the one screen with none
    // of this mounted to write it back out again; the reason is worth reading
    // there before moving it. The shares held on the device are the exception,
    // emptied above: nothing mounted writes them back.
    onSettled: () => navigate({ to: '/signin' }),
  });

  /**
   * **Signing out is the one thing that deletes a waiting capture, and never
   * without asking.** The logon page's own wipe leaves the outbox alone, so an
   * expired sign-in loses nothing; this is the explicit way out, and where
   * something has not been sent it says how much will go.
   */
  const signOutLosingWhatWaits = async () => {
    setAskingToSignOut(false);
    // Storage that cannot be written to still holds them, under this person,
    // unsent and unshown to anybody else.
    await outbox.discardAll().catch(() => {});
    await keptRecordings.discardAll().catch(() => {});
    leave.mutate();
  };
  /**
   * The tab you are on, brought into view.
   *
   * The strip scrolls within itself rather than widening the page, so with
   * enough workspaces the one you are on can be outside the visible part of
   * it - and a tab joined to the strip below leaves a notch behind when it
   * scrolls away, which reads as broken rather than as cut off.
   *
   * **A callback ref rather than an effect on the workspace id.** The id
   * settles from the address before the workspace list has arrived, so an
   * effect keyed on it runs while there are no tabs at all and finds a null
   * ref; the tabs then appear and nothing scrolls. This fires when the node
   * itself mounts, which is the moment there is something to scroll to. The
   * browser found that: the tab was cut off at the edge of the strip with
   * seven workspaces, and every unit test passed, because jsdom has no
   * `scrollIntoView` to call in the first place.
   *
   * **And again once the font has landed.** Inter is loaded rather than
   * assumed, so between first paint and the swap every tab is measured in the
   * fallback face and then gets wider. A scroll computed before that lands
   * short by exactly however much the strip grew - fifty-one pixels, with
   * seven workspaces, which left the tab clipped at the edge in precisely the
   * way this exists to prevent. The first call is what makes it right when the
   * font is already cached; the second is what makes it right the first time.
   *
   * Both are optional-called and the promise is guarded: this is a
   * real-viewport behaviour, covered end to end, and neither `scrollIntoView`
   * nor `document.fonts` exists in jsdom.
   */
  const bringIntoView = useCallback((tab: HTMLAnchorElement) => {
    // Still the tab you are on when the font finally lands. Without this the
    // second pass scrolls to whichever tab was current when it was registered:
    // switch workspace inside that window - a few hundred milliseconds, and
    // the held snapshot draws at once - and the strip jumps back to the tab
    // you just left. The cleanup runs when this stops being the current tab,
    // which is exactly when the pending pass should stop meaning anything.
    let current = true;
    const bring = () => {
      if (current) tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    };
    bring();
    void document.fonts?.ready.then(bring).catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  const active = data?.workspaces.find((w) => w.id === params.workspaceId);
  /**
   * The workspace you are in, painted. The page and the top bar are the same
   * neutrals in every workspace; what follows the workspace is the 3px line
   * along the top edge, the accent (the tab you are on, buttons, focus rings,
   * type labels - set below as the custom properties the utilities read) and
   * the logo's dot.
   *
   * The shell carries them rather than `:root`, unlike the prototype: this
   * element covers the viewport, so painting it is enough, and a page that
   * writes to `document.documentElement` has to remember to clean up after
   * itself when there is no workspace to be in at all.
   *
   * With none - the moment before the list has arrived, and the capture screen,
   * which is in no workspace on purpose - it falls back to the default theme
   * rather than to nothing, so the app is never unpainted.
   */
  const appearance = useAppearance();
  const theme = shellColours(paintedWorkspace(active), appearance);

  return (
    <CaptureOpenerContext.Provider value={openCaptureOn}>
    <ConnectionHistoryOpener.Provider value={openConnectionHistory}>
    <ReadingDigestOpener.Provider value={readingDigestLink}>
    <div
      className="flex h-dvh flex-col"
      // A click anywhere in the shell, asked whether it landed on a control
      // that has a key (`shortcutTip.tsx`); capture phase, so a control that
      // unmounts on the press is still there to be asked.
      onClickCapture={shortcutTip.clicked}
      // `--ground` and `--tint` beside the fill, because two things drawn far
      // below here are mixed from them rather than given them: the wells sunk
      // into the sheet (styles.css) and the lit tint a dot wears on the chrome.
      style={
        {
          backgroundColor: theme.ground,
          // The docked item's form's width, which `ItemForm.tsx` sets while
          // it is docked, so the form sits beside the shell rather than over
          // it ("Let the item's form dock to the side of the screen instead
          // of opening as a dialog", issue 481).
          paddingRight: 'var(--docked-form-w, 0px)',
          '--ground': theme.ground,
          '--tint': theme.tint,
          // The accent follows the workspace, for everything below. Menus and
          // dialogs are portalled to the body, outside this element, so they
          // keep the default theme's accent. All of it, the page included, is
          // computed for the appearance (`shellColours`, shared). The deep shade is where the tint is text; the soft
          // and the wash are mixed from the tint, so there is nothing more to
          // design per theme. The ink on a fill of the tint is the theme's
          // `onAccent`; under the pointer that fill goes darker where the ink
          // is white, and lighter where it is dark.
          '--color-accent': theme.accent,
          '--color-accent-deep': theme.accentDeep,
          '--color-on-accent': theme.onAccent,
          '--color-accent-hover': theme.accentHover,
          '--color-accent-soft': theme.accentSoft,
          '--color-accent-tint': theme.accentTint,
        } as React.CSSProperties
      }
    >
      {/* The strip the phone's own status bar sits over, painted the chrome's
          own colour so the chrome reaches the physical top edge rather than
          stopping at a letterbox (styles.css, `--edge-top`).

          Nothing is drawn in it, and it is outside the header rather than
          padding inside it, because the workspace's 3px tint stripe is the
          header's top border: padding would leave the stripe at the very top
          of the screen, three pixels of identity under forty-odd pixels of
          status bar. This way the stripe starts where the status bar ends. */}
      <div data-shell-header="" className="shrink-0 bg-card" style={{ height: 'var(--edge-top)' }} />
      {/* One white row, with a hairline under it.

          The side insets are here rather than on the row inside, which has the
          bar's own `px-3`: on a phone held sideways the notch eats one end of
          the strip, and the workspace tabs are what would go under it. */}
      <header
        data-shell-header=""
        className="border-b border-shade/10 bg-card"
        style={{
          borderTopColor: theme.tint,
          borderTopWidth: 3,
          borderTopStyle: 'solid',
          paddingInline: 'var(--edge-left) var(--edge-right)',
        }}
      >
        {/* Full width, not a centred column: the brand and the workspaces sit
            against the left edge and the menu against the right, so the header
            is a bar across the screen rather than a strip down the middle.

            `items-end` rather than `items-center`, because the Dashboard tabs
            stand on the row's bottom edge, with the accent's line under the
            one you are on.

            **The gap itself gives way below `sm`, same as the wordmark.**
            Crowded with enough workspaces, a phone had nothing to spare once
            the header's own menu split in two - the strip's own trailing
            button already gives way at this width for the same reason (found
            in review, `workspace-management.test.ts`, "the tab strip stays
            inside the screen however many workspaces there are"). */}
        <div className="flex w-full items-end gap-2 px-3 pt-2 sm:gap-4">
          {/* **Gone on a phone**, where it is the only thing in the bar that
              does nothing. The header holds four things now - the name, the
              workspaces, Capture… and the menu ("Capture something before you
              know which workspace it belongs to", issue 165) - and at 375px
              that left the strip showing one whole tab and a letter of the
              next. The workspaces are what the bar is for, so the wordmark is
              what gives way; the logon page still says whose app this is. */}
          <span className="hidden shrink-0 items-center gap-2 pb-2 text-lg font-semibold tracking-tight text-ink-strong sm:flex">
            <Logo tint={theme.tint} />
            Cockpit
          </span>

          {/* First in the strip, ahead of every workspace, and ruled off from
              them: what it captures belongs to no workspace, so it is not one
              more of them and cannot sit among them ("Capture something before
              you know which workspace it belongs to", issue 165; "Cockpit Shell
              Explorations", artboard 2c).

              **Only outside a Workspace.** Inside one, Capture is the button
              above the Inbox at a desk, and the first of the phone's second row:
              Capture, then the Inbox, then the Panels.

              Outside the Workspaces navigation rather than inside it, for the
              same reason: it is not a workspace, and the strip beside it scrolls
              within itself, which would carry Capture off the screen.

              **Over the screen you are on at a desk, and a screen of its own on
              a phone** ("Capture over the screen you are on, and open it with
              C", issue 536): the window is components/CaptureWindow.tsx and the
              page is pages/CapturePage.tsx. `C` does the same from the
              keyboard, and the tooltip says so.

              **Wherever there is a workspace to have been captured from.** With
              no workspaces at all there is nowhere to capture from, and the
              address answers that by sending you to the page that makes one
              (router.tsx).

              **The same box a workspace tab has**, which is why both take it
              from `stripTabClass`. The header is an `items-end` row, so its
              height is whatever its tallest child is: six pixels of extra
              padding here pushed the whole page down by six.

              **Filled only while you are on it**, which is every other tab's
              rule. What says it is not a workspace is the rule beside it and
              the dot it does not have. */}
          {roomForTheInbox && (data?.workspaces.length ?? 0) > 0 && !params.workspaceId && (
            <>
              <Link
                to="/capture"
                // Which workspace it was pressed in, for the page a phone gets
                // (pages/CapturePage.tsx). At a desk it is the window's own.
                state={captureStateFor(params.workspaceId)}
                title="Capture (C)"
                data-shortcut-tip="capture"
                onClick={(event) => {
                  // A plain press opens the window; a modified one
                  // (a new tab, a new window) keeps the link.
                  if (
                    onCapture ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey ||
                    event.button !== 0
                  ) {
                    return;
                  }
                  event.preventDefault();
                  setCapturing(true);
                }}
                className={`${stripTabClass(onCapture)} self-end px-3 sm:px-4`}
              >
                Capture
                {/* Only while something has not landed, a refused one
                    included: it needs you. */}
                {unsent > 0 && (
                  <span
                    title={`${unsent} not sent yet`}
                    className="ml-1.5 rounded-full bg-shade/10 px-1.5 text-xs tabular-nums"
                  >
                    {unsent}
                  </span>
                )}
              </Link>
              <span
                aria-hidden="true"
                className="mx-1 mb-3 h-5 w-px shrink-0 self-end bg-shade/15 sm:mx-2"
              />
            </>
          )}
          {/* Scrolls within itself rather than widening the page. Until
              workspaces could be made, three of them fit any screen and this
              was a plain row; the fourth one pushed a 480px phone to 571px and
              took the whole page sideways with it.

              The scrollbar itself is hidden, the way a tab strip's is
              everywhere: drag, trackpad and keyboard focus all still move it,
              and the full list is in the window the menu opens, so the
              bar would cost a permanent grey slab under the tabs to say
              something the tabs already show by being cut off. */}
          {/* Named, because it is not the only bar of links in this header: the
              dashboards of the workspace you are in sit under it, and two
              unnamed navigations are two identical landmarks to choose between.
              The name is what says which is which, and it is what the walks
              reach for when they ask what order the workspaces are in. */}
          {/* The tabs and everything that can be done to one are the strip's
              own (components/WorkspaceTabs.tsx), *New Workspace…* and *Add
              Dashboard…* among them. The shell keeps what is about the shell:
              which workspace is open and what it is painted in. */}
          {roomForTheInbox ? (
            <WorkspaceTabs bringIntoView={bringIntoView} />
          ) : (
            // A phone's header names the screen; the bottom bar and the
            // Dashboards sheet are how you move (components/PhoneShell.tsx).
            <PhoneTitle
              workspaceId={params.workspaceId}
              dashboardId={params.dashboardId}
              title={onCapture ? 'Capture' : onAllItems ? 'All items' : params.dashboardId ? null : params.workspaceId ? 'Inbox' : null}
            />
          )}

          {/* At a desk the Dashboard tabs share the header's one row, and Add
              Panel ends it. On a phone they are the second row below. Outside a
              Workspace there are none, and an empty space keeps the profile at
              the right. */}
          {roomForTheInbox && params.workspaceId ? (
            <>
              <span aria-hidden="true" className="mx-1 mb-3 h-5 w-px shrink-0 self-end bg-shade/15" />
              <DashboardBar
                workspaceId={params.workspaceId}
                openDashboardId={params.dashboardId ?? null}
                allItemsOpen={onAllItems}
              />
            </>
          ) : roomForTheInbox ? (
            <div className="min-w-0 flex-1" />
          ) : null}

          <div className="flex shrink-0 items-end">
            <Suspense fallback={null}>
              <SavingMark />
            </Suspense>
            <OfflineMark
              savedAt={workspace.data ? workspace.dataUpdatedAt : undefined}
              onPress={() => setProfileMenuOpen(true)}
            />
            {hasAssistant && (
              <button
                type="button"
                title="Assistant (A)"
                aria-label="Assistant"
                aria-pressed={assisting.open}
                onClick={() => assist(!assisting.open)}
                className="mb-2 ml-2 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-base text-accent-deep hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-accent aria-pressed:bg-accent-tint"
              >
                ✦
              </button>
            )}
            {/* Who you are, and the way out - a circle carrying your initial
                rather than the three dots every other menu opens with, so the
                two controls read as different jobs rather than as one menu cut
                in half. */}
            <DropdownMenu.Root open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
              <DropdownMenu.Trigger
                aria-label="Profile"
                // A permanent circle of tint rather than the ghost icon every
                // other trigger wears (`menuButtonClassName`, Menu.tsx): this is
                // an avatar carrying who you are, not a hint that something is
                // pressable, so it keeps a fill at rest, and takes the accent
                // under the pointer. Level with Add Panel rather than sitting
                // on the header's bottom edge.
                className="mb-2 ml-2 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-tint text-sm font-medium text-accent-deep hover:bg-accent hover:text-on-accent focus-visible:outline-2 focus-visible:outline-accent data-[state=open]:bg-accent data-[state=open]:text-on-accent"
                ref={profileControl}
              >
                {initialOf(me?.user.name)}
              </DropdownMenu.Trigger>
              <MenuContent>
                <DropdownMenu.Label className="px-2 py-1 text-xs text-ink-faint">
                  {me ? `Signed in as ${me.user.name}` : 'Signed in'}
                </DropdownMenu.Label>
                {/* On a phone it opens on Appearance, and holds Connections beside it: the rest is for a desk (the room the Inbox column asks for). */}
                <DropdownMenu.Item onSelect={() => openSettings(roomForTheInbox ? 'connections' : 'appearance')} className={menuItemClass}>
                  Settings…
                </DropdownMenu.Item>
                {/* An admin only, which is a courtesy: the server is what refuses everybody else (auth/admin.ts). */}
                {roomForTheInbox && me?.user.role === ADMIN && (
                  <DropdownMenu.Item onSelect={() => setManaging('platform')} className={menuItemClass}>
                    Platform settings…
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  onSelect={() => void (offline ? goOnline(queryClient) : workOffline(queryClient))}
                  className={menuItemClass}
                >
                  {offline ? 'Go online' : 'Work offline'}
                </DropdownMenu.Item>
                {/* The way to the list of keys for a mouse, at a desk only: a phone has none. */}
                {roomForTheInbox && (
                  <DropdownMenu.Item
                    onSelect={() => setShortcutsFrom({ control: profileControl.current })}
                    className={menuItemSplitClass}
                  >
                    <span>Keyboard shortcuts</span>
                    <kbd className={KEY_CAP}>{SHORTCUTS_KEY}</kbd>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  onSelect={() => (unsent + untranscribed > 0 ? setAskingToSignOut(true) : leave.mutate())}
                  className={menuItemClass}
                >
                  Sign out
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-shade/10" />
                <DropdownMenu.Item asChild className={`${menuItemClass} text-ink-faint`}>
                  <a href="https://www.conselit.be" target="_blank" rel="noopener">
                    {/* Its own element, so the smaller size cannot lose to the entry's `text-sm`. */}
                    <span className="text-xs">{creditLine()}</span>
                  </a>
                </DropdownMenu.Item>
              </MenuContent>
            </DropdownMenu.Root>
          </div>
        </div>
      </header>
      {/* **A phone's second row**, under the header and only on a Dashboard or
          All items: the open one's own menu and filter, and Add Panel. Which
          Dashboard is open is the header's, and moving between them the
          Dashboards sheet's. At a desk the Dashboards are in the header's own
          row, and there is no band. */}
      {!roomForTheInbox && params.workspaceId && (params.dashboardId || onAllItems) && (
        <div
          className="flex min-h-11 w-full items-end border-b border-shade/10 bg-card"
          data-band=""
          // Inset the same way the header above it is, so the first tab does not
          // go under a sideways phone's notch.
          style={{ paddingInline: 'calc(var(--edge-left) + 0.5rem) calc(var(--edge-right) + 0.75rem)' }}
        >
          <DashboardBar
            workspaceId={params.workspaceId}
            openDashboardId={params.dashboardId ?? null}
            allItemsOpen={onAllItems}
          />
        </div>
      )}
      {/* Left-aligned and full width, matching the header: pages get the whole
          screen instead of a centred column with empty gutters either side.

          Two columns where there is room for two ("Show the Inbox beside the
          dashboards instead of as a tab", issue 117). Each scrolls on its own,
          which is the point of the split: a long Inbox never pushes the
          dashboard off the screen, and a tall dashboard never scrolls the
          Inbox away. */}
      {/* Above the columns and across both, because it is about the workspace
          they are both showing rather than about either of them. */}
      {workspaceUnread && (
        // The seam's own width, plus whatever the screen's sides take. Said
        // here rather than inherited, because this sits above `main` and so is
        // outside the one place the columns get it from - and written as
        // Tailwind's own step, so it cannot drift from the `p-1` below it.
        <div
          className="pt-1"
          style={{
            paddingInline:
              'calc(var(--spacing) + var(--edge-left)) calc(var(--spacing) + var(--edge-right))',
          }}
        >
          <LoadFailure error={workspace.error} onRetry={() => void workspace.refetch()} />
        </div>
      )}
      {/* One sheet, in the page's ground: the Inbox's column and the Panels,
          which are cards on it. Four pixels of padding between them.

          The side insets widen that seam rather than replacing it, and they are
          said once here for both columns so neither is asked whether it is the
          one against the edge - which changes with the width, since below 768px
          there is only one. The sheet itself still runs to the screen's edge. */}
      <main
        ref={measureRow}
        onScrollCapture={keepsPlace}
        // Where the chat and an Item take the screen, the Inbox, the Dashboard and its Panel list give way: hidden, not removed, so they keep what they hold.
        className={`flex w-full min-h-0 flex-1 gap-1 p-1${dashboardGivesWay ? ' [&>:not([data-assistant])]:hidden' : ''}`}
        style={{
          paddingInline:
            'calc(var(--spacing) + var(--edge-left)) calc(var(--spacing) + var(--edge-right))',
        }}
      >
        {/* Folded, the Inbox keeps its place as a narrow strip: Capture on top,
            then the Inbox's name and count, so neither moves when it folds. */}
        {params.workspaceId && roomForTheInbox && inboxCollapsed && (
          <div className="well-inbox flex w-10 shrink-0 flex-col items-center gap-2 pt-3 pb-[var(--edge-bottom)]">
            <button
              type="button"
              title="Capture (C)"
              aria-label="Capture"
              data-shortcut-tip="capture"
              onClick={() => setCapturing(true)}
              className="relative flex size-8 items-center justify-center rounded-lg bg-accent text-lg leading-none text-on-accent hover:bg-accent-hover"
            >
              +
              {unsent > 0 && (
                <span
                  title={`${unsent} not sent yet`}
                  className="absolute -top-1.5 -right-1.5 rounded-full bg-accent-deep px-1 text-[10px] tabular-nums text-on-accent"
                >
                  {unsent}
                </span>
              )}
            </button>
            <InboxChip
              workspaceId={params.workspaceId}
              onOpen={() => collapseInbox(false)}
              className="w-full py-3 hover:bg-accent-tint/40"
            />
          </div>
        )}
        {params.workspaceId && roomForTheInbox && !inboxCollapsed && (
          <>
            <aside
              ref={inboxColumnRef}
              // Named by the heading at its top rather than by a label of its
              // own, so the name a person reads and the name a screen reader
              // announces are the same string in one place.
              aria-labelledby={INBOX_HEADING}
              // A fifth of the width by default, with a floor and a ceiling:
              // 20% of a 1280px screen is 256px, which an item row cannot
              // hold, and 20% of a very wide one is more Inbox than anybody
              // asked for. `inboxColumnStyle` carries the same floor and a
              // dragged ceiling once there is a chosen width (inboxWidth.ts).
              // The bottom inset is padding on the scroller rather than on the
              // sheet: padding on the sheet would end the well above the home
              // indicator and leave a dead strip there, where this lets the well
              // run to the screen's edge, the list scroll through it, and the
              // last row still stop clear of it.
              className={`well-inbox ${inboxColumnClassName} flex min-h-0 flex-col`}
              style={inboxColumnStyle}
            >
              {/* Capture first, then the Inbox, then the Panels to the right.
                  Outside what scrolls, so Capture stays put and the list's own
                  pinned headings stop under it rather than behind it. */}
              <div className="flex shrink-0 flex-col gap-3 px-3 pt-3 pb-1">
                <button
                  type="button"
                  title="Capture (C)"
                  data-shortcut-tip="capture"
                  onClick={() => setCapturing(true)}
                  className="flex items-center gap-2 rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover"
                >
                  <span aria-hidden="true" className="text-base leading-none">+</span>
                  <span className="flex-1 text-left">Capture</span>
                  {unsent > 0 && (
                    <span title={`${unsent} not sent yet`} className="rounded-full bg-white/25 px-1.5 text-xs tabular-nums">
                      {unsent}
                    </span>
                  )}
                  <kbd className="rounded border border-current/40 px-1 text-[11px] opacity-80">C</kbd>
                </button>
                <InboxHeading
                  workspaceId={params.workspaceId}
                  id={INBOX_HEADING}
                  onCollapse={() => collapseInbox(true)}
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto pb-[var(--edge-bottom)]">
                <InboxPanel workspaceId={params.workspaceId} />
              </div>
            </aside>
            {/* The line between the Inbox and the dashboard, and the one place
                the column is actually resized from ("Let the Inbox column be
                resized horizontally", issue 331).

                Reaches four pixels either side the way the panel row's own
                divider does (`ColumnLine`, PanelBoard.tsx), so a hand has more
                than its own couple of pixels to aim at without widening the
                row itself. `touch-none` keeps a finger's drag from scrolling
                the page instead of moving the handle - the Inbox column
                itself is deliberately left free to scroll under a finger, so
                only this line gives that up.

                Keyboard operation of the resize itself is out of scope here -
                Escape still abandons a drag already picked up, for the reason
                given above where that is wired in. */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Drag to resize the Inbox, double-click to reset its width"
              onPointerDown={takeInboxHandle}
              onDoubleClick={resetInboxWidth}
              // `w-2` rather than the bare zero-width box the panel row's own
              // divider gets away with (`ColumnLine`, PanelBoard.tsx): that one
              // sits in a CSS grid track that supplies its width for it, where
              // this sits in a flex row with nothing to borrow from - and a
              // genuinely zero-width element is one Playwright's own click
              // actionability (found in testing) as well as a real pointer
              // refuses to call visible at all.
              className="group relative z-10 w-2 shrink-0 cursor-col-resize touch-none"
            >
              <div className="absolute inset-y-0 -left-1 -right-1" />
              <div className="absolute inset-y-2 left-1/2 w-[2px] -translate-x-1/2 rounded-full bg-accent opacity-0 transition-opacity group-hover:opacity-60 group-active:opacity-100" />
            </div>
          </>
        )}
        {/* Same bottom inset as the Inbox column, for the same reason.

            Every address under the shell gets the sheet now. The two that
            wanted a column of prose width instead were the settings pages, and
            they are windows over the workspace rather than addresses
            (components/ManageWindow.tsx) - so the shell no longer has to ask
            which kind of page this is. */}
        <div data-drag-scroll="dashboard" className="min-w-0 flex-1 overflow-y-auto pb-[var(--edge-bottom)]">
          <Outlet />
        </div>
        <DragKeyLabel />
        {showsPanelList && (
          <Suspense fallback={null}>
            <PanelList
              listing={panelListing}
              collapsed={besideBoth ? !panelListOpenedByHand : panelListCollapsed}
              onCollapse={besideBoth ? foldPanelListBesideBoth : collapsePanelList}
              rowWidth={availableRowWidth}
            />
          </Suspense>
        )}
        {assisting.open && hasAssistant && (
          <Suspense fallback={null}>
            <Assistant
              key={me.user.id}
              userId={me.user.id}
              userName={me.user.name}
              justOpened={assisting.justOpened}
              onAPhone={!roomForTheInbox}
              wide={dashboardGivesWay}
              onClose={() => assist(false)}
            />
          </Suspense>
        )}
      </main>

      {!roomForTheInbox && (data?.workspaces.length ?? 0) > 0 && (
        <PhoneShell
          workspaceId={params.workspaceId ?? workspaceToCaptureFrom(browserStore(), data?.workspaces ?? [])}
          dashboardId={params.dashboardId}
          onCapture={onCapture}
          onAllItems={onAllItems}
          unsent={unsent}
          listing={panelListing}
        />
      )}
      {/* Settings - the account's connections and MCP apps - over the workspace rather than instead of it. Here rather than
          in a page, because there is no page: the shell is the one thing that
          is always drawn inside a workspace. Drawn only while open, so its code
          is fetched when it is first asked for. */}
      {managing === 'settings' && (
        <Suspense fallback={null}>
          <SettingsWindow
            on={settingsOn}
            startsIn={params.workspaceId}
            outcome={connectOutcome}
            guest={me?.user.id === GUEST_USER_ID}
            connection={settingsConnection}
            onConnectionShown={() => setSettingsConnection(undefined)}
            onAPhone={!roomForTheInbox}
            onClose={() => setManaging(null)}
            returnFocusTo={profileControl.current}
          />
        </Suspense>
      )}

      {/* Platform settings - who can sign in and what the sign-ins came to - over
          the workspace as Settings is. An admin only, and not on a phone. */}
      {managing === 'platform' && roomForTheInbox && me?.user.role === ADMIN && (
        <Suspense fallback={null}>
          <PlatformSettingsWindow onClose={() => setManaging(null)} returnFocusTo={profileControl.current} />
        </Suspense>
      )}

      {/* Every key Cockpit handles, over whatever is on screen, at a desk. */}
      {shortcutsFrom && roomForTheInbox && (
        <Suspense fallback={null}>
          <KeyboardShortcutsWindow
            onClose={() => setShortcutsFrom(null)}
            returnFocusTo={shortcutsFrom.control}
          />
        </Suspense>
      )}

      {/* The stages a change would clear, asked before it is sent. */}
      <StageQuestionHost />

      {/* Capture, over the workspace rather than instead of it, at a desk. */}
      <CaptureWindow
        open={capturing}
        onClose={() => {
          setCapturing(false);
          setCapturePanel(null);
        }}
        startsIn={capturePanel?.workspaceId ?? params.workspaceId ?? null}
        startsOn={capturePanel}
      />

      <GoOnlineOffer />

      <DeleteQuestion
        question={whatSigningOutLoses(unsent, untranscribed)}
        confirmLabel="Sign out, losing what has not been sent"
        confirmText="Sign out"
        open={askingToSignOut}
        onCancel={() => setAskingToSignOut(false)}
        onConfirm={() => void signOutLosingWhatWaits()}
      />

      {/* The Item's form, drawn over whatever the address below resolves to and
          opened by that same address (`itemForm.tsx`). Here rather than in the
          lists, because there is one form open at a time. */}
      <Suspense fallback={null}>
        <AssistantTakes.Provider value={assistantTakes}>
          <ItemForm />
        </AssistantTakes.Provider>
      </Suspense>
      {shortcutTip.tip && (
        <Suspense fallback={null}>
          <ShortcutTip control={shortcutTip.tip} onDismiss={shortcutTip.dismiss} />
        </Suspense>
      )}
    </div>
    </ReadingDigestOpener.Provider>
    </ConnectionHistoryOpener.Provider>
    </CaptureOpenerContext.Provider>
  );
}
