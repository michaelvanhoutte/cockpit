import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ChildRow, type Filing, type Item, type Panel, type WorkspaceSnapshot } from '@cockpit/shared';
import DueBoard from '../../../src/components/DueBoard';
import { DragKeyLabel } from '../../../src/components/DragKeyLabel';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { UndoWhatJustHappened } from '../../../src/undo';
import { dashboardScope, endSelection } from '../../../src/selection';
import { landItem, liftItem } from '../../../src/itemInTheAir';
import { foldEveryParent } from '../../../src/unfoldedParents';

/**
 * F1: "Panels: tasks can't be seen or planned by when they are due…" (issue
 * 2220). What is asked here is the board by due date's own wiring: what a card
 * and a column say, when the columns are drawn one at a time, and what letting
 * go of a row from elsewhere sends. Which column each date falls in is settled
 * in packages/shared/tests/unit/domain/due-columns.test.ts, whether the store
 * keeps the view in apps/api/tests/integration/http/panel-settings.test.ts, and
 * that the view survives a reload in tests/e2e/due-board.test.ts.
 */

const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  children: [] as ChildRow[],
  panels: [] as Panel[],
  send: vi.fn((_args?: unknown, _behind?: unknown) => Promise.resolve({ ok: true, applied: true })),
  mutate: vi.fn((_args?: unknown, _options?: unknown) => {}),
  /** What the measured width of the board is, where a test has one to say. */
  width: null as number | null,
}));

vi.mock('@tanstack/react-router', async () => ({
  ...(await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')),
  useNavigate: () => vi.fn(),
}));

vi.mock('../../../src/api/queries', async () => {
  const actual = await vi.importActual<typeof import('../../../src/api/queries')>('../../../src/api/queries');
  const snapshot = (workspaceId: string): WorkspaceSnapshot =>
    ({
      workspace: { id: workspaceId, tenantId: 'tenant', name: 'Work', color: '#6f62b5', bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' },
      items: held.items,
      dashboards: [],
      panels: held.panels,
      layouts: [],
      associations: [],
      attachments: [],
      series: [],
      itemFormPresentation: 'centered',
      followUpDays: 3,
      replyDays: 1,
      duplicates: [],
      filings: held.filings,
      children: held.children,
      stageLists: [],
      closedCounts: [],
      agentRuns: [],
      generatedAt: '2026-12-07T09:00:00.000Z',
    }) as unknown as WorkspaceSnapshot;
  return {
    ...actual,
    useSendCommand: () => held.send,
    useCommand: () => ({
      mutate: (args: unknown, options?: unknown) => held.mutate(args, options),
      mutateAsync: (args: unknown) => {
        held.mutate(args);
        return Promise.resolve({ ok: true, applied: true });
      },
      reset: () => {},
      isPending: false,
      error: null,
      variables: undefined,
    }),
    workspacesQuery: { queryKey: ['workspaces'], queryFn: () => Promise.resolve({ workspaces: [] }) },
    useLatestSnapshot: () => (workspaceId: string) => Promise.resolve(snapshot(workspaceId)),
    snapshotQuery: (workspaceId: string) => ({ queryKey: ['snapshot', workspaceId], queryFn: () => Promise.resolve(snapshot(workspaceId)) }),
  };
});

vi.mock('../../../src/panels/useScreenWidth', async () => {
  const actual = await vi.importActual<typeof import('../../../src/panels/useScreenWidth')>('../../../src/panels/useScreenWidth');
  return { ...actual, useMeasuredWidth: () => [() => {}, held.width] as const };
});

const anItem = (id: string, title: string, over: Partial<Item> = {}): Item =>
  ({
    id,
    tenantId: 'tenant',
    workspaceId: 'ws-work',
    workspaceDecided: true,
    title,
    startedAt: null,
    completedAt: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: null,
    dueDate: null,
    ...over,
  }) as Item;

const TASKS = { id: 'tasks-panel', tenantId: 'tenant', dashboardId: 'd', name: 'Tasks', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null, view: 'due' } as Panel;
const OTHER = { ...TASKS, id: 'other-panel', name: 'Reading', view: 'list' } as Panel;

// Today in these walks is Monday 7 December 2026.
const OVERDUE = anItem('overdue', 'Pay the invoice', { dueDate: '2026-12-04' });
const TODAY = anItem('today', 'Book the dentist', { dueDate: '2026-12-07' });
const TOMORROW = anItem('tomorrow', 'Send the report', { dueDate: '2026-12-08' });
const WEDNESDAY = anItem('wednesday', 'Plan the offsite', { dueDate: '2026-12-09', priority: 'high' });
const NEXT = anItem('next', 'Renew the passport', { dueDate: '2026-12-15' });
const FAR = anItem('far', 'File the taxes', { dueDate: '2027-02-15' });
const UNDATED = anItem('undated', 'Read the book');
const ALL = [OVERDUE, TODAY, TOMORROW, WEDNESDAY, NEXT, FAR, UNDATED];
const KATROL = anItem('katrol', 'Katrol', { dueDate: '2026-12-09' });
const SLOOP = anItem('sloop', 'Sloop', { dueDate: '2026-12-09' });

async function showBoard(over: { rows?: Item[]; gathered?: boolean; elsewhere?: Item[]; inbox?: Item[]; children?: ChildRow[] } = {}) {
  const rows = over.rows ?? ALL;
  const elsewhere = over.elsewhere ?? [];
  held.items = [...rows, ...elsewhere, ...(over.inbox ?? [])];
  held.children = over.children ?? [];
  held.filings = [
    ...rows.map((row, position) => ({ itemId: row.id, panelId: TASKS.id, position }) as Filing),
    ...elsewhere.map((one, position) => ({ itemId: one.id, panelId: OTHER.id, position }) as Filing),
  ];
  held.panels = [TASKS, OTHER];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <DueBoard panel={TASKS} workspaceId="ws-work" rows={rows} gathered={over.gathered ?? false} />
        <DragKeyLabel />
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  // The Workspace's read, which a drop decides from, has landed.
  await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
  await act(async () => {});
}

const column = (name: string) => screen.getByRole('region', { name });
const columnShown = (name: string) => screen.queryByRole('region', { name }) !== null;
const tabsShown = () => screen.queryAllByRole('tab');
/** A card, from its title: the frame the row is drawn in. */
const cardOf = (title: string) => screen.getByText(title).closest('[data-card]') as HTMLElement;
const sent = () => held.send.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> });
const names = () => sent().map(({ name }) => name);

