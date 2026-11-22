import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_DASHBOARD_FILTER, type AgentRun, type ChildRow, type Filing, type Item, type Panel, type PanelContents, type WorkspaceSnapshot } from '@cockpit/shared';
import StageBoard from '../../../src/components/StageBoard';
import { foldEveryParent } from '../../../src/unfoldedParents';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { UndoWhatJustHappened } from '../../../src/undo';
import { dashboardScope, endSelection } from '../../../src/selection';

/**
 * F1: "Board view: a Panel can only be a list" (issue 1896). What is asked here
 * is the board's own wiring - what a card says, which command a drop sends and
 * where it sends none. Which column each card is in is settled in
 * packages/shared/tests/unit/domain/panel-board.test.ts, whether the store
 * accepts what is sent against a real store in the integration tests, and that
 * a drag really works in a browser, with a layout engine, in
 * tests/e2e/panels.test.ts.
 */

const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  children: [] as ChildRow[],
  panels: [] as Panel[],
  runs: [] as AgentRun[],
  send: vi.fn((_args?: unknown) => Promise.resolve({ ok: true, applied: true })),
  /** The row's own changes (`useCommand`), and what the next one is refused with. */
  mutate: vi.fn((_args?: unknown, _options?: unknown) => {}),
  refuses: null as Error | null,
  /** What the row's next change waits for before it is answered, where a test holds the answer back. */
  answer: null as Promise<unknown> | null,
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
      duplicates: [],
      filings: held.filings,
      children: held.children,
      stageLists: [
        {
          id: 'jobs',
          stages: [
            { id: 'applied', name: 'Applied', deleted: false },
            { id: 'interview', name: 'Interview', deleted: false },
          ],
        },
      ],
      agentRuns: held.runs,
      generatedAt: '2026-11-22T09:00:00.000Z',
    }) as unknown as WorkspaceSnapshot;
  return {
    ...actual,
    useSendCommand: () => held.send,
    // Done, Dismiss and the row's own changes: recorded, a refusal reaching the options a caller gave.
    useCommand: () => ({
      mutate: (args: unknown, options?: { onError?: (failure: unknown) => void }) => {
        held.mutate(args, options);
        if (held.refuses) options?.onError?.(held.refuses);
      },
      mutateAsync: (args: unknown) => {
        held.mutate(args);
        if (held.answer) return held.answer;
        return held.refuses ? Promise.reject(held.refuses) : Promise.resolve({ ok: true, applied: true });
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
    dueDate: null,
    ...over,
  }) as Item;

const JOBS_PANEL = { id: 'jobs-panel', tenantId: 'tenant', dashboardId: 'd', name: 'Job search', kind: 'items', format: 'plain', body: '', readOnly: false, neverPropose: false, filter: null, sort: null, columns: null, stageListId: 'jobs', view: 'board' } as Panel;

const ACME = anItem('acme', 'Acme', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'applied', waitingSince: '2026-11-18T09:00:00.000Z' });
const NORTHWIND = anItem('northwind', 'Northwind');
const LOOSE = anItem('loose', 'Wingtip', { startedAt: '2026-11-20T09:00:00.000Z' });

const fileOn = (...ids: string[]): Filing[] => ids.map((itemId, position) => ({ itemId, panelId: 'jobs-panel', position }) as Filing);

/** What a board's Done is worked out from: the Items it was handed, filed on the Panel, as the Dashboard would hold them. */
const contentsOf = (panel: Panel, items: Item[]): PanelContents => ({
  items,
  filings: items.map((one, position) => ({ itemId: one.id, panelId: panel.id, position }) as Filing),
  panelsInWorkspace: [panel],
  dashboards: [],
  filter: NO_DASHBOARD_FILTER,
  withAttachments: new Set(),
  withRun: new Set(),
  today: '2026-11-22',
});

const dataTransfer = () => ({ types: ['application/x-cockpit-card'], setData: vi.fn(), getData: () => '', dropEffect: '', effectAllowed: '' });

async function showBoard(over: { finished?: Item[]; rows?: Item[]; items?: Item[]; sorted?: boolean; gathered?: boolean; oneColumn?: boolean } = {}) {
  const rows = over.rows ?? [NORTHWIND, ACME];
  held.items = over.items ?? rows;
  held.filings = fileOn(...rows.map((row) => row.id));
  held.panels = [JOBS_PANEL];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const board = (shown: Item[]) => (
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <StageBoard
          panel={JOBS_PANEL}
          workspaceId="ws-work"
          rows={shown}
          sorted={over.sorted ?? false}
          gathered={over.gathered ?? false}
          contents={contentsOf(JOBS_PANEL, [...shown, ...(over.finished ?? [])])}
        />
      </UndoWhatJustHappened>
    </QueryClientProvider>
  );
  const view = render(board(rows));
  // The Workspace's read, which names the stages, has landed once their columns are drawn.
  if (over.oneColumn) await screen.findByRole('tab', { name: /^Applied/ });
  else await screen.findByRole('region', { name: 'Applied' });
  await act(async () => {});
  /** The same board drawn with other rows, as a change landing elsewhere draws it. */
  return (shown: Item[]) => view.rerender(board(shown));
}

const column = (name: string) => screen.getByRole('region', { name });
/** A card, from its title: the frame the row is drawn in, which is what is dragged. */
const cardOf = (title: string) => screen.getByText(title).closest('[data-card]') as HTMLElement;
/** What the row's own commands sent, apart from what a drop sent. */
const endEverySelection = () => endSelection(dashboardScope('d'));
const asked = () => held.mutate.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> });

