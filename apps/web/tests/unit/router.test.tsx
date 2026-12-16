import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import type { Dashboard, Item, ItemFormPresentation, Panel, Workspace } from '@cockpit/shared';
import { changes } from '../../src/api/changes';
import { createAppRouter } from '../../src/router';
import {
  NotSignedIn,
  fetchMe,
  fetchSnapshot,
  fetchWorkspaces,
  sendCommand,
} from '../../src/api/client';

/**
 * F1: where the app sends you is a decision the router makes from the list of
 * workspaces, and both ends of that are replaced here - the reads at the API
 * client, the history in memory. What it cannot prove is that a real browser's
 * Back button lands on it, which is the one walk in
 * tests/e2e/workspace-management.test.ts.
 *
 * Stated as what is on screen rather than as which route resolved: a redirect
 * to a route whose page does not render leaves someone looking at nothing, and
 * a test of the redirect alone would pass through that.
 */
vi.mock('../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/api/client')>()),
  fetchWorkspaces: vi.fn(),
  fetchSnapshot: vi.fn(),
  fetchMe: vi.fn(),
  sendCommand: vi.fn(),
}));

const readsWorkspaces = vi.mocked(fetchWorkspaces);
const readsSnapshot = vi.mocked(fetchSnapshot);
const readsWhoIAm = vi.mocked(fetchMe);
const sends = vi.mocked(sendCommand);

const SIGNED_IN = { user: { id: 'user-michael', name: 'Michael', role: 'user' as const } };

