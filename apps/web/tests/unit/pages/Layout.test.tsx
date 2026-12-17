import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { askToLand, forgetLanding } from '../../../src/landOnItem';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Layout } from '../../../src/pages/Layout';
import { A_DESK, onAScreen } from '../onAScreen';
import { creditLine } from '../../../src/credit';

/**
 * F1, and one case only. This is not a test of React's escaping, which is
 * framework mechanics and would be cut - it guards the one way Cockpit can undo
 * that escaping itself. Nothing in the codebase reaches for
 * `dangerouslySetInnerHTML` today, and this is what would go red on the day
 * something does, on the screen where every workspace name in the tenant is
 * rendered ("Workspace names are only case-insensitive in ASCII", issue 91).
 */
const A_NAME_THAT_LOOKS_LIKE_MARKUP = '<img src=x onerror=alert(1)>';

/**
 * What the person the shell is drawn for holds. `vi.mock` is hoisted above
 * everything, so the mock reads this rather than closing over a value fixed
 * before a case can set it.
 */
let signedInRole = 'user';

/** The workspace the router says is open; none, unless a case opens one. */
let openWorkspaceId: string | undefined;

/** The dashboard the router says is open. */
let openDashboardId: string | undefined;

/** The address the router says is open, which is what tells a Dashboard from *All items*. */
let pathname = '/w/a-workspace';

/** What the address carries after the path; the Teams sign-in return sets it. */
let searchParams: Record<string, string> = {};

/** Every move the shell asked the router for. */
const navigations: unknown[] = [];

// Put back after every case, so a case added later renders the shell for the
// ordinary user it reads as rather than for whichever role ran last.
afterEach(() => {
  signedInRole = 'user';
  openWorkspaceId = undefined;
  openDashboardId = undefined;
  searchParams = {};
  pathname = '/w/a-workspace';
  navigations.length = 0;
  localStorage.clear();
});

// The router itself is not under test, and `to`/`params` are its props rather
// than an anchor's, so they stop here instead of being spread onto the DOM.
// **Everything else is passed through**, which the real Link also does and this
// mock once did not: a menu entry renders its Link with `asChild`, so the role
// that makes it a menu entry arrives as a prop and a mock that dropped it made
// the entry invisible to a test looking for one.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to: _to,
    params: _params,
    ...rest
  }: {
    children?: React.ReactNode;
    to?: string;
    params?: unknown;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...rest}>{children}</a>,
  Outlet: () => null,
  useParams: () =>
    openWorkspaceId
      ? { workspaceId: openWorkspaceId, ...(openDashboardId ? { dashboardId: openDashboardId } : {}) }
      : {},
  useNavigate: () => (options: unknown) => {
    navigations.push(options);
    return Promise.resolve();
  },
  // Read by Go to panel to go back over the history entry its moves added.
  useRouter: () => ({ history: { back: () => undefined } }),
  // No item named, so the shell draws no form over itself - these cases are
  // about the chrome.
  useSearch: () => searchParams,
  // Read by the shell to know whether Capture is the page you are on. These
  // cases are inside a workspace, which is never that page.
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname } }),
}));

// Drawn once a dashboard is open, and about the Inbox rather than the chrome
// these cases look at, so they stop here rather than being fed what they read.
vi.mock('../../../src/components/InboxPanel', () => ({
  InboxChip: () => null,
  InboxHeading: () => null,
  InboxPanel: () => null,
  useInboxCount: () => null,
}));

vi.mock('../../../src/api/useServerEvents', () => ({ useServerEvents: () => undefined }));

// What Platform settings reads and changes, in the cases that open it as an admin.
vi.mock('../../../src/api/registeredUsers', () => ({
  useRegisteredUsers: () => ({ data: { users: [] }, error: null, isPending: false }),
  useAddUser: () => () => Promise.resolve({ accountReady: true }),
  useChangeUser: () => () => Promise.resolve({}),
  useSetAccess: () => () => Promise.resolve({}),
  useDeleteUser: () => () => Promise.resolve(),
}));

