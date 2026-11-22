import type { EnsureQueryDataOptions, QueryClient, QueryKey } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import { panelIsAWhiteboard } from '@cockpit/shared';
import { NotSignedIn } from './api/client';
import { changes } from './api/changes';
import { snapshotQuery, workspacesQuery } from './api/queries';
import { setAllItemsTab } from './allItemsTab';
import { connectionsSearch } from './connections';
import { CAPTURE_PANEL, CAPTURE_WORKSPACE } from './captureAddressWords';
import { loadCapturePage, loadCaptureForms, loadCaptureNote, loadCarCapture } from './captureForm';
import { itemFormSearch } from './itemForm';
import {
  INBOX,
  browserStore,
  rememberView,
  rememberWorkspace,
  rememberedIn,
  viewToOpen,
  workspaceToCaptureFrom,
} from './lastVisited';
import { CannotBeLoadedOffline, isOffline, onStandingChange } from './offline';
import { tryTheServer } from './opening';
import { roomForTheInbox } from './roomForTheInbox';
import { LoadFailure } from './components/LoadFailure';
import { AllItemsPage } from './pages/AllItemsPage';
const DemoPage = lazy(() => import('./pages/DemoPage'));
// Seen once, by an account with no workspace, so not part of what every open downloads.
const FirstWorkspacePage = lazy(() =>
  import('./pages/FirstWorkspacePage').then((page) => ({ default: page.FirstWorkspacePage })),
);
import { DashboardPage } from './pages/DashboardPage';
import { WhiteboardPage } from './pages/WhiteboardPage';
import { whereToLand } from './landing';
import { Layout } from './pages/Layout';
import { WorkspacePage } from './pages/WorkspacePage';

interface RouterContext {
  queryClient: QueryClient;
}

/**
 * Nothing of its own: it renders whichever of the two halves below applies. The
 * app shell is not here because the logon page must not wear it - a header
 * showing the last person's workspaces over a screen asking who you are is
 * exactly the leak this change exists to close.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({});

/**
 * A read for a route: what the client holds, and otherwise the server - except
 * while offline, when a read that is neither in memory nor saved here in a shape
 * this version can read is *said* rather than asked for. A query made while
 * offline is paused rather than failed, so it never settles and the route would
 * hang on the previous screen for good.
 */
function readFor<T, K extends QueryKey>(
  queryClient: QueryClient,
  options: EnsureQueryDataOptions<T, Error, T, K>,
): Promise<T> {
  if (isOffline() && queryClient.getQueryData(options.queryKey) === undefined) {
    return Promise.reject(new CannotBeLoadedOffline(options.queryKey));
  }
  return queryClient.ensureQueryData(options);
}

/**
 * A read that turns out to need a sign-in sends you to the logon page rather
 * than to a screen explaining that a read failed.
 *
 * This is the path with nothing held to answer from. When the client holds the
 * read, from this visit or from the checked saved reads of an offline open, it
 * is answered from that, nothing throws here, and the sign-in that has gone is
 * noticed behind the screen instead (`pages/Layout.tsx`).
 */
/**
 * The logon page is fetched when the address is, rather than carried by
 * everybody who is signed in already; the read that finds the sign-in gone
 * starts the fetch, so it is on its way while the redirect is made.
 */
const loadLogonPage = () => import('./pages/LogonPage');

async function orTheLogonPage<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (failure) {
    if (failure instanceof NotSignedIn) {
      loadLogonPage().catch(() => {});
      throw redirect({ to: '/signin' });
    }
    throw failure;
  }
}

/**
 * Where you go when you have not said which workspace: the first one you have,
 * or - when there are none - the screen that makes one.
 *
 * That screen hangs off the root rather than off the shell, because the shell
 * is only ever drawn inside a workspace: an account with none has nothing for
 * the header to wear or mark (pages/FirstWorkspacePage.tsx). It used to be the
 * workspaces settings page, which is what made that page have to exist without
 * one at all.
 */