const work: Workspace = { id: 'ws-work', tenantId: 'tenant', name: 'Work', color: '#6f62b5', bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' };
const personal: Workspace = { id: 'ws-personal', tenantId: 'tenant', name: 'Personal', color: '#c06a45', bar: '#eedcc4', ground: '#f2e5d4', header: '#ead2b3' };

/**
 * The dashboards a workspace has. Every workspace has at least one - it is
 * created with it - so the first of these is what a workspace opens on when
 * nothing has been remembered.
 */
function dashboardsOf(workspaceId: string): Dashboard[] {
  return [
    { id: `${workspaceId}-dashboard-1`, tenantId: 'tenant', workspaceId, name: 'Dashboard 1' },
    { id: `${workspaceId}-research`, tenantId: 'tenant', workspaceId, name: 'Research' },
  ];
}

/**
 * Opens the app at `at`, with `have` as the workspaces there are and, where a
 * case cares, `boards` as the dashboards each of them has.
 *
 * `until` holds the
 * snapshot back, for the one case that is about a page not being drawn before
 * it arrives - called on the way in, so that case can tell when the read has
 * been asked for without waiting on a clock.
 */
async function open(
  at: string,
  have: Workspace[],
  boards: (workspaceId: string) => Dashboard[] = dashboardsOf,
  {
    until,
    items = [],
    presentation = 'centered',
    panels = [],
  }: {
    until?: () => Promise<void>;
    items?: Item[];
    presentation?: ItemFormPresentation;
    panels?: Panel[];
  } = {},
) {
  readsWorkspaces.mockResolvedValue({ workspaces: have });
  // A workspace that is not there has no snapshot, exactly as the server has
  // none for it. Answering anyway would let a page for a deleted workspace
  // render, and every case below would pass whether or not it redirected.
  readsSnapshot.mockImplementation((workspaceId) => {
    const workspace = have.find((w) => w.id === workspaceId);
    if (!workspace) return Promise.reject(new Error(`snapshot failed: 404`));
    const answer = {
      workspace,
      // Each workspace holds only its own Items, as the server's snapshot does.
      items: items.filter((item) => item.workspaceId === workspace.id),
      dashboards: boards(workspace.id),
      panels: panels.filter((panel) => boards(workspace.id).some((board) => board.id === panel.dashboardId)),
      layouts: [],
      associations: [],
      attachments: [],
      series: [],
      itemFormPresentation: presentation,
      followUpDays: 3,
      replyDays: 1,
      duplicates: [],
      filings: [],
      agentRuns: [],
      generatedAt: '2026-08-31T10:00:00.000Z',
    };
    // Answered already unless a case asked for it to be held: every other case
    // here is about what renders while some *other* read is in flight, and
    // making this one settle a tick later would shift all of them to serve one.
    return until ? until().then(() => answer) : Promise.resolve(answer);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Through the address bar jsdom already has, rather than by replacing the
  // router's history after it was built: the app's own router is what is under
  // test, and one built differently from the real one proves less.
  window.history.pushState({}, '', at);
  const router = createAppRouter(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** jsdom has no EventSource, and the app shell opens one on every route. */
class NoStream {
  addEventListener() {}
  close() {}
}

/**
 * A screen whose width can change, which is what the app has to survive: jsdom
 * answers every media query with "no" and never changes its mind, so a window
 * being resized past the breakpoint exists only if a case makes it.
 *
 * Returns the handle for doing that. `withRoomForTheInbox()` is the common
 * case - wide from the start - and says so out loud, because everything else
 * here runs on the narrow shape jsdom gives for free.
 */
function screenThatCanBeResized() {
  const watching = new Set<() => void>();
  let wide = false;
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return wide;
    },
    addEventListener: (_: string, listener: () => void) => void watching.add(listener),
    removeEventListener: (_: string, listener: () => void) => void watching.delete(listener),
  }));
  return {
    widen() {
      wide = true;
      act(() => watching.forEach((listener) => listener()));
    },
  };
}

function withRoomForTheInbox() {
  screenThatCanBeResized().widen();
}

/** The Inbox as the column it is where there is room for one. */
const inboxColumn = () => screen.queryByRole('complementary', { name: 'Inbox' });

beforeEach(() => {
  vi.stubGlobal('EventSource', NoStream);
  // Signed in unless a case says otherwise: the shell asks who you are on every
  // route, and a browser holding no answer would be sent to the logon page.
  readsWhoIAm.mockResolvedValue(SIGNED_IN);
  // Which view a workspace opens on is remembered in the browser, so each case
  // starts having remembered nothing.
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Workspace management', () => {
  describe('the app opens somewhere you can work, whatever workspaces you have', () => {
    it('opens Capture on a phone, since jotting something down is what it is opened for', async () => {
      // jsdom's own answer to a media query is the phone shape.
      await open('/', [work, personal]);

      expect(await screen.findByLabelText('What is on your mind?')).toBeVisible();
      expect(screen.queryByRole('navigation', { name: 'Dashboards' })).toBeNull();
    });

    it('opens the first workspace you have at a desk', async () => {
      withRoomForTheInbox();
      await open('/', [work, personal]);

      // On that workspace, and on a view of it: the tabs say which workspace,
      // the bar under them says which view.
      expect(await screen.findByRole('navigation', { name: 'Dashboards' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Work' })).toBeVisible();
    });

    it('opens another workspace when the one asked for is no longer there', async () => {
      await open('/w/ws-deleted', [work, personal]);

      expect(await screen.findByRole('navigation', { name: 'Dashboards' })).toBeVisible();
    });

    it('sends you to the logon page when the sign-in ends while you sit there', async () => {
      // The route's own check runs once, on the way in. The shell watches for
      // this the whole time it is on screen, and this screen hangs off the root
      // rather than the shell - so without a watch of its own, a session that
      // ended here turned every press into a refusal under the box with no way
      // to the logon page.
      readsWhoIAm.mockRejectedValue(new NotSignedIn('sign-in failed: 401'));

      await open('/', []);

      expect(await screen.findByRole('link', { name: 'Continue with Google' })).toBeVisible();
    });

    it.each([
      { situation: 'from the start page', at: '/' },
      { situation: 'from a workspace that has been deleted', at: '/w/ws-deleted' },
      // There is nowhere to capture *from* either, which is the same answer.
      { situation: 'from the capture page', at: '/capture' },
    ])('invites you to make one when you have none, $situation', async ({ at }) => {
      await open(at, []);

      // The invitation is the box you type the name into, not a screen whose
      // only content is a link to it - and it is a screen of its own rather
      // than a page under the shell, because the shell is drawn inside a
      // workspace and this account has none (pages/FirstWorkspacePage.tsx).
      expect(await screen.findByLabelText('Name of the new workspace')).toBeVisible();
      expect(screen.queryByRole('navigation', { name: 'Workspaces' })).toBeNull();
    });

    it('opens the workspace you make there, rather than sending you back', async () => {
      // The screen is reached with an empty list in hand, and the workspace
      // route checks its id against that list - so making one and going to it
      // without re-reading first lands you back on the invitation, and making a
      // workspace reads as doing nothing.
      const user = userEvent.setup();
      await open('/', []);
      const box = await screen.findByLabelText('Name of the new workspace');

      const made: Workspace = { ...work, id: 'ws-made', name: 'Bookkeeping' };
      sends.mockImplementation(async () => {
        // The server has it from now on, which is what the re-read must find.
        readsWorkspaces.mockResolvedValue({ workspaces: [made] });
        return { ok: true, applied: true };
      });
      await user.type(box, 'Bookkeeping');
      await user.click(screen.getByRole('button', { name: 'New workspace' }));

      expect(await screen.findByRole('navigation', { name: 'Phone' })).toBeVisible();
    });
  });

  describe('the address decides whether a workspace exists from the list as drawn', () => {
    let release: () => void;
    const deleted = (workspaceId: string) => {
      sends.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ok: true, applied: true });
          }),
      );
      void changes.enqueue({
        name: 'delete_workspace',
        payload: { commandId: 'c-delete', issuedAt: '2026-10-21T09:00:00.000Z', workspaceId },
      });
    };

    afterEach(async () => {
      cleanup();
      release?.();
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
      changes.forgetAnswered();
    });

    it('moves on from a workspace deleted a moment ago, to the first that is left', async () => {
      withRoomForTheInbox();
      deleted('ws-personal');

      await open('/w/ws-personal', [work, personal]);

      expect(await screen.findByRole('navigation', { name: 'Dashboards' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Work' })).toHaveClass('active');
      expect(screen.queryByRole('link', { name: 'Personal' })).toBeNull();
    });

    it('opens a workspace added a moment ago on its first dashboard, without reading it', async () => {
      withRoomForTheInbox();
      sends.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ok: true, applied: true });
          }),
      );
      void changes.enqueue({
        name: 'create_workspace',
        payload: { commandId: 'c-add', issuedAt: '2026-10-21T09:00:00.000Z', workspaceId: 'ws-new', panelId: 'p-first', name: 'Bookkeeping' },
      });

      await open('/w/ws-new', [work]);

      // The server has no such workspace yet, so a read of it would be refused.
      expect(await screen.findByRole('link', { name: 'Dashboard 1' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Bookkeeping' })).toHaveClass('active');
      expect(readsSnapshot.mock.calls.map(([workspaceId]) => workspaceId)).not.toContain('ws-new');
    });

    it('invites you to make one when the one you have was deleted a moment ago', async () => {
      deleted('ws-work');

      await open('/w/ws-work', [work]);

      expect(await screen.findByLabelText('Name of the new workspace')).toBeVisible();
    });
  });
});

