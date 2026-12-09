import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Filing, Item, WorkspaceSnapshot } from '@cockpit/shared';
import { InboxHeading, InboxPanel } from '../../../src/components/InboxPanel';
import { DockedItemContext, type DockedItem } from '../../../src/itemForm';
import { askToLand, forgetLanding } from '../../../src/landOnItem';
import { ConnectionHistoryOpener } from '../../../src/settingsOpener';
import { forgetHintsSettledInThisTab } from '../../../src/tour/useHint';
import { taskOn } from '../support/suggestions';

/**
 * F1: what the Inbox holds is a view over the snapshot evaluated in the
 * client, and the snapshot itself does not change here - there is no query to
 * prove against a database. Which items the server puts in the snapshot at all
 * (dismissed and tombstoned ones are left out) is proved in
 * apps/api/tests/integration against a real one.
 *
 * It is asked of the Inbox itself rather than of a screen, because the Inbox is
 * rendered in two places now - a column beside the dashboards, and a screen of
 * its own on a narrow one ("Show the Inbox beside the dashboards instead of as
 * a tab", issue 117) - and what it holds cannot depend on which. Which of the
 * two a workspace shows is in tests/unit/router.test.tsx.
 *
 * The name and the count are a component of their own, because on a wide screen
 * they are drawn in the dashboard band rather than over the column ("Cockpit
 * Shell Explorations", artboard 2c). Both are rendered here, which is the pair
 * a person actually sees; that the shell puts them in the two places is in
 * tests/unit/pages/Layout.test.tsx.
 */
const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  presentation: 'centered' as 'centered' | 'docked',
  // Only the grouped Inbox reads these: a group needs a Panel to be proposed.
  dashboards: [] as unknown[],
  panels: [] as unknown[],
  // What the Workspace read lists as connected, and the guides the account has settled (the empty Inbox's steps, issue 2239).
  checkable: [] as { sourceAccountId: string; name: string }[],
  guides: [] as { name: string; how: string; settledAt: string }[],
  mailboxes: [] as unknown[],
  // Whether the Workspace read says it has any connection; undefined is a held copy from a release that did not say.
  hasConnection: false as boolean | undefined,
  userId: 'u-1',
  send: vi.fn((..._args: unknown[]) => Promise.resolve()),
  opened: vi.fn(),
}));

const formOpened = vi.hoisted(() => vi.fn());
vi.mock('../../../src/itemForm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/itemForm')>()),
  useOpenItem: () => formOpened,
}));

vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'], queryFn: () => Promise.resolve({ user: { id: held.userId } }) },
  useCommand: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  useSendCommand: () => held.send,
  // An Inbox row takes no agent, so nothing here starts one.
  useStartAgent: () => ({ mutateAsync: () => Promise.resolve() }),
  // Read by the picker inside the list, for the Inboxes it offers an item
  // that belongs to no workspace. Nothing here opens it, so it is empty.
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () => Promise.resolve({ workspaces: [] }),
  },
  // Only read while a run of filings is in flight, which nothing here starts.
  useLatestSnapshot: () => () => Promise.resolve({ filings: [] }),
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: (): Promise<WorkspaceSnapshot> =>
      Promise.resolve({
        workspace: { id: workspaceId, tenantId: 'tenant', name: 'Work', color: '#6f62b5', bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' },
        items: held.items,
        dashboards: held.dashboards,
        panels: held.panels,
        layouts: [],
        associations: [],
        attachments: [],
        series: [],
    itemFormPresentation: held.presentation,
    followUpDays: 3,
    replyDays: 1,
    duplicates: [],
        filings: held.filings,
        checkable: held.checkable,
        mailboxes: held.mailboxes,
        hasConnection: held.hasConnection,
        guides: held.guides,
        agentRuns: [],
        generatedAt: '2026-08-31T09:00:00.000Z',
      } as WorkspaceSnapshot),
  }),
}));

let nextItem = 0;
let queries: QueryClient;