vi.mock('../../../src/api/queries', () => ({
  usageQuery: (days: number) => ({ queryKey: ['usage', days], queryFn: () => Promise.resolve({ days, analyticsUrl: null, named: [], guests: { perDay: [], byCountry: [], byReferrer: [] } }) }),
  accountHoldingsQuery: (userId: string) => ({ queryKey: ['accountHoldings', userId], queryFn: () => Promise.resolve({ workspaces: 0, empty: true }) }),
  // The shell draws the account's management windows over the workspace
  // (pages/Layout.tsx). They are shut here - nothing in these cases opens
  // one - but they are mounted, so the hooks they call have to answer.
  useCommand: () => ({ mutate: () => undefined, isPending: false, error: null, reset: () => undefined }),
  // Read by every control that names a change, to say why the last one did
  // not happen (api/queries.ts).
  refusalFrom: () => null,
  // Read by the sections of Settings (components/SettingsWindow.tsx).
  useConnectClaudeCode: () => ({ mutate: () => undefined, isPending: false, error: null, data: undefined, reset: () => undefined }),
  useTestClaudeCodeConnection: () => ({ mutate: () => undefined, isPending: false }),
  useCheckConnectionNow: () => ({ mutate: () => undefined, isPending: false }),
  useSendCommand: () => () => Promise.resolve({ ok: true, applied: true }),
  // Signed in, so the shell renders rather than sending itself to the logon
  // page - which is what this case needs on screen to look at. The role is
  // read per case, because what the menu offers depends on it.
  meQuery: {
    queryKey: ['me'],
    queryFn: () => Promise.resolve({ user: { id: 'user-michael', name: 'Michael', role: signedInRole } }),
  },
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () =>
      Promise.resolve({
        workspaces: [
          {
            id: 'ws-markup',
            tenantId: 'tenant',
            name: '<img src=x onerror=alert(1)>',
            color: '#6f62b5', ground: '#e3e1f2', header: '#d2cdea',
          },
        ],
      }),
  },
  // Read by the shell so a workspace that cannot be read is said once rather
  // than by each thing reading it; this case is about the tab, so it answers.
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ items: [], dashboards: [], panels: [], layouts: [], filings: [], attachments: [], agentRuns: [] }),
  }),
}));

describe('Workspace management', () => {
  // The Workspace tabs are a desk's; a phone's header names the screen instead.
  beforeEach(() => onAScreen(A_DESK));
  afterEach(() => vi.unstubAllGlobals());

  describe('a workspace name is shown as text, never as markup', () => {
    it('puts the characters in the tab and builds nothing out of them', async () => {
      const { container } = render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <Layout />
        </QueryClientProvider>,
      );

      expect(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP)).toBeVisible();
      expect(container.querySelector('img')).toBeNull();
    });
  });

  describe('the account is not offered a way to hand-write what Cockpit learns from', () => {
    it('has neither entry in the workspace’s menu', async () => {
      openWorkspaceId = 'ws-markup';
      const user = userEvent.setup();
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <Layout />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP));

      expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeVisible();
      expect(screen.queryByRole('menuitem', { name: 'What Cockpit is told' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'What Cockpit has learned' })).toBeNull();
    });
  });
});