const somewhereThatWorks = async (queryClient: QueryClient, room: boolean) => {
  const { workspaces } = await workspacesOf(queryClient);
  // **Only from here**, so a link to a dashboard goes where it says. A phone
  // opens on Capture (`landing.ts`).
  const landing = whereToLand(workspaces, room);
  if (landing.to === 'start') throw redirect({ to: '/start' });
  if (landing.to === 'capture') throw redirect({ to: '/capture' });
  throw redirect({ to: '/w/$workspaceId', params: { workspaceId: landing.workspaceId } });
};

/**
 * A workspace that is no longer there is not a dead end. Deleting the one you
 * were looking at, or coming back to a link for one deleted in another tab,
 * lands you on a workspace that works instead of on a failed snapshot read.
 */
const workspaceMustExist = async (queryClient: QueryClient, workspaceId: string) => {
  const { workspaces } = await workspacesOf(queryClient);
  // At desk width whatever the screen: a link to a workspace is not a bare `/`,
  // so it never lands on Capture.
  if (!workspaces.some((w) => w.id === workspaceId)) await somewhereThatWorks(queryClient, true);
};

/**
 * The workspace's snapshot, from the copy in hand where there is one.
 *
 * Deliberately cache-first, like every other read in this file. Making it
 * network-first was tried and is worse in two ways that both land on the
 * person: a failing fetch retries twice with backoff before it rejects, so the
 * route sits on the previous screen for about three seconds with nothing said;
 * and a query made while genuinely offline is *paused* rather than run and
 * failed, so it never settles at all and the route never commits (`readFor`).
 * Reading what you already have is what memory and the checked saved reads are
 * for (functional definition, "Offline / local-first behavior").
 *
 * What that costs is freshness, which a read behind each change pays back.
 *
 * **Drawn over with this tab's unanswered changes** (`changeQueue.ts`), so a
 * Dashboard added a moment ago is one the route finds and opens before the
 * server has answered, and one deleted a moment ago is one it moves on from
 * ("Show a Dashboard change the moment you make it", issue 1362).
 */
const snapshotOf = async (queryClient: QueryClient, workspaceId: string) =>
  changes.drawnOver(await orTheLogonPage(readFor(queryClient, snapshotQuery(workspaceId))));

/**
 * The Workspaces, drawn over with this tab's unanswered changes, so a Workspace
 * deleted a moment ago is one the routes below no longer find, and the one
 * deleting the open Workspace lands on is chosen from the list as it now is
 * ("Show a Workspace rename, colour, delete or reorder the moment you make it",
 * issue 1365).
 */
const workspacesOf = async (queryClient: QueryClient) =>
  changes.drawnList(await orTheLogonPage(readFor(queryClient, workspacesQuery)));

/**
 * The logon page, and the only address that works before you have signed in.
 * It hangs off the root rather than off the shell below, so it carries none of
 * the app's chrome and reads nothing belonging to whoever was here last.
 */
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signin',
  component: lazyRouteComponent(loadLogonPage, 'LogonPage'),
});

/**
 * Where the guest demo's *Open ↗* lands (`itemSource.ts`, issue 773): beside
 * the logon page, outside the shell, so the page is the same signed in or not.
 */
const demoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/demo/$page',
  component: function DemoRoute() {
    return (
      <Suspense fallback={null}>
        <DemoPage page={demoRoute.useParams().page} />
      </Suspense>
    );
  },
});

/**
 * The screen for an account with no workspaces, beside the logon page rather
 * than under the shell: both are the screens that exist when there is no
 * workspace to draw the app around.
 *
 * It reads the list rather than trusting whoever sent you: hanging off the
 * root means it is outside the shell's sign-in check, so a signed-out visit
 * straight to this address would otherwise get a box whose every press is
 * refused. Reading it also answers the other direction - an account that has
 * workspaces after all is sent to one rather than invited to make its first.
 */
const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/start',
  beforeLoad: async ({ context }) => {
    const { workspaces } = await workspacesOf(context.queryClient);
    const first = workspaces[0];
    if (first) throw redirect({ to: '/w/$workspaceId', params: { workspaceId: first.id } });
  },
  component: function FirstWorkspaceRoute() {
    return (
      <Suspense fallback={null}>
        <FirstWorkspacePage />
      </Suspense>
    );
  },
});