/** Picks a card up and lets it go on a column. */
async function drag(title: string, onto: string) {
  const card = cardOf(title);
  const carried = dataTransfer();
  fireEvent.dragStart(card, { dataTransfer: carried });
  fireEvent.dragOver(column(onto), { dataTransfer: carried, clientY: 1 });
  fireEvent.drop(column(onto), { dataTransfer: carried, clientY: 1 });
  fireEvent.dragEnd(card, { dataTransfer: carried });
  await act(async () => {});
}

const sent = () => held.send.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> });

/** A screen of this width, which is what a phone is to the board (`window.innerWidth`). */
const screenOf = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

beforeEach(() => {
  held.send.mockClear();
  held.mutate.mockClear();
  held.refuses = null;
  held.answer = null;
  held.width = null;
  screenOf(1280);
  // The row's own phone layout reads the media query, which follows the screen the test says it is.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') && window.innerWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  localStorage.clear();
  held.runs = [];
  // The board's own clock, so what was finished "in the last day" is the same on every run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T09:00:00.000Z'));
  foldEveryParent();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Panels', () => {
  describe('a board card shows the Item’s title, wait, due date and children', () => {
    it('says since when a waiting Item has waited, and an empty stage invites a drop', async () => {
      await showBoard();

      expect(within(column('Applied')).getByText(/Waiting since/)).toBeTruthy();
      expect(within(column('Interview')).getByText('Drop an item here')).toBeTruthy();
    });

    it('shows a parent as n of m done and unfolds its children inside the card, each with its own wait', async () => {
      const parent = anItem('parent', 'Acme loop', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'interview', childrenCount: 3, childrenDone: 2 });
      const open = anItem('kid', 'Email recruiter', { waitingSince: '2026-11-19T09:00:00.000Z' });
      held.children = [{ parentId: 'parent', childId: 'kid', position: 0 }];
      await showBoard({ rows: [parent, open], items: [parent, open] });

      expect(screen.queryByText('Email recruiter')).toBeNull();
      expect(within(column('Interview')).getByText(/2 of 3 done/)).toBeTruthy();
      // The child filed on the Panel is inside its parent's card, not a card of its own.
      expect(within(column('To do')).queryByText('Email recruiter')).toBeNull();

      await userEvent.click(await screen.findByRole('button', { name: 'Unfold Acme loop' }));

      const card = within(column('Interview'));
      expect(card.getByText('Email recruiter')).toBeTruthy();
      expect(card.getAllByText(/Waiting since/)).toHaveLength(1);
      held.children = [];
    });

    it('draws the Items it is given as finished in Done', async () => {
      await showBoard({ finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z' })] });

      expect(within(column('Done')).getByText('Litware')).toBeTruthy();
    });

    it('draws no due pill on a finished card, which has nothing left to be late for', async () => {
      await showBoard({ finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z', dueDate: '2026-11-01' })] });

      expect(within(column('Done')).queryByText(/overdue|due/i)).toBeNull();
    });

    it('says what a card in Unsupported has instead of a column', async () => {
      await showBoard({ rows: [LOOSE] });

      expect(within(column('Unsupported')).getByText('In progress, no stage')).toBeTruthy();
    });
  });

  describe('dropping a card on a column sends the change the column means', () => {
    it.each([
      { situation: 'onto a stage, started in that stage', card: 'Northwind', onto: 'Interview', sends: [{ name: 'set_started', started: true, stageId: 'interview' }] },
      { situation: 'onto To do, to do', card: 'Acme', onto: 'To do', sends: [{ name: 'set_started', started: false }] },
      { situation: 'onto Done, finished', card: 'Acme', onto: 'Done', sends: [{ name: 'set_done', done: true }] },
    ])('$situation', async ({ card, onto, sends }) => {
      await showBoard();

      await drag(card, onto);

      expect(sent().map(({ name, payload }) => ({ name, ...Object.fromEntries(Object.entries(payload).filter(([key]) => ['started', 'stageId', 'done'].includes(key))) }))).toEqual(sends);
    });

    it('onto In progress, on a Panel without stages, started with no stage', async () => {
      const plain = { ...JOBS_PANEL, stageListId: null } as Panel;
      held.items = [NORTHWIND];
      held.filings = fileOn('northwind');
      held.panels = [plain];
      render(
        <QueryClientProvider client={new QueryClient()}>
          <UndoWhatJustHappened>
            <StageBoard panel={plain} workspaceId="ws-work" rows={[NORTHWIND]} sorted={false} gathered={false} contents={contentsOf(plain, [NORTHWIND])} />
          </UndoWhatJustHappened>
        </QueryClientProvider>,
      );
      await screen.findByRole('group', { name: 'Job search as a board' });

      await drag('Northwind', 'In progress');

      expect(sent().map(({ name, payload }) => [name, payload.started, payload.stageId])).toEqual([['set_started', true, null]]);
    });

    it('is carried by a drag that starts on a link inside the card, such as its source', async () => {
      await showBoard({ rows: [anItem('linked', 'Linked', { source: 'gmail', sourceLink: 'https://mail.example/1' })] });
      const link = within(cardOf('Linked')).getByRole('link');
      const carried = dataTransfer();

      fireEvent.dragStart(link, { dataTransfer: carried });
      // The card's frame alone owns the drag: the row's own type, which a list or a child list would take, is not on it.
      expect(carried.setData.mock.calls.map(([type]) => type)).not.toContain(ITEM_BEING_DRAGGED);
      fireEvent.dragOver(column('Applied'), { dataTransfer: carried, clientY: 1 });
      fireEvent.drop(column('Applied'), { dataTransfer: carried, clientY: 1 });
      await act(async () => {});

      expect(sent().map(({ name, payload }) => [name, payload.stageId])).toEqual([['set_started', 'applied']]);
    });

    it('onto Unsupported is not a drop target', async () => {
      await showBoard({ rows: [NORTHWIND, LOOSE] });

      await drag('Northwind', 'Unsupported');

      expect(sent()).toEqual([]);
    });

    it('names the agent run Done ended in the Undo, so it comes back with the Item', async () => {
      held.runs = [{ id: 'run-1', itemId: 'acme' } as AgentRun];
      await showBoard();

      await drag('Acme', 'Done');
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));

      expect(sent().at(-1)).toMatchObject({ name: 'set_done', payload: { itemId: 'acme', done: false, reopensRunId: 'run-1' } });
    });

    it('keeps a wait when the card moves, because the commands it sends never end one', async () => {
      await showBoard();

      await drag('Acme', 'Interview');

      expect(sent().map(({ name }) => name)).toEqual(['set_started']);
    });
  });

  describe('a card dropped within its own column reorders only a Panel in manual order', () => {
    const two = [anItem('a', 'First'), anItem('b', 'Second')];

    it('changes the Panel’s order on a manual Panel', async () => {
      await showBoard({ rows: two });
      const carried = dataTransfer();
      const card = cardOf('First');
      // jsdom has no layout, so every card's middle is at 0: a pointer below it is past both.
      fireEvent.dragStart(card, { dataTransfer: carried });
      fireEvent.dragOver(column('To do'), { dataTransfer: carried, clientY: 5 });
      // jsdom carries no pointer position through a drop event, so it is put on the event itself.
      const letGo = createEvent.drop(column('To do'), { dataTransfer: carried });
      Object.defineProperty(letGo, 'clientY', { value: 5 });
      fireEvent(column('To do'), letGo);
      await act(async () => {});
      await waitFor(() => expect(sent()).toHaveLength(1));

      expect(sent()[0]).toMatchObject({ name: 'add_item_to_panel', payload: { itemId: 'a', panelId: 'jobs-panel', order: ['b', 'a'] } });
    });

    it.each([
      { way: 'down, past the second card', card: 'First', y: 160, before: 'c' },
      { way: 'up, between the first and second', card: 'Third', y: 60, before: 'b' },
    ])('draws the landing line where the card will land when it is dragged $way', async ({ card: dragged, y, before }) => {
      const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];
      await showBoard({ rows: three });
      // jsdom has no layout: the cards are put 100 apart, so a pointer at 150 is between the second and third.
      three.forEach((one, at) => {
        cardOf(one.title).getBoundingClientRect = () => ({ top: at * 100, height: 100 }) as DOMRect;
      });
      const carried = dataTransfer();

      fireEvent.dragStart(cardOf(dragged), { dataTransfer: carried });
      // jsdom carries no pointer position through a drag event, so it is put on the event itself.
      const over = createEvent.dragOver(column('To do'), { dataTransfer: carried });
      Object.defineProperty(over, 'clientY', { value: y });
      fireEvent(column('To do'), over);

      const lineBefore = document.querySelector('[data-column="to_do"] li[aria-hidden="true"]')!.nextElementSibling!;
      expect(lineBefore.getAttribute('data-card')).toBe(before);
    });

    it('does not reorder Done, which is always newest finished first', async () => {
      const recent = (id: string, title: string, hour: number) => anItem(id, title, { completedAt: `2026-11-22T0${hour}:00:00.000Z` });
      await showBoard({ rows: [], finished: [recent('x', 'Newer', 8), recent('y', 'Older', 7)] });
      const carried = dataTransfer();
      const card = cardOf('Newer');

      fireEvent.dragStart(card, { dataTransfer: carried });
      fireEvent.dragOver(column('Done'), { dataTransfer: carried, clientY: 5 });
      expect(document.querySelector('[data-column="done"] li[aria-hidden="true"]')).toBeNull();
      fireEvent.drop(column('Done'), { dataTransfer: carried, clientY: 5 });
      await act(async () => {});

      expect(sent()).toEqual([]);
    });

    it('is refused on a sorted Panel, which draws no landing line either', async () => {
      await showBoard({ rows: two, sorted: true });
      const carried = dataTransfer();
      const card = cardOf('First');

      fireEvent.dragStart(card, { dataTransfer: carried });
      fireEvent.dragOver(column('To do'), { dataTransfer: carried, clientY: 5 });
      expect(document.querySelector('[data-column="to_do"] li[aria-hidden="true"]')).toBeNull();
      fireEvent.drop(column('To do'), { dataTransfer: carried, clientY: 5 });
      await act(async () => {});

      expect(sent()).toEqual([]);
    });
  });

  describe('a board shows every column when they fit and one at a time when they do not', () => {
    it.each([
      { situation: 'a desk Panel with room for every column', width: 900, screen: 1280, oneColumn: false },
      { situation: 'a desk Panel too narrow for its columns', width: 380, screen: 1280, oneColumn: true },
      { situation: 'a phone, whatever the Panel’s width', width: 900, screen: 390, oneColumn: true },
    ])('$situation', async ({ width, screen, oneColumn }) => {
      held.width = width;
      screenOf(screen);
      await showBoard({ oneColumn });

      expect(tabsShown().length > 0).toBe(oneColumn);
      expect(regionShown('Applied')).toBe(!oneColumn);
    });

    it('draws every column again, nothing stored changed, once the Panel is wide enough', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      await userEvent.click(screen.getByRole('tab', { name: /^Interview/ }));
      const stored = JSON.stringify({ ...localStorage });

      held.width = 900;
      cleanup();
      await showBoard();

      expect(regionShown('Interview')).toBe(true);
      expect(JSON.stringify({ ...localStorage })).toBe(stored);
    });

    it('draws an Unsupported tab only while it holds a card', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      expect(screen.queryByRole('tab', { name: /^Unsupported/ })).toBeNull();

      cleanup();
      await showBoard({ rows: [NORTHWIND, LOOSE], oneColumn: true });
      expect(screen.getByRole('tab', { name: /^Unsupported/ }).textContent).toBe('Unsupported1');
    });

    it('says each column’s count on its tab, none for an empty one, and shows the chosen tab’s cards', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });

      expect(screen.getByRole('tab', { name: /^To do/ }).textContent).toBe('To do1');
      expect(screen.getByRole('tab', { name: /^Interview/ }).textContent).toBe('Interview');
      expect(screen.getByRole('tab', { name: /^To do/ }).getAttribute('aria-selected')).toBe('true');
      expect(within(screen.getByRole('tabpanel')).getByText('Northwind')).toBeTruthy();
      expect(screen.queryByText('Acme')).toBeNull();
    });
  });

  describe('a card moves by its tab at a desk and by Status on a phone', () => {
    it('drag a card onto another tab, and it is moved to that stage', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      const card = cardOf('Northwind');
      const carried = dataTransfer();

      fireEvent.dragStart(card, { dataTransfer: carried });
      fireEvent.dragOver(screen.getByRole('tab', { name: /^Interview/ }), { dataTransfer: carried });
      fireEvent.drop(screen.getByRole('tab', { name: /^Interview/ }), { dataTransfer: carried });
      fireEvent.dragEnd(card, { dataTransfer: carried });
      await act(async () => {});

      expect(sent().map(({ name, payload }) => [name, payload.itemId, payload.started, payload.stageId])).toEqual([['set_started', 'northwind', true, 'interview']]);
    });

    it('a card let go on the tab it is on, or on Unsupported’s, sends nothing', async () => {
      held.width = 380;
      await showBoard({ rows: [NORTHWIND, LOOSE], oneColumn: true });
      const card = cardOf('Northwind');
      const carried = dataTransfer();

      fireEvent.dragStart(card, { dataTransfer: carried });
      for (const tab of [/^To do/, /^Unsupported/]) {
        fireEvent.dragOver(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
        fireEvent.drop(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
      }
      await act(async () => {});

      expect(sent()).toEqual([]);
    });

    it('on a phone a card has no drag and no separate Status button: its menu is the row’s', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });

      expect(cardOf('Northwind').getAttribute('draggable')).toBe('false');
      expect(screen.queryByRole('button', { name: /^Status of/ })).toBeNull();
      expect(within(cardOf('Northwind')).getByRole('button', { name: 'Item actions' })).toBeTruthy();
    });

    it('on a finger at a desk’s width, a narrow Panel’s card still drags, and has no Status button either', async () => {
      vi.stubGlobal(
        'matchMedia',
        (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
      );
      try {
        held.width = 380;
        await showBoard({ oneColumn: true });
        // A mouse beside a finger still drags: draggable stays, and touch ignores it.
        expect(cardOf('Northwind').getAttribute('draggable')).toBe('true');
        expect(screen.queryByRole('button', { name: /^Status of/ })).toBeNull();
        expect(screen.queryByText(/Drag a card onto a tab/)).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('a card is the Item’s list row, with its menu', () => {
    /** Opens a card's menu from its ⋮ and goes into Status, as the list's row does. */
    async function chooseStatus(title: string, choice: string | RegExp) {
      await userEvent.click(within(cardOf(title)).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');
      await userEvent.click(await screen.findByRole('menuitemradio', { name: choice }));
    }

    it('shows what the list row shows: flag, ¶, overdue pill, Next, source and age', async () => {
      const full = anItem('full', 'Twee documenten', {
        priority: 'high',
        description: 'Iets',
        nextAction: 'Beide documenten afprinten',
        source: 'gmail',
        sender: 'Léonie',
        dueDate: '2026-11-19',
        createdAt: '2026-11-17T09:00:00.000Z',
      });
      await showBoard({ rows: [full] });
      const card = within(cardOf('Twee documenten'));

      expect(card.getByLabelText('High priority')).toBeTruthy();
      expect(card.getByLabelText('Has a description')).toBeTruthy();
      expect(card.getByText(/Overdue/)).toBeTruthy();
      expect(card.getByText('Next:')).toBeTruthy();
      expect(card.getByText('Beide documenten afprinten', { exact: false })).toBeTruthy();
      expect(card.getByText(/Due /)).toBeTruthy();
      expect(card.getByText('5d')).toBeTruthy();
    });

    it('shows an Item with nothing but a title with a faint flag and its source', async () => {
      await showBoard({ rows: [NORTHWIND] });
      const card = within(cardOf('Northwind'));

      // A level-less flag is decorative: nothing names it.
      expect(card.queryByRole('img')).toBeNull();
      expect(card.queryByText(/Next:|Open ↗|Due /)).toBeNull();
    });

    it('opens the row’s own menu from ⋮ and from a right-click, the same entries', async () => {
      await showBoard();
      await userEvent.click(within(cardOf('Northwind')).getByRole('button', { name: 'Item actions' }));
      const fromTheDots = (await screen.findAllByRole('menuitem')).map((one) => one.textContent);
      await userEvent.keyboard('{Escape}');

      fireEvent.contextMenu(cardOf('Northwind').querySelector('[data-item-row]')!);
      const fromTheMouse = (await screen.findAllByRole('menuitem')).map((one) => one.textContent);

      expect(fromTheDots).toContain('Move to…');
      expect(fromTheDots).toContain('Also show on…');
      expect(fromTheMouse).toEqual(fromTheDots);
    });

    it('offers the board’s columns in Status, with the card’s own ticked', async () => {
      await showBoard();
      await userEvent.click(within(cardOf('Northwind')).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');

      const choices = await screen.findAllByRole('menuitemradio');
      expect(choices.map((one) => one.textContent)).toEqual(['To do✓', 'Applied', 'Interview', 'Done']);
    });

    it('moves the card to the stage chosen in Status, with the row’s own command', async () => {
      await showBoard();

      await chooseStatus('Northwind', 'Interview');

      expect(asked().map(({ name, payload }) => [name, payload.itemId, payload.started, payload.stageId])).toEqual([['set_started', 'northwind', true, 'interview']]);
    });

    it('says why in the undo bar when the server refuses a stage chosen in the menu', async () => {
      held.refuses = new Error('That stage is gone.');
      await showBoard();

      await chooseStatus('Northwind', 'Interview');

      expect(await screen.findByText(/“Northwind” was not moved\./)).toBeTruthy();
    });

    it('still says why when the card has left its column, and its row with it, before the refusal arrives', async () => {
      let refuse: (failure: Error) => void = () => {};
      held.answer = new Promise((_, reject) => (refuse = reject));
      const redraw = await showBoard();

      await chooseStatus('Northwind', 'Interview');
      redraw([]);
      await act(async () => {});
      expect(screen.queryByText('Northwind')).toBeNull();
      await act(async () => refuse(new Error('That stage is gone.')));

      expect(await screen.findByText(/“Northwind” was not moved\./)).toBeTruthy();
    });

    it('offers a Filter panel’s own stages in Status, for an Item filed on a Panel with none', async () => {
      const filter = { ...JOBS_PANEL, id: 'due', name: 'Due soon', kind: 'filter', filter: { sets: [], groupBy: 'none' } } as unknown as Panel;
      held.items = [NORTHWIND];
      held.filings = [{ itemId: 'northwind', panelId: 'plain', position: 0 } as Filing];
      held.panels = [{ ...JOBS_PANEL, id: 'plain', name: 'Plain', stageListId: null, view: 'list' } as Panel, filter];
      render(
        <QueryClientProvider client={new QueryClient()}>
          <UndoWhatJustHappened>
            <StageBoard panel={filter} workspaceId="ws-work" rows={[NORTHWIND]} sorted={false} gathered contents={contentsOf(filter, [NORTHWIND])} />
          </UndoWhatJustHappened>
        </QueryClientProvider>,
      );
      await screen.findByRole('region', { name: 'Applied' });

      // A Filter's own board: its Item is filed on a Panel with no stages, yet Status offers the Filter's.
      await chooseStatus('Northwind', 'Interview');

      expect(asked().map(({ name, payload }) => [name, payload.itemId, payload.started, payload.stageId])).toEqual([['set_started', 'northwind', true, 'interview']]);
    });

    it('reopens a finished card chosen another status, which set_started would refuse', async () => {
      await showBoard({ rows: [], finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z' })] });

      await chooseStatus('Litware', 'To do');

      expect(sent().map(({ name, payload }) => [name, payload.itemId, payload.done])).toEqual([['set_done', 'litware', false]]);
    });

    it('draws a card in Done without the ✓ and without a deadline', async () => {
      await showBoard({ finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z', dueDate: '2026-11-01' })] });

      expect(within(cardOf('Litware')).queryByRole('button', { name: 'Mark done' })).toBeNull();
      expect(within(cardOf('Litware')).queryByText(/Due |Overdue/)).toBeNull();
    });
  });

  describe('a card is picked as a row is', () => {
    /** The cards that are picked, whatever column they are in. */
    const picked = () => [...document.querySelectorAll('[data-card] [data-item-row].row-picked')].map((row) => row.textContent);
    const rowOf = (title: string) => cardOf(title).querySelector<HTMLElement>('[data-item-row]')!;

    it('a click picks that card alone, and opens nothing', async () => {
      await showBoard();
      await userEvent.click(rowOf('Acme'));
      await userEvent.click(rowOf('Northwind'));

      expect(picked()).toHaveLength(1);
      expect(picked()[0]).toContain('Northwind');
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('ctrl-click adds a card, and shift-click picks the span in column order', async () => {
      const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];
      await showBoard({ rows: three });

      await userEvent.click(rowOf('First'));
      fireEvent.click(rowOf('Third'), { shiftKey: true });

      expect(picked().map((text) => ['First', 'Second', 'Third'].find((title) => text!.includes(title)))).toEqual(['First', 'Second', 'Third']);
    });

    it('ctrl-click picks a second card, and ending the selection leaves none', async () => {
      await showBoard();
      await userEvent.click(rowOf('Northwind'));
      fireEvent.click(rowOf('Acme'), { ctrlKey: true });
      expect(picked()).toHaveLength(2);

      endEverySelection();
      await act(async () => {});

      expect(picked()).toHaveLength(0);
    });

    it('does not pick a card in Done, whose Item is finished', async () => {
      await showBoard({ rows: [], finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z' })] });

      await userEvent.click(rowOf('Litware'));

      expect(picked()).toHaveLength(0);
    });
  });

  describe('on a phone a card swipes as a row does', () => {
    /** A finger down on the card's row, drawn across by `dx` and lifted. */
    function swipe(title: string, dx: number) {
      const row = cardOf(title).querySelector<HTMLElement>('[data-item-row]')!;
      const base = { pointerType: 'touch', pointerId: 1, clientY: 10 };
      fireEvent.pointerDown(row, { ...base, clientX: 200 });
      fireEvent.pointerMove(row, { ...base, clientX: 200 + dx });
      fireEvent.pointerUp(row, { ...base, clientX: 200 + dx });
    }

    it('left dismisses with an Undo, and right opens Move to…', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });

      swipe('Northwind', -200);
      expect(asked().map(({ name }) => name)).toEqual(['set_dismissed']);
      expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();

      swipe('Northwind', 200);
      expect(await screen.findByText(/Move “Northwind”/)).toBeTruthy();
    });

    it('switching a tab fires no swipe', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });

      await userEvent.click(screen.getByRole('tab', { name: /^Applied/ }));

      expect(asked()).toEqual([]);
    });
  });

  describe('the chosen tab is remembered per Panel on this device', () => {
    it('opens the tab chosen last time, and keeps one per Panel', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      await userEvent.click(screen.getByRole('tab', { name: /^Applied/ }));
      expect(screen.getByRole('tab', { name: /^Applied/ }).getAttribute('aria-selected')).toBe('true');
      cleanup();

      await showBoard({ oneColumn: true });

      expect(screen.getByRole('tab', { name: /^Applied/ }).getAttribute('aria-selected')).toBe('true');
      expect(localStorage.getItem('cockpit.board-tab.other-panel')).toBeNull();
    });

    it('falls back to To do where the tab’s stage has been deleted', async () => {
      localStorage.setItem('cockpit.board-tab.jobs-panel', 'a-stage-since-deleted');
      held.width = 380;
      await showBoard({ oneColumn: true });

      expect(screen.getByRole('tab', { name: /^To do/ }).getAttribute('aria-selected')).toBe('true');
    });

    it('moves the choice with the arrow keys', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      screen.getByRole('tab', { name: /^To do/ }).focus();

      await userEvent.keyboard('{ArrowRight}');

      expect(screen.getByRole('tab', { name: /^Applied/ }).getAttribute('aria-selected')).toBe('true');
      expect(localStorage.getItem('cockpit.board-tab.jobs-panel')).toBe('applied');
    });
  });
});

const tabsShown = () => screen.queryAllByRole('tab');
const regionShown = (name: string) => screen.queryByRole('region', { name }) !== null;