describe('Triage', () => {
  describe('a workspace always shows its Inbox, beside the dashboards or instead of them', () => {
    // One situation rather than two, since managing the dashboards stopped
    // being a screen of its own: it opens over whichever screen you were on
    // (components/ManageDashboards.tsx), so the Inbox beside it is this one.
    it('on a dashboard, it is the column beside it', async () => {
      withRoomForTheInbox();

      await open('/w/ws-work/d/ws-work-research', [work, personal]);

      await screen.findByRole('navigation', { name: 'Dashboards' });
      // The Inbox itself, not merely a column, waited for because the column
      // paints before the snapshot behind it has arrived.
      expect(await screen.findByRole('complementary', { name: 'Inbox' })).toBeVisible();
      // And it is no longer one of the views to switch between, because it is
      // not something you switch to any more.
      expect(screen.queryByRole('link', { name: 'Inbox' })).toBeNull();
    });

    it('arrives when the window is widened past the breakpoint, without going anywhere', async () => {
      // The whole reason the shell watches the question rather than asking it
      // once: a route decides on arrival, and a window is resized long after.
      const screenWidth = screenThatCanBeResized();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      expect(inboxColumn()).toBeNull();

      screenWidth.widen();

      expect(inboxColumn()).toBeVisible();
      // Still on the dashboard it was on: widening the window is not a
      // navigation, and the tab it no longer needs has gone. The bar is drawn
      // again in the header's own row, so it is looked up again.
      expect(screen.getByRole('heading', { name: 'Research' })).toBeVisible();
      expect(within(screen.getByRole('navigation', { name: 'Dashboards' })).queryByRole('link', { name: 'Inbox' })).toBeNull();
    });

    it('is a view of its own where there is no room to put it beside', async () => {
      await open('/w/ws-work/d/ws-work-research', [work, personal]);

      const bar = await screen.findByRole('navigation', { name: 'Phone' });
      expect(inboxColumn()).toBeNull();
      expect(within(bar).getByRole('link', { name: /Inbox/ })).toBeVisible();
    });

    it('answers its own address with a dashboard where it is already on screen', async () => {
      // The address stays good - a link made on a phone, or a workspace that
      // remembered the Inbox - and rendering it here as well would show the
      // Inbox twice.
      withRoomForTheInbox();

      await open('/w/ws-work/inbox', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
      expect(inboxColumn()).toBeVisible();
    });

    it('answers its own address with the Inbox where there is no room beside', async () => {
      await open('/w/ws-work/inbox', [work, personal]);

      expect(await screen.findByRole('region', { name: 'Inbox' })).toBeVisible();
      expect(inboxColumn()).toBeNull();
    });

    it('says a workspace could not be read once, not once per place the Inbox is drawn', async () => {
      // The address reads the workspace before it paints, like the two routes
      // beside it. Without that, a cold cache - a hard reload, or a link
      // straight here - renders the Inbox in the outlet *and* in its column,
      // neither of them knowing yet that there is a dashboard to go to; and a
      // read that then fails leaves both of them there, saying the same thing
      // twice, for good.
      withRoomForTheInbox();
      readsWorkspaces.mockResolvedValue({ workspaces: [work, personal] });
      readsSnapshot.mockRejectedValue(new TypeError('Failed to fetch'));
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      window.history.pushState({}, '', '/w/ws-work/inbox');
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={createAppRouter(queryClient)} />
        </QueryClientProvider>,
      );

      const said = await screen.findAllByRole('heading', { name: "Cockpit can't be reached" });
      expect(said).toHaveLength(1);
    });

    it('stays on the Inbox where there is nowhere else to go, rather than bouncing', async () => {
      // A workspace with no dashboards cannot happen - one is created with a
      // dashboard and its last cannot be deleted - and both this and
      // `viewToOpen` answer it anyway, because the two answers together are a
      // loop if either is careless: the workspace's address sends you here,
      // and here would send you straight back.
      withRoomForTheInbox();

      await open('/w/ws-work/inbox', [work, personal], () => []);

      // Twice: the column, and the screen that did not send you away. That is
      // the price of the guard, and it is a better screen than two addresses
      // bouncing off each other.
      expect(await screen.findByRole('region', { name: 'Inbox' })).toBeVisible();
      expect(inboxColumn()).toBeVisible();
    });
  });

  /**
   * F1 for what renders from a stored preference; that dragging the handle
   * actually produces one, and that it survives a real reload, is not walked
   * in a browser any more - that walk failed at random under CI load and was
   * deleted. The clamp itself is pure and tested on its own in
   * tests/unit/inboxWidth.test.ts.
   */
  describe('the Inbox column can be resized past its automatic width', () => {
    const resizeHandle = () =>
      screen.getByRole('separator', { name: /drag to resize the inbox/i });

    beforeEach(() => {
      // A known row width, so a stored preference inside it clamps to nothing
      // and the assertions below are about the width itself rather than the
      // ceiling. jsdom lays nothing out, so `useMeasuredWidth` never measures
      // the row and this is what it falls back to.
      Object.defineProperty(globalThis, 'innerWidth', {
        value: 1024,
        configurable: true,
        writable: true,
      });
    });

    it('has no chosen width to draw by default: the automatic sizing', async () => {
      withRoomForTheInbox();

      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });

      expect(inboxColumn()).toHaveClass('w-1/5');
      expect(inboxColumn()).toHaveClass('max-w-105');
      expect(inboxColumn()).not.toHaveStyle({ width: expect.anything() });
    });

    it('does not pin a width for a press that never moved: a click, or a drag let go where it started', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      const handle = resizeHandle();

      fireEvent.pointerDown(handle, { button: 0, clientX: 300 });
      fireEvent.pointerUp(window);

      // Still the automatic sizing, as untouched as never having pressed the
      // handle at all - not a pixel width pinned at whatever it happened to
      // be drawn at the moment of the click.
      expect(inboxColumn()).toHaveClass('w-1/5');
      expect(inboxColumn()).not.toHaveStyle({ width: expect.anything() });
      expect(window.localStorage.getItem('cockpit.inbox-width')).toBeNull();
    });

    it('draws the column at the chosen width', async () => {
      window.localStorage.setItem('cockpit.inbox-width', '350');
      withRoomForTheInbox();

      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });

      expect(inboxColumn()).toHaveStyle({ width: '350px' });
      // The fixed 420px automatic ceiling must not fight a manual choice past
      // it - only `min-w-70`, the floor, still applies as a class.
      expect(inboxColumn()).not.toHaveClass('max-w-105');
    });

    it('resets to the automatic sizing on a double-click, and forgets the choice', async () => {
      window.localStorage.setItem('cockpit.inbox-width', '350');
      withRoomForTheInbox();
      const user = userEvent.setup();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      expect(inboxColumn()).toHaveStyle({ width: '350px' });

      await user.dblClick(resizeHandle());

      expect(inboxColumn()).toHaveClass('w-1/5');
      expect(inboxColumn()).not.toHaveStyle({ width: expect.anything() });
      expect(window.localStorage.getItem('cockpit.inbox-width')).toBeNull();
    });

    it('cannot be dragged where there is no column to resize', async () => {
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });

      expect(inboxColumn()).toBeNull();
      expect(
        screen.queryByRole('separator', { name: /drag to resize the inbox/i }),
      ).toBeNull();
    });

    it('ignores a second pointer while one is already dragging', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      const handle = resizeHandle();

      fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
      const afterPickup = inboxColumn()!.style.width;

      fireEvent.pointerMove(window, { clientX: 900, pointerId: 2 });
      // A second, distinct pointer's move must not move this drag at all.
      expect(inboxColumn()!.style.width).toBe(afterPickup);

      fireEvent.pointerUp(window, { pointerId: 2 });
      // Nor commit anything - it was never this drag's own pointer releasing.
      expect(window.localStorage.getItem('cockpit.inbox-width')).toBeNull();
      expect(inboxColumn()!.style.width).toBe(afterPickup);

      fireEvent.pointerMove(window, { clientX: 900, pointerId: 1 });
      // This drag's own pointer still works.
      expect(inboxColumn()!.style.width).not.toBe(afterPickup);

      fireEvent.pointerUp(window, { pointerId: 1 });
      expect(window.localStorage.getItem('cockpit.inbox-width')).not.toBeNull();
    });

    it('returns to exactly where it started when the pointer does, even after overshooting the ceiling', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      const handle = resizeHandle();
      // A realistic in-range width, not jsdom's default all-zero rect: a
      // start width already at the floor makes an overshoot-then-retrace
      // land back on the floor either way, which proves nothing about which
      // of the two clamp formulas actually ran (found in review).
      inboxColumn()!.getBoundingClientRect = () => ({ width: 350 }) as DOMRect;

      fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
      expect(inboxColumn()).toHaveStyle({ width: '350px' });

      fireEvent.pointerMove(window, { clientX: 10300, pointerId: 1 });
      // The ceiling for a 1024px row (`beforeEach` above).
      expect(inboxColumn()).toHaveStyle({ width: '504px' });

      // Back to the exact pointer position the drag began at - a round trip
      // that visibly changed nothing along the way it did not take, and must
      // not commit a number the handle was never actually shown at.
      fireEvent.pointerMove(window, { clientX: 300, pointerId: 1 });
      expect(inboxColumn()).toHaveStyle({ width: '350px' });

      fireEvent.pointerUp(window, { pointerId: 1 });
      expect(window.localStorage.getItem('cockpit.inbox-width')).toBeNull();
    });

    it('abandons a drag the browser takes back, without remembering anything from it', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      const handle = resizeHandle();

      fireEvent.pointerDown(handle, { button: 0, clientX: 300 });
      fireEvent.pointerMove(window, { clientX: 500 });
      fireEvent.pointerCancel(window);

      // Nothing committed: still the automatic sizing, exactly as before the
      // gesture started.
      expect(inboxColumn()).toHaveClass('w-1/5');
      expect(inboxColumn()).not.toHaveStyle({ width: expect.anything() });
      expect(window.localStorage.getItem('cockpit.inbox-width')).toBeNull();
    });
  });

  describe('the Inbox collapses to a narrow strip where the column was and reopens as it was', () => {
    const collapse = () => screen.getByRole('button', { name: 'Collapse the Inbox' });
    const chip = () => screen.queryByRole('button', { name: /^Inbox/ });
    const bar = () => screen.getByRole('navigation', { name: 'Dashboards' });

    async function onAResearchDashboard() {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      expect(await screen.findByRole('complementary', { name: 'Inbox' })).toBeVisible();
    }

    it('takes the column away for a chip that names the Inbox, and the chip brings it back', async () => {
      const user = userEvent.setup();
      await onAResearchDashboard();
      expect(chip()).toBeNull();

      await user.click(collapse());

      expect(inboxColumn()).toBeNull();
      expect(chip()).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Inbox', level: 2 })).toBeNull();

      await user.click(chip()!);

      expect(inboxColumn()).toBeVisible();
      expect(chip()).toBeNull();
    });

    it('puts the chip in a narrow strip at the left, where the column was, ahead of the dashboard’s Panels', async () => {
      const user = userEvent.setup();
      await onAResearchDashboard();
      const main = document.querySelector('main') as HTMLElement;
      await user.click(collapse());

      // The strip is the first thing in the row, in the column's own place.
      const strip = chip()!.parentElement as HTMLElement;
      expect(main.firstElementChild).toBe(strip);
      expect(strip.className).toContain('w-10');
      // Capture keeps its place above it, as a square button.
      expect(within(strip).getByRole('button', { name: 'Capture' })).toBeVisible();
      expect(strip.nextElementSibling).not.toBeNull();
    });

    it('reopens at the width the column was dragged to', async () => {
      window.localStorage.setItem('cockpit.inbox-width', '360');
      const user = userEvent.setup();
      await onAResearchDashboard();

      await user.click(collapse());
      await user.click(chip()!);

      expect(inboxColumn()).toHaveStyle({ width: '360px' });
    });

    it('names the key in both buttons’ tooltips', async () => {
      const user = userEvent.setup();
      await onAResearchDashboard();
      expect(collapse()).toHaveAttribute('title', 'Collapse the Inbox (I)');

      await user.click(collapse());

      expect(chip()).toHaveAttribute('title', 'Open the Inbox (I)');
    });

    it('is not offered where there is no column to collapse', async () => {
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });

      expect(screen.queryByRole('button', { name: 'Collapse the Inbox' })).toBeNull();
    });

    it('is remembered across a reload and in every workspace, and kept for the visit where the browser refuses it', async () => {
      const user = userEvent.setup();
      await onAResearchDashboard();
      await user.click(collapse());
      expect(window.localStorage.getItem('cockpit.inbox-collapsed')).toBe('1');
      cleanup();

      // The reload, and another workspace, read the same browser-wide choice.
      await open('/w/ws-personal/d/ws-personal-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      expect(inboxColumn()).toBeNull();
      expect(chip()).toBeVisible();
      cleanup();

      window.localStorage.clear();
      const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });
      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('navigation', { name: 'Dashboards' });
      await user.click(collapse());
      expect(inboxColumn()).toBeNull();
      refuse.mockRestore();
      expect(window.localStorage.getItem('cockpit.inbox-collapsed')).toBeNull();
    });

    describe('I toggles it, and only when nothing else has the keys', () => {
      it('collapses and reopens it from anywhere on a dashboard', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();

        await user.keyboard('i');
        expect(inboxColumn()).toBeNull();
        await user.keyboard('i');
        expect(inboxColumn()).toBeVisible();
      });

      it('types an i in a field and leaves the Inbox where it is', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();
        // Any field will do: the Inbox has none of its own any more.
        const box = document.createElement('input');
        document.body.append(box);

        await user.click(box);
        await user.keyboard('i');

        expect(box).toHaveValue('i');
        expect(inboxColumn()).toBeVisible();
        box.remove();
      });

      it.each([
        { situation: 'Ctrl held', keys: '{Control>}i{/Control}' },
        { situation: 'Alt held', keys: '{Alt>}i{/Alt}' },
        { situation: '⌘ held', keys: '{Meta>}i{/Meta}' },
      ])('does nothing with $situation', async ({ keys }) => {
        const user = userEvent.setup();
        await onAResearchDashboard();

        await user.keyboard(keys);

        expect(inboxColumn()).toBeVisible();
      });

      it('does nothing while a menu is open', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();
        await user.click(screen.getByRole('button', { name: 'Actions for the Inbox' }));
        expect(await screen.findByRole('menu')).toBeVisible();

        fireEvent.keyDown(window, { key: 'i' });

        // Asked of the document rather than by name: an open menu hides everything behind it from the
        // accessibility tree, and a hidden element has no accessible name, so the column is there and
        // only unreachable. Whether the menu has hidden it yet depends on what else is drawing.
        expect(document.querySelector('aside[aria-labelledby="the-inbox"]')).not.toBeNull();
      });

      it('toggles once for a key held down, not repeatedly', async () => {
        await onAResearchDashboard();

        fireEvent.keyDown(window, { key: 'i' });
        fireEvent.keyDown(window, { key: 'i', repeat: true });

        expect(inboxColumn()).toBeNull();
      });
    });

    describe('a row held on the chip opens the Inbox and is never a place to land', () => {
      const ITEM = 'application/x-cockpit-item';
      const aDragOf = (types: string[]) => ({ dataTransfer: { types } });

      it('opens the Inbox once the row has rested the full dwell, and it stays open', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();
        await user.click(collapse());
        const clock = vi.spyOn(Date, 'now');

        clock.mockReturnValue(1_000_000);
        fireEvent.dragOver(chip()!, aDragOf([ITEM]));
        expect(inboxColumn()).toBeNull();
        clock.mockReturnValue(1_000_000 + 600);
        fireEvent.dragOver(chip()!, aDragOf([ITEM]));

        expect(inboxColumn()).toBeVisible();
        clock.mockRestore();
      });

      it('does not follow a row let go on the chip as a link, and does not open', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();
        await user.click(collapse());

        const notPrevented = fireEvent.drop(chip()!, aDragOf([ITEM]));

        expect(notPrevented).toBe(false);
        expect(inboxColumn()).toBeNull();
      });

      it('ignores anything that is not a row', async () => {
        const user = userEvent.setup();
        await onAResearchDashboard();
        await user.click(collapse());
        const clock = vi.spyOn(Date, 'now');

        clock.mockReturnValue(1_000_000);
        fireEvent.dragOver(chip()!, aDragOf(['text/plain']));
        clock.mockReturnValue(1_000_000 + 5_000);
        fireEvent.dragOver(chip()!, aDragOf(['text/plain']));

        expect(inboxColumn()).toBeNull();
        clock.mockRestore();
      });
    });
  });
});