/**
 * Everything you can only see signed in, under the app shell.
 *
 * A layout route with no path of its own: it adds the header and the tabs to
 * every address below it without appearing in any of them, which is what lets
 * the logon page sit beside them rather than inside them.
 */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  // What every address under the shell may carry, joined here because the
  // layout route is the only place one can be declared: which Item's form is
  // open (`itemForm.tsx`), and how a trip out to Microsoft and back went
  // (`connections.ts`). Both are drawn by the Layout and by the tabs, over
  // whatever page the address below resolves to.
  validateSearch: (search: Record<string, unknown>) => ({
    ...itemFormSearch(search),
    ...connectionsSearch(search),
  }),
  component: Layout,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  beforeLoad: ({ context }) => somewhereThatWorks(context.queryClient, roomForTheInbox()),
});

/**
 * A workspace with no view named: the one you were last on in it, and its first
 * dashboard when there is nothing to go on ("Add and switch dashboards", issue
 * 32).
 *
 * This address renders nothing of its own. It decides and forwards, so that the
 * address always says which view you are on and a dashboard can be linked to.
 */
export const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId',
  beforeLoad: async ({ context, params, search }) => {
    await workspaceMustExist(context.queryClient, params.workspaceId);
    const { dashboards } = await snapshotOf(context.queryClient, params.workspaceId);
    const view = viewToOpen(
      rememberedIn(browserStore(), params.workspaceId),
      dashboards,
      roomForTheInbox(),
    );
    // The search goes with it, which is what lets something outside the app
    // land on a workspace and say what happened: a connection coming back
    // from Microsoft arrives at this address, and this is the only address
    // between there and the view that draws the window (`connections.ts`).
    throw view.on === 'inbox'
      ? redirect({ to: '/w/$workspaceId/inbox', params: { workspaceId: params.workspaceId }, search })
      : redirect({
          to: '/w/$workspaceId/d/$dashboardId',
          params: { workspaceId: params.workspaceId, dashboardId: view.dashboardId },
          search,
        });
  },
});

/**
 * The workspace's Inbox as a screen of its own: what the tab in the bar opens
 * on a screen too narrow to hold the Inbox beside the dashboards. It keeps its
 * own address whatever the width, so a link made on a phone is never a dead
 * end on a desktop - where the page answers it by going to the workspace,
 * because the Inbox is already on the screen there (pages/WorkspacePage.tsx).
 */
export const inboxRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId/inbox',
  beforeLoad: async ({ context, params, preload }) => {
    await workspaceMustExist(context.queryClient, params.workspaceId);
    // The same read its two sibling routes do, and for a reason of its own:
    // the page asks whether the workspace has a dashboard to send it to, and
    // on a cold cache - a hard reload, or a link straight to this address -
    // an unread snapshot answers "none", which renders the Inbox here as well
    // as in its column.
    await snapshotOf(context.queryClient, params.workspaceId);
    // Not on a preload. `defaultPreload: 'intent'` runs this on hover, and
    // remembering a view nobody went to would mean brushing past a tab decides
    // where the workspace opens next time.
    //
    // Nor where the Inbox has a column of its own: this address does not stay
    // on screen there, and remembering a view you were sent straight off is
    // remembering somewhere you never were.
    if (!preload && !roomForTheInbox()) {
      rememberView(browserStore(), params.workspaceId, INBOX);
    }
    // Which workspace you are in, whether or not the Inbox is a view to come
    // back to here: it is what the Capture page captures against.
    if (!preload) rememberWorkspace(browserStore(), params.workspaceId);
  },
  component: WorkspacePage,
});

/**
 * One dashboard. A dashboard that is no longer there - a link from before it
 * was deleted, or one deleted in another tab - is not a dead end either: it
 * goes back to the workspace, which decides where to land all over again.
 */