/** A screen of this width, which is what a phone is to the board (`window.innerWidth`). */
const screenOf = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

beforeEach(() => {
  held.send.mockReset();
  held.send.mockImplementation(() => Promise.resolve({ ok: true, applied: true }));
  held.mutate.mockClear();
  held.width = null;
  held.children = [];
  screenOf(1280);
  // The row's own phone layout reads the media query, which follows the screen the test says it is.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') && window.innerWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  localStorage.clear();
  // The board's own clock: Monday 7 December 2026, so which column a date is in is the same on every run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 7, 9, 0, 0));
  foldEveryParent();
});
afterEach(() => {
  landItem();
  endSelection(dashboardScope('d'));
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Panels', () => {
  describe('a board by due date draws a column per day and its cards under them', () => {
    it('draws the seven columns in order, each with the tasks its date puts there and their count', async () => {
      await showBoard();

      const heads = [...document.querySelectorAll('[data-due-board] > section h4')].map((one) => one.textContent);
      expect(heads).toEqual(['Overdue', 'Today', 'Tomorrow', 'This week', 'Next week', 'Later', 'No date']);
      const counts = (name: string) => within(column(name)).getByRole('heading').nextElementSibling!.textContent;
      expect(heads.map((name) => counts(name!))).toEqual(['1', '1', '1', '1', '1', '1', '1']);
      expect(within(column('Later')).getByText('File the taxes')).toBeTruthy();
      expect(within(column('Today')).getByText('Book the dentist')).toBeTruthy();
    });

    it('draws no This week on a Saturday, which has no day left in it', async () => {
      vi.setSystemTime(new Date(2026, 11, 12, 9, 0, 0));
      await showBoard({ rows: [anItem('sunday', 'Water the plants', { dueDate: '2026-12-13' })] });

      expect(columnShown('This week')).toBe(false);
      expect(within(column('Tomorrow')).getByText('Water the plants')).toBeTruthy();
    });

    it('invites a drop on an empty column, and says nothing is overdue on an empty Overdue', async () => {
      await showBoard({ rows: [TODAY] });

      expect(within(column('Tomorrow')).getByText('Drop an item here')).toBeTruthy();
      expect(within(column('Overdue')).getByText('Nothing overdue')).toBeTruthy();
      expect(within(column('Overdue')).queryByText('Drop an item here')).toBeNull();
    });

    it('draws a child inside its parent’s card, not as a card of its own', async () => {
      const parent = anItem('parent', 'Plan the move', { dueDate: '2026-12-09', childrenCount: 1, childrenDone: 0 });
      const kid = anItem('kid', 'Book the van', { dueDate: '2026-12-07' });
      await showBoard({ rows: [parent], inbox: [kid], children: [{ parentId: 'parent', childId: 'kid', position: 0 }] });

      expect(within(column('Today')).queryByText('Book the van')).toBeNull();
      await userEvent.click(await screen.findByRole('button', { name: 'Unfold Plan the move' }));
      expect(within(cardOf('Plan the move')).getByText('Book the van')).toBeTruthy();
      expect(within(column('This week')).getAllByText(/Plan the move|Book the van/)).toHaveLength(2);
    });

    it('draws a child filed on the Panel inside its parent’s card only, never also as a card of its own', async () => {
      const parent = anItem('parent', 'Plan the move', { dueDate: '2026-12-09', childrenCount: 1, childrenDone: 0 });
      const kid = anItem('kid', 'Book the van', { dueDate: '2026-12-07' });
      await showBoard({ rows: [parent, kid], children: [{ parentId: 'parent', childId: 'kid', position: 0 }] });

      expect(within(column('Today')).queryByText('Book the van')).toBeNull();
      await userEvent.click(await screen.findByRole('button', { name: 'Unfold Plan the move' }));
      expect(screen.getAllByText('Book the van')).toHaveLength(1);
    });
  });

  describe('a card is the list’s row without the due-date pill', () => {
    it('hides the due-date pill the column says again, and keeps the title, the flag and the line with the date', async () => {
      await showBoard({ rows: [WEDNESDAY, OVERDUE] });
      const card = within(cardOf('Plan the offsite'));

      expect(card.getByLabelText('High priority')).toBeTruthy();
      const dateLines = (of: ReturnType<typeof within>) => of.getAllByText(/^Due \S/).filter((one: HTMLElement) => !one.hasAttribute('data-due'));
      expect(dateLines(card)).toHaveLength(1);
      expect(dateLines(within(cardOf('Pay the invoice')))).toHaveLength(1);
      // Only a browser applies the style, so F1 sees the rule on the board's container: it hides the pill (`data-due`) of every card under it (tests/e2e/due-board.test.ts sees it hidden).
      const pill = card.getByText('Due in 2d');
      expect(pill.hasAttribute('data-due')).toBe(true);
      expect(pill.closest('[class*="[&_[data-due]]:hidden"]')).not.toBeNull();
    });

    it('opens the row’s own menu from ⋮', async () => {
      await showBoard({ rows: [WEDNESDAY] });

      await userEvent.click(within(cardOf('Plan the offsite')).getByRole('button', { name: 'Item actions' }));

      expect((await screen.findAllByRole('menuitem')).length).toBeGreaterThan(3);
    });

    it('shows the category as a label on the card, with no heading for it', async () => {
      await showBoard({ rows: [anItem('tagged', 'Plan the offsite', { dueDate: '2026-12-09', category: 'Team' })] });

      expect(within(cardOf('Plan the offsite')).getByText('Team')).toBeTruthy();
      expect(screen.queryByText('No category')).toBeNull();
    });
  });

  describe('a board by due date shows every column when they fit and one at a time when they do not', () => {
    it.each([
      { situation: 'a desk Panel with room for seven columns of 220', width: 1700, screen: 1920, oneColumn: false },
      { situation: 'a desk Panel one column short of room', width: 1620, screen: 1920, oneColumn: true },
      { situation: 'a narrower desk Panel', width: 600, screen: 1280, oneColumn: true },
      { situation: 'a phone, whatever the Panel’s width', width: 1700, screen: 390, oneColumn: true },
    ])('$situation', async ({ width, screen: screenWidth, oneColumn }) => {
      held.width = width;
      screenOf(screenWidth);
      await showBoard();

      expect(tabsShown().length > 0).toBe(oneColumn);
      expect(columnShown('Today')).toBe(!oneColumn);
    });

    it('says each column’s count on its tab, none for an empty one, and shows the chosen tab’s cards', async () => {
      held.width = 600;
      await showBoard({ rows: [OVERDUE, TODAY, WEDNESDAY] });

      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overdue1', 'Today1', 'Tomorrow', 'This week1', 'Next week', 'Later', 'No date']);
      expect(screen.getByRole('tab', { name: /^Overdue/ }).getAttribute('aria-selected')).toBe('true');
      expect(within(screen.getByRole('tabpanel')).getByText('Pay the invoice')).toBeTruthy();
      expect(screen.queryByText('Book the dentist')).toBeNull();

      await userEvent.click(screen.getByRole('tab', { name: /^Today/ }));

      expect(within(screen.getByRole('tabpanel')).getByText('Book the dentist')).toBeTruthy();
      expect(localStorage.getItem('cockpit.board-tab.tasks-panel')).toBe('today');
    });

    it('draws no tab for a column that is not drawn', async () => {
      vi.setSystemTime(new Date(2026, 11, 13, 9, 0, 0));
      held.width = 600;
      await showBoard({ rows: [TODAY] });

      expect(screen.queryByRole('tab', { name: /^This week/ })).toBeNull();
      expect(screen.getAllByRole('tab')).toHaveLength(6);
    });

    it('draws the first column when the tab remembered names one that is not drawn', async () => {
      localStorage.setItem('cockpit.board-tab.tasks-panel', 'week');
      vi.setSystemTime(new Date(2026, 11, 13, 9, 0, 0));
      held.width = 600;
      await showBoard({ rows: [TODAY] });

      expect(screen.getByRole('tab', { name: /^Overdue/ }).getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('a row from the Inbox or another Panel let go on the board is filed on the Panel and keeps its date', () => {
    /** What a row carries when let go on a column: one Item, with the keys held. */
    type Keys = { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean };
    const withKeys = (event: Event, keys: Keys) => {
      for (const [key, value] of Object.entries({ clientX: 40, clientY: 60, ...keys })) Object.defineProperty(event, key, { value });
      return event;
    };
    async function letGoOn(onto: string, id: string, from: string | null, keys: Keys = {}) {
      liftItem(id, from);
      const carried = { types: [ITEM_BEING_DRAGGED], getData: (type: string) => (type === ITEM_BEING_DRAGGED ? id : ''), setData: vi.fn(), dropEffect: '' };
      fireEvent(column(onto), withKeys(createEvent.dragOver(column(onto), { dataTransfer: carried, clientY: 1 }), keys));
      fireEvent(column(onto), withKeys(createEvent.drop(column(onto), { dataTransfer: carried, clientY: 1 }), keys));
      await act(async () => {});
    }

    it('files a row from the Inbox without asking, and sends nothing about its date', async () => {
      await showBoard({ rows: [TODAY], inbox: [SLOOP] });

      await letGoOn('Tomorrow', 'sloop', null);
      await waitFor(() => expect(sent()).toHaveLength(1));

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(names()).toEqual(['move_item_to_panel']);
      expect(sent()[0]!.payload).toMatchObject({ itemId: 'sloop', panelId: 'tasks-panel' });
    });

    it('asks move or add for a row from another Panel let go over Today, and then changes only where it is filed', async () => {
      await showBoard({ rows: [TODAY], elsewhere: [KATROL] });

      await letGoOn('Today', 'katrol', OTHER.id);

      expect(await screen.findByRole('alertdialog')).toHaveTextContent('Move “Katrol” to Tasks, or add it there as well?');
      expect(sent()).toEqual([]);

      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Move it here' }));
      await waitFor(() => expect(sent()).toHaveLength(1));

      expect(names()).toEqual(['move_item_to_panel']);
    });

    it('takes a row on a tab as well, where the board is drawn one column at a time', async () => {
      held.width = 600;
      await showBoard({ rows: [TODAY], inbox: [SLOOP] });
      const carried = { types: [ITEM_BEING_DRAGGED], getData: () => 'sloop', setData: vi.fn(), dropEffect: '' };
      liftItem('sloop', null);

      fireEvent(screen.getByRole('tab', { name: /^Tomorrow/ }), withKeys(createEvent.dragOver(screen.getByRole('tab', { name: /^Tomorrow/ }), { dataTransfer: carried }), {}));
      fireEvent(screen.getByRole('tab', { name: /^Tomorrow/ }), withKeys(createEvent.drop(screen.getByRole('tab', { name: /^Tomorrow/ }), { dataTransfer: carried }), {}));
      await act(async () => {});

      expect(names()).toEqual(['move_item_to_panel']);
    });

    it('does nothing when a card of this board is let go on another column', async () => {
      await showBoard({ rows: [TODAY, TOMORROW] });

      await letGoOn('Tomorrow', 'today', TASKS.id);
      await letGoOn('No date', 'today', TASKS.id, { shiftKey: true });

      expect(sent()).toEqual([]);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('takes no row onto a Filter, which holds nothing of its own', async () => {
      await showBoard({ rows: [TODAY], inbox: [SLOOP], gathered: true });

      await letGoOn('Tomorrow', 'sloop', null);

      expect(sent()).toEqual([]);
    });
  });
});
