import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NEUTRAL_GROUND, WORKSPACE_THEMES } from '@cockpit/shared';
import { changes } from '../../../src/api/changes';
import { sendCommand } from '../../../src/api/client';
import { Layout } from '../../../src/pages/Layout';
import { litForChrome } from '../../../src/chrome';
import { WHEN_TO_MAKE_ONE } from '../../../src/whatThingsAre';

/**
 * What the shell is painted in, and which surface gets which color.
 *
 * F1: which element carries which color is component rendering, and a browser
 * proves nothing extra about it. That the colors are recognisable *at a glance*
 * is the claim a browser is for, and it is covered by the end-to-end workspace
 * walk rather than by a second opinion here.
 *
 * The Dashboard strip is stubbed, so this is about what the shell draws
 * around it rather than about what that component then does - which is tested
 * where it lives, in tests/unit/components/DashboardBar.test.tsx.
 */

const VIOLET = WORKSPACE_THEMES[0]!;
const BLUE = WORKSPACE_THEMES[1]!;
const TEAL = WORKSPACE_THEMES[3]!;

/**
 * The surfaces the Violet workspace was wearing before the page went neutral -
 * what a browser holding a stored copy of a workspace from an older release
 * still has.
 */
type Surfaces = { bar: string; ground: string; header: string };
const AN_OLDER_PALETTE: Surfaces = { bar: '#211d37', ground: '#edebf7', header: '#18152b' };

const params: { workspaceId?: string } = {};
/** What the two workspaces are wearing, so a case can hand them older colours. */
const VIOLET_SURFACES: Surfaces = { bar: VIOLET.bar, ground: VIOLET.ground, header: VIOLET.header };
const wearing: { violet: Surfaces } = { violet: VIOLET_SURFACES };

vi.mock('@tanstack/react-router', () => ({
  // The rest is passed on, because a tab is a `Link` rendered `asChild` by its
  // menu, and what makes it open that menu arrives as props from Radix.
  Link: ({
    children,
    to: _to,
    params: _params,
    state: _state,
    ...rest
  }: {
    children?: React.ReactNode;
    to?: unknown;
    params?: unknown;
    state?: unknown;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...rest}>{children}</a>,
  Outlet: () => null,
  useParams: () => params,
  useNavigate: () => () => Promise.resolve(),
  // No item named, so the shell draws no form over itself - these cases are
  // about the chrome.
  useSearch: () => ({}),
  // Read by the shell to know whether Capture is the page you are on. These
  // cases are inside a workspace, which is never that page.
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: '/w/a-workspace' } }),
}));

vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  sendCommand: vi.fn(),
}));

vi.mock('../../../src/api/useServerEvents', () => ({ useServerEvents: () => undefined }));

vi.mock('../../../src/components/DashboardBar', () => ({
  DashboardBar: () => <div data-testid="dashboard-strip" />,
}));

// The column itself is not what these cases are about; its heading is, because
// the shell is what puts that in the band and names the column by it. The stub
// renders the id it is handed, which is the whole of the wiring under test.
vi.mock('../../../src/components/InboxPanel', () => ({
  InboxPanel: () => null,
  useInboxCount: () => null,
  InboxHeading: ({ id }: { id?: string }) => <h2 id={id}>Inbox</h2>,
}));

vi.mock('../../../src/api/queries', () => ({
  // The types window the shell now draws over the workspace reads them
  // (pages/Layout.tsx). It is shut in these cases, but it is mounted.
  // The shell draws the account's management windows over the workspace
  // (pages/Layout.tsx). They are shut here - nothing in these cases opens
  // one - but they are mounted, so the hooks they call have to answer.
  useCommand: () => ({ mutate: () => undefined, isPending: false, error: null, reset: () => undefined }),
  // Read by every control that names a change, to say why the last one did
  // not happen (api/queries.ts).
  refusalFrom: () => null,
  useSendCommand: () => () => Promise.resolve({ ok: true, applied: true }),
  meQuery: {
    queryKey: ['me'],
    queryFn: () => Promise.resolve({ user: { id: 'user-michael', name: 'Michael' } }),
  },
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () =>
      Promise.resolve({
        workspaces: [
          {
            id: 'ws-violet',
            tenantId: 'tenant',
            name: 'Violet workspace',
            color: VIOLET.tint,
            ...wearing.violet,
          },
          {
            id: 'ws-blue',
            tenantId: 'tenant',
            name: 'Blue workspace',
            color: BLUE.tint,
            bar: BLUE.bar,
            ground: BLUE.ground,
            header: BLUE.header,
          },
          {
            id: 'ws-teal',
            tenantId: 'tenant',
            name: 'Teal workspace',
            color: TEAL.tint,
            bar: TEAL.bar,
            ground: TEAL.ground,
            header: TEAL.header,
          },
        ],
      }),
  },
  // Read by the shell so a workspace that cannot be read is said once rather
  // than by each thing reading it; these cases are about color, so it answers.
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ items: [], dashboards: [] }),
  }),
}));