function anItem(title: string, completedAt: string | null = null): Item {
  return {
    id: `11111111-1111-7111-8111-${String(nextItem++).padStart(12, '0')}`,
    tenantId: 'tenant',
    workspaceId: 'ws-work',
    workspaceDecided: true,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    title,
    capturedMessage: null,
    description: null,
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
    nextAction: null,
    completedAt,
    startedAt: null,
    priority: null,
    prioritySetAt: null,
    dueDateChosenAt: null,
    capturedTimeZone: null,
    dueDate: null,
    dueDateSetAt: null,
    unseen: false,
    deletedAt: null,
    createdAt: '2026-08-31T08:00:00.000Z',
    updatedAt: '2026-08-31T08:00:00.000Z',
  };
}

/** The workspace as a person sees it, holding exactly these items. */
async function showWorkspace(
  items: Item[],
  filings: Filing[] = [],
  dock: DockedItem = { openId: null, show: () => {} },
) {
  held.items = items;
  held.filings = filings;
  const { container } = render(
    <QueryClientProvider client={(queries = new QueryClient({ defaultOptions: { queries: { retry: false } } }))}>
      <DockedItemContext.Provider value={dock}>
        <ConnectionHistoryOpener.Provider value={held.opened}>
          <InboxHeading workspaceId="ws-work" />
          <InboxPanel workspaceId="ws-work" />
        </ConnectionHistoryOpener.Provider>
      </DockedItemContext.Provider>
    </QueryClientProvider>,
  );
  // The heading is up before the snapshot, on no data at all: the panel is
  // drawn once it has arrived.
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return container;
}

describe('Triage', () => {
  describe('the Inbox holds every item you still have to deal with, and nothing you finished', () => {
    it.each([
      { situation: 'an item you still have to deal with', finished: null, shown: true },
      {
        situation: 'an item you are finished with',
        finished: '2026-08-31T09:00:00.000Z',
        shown: false,
      },
    ])('$situation', async ({ finished, shown }) => {
      const inbox = await showWorkspace([anItem('Buy milk', finished)]);

      const row = within(inbox).queryByRole('listitem');
      if (shown) {
        expect(row).not.toBeNull();
        expect(within(row!).getByText('Buy milk')).toBeVisible();
      } else {
        expect(row).toBeNull();
        expect(screen.queryByText('Buy milk')).toBeNull();
      }
    });
  });
});

describe('Panels', () => {
  describe('the Inbox holds every item you still have to deal with that is filed nowhere', () => {
    it('leaves out an item that is filed on a panel, and stops counting it', async () => {
      const filed = anItem('Reply to Bart');
      const loose = anItem('Buy milk');

      const inbox = await showWorkspace([filed, loose], [
        { panelId: 'p-falcon', itemId: filed.id, position: 0 },
      ]);

      expect(within(inbox).queryByText('Reply to Bart')).toBeNull();
      expect(within(inbox).getByText('Buy milk')).toBeVisible();
      expect(within(inbox).getByText('1')).toBeVisible();
    });
  });
});

describe('Onboarding', () => {
  describe('the Inbox says nothing about how to file, whatever has been filed', () => {
    it.each([
      { situation: 'it holds something and nothing has been filed', filedToo: false },
      { situation: 'it holds something and something has been filed elsewhere', filedToo: true },
    ])('when $situation', async ({ filedToo }) => {
      const filed = anItem('Reply to Bart');
      const loose = anItem('Buy milk');

      const inbox = await showWorkspace(
        filedToo ? [filed, loose] : [loose],
        filedToo ? [{ panelId: 'p-falcon', itemId: filed.id, position: 0 }] : [],
      );

      expect(within(inbox).getByText('Buy milk')).toBeVisible();
      expect(within(inbox).queryByText(/to file it/)).toBeNull();
    });
  });
});

describe('Capture', () => {
  describe('the header is the only way in to capturing', () => {
    it('has no note box and no capture button in the Inbox', async () => {
      const inbox = await showWorkspace([anItem('Buy milk')]);

      expect(within(inbox).queryByLabelText('Capture a note or to-do')).toBeNull();
      expect(within(inbox).queryByRole('button', { name: 'Capture' })).toBeNull();
    });
  });
});