describe('Dashboards', () => {
  describe('opening a workspace lands you on the view you were last on there', () => {
    /** Being on a view is what remembers it, so this is how a case arranges one. */
    async function havingBeenOn(at: string) {
      await open(at, [work, personal]);
      await screen.findAllByRole('navigation', { name: /^(Dashboards|Phone)$/ });
      cleanup();
    }

    it('opens its first dashboard when the workspace has never been opened', async () => {
      await open('/w/ws-work', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });

    it('opens the dashboard you were last on', async () => {
      await havingBeenOn('/w/ws-work/d/ws-work-research');

      await open('/w/ws-work', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Research' })).toBeVisible();
    });

    it('opens the Inbox when that is what you were last on', async () => {
      await havingBeenOn('/w/ws-work/inbox');

      await open('/w/ws-work', [work, personal]);

      expect(await screen.findByRole('region', { name: 'Inbox' })).toBeVisible();
    });

    it('opens the first dashboard when the one remembered is no longer there', async () => {
      await havingBeenOn('/w/ws-work/d/ws-work-research');
      // The same workspace, without the dashboard that was remembered.
      await open('/w/ws-work', [work, personal], (id) => dashboardsOf(id).slice(0, 1));

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });

    it('does not remember a view you only brushed past', async () => {
      // Links are preloaded on intent, which runs a route's `beforeLoad`
      // without anybody having gone there. Remembering in it would mean the
      // mouse passing over a tab decides where the workspace opens next time.
      //
      // Preloaded through the router's own API rather than by hovering: a
      // hover in jsdom never reaches the preload path, so a case that hovered
      // would pass whether or not the guard was there.
      await havingBeenOn('/w/ws-work/inbox');
      readsWorkspaces.mockResolvedValue({ workspaces: [work, personal] });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createAppRouter(queryClient);

      await router.preloadRoute({
        to: '/w/$workspaceId/d/$dashboardId',
        params: { workspaceId: 'ws-work', dashboardId: 'ws-work-research' },
      });

      await open('/w/ws-work', [work, personal]);
      expect(await screen.findByRole('region', { name: 'Inbox' })).toBeVisible();
    });

    it('opens from the copy it already has when the workspace cannot be read', async () => {
      // What this pins is that the route reads the stored copy rather than the
      // network. A network-first read costs the person twice over: a failing
      // fetch retries with backoff before it rejects, and a genuinely offline
      // one is paused rather than failed, so it never settles and the route
      // never commits. Reading what you already have is what the stored copy is
      // for (functional definition, "Offline / local-first behavior").
      readsWorkspaces.mockResolvedValue({ workspaces: [work, personal] });
      readsSnapshot.mockRejectedValue(new Error('Failed to fetch'));
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(
        ['snapshot', 'ws-work'],
        {
          workspace: work,
          items: [],
          dashboards: dashboardsOf('ws-work'),
          panels: [],
          layouts: [],
          associations: [],
          attachments: [],
          series: [],
    itemFormPresentation: 'centered',
    followUpDays: 3,
    replyDays: 1,
    duplicates: [],
          filings: [],
          generatedAt: '2026-08-31T10:00:00.000Z',
        },
        // Older than the fifteen seconds a snapshot stays fresh, which is what
        // makes the route re-read it at all. A copy stored a moment ago is
        // answered from the cache and never reaches the network, so the case
        // would pass whether or not the failed read fell back to it.
        { updatedAt: Date.now() - 60_000 },
      );
      window.history.pushState({}, '', '/w/ws-work');
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={createAppRouter(queryClient)} />
        </QueryClientProvider>,
      );

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });

    it('opens the first dashboard, not the Inbox, when the Inbox is beside it anyway', async () => {
      // A remembered Inbox is not a view to return to where the Inbox has a
      // column of its own: returning to it would land you on a workspace
      // showing the same thing twice.
      await havingBeenOn('/w/ws-work/inbox');
      withRoomForTheInbox();

      await open('/w/ws-work', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });

    it('opens each workspace on its own, not on the other one’s', async () => {
      await havingBeenOn('/w/ws-work/d/ws-work-research');

      await open('/w/ws-personal', [work, personal]);

      // Personal was never opened, so it opens on its own first dashboard -
      // not on the Research that Work remembers.
      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });
  });

  describe('the address decides whether a dashboard exists from the copy as drawn', () => {
    /** The answer to the change in flight, which the case lets go of at its end so the queue is empty for the next. */
    let release: () => void;
    const aDashboardChange = (change: Parameters<typeof changes.enqueue>[0]) => {
      sends.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ok: true, applied: true });
          }),
      );
      void changes.enqueue(change);
    };

    afterEach(async () => {
      cleanup();
      release?.();
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
      changes.forgetAnswered();
    });

    it('opens a dashboard added a moment ago, before the server has answered', async () => {
      aDashboardChange({
        name: 'add_dashboard',
        payload: {
          commandId: 'c-add',
          issuedAt: '2026-10-21T09:00:00.000Z',
          workspaceId: 'ws-work',
          dashboardId: 'ws-work-library',
          panelId: 'p-library',
          name: 'Library',
        },
      });

      await open('/w/ws-work/d/ws-work-library', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Library' })).toBeVisible();
    });

    it('moves on from a dashboard deleted a moment ago, to the first that is left', async () => {
      aDashboardChange({
        name: 'delete_dashboard',
        payload: {
          commandId: 'c-delete',
          issuedAt: '2026-10-21T09:00:00.000Z',
          workspaceId: 'ws-work',
          dashboardId: 'ws-work-research',
        },
      });

      await open('/w/ws-work/d/ws-work-research', [work, personal]);

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Research' })).toBeNull();
    });
  });

  describe('All items has an address, and opening it turns the tab on', () => {
    const tab = () => screen.findByRole('link', { name: 'All items' });

    it('shows the table with the All items tab selected and no dashboard selected', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/items', [work, personal]);

      expect(await screen.findByRole('region', { name: 'All items' })).toBeVisible();
      expect(await tab()).toHaveClass('active');
      expect(screen.getByRole('link', { name: 'Dashboard 1' })).not.toHaveClass('active');
      expect(screen.getByRole('link', { name: 'Research' })).not.toHaveClass('active');
    });

    it('turns the tab on where it was off, and keeps it on after a reload', async () => {
      await open('/w/ws-work/items', [work, personal]);
      await tab();
      cleanup();

      await open('/w/ws-work/d/ws-work-research', [work, personal]);

      expect(await tab()).not.toHaveClass('active');
    });

    it('does not turn the tab on for a link only brushed past', async () => {
      // Preloaded on intent, which runs `beforeLoad` without anybody having gone there.
      readsWorkspaces.mockResolvedValue({ workspaces: [work, personal] });
      const router = createAppRouter(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
      readsSnapshot.mockImplementation((workspaceId) =>
        Promise.resolve({
          workspace: work,
          items: [],
          dashboards: dashboardsOf(workspaceId),
          panels: [],
          layouts: [],
          associations: [],
          attachments: [],
          series: [],
          itemFormPresentation: 'centered',
          followUpDays: 3,
          replyDays: 1,
          duplicates: [],
          filings: [],
          agentRuns: [],
          generatedAt: '2026-08-31T10:00:00.000Z',
        } as never),
      );

      await router.preloadRoute({ to: '/w/$workspaceId/items', params: { workspaceId: 'ws-work' } });

      await open('/w/ws-work/d/ws-work-research', [work, personal]);
      await screen.findByRole('heading', { name: 'Research' });
      expect(screen.queryByRole('link', { name: 'All items' })).toBeNull();
    });

    it('returns to the page before on Back', async () => {
      window.localStorage.setItem('cockpit.all-items-tab.ws-work', '1');
      const user = userEvent.setup();
      await open('/w/ws-work/d/ws-work-research', [work, personal]);

      await user.click(await tab());
      expect(await screen.findByRole('region', { name: 'All items' })).toBeVisible();
      act(() => window.history.back());

      expect(await screen.findByRole('heading', { name: 'Research' })).toBeVisible();
      expect(screen.queryByRole('region', { name: 'All items' })).toBeNull();
    });
  });
});

