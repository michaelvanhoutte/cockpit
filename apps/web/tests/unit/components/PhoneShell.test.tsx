import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { PhoneShell } from '../../../src/components/PhoneShell';
import { PhoneTitle } from '../../../src/components/PhoneDashboards';
import type { PanelListing } from '../../../src/panelList';
import { phoneFocused, setPhoneFocus } from '../../../src/phoneFocus';
import { setDashboardsSheet } from '../../../src/phoneSheet';
import { publishItemPage, type ItemPage } from '../../../src/phoneItemPage';

/**
 * F1/C: what the phone's bar, header name, Dashboards sheet and Find draw from
 * the Workspace's held copy, and what a press on each does ("Phone shell: the
 * bottom bar, the Dashboards sheet and Find", issue 2328). How Find groups is
 * tests/unit/phoneFind.test.ts; that the bar sits in the same place on every
 * screen and a tap on a found Item opens it in a browser is
 * tests/e2e/phone-shell.test.ts, which needs a layout engine.
 */
const held = vi.hoisted(() => ({
  opened: [] as string[],
  navigated: [] as unknown[],
  named: [] as string[],
  chosen: [] as string[],
  snapshots: {} as Record<string, unknown>,
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    search: _search,
    state: _state,
    ...rest
  }: { children?: React.ReactNode; to: string; params?: Record<string, string>; search?: unknown; state?: unknown } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? '')} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => (to: unknown) => {
    held.navigated.push(to);
    return Promise.resolve();
  },
}));

vi.mock('../../../src/components/AddDashboard', () => ({
  NewDashboardQuestion: ({ open, workspaceId, onClose }: { open: boolean; workspaceId: string; onClose: () => void }) =>
    open ? (
      <div role="dialog" aria-label="Name the new Dashboard">
        {workspaceId}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    ) : null,
}));

// The desk tab's menu is `useWorkspaceActions`'s, tested through WorkspaceTabs; here only what the sheet does with it.
vi.mock('../../../src/components/useWorkspaceActions', () => ({
  useWorkspaceActions: () => ({
    entriesFor: (ws: { id: string; name: string }) => [
      { label: 'Edit…', indented: true, onSelect: () => held.chosen.push(`Edit ${ws.id}`) },
      { label: 'Delete', indented: true, destructive: true, onSelect: () => held.chosen.push(`Delete ${ws.id}`) },
      { label: 'Show All items tab', indented: true, keepsFocus: true, onSelect: () => held.chosen.push(`All items ${ws.id}`) },
      { label: 'New Workspace…', separatorBefore: true, onSelect: () => held.chosen.push('New Workspace') },
    ],
    startMaking: (what: string) => held.chosen.push(`make ${what}`),
    dialogs: null,
  }),
}));

vi.mock('../../../src/components/InboxPanel', () => ({ useInboxCount: () => 3 }));

vi.mock('../../../src/itemForm', () => ({
  useOpenItem: () => (itemId: string) => held.opened.push(itemId),
  keepingTheOpenItem: undefined,
}));

vi.mock('../../../src/api/useWorkspaces', () => ({
  useWorkspaces: () => ({
    data: {
      workspaces: [
        { id: 'work', name: 'Work', color: 'violet' },
        { id: 'home', name: 'Home', color: 'teal' },
      ],
    },
  }),
}));

vi.mock('../../../src/api/queries', () => ({
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => {
      held.named.push(workspaceId);
      return Promise.resolve(held.snapshots[workspaceId]);
    },
  }),
}));

function anItem(id: string, title: string) {
  return { id, title, description: null, nextAction: null, sender: null, completedAt: null, updatedAt: '2026-08-31T08:00:00.000Z' };
}