describe('Across the app', () => {
  /** A desk-sized screen, which is where Settings is offered at all. */
  const onADesk = (matches: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  const shell = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Layout />
      </QueryClientProvider>,
    );

  describe('Settings holds the account’s connections and MCP apps, and none stays on the workspace’s menu', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      { situation: 'a desk-sized screen', desk: true },
      { situation: 'a phone-width screen', desk: false },
    ])('offers Settings… on the profile menu on $situation', async ({ desk }) => {
      onADesk(desk);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));

      expect(await screen.findByRole('menuitem', { name: 'Settings…' })).toBeVisible();
    });

    it('opens on Appearance with Connections beside it on a phone-width screen, and on Connections with Appearance first and the sections for a desk as well', async () => {
      const user = userEvent.setup();
      const sections = async (desk: boolean) => {
        onADesk(desk);
        const { unmount } = shell();
        await user.click(await screen.findByRole('button', { name: 'Profile' }));
        await user.click(await screen.findByRole('menuitem', { name: 'Settings…' }));
        const settings = await screen.findByRole('dialog', { name: 'Settings' });
        const listed = within(settings)
          .getAllByRole('button')
          .map((entry) => entry.textContent)
          .filter((name) => name !== 'Close');
        const current = settings.querySelector('[aria-current="true"]')?.textContent;
        unmount();
        return { listed, current };
      };

      expect(await sections(false)).toEqual({ listed: ['Appearance', 'Connections', 'Android widget'], current: 'Appearance' });
      expect(await sections(true)).toEqual({
        listed: ['Appearance', 'Connections', 'MCP connections', 'Follow-ups', 'Android widget'],
        current: 'Connections',
      });
    });

    it('has no Getting started entry on the profile menu, on a phone or at a desk', async () => {
      const user = userEvent.setup();
      const entries = async (desk: boolean) => {
        openWorkspaceId = desk ? 'ws-markup' : undefined;
        onADesk(desk);
        const { unmount } = shell();
        await user.click(await screen.findByRole('button', { name: 'Profile' }));
        await screen.findByRole('menuitem', { name: 'Settings…' });
        const listed = screen.getAllByRole('menuitem').map((entry) => entry.textContent);
        unmount();
        return listed;
      };

      expect(await entries(false)).not.toContain('Getting started');
      expect(await entries(true)).not.toContain('Getting started');
    });

    it('puts Settings… between who you are and Sign out', async () => {
      onADesk(true);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await screen.findByRole('menuitem', { name: 'Settings…' });

      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual([
        'Settings…',
        'Work offline',
        'Keyboard shortcuts?',
        'Sign out',
        creditLine(),
      ]);
    });

    it.each(['MCP connections', 'Manage connections…'])(
      'leaves %s off the open workspace’s “…”',
      async (entry) => {
        onADesk(true);
        openWorkspaceId = 'ws-markup';
        const user = userEvent.setup();
        shell();

        await user.click(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP));
        expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeVisible();

        expect(screen.queryByRole('menuitem', { name: entry })).toBeNull();
      },
    );

    it('opens over the workspace rather than replacing it, and gives the focus back to the profile control', async () => {
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      const user = userEvent.setup();
      const { container } = shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Settings…' }));

      const settings = await screen.findByRole('dialog', { name: 'Settings' });
      expect(within(settings).getByRole('button', { name: 'Connections' })).toHaveFocus();
      // Behind it, tab and all: queried through the DOM, because an open modal
      // hides everything behind it from assistive technology.
      expect(
        within(container.querySelector('header')!).getByText(A_NAME_THAT_LOOKS_LIKE_MARKUP),
      ).toBeInTheDocument();

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.getByRole('button', { name: 'Profile' })).toHaveFocus());
    });
  });

  describe('coming back from Microsoft reopens Settings on Connections', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      { situation: 'it connected', outcome: 'connected', said: 'Connected.' },
      { situation: 'it was refused', outcome: 'refused', said: /Nothing was stored/ },
    ])('$situation: says so, and clears the address so Back does not reopen it', async ({ outcome, said }) => {
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      searchParams = { connections: outcome };
      shell();

      const settings = await screen.findByRole('dialog', { name: 'Settings' });
      expect(await within(settings).findByText(said)).toBeVisible();
      expect(within(settings).getByRole('button', { name: 'Connections' })).toHaveFocus();
      expect(navigations).toHaveLength(1);
      const [left] = navigations as { replace: boolean; search: (was: object) => object }[];
      expect(left!.replace).toBe(true);
      expect(left!.search({ connections: outcome, item: 'i-1' })).toEqual({ item: 'i-1' });
    });

    it('opens nothing for a workspace this person cannot see, and still clears the address', async () => {
      onADesk(true);
      openWorkspaceId = 'ws-somebody-elses';
      searchParams = { connections: 'connected' };
      shell();

      await waitFor(() => expect(navigations).toHaveLength(1));
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
    });

    it('opens Settings on a phone too, whatever tour trip an earlier release left in the browser', async () => {
      onADesk(false);
      openWorkspaceId = 'ws-markup';
      searchParams = { connections: 'connected' };
      sessionStorage.setItem('cockpit-tour-trip', JSON.stringify({ connectorId: 'gmail', choice: 'star', at: 8_640_000_000_000_000 }));
      try {
        shell();

        const settings = await screen.findByRole('dialog', { name: 'Settings' });
        expect(await within(settings).findByText('Connected.')).toBeVisible();
      } finally {
        sessionStorage.clear();
      }
    });
  });

  describe('the header splits its menu into the account’s settings and who you are', () => {
    // "Give the open workspace and dashboard their own ‘…’, and
    // split the header's menu into settings and you", issue 567: the one menu
    // used to carry the account's settings and the signed-in person together,
    // which is not the same job twice.
    it('ends the open workspace’s menu with its own actions, and has no gear', async () => {
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      const user = userEvent.setup();
      shell();

      expect(screen.queryByRole('button', { name: 'Account settings' })).toBeNull();
      await user.click(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP));

      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Edit…', 'Delete', 'Show All items tab', 'Add Dashboard…', 'New Workspace…']);
    });

    it('offers the same on the open workspace’s own tab, and the account’s entries on no tab’s menu', async () => {
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      shell();

      fireEvent.contextMenu(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP));

      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual(['Edit…', 'Delete', 'Show All items tab', 'Add Dashboard…', 'New Workspace…']);
    });

    // Whether Admin joins these two is a question of role rather than of
    // where the entry lives, and is held once, below, in "User management".
    it('holds who you are behind the profile', async () => {
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));

      expect(await screen.findByText('Signed in as Michael')).toBeVisible();
      expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
    });

    it('ends the profile with the credit, below a divider under Sign out, opening Conselit in a new tab', async () => {
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      const credit = await screen.findByRole('menuitem', { name: creditLine() });

      expect(credit).toHaveAttribute('href', 'https://www.conselit.be');
      expect(credit).toHaveAttribute('target', '_blank');
      expect(credit.getAttribute('rel')).toContain('noopener');
      expect(credit.previousElementSibling).toHaveAttribute('role', 'separator');
      expect(credit.previousElementSibling!.previousElementSibling).toBe(screen.getByRole('menuitem', { name: 'Sign out' }));
      expect(credit.nextElementSibling).toBeNull();
    });

    it('shows the signed-in person’s initial on the profile control', async () => {
      shell();

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Profile' })).toHaveTextContent('M'),
      );
    });
  });
});

