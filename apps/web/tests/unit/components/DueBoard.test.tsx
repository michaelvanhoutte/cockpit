import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ChildRow, type Filing, type Item, type Panel, type WorkspaceSnapshot } from '@cockpit/shared';
import DueBoard from '../../../src/components/DueBoard';
import { DragKeyLabel } from '../../../src/components/DragKeyLabel';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { UndoWhatJustHappened } from '../../../src/undo';
import { dashboardScope, endSelection, updateSelection } from '../../../src/selection';
import { landItem, liftItem } from '../../../src/itemInTheAir';
import { foldEveryParent } from '../../../src/unfoldedParents';
import { loadNestingDrag } from '../../../src/components/useNestingDrop';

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
  const tree = () => (
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <DueBoard panel={TASKS} workspaceId="ws-work" rows={rows} gathered={over.gathered ?? false} />
        <DragKeyLabel />
      </UndoWhatJustHappened>
    </QueryClientProvider>
  );
  const { rerender } = render(tree());
  // The Workspace's read, which a drop decides from, has landed.
  await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
  await act(async () => {});
  /** Draws the board again at the width now held, as the Panel being resized does. */
  return async () => {
    rerender(tree());
    await act(async () => {});
  };
}

/** A board width that holds this many columns of 220 px, and no more. */
const widthFor = (columns: number) => columns * 232 + 12;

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
  // Days are worded in the device's region, which these walks fix: *Wed 9 Dec*.
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-BE']);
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
  vi.restoreAllMocks();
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
      { situation: 'a desk Panel with room for three columns', width: widthFor(3), screen: 1920, oneColumn: true },
      { situation: 'a narrower desk Panel', width: 600, screen: 1280, oneColumn: true },
      { situation: 'a phone, whatever the Panel’s width', width: 1700, screen: 390, oneColumn: true },
    ])('$situation', async ({ width, screen: screenWidth, oneColumn }) => {
      held.width = width;
      screenOf(screenWidth);
      await showBoard();

      expect(tabsShown().length > 0).toBe(oneColumn);
      expect(columnShown('Today')).toBe(!oneColumn);
    });

    it.each([
      { situation: 'room for seven', width: 1636, drawn: ['Overdue', 'Today', 'Tomorrow', 'This week', 'Next week', 'Later', 'No date'] },
      { situation: 'one pixel less than seven need', width: 1635, drawn: ['Overdue', 'Today', 'Tomorrow', 'This week', 'Later', 'No date'] },
      { situation: 'room for five', width: widthFor(5), drawn: ['Overdue', 'Today', 'This week', 'Later', 'No date'] },
      { situation: 'room for four', width: widthFor(4), drawn: ['Overdue and today', 'This week', 'Later', 'No date'] },
    ])('draws the columns that fit, folded, at $situation, none scrolling sideways', async ({ width, drawn }) => {
      held.width = width;
      await showBoard();

      expect([...document.querySelectorAll('[data-due-board] > section h4')].map((one) => one.textContent)).toEqual(drawn);
      expect(tabsShown()).toHaveLength(0);
      expect(document.querySelector('[data-due-board]')!.getAttribute('style')).toContain(`repeat(${drawn.length}, minmax(0, 1fr))`);
    });

    it('holds a folded column’s cards: next week’s in Later, tomorrow’s first in This week, overdue first in Overdue and today', async () => {
      held.width = widthFor(4);
      await showBoard();

      const titles = (name: string) => [...column(name).querySelectorAll('[data-card]')].map((one) => one.textContent!.replace(/\s+/g, ' '));
      expect(titles('Overdue and today').map((one) => /Pay the invoice|Book the dentist/.exec(one)![0])).toEqual(['Pay the invoice', 'Book the dentist']);
      expect(titles('This week').map((one) => /Send the report|Plan the offsite/.exec(one)![0])).toEqual(['Send the report', 'Plan the offsite']);
      expect(titles('Later').map((one) => /Renew the passport|File the taxes/.exec(one)![0])).toEqual(['Renew the passport', 'File the taxes']);
    });

    it('draws seven tabs, none folded, once fewer than four columns fit', async () => {
      held.width = widthFor(3);
      await showBoard();

      expect(screen.getAllByRole('tab')).toHaveLength(7);
    });

    it('draws the same tab again when widened and narrowed', async () => {
      held.width = 600;
      const redraw = await showBoard();
      await userEvent.click(screen.getByRole('tab', { name: /^Today/ }));

      held.width = 1700;
      await redraw();
      expect(tabsShown()).toHaveLength(0);
      held.width = 600;
      await redraw();

      expect(screen.getByRole('tab', { name: /^Today/ }).getAttribute('aria-selected')).toBe('true');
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

    it('takes no row onto a Filter, which holds nothing of its own', async () => {
      await showBoard({ rows: [TODAY], inbox: [SLOOP], gathered: true });

      await letGoOn('Tomorrow', 'sloop', null);

      expect(sent()).toEqual([]);
    });
  });
  describe('a card let go on a column takes the day that column gives, with one Undo', () => {
    /** One card of this board, or the picked ones with it, carried over a column or a tab and let go. Says whether the pointer took it. */
    async function carry(grabbed: string, over: HTMLElement, { picked = [] as string[], letGo = true, x = 120, y = 90 } = {}) {
      if (picked.length > 0) updateSelection(dashboardScope('d'), () => ({ picked: new Set(picked), reachingFrom: null }));
      liftItem(grabbed, TASKS.id, picked.length > 1 ? { ids: picked, scope: dashboardScope('d') } : null);
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: (type: string) => (type === ITEM_BEING_DRAGGED ? grabbed : ''), setData: vi.fn(), dropEffect: '' };
      const hover = createEvent.dragOver(over, { dataTransfer });
      fireEvent(over, hover);
      if (letGo && hover.defaultPrevented) {
        const drop = createEvent.drop(over, { dataTransfer });
        for (const [key, value] of Object.entries({ clientX: x, clientY: y })) Object.defineProperty(drop, key, { value });
        fireEvent(over, drop);
      }
      await act(async () => {});
      return hover.defaultPrevented;
    }
    const due = () => sent().map(({ payload }) => [payload.itemId, payload.dueDate]);
    const menu = () => screen.queryByRole('menu', { name: /^Due which day in/ });
    const days = () => within(menu()!).queryAllByRole('menuitem').map((one) => one.textContent);

    it.each([
      { situation: 'Today', onto: 'Today', card: 'tomorrow', takes: [['tomorrow', '2026-12-07']] },
      { situation: 'Tomorrow', onto: 'Tomorrow', card: 'today', takes: [['today', '2026-12-08']] },
      { situation: 'No date', onto: 'No date', card: 'today', takes: [['today', null]] },
    ])('sets what $situation gives, and sends nothing for the pointer going over it', async ({ onto, card, takes }) => {
      await showBoard();

      expect(await carry(card, column(onto), { letGo: false })).toBe(true);
      expect(sent()).toEqual([]);
      await carry(card, column(onto));

      expect(names()).toEqual(['set_due_date']);
      expect(due()).toEqual(takes);
      expect(menu()).toBeNull();
    });

    it.each([
      { situation: 'Overdue, which takes no drop', card: 'today', onto: 'Overdue' },
      { situation: 'Today for a card due today, which would change nothing', card: 'today', onto: 'Today' },
      { situation: 'No date for a card with no date', card: 'undated', onto: 'No date' },
    ])('says no to $situation', async ({ card, onto }) => {
      await showBoard();

      expect(await carry(card, column(onto))).toBe(false);

      expect(sent()).toEqual([]);
      expect(menu()).toBeNull();
    });

    it('puts the old date back and the card in its old column with Undo', async () => {
      await showBoard();
      await carry('tomorrow', column('Today'));
      expect(due()).toEqual([['tomorrow', '2026-12-07']]);
      expect(screen.getByText(/“Send the report” due Mon 7 Dec/)).toBeTruthy();

      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(due()).toEqual([['tomorrow', '2026-12-07'], ['tomorrow', '2026-12-08']]));
    });

    it('says why a refused change did not move the card, and offers no Undo', async () => {
      held.send.mockImplementation(() => Promise.reject(new Error('refused')));
      await showBoard();

      await carry('tomorrow', column('Today'));

      expect(await screen.findByText(/“Send the report” not moved to Today\./)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('takes a card let go on a tab, where the board is drawn one column at a time', async () => {
      held.width = 600;
      await showBoard();

      expect(await carry('today', screen.getByRole('tab', { name: /^Overdue/ }))).toBe(false);
      await carry('today', screen.getByRole('tab', { name: /^Tomorrow/ }));

      expect(due()).toEqual([['today', '2026-12-08']]);
    });

    it('asks which day on a tab for a column that covers several, listing them at the pointer', async () => {
      held.width = 600;
      await showBoard();

      await carry('today', screen.getByRole('tab', { name: /^This week/ }));

      expect(days()).toEqual(['Wed 9 Dec', 'Thu 10 Dec', 'Fri 11 Dec', 'Sat 12 Dec', 'Sun 13 Dec']);
      expect(sent()).toEqual([]);
    });
  });

  describe('a folded column takes the days of both', () => {
    const menu = () => screen.queryByRole('menu', { name: /^Due which day in/ });
    const due = () => sent().map(({ payload }) => [payload.itemId, payload.dueDate]);
    async function letGoOn(grabbed: string, onto: string) {
      liftItem(grabbed, TASKS.id);
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => grabbed, setData: vi.fn(), dropEffect: '' };
      const hover = createEvent.dragOver(column(onto), { dataTransfer });
      fireEvent(column(onto), hover);
      if (hover.defaultPrevented) {
        const drop = createEvent.drop(column(onto), { dataTransfer });
        Object.defineProperty(drop, 'clientX', { value: 120 });
        Object.defineProperty(drop, 'clientY', { value: 90 });
        fireEvent(column(onto), drop);
      }
      await act(async () => {});
      return hover.defaultPrevented;
    }

    it('offers tomorrow in This week’s day menu once Tomorrow is folded into it', async () => {
      held.width = widthFor(5);
      await showBoard();

      await letGoOn('today', 'This week');

      expect(within(menu()!).getAllByRole('menuitem').map((one) => one.textContent)).toEqual(['Tue 8 Dec', 'Wed 9 Dec', 'Thu 10 Dec', 'Fri 11 Dec', 'Sat 12 Dec', 'Sun 13 Dec']);
      expect(sent()).toEqual([]);
    });

    it('lets Later take Monday 14 December once Next week is folded into it', async () => {
      held.width = widthFor(6);
      await showBoard();

      await letGoOn('today', 'Later');

      expect((within(menu()!).getByLabelText('Due date') as HTMLInputElement).min).toBe('2026-12-14');
    });

    it.each([
      { situation: 'a card from This week', card: 'wednesday' },
      { situation: 'an overdue card', card: 'overdue' },
    ])('makes $situation due today on Overdue and today', async ({ card }) => {
      held.width = widthFor(4);
      await showBoard();

      expect(await letGoOn(card, 'Overdue and today')).toBe(true);

      expect(due()).toEqual([[card, '2026-12-07']]);
    });

    it('says no to a card already due today on Overdue and today', async () => {
      held.width = widthFor(4);
      await showBoard();

      expect(await letGoOn('today', 'Overdue and today')).toBe(false);

      expect(sent()).toEqual([]);
    });

    it('closes the day menu and sends nothing when the Panel is narrowed until the column folds away, and not when it stays', async () => {
      held.width = 1700;
      const redraw = await showBoard();
      await letGoOn('today', 'Next week');
      expect(menu()).not.toBeNull();

      held.width = widthFor(5);
      await redraw();

      expect(menu()).toBeNull();
      expect(sent()).toEqual([]);
      // Widened again, the question is not asked a second time.
      held.width = 1700;
      await redraw();
      expect(menu()).toBeNull();
    });
  });

  describe('on a phone a due date is changed on the Item, since there is no drag', () => {
    it('opens the Item from the card’s menu, which is where its date is changed', async () => {
      screenOf(390);
      await showBoard({ rows: [WEDNESDAY] });
      expect(tabsShown().length).toBeGreaterThan(0);

      await userEvent.click(screen.getByRole('tab', { name: /^This week/ }));
      await userEvent.click(within(cardOf('Plan the offsite')).getByRole('button', { name: 'Item actions' }));

      expect(await screen.findByRole('menuitem', { name: 'Open' })).toBeTruthy();
    });
  });

  describe('a column covering several days asks which day, and nothing changes until one is picked', () => {
    // Monday 7 December 2026; see the first describe for how a card is let go.
    async function letGo(grabbed: string, onto: string) {
      liftItem(grabbed, TASKS.id);
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => grabbed, setData: vi.fn(), dropEffect: '' };
      fireEvent(column(onto), createEvent.dragOver(column(onto), { dataTransfer }));
      const drop = createEvent.drop(column(onto), { dataTransfer });
      Object.defineProperty(drop, 'clientX', { value: 120 });
      Object.defineProperty(drop, 'clientY', { value: 90 });
      fireEvent(column(onto), drop);
      await act(async () => {});
    }
    const menu = () => screen.queryByRole('menu', { name: /^Due which day in/ });
    const days = () => within(menu()!).queryAllByRole('menuitem').map((one) => one.textContent);
    const field = () => within(menu()!).getByLabelText('Due date') as HTMLInputElement;

    it.each([
      { situation: 'This week', onto: 'This week', offered: ['Wed 9 Dec', 'Thu 10 Dec', 'Fri 11 Dec', 'Sat 12 Dec', 'Sun 13 Dec'] },
      { situation: 'Next week', onto: 'Next week', offered: ['Mon 14 Dec', 'Tue 15 Dec', 'Wed 16 Dec', 'Thu 17 Dec', 'Fri 18 Dec', 'Sat 19 Dec', 'Sun 20 Dec'] },
    ])('offers $situation’s days one per line and sends nothing', async ({ onto, offered }) => {
      await showBoard();

      await letGo('today', onto);

      expect(days()).toEqual(offered);
      expect(sent()).toEqual([]);
    });

    it('offers Later a date field that takes no day before Monday 21 December', async () => {
      await showBoard();

      await letGo('today', 'Later');

      expect(field().min).toBe('2026-12-21');
      expect(sent()).toEqual([]);
    });

    it('asks a card already in This week too, since it can take another day', async () => {
      await showBoard();

      await letGo('wednesday', 'This week');

      expect(menu()).not.toBeNull();
    });

    it('sets the day picked, and offers Undo for it', async () => {
      await showBoard();
      await letGo('today', 'This week');

      await userEvent.click(within(menu()!).getByRole('menuitem', { name: 'Fri 11 Dec' }));

      expect(sent().map(({ payload }) => [payload.itemId, payload.dueDate])).toEqual([['today', '2026-12-11']]);
      expect(menu()).toBeNull();
      expect(screen.getByText(/“Book the dentist” due Fri 11 Dec/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    });

    it('sets the day typed in Later’s field on Enter, and refuses one before its first day', async () => {
      await showBoard();
      await letGo('today', 'Later');

      await userEvent.type(field(), '2026-12-10{Enter}');
      expect(sent()).toEqual([]);
      expect(within(menu()!).getByRole('button', { name: 'Set' }).hasAttribute('disabled')).toBe(true);

      fireEvent.change(field(), { target: { value: '2027-01-04' } });
      await userEvent.type(field(), '{Enter}');

      expect(sent().map(({ payload }) => [payload.itemId, payload.dueDate])).toEqual([['today', '2027-01-04']]);
      // A day in another year says so, since Later takes any.
      expect(screen.getByText(/“Book the dentist” due Mon 4 Jan 2027/)).toBeTruthy();
    });

    it('sends nothing and leaves the card where it was on Escape', async () => {
      await showBoard();
      await letGo('today', 'This week');

      await userEvent.keyboard('{Escape}');

      expect(menu()).toBeNull();
      expect(sent()).toEqual([]);
      expect(within(column('Today')).getByText('Book the dentist')).toBeTruthy();
    });

    it('sends nothing on a press outside the menu', async () => {
      await showBoard();
      await letGo('today', 'This week');

      fireEvent.pointerDown(document.querySelector('.fixed.inset-0')!);

      expect(menu()).toBeNull();
      expect(sent()).toEqual([]);
    });
  });

  describe('a picked card carries the selection, and every card takes the day', () => {
    const picked = ['today', 'tomorrow', 'wednesday'];
    async function carryPicked(grabbed: string, onto: string, ids = picked) {
      updateSelection(dashboardScope('d'), () => ({ picked: new Set(ids), reachingFrom: null }));
      liftItem(grabbed, TASKS.id, { ids, scope: dashboardScope('d') });
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => grabbed, setData: vi.fn(), dropEffect: '' };
      fireEvent(column(onto), createEvent.dragOver(column(onto), { dataTransfer }));
      const drop = createEvent.drop(column(onto), { dataTransfer });
      Object.defineProperty(drop, 'clientX', { value: 120 });
      Object.defineProperty(drop, 'clientY', { value: 90 });
      fireEvent(column(onto), drop);
      await act(async () => {});
    }
    const due = () => sent().map(({ payload }) => [payload.itemId, payload.dueDate]);

    it('gives all three the day, and one Undo puts all three back', async () => {
      await showBoard();

      await carryPicked('today', 'No date');
      expect(due()).toEqual([['today', null], ['tomorrow', null], ['wednesday', null]]);
      expect(screen.getByText(/3 items: due date cleared/)).toBeTruthy();

      held.send.mockClear();
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(due()).toEqual([['today', '2026-12-07'], ['tomorrow', '2026-12-08'], ['wednesday', '2026-12-09']]));
    });

    it('asks one question for all three on a column covering several days, and gives them the day picked', async () => {
      await showBoard();

      await carryPicked('today', 'Next week');
      expect(screen.getAllByRole('menu', { name: /^Due which day in/ })).toHaveLength(1);
      expect(sent()).toEqual([]);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Tue 15 Dec' }));

      expect(due()).toEqual([['today', '2026-12-15'], ['tomorrow', '2026-12-15'], ['wednesday', '2026-12-15']]);
    });

    it('changes only the cards that do not already hold the day', async () => {
      await showBoard();

      await carryPicked('tomorrow', 'Today', ['today', 'tomorrow', 'wednesday']);

      expect(due()).toEqual([['tomorrow', '2026-12-07'], ['wednesday', '2026-12-07']]);
    });

    it('leaves the others moved when one is refused, and says how many moved', async () => {
      held.send.mockImplementation((args: unknown) =>
        (args as { payload: { itemId: string } }).payload.itemId === 'tomorrow' ? Promise.reject(new Error('refused')) : Promise.resolve({ ok: true, applied: true }),
      );
      await showBoard();

      await carryPicked('today', 'No date');

      expect(await screen.findByText(/2 of 3 items moved to No date\. 1 not moved\./)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();

      // One Undo puts back the two that moved, and leaves the refused one alone.
      held.send.mockClear();
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(due()).toHaveLength(2));
      expect(due()).toEqual([['today', '2026-12-07'], ['wednesday', '2026-12-09']]);
    });
  });

  describe('a drop on another card’s middle is still a question about that Item', () => {
    it('asks Child of or Merge into and changes no date', async () => {
      await loadNestingDrag();
      await showBoard({ rows: [{ ...TODAY, source: 'internal' }, { ...TOMORROW, source: 'internal' }] as Item[] });
      const row = (title: string) => cardOf(title).querySelector<HTMLElement>('[data-item-row]')!;
      const carried = { types: [ITEM_BEING_DRAGGED], getData: () => 'today', setData: vi.fn(), dropEffect: '' };
      row('Send the report').getBoundingClientRect = () => ({ top: 100, height: 40, left: 0, width: 300 }) as DOMRect;
      const aimed = (kind: 'dragOver' | 'drop') => {
        const event = createEvent[kind](row('Send the report'), { dataTransfer: carried });
        Object.defineProperty(event, 'clientY', { value: 120 });
        Object.defineProperty(event, 'clientX', { value: 150 });
        fireEvent(row('Send the report'), event);
      };

      fireEvent.dragStart(row('Book the dentist'), { dataTransfer: carried });
      // A row takes a drop inside only once the pointer has rested on it for half a second.
      let clock = 10_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      for (let tick = 0; tick < 6; tick += 1) {
        aimed('dragOver');
        clock += 100;
      }
      aimed('drop');
      await act(async () => {
        await import('../../../src/components/RowDropOutcome');
        for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      });

      const asked = within(await screen.findByRole('menu', { name: 'Dropped on an Item' }));
      expect(asked.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Child of Send the report', 'Merge into Send the report']);
      expect(sent()).toEqual([]);
    });
  });
});