describe('Connector management', () => {
  describe("the Inbox's menu holds Connections…, which opens Settings › Connections, and nothing else", () => {
    it('holds that one entry and opens Connections for this Workspace, naming no connection', async () => {
      const user = userEvent.setup();
      held.opened.mockClear();
      await showWorkspace([anItem('Buy milk')]);

      await user.click(await screen.findByRole('button', { name: 'Actions for the Inbox' }));
      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Connections…']);
      await user.click(screen.getByRole('menuitem', { name: 'Connections…' }));

      expect(held.opened).toHaveBeenCalledWith('ws-work');
    });

    it('draws no menu for the guest, who connects nothing', async () => {
      held.userId = 'user-guest';
      await showWorkspace([anItem('Buy milk')]);

      await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for the Inbox' })).toBeNull());
    });
  });

  afterEach(() => {
    held.userId = 'u-1';
  });
});

describe('Dashboards', () => {
  describe('Find lands on an Item of the Inbox, focusing its row', () => {
    it('focuses the row asked for, outlined, and settles the request', async () => {
      formOpened.mockClear();
      await showWorkspace([anItem('Buy milk'), anItem('Call Ann')]);
      const row = screen.getByText('Call Ann').closest<HTMLElement>('[data-item-id]')!;

      act(() => askToLand({ itemId: row.getAttribute('data-item-id')!, place: { kind: 'inbox' }, focus: true }));

      expect(row).toHaveFocus();
      expect(row).toHaveAttribute('data-shown');
      expect(formOpened).not.toHaveBeenCalled();
      act(() => forgetLanding());
    });

    it('opens the form of the row a double-click on a Find result asked for', async () => {
      formOpened.mockClear();
      await showWorkspace([anItem('Buy milk'), anItem('Call Ann')]);
      const row = screen.getByText('Call Ann').closest<HTMLElement>('[data-item-id]')!;
      const id = row.getAttribute('data-item-id')!;

      act(() => askToLand({ itemId: id, place: { kind: 'inbox' }, focus: true, open: true }));

      expect(formOpened.mock.calls).toEqual([[id]]);
      act(() => forgetLanding());
    });
  });
});