/**
 * The shell, with whichever workspace `params` currently says you are in.
 *
 * Queries go through `within(container)` rather than through `screen`, because
 * one case renders the shell twice to compare two workspaces and a document
 * with two shells in it makes every global query ambiguous.
 */
async function theShell(screenIs: 'desk' | 'phone' = 'desk') {
  // The Workspace tabs are a desk's: a phone's header names the screen instead.
  if (screenIs === 'desk') withRoomForTheInbox();
  const { container, unmount } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Layout />
    </QueryClientProvider>,
  );
  // Nothing paints the workspaces until the list has arrived.
  if (screenIs === 'desk') await within(container).findByText('Blue workspace');
  else await within(container).findByRole('navigation', { name: 'Phone' });
  return { container, unmount, tab: (name: string) => within(container).getByText(name).closest('a') };
}

/** The color an element is filled with, as the browser reports it back. */
function filledWith(element: Element | null | undefined): string {
  return (element as HTMLElement | null)?.style.backgroundColor ?? '';
}

/** `#rrggbb` in the form a style property comes back as. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

/** A screen wide enough for the Inbox to be a column beside the dashboards. */
function withRoomForTheInbox() {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  delete params.workspaceId;
  wearing.violet = VIOLET_SURFACES;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Workspace management', () => {
  /**
   * A workspace is the one thing somebody has to understand before anything
   * else makes sense, and the way to make one was two presses inside a menu -
   * so the sentence that says what one is sat behind a door nobody new would
   * open. That the shared question can carry an explanation at all is proved on
   * the question (components/NameQuestion.test.tsx); what belongs here is that
   * the strip offers the control and hands it the words about a workspace.
   */
  describe('the question that makes a workspace says when to make one and offers Show me', () => {
    it('offers New Workspace… from a tab’s menu, and describes the dialog with the line', async () => {
      const user = userEvent.setup();
      params.workspaceId = 'ws-blue';
      const { tab } = await theShell();

      fireEvent.contextMenu(tab('Blue workspace')!);
      await user.click(await screen.findByRole('menuitem', { name: 'New Workspace…' }));

      // Against the sentence and against it saying anything at all: an emptied
      // constant renders no description, which would otherwise match an
      // expectation that is itself the empty string.
      expect(WHEN_TO_MAKE_ONE.workspace).not.toBe('');
      expect(screen.getByRole('dialog')).toHaveAccessibleDescription(WHEN_TO_MAKE_ONE.workspace);
      expect(screen.getByRole('button', { name: /Show me how Cockpit is organised/ })).toBeVisible();
    });
  });

  describe('the workspace you are in paints the header’s stripe and the accent, and the page stays neutral', () => {
    it('marks the tab you are on with the accent’s tint, and leaves the others as plain text', async () => {
      params.workspaceId = 'ws-blue';

      const { tab } = await theShell();

      expect(tab('Blue workspace')).toHaveClass('bg-accent-tint', 'text-accent-deep');
      expect(tab('Violet workspace')).not.toHaveClass('bg-accent-tint');
      // No fill of its own: the colour is the stylesheet's, drawn in the accent the shell sets.
      expect(filledWith(tab('Blue workspace'))).toBe('');
    });

    it('draws the header as a card with the workspace’s tint as its top stripe, and no band of its own', async () => {
      withRoomForTheInbox();
      params.workspaceId = 'ws-blue';

      const { container } = await theShell();

      const header = container.querySelector('header') as HTMLElement;
      expect(header).toHaveClass('bg-card');
      expect(header.style.borderTopColor).toBe(rgb(BLUE.tint));
      // At a desk the Dashboards share the header's row, so nothing is drawn under it.
      expect(container.querySelector('[data-band]')).toBeNull();
      expect(header.contains(within(container).getByTestId('dashboard-strip'))).toBe(true);
    });

    /** What the shell wears, as it is actually painted: the page, the band, the tab and the accent. */
    const worn = async (workspaceId: string, name: string) => {
      params.workspaceId = workspaceId;
      const { container, unmount, tab } = await theShell();
      const shell = container.firstElementChild as HTMLElement;
      const worn = {
        page: filledWith(shell),
        stripe: (container.querySelector('header') as HTMLElement).style.borderTopColor,
        tabIsOn: tab(name)!.classList.contains('bg-accent-tint'),
        accent: shell.style.getPropertyValue('--color-accent'),
        deepAccent: shell.style.getPropertyValue('--color-accent-deep'),
        onAccent: shell.style.getPropertyValue('--color-on-accent'),
      };
      unmount();
      return worn;
    };

    it('repaints the stripe and the accent when the workspace changes, and leaves the page alone', async () => {
      const violet = await worn('ws-violet', 'Violet workspace');
      const blue = await worn('ws-blue', 'Blue workspace');

      expect(violet).toMatchObject({
        stripe: rgb(VIOLET.tint),
        tabIsOn: true,
        accent: VIOLET.tint,
        deepAccent: VIOLET.deep,
        onAccent: VIOLET.onAccent,
      });
      expect(blue).toMatchObject({
        stripe: rgb(BLUE.tint),
        tabIsOn: true,
        accent: BLUE.tint,
        deepAccent: BLUE.deep,
        onAccent: BLUE.onAccent,
      });
      for (const shell of [violet, blue]) {
        expect(shell.page).toBe(rgb(NEUTRAL_GROUND));
      }
    });

    it('paints the stripe and the accent in a colour picked and not yet answered', async () => {
      let answer = () => {};
      vi.mocked(sendCommand).mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve({ ok: true, applied: true }))),
      );
      const picked = changes.enqueue({
        name: 'set_workspace_theme',
        payload: {
          commandId: 'c-teal',
          issuedAt: '2026-10-21T09:00:00.000Z',
          workspaceId: 'ws-blue',
          color: TEAL.tint,
          bar: TEAL.bar,
          ground: TEAL.ground,
          header: TEAL.header,
        },
      });

      const shell = await worn('ws-blue', 'Blue workspace');
      answer();
      await picked;
      changes.forgetAnswered();

      expect(shell).toMatchObject({ stripe: rgb(TEAL.tint), accent: TEAL.tint, deepAccent: TEAL.deep });
    });

    it('paints a workspace wearing colours the palette no longer has in the theme its tint belongs to', async () => {
      // A browser opening on a stored copy from before the page went neutral, or
      // a workspace whose tint was never in the palette at all.
      wearing.violet = AN_OLDER_PALETTE;

      const shell = await worn('ws-violet', 'Violet workspace');

      expect(shell).toMatchObject({
        page: rgb(NEUTRAL_GROUND),
        stripe: rgb(VIOLET.tint),
        accent: VIOLET.tint,
      });
    });

    it('paints in the default theme where there is no workspace to be in, rather than in nothing', async () => {
      // Capture is the screen under the shell that is in no workspace.
      const { container } = await theShell();
      const shell = container.firstElementChild as HTMLElement;

      expect(filledWith(shell)).toBe(rgb(NEUTRAL_GROUND));
      expect(shell.style.getPropertyValue('--color-accent')).toBe(VIOLET.tint);
      expect(shell.style.getPropertyValue('--color-accent-deep')).toBe(VIOLET.deep);
      expect(within(container).queryByTestId('dashboard-strip')).not.toBeInTheDocument();
    });

    it('draws the logo as four squares, the fourth in the workspace’s tint and the other three in the strong ink, and the default tint outside any workspace', async () => {
      params.workspaceId = 'ws-teal';
      const inTeal = await theShell();
      const squares = [...inTeal.container.querySelectorAll('header svg rect')];
      expect(squares).toHaveLength(4);
      expect(squares.slice(0, 3).map((square) => square.getAttribute('class'))).toEqual(Array(3).fill('fill-ink-strong'));
      expect(squares[3]).toHaveAttribute('fill', litForChrome(TEAL.tint));
      inTeal.unmount();

      delete params.workspaceId;
      const outside = await theShell();
      expect(outside.container.querySelector('[data-logo-dot]')).toHaveAttribute('fill', litForChrome(VIOLET.tint));
    });

    it('writes button text in dark ink in Teal and keeps it near-white in the default theme', async () => {
      const teal = await worn('ws-teal', 'Teal workspace');
      const violet = await worn('ws-violet', 'Violet workspace');

      expect(teal.onAccent).toBe(TEAL.onAccent);
      expect(violet.onAccent).toBe(VIOLET.onAccent);
      expect(teal.onAccent).not.toBe(violet.onAccent);
    });
  });

  describe('the Inbox is headed at the top of its own column, under Capture', () => {
    // F1: where the heading is drawn and what it names are the shell's own
    // arrangement. How many items it counts is the Inbox's, and is asked in
    // tests/unit/components/InboxPanel.test.tsx.
    it('puts the name in the column under the Capture button, and names the column with it', async () => {
      withRoomForTheInbox();
      params.workspaceId = 'ws-blue';

      const { container } = await theShell();

      const column = within(container).getByRole('complementary', { name: 'Inbox' });
      const heading = within(column).getByRole('heading', { name: 'Inbox' });
      const capture = within(column).getByRole('button', { name: /^Capture/ });

      // Capture first, then the Inbox: left to right the screen reads Capture, Inbox, Panels.
      expect(capture.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // And the heading is what the column answers to, rather than a label of
      // its own that could drift from the words on screen.
      expect(column.getAttribute('aria-labelledby')).toBe(heading.id);
    });

    it('draws no column and no heading where there is no room for one', async () => {
      // A phone: the Inbox is a tab in the bar opening a screen of its own, and
      // that screen carries its own name.
      params.workspaceId = 'ws-blue';

      const { container } = await theShell('phone');

      expect(within(container).queryByRole('heading', { name: 'Inbox' })).toBeNull();
      expect(within(container).queryByRole('complementary')).toBeNull();
    });
  });
});