/**
 * "Keep a docked item open across dashboards in the same workspace" (issue
 * 482). The form is opened by the address, so what is asked here is what the
 * address keeps and what it drops as the tabs are pressed - stated as whether
 * the form is still on screen, which is what a person sees.
 */
describe('Item editing', () => {
  describe('a docked form stays open across the views of one workspace, and not into another workspace', () => {
    const anItem: Item = {
      id: 'item-1',
      tenantId: 'tenant',
      workspaceId: 'ws-work',
      workspaceDecided: true,
      source: 'internal',
      sourceId: null,
      sourceLink: null,
      sender: null,
      sourceTimestamp: null,
      capturedMessage: 'Ask Novy about part 11',
      textsSettledAt: null,
      textsProposedAt: null,
      readings: null,
      proposedPanelId: null,
      proposedPanelReason: null,
      proposedPanelFit: null,
      waitingSince: null,
      stageId: null,
      endingId: null,
      category: null,
      colour: null,
      sourceResolvedAt: null,
      title: 'Part 11',
      description: null,
      nextAction: null,
      completedAt: null,
      startedAt: null,
      priority: null,
      prioritySetAt: null,
      dueDateChosenAt: null,
      capturedTimeZone: null,
      dueDate: null,
      dueDateSetAt: null,
      unseen: false,
      deletedAt: null,
      createdAt: '2026-08-12T10:00:00.000Z',
      updatedAt: '2026-08-12T10:00:00.000Z',
    };
    const theForm = () => screen.queryByRole('dialog');
    const tab = (bar: 'Dashboards' | 'Workspaces', name: string) =>
      within(screen.getByRole('navigation', { name: bar })).getByRole('link', { name });

    async function dockedOverTheFirstDashboard(desk = true) {
      // The Workspace and Dashboard tabs are a desk's; a phone has the bottom bar.
      if (desk) withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-dashboard-1?item=item-1', [work, personal], dashboardsOf, {
        items: [anItem],
        presentation: 'docked',
      });
      expect(await screen.findByRole('dialog')).toBeVisible();
      return userEvent.setup();
    }

    it('stays open, showing the same item, going to another dashboard and back', async () => {
      const user = await dockedOverTheFirstDashboard();

      await user.click(tab('Dashboards', 'Research'));
      await screen.findByRole('dialog');
      expect(within(theForm()!).getByDisplayValue('Part 11')).toBeVisible();

      await user.click(tab('Dashboards', 'Dashboard 1'));
      await screen.findByRole('dialog');
      expect(within(theForm()!).getByDisplayValue('Part 11')).toBeVisible();
    });

    it('on a phone, an Item page is left by the bar’s Inbox, which carries no Item', async () => {
      const user = await dockedOverTheFirstDashboard(false);

      await user.click(within(screen.getByRole('navigation', { name: 'Phone' })).getByRole('link', { name: /Inbox/ }));

      await waitFor(() => expect(theForm()).toBeNull());
    });

    it('still closes from its own control after moving to another dashboard', async () => {
      const user = await dockedOverTheFirstDashboard();
      await user.click(tab('Dashboards', 'Research'));
      await screen.findByRole('heading', { name: 'Research' });

      await user.click(within(theForm()!).getByRole('button', { name: 'Close' }));

      expect(theForm()).toBeNull();
    });

    it('closes on going to another workspace, and is not there again coming back', async () => {
      const user = await dockedOverTheFirstDashboard();

      await user.click(tab('Workspaces', 'Personal'));
      await waitFor(() => expect(theForm()).toBeNull());
      await user.click(tab('Workspaces', 'Work'));
      await screen.findByRole('navigation', { name: 'Dashboards' });

      expect(theForm()).toBeNull();
    });

    it('opening an Item is a step the browser’s Back undoes, and closing it leaves no step behind', async () => {
      withRoomForTheInbox();
      await open('/w/ws-work/d/ws-work-dashboard-1', [work, personal], dashboardsOf, { items: [anItem] });
      const user = userEvent.setup();
      await screen.findByText('Part 11');
      await user.click(tab('Dashboards', 'Research'));
      await screen.findByRole('heading', { name: 'Research' });

      await user.dblClick(screen.getByText('Part 11'));
      await screen.findByRole('dialog');
      expect(new URLSearchParams(window.location.search).get('item')).toBe('item-1');
      act(() => window.history.back());
      await waitFor(() => expect(theForm()).toBeNull());
      expect(window.location.pathname).toBe('/w/ws-work/d/ws-work-research');

      await user.dblClick(screen.getByText('Part 11'));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(theForm()).toBeNull());
      const wentBack = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      act(() => window.history.back());
      await act(() => wentBack);
      expect(new URLSearchParams(window.location.search).get('item')).toBeNull();
      expect(theForm()).toBeNull();
    });
  });
});