describe('Triage', () => {
  describe('J and K, and the arrows, move the focus through the Inbox, the docked form following', () => {
    const atADesk = (desk: boolean) =>
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: desk, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const rowOfTitle = (title: string) => screen.getByText(title).closest<HTMLElement>('[data-item-row]')!;
    const idOf = (title: string) => rowOfTitle(title).getAttribute('data-item-id')!;

    beforeEach(() => {
      atADesk(true);
      held.presentation = 'centered';
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      held.presentation = 'centered';
      held.dashboards = [];
      held.panels = [];
    });

    it.each([
      { situation: 'J', key: 'j', from: 'Second', to: 'Third' },
      { situation: 'the down arrow', key: '{ArrowDown}', from: 'Second', to: 'Third' },
      { situation: 'K', key: 'k', from: 'Second', to: 'First' },
      { situation: 'the up arrow', key: '{ArrowUp}', from: 'Second', to: 'First' },
      { situation: 'J on the last row', key: 'j', from: 'Third', to: 'Third' },
      { situation: 'K on the first row', key: 'k', from: 'First', to: 'First' },
    ])('$situation moves the focus from $from to $to', async ({ key, from, to }) => {
      const user = userEvent.setup();
      await showWorkspace([anItem('First'), anItem('Second'), anItem('Third')]);
      act(() => rowOfTitle(from).focus());

      await user.keyboard(key);

      expect(rowOfTitle(to)).toHaveFocus();
    });

    it('steps from a group\'s last row to the first row under Other, the heading being no row', async () => {
      const panel = { id: 'p-falcon', tenantId: 'tenant', dashboardId: 'd-today', name: 'Falcon', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null };
      held.dashboards = [{ id: 'd-today', tenantId: 'tenant', workspaceId: 'ws-work', name: 'Today' }];
      held.panels = [panel];
      const proposed = (title: string) => ({ ...anItem(title), filingSuggestions: [taskOn('p-falcon')] });
      const user = userEvent.setup();
      await showWorkspace([anItem('Loose'), proposed('Grouped one'), proposed('Grouped two')]);
      expect(screen.getByRole('heading', { name: /^Other/ })).toHaveTextContent('Other · 1');
      act(() => rowOfTitle('Grouped two').focus());

      await user.keyboard('{ArrowDown}');

      expect(rowOfTitle('Loose')).toHaveFocus();
    });

    it('does nothing in an empty Inbox', async () => {
      const user = userEvent.setup();
      await showWorkspace([]);

      await user.keyboard('j');

      expect(document.body).toHaveFocus();
    });

    it('shows the focused Item in a form docked open, keeping the keyboard on the row', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'anything', show });
      act(() => rowOfTitle('First').focus());

      await user.keyboard('j');

      expect(show).toHaveBeenCalledExactlyOnceWith(idOf('Second'), { keepFocus: true });
      expect(rowOfTitle('Second')).toHaveFocus();
    });

    it.each(['centered', 'docked'] as const)(
      'opens the form docked for this opening where none is open, the account centering or docking it (%s)',
      async (presentation) => {
        const user = userEvent.setup();
        const show = vi.fn();
        held.presentation = presentation;
        await showWorkspace([anItem('First'), anItem('Second')], [], { openId: null, show });
        act(() => rowOfTitle('First').focus());

        await user.keyboard('j');

        expect(show).toHaveBeenCalledExactlyOnceWith(idOf('Second'), { keepFocus: true });
        expect(rowOfTitle('Second')).toHaveFocus();
      },
    );

    it('leaves J to the keyboard in a field', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      const field = document.createElement('input');
      rowOfTitle('First').append(field);
      act(() => field.focus());

      await user.keyboard('j');

      expect(field).toHaveValue('j');
      expect(show).not.toHaveBeenCalled();
    });

    it('does nothing while a menu is open', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      document.body.append(menu);

      await user.keyboard('j');

      expect(show).not.toHaveBeenCalled();
      menu.remove();
    });

    it.each([
      { situation: 'the Item form docked beside the list', mark: 'data-docked-form', moves: true },
      { situation: 'a window', mark: 'data-other', moves: false },
    ])('with $situation open, the focus moves: $moves', async ({ mark, moves }) => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());
      const window = document.createElement('div');
      window.setAttribute('role', 'dialog');
      window.setAttribute(mark, '');
      document.body.append(window);

      await user.keyboard('j');

      expect(show).toHaveBeenCalledTimes(moves ? 1 : 0);
      window.remove();
    });

    it('adds no keys on a phone', async () => {
      atADesk(false);
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());

      await user.keyboard('j');

      expect(rowOfTitle('First')).toHaveFocus();
      expect(show).not.toHaveBeenCalled();
    });
  });
});