export const dashboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId/d/$dashboardId',
  beforeLoad: async ({ context, params, preload }) => {
    await workspaceMustExist(context.queryClient, params.workspaceId);
    const { dashboards } = await snapshotOf(context.queryClient, params.workspaceId);
    if (!dashboards.some((d) => d.id === params.dashboardId)) {
      throw redirect({ to: '/w/$workspaceId', params: { workspaceId: params.workspaceId } });
    }
    // Not on a preload, for the reason the Inbox above is not.
    if (!preload) {
      rememberView(browserStore(), params.workspaceId, {
        on: 'dashboard',
        dashboardId: params.dashboardId,
      });
      rememberWorkspace(browserStore(), params.workspaceId);
    }
  },
  component: DashboardPage,
});

/**
 * One whiteboard Panel, opened to draw ("Whiteboard Panels: the whiteboard is a
 * pane every Dashboard carries…", issue 1917). An address of its own naming the
 * Dashboard and the Panel, so Back, a reload and *On whiteboards* land on it,
 * and nothing about being opened is stored. A Dashboard that is gone goes back
 * to the workspace, as the Dashboard's own address does; a Panel that is gone,
 * or never was a whiteboard, back to its Dashboard, here and on the read that
 * finds it gone (`WhiteboardPage`).
 */
export const whiteboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId/d/$dashboardId/whiteboard/$panelId',
  beforeLoad: async ({ context, params, preload }) => {
    await workspaceMustExist(context.queryClient, params.workspaceId);
    const { dashboards, panels } = await snapshotOf(context.queryClient, params.workspaceId);
    if (!dashboards.some((d) => d.id === params.dashboardId)) {
      throw redirect({ to: '/w/$workspaceId', params: { workspaceId: params.workspaceId } });
    }
    if (!panels.some((panel) => panel.id === params.panelId && panel.dashboardId === params.dashboardId && panelIsAWhiteboard(panel))) {
      throw redirect({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId: params.workspaceId, dashboardId: params.dashboardId } });
    }
    // The workspace opens next time on the Dashboard, not on the board opened on it: being opened is this address's alone.
    if (!preload) {
      rememberView(browserStore(), params.workspaceId, { on: 'dashboard', dashboardId: params.dashboardId });
      rememberWorkspace(browserStore(), params.workspaceId);
    }
  },
  component: WhiteboardPage,
});

/**
 * Every item of the workspace in one table. It has an address of its own, like
 * the Inbox's phone tab, so Back, a reload and a copied link land on it - and
 * so the dashboard bar has no dashboard to mark as the one you are on.
 *
 * **Opening it turns the tab on**, since going there is an explicit ask. Not on
 * a preload, which runs on hover and would switch the tab on for a brush past a
 * link.
 */
export const allItemsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId/items',
  beforeLoad: async ({ context, params, preload }) => {
    await workspaceMustExist(context.queryClient, params.workspaceId);
    await snapshotOf(context.queryClient, params.workspaceId);
    if (!preload) {
      setAllItemsTab(params.workspaceId, true);
      rememberWorkspace(browserStore(), params.workspaceId);
    }
  },
  component: AllItemsPage,
});

/*
 * There is no address for managing the dashboards, the workspaces or the
 * types. All three are windows over the workspace you are in, opened from a
 * menu (components/ManageWindow.tsx), so there is no screen to navigate to and
 * nothing to come back from - and the shell keeps its one state, which is
 * being inside a workspace.
 */

/**
 * The Workspace's snapshot, read again from the server where the copy in hand
 * does not hold the Panel an address names - a Panel made on another device
 * since this browser last read the Workspace, which the cache-first read above
 * would otherwise take for a Panel deleted. One read, and none offline, where it
 * would only wait.
 */
async function snapshotHoldingPanel(queryClient: QueryClient, workspaceId: string, panelId: string) {
  const held = await snapshotOf(queryClient, workspaceId);
  if (held.panels.some((panel) => panel.id === panelId) || isOffline()) return held;
  return changes.drawnOver(await orTheLogonPage(queryClient.fetchQuery({ ...snapshotQuery(workspaceId), staleTime: 0 })));
}