describe('Sign-in', () => {
  describe('opening the app shows your last view before it checks that you are still signed in', () => {
    /**
     * F1 because this is about what renders while the check is in flight -
     * component state, not layout - and because both halves of it need the
     * check held open or failed on purpose, which no browser can be asked for.
     *
     * It gets a rule of its own because this is the first change able to break
     * the standing never-block-paint rule (architecture, "Performance budgets
     * and the standing rules"): opening the app on a train has to show your
     * work, not a spinner over a question nothing can answer.
     */
    async function openWithAStoredCopy() {
      readsWorkspaces.mockResolvedValue({ workspaces: [work] });
      readsSnapshot.mockResolvedValue({
        workspace: work,
        items: [],
        dashboards: dashboardsOf('ws-work'),
        panels: [],
        layouts: [],
        associations: [],
        attachments: [],
    itemFormPresentation: 'centered',
    followUpDays: 3,
    replyDays: 1,
    duplicates: [],
        filings: [],
        agentRuns: [],
        generatedAt: '2026-08-31T10:00:00.000Z',
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      window.history.pushState({}, '', '/w/ws-work');
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={createAppRouter(queryClient)} />
        </QueryClientProvider>,
      );
    }

    it('paints the view without waiting to hear whether the sign-in is still good', async () => {
      // Never answers, so anything that waited for it would wait forever.
      readsWhoIAm.mockImplementation(() => new Promise(() => {}));

      await openWithAStoredCopy();

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
    });

    it('paints the view, then puts the logon page over it once the sign-in turns out to be gone', async () => {
      readsWhoIAm.mockRejectedValue(new NotSignedIn('sign-in failed: 401'));

      await openWithAStoredCopy();

      expect(await screen.findByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
      expect(await screen.findByRole('link', { name: 'Continue with Google' })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Dashboard 1' })).not.toBeInTheDocument();
    });
  });
});

describe('Capture', () => {
  describe('the phone’s bar opens Capture on the Workspace you are in', () => {
    it('starts Where on that Workspace, not on Any workspace', async () => {
      const user = userEvent.setup();
      await open('/w/ws-personal/inbox', [work, personal]);

      await user.click(
        within(await screen.findByRole('navigation', { name: 'Phone' })).getByRole('link', { name: /Capture/ }),
      );

      const where = within(await screen.findByRole('group', { name: 'Where' }));
      expect(where.getByRole('button', { name: 'Personal' })).toHaveAttribute('aria-pressed', 'true');
      expect(where.getByRole('button', { name: 'Any workspace' })).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('an address naming a Workspace and a Panel opens Capture on both', () => {
    it('starts Where on the Workspace and File on holding the Panel, and leaves neither in the address', async () => {
      const ferry = {
        id: 'p-ferry',
        tenantId: 'tenant',
        dashboardId: 'ws-personal-dashboard-1',
        name: 'Ferry',
        kind: 'items',
        neverPropose: false,
        filter: null,
        sort: null,
        columns: null,
      } as Panel;

      await open('/capture?workspace=ws-personal&panel=p-ferry', [work, personal], dashboardsOf, { panels: [ferry] });

      expect(await screen.findByRole('button', { name: 'Do not file on Ferry' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Personal' })).toHaveAttribute('aria-pressed', 'true');
      expect(window.location.search).toBe('');
    });
  });

  describe('a share the app cannot receive says so', () => {
    it('says it could not receive what was shared where the address carries the signal', async () => {
      await open('/capture?share=failed', [work, personal]);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't receive what you shared — update Cockpit and share again.",
      );
    });
  });
});