describe('Onboarding', () => {
  const PANEL = { id: 'p-home', tenantId: 'tenant', dashboardId: 'd-today', name: 'Home', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null };
  const guide = (name: string, how = 'seen') => ({ name, how, settledAt: '2026-12-01T09:00:00.000Z' });
  /** One Item filed on a Panel of Items, which is a filing that files. */
  const filedOnHome = (item: Item): Filing => ({ panelId: 'p-home', itemId: item.id, position: 0 }) as Filing;
  const settles = () => held.send.mock.calls.map(([command]) => command as { name: string; payload: { name: string; how: string } });
  /** The held Workspace changes under the Inbox, as a capture or a filing does, and is read again. */
  const theWorkspaceChanges = (items: Item[], filings: Filing[] = held.filings) =>
    act(async () => {
      held.items = items;
      held.filings = filings;
      await queries.invalidateQueries();
    });

  beforeEach(() => {
    forgetHintsSettledInThisTab();
    localStorage.clear();
    held.send.mockClear();
    held.opened.mockClear();
    held.dashboards = [{ id: 'd-today', tenantId: 'tenant', workspaceId: 'ws-work', name: 'Today' }];
    held.panels = [PANEL];
  });
  afterEach(() => {
    held.checkable = [];
    held.mailboxes = [];
    held.hasConnection = false;
    held.guides = [];
    held.userId = 'u-1';
    held.dashboards = [];
    held.panels = [];
    held.filings = [];
    held.send.mockImplementation(() => Promise.resolve());
  });

  describe('an empty Inbox explains itself every time it is empty, and offers capturing and connecting', () => {
    it('says what lands here and offers to connect, with no Capture button of its own, to a new account', async () => {
      await showWorkspace([]);

      expect(screen.getByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.getByText('Mail, chats and notes, in one list. Cockpit reads each one and suggests where it goes.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Connect mail or Teams' })).toBeVisible();
      // Capture is the button above the Inbox, in the page's own column (pages/Layout.test.tsx).
      expect(screen.queryByRole('button', { name: /Capture/ })).toBeNull();
    });

    it('opens Settings, and the explanation is still there once Settings is closed without connecting', async () => {
      const user = userEvent.setup();
      await showWorkspace([]);

      await user.click(screen.getByRole('button', { name: 'Connect mail or Teams' }));

      expect(held.opened).toHaveBeenCalledWith('ws-work');
      expect(screen.getByText('Everything that needs you lands here')).toBeVisible();
    });

    it('offers the guest no way to connect, since the guest connects nothing', async () => {
      held.userId = 'user-guest';
      await showWorkspace([]);

      expect(await screen.findByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.queryByRole('button', { name: /Connect mail or Teams/ })).toBeNull();
    });

    it.each([
      { situation: 'only Teams is connected', hasConnection: true },
      { situation: 'a Gmail connection exists', hasConnection: true },
      { situation: 'the held copy does not say', hasConnection: undefined },
    ])('offers no link where $situation', async ({ hasConnection }) => {
      held.hasConnection = hasConnection;
      await showWorkspace([]);

      expect(await screen.findByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.queryByRole('button', { name: /Connect mail or Teams/ })).toBeNull();
    });

    it('explains itself again when the Inbox empties after holding Items, on an account past Filed', async () => {
      held.guides = [guide('core', 'finished')];
      await showWorkspace([anItem('Buy milk')]);
      expect(screen.queryByText('Everything that needs you lands here')).toBeNull();

      await theWorkspaceChanges([]);

      expect(await screen.findByText('Everything that needs you lands here')).toBeVisible();
    });
  });

  describe('while the Workspace has no connection, an Inbox that holds something shows the connect line at its foot', () => {
    const line = () => screen.queryByRole('button', { name: '+ Connect mail or Teams' });

    it.each([
      { situation: 'one note, nothing connected', items: ['Buy milk'], hasConnection: false, shown: true },
      { situation: 'one note, a mailbox connected', items: ['Buy milk'], hasConnection: true, shown: false },
      { situation: 'one note, only Teams connected (neither checked nor a mailbox)', items: ['Buy milk'], hasConnection: true, shown: false },
      { situation: 'one note, from a held copy that does not say', items: ['Buy milk'], hasConnection: undefined, shown: false },
      { situation: 'an empty Inbox, which has the explanation instead', items: [], hasConnection: false, shown: false },
    ])('$situation: line shown $shown', async ({ items, hasConnection, shown }) => {
      held.hasConnection = hasConnection;
      await showWorkspace(items.map((title) => anItem(title)));

      if (shown) expect(await screen.findByRole('button', { name: '+ Connect mail or Teams' })).toBeVisible();
      else {
        await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
        expect(line()).toBeNull();
      }
    });
  });

  describe('Filed shows once, on an empty Inbox right after a new account’s first filing, on a new account only', () => {
    const FILED = 'Next time, Cockpit suggests where a note goes, from where you filed similar ones. You check it and accept.';
    const filedAndEmpty = async () => {
      const note = anItem('Buy milk');
      return showWorkspace([], [filedOnHome(note)]);
    };

    it('says Filed when nothing has been settled and the Inbox is empty after a filing', async () => {
      await filedAndEmpty();

      expect(screen.getByText('Filed')).toBeVisible();
      expect(screen.getByText(FILED)).toBeVisible();
      expect(screen.queryByRole('button', { name: /Capture/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Connect mail or Teams' })).toBeVisible();
      expect(settles()).toEqual([]);
    });

    it('offers no connect link under Filed where the Workspace has a connection', async () => {
      held.hasConnection = true;
      await filedAndEmpty();

      expect(screen.getByText('Filed')).toBeVisible();
      expect(screen.queryByRole('button', { name: /Capture/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /Connect mail or Teams/ })).toBeNull();
    });

    it.each([
      { situation: 'an account that took the tour, or was in use before there were guides', guides: [guide('core', 'existing')] },
      { situation: 'an account that finished the tour', guides: [guide('core', 'finished')] },
      { situation: 'an account that skipped the tour', guides: [guide('core', 'skipped')] },
      { situation: 'an account that has seen Filed', guides: [guide('first-filed')] },
    ])('is the ordinary empty Inbox for $situation', async ({ guides }) => {
      held.guides = guides;
      await filedAndEmpty();

      expect(screen.getByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.queryByText('Filed')).toBeNull();
    });

    it('is the ordinary empty Inbox where nothing has been filed on this Workspace', async () => {
      await showWorkspace([]);

      expect(screen.getByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.queryByText('Filed')).toBeNull();
    });

    it('is the ordinary empty Inbox where the only filing is onto a Filter, which files nothing', async () => {
      held.panels = [{ ...PANEL, kind: 'filter' }];
      await filedAndEmpty();

      expect(screen.queryByText('Filed')).toBeNull();
    });

    it('settles first-filed seen, once, when a note is captured after Filed was shown, and draws the line at the foot', async () => {
      await filedAndEmpty();
      expect(screen.getByText('Filed')).toBeVisible();

      await theWorkspaceChanges([anItem('Call Ann')]);
      await theWorkspaceChanges([anItem('Call Ann'), anItem('Call Bob')]);

      await waitFor(() => expect(settles()).toHaveLength(1));
      expect(settles()[0]).toMatchObject({ name: 'settle_guide', payload: { name: 'first-filed', how: 'seen' } });
      expect(screen.queryByText('Filed')).toBeNull();
      expect(await screen.findByRole('button', { name: '+ Connect mail or Teams' })).toBeVisible();
    });

    it('settles it unseen when two notes are captured and one is filed, and never shows Filed', async () => {
      const [first, second] = [anItem('First'), anItem('Second')];
      await showWorkspace([first, second]);
      await theWorkspaceChanges([second], [filedOnHome(first)]);

      await waitFor(() => expect(settles()).toHaveLength(1));
      expect(settles()[0]).toMatchObject({ payload: { name: 'first-filed', how: 'seen' } });
      expect(screen.queryByText('Filed')).toBeNull();

      await theWorkspaceChanges([], [filedOnHome(first), filedOnHome(second)]);
      expect(await screen.findByText('Everything that needs you lands here')).toBeVisible();
    });

    it('remembers it in this browser for the guest, and sends nothing', async () => {
      held.userId = 'user-guest';
      await filedAndEmpty();
      expect(await screen.findByText('Filed')).toBeVisible();

      await theWorkspaceChanges([anItem('Call Ann')]);

      await waitFor(() => expect(localStorage.getItem('cockpit-hint-guest:first-filed')).not.toBeNull());
      expect(settles()).toEqual([]);
    });

    it('is not shown again in this tab where the settle was refused, and is shown again on the next load', async () => {
      held.send.mockImplementation(() => Promise.reject(new Error('refused')));
      await filedAndEmpty();
      await theWorkspaceChanges([anItem('Call Ann')]);
      await waitFor(() => expect(settles()).toHaveLength(1));

      await theWorkspaceChanges([]);
      expect(await screen.findByText('Everything that needs you lands here')).toBeVisible();
      expect(screen.queryByText('Filed')).toBeNull();

      cleanup();
      forgetHintsSettledInThisTab();
      await filedAndEmpty();
      expect(await screen.findByText('Filed')).toBeVisible();
    });
  });
});