/** Work has Today (Plan, Urgent) and Later (Review); Home has Chores (Bins). */
function theSnapshots() {
  held.snapshots = {
    work: {
      items: [anItem('rent', 'Pay the rent'), anItem('rentcar', 'Rent a car'), anItem('mail', 'Answer mail')],
      dashboards: [
        { id: 'today', name: 'Today' },
        { id: 'later', name: 'Later' },
      ],
      panels: [
        { id: 'plan', dashboardId: 'today', name: 'Plan', kind: 'items' },
        { id: 'urgent', dashboardId: 'today', name: 'Urgent', kind: 'items' },
        { id: 'review', dashboardId: 'later', name: 'Review', kind: 'items' },
      ],
      filings: [
        { itemId: 'rent', panelId: 'plan', position: 0 },
        { itemId: 'rentcar', panelId: 'review', position: 0 },
        { itemId: 'mail', panelId: 'urgent', position: 0 },
      ],
      layouts: [],
      attachments: [],
      agentRuns: [],
    },
    home: {
      items: [],
      dashboards: [{ id: 'chores', name: 'Chores' }],
      panels: [{ id: 'bins', dashboardId: 'chores', name: 'Bins', kind: 'items' }],
      filings: [],
      layouts: [],
      attachments: [],
      agentRuns: [],
    },
  } as unknown as Record<string, WorkspaceSnapshot>;
}

function aListing(dashboardId: string, jumpTo = vi.fn()): PanelListing {
  return {
    dashboardId,
    jumpTo,
    rows: [dashboardId === 'today' ? [{ panelId: 'plan', title: 'Plan', count: 1, hidden: false }] : [{ panelId: 'review', title: 'Review', count: 1, hidden: false }]],
  };
}

type Where = { dashboardId?: string; onCapture?: boolean; workspaceId?: string; listing?: PanelListing | null };

function shell(where: Where = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const at = (next: Where) => (
    <QueryClientProvider client={client}>
      <PhoneShell
        workspaceId={next.workspaceId ?? 'work'}
        dashboardId={next.dashboardId}
        onCapture={next.onCapture ?? false}
        onAllItems={false}
        unsent={0}
        listing={next.listing ?? null}
      />
      <PhoneTitle workspaceId={next.workspaceId ?? 'work'} dashboardId={next.dashboardId} title="Inbox" />
    </QueryClientProvider>
  );
  const view = render(at(where));
  return { ...view, redraw: (next: Where) => view.rerender(at(next)) };
}

const bar = () => screen.getByRole('navigation', { name: 'Phone' });
const find = () => screen.queryByRole('dialog', { name: 'Find' });
const sheet = () => screen.queryByRole('dialog', { name: 'Dashboards' });

beforeEach(() => {
  held.opened = [];
  held.navigated = [];
  held.named = [];
  held.chosen = [];
  theSnapshots();
});

afterEach(() => {
  act(() => publishItemPage(null));
  act(() => setPhoneFocus(null));
  act(() => setDashboardsSheet(false));
  cleanup();
});