describe('User management', () => {
  /** A desk-sized screen, which is where Platform settings is offered at all. */
  const onADesk = (matches: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  const shell = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Layout />
      </QueryClientProvider>,
    );
  afterEach(() => vi.unstubAllGlobals());

  describe('Platform settings is offered to an admin on a desk and to nobody else', () => {
    /**
     * Hiding it is a courtesy rather than the guard - the server refuses an
     * ordinary user who reaches it (`auth/admin.ts`) - but a door that only
     * ever says no is worse than no door, which is what this holds.
     */
    it.each([
      { situation: 'an admin on a desk-sized screen', role: 'admin', desk: true, offered: true },
      { situation: 'an ordinary user on a desk-sized screen', role: 'user', desk: true, offered: false },
      { situation: 'an admin on a phone-width screen', role: 'admin', desk: false, offered: false },
    ])('offers it to $situation: $offered', async ({ role, desk, offered }) => {
      signedInRole = role;
      onADesk(desk);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      // Awaited on something that is always there, so the absent case is a
      // menu that has finished opening rather than one that has not started.
      expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeVisible();

      expect(screen.queryByRole('menuitem', { name: 'Platform settings…' }) !== null).toBe(offered);
    });

    it('puts it after Settings and before Sign out', async () => {
      signedInRole = 'admin';
      onADesk(true);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await screen.findByRole('menuitem', { name: 'Platform settings…' });

      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual([
        'Settings…',
        'Platform settings…',
        'Work offline',
        'Keyboard shortcuts?',
        'Sign out',
        creditLine(),
      ]);
    });
  });

  describe('Platform settings holds the users and the usage, and neither stays on the workspace’s menu', () => {
    it.each(['Manage users', 'Usage'])('leaves %s off the open workspace’s “…” for an admin', async (entry) => {
      signedInRole = 'admin';
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP));
      expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeVisible();

      expect(screen.queryByRole('menuitem', { name: entry })).toBeNull();
    });

    it('opens on Users with the focus on it, headed by its entry, and gives the focus back to the profile control', async () => {
      signedInRole = 'admin';
      onADesk(true);
      openWorkspaceId = 'ws-markup';
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Platform settings…' }));

      const platform = await screen.findByRole('dialog', { name: 'Platform settings' });
      await waitFor(() => expect(within(platform).getByRole('button', { name: 'Users' })).toHaveFocus());
      expect(platform.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
      expect(await within(platform).findByRole('heading', { name: 'Users' })).toBeVisible();

      await user.click(within(platform).getByRole('button', { name: 'Usage' }));
      expect(await within(platform).findByRole('heading', { name: 'Usage' })).toBeVisible();

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.getByRole('button', { name: 'Profile' })).toHaveFocus());
    });
  });
});