/**
 * Capture, as a screen rather than as a window over one ("Capture something
 * before you know which workspace it belongs to", issue 165).
 *
 * **Under the shell but outside every workspace**, which is what it means: what
 * it makes belongs to no workspace until somebody says so, so no workspace tab
 * is the one you are on and there is no Inbox column beside it - the Inbox it
 * lands in is whichever one you go to next. It heads itself, which is what lets
 * the band above it stay the workspace's own.
 *
 * With no workspace at all there is nowhere to capture *from*, and the screen
 * that makes one is the invitation, exactly as it is for the address above.
 */
const capturing =
  (loadView: () => Promise<unknown>) =>
  async ({ context, location }: { context: { queryClient: QueryClient }; location: { pathname: string; search: unknown } }) => {
    const { workspaces } = await workspacesOf(context.queryClient);
    // No workspace to capture from is an account with none, since every other
    // answer falls back to the first one there is (`lastVisited.ts`).
    if (!workspaceToCaptureFrom(browserStore(), workspaces)) throw redirect({ to: '/start' });
    // Only an address that names a Workspace or a Panel pays for reading it
    // (`captureOpening.ts`, issue 1445). A helper that cannot be fetched is an
    // address that opens Capture as a typed one does: it is dropped, never refused.
    const search = location.search as Record<string, unknown>;
    if (typeof search[CAPTURE_WORKSPACE] === 'string' || typeof search[CAPTURE_PANEL] === 'string') {
      const opening = await import('./captureOpening').catch(() => undefined);
      await opening?.opensFromItsAddress(
        (workspaceId, panelId) => snapshotHoldingPanel(context.queryClient, workspaceId, panelId),
        workspaces,
        location,
      );
    }
    // The view, which is fetched behind the shell (`captureForm.ts`).
    await loadView();
  };

const captureRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/capture',
  // With the forms around it, which hold both sides of the switch.
  beforeLoad: capturing(() => Promise.all([loadCaptureForms(), loadCaptureNote()])),
  component: lazyRouteComponent(loadCapturePage, 'CapturePage'),
});

/**
 * The Car view of the same page ("Capture by voice in the car", issue 730):
 * the same screen with one round button where the form is, which the Write |
 * Car switch and the installed app's *Car capture* shortcut open. /capture
 * always opens on Write.
 */
const captureCarRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/capture/car',
  beforeLoad: capturing(() => Promise.all([loadCaptureForms(), loadCarCapture()])),
  component: lazyRouteComponent(loadCapturePage, 'CapturePage'),
});

const routeTree = rootRoute.addChildren([
  signInRoute,
  demoRoute,
  startRoute,
  appRoute.addChildren([
    indexRoute,
    captureRoute,
    captureCarRoute,
    workspaceRoute,
    inboxRoute,
    dashboardRoute,
    whiteboardRoute,
    allItemsRoute,
  ]),
]);

/**
 * Try again races the server once more when the app is offline, and reads the
 * route again either way; online it is the boundary's own reset.
 */
function RouteFailure({ error, reset }: { error: unknown; reset: () => void }) {
  const router = useRouter();
  const queryClient = router.options.context.queryClient;
  return (
    <LoadFailure
      error={error}
      onRetry={() => {
        if (!isOffline()) return reset();
        void tryTheServer(queryClient).finally(() => {
          reset();
          void router.invalidate();
        });
      }}
    />
  );
}

export function createAppRouter(queryClient: QueryClient) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    // Without this the router falls back to its own ErrorComponent, which
    // prints the raw thrown error ("Failed to fetch") in unstyled markup and
    // makes an expired sign-in, a broken deployment and a stale build all look
    // identical. This boundary is only reached when there is nothing held to
    // draw from, so it may take the screen over.
    defaultErrorComponent: RouteFailure,
  });
  // An answer that comes after the failure screen is up (the late answer, or a
  // Try again that outlasted its race) ends offline, and the route is read again
  // by itself rather than left on a screen that is no longer true. Once per
  // transition, from here and not from the screen: a screen that invalidated on
  // mount would cancel the read it started.
  let wasOffline = isOffline();
  onStandingChange(() => {
    const now = isOffline();
    const failedOffline = router.state.matches.some((match) => match.error instanceof CannotBeLoadedOffline);
    if (wasOffline && !now && failedOffline) void router.invalidate();
    wasOffline = now;
  });
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