describe('Phone shell', () => {
  describe('the bar names Capture, Inbox, Dashboard and Find, in that order', () => {
    it('reads left to right as the work flows, with the Inbox count and where each goes', async () => {
      shell({ dashboardId: 'today' });

      const entries = [...bar().querySelectorAll('a, button')];
      expect(entries.map((entry) => entry.textContent?.replace(/[+⌂▦⌕\d]/g, ''))).toEqual(['Capture', 'Inbox', 'Dashboard', 'Find']);
      expect(within(bar()).getByRole('link', { name: /Inbox/ })).toHaveTextContent('3');
      expect(within(bar()).getByRole('link', { name: /Capture/ })).toHaveAttribute('href', '/capture');
      expect(within(bar()).getByRole('link', { name: /Inbox/ })).toHaveAttribute('href', '/w/work/inbox');
    });

    it('goes to the Workspace’s first Dashboard from the Inbox, never to a remembered Inbox', async () => {
      shell({});

      expect(await within(bar()).findByRole('link', { name: /Dashboard/ })).toHaveAttribute('href', '/w/work/d/today');
    });
  });

  describe('the header’s name and the bar’s Dashboard open the sheet on a Dashboard alone', () => {
    it('opens the sheet from the Dashboard’s name, listing its Dashboards with their Panel counts and a ✓ on the open one', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });

      await user.click(await screen.findByRole('button', { name: /Today/ }));

      const open = within(sheet()!);
      const today = open.getByRole('link', { name: /Today/ });
      expect(today).toHaveTextContent('2 Panels');
      expect(today).toHaveTextContent('✓');
      expect(today).toHaveAttribute('aria-current', 'page');
      const later = open.getByRole('link', { name: /Later/ });
      expect(later).toHaveTextContent('1 Panel');
      expect(later).not.toHaveTextContent('✓');
    });

    it('opens it from Dashboard in the bar while on a Dashboard, and goes to the Dashboard from the Inbox with no sheet', async () => {
      const user = userEvent.setup();
      const { unmount } = shell({ dashboardId: 'today' });
      await screen.findByRole('button', { name: /Today/ });

      await user.click(within(bar()).getByRole('link', { name: /Dashboard/ }));
      expect(sheet()).not.toBeNull();

      unmount();
      act(() => setDashboardsSheet(false));
      shell({});
      const dashboard = await within(bar()).findByRole('link', { name: /Dashboard/ });
      fireEvent.click(dashboard);
      expect(sheet()).toBeNull();
    });

    it('closes the sheet on Close and leaves the Dashboard as it was', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));

      await user.click(within(sheet()!).getByRole('button', { name: 'Close' }));

      expect(sheet()).toBeNull();
      expect(held.navigated).toEqual([]);
    });

    it('closes when a Dashboard is chosen', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));

      await user.click(within(sheet()!).getByRole('link', { name: /Later/ }));

      expect(sheet()).toBeNull();
    });

    it('lists another Workspace’s Dashboards from a chip, reading that Workspace once', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));
      expect(held.named).not.toContain('home');

      await user.click(within(sheet()!).getByRole('tab', { name: 'Home' }));

      const chores = await within(sheet()!).findByRole('link', { name: /Chores/ });
      expect(chores).toHaveAttribute('href', '/w/home/d/chores');
      expect(chores).not.toHaveTextContent('✓');
      expect(held.named.filter((one) => one === 'home')).toHaveLength(1);
    });

    it('opens the name question for a new Dashboard in the Workspace shown', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));

      await user.click(within(sheet()!).getByRole('tab', { name: 'Home' }));
      await user.click(within(sheet()!).getByRole('button', { name: /New Dashboard/ }));

      // The sheet is modal, so a dialog opened beside it is looked for past what it hides.
      expect(await screen.findByRole('dialog', { name: 'Name the new Dashboard', hidden: true })).toHaveTextContent('home');
    });
  });

  describe('the sheet keeps what the Workspace tab’s menu did', () => {
    it('carries the menu on the shown Workspace’s ⋯, acting on that Workspace, and closes for an entry that opens a window', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));
      await user.click(within(sheet()!).getByRole('tab', { name: 'Home' }));

      await user.click(within(sheet()!).getByRole('button', { name: 'Actions for Home' }));
      expect(await screen.findByRole('menuitem', { name: 'Show All items tab' })).toBeVisible();
      await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));

      expect(held.chosen).toEqual(['Edit home']);
      expect(sheet()).toBeNull();
    });

    it('leaves the sheet open for an entry that only switches something', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));

      await user.click(within(sheet()!).getByRole('button', { name: 'Actions for Work' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Show All items tab' }));

      expect(held.chosen).toEqual(['All items work']);
      expect(sheet()).not.toBeNull();
    });

    it('ends the chips with + New Workspace, which closes the sheet and asks for one', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(await screen.findByRole('button', { name: /Today/ }));

      await user.click(within(sheet()!).getByRole('button', { name: '+ New Workspace' }));

      expect(held.chosen).toEqual(['make workspace']);
      expect(sheet()).toBeNull();
    });
  });

  describe('Find is a whole screen over everything but the bar', () => {
    it('opens on Items, saying what to type, with no desk explanation', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });

      await user.click(within(bar()).getByRole('button', { name: /Find/ }));

      expect(within(find()!).getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true');
      expect(within(find()!).getByText('Type a word from the Item.')).toBeVisible();
      expect(within(bar()).getByRole('button', { name: /Find/ })).toHaveClass('text-accent');
    });

    it('groups the Items that match, this Dashboard’s first, and says so when none match', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));

      await user.type(within(find()!).getByRole('searchbox'), 'rent');

      const headings = within(find()!).getAllByRole('heading').map((one) => one.textContent);
      expect(headings).toEqual(['On this Dashboard', 'Other Dashboards']);
      expect(within(find()!).getAllByRole('button').map((one) => one.textContent).filter((text) => /rent|car/i.test(text ?? ''))).toEqual([
        'Pay the rentPlan',
        'Rent a carLater ▸ Review',
      ]);

      await user.clear(within(find()!).getByRole('searchbox'));
      await user.type(within(find()!).getByRole('searchbox'), 'zzz');
      expect(within(find()!).getByText('No open Item says “zzz”.')).toBeVisible();
      expect(within(find()!).queryByRole('heading')).toBeNull();
    });

    it('closes and opens the Item that was tapped', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      await user.type(within(find()!).getByRole('searchbox'), 'rent');

      await user.click(within(find()!).getByRole('button', { name: /Rent a car/ }));

      expect(find()).toBeNull();
      expect(held.opened).toEqual(['rentcar']);
    });

    it('lists the Panels by Dashboard on its Panels tab, and says so when none is called that', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      await user.click(within(find()!).getByRole('tab', { name: 'Panels' }));

      await user.type(within(find()!).getByRole('searchbox'), 'r');

      expect(within(find()!).getAllByRole('heading').map((one) => one.textContent)).toEqual(['Today', 'Later']);
      await user.type(within(find()!).getByRole('searchbox'), 'zzz');
      expect(within(find()!).getByText('No Panel is called “rzzz”.')).toBeVisible();
    });

    it('goes to a Panel of this Dashboard by jumping to it, with Find closed', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      shell({ dashboardId: 'today', listing: aListing('today', jumpTo) });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      await user.click(within(find()!).getByRole('tab', { name: 'Panels' }));

      await user.click(within(find()!).getByRole('button', { name: 'Plan' }));

      expect(find()).toBeNull();
      expect(jumpTo).toHaveBeenCalledWith('plan');
      expect(held.navigated).toEqual([]);
    });

    it('opens another Dashboard for a Panel on it, and jumps once that Dashboard’s board has drawn', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      const { redraw } = shell({ dashboardId: 'today', listing: aListing('today') });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      await user.click(within(find()!).getByRole('tab', { name: 'Panels' }));

      await user.click(within(find()!).getByRole('button', { name: 'Review' }));

      expect(find()).toBeNull();
      expect(held.navigated).toEqual([{ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId: 'work', dashboardId: 'later' } }]);
      expect(jumpTo).not.toHaveBeenCalled();
      redraw({ dashboardId: 'later', listing: aListing('later', jumpTo) });
      expect(jumpTo).toHaveBeenCalledWith('review');
    });

    it('closes on Close, and when any other place in the bar is tapped', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      await user.click(within(find()!).getByRole('button', { name: 'Close' }));
      expect(find()).toBeNull();

      await user.click(within(bar()).getByRole('button', { name: /Find/ }));
      expect(find()).not.toBeNull();
      await user.click(within(bar()).getByRole('link', { name: /Inbox/ }));
      expect(find()).toBeNull();
    });

    it('opens no sheet from Dashboard in the bar while Find is over a Dashboard, only shows the Dashboard', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await user.click(within(bar()).getByRole('button', { name: /Find/ }));

      await user.click(within(bar()).getByRole('link', { name: /Dashboard/ }));

      expect(find()).toBeNull();
      expect(sheet()).toBeNull();
    });
  });
  describe('a Panel opened from the cards belongs to its Dashboard (issue 2329)', () => {
    it('goes back to the cards from Dashboard in the bar, and only then opens the sheet', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await screen.findByRole('button', { name: /Today/ });
      act(() => setPhoneFocus({ dashboardId: 'today', panelId: 'falcon' }));

      await user.click(within(bar()).getByRole('link', { name: /Dashboard/ }));
      expect(phoneFocused()).toBeNull();
      expect(sheet()).toBeNull();

      await user.click(within(bar()).getByRole('link', { name: /Dashboard/ }));
      expect(sheet()).not.toBeNull();
    });

    it('is forgotten once the screen is the Inbox or another Dashboard, and kept on its own Dashboard', async () => {
      const { redraw } = shell({ dashboardId: 'today' });
      act(() => setPhoneFocus({ dashboardId: 'today', panelId: 'falcon' }));
      redraw({ dashboardId: 'today' });
      expect(phoneFocused()).toEqual({ dashboardId: 'today', panelId: 'falcon' });

      redraw({ dashboardId: 'later' });
      expect(phoneFocused()).toBeNull();

      act(() => setPhoneFocus({ dashboardId: 'later', panelId: 'notes' }));
      redraw({});
      expect(phoneFocused()).toBeNull();
    });
  });
  describe('an Item page open over the screen is left through the bar (issue 2330)', () => {
    const aPage = (changes: number): ItemPage & { closed: number; asked: number; leave: () => void } => {
      const page = {
        changes,
        closed: 0,
        asked: 0,
        leave: () => {},
        close: () => {
          page.closed += 1;
        },
        ask: (leave: () => void) => {
          page.asked += 1;
          page.leave = leave;
        },
      };
      return page;
    };

    it('closes the page on a press of Find, with nothing unsaved, and goes on to Find', async () => {
      const user = userEvent.setup();
      const page = aPage(0);
      shell({ dashboardId: 'today' });
      act(() => publishItemPage(page));

      await user.click(within(bar()).getByRole('button', { name: /Find/ }));

      expect(page.closed).toBe(1);
      expect(page.asked).toBe(0);
      expect(find()).not.toBeNull();
    });

    it('leaves a link to carry its own address, rather than closing the page as well', async () => {
      const user = userEvent.setup();
      const page = aPage(0);
      shell({ dashboardId: 'today' });
      act(() => publishItemPage(page));

      await user.click(within(bar()).getByRole('link', { name: /Inbox/ }));

      expect(page.closed).toBe(0);
      expect(page.asked).toBe(0);
    });

    it('asks first with changes unsaved, and presses nothing until the answer is Discard', async () => {
      const user = userEvent.setup();
      const page = aPage(2);
      shell({ dashboardId: 'today' });
      act(() => publishItemPage(page));

      await user.click(within(bar()).getByRole('button', { name: /Find/ }));

      expect(page.asked).toBe(1);
      expect(page.closed).toBe(0);
      expect(find()).toBeNull();

      // Discard gives the changes up, then the press is made again and goes through.
      page.changes = 0;
      act(() => page.leave());
      expect(page.closed).toBe(1);
      expect(find()).not.toBeNull();
    });

    it('does not open the Dashboards sheet from Dashboard in the bar while the page is over the Dashboard, only leaves the page', async () => {
      const user = userEvent.setup();
      shell({ dashboardId: 'today' });
      await screen.findByRole('button', { name: /Today/ });
      act(() => publishItemPage(aPage(0)));

      await user.click(within(bar()).getByRole('link', { name: /Dashboard/ }));

      expect(sheet()).toBeNull();
    });
  });
});