describe('Dashboards', () => {
  describe('Go to panel is drawn at the right of a Dashboard wherever the Inbox has room, and nowhere else', () => {
    const shell = () =>
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Layout />
        </QueryClientProvider>,
      );
    const list = () => screen.queryByRole('complementary', { name: 'Go to panel' });
    const strip = () => screen.queryByRole('button', { name: 'Open Go to panel' });
    const openADashboard = () => {
      openWorkspaceId = 'ws-markup';
      openDashboardId = 'dash-1';
    };
    const onADesk = (matches: boolean) =>
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));

    afterEach(() => vi.unstubAllGlobals());

    it('is the strip only on a Dashboard in a browser that never pressed G', async () => {
      onADesk(true);
      openADashboard();
      shell();

      expect(await screen.findByRole('button', { name: 'Open Go to panel' })).toBeInTheDocument();
      expect(list()).toBeNull();
    });

    it.each([
      { situation: 'a phone', desk: false, path: '/w/a-workspace', dashboard: true },
      { situation: 'the All items tab', desk: true, path: '/w/a-workspace/items', dashboard: false },
    ])('is not drawn on $situation', async ({ desk, path, dashboard }) => {
      onADesk(desk);
      openWorkspaceId = 'ws-markup';
      if (dashboard) openDashboardId = 'dash-1';
      pathname = path;
      shell();
      // A desk names its Workspace in the tab; a phone draws the bar.
      if (desk) await screen.findByText(A_NAME_THAT_LOOKS_LIKE_MARKUP);
      else await screen.findByRole('navigation', { name: 'Phone' });
      // And each has its own way around, not the other's.
      expect(screen.queryByRole('navigation', { name: desk ? 'Phone' : 'Workspaces' })).toBeNull();

      expect(list()).toBeNull();
      expect(strip()).toBeNull();
    });

    // Beside these cases for their `onADesk`: which control earns which tip is shortcutTip.test.tsx's, and this is the room the shell gives it.
    it.each([
      { situation: 'names its key at a desk', desk: true },
      { situation: 'names no key on a phone', desk: false },
    ])('a press on Capture $situation', async ({ desk }) => {
      const { TIPS } = await import('../../../src/components/ShortcutTip');
      onADesk(desk);
      openADashboard();
      shell();

      await userEvent.setup().click((await screen.findAllByTitle(/^Capture/))[0]!);
      // The tip is loaded on its first use, so a desk waits for it and a phone gives it the turn it would need.
      if (desk) return void (await screen.findByText(TIPS.capture));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByText(TIPS.capture)).toBeNull();
    });

    it('is shown on G, hidden on G, and still shown when the page is loaded again', async () => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      const first = shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });

      await user.keyboard('g');
      expect(list()).not.toBeNull();
      expect(strip()).toBeNull();
      first.unmount();

      const second = shell();
      expect(await screen.findByRole('complementary', { name: 'Go to panel' })).toBeInTheDocument();
      await user.keyboard('g');
      expect(strip()).not.toBeNull();
      second.unmount();

      shell();
      expect(await screen.findByRole('button', { name: 'Open Go to panel' })).toBeInTheDocument();
    });

    it('leaves the Inbox to I, and the column to G, and P does nothing', async () => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });

      await user.keyboard('p');
      expect(list()).toBeNull();

      await user.keyboard('g');
      await user.keyboard('{Escape}');
      expect(list()).toBeNull();
      await user.keyboard('i');

      expect(strip()).not.toBeNull();
      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBe('1');

      await user.keyboard('g');

      expect(list()).not.toBeNull();
      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBe('1');
      expect(localStorage.getItem('cockpit.panel-list-collapsed')).toBe('0');
    });

    it('opens a collapsed Inbox when Find asks to land on one of its Items', async () => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });
      await user.keyboard('i');
      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBe('1');

      act(() => askToLand({ itemId: 'an-item', place: { kind: 'inbox' }, focus: false }));

      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBeNull();
      act(() => forgetLanding());
    });
  });
});

describe('Shortcuts', () => {
  const shell = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Layout />
      </QueryClientProvider>,
    );
  const onADesk = (matches: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  const openADashboard = () => {
    openWorkspaceId = 'ws-markup';
    openDashboardId = 'dash-1';
  };
  const list = () => screen.queryByRole('complementary', { name: 'Go to panel' });
  const windowOfKeys = () => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' });
  /** What the page has put on it besides the shell: the Item form docked, or a window over it. */
  const onThePage: HTMLElement[] = [];
  const putUp = (role: string, docked: boolean) => {
    const made = document.body.appendChild(document.createElement('div'));
    made.setAttribute('role', role);
    if (docked) made.setAttribute('data-docked-form', '');
    made.append(document.createElement('button'));
    onThePage.push(made);
    return made.querySelector('button')!;
  };
  const putUpAField = () => {
    const box = document.body.appendChild(document.createElement('input'));
    box.setAttribute('aria-label', 'A box');
    onThePage.push(box);
    return box;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const made of onThePage.splice(0)) made.remove();
  });

  describe('the docked Item form never holds back a page key; a field, a menu, a modal form or a dialog does', () => {
    it('lets I collapse the Inbox from the page and from a button inside the form', async () => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });
      const insideTheForm = putUp('dialog', true);

      await user.keyboard('i');
      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBe('1');

      insideTheForm.focus();
      await user.keyboard('i');
      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBeNull();
    });

    // F is the same listener as G, asking for the other mode.
    it('lets G open Go to panel from the page and from a button inside the form', async () => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });
      const insideTheForm = putUp('dialog', true);

      await user.keyboard('g');
      expect(list()).not.toBeNull();
      // The box holds the keys once shown: out of it, G hides the column.
      await user.click(document.body);
      await user.keyboard('g');
      expect(list()).toBeNull();

      insideTheForm.focus();
      await user.keyboard('g');
      expect(list()).not.toBeNull();
    });

    it.each([
      { situation: 'a modal form', role: 'dialog', docked: false },
      { situation: 'a dialog over the docked form', role: 'dialog', docked: false, alsoDocked: true },
      { situation: 'a row menu over the docked form', role: 'menu', docked: false, alsoDocked: true },
    ])('holds back I, G and F under $situation', async ({ role, docked, alsoDocked }) => {
      onADesk(true);
      openADashboard();
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Open Go to panel' });
      if (alsoDocked) putUp('dialog', true);
      putUp(role, docked);

      await user.keyboard('igf');

      expect(localStorage.getItem('cockpit.inbox-collapsed')).toBeNull();
      expect(list()).toBeNull();
      expect(screen.queryByRole('complementary', { name: 'Find item' })).toBeNull();
    });
  });

  describe('? opens the Keyboard shortcuts window under the same guards as I', () => {
    it.each([
      { situation: 'from the page', docked: false, keys: '?' },
      { situation: 'with a form docked', docked: true, keys: '?' },
      { situation: 'typed with Shift held', docked: false, keys: '{Shift>}?{/Shift}' },
    ])('opens it $situation', async ({ docked, keys }) => {
      onADesk(true);
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Profile' });
      if (docked) putUp('dialog', true);

      await user.keyboard(keys);

      expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    });

    it('does not open a second one with the window already open', async () => {
      onADesk(true);
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Profile' });
      await user.keyboard('?');
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });

      await user.keyboard('??');

      expect(screen.getAllByRole('dialog')).toHaveLength(1);
    });

    it.each([
      { situation: 'in a field', press: async (user: ReturnType<typeof userEvent.setup>) => {
        const box = putUpAField();
        await user.click(box);
        await user.keyboard('?');
      } },
      { situation: 'under a dialog', press: async (user: ReturnType<typeof userEvent.setup>) => {
        putUp('dialog', false);
        await user.keyboard('?');
      } },
      { situation: 'with Ctrl held', press: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Control>}?{/Control}') },
      { situation: 'with Alt held', press: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Alt>}?{/Alt}') },
      { situation: 'with ⌘ held', press: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Meta>}?{/Meta}') },
      { situation: 'held down as a repeat', press: async () => {
        fireEvent.keyDown(document.body, { key: '?', repeat: true });
      } },
    ])('does nothing $situation', async ({ press }) => {
      onADesk(true);
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Profile' });

      await press(user);

      expect(windowOfKeys()).toBeNull();
    });

    it('does nothing on a phone, which has no keys', async () => {
      onADesk(false);
      const user = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Profile' });

      await user.keyboard('?');

      expect(windowOfKeys()).toBeNull();
    });

    it.each([
      { way: 'Esc', close: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
      { way: '✕', close: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Close' })) },
      // The scrim is the window's sibling: the one thing outside it that takes a press while it is open.
      { way: 'a press outside', close: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('dialog').previousElementSibling!) },
    ])('closes with $way, and the focus goes back to what had it', async ({ close }) => {
      onADesk(true);
      const user = userEvent.setup();
      shell();
      const hadIt = putUp('region', false);
      hadIt.focus();
      await user.keyboard('?');
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });

      await close(user);

      await waitFor(() => expect(windowOfKeys()).toBeNull());
      expect(hadIt).toHaveFocus();
    });
  });

  describe('the profile menu carries Keyboard shortcuts with a ? cap at a desk, and a phone does not', () => {
    it('puts it directly before Sign out, and choosing it opens the window', async () => {
      onADesk(true);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      const entries = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      expect(entries.indexOf('Keyboard shortcuts?')).toBe(entries.indexOf('Sign out') - 1);
      const entry = screen.getByRole('menuitem', { name: 'Keyboard shortcuts?' });
      expect(within(entry).getByText('?').tagName).toBe('KBD');

      await user.click(entry);

      expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Profile' })).toHaveFocus());
    });

    it('is absent on a phone', async () => {
      onADesk(false);
      const user = userEvent.setup();
      shell();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeVisible();

      expect(screen.queryByRole('menuitem', { name: /Keyboard shortcuts/ })).toBeNull();
    });
  });
});