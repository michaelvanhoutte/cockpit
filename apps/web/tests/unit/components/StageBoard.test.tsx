import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_DASHBOARD_FILTER, type AgentRun, type ChildRow, type Filing, type Item, type Panel, type PanelContents, type WorkspaceSnapshot } from '@cockpit/shared';
import StageBoard from '../../../src/components/StageBoard';
import { CaptureOpenerContext, type CaptureOpening } from '../../../src/captureOpener';
import StageLossQuestion from '../../../src/components/StageLossQuestion';
import { DragKeyLabel } from '../../../src/components/DragKeyLabel';
import { forgetStageQuestion } from '../../../src/stageQuestion';
import { foldEveryParent } from '../../../src/unfoldedParents';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { UndoWhatJustHappened } from '../../../src/undo';
import { CommandRefused } from '../../../src/api/client';
import { dashboardScope, endSelection, inboxScope, pickedNow, updateSelection } from '../../../src/selection';
import { landItem, liftItem, panelLiftedFrom } from '../../../src/itemInTheAir';
import { loadNestingDrag } from '../../../src/components/useNestingDrop';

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
  send: vi.fn((_args?: unknown, _behind?: unknown) => Promise.resolve({ ok: true, applied: true })),
  /** The row's own changes (`useCommand`), and what the next one is refused with. */
  mutate: vi.fn((_args?: unknown, _options?: unknown) => {}),
  refuses: null as Error | null,
  /** What the row's next change waits for before it is answered, where a test holds the answer back. */
  answer: null as Promise<unknown> | null,
  /** What the measured width of the board is, where a test has one to say. */
  width: null as number | null,
  /** The Endings of the list the board's Panel uses, and what the Workspace's read counts of its older closings. */
  endings: [] as { id: string; name: string; deleted: boolean }[],
  closedCounts: [] as { panelId: string; endingId: string | null; count: number }[],
  /** What an ending row's read answers: a page for the ending asked about, or a refusal. */
  page: vi.fn((_ending: string, _before: { completedAt: string; id: string } | null): Promise<unknown> => Promise.reject(new Error('no page'))),
}));

vi.mock('../../../src/api/client', async () => {
  const actual = await vi.importActual<typeof import('../../../src/api/client')>('../../../src/api/client');
  return {
    ...actual,
    fetchClosedItems: (_workspaceId: string, _panelId: string, ending: string, before: { completedAt: string; id: string } | null) =>
      held.page(ending, before),
  };
});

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
      stageLists: [
        {
          id: 'jobs',
          stages: [
            { id: 'applied', name: 'Applied', deleted: false },
            { id: 'interview', name: 'Interview', deleted: false },
          ],
          endings: held.endings,
        },
        { id: 'psy', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] },
      ],
      closedCounts: held.closedCounts,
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
    endingId: null,
    category: null,
    dueDate: null,
    ...over,
  }) as Item;

const JOBS_PANEL = { id: 'jobs-panel', tenantId: 'tenant', dashboardId: 'd', name: 'Job search', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null, stageListId: 'jobs', view: 'board' } as Panel;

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

/** What a drag carries, which a browser hands over only once the drag has started: the data set on it, and its types. */
const dataTransfer = () => {
  const store = new Map<string, string>();
  return {
    get types() {
      return [...store.keys()];
    },
    setData: vi.fn((type: string, value: string) => void store.set(type, value)),
    getData: (type: string) => store.get(type) ?? '',
    setDragImage: vi.fn(),
    dropEffect: '',
    effectAllowed: '',
  };
};

/** The keys held on a drag event. jsdom carries none through one, so each is put on the event itself, with a pointer place. */
type Keys = { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean };
const withKeys = (event: Event, keys: Keys) => {
  for (const [key, value] of Object.entries({ clientX: 40, clientY: 60, ...keys })) Object.defineProperty(event, key, { value });
  return event;
};

/** What is on the Dashboard beside this board: a list Panel and what is filed on it, which a row or a card is dragged from. */
const LIST_PANEL = { ...JOBS_PANEL, id: 'list-panel', name: 'Reading', stageListId: null, view: 'list' } as Panel;
const KATROL = anItem('katrol', 'Katrol', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' });
const SLOOP = anItem('sloop', 'Sloop');
const BRUG = anItem('brug', 'Brug', { startedAt: '2026-11-20T09:00:00.000Z' });

async function showBoard(over: { finished?: Item[]; rows?: Item[]; items?: Item[]; sorted?: boolean; categoryHeaded?: boolean; dateHeaded?: boolean; gathered?: boolean; oneColumn?: boolean; elsewhere?: Item[]; elsewhereList?: string; capture?: ((opening: CaptureOpening) => void) | undefined } = {}) {
  const rows = over.rows ?? [NORTHWIND, ACME];
  const elsewhere = over.elsewhere ?? [];
  held.items = [...(over.items ?? rows), ...elsewhere];
  held.filings = [...fileOn(...rows.map((row) => row.id)), ...elsewhere.map((one, position) => ({ itemId: one.id, panelId: LIST_PANEL.id, position }) as Filing)];
  held.panels = [JOBS_PANEL, over.elsewhereList ? ({ ...LIST_PANEL, stageListId: over.elsewhereList } as Panel) : LIST_PANEL];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const board = (shown: Item[], gathered = over.gathered ?? false) => (
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <CaptureOpenerContext.Provider value={over.capture ?? null}>
        <StageBoard
          panel={JOBS_PANEL}
          workspaceId="ws-work"
          rows={shown}
          sorted={over.sorted ?? false}
          categoryHeaded={over.categoryHeaded ?? false}
          dateHeaded={over.dateHeaded ?? false}
          gathered={gathered}
          contents={contentsOf(JOBS_PANEL, [...shown, ...(over.finished ?? [])])}
        />
        <DragKeyLabel />
        </CaptureOpenerContext.Provider>
      </UndoWhatJustHappened>
    </QueryClientProvider>
  );
  const view = render(board(rows));
  // The Workspace's read, which names the stages, has landed once their columns are drawn.
  if (over.oneColumn) await screen.findByRole('tab', { name: /^Applied/ });
  else await screen.findByRole('region', { name: 'Applied' });
  await act(async () => {});
  /** The same board drawn with other rows, as a change landing elsewhere draws it. */
  return (shown: Item[], gathered?: boolean) => view.rerender(board(shown, gathered));
}

const column = (name: string) => screen.getByRole('region', { name });
/** A card, from its title: the frame the row is drawn in, which is what is dragged. */
const cardOf = (title: string) => screen.getByText(title).closest('[data-card]') as HTMLElement;
/** The row inside a card, which is what is dragged, as a list's row is. */
const rowOf = (title: string) => cardOf(title).querySelector<HTMLElement>('[data-item-row]')!;
/** What the row's own commands sent, apart from what a drop sent. */
const endEverySelection = () => endSelection(dashboardScope('d'));
const asked = () => held.mutate.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> });

/** Picks a card up and lets it go on a column. */
async function drag(title: string, onto: string) {
  const card = rowOf(title);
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
  held.send.mockReset();
  held.send.mockImplementation(() => Promise.resolve({ ok: true, applied: true }));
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
  held.endings = [];
  held.closedCounts = [];
  held.page.mockReset();
  held.page.mockImplementation(() => Promise.reject(new Error('no page')));
  // The board's own clock, so what was finished "in the last day" is the same on every run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T09:00:00.000Z'));
  foldEveryParent();
});
afterEach(() => {
  landItem();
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

    it('lets a drag held near the bottom of a column scroll that column, which Chromium scrolls on its own so no browser walk can tell', async () => {
      held.endings = [{ id: 'hired', name: 'Hired', deleted: false }];
      await showBoard();

      // An opened Closed row draws its own card list, which scrolls with the Closed column around it.
      const lists = [...document.querySelectorAll('[data-cards]'), ...document.querySelectorAll('[data-closed]')].filter(
        (list) => !list.parentElement?.closest('[data-closed]'),
      );
      expect(lists.length).toBeGreaterThan(1);
      expect(document.querySelector('[data-closed]')).not.toBeNull();
      for (const list of lists) expect(list.getAttribute('data-drag-scroll')).toBe('panel');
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

    it('draws no pill on a card in a stage column, and none on plain In progress on a board without stages', async () => {
      await showBoard({ rows: [NORTHWIND, ACME, LOOSE] });

      expect(within(column('Applied')).getByText('Acme')).toBeTruthy();
      expect(cardOf('Acme').querySelector('[data-status-pill]')).toBeNull();
      // Wingtip is In progress at no stage: the plain pill is not drawn on a card.
      expect(within(cardOf('Wingtip')).queryByText('In progress')).toBeNull();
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
      // Dragged as a row is, under the row's own type, so a list or another board takes it too.
      expect(carried.setData.mock.calls.map(([type]) => type)).toContain(ITEM_BEING_DRAGGED);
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

    it('carries the stage the card left from in the Undo of a close, as one reopen', async () => {
      await showBoard();

      await drag('Acme', 'Done');
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));

      expect(sent().at(-1)).toMatchObject({ name: 'set_done', payload: { itemId: 'acme', done: false, stageId: 'applied' } });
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
      const card = rowOf('First');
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

      fireEvent.dragStart(rowOf(dragged), { dataTransfer: carried });
      // jsdom carries no pointer position through a drag event, so it is put on the event itself.
      const over = createEvent.dragOver(column('To do'), { dataTransfer: carried });
      Object.defineProperty(over, 'clientY', { value: y });
      fireEvent(column('To do'), over);

      const lineBefore = document.querySelector('[data-column="to_do"] li[aria-hidden="true"]')!.nextElementSibling!;
      expect(lineBefore.getAttribute('data-card')).toBe(before);
    });

    describe('under day headings a card is reordered within its own day and nowhere else ("Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
      const monday = { createdAt: '2024-03-04T12:00:00.000Z' };
      const saturday = { createdAt: '2024-03-02T12:00:00.000Z' };
      const days = [anItem('a', 'First', monday), anItem('c', 'Third', saturday), anItem('b', 'Second', monday)];

      /** Monday 0-110 (heading, First, Second), Saturday 110-180 (heading, Third): laid out by hand, which jsdom does not. */
      async function showDays() {
        await showBoard({ rows: days, dateHeaded: true });
        let top = 0;
        for (const element of column('To do').querySelectorAll<HTMLElement>('[data-day-heading],[data-card]')) {
          const height = element.hasAttribute('data-day-heading') ? 30 : 40;
          const from = top;
          top += height;
          element.getBoundingClientRect = () => ({ top: from, height, bottom: from + height }) as DOMRect;
        }
      }
      async function letGoAt(title: string, y: number, onto = 'To do') {
        const carried = dataTransfer();
        fireEvent.dragStart(rowOf(title), { dataTransfer: carried });
        const over = createEvent.dragOver(column(onto), { dataTransfer: carried });
        Object.defineProperty(over, 'clientY', { value: y });
        const taken = !fireEvent(column(onto), over);
        const letGo = createEvent.drop(column(onto), { dataTransfer: carried });
        Object.defineProperty(letGo, 'clientY', { value: y });
        fireEvent(column(onto), letGo);
        await act(async () => {});
        return taken;
      }

      it('sends the new order of the whole Panel when a card is let go lower within its day, the other day’s card keeping its place', async () => {
        await showDays();

        expect(await letGoAt('First', 105)).toBe(true);
        await waitFor(() => expect(sent()).toHaveLength(1));

        expect(sent()[0]).toMatchObject({ name: 'add_item_to_panel', payload: { itemId: 'a', panelId: 'jobs-panel', order: ['c', 'b', 'a'] } });
      });

      it('draws the landing line in its own day only', async () => {
        await showDays();
        const carried = dataTransfer();
        fireEvent.dragStart(rowOf('First'), { dataTransfer: carried });
        const hover = (y: number) => {
          const over = createEvent.dragOver(column('To do'), { dataTransfer: carried });
          Object.defineProperty(over, 'clientY', { value: y });
          return !fireEvent(column('To do'), over);
        };
        const lines = () => column('To do').querySelectorAll('li[aria-hidden="true"].bg-accent').length;

        expect(hover(105)).toBe(true);
        expect(lines()).toBe(1);
        // Below Second, the last card of its own day.
        expect(column('To do').querySelector('li[aria-hidden="true"].bg-accent')!.previousElementSibling!.getAttribute('data-card')).toBe('b');
        expect(hover(150)).toBe(false);
        expect(lines()).toBe(0);
      });

      it('sends nothing, and says no, when it is let go on another day', async () => {
        await showDays();

        expect(await letGoAt('First', 150)).toBe(false);

        expect(sent()).toEqual([]);
      });

      it('sends no order when it is let go on another column, which changes its status', async () => {
        await showDays();

        await letGoAt('First', 150, 'Applied');

        expect(sent().length).toBeGreaterThan(0);
        expect(sent().map(({ name }) => name)).not.toContain('add_item_to_panel');
      });
    });

    it('does not reorder Done, which is always newest finished first', async () => {
      const recent = (id: string, title: string, hour: number) => anItem(id, title, { completedAt: `2026-11-22T0${hour}:00:00.000Z` });
      await showBoard({ rows: [], finished: [recent('x', 'Newer', 8), recent('y', 'Older', 7)] });
      const carried = dataTransfer();
      const card = rowOf('Newer');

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
      const card = rowOf('First');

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
      const card = rowOf('Northwind');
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
      const card = rowOf('Northwind');
      const carried = dataTransfer();

      fireEvent.dragStart(card, { dataTransfer: carried });
      for (const tab of [/^To do/, /^Unsupported/]) {
        fireEvent.dragOver(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
        fireEvent.drop(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
      }
      await act(async () => {});

      expect(sent()).toEqual([]);
    });

    it('on a phone a card has no separate Status button: its menu is the row’s', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });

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
        expect(rowOf('Northwind').getAttribute('draggable')).toBe('true');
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

    it('shows what the list row shows: flag, due word, Next and source', async () => {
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
      expect(card.queryByLabelText('Has a description')).toBeNull();
      expect(card.getByText(/days late/)).toBeTruthy();
      expect(card.getByText('Next:')).toBeTruthy();
      expect(card.getByText('Beide documenten afprinten', { exact: false })).toBeTruthy();
      expect(card.queryByText('5d')).toBeNull();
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

      expect(fromTheDots.some((entry) => /^Place/.test(entry ?? ''))).toBe(true);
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

    it('draws a Filter panel as To do, In progress and Done, whatever list it still names, each card’s pill naming its stage ("One flow per Item", issue 1993)', async () => {
      const filter = { ...JOBS_PANEL, id: 'due', name: 'Due soon', kind: 'filter', filter: { sets: [], groupBy: 'none' } } as unknown as Panel;
      const staged = anItem('staged', 'Offsite', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'applied' });
      held.items = [NORTHWIND, staged];
      held.filings = [
        { itemId: 'northwind', panelId: 'plain', position: 0 } as Filing,
        { itemId: 'staged', panelId: 'jobs-panel', position: 0 } as Filing,
      ];
      held.panels = [{ ...JOBS_PANEL, id: 'plain', name: 'Plain', stageListId: null, view: 'list' } as Panel, JOBS_PANEL, filter];
      render(
        <QueryClientProvider client={new QueryClient()}>
          <UndoWhatJustHappened>
            <StageBoard panel={filter} workspaceId="ws-work" rows={[NORTHWIND, staged]} sorted={false} gathered contents={contentsOf(filter, [NORTHWIND, staged])} />
          </UndoWhatJustHappened>
        </QueryClientProvider>,
      );
      await screen.findByRole('region', { name: 'In progress' });

      expect(screen.getAllByRole('region').map((one) => one.getAttribute('aria-label'))).toEqual(['To do', 'In progress', 'Done']);
      // No column of this board names the stage, and a card in progress still draws no pill (issue 2167).
      expect(await within(column('In progress')).findByText('Offsite')).toBeTruthy();
      expect(cardOf('Offsite').querySelector('[data-status-pill]')).toBeNull();
      expect(within(column('In progress')).queryByText(/Applied/)).toBeNull();
      // Status offers the stages of the Panels the card is filed on, as its row does in a list: none for one filed on a Panel without.
      await userEvent.click(within(cardOf('Northwind')).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');
      expect((await screen.findAllByRole('menuitemradio')).map((one) => one.textContent)).toEqual(['To do✓', 'In progress', 'Done']);
      await userEvent.keyboard('{Escape}{Escape}');
      await userEvent.click(within(cardOf('Offsite')).getByRole('button', { name: 'Item actions' }));
      const own = await screen.findByRole('menuitem', { name: /^Status/ });
      own.focus();
      await userEvent.keyboard('{ArrowRight}');
      expect((await screen.findAllByRole('menuitemradio')).map((one) => one.textContent)).toEqual(['To do', 'Applied✓', 'Interview', 'Done']);
    });

    it('shows a child inside a card its own status, never a stage, and offers it no stage in Status ("One flow per Item", issue 1993)', async () => {
      // A child that kept a stage from before it was put inside (issue 1989): the card shows its own status.
      const child = anItem('child', 'Sub task', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'applied' });
      const parent = anItem('northwind', 'Northwind', { childrenCount: 1, childrenDone: 0 });
      held.children = [{ parentId: 'northwind', childId: 'child', position: 0 } as ChildRow];
      await showBoard({ rows: [parent], items: [parent, child] });
      await userEvent.click(await screen.findByRole('button', { name: 'Unfold Northwind' }));

      const row = within(cardOf('Northwind')).getByText('Sub task').closest('[data-item-row]') as HTMLElement;
      expect(within(row).getByText('In progress')).toBeTruthy();
      expect(within(row).queryByText(/Applied/)).toBeNull();
      await userEvent.click(within(row).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');
      expect((await screen.findAllByRole('menuitemradio')).map((one) => one.textContent)).toEqual(['To do', 'In progress✓', 'Done']);
      held.children = [];
    });

    it('offers a child filed on a Panel with endings plain Done and no ending ("Item status: let endings replace Done in Status and the close question", issue 2138)', async () => {
      const child = anItem('child', 'Sub task');
      const parent = anItem('northwind', 'Northwind', { childrenCount: 1, childrenDone: 0 });
      held.children = [{ parentId: 'northwind', childId: 'child', position: 0 } as ChildRow];
      held.endings = [{ id: 'rejected', name: 'Rejected', deleted: false }, { id: 'withdrew', name: 'Withdrew', deleted: false }];
      await showBoard({ rows: [parent, child], items: [parent, child] });
      await userEvent.click(await screen.findByRole('button', { name: 'Unfold Northwind' }));

      const row = within(cardOf('Northwind')).getByText('Sub task').closest('[data-item-row]') as HTMLElement;
      await userEvent.click(within(row).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');
      expect((await screen.findAllByRole('menuitemradio')).map((one) => one.textContent)).toEqual(['To do✓', 'In progress', 'Done']);
      held.children = [];
      held.endings = [];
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

describe('Panels', () => {
  /**
   * "Board view: a card only drags between its own board's columns" (issue 1930): a card is dragged as a row is, and a row
   * from a list, or a card from another board, lands on a column of this one. What is in the air is what a row's drag
   * records (`liftItem`), which is all a drag from another Panel is to this board.
   */
  describe('a card is dragged as a row is, plus the columns', () => {
    const SCOPE = dashboardScope('d');
    const names = () => sent().map(({ name }) => name);
    const summary = () =>
      sent().map(({ name, payload }) => [name, payload.itemId, name === 'move_item_to_panel' ? payload.panelId : (payload.stageId ?? payload.started ?? payload.done)]);

    /**
     * What a row from another Panel carries when let go on a column: one Item, or a picked few. **With Shift held unless
     * said otherwise**, which answers the move-or-add question as Move: most of what follows is about what a move does,
     * and what is asked with no key held is its own rule below.
     */
    async function letGoOn(onto: string, ids: string[], from: string | null = LIST_PANEL.id, keys: Keys = { shiftKey: true }) {
      liftItem(ids[0]!, from, ids.length > 1 ? { ids, scope: SCOPE } : null);
      if (ids.length > 1) updateSelection(SCOPE, () => ({ picked: new Set(ids), reachingFrom: null }));
      const carried = { types: [ITEM_BEING_DRAGGED], getData: (type: string) => (type === ITEM_BEING_DRAGGED ? ids[0]! : ''), setData: vi.fn(), dropEffect: '' };
      fireEvent(column(onto), withKeys(createEvent.dragOver(column(onto), { dataTransfer: carried, clientY: 1 }), keys));
      fireEvent(column(onto), withKeys(createEvent.drop(column(onto), { dataTransfer: carried, clientY: 1 }), keys));
      await act(async () => {});
    }

    afterEach(() => endEverySelection());

    describe('a row or a card from another Panel, let go on a column, asks move or add, and takes the column either way', () => {
      it('asks with no key held, and sends nothing before the answer', async () => {
        await showBoard({ elsewhere: [KATROL] });

        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});

        const question = await screen.findByRole('alertdialog');
        expect(question).toHaveTextContent('Move “Katrol” to Job search, or add it there as well?');
        expect(sent()).toEqual([]);
      });

      it.each([
        { answer: 'Move it here', sends: ['move_item_to_panel', 'set_started'] },
        { answer: 'Add it here as well', sends: ['add_item_to_panel', 'set_started'] },
      ])('answered “$answer”: $sends, the Item in the column it was let go on', async ({ answer, sends }) => {
        await showBoard({ elsewhere: [KATROL] });
        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});

        await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: answer }));
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(names()).toEqual(sends);
        expect(sent()[0]!.payload).toMatchObject({ itemId: 'katrol', panelId: 'jobs-panel' });
        expect(sent()[1]!.payload).toMatchObject({ itemId: 'katrol', stageId: 'interview' });
      });

      it('sends nothing when the question is cancelled', async () => {
        await showBoard({ elsewhere: [KATROL] });
        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});

        await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
        await act(async () => {});

        expect(sent()).toEqual([]);
      });

      it.each([
        { key: 'Shift', keys: { shiftKey: true }, sends: ['move_item_to_panel', 'set_started'] },
        { key: 'Ctrl', keys: { ctrlKey: true }, sends: ['add_item_to_panel', 'set_started'] },
        { key: 'Option', keys: { altKey: true }, sends: ['add_item_to_panel', 'set_started'] },
      ])('answers without asking when $key is held: $sends, in the column it was let go on', async ({ keys, sends }) => {
        await showBoard({ elsewhere: [KATROL] });

        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, keys);
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(names()).toEqual(sends);
        expect(sent()[1]!.payload).toMatchObject({ itemId: 'katrol', stageId: 'interview' });
      });

      it('sends nothing when Ctrl is held for an Item that follows another stage list, which cannot be added', async () => {
        await showBoard({ elsewhere: [KATROL], elsewhereList: 'psy' });

        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, { ctrlKey: true });
        await act(async () => {});

        expect(sent()).toEqual([]);
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });

      it('files a row from the Inbox, in the column it was let go on, without asking', async () => {
        await showBoard({ items: [NORTHWIND, ACME, SLOOP] });

        await letGoOn('Interview', ['sloop'], null, {});
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(names()).toEqual(['move_item_to_panel', 'set_started']);
      });

      it.each([{ key: 'Ctrl', keys: { ctrlKey: true } }, { key: 'Shift', keys: { shiftKey: true } }, { key: 'no key', keys: {} }])(
        'takes the column alone for a card of this board, with $key held',
        async ({ keys }) => {
          await showBoard();

          await letGoOn('Interview', ['northwind'], JOBS_PANEL.id, keys);
          await act(async () => {});

          expect(screen.queryByRole('alertdialog')).toBeNull();
          expect(names()).toEqual(['set_started']);
        },
      );

      it('asks once for three picked rows from another Panel', async () => {
        await showBoard({ elsewhere: [KATROL, SLOOP, BRUG] });

        await letGoOn('Interview', ['katrol', 'sloop', 'brug'], LIST_PANEL.id, {});

        const questions = await screen.findAllByRole('alertdialog');
        expect(questions).toHaveLength(1);
        expect(questions[0]).toHaveTextContent('Move these 3 items to Job search, or add them there as well?');
        expect(sent()).toEqual([]);
      });

      describe('the card let go is picked where it landed ("Show what a held Shift or Ctrl does as a row is dragged", issue 2030)', () => {
        const pick = (scope: string, id: string) => updateSelection(scope, () => ({ picked: new Set([id]), reachingFrom: id }));
        const pickedOn = (scope: string) => [...pickedNow(scope)];

        it.each([
          { situation: 'added with Ctrl', keys: { ctrlKey: true } },
          { situation: 'moved with Shift', keys: { shiftKey: true } },
        ])('from another Panel, $situation: still picked on the Dashboard', async ({ keys }) => {
          await showBoard({ elsewhere: [KATROL] });
          pick(SCOPE, 'katrol');

          await letGoOn('Interview', ['katrol'], LIST_PANEL.id, keys);
          await waitFor(() => expect(sent()).toHaveLength(2));

          expect(pickedOn(SCOPE)).toEqual(['katrol']);
        });

        it('from the Inbox: picked on the Dashboard, and nothing picked in the Inbox', async () => {
          await showBoard({ items: [NORTHWIND, ACME, SLOOP] });
          pick(inboxScope('ws-work'), 'sloop');

          await letGoOn('Interview', ['sloop'], null, {});
          await waitFor(() => expect(sent()).toHaveLength(2));

          expect(pickedOn(SCOPE)).toEqual(['sloop']);
          expect(pickedOn(inboxScope('ws-work'))).toEqual([]);
        });

        it('after the question is answered, not while it is open, and where it was when it is cancelled', async () => {
          await showBoard({ elsewhere: [KATROL] });
          pick(SCOPE, 'katrol');
          await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});
          const question = await screen.findByRole('alertdialog');
          expect(sent()).toEqual([]);
          expect(pickedOn(SCOPE)).toEqual(['katrol']);
          await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
          await act(async () => {});
          expect(pickedOn(SCOPE)).toEqual(['katrol']);

          await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});
          await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add it here as well' }));
          await waitFor(() => expect(sent()).toHaveLength(2));

          expect(pickedOn(SCOPE)).toEqual(['katrol']);
        });

        it('back where it was, in the Inbox, when the filing is refused', async () => {
          await showBoard({ items: [NORTHWIND, ACME, SLOOP] });
          held.send.mockImplementation((() => Promise.reject(new Error('That Panel is gone.'))) as never);
          pick(inboxScope('ws-work'), 'sloop');

          await letGoOn('Interview', ['sloop'], null, {});

          await waitFor(() => expect(pickedOn(inboxScope('ws-work'))).toEqual(['sloop']));
          expect(pickedOn(SCOPE)).toEqual([]);
          held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: true })) as never);
        });
      });

      it.each([
        { key: 'Ctrl', keys: { ctrlKey: true }, says: '“Katrol” added to Job search' },
        { key: 'Shift', keys: { shiftKey: true }, says: '“Katrol” moved to Job search' },
      ])('says what the bar offers to undo as it was done, with $key held: $says', async ({ keys, says }) => {
        await showBoard({ elsewhere: [KATROL] });

        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, keys);

        expect(await screen.findByRole('status')).toHaveTextContent(says);
      });

      it('puts the Item off the Panel again, and back in its column, when an Add is undone', async () => {
        await showBoard({ elsewhere: [KATROL] });
        await letGoOn('Interview', ['katrol'], LIST_PANEL.id, { ctrlKey: true });
        await waitFor(() => expect(sent()).toHaveLength(2));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(names()).toContain('move_item_to_panel'));
        await waitFor(() => expect(names()).toContain('set_started'));

        // Back on the Panel it came from alone, which takes it off this board.
        expect(sent().find(({ name }) => name === 'move_item_to_panel')!.payload).toMatchObject({ itemId: 'katrol', panelId: 'list-panel' });
        expect(sent().find(({ name }) => name === 'set_started')!.payload).toMatchObject({ itemId: 'katrol', started: true, stageId: 'beslist' });
      });

      it.each([
        { onto: 'Interview', then: ['set_started', 'katrol', 'interview'] },
        { onto: 'To do', then: ['set_started', 'katrol', false] },
        { onto: 'Done', then: ['set_done', 'katrol', true] },
      ])('with Shift held, onto $onto: the move and then the column’s change, in that order', async ({ onto, then }) => {
        await showBoard({ elsewhere: [KATROL] });

        await letGoOn(onto, ['katrol']);
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(summary()).toEqual([['move_item_to_panel', 'katrol', 'jobs-panel'], then]);
        expect(sent()[0]!.payload).toMatchObject({ fromPanelIds: ['list-panel'] });
        // At the top of the Panel, as Move to… files.
        expect((sent()[0]!.payload.order as string[])[0]).toBe('katrol');
      });

      describe('a card from a Panel of another stage list asks first, Add greyed with the reason ("One flow per Item", issue 1994)', () => {
        it('names the Panel it leaves, sends nothing before the answer, and on Move sends the move naming it and then the column', async () => {
          await showBoard({ elsewhere: [KATROL], elsewhereList: 'psy' });

          await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});

          const question = await screen.findByRole('alertdialog');
          expect(sent()).toEqual([]);
          expect(within(question).getByRole('button', { name: 'Add it here as well' })).toBeDisabled();
          expect(within(question).getByText("Katrol follows Reading's stages, and an Item can be on one board with stages only.")).toBeVisible();
          expect(within(question).getByText('Moving it takes it off Reading.')).toBeVisible();
          await userEvent.click(within(question).getByRole('button', { name: 'Move it here' }));
          await waitFor(() => expect(sent()).toHaveLength(2));

          expect(summary()).toEqual([['move_item_to_panel', 'katrol', 'jobs-panel'], ['set_started', 'katrol', 'interview']]);
          expect(sent()[0]!.payload).toMatchObject({ fromPanelIds: ['list-panel'] });
        });

        it('sends nothing on Cancel', async () => {
          await showBoard({ elsewhere: [KATROL], elsewhereList: 'psy' });

          await letGoOn('Interview', ['katrol'], LIST_PANEL.id, {});
          await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

          expect(sent()).toEqual([]);
        });
      });

      it('queues the column’s change behind its own move, so a refused move sends it nowhere', async () => {
        await showBoard({ elsewhere: [KATROL] });

        await letGoOn('Interview', ['katrol']);
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(held.send.mock.calls[1]![1]).toBe(held.send.mock.results[0]!.value);
        expect(held.send.mock.calls[0]![1]).toBeUndefined();
      });

      it('onto Unsupported is refused, and nothing is sent', async () => {
        await showBoard({ rows: [NORTHWIND, LOOSE], elsewhere: [KATROL] });

        await letGoOn('Unsupported', ['katrol']);

        expect(sent()).toEqual([]);
      });

      it('is not taken by a Filter’s board, which holds nothing of its own', async () => {
        await showBoard({ elsewhere: [KATROL], gathered: true });

        await letGoOn('Interview', ['katrol']);

        expect(sent()).toEqual([]);
      });
    });

    /**
     * "Show what a held Shift or Ctrl does as a row is dragged" (issue 2030): the label at the pointer over a column or a column's tab
     * says what letting go would do, follows the key while the row is held, and goes with the drag.
     */
    describe('the label at the pointer follows the key while a row from another Panel is held over a column', () => {
      const label = () => document.querySelector('[data-drag-key-label]');
      /** Long enough for a label to have been drawn, which the screen takes a turn to do, so a label that is absent is absent. */
      const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
      const carriedAs = (id: string) => ({ types: [ITEM_BEING_DRAGGED], getData: () => id, setData: vi.fn(), dropEffect: '' });
      /** A browser repeats `dragover` while the pointer is still, which is how a key pressed or released is read. */
      const hold = (on: HTMLElement, id: string, keys: Keys) => fireEvent(on, withKeys(createEvent.dragOver(on, { dataTransfer: carriedAs(id) }), keys));

      it.each([
        { key: 'Shift', keys: { shiftKey: true }, says: '→ Move' },
        { key: 'Ctrl', keys: { ctrlKey: true }, says: '+ Add' },
        { key: 'Option', keys: { altKey: true }, says: '+ Add' },
      ])('over a column, $key says $says, and no key says nothing', async ({ keys, says }) => {
        await showBoard({ elsewhere: [KATROL] });
        liftItem('katrol', LIST_PANEL.id);

        hold(column('Interview'), 'katrol', {});
        await settle();
        expect(label()).toBeNull();
        hold(column('Interview'), 'katrol', keys);

        await waitFor(() => expect(label()).toHaveTextContent(says));
      });

      it('changes with the key held still over the column: Shift, then Ctrl, then none', async () => {
        await showBoard({ elsewhere: [KATROL] });
        liftItem('katrol', LIST_PANEL.id);

        hold(column('Interview'), 'katrol', { shiftKey: true });
        await waitFor(() => expect(label()).toHaveTextContent('→ Move'));
        hold(column('Interview'), 'katrol', { ctrlKey: true });
        await waitFor(() => expect(label()).toHaveTextContent('+ Add'));
        hold(column('Interview'), 'katrol', {});

        await waitFor(() => expect(label()).toBeNull());
      });

      it('goes when the pointer leaves for somewhere that takes no drop, and when the drag ends or is dropped', async () => {
        await showBoard({ elsewhere: [KATROL] });
        liftItem('katrol', LIST_PANEL.id);
        const speaks = async () => {
          hold(column('Interview'), 'katrol', { ctrlKey: true });
          await waitFor(() => expect(label()).not.toBeNull());
        };

        await speaks();
        hold(document.body, 'katrol', { ctrlKey: true });
        await waitFor(() => expect(label()).toBeNull());

        await speaks();
        fireEvent.dragEnd(document.body);
        await waitFor(() => expect(label()).toBeNull());

        await speaks();
        fireEvent(column('Interview'), withKeys(createEvent.drop(column('Interview'), { dataTransfer: carriedAs('katrol') }), { ctrlKey: true }));
        await waitFor(() => expect(label()).toBeNull());
      });

      it("says Can't add, where an Item follows another stage list than the Panel and Ctrl is held", async () => {
        await showBoard({ elsewhere: [KATROL], elsewhereList: 'psy' });
        liftItem('katrol', LIST_PANEL.id);

        hold(column('Interview'), 'katrol', { ctrlKey: true });

        await waitFor(() => expect(label()).toHaveTextContent("Can't add"));
        // Greyed: letting go does nothing, so it must not look like an action.
        expect(label()).toHaveAttribute('data-refused');
        expect(label()!.className).not.toContain('bg-accent');
      });

      it.each([
        { situation: 'a card of this board, with Ctrl', id: 'northwind', from: JOBS_PANEL.id, keys: { ctrlKey: true } },
        { situation: 'a row from the Inbox, with Ctrl', id: 'sloop', from: null, keys: { ctrlKey: true } },
        { situation: 'a row from the Inbox, with Shift', id: 'sloop', from: null, keys: { shiftKey: true } },
      ])('says nothing for $situation, which a key changes nothing for', async ({ id, from, keys }) => {
        await showBoard({ items: [NORTHWIND, ACME, SLOOP] });
        liftItem(id, from);

        hold(column('Interview'), id, keys);
        await settle();

        expect(label()).toBeNull();
      });

      it('says it over the tab of a column too, on a board shown one column at a time', async () => {
        held.width = 380;
        await showBoard({ oneColumn: true, elsewhere: [KATROL] });
        liftItem('katrol', LIST_PANEL.id);
        const tab = screen.getByRole('tab', { name: /^To do/ });

        hold(tab, 'katrol', { shiftKey: true });
        await waitFor(() => expect(label()).toHaveTextContent('→ Move'));

        hold(screen.getByRole('tabpanel'), 'katrol', { ctrlKey: true });
        await waitFor(() => expect(label()).toHaveTextContent('+ Add'));
      });
    });

    /**
     * "One flow per Item" (issue 1995): a child dragged out of its card and let go on a column leaves its parent, becomes
     * a card there and takes the column. What the store does with the two changes is settled by its own tests.
     */
    describe('a child let go on a column leaves its parent and takes the column', () => {
      const PARENT = anItem('northwind', 'Categorie: Natuur', { childrenCount: 2, childrenDone: 0 });
      const KID = anItem('kid', 'Dodelijke planten', { startedAt: '2026-11-20T09:00:00.000Z' });
      const KID_TWO = anItem('kid-two', 'Giftige dieren');
      const inside = (...ids: string[]) => ids.map((childId, position) => ({ parentId: 'northwind', childId, position }) as ChildRow);
      const carriedAs = (id: string) => ({ types: [ITEM_BEING_DRAGGED], getData: () => id, setData: vi.fn(), dropEffect: '' });

      /** The child picked up from its parent's unfolded rows, over a column and let go. */
      async function dragOut(onto: string | HTMLElement, id = 'kid', carrying: string[] = []) {
        liftItem(id, null, carrying.length > 1 ? { ids: carrying, scope: SCOPE } : null, 'northwind');
        if (carrying.length > 1) updateSelection(SCOPE, () => ({ picked: new Set(carrying), reachingFrom: null }));
        const carried = carriedAs(id);
        const target = typeof onto === 'string' ? column(onto) : onto;
        fireEvent.dragOver(target, { dataTransfer: carried, clientY: 1 });
        fireEvent.drop(target, { dataTransfer: carried, clientY: 1 });
        await act(async () => {});
      }
      async function showParent() {
        held.children = inside('kid', 'kid-two');
        await showBoard({ rows: [PARENT], items: [PARENT, KID, KID_TWO] });
      }
      afterEach(() => {
        held.children = [];
      });

      it.each([
        { onto: 'Interview', then: ['set_started', 'kid', 'interview'] },
        { onto: 'To do', then: ['set_started', 'kid', false] },
        { onto: 'Done', then: ['set_done', 'kid', true] },
      ])('onto $onto: filed on the Panel naming the parent it leaves, then the column’s change, never asked', async ({ onto, then }) => {
        await showParent();

        await dragOut(onto);
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(summary()).toEqual([['move_item_to_panel', 'kid', 'jobs-panel'], then]);
        expect(sent()[0]!.payload).toMatchObject({ fromParentIds: ['northwind'], fromPanelIds: ['jobs-panel'] });
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });

      it('onto an ending of the Closed column, finishes it with that ending', async () => {
        held.endings = [{ id: 'hired', name: 'Hired', deleted: false }];
        await showParent();

        await dragOut(column('Closed').querySelector<HTMLElement>('[data-column="ending:hired"]')!);
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(sent()[0]!.payload).toMatchObject({ fromParentIds: ['northwind'] });
        expect(sent()[1]).toMatchObject({ name: 'set_done', payload: { itemId: 'kid', done: true, endingId: 'hired' } });
      });

      it('onto another board’s column, it is the move of unit 4: asked, Add greyed, and Move names the parent too', async () => {
        // The child is also filed on a Panel that follows another stage list.
        held.children = inside('kid', 'kid-two');
        await showBoard({ rows: [PARENT], items: [PARENT, KID_TWO], elsewhere: [KID], elsewhereList: 'psy' });

        await dragOut('Interview');

        const question = await screen.findByRole('alertdialog');
        expect(within(question).getByRole('button', { name: 'Add it here as well' })).toBeDisabled();
        expect(sent()).toEqual([]);
        await userEvent.click(within(question).getByRole('button', { name: 'Move it here' }));
        await waitFor(() => expect(sent()).toHaveLength(2));
        expect(sent()[0]!.payload).toMatchObject({ fromParentIds: ['northwind'], fromPanelIds: ['jobs-panel', 'list-panel'] });
      });

      it('onto Unsupported takes nothing', async () => {
        held.children = inside('kid');
        await showBoard({ rows: [PARENT, LOOSE], items: [PARENT, LOOSE, KID] });

        await dragOut('Unsupported');

        expect(sent()).toEqual([]);
      });

      it('is not taken by a Filter’s board, which holds nothing of its own', async () => {
        held.children = inside('kid');
        await showBoard({ rows: [PARENT], items: [PARENT, KID], gathered: true });

        await dragOut('Interview');

        expect(sent()).toEqual([]);
      });

      describe('while held over a column', () => {
        it('lights the column with where the child comes out of, and clears it when the drag leaves', async () => {
          await showParent();
          liftItem('kid', null, null, 'northwind');
          const carried = carriedAs('kid');

          fireEvent.dragOver(column('Interview'), { dataTransfer: carried, clientY: 1 });

          expect(column('Interview').className).toContain('outline-dashed');
          expect(within(column('Interview')).getByText('Interview · out of Categorie: Natuur')).toBeVisible();
          fireEvent.dragLeave(column('Interview'), { dataTransfer: carried });
          expect(screen.queryByText(/out of Categorie: Natuur/)).toBeNull();
          fireEvent.dragOver(column('Interview'), { dataTransfer: carried, clientY: 1 });
          fireEvent.dragEnd(document, { dataTransfer: carried });
          expect(screen.queryByText(/out of Categorie: Natuur/)).toBeNull();
        });

        it('is gone once it is let go', async () => {
          await showParent();

          await dragOut('Interview');

          expect(screen.queryByText(/out of Categorie: Natuur/)).toBeNull();
        });

        it('a card of this board, dragged between columns, carries no such label', async () => {
          await showBoard({ rows: [NORTHWIND, ACME] });
          const card = rowOf('Northwind');
          const carried = dataTransfer();
          fireEvent.dragStart(card, { dataTransfer: carried });

          fireEvent.dragOver(column('Interview'), { dataTransfer: carried, clientY: 1 });

          expect(screen.queryByText(/out of/)).toBeNull();
        });
      });

      describe('a selection holding children', () => {
        it('takes each child out of its parent and into the column, as cards: every move, then every change', async () => {
          await showParent();

          await dragOut('Interview', 'kid', ['kid', 'kid-two']);
          await waitFor(() => expect(sent()).toHaveLength(4));

          expect(summary()).toEqual([
            ['move_item_to_panel', 'kid', 'jobs-panel'],
            ['set_started', 'kid', 'interview'],
            ['move_item_to_panel', 'kid-two', 'jobs-panel'],
            ['set_started', 'kid-two', 'interview'],
          ]);
          expect(sent().filter(({ name }) => name === 'move_item_to_panel').map(({ payload }) => payload.fromParentIds)).toEqual([['northwind'], ['northwind']]);
        });

        it('is labelled with the parent they come out of', async () => {
          await showParent();
          liftItem('kid', null, { ids: ['kid', 'kid-two'], scope: SCOPE }, 'northwind');
          updateSelection(SCOPE, () => ({ picked: new Set(['kid', 'kid-two']), reachingFrom: null }));

          fireEvent.dragOver(column('Interview'), { dataTransfer: carriedAs('kid'), clientY: 1 });

          expect(within(column('Interview')).getByText('Interview · out of Categorie: Natuur')).toBeVisible();
        });

        it('one Undo puts every child back inside its parent', async () => {
          await showParent();
          await dragOut('Interview', 'kid', ['kid', 'kid-two']);
          await waitFor(() => expect(sent()).toHaveLength(4));
          held.send.mockClear();

          await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
          await waitFor(() => expect(sent().filter(({ name }) => name === 'put_inside')).toHaveLength(2));

          expect(sent().filter(({ name }) => name === 'put_inside').map(({ payload }) => [payload.parentId, payload.childIds])).toEqual([
            ['northwind', ['kid']],
            ['northwind', ['kid-two']],
          ]);
        });
      });

      it('Undo puts the child back inside at its old place, before it leaves the Panel, and restores its status', async () => {
        await showParent();
        await dragOut('Done');
        await waitFor(() => expect(sent()).toHaveLength(2));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sent().length).toBeGreaterThanOrEqual(2));

        const put = sent().find(({ name }) => name === 'put_inside')!;
        expect(put.payload).toMatchObject({ parentId: 'northwind', childIds: ['kid'], order: ['kid', 'kid-two'], leaves: [] });
        expect(sent().find(({ name }) => name === 'set_done')!.payload).toMatchObject({ itemId: 'kid', done: false });
      });
    });

    describe('a picked card carries the whole selection', () => {
      it('three picked cards of this board, let go on one of its columns, send three status changes', async () => {
        const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];
        await showBoard({ rows: three });
        await userEvent.click(rowOf('First'));
        fireEvent.click(rowOf('Third'), { shiftKey: true });
        const carried = dataTransfer();

        fireEvent.dragStart(rowOf('Second'), { dataTransfer: carried });
        fireEvent.dragOver(column('Interview'), { dataTransfer: carried, clientY: 1 });
        fireEvent.drop(column('Interview'), { dataTransfer: carried, clientY: 1 });
        await act(async () => {});

        expect(sent().map(({ name, payload }) => [name, payload.itemId, payload.stageId])).toEqual([
          ['set_started', 'a', 'interview'],
          ['set_started', 'b', 'interview'],
          ['set_started', 'c', 'interview'],
        ]);
      });

      it('an unpicked card dragged while others are picked goes alone', async () => {
        const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];
        await showBoard({ rows: three });
        await userEvent.click(rowOf('First'));
        fireEvent.click(rowOf('Second'), { ctrlKey: true });

        await drag('Third', 'Interview');

        expect(sent().map(({ payload }) => payload.itemId)).toEqual(['c']);
      });

      it('three picked from elsewhere onto a stage are, each, moved and then in the stage: six changes in that order, drawn together', async () => {
        await showBoard({ elsewhere: [KATROL, SLOOP, BRUG] });

        await letGoOn('Interview', ['katrol', 'sloop', 'brug']);
        await waitFor(() => expect(sent()).toHaveLength(6));

        expect(summary()).toEqual([
          ['move_item_to_panel', 'katrol', 'jobs-panel'],
          ['set_started', 'katrol', 'interview'],
          ['move_item_to_panel', 'sloop', 'jobs-panel'],
          ['set_started', 'sloop', 'interview'],
          ['move_item_to_panel', 'brug', 'jobs-panel'],
          ['set_started', 'brug', 'interview'],
        ]);
      });
    });

    describe('one Undo covers every Item of a drop of several', () => {
      const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];

      it('three picked cards of this board finished together are all reopened by it', async () => {
        await showBoard({ rows: three });
        await letGoOn('Done', ['a', 'b', 'c'], 'jobs-panel');
        expect(names()).toEqual(['set_done', 'set_done', 'set_done']);
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sent().filter(({ name, payload }) => name === 'set_done' && payload.done === false).map(({ payload }) => payload.itemId).sort()).toEqual(['a', 'b', 'c']));
      });

      it('a selection of cards of this board and a row from elsewhere is put back whole', async () => {
        await showBoard({ rows: three, elsewhere: [KATROL] });
        await letGoOn('Interview', ['a', 'b', 'katrol'], 'jobs-panel');
        await waitFor(() => expect(sent().filter(({ name }) => name === 'set_started')).toHaveLength(3));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sent().filter(({ name }) => name === 'set_started')).toHaveLength(3));
        expect(sent().filter(({ name }) => name === 'move_item_to_panel').map(({ payload }) => payload.itemId)).toEqual(['katrol']);
        expect(sent().filter(({ name }) => name === 'set_started').map(({ payload }) => payload.itemId).sort()).toEqual(['a', 'b', 'katrol']);
      });
    });

    describe('the Undo of a drop of several is kept for whatever landed, and says how many', () => {
      const three = [anItem('a', 'First'), anItem('b', 'Second'), anItem('c', 'Third')];
      const refuseMoves = () =>
        held.send.mockImplementation(((args?: { name: string }) =>
          args?.name === 'move_item_to_panel' ? Promise.reject(new Error('That Panel is gone.')) : Promise.resolve({ ok: true, applied: true })) as never);
      const answerAll = () => held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: true })) as never);

      it('cards of this board and a row whose move is refused: Undo still reopens the cards', async () => {
        await showBoard({ rows: three, elsewhere: [KATROL] });
        refuseMoves();
        await letGoOn('Done', ['a', 'b', 'katrol'], 'jobs-panel');
        await act(async () => {});
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sent().filter(({ name, payload }) => name === 'set_done' && payload.done === false).map(({ payload }) => payload.itemId).sort()).toEqual(['a', 'b']));
        answerAll();
      });

      it('cards of this board whose every change is refused leave no Undo, and send no reverse', async () => {
        await showBoard({ rows: three });
        held.send.mockImplementation((() => Promise.reject(new Error('Nope.'))) as never);
        held.runs = [{ id: 'run-1', itemId: 'a' } as AgentRun];

        await letGoOn('Done', ['a', 'b', 'c'], 'jobs-panel');
        await act(async () => {});
        await act(async () => {});

        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
        expect(sent().filter(({ payload }) => payload.done === false)).toEqual([]);
        answerAll();
      });

      it('counts what was moved: one card is “1 item”', async () => {
        await showBoard({ rows: [anItem('a', 'First', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'interview' }), anItem('b', 'Second')] });

        await letGoOn('Interview', ['a', 'b'], 'jobs-panel');

        expect(await screen.findByText('1 item moved to Interview')).toBeTruthy();
      });

      it('a mixed drop counts every Item the Undo puts back', async () => {
        await showBoard({ rows: three, elsewhere: [KATROL] });

        await letGoOn('Interview', ['a', 'b', 'katrol'], 'jobs-panel');

        expect(await screen.findByText(/^3 items moved to/)).toBeTruthy();
      });
    });

    describe('what a drop would not file is not offered', () => {
      it('a finished card of another board, over a column, is neither outlined nor accepted', async () => {
        const finished = anItem('old', 'Old', { startedAt: '2026-11-20T09:00:00.000Z', completedAt: '2026-11-22T08:00:00.000Z' });
        await showBoard({ elsewhere: [finished] });
        liftItem('old', 'list-panel');
        const carried = { types: [ITEM_BEING_DRAGGED], getData: () => 'old', setData: vi.fn(), dropEffect: '' };

        const taken = !fireEvent.dragOver(column('Interview'), { dataTransfer: carried, clientY: 1 });
        fireEvent.drop(column('Interview'), { dataTransfer: carried, clientY: 1 });
        await act(async () => {});

        expect(taken).toBe(false);
        expect(column('Interview').className).not.toContain('outline-dashed');
        expect(sent()).toEqual([]);
      });

      it('an Item already in the column, with a finished card of another board, changes nothing and is not offered', async () => {
        const finished = anItem('old', 'Old', { startedAt: '2026-11-20T09:00:00.000Z', completedAt: '2026-11-22T08:00:00.000Z' });
        await showBoard({ rows: [NORTHWIND], elsewhere: [finished] });
        liftItem('northwind', 'jobs-panel', { ids: ['northwind', 'old'], scope: SCOPE });
        const carried = { types: [ITEM_BEING_DRAGGED], getData: () => 'northwind', setData: vi.fn(), dropEffect: '' };

        const taken = !fireEvent.dragOver(column('To do'), { dataTransfer: carried, clientY: 1 });

        expect(taken).toBe(false);
      });

      it('a row from elsewhere is taken by the tab already open on a board shown one column at a time', async () => {
        held.width = 380;
        await showBoard({ oneColumn: true, elsewhere: [KATROL] });
        liftItem('katrol', 'list-panel');
        const carried = { types: [ITEM_BEING_DRAGGED], getData: () => 'katrol', setData: vi.fn(), dropEffect: '' };
        const tab = screen.getByRole('tab', { name: /^To do/ });

        const taken = !fireEvent(tab, withKeys(createEvent.dragOver(tab, { dataTransfer: carried }), { shiftKey: true }));
        fireEvent(tab, withKeys(createEvent.drop(tab, { dataTransfer: carried }), { shiftKey: true }));
        await act(async () => {});
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(taken).toBe(true);
        expect(summary()).toEqual([['move_item_to_panel', 'katrol', 'jobs-panel'], ['set_started', 'katrol', false]]);
      });
    });

    describe('Undo after a drop from elsewhere puts each Item back on its Panel and in its old column', () => {
      it('one card finished by the drop: back on its Panel, and reopened where it was', async () => {
        await showBoard({ elsewhere: [KATROL] });
        await letGoOn('Done', ['katrol']);
        await waitFor(() => expect(sent()).toHaveLength(2));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(names()).toEqual(expect.arrayContaining(['move_item_to_panel', 'set_done'])));

        expect(sent().find(({ name }) => name === 'set_done')).toMatchObject({ payload: { itemId: 'katrol', done: false } });
      });

      it('one card: back on its Panel, then its old stage', async () => {
        await showBoard({ elsewhere: [KATROL] });
        await letGoOn('To do', ['katrol']);
        await waitFor(() => expect(sent()).toHaveLength(2));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(names().filter((name) => name === 'set_started')).toHaveLength(1));

        expect(sent().find(({ name }) => name === 'move_item_to_panel')!.payload).toMatchObject({ itemId: 'katrol', panelId: 'list-panel' });
        expect(sent().find(({ name }) => name === 'set_started')).toMatchObject({ payload: { itemId: 'katrol', started: true, stageId: 'beslist' } });
      });

      it('three picked cards: all three back, each at its own old status', async () => {
        await showBoard({ elsewhere: [KATROL, SLOOP, BRUG] });
        await letGoOn('Interview', ['katrol', 'sloop', 'brug']);
        await waitFor(() => expect(sent()).toHaveLength(6));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sent().filter(({ name }) => name === 'set_started')).toHaveLength(3));

        expect(sent().filter(({ name }) => name === 'move_item_to_panel').map(({ payload }) => payload.itemId).sort()).toEqual(['brug', 'katrol', 'sloop']);
        const back = Object.fromEntries(sent().filter(({ name }) => name === 'set_started').map(({ payload }) => [payload.itemId, [payload.started, payload.stageId ?? null]]));
        expect(back).toEqual({ katrol: [true, 'beslist'], sloop: [false, null], brug: [true, null] });
      });
    });

    describe('the ways it breaks', () => {
      it('the move answered and the status refused: said in the bar, as the Item in its old column on the new Panel', async () => {
        await showBoard({ elsewhere: [KATROL] });
        held.send.mockImplementation(((args?: { name: string }) =>
          args?.name === 'set_started' ? Promise.reject(new Error('That stage is gone.')) : Promise.resolve({ ok: true, applied: true })) as never);

        await letGoOn('Interview', ['katrol']);

        expect(await screen.findByText(/“Katrol” was not moved to Interview/)).toBeTruthy();
        held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: true })) as never);
      });

      it('the move refused: the filing says why, and the column’s change says nothing of its own', async () => {
        await showBoard({ elsewhere: [KATROL] });
        held.send.mockImplementation(((args?: { name: string }) =>
          Promise.reject(new Error(args?.name === 'move_item_to_panel' ? 'That Panel is gone.' : 'not sent'))) as never);

        await letGoOn('Interview', ['katrol']);
        await waitFor(() => expect(sent()).toHaveLength(2));
        await act(async () => {});

        expect(screen.queryByText(/was not moved to Interview/)).toBeNull();
        held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: true })) as never);
      });
    });

    describe('a card is the row for a list, a Panel and another card', () => {
      it('is carried under the row’s own type, from its Panel, so any list or board takes it as it takes a row', async () => {
        await showBoard();
        const carried = dataTransfer();

        fireEvent.dragStart(rowOf('Northwind'), { dataTransfer: carried });

        expect(carried.getData(ITEM_BEING_DRAGGED)).toBe('northwind');
        expect(panelLiftedFrom('northwind')).toBe('jobs-panel');
      });

      it('let go on the middle of another card asks Child of or Merge into, and Child of puts it inside that Item', async () => {
        await loadNestingDrag();
        await showBoard({ rows: [anItem('a', 'First', { source: 'internal' }), anItem('b', 'Second', { source: 'internal' })] });
        const carried = dataTransfer();
        rowOf('Second').getBoundingClientRect = () => ({ top: 100, height: 40, left: 0, width: 300 }) as DOMRect;
        const aimed = (kind: 'dragOver' | 'drop') => {
          const event = createEvent[kind](rowOf('Second'), { dataTransfer: carried });
          Object.defineProperty(event, 'clientY', { value: 120 });
          Object.defineProperty(event, 'clientX', { value: 150 });
          fireEvent(rowOf('Second'), event);
        };

        fireEvent.dragStart(rowOf('First'), { dataTransfer: carried });
        // A row takes a drop inside only once the pointer has rested on it for half a second (issue 1982).
        let clock = 10_000;
        const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
        for (let tick = 0; tick < 6; tick += 1) {
          aimed('dragOver');
          clock += 100;
        }
        expect(rowOf('Second')).toHaveAttribute('data-receiving');
        aimed('drop');
        now.mockRestore();
        await act(async () => {
          await import('../../../src/components/RowDropOutcome');
          for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
        });

        // Nothing is sent until one is picked.
        expect(within(await screen.findByRole('menu', { name: 'Dropped on an Item' })).getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Child of Second', 'Merge into Second']);
        expect(sent()).toEqual([]);
        await userEvent.click(screen.getByRole('menuitem', { name: 'Child of Second' }));
        await act(async () => {});

        expect(sent().filter(({ name }) => name === 'put_inside').map(({ payload }) => [payload.parentId, payload.childIds])).toEqual([['b', ['a']]]);
        // Not also a status change for the column it was let go over.
        expect(names()).not.toContain('set_started');
      });

      it('asks the same of a row of a list let go on a card, and Merge into merges it into that card’s Item', async () => {
        await loadNestingDrag();
        await showBoard({ rows: [anItem('b', 'Second', { source: 'internal' })], elsewhere: [{ ...KATROL, source: 'internal' } as Item] });
        const carried = dataTransfer();
        carried.setData(ITEM_BEING_DRAGGED, 'katrol');
        rowOf('Second').getBoundingClientRect = () => ({ top: 100, height: 40, left: 0, width: 300 }) as DOMRect;
        const aimed = (kind: 'dragOver' | 'drop') => {
          const event = createEvent[kind](rowOf('Second'), { dataTransfer: carried });
          Object.defineProperty(event, 'clientY', { value: 120 });
          Object.defineProperty(event, 'clientX', { value: 150 });
          fireEvent(rowOf('Second'), event);
        };
        liftItem('katrol', LIST_PANEL.id);
        let clock = 10_000;
        const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
        for (let tick = 0; tick < 6; tick += 1) {
          aimed('dragOver');
          clock += 100;
        }
        aimed('drop');
        now.mockRestore();
        await act(async () => {
          await import('../../../src/components/RowDropOutcome');
          for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(within(await screen.findByRole('menu', { name: 'Dropped on an Item' })).getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Child of Second', 'Merge into Second']);
        expect(sent()).toEqual([]);
        await userEvent.click(screen.getByRole('menuitem', { name: 'Merge into Second' }));
        await act(async () => {});

        expect(sent().filter(({ name }) => name === 'merge_items').map(({ payload }) => [payload.into, payload.originalIds])).toEqual([['b', ['b', 'katrol']]]);
        expect(sent().filter(({ name }) => name === 'put_inside')).toEqual([]);
      });

      describe('a staged card let go on another card says what it costs in the menu, under Child of ("One flow per Item", issue 1993)', () => {
        beforeEach(() => forgetStageQuestion());
        const STAGED = anItem('offsite', 'Offsite', { startedAt: '2026-11-20T09:00:00.000Z', stageId: 'applied' });
        const NATUUR = anItem('natuur', 'Categorie: Natuur');
        const QUIET = anItem('quiet', 'Quiet', { startedAt: '2026-11-20T09:00:00.000Z' });

        /** Lets `from` go on the middle of `onto`, resting there long enough for it to take a drop inside, and settles what that drop comes to. */
        async function letGoInside(from: string, onto: string, keys: { shiftKey?: boolean } = {}) {
          await loadNestingDrag();
          const carried = dataTransfer();
          rowOf(onto).getBoundingClientRect = () => ({ top: 100, height: 40, left: 0, width: 300 }) as DOMRect;
          const aimed = (kind: 'dragOver' | 'drop') => {
            const event = createEvent[kind](rowOf(onto), { dataTransfer: carried, ...keys });
            Object.defineProperty(event, 'clientY', { value: 120 });
            Object.defineProperty(event, 'clientX', { value: 150 });
            fireEvent(rowOf(onto), event);
          };
          fireEvent.dragStart(rowOf(from), { dataTransfer: carried });
          let clock = 10_000;
          const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
          for (let tick = 0; tick < 6; tick += 1) {
            aimed('dragOver');
            clock += 100;
          }
          aimed('drop');
          now.mockRestore();
          await act(async () => {
            await import('../../../src/components/RowDropOutcome');
            for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
          });
        }
        const names = () => sent().map(({ name }) => name);
        const showWithQuestion = async (rows: Item[]) => {
          await showBoard({ rows });
          render(<StageLossQuestion />);
        };

        it('says the stage under Child of, and sends nothing until Child of is picked, then asks nothing more', async () => {
          await showWithQuestion([STAGED, NATUUR]);

          await letGoInside('Offsite', 'Categorie: Natuur');

          expect(await screen.findByText('Putting Offsite inside Categorie: Natuur clears its stage Applied.')).toBeTruthy();
          expect(sent()).toEqual([]);
          await userEvent.click(screen.getByRole('menuitem', { name: 'Child of Categorie: Natuur' }));
          // One question, not two: the menu's line was it.
          expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
          await waitFor(() => expect(sent().filter(({ name }) => name === 'put_inside')).toHaveLength(1));
        });

        it('sends nothing after Escape', async () => {
          await showWithQuestion([STAGED, NATUUR]);

          await letGoInside('Offsite', 'Categorie: Natuur');
          await screen.findByRole('menu', { name: 'Dropped on an Item' });
          await userEvent.keyboard('{Escape}');
          await act(async () => {});

          expect(screen.queryByRole('menu')).toBeNull();
          expect(sent()).toEqual([]);
        });

        it('asks with Shift held too, since no key answers it', async () => {
          await showWithQuestion([STAGED, NATUUR]);

          await letGoInside('Offsite', 'Categorie: Natuur', { shiftKey: true });

          expect(await screen.findByText(/clears its stage Applied/)).toBeTruthy();
          expect(sent()).toEqual([]);
        });

        it('says no stage of a card with none', async () => {
          await showWithQuestion([QUIET, NATUUR]);

          await letGoInside('Quiet', 'Categorie: Natuur');
          await screen.findByRole('menu', { name: 'Dropped on an Item' });
          expect(screen.queryByText(/clears its stage/)).toBeNull();
          await userEvent.click(screen.getByRole('menuitem', { name: 'Child of Categorie: Natuur' }));

          expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
          expect(sent().filter(({ name }) => name === 'put_inside')).toHaveLength(1);
        });

        it('Undo takes it out again and sets the stage again', async () => {
          await showWithQuestion([STAGED, NATUUR]);
          await letGoInside('Offsite', 'Categorie: Natuur');
          await userEvent.click(await screen.findByRole('menuitem', { name: 'Child of Categorie: Natuur' }));
          await waitFor(() => expect(sent().filter(({ name }) => name === 'put_inside')).toHaveLength(1));
          held.send.mockClear();

          await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
          await waitFor(() => expect(names()).toContain('set_started'));

          expect(names().indexOf('set_started')).toBeGreaterThan(names().indexOf('put_inside'));
          expect(sent().find(({ name }) => name === 'set_started')).toMatchObject({ payload: { itemId: 'offsite', started: true, stageId: 'applied' } });
        });
      });
    });
  });
});

const tabsShown = () => screen.queryAllByRole('tab');
const regionShown = (name: string) => screen.queryByRole('region', { name }) !== null;

describe('Panels', () => {
  describe('a board whose Panel has endings draws one Closed column and moves cards in and out of it', () => {
    const REJECTED = { id: 'rejected', name: 'Rejected', deleted: false };
    const WITHDREW = { id: 'withdrew', name: 'Withdrew', deleted: false };
    const NOT_A_FIT = { id: 'notafit', name: 'Not a fit', deleted: false };
    const closedAt = (id: string, title: string, endingId: string | null, completedAt: string, over: Partial<Item> = {}) =>
      anItem(id, title, { completedAt, endingId, stageId: 'interview', startedAt: '2026-11-01T09:00:00.000Z', ...over });
    const page = (items: Item[], more: boolean) => ({ items, filings: [], attachments: [], more });
    const BRIGHTWAVE = closedAt('brightwave', 'Brightwave', 'rejected', '2026-11-22T08:00:00.000Z');
    const HOUR = '2026-11-22T07:30:00.000Z';

    async function showClosed(over: { finished?: Item[]; gathered?: boolean; panel?: Panel; closedCounts?: typeof held.closedCounts; oneColumn?: boolean } = {}) {
      held.endings = [REJECTED, WITHDREW, NOT_A_FIT];
      held.closedCounts = over.closedCounts ?? [];
      return showBoard({ ...over, finished: over.finished ?? [], items: [NORTHWIND, ACME, ...(over.finished ?? [])] });
    }
    const closedColumn = () => column('Closed');
    const row = (key: string) => closedColumn().querySelector<HTMLElement>(`[data-column="${key}"]`)!;
    const rowButton = (name: string) => within(closedColumn()).getByRole('button', { name: new RegExp(`^${name}\\b`) });
    /** Picks a card up and lets it go on an element: a row of the Closed column, where `drag` takes a column's name. */
    async function dragOnto(title: string, target: HTMLElement) {
      const carried = dataTransfer();
      fireEvent.dragStart(rowOf(title), { dataTransfer: carried });
      fireEvent.dragOver(target, { dataTransfer: carried, clientY: 1 });
      fireEvent.drop(target, { dataTransfer: carried, clientY: 1 });
      fireEvent.dragEnd(rowOf(title), { dataTransfer: carried });
      await act(async () => {});
    }
    const sentWith = () => sent().map(({ name, payload }) => ({ name, ...Object.fromEntries(Object.entries(payload).filter(([key]) => ['started', 'stageId', 'done', 'endingId'].includes(key))) }));

    it('has the steps and then one Closed column, with no Done column', async () => {
      await showClosed();

      expect(['To do', 'Applied', 'Interview', 'Closed'].every(regionShown)).toBe(true);
      expect(regionShown('Done')).toBe(false);
    });

    it('lists each ending, with the closings the Workspace counts beyond the last day and those held, and no Done row while nothing is closed plain', async () => {
      await showClosed({
        finished: [BRIGHTWAVE, closedAt('b2', 'Kestrel', 'rejected', HOUR), closedAt('b3', 'Arcadia', 'rejected', HOUR)],
        closedCounts: [
          { panelId: 'jobs-panel', endingId: 'rejected', count: 9 },
          { panelId: 'jobs-panel', endingId: 'withdrew', count: 2 },
        ],
      });

      const labels = within(closedColumn()).getAllByRole('button').map((button) => button.textContent!.replace(/[▸▾]/, ''));
      expect(labels).toEqual(['Rejected 12', 'Withdrew 2', 'Not a fit 0']);
      expect(within(closedColumn()).getByRole('heading', { name: 'Closed' }).nextSibling?.textContent).toBe('14');
    });

    it('has a Done row while it holds an Item closed plain', async () => {
      await showClosed({ finished: [BRIGHTWAVE, closedAt('plain', 'Plain', null, HOUR)] });

      const labels = within(closedColumn()).getAllByRole('button').map((button) => button.textContent!.replace(/[▸▾]/, ''));
      expect(labels).toEqual(['Done 1', 'Rejected 1', 'Withdrew 0', 'Not a fit 0']);
    });

    it('keeps a Panel without endings with its Done column', async () => {
      await showBoard({ finished: [anItem('litware', 'Litware', { completedAt: '2026-11-22T08:00:00.000Z' })] });

      expect(within(column('Done')).getByText('Litware')).toBeTruthy();
      expect(regionShown('Closed')).toBe(false);
    });

    it('opens an ending to the closings the tab holds, and more than one at once', async () => {
      await showClosed({ finished: [BRIGHTWAVE, closedAt('wingtip', 'Wingtip Toys', 'notafit', HOUR)] });

      await userEvent.click(rowButton('Rejected'));
      await userEvent.click(rowButton('Not a fit'));

      expect(within(row('ending:rejected')).getByText('Brightwave')).toBeTruthy();
      expect(within(row('ending:notafit')).getByText('Wingtip Toys')).toBeTruthy();
      expect(rowButton('Rejected').getAttribute('aria-expanded')).toBe('true');
    });

    it('reads the rest of an ending newest first, 25 at a time, and says how many are left', async () => {
      const older = (n: number) => closedAt(`old-${n}`, `Old ${n}`, 'rejected', `2026-11-${String(20 - n).padStart(2, '0')}T08:00:00.000Z`);
      const first = Array.from({ length: 25 }, (_, n) => older(n));
      held.page.mockResolvedValueOnce(page([BRIGHTWAVE, ...first.slice(0, 24)], true)).mockResolvedValueOnce(page([first[24]!, older(25)], false));
      await showClosed({ finished: [BRIGHTWAVE], closedCounts: [{ panelId: 'jobs-panel', endingId: 'rejected', count: 26 }] });

      await userEvent.click(rowButton('Rejected'));
      const more = await within(row('ending:rejected')).findByRole('button', { name: '+ 2 more' });
      expect(held.page).toHaveBeenCalledWith('rejected', null);
      await userEvent.click(more);

      await within(row('ending:rejected')).findByText('Old 25');
      expect(held.page).toHaveBeenLastCalledWith('rejected', { completedAt: first[23]!.completedAt, id: first[23]!.id });
      expect(within(row('ending:rejected')).queryByRole('button', { name: /more/ })).toBeNull();
    });

    it('lists no closing older than a day once the column becomes Closed today, though its row was read', async () => {
      held.page.mockResolvedValueOnce(page([BRIGHTWAVE, closedAt('old', 'Month old', 'rejected', '2026-10-20T08:00:00.000Z')], false));
      const redraw = await showClosed({ finished: [BRIGHTWAVE], closedCounts: [{ panelId: 'jobs-panel', endingId: 'rejected', count: 2 }] });
      await userEvent.click(rowButton('Rejected'));
      await within(row('ending:rejected')).findByText('Month old');

      redraw([NORTHWIND, ACME], true);
      await act(async () => {});

      expect(within(column('Closed today')).queryByText('Month old')).toBeNull();
    });

    it('gives a card read from a page the same menu as any other: the endings of the Panel it is filed on', async () => {
      const old = closedAt('old', 'Month old', 'rejected', '2026-10-20T08:00:00.000Z');
      held.page.mockResolvedValueOnce({ items: [old], filings: [{ itemId: 'old', panelId: 'jobs-panel', position: 0 }], attachments: [], more: false });
      await showClosed({ closedCounts: [{ panelId: 'jobs-panel', endingId: 'rejected', count: 1 }] });
      await userEvent.click(rowButton('Rejected'));
      await within(row('ending:rejected')).findByText('Month old');

      await userEvent.click(within(cardOf('Month old')).getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      status.focus();
      await userEvent.keyboard('{ArrowRight}');

      expect(await screen.findByRole('menuitemradio', { name: /Withdrew/ })).toBeTruthy();
    });

    it('says an ending could not be read, with Try again, and leaves the rest of the board working', async () => {
      held.page.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page([closedAt('old', 'Old one', 'rejected', '2026-11-10T08:00:00.000Z')], false));
      await showClosed({ closedCounts: [{ panelId: 'jobs-panel', endingId: 'rejected', count: 1 }] });

      await userEvent.click(rowButton('Rejected'));
      const alert = await within(row('ending:rejected')).findByRole('alert');
      expect(alert.textContent).toMatch(/could not be read/);
      await drag('Northwind', 'Interview');
      expect(sentWith()).toEqual([{ name: 'set_started', started: true, stageId: 'interview' }]);
      await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

      expect(await within(row('ending:rejected')).findByText('Old one')).toBeTruthy();
    });

    it('closes a card dropped on an ending with that ending, and a card dropped on the Closed column itself closes plain', async () => {
      await showClosed();

      await dragOnto('Acme', row('ending:withdrew'));
      expect(sentWith()).toEqual([{ name: 'set_done', done: true, endingId: 'withdrew' }]);
      held.send.mockClear();
      await dragOnto('Northwind', closedColumn());

      expect(sentWith()).toEqual([{ name: 'set_done', done: true }]);
    });

    it('reopens a closed card dropped back on a step, which takes the ending off', async () => {
      await showClosed({ finished: [BRIGHTWAVE] });
      await userEvent.click(rowButton('Rejected'));

      await drag('Brightwave', 'Applied');

      // One reopen naming the step, so no other tab draws it at the first step on the way.
      expect(sentWith()).toEqual([{ name: 'set_done', done: false, stageId: 'applied' }]);
    });

    it('changes only the ending of a closed card dropped on another ending', async () => {
      await showClosed({ finished: [BRIGHTWAVE] });
      await userEvent.click(rowButton('Rejected'));

      await dragOnto('Brightwave', row('ending:withdrew'));

      expect(sentWith()).toEqual([{ name: 'set_done', done: true, endingId: 'withdrew' }]);
    });

    it('draws a closed card with where it ended and when, newest first', async () => {
      await showClosed({ finished: [closedAt('older', 'Older', 'rejected', HOUR), BRIGHTWAVE] });

      await userEvent.click(rowButton('Rejected'));

      const titles = [...row('ending:rejected').querySelectorAll('[data-card]')].map((card) => card.textContent);
      expect(titles[0]).toMatch(/Brightwave/);
      // The ending is the row's name and the card says only the day (issue 2167); a stage still stored is never said.
      expect(titles[0]).toMatch(/(22 Nov|Nov 22)/);
      expect(titles[0]).not.toMatch(/Rejected/);
      expect(titles[0]).not.toMatch(/from Interview/);
      expect(titles[1]).toMatch(/Older/);
    });

    it('is a Closed tab after the steps’ tabs on a phone, listing the endings', async () => {
      screenOf(390);
      await showClosed({ oneColumn: true, finished: [BRIGHTWAVE], closedCounts: [{ panelId: 'jobs-panel', endingId: 'rejected', count: 4 }] });

      expect(tabsShown().map((tab) => tab.textContent!.replace(/\d+$/, ''))).toEqual(['To do', 'Applied', 'Interview', 'Closed']);
      await userEvent.click(screen.getByRole('tab', { name: /^Closed/ }));

      expect(screen.getByRole('button', { name: /^Rejected/ }).textContent).toMatch(/5/);
      expect(screen.getByRole('button', { name: /^Withdrew/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Done/ })).toBeNull();
    });

    it('has a Done row on a phone’s Closed tab while an Item is closed plain', async () => {
      screenOf(390);
      await showClosed({ oneColumn: true, finished: [BRIGHTWAVE, closedAt('plain', 'Plain', null, HOUR)] });

      await userEvent.click(screen.getByRole('tab', { name: /^Closed/ }));

      expect(screen.getByRole('button', { name: /^Done/ })).toBeTruthy();
    });

    it('is Closed today on a Filter panel, with the last day’s closings under their ending and no history', async () => {
      held.endings = [REJECTED, WITHDREW];
      held.closedCounts = [{ panelId: 'jobs-panel', endingId: 'rejected', count: 9 }];
      await showBoard({ gathered: true, finished: [BRIGHTWAVE, closedAt('b2', 'Marlow', 'withdrew', HOUR), closedAt('b3', 'Plain', null, HOUR)] });

      const today = column('Closed today');
      expect(today.querySelectorAll('[data-closed] > [data-column] > button')).toHaveLength(0);
      const groups = [...today.querySelectorAll('h5')].map((heading) => heading.textContent);
      expect(groups).toEqual(['Done 1', 'Rejected 1', 'Withdrew 1']);
      expect(within(today).getByText('Brightwave')).toBeTruthy();
    });
  });
});

describe('Panels', () => {
  describe('a board with categories shown draws, in each column, a heading for each category that column holds', () => {
    const started = '2026-11-20T09:00:00.000Z';
    const inCategory = (id: string, title: string, category: string | null, stageId = 'applied') => anItem(id, title, { category, startedAt: started, stageId });
    const HAGEL = inCategory('hagel', 'Hagel', 'Natuur');
    const REGEN = inCategory('regen', 'Regen', 'natuur');
    const BREUKEN = inCategory('breuken', 'Breuken', 'Wiskunde');
    const LOS = inCategory('los', 'Gewoon', null);
    const STORM = inCategory('storm', 'Storm', 'Natuur', 'interview');
    /** As the Panel's sort puts them, which each column keeps. */
    const SORTED = [HAGEL, REGEN, STORM, BREUKEN, LOS];
    const headingsOf = (name: string) => [...column(name).querySelectorAll<HTMLElement>('[data-category-heading]')].map((one) => one.textContent);
    const headed = { rows: SORTED, sorted: true, categoryHeaded: true };

    it('heads each column with only the categories it holds, No category last, and a column with no card with none', async () => {
      await showBoard(headed);

      expect(headingsOf('Applied')).toEqual(['Natuur2', 'Wiskunde1', 'No category1']);
      expect(headingsOf('Interview')).toEqual(['Natuur1']);
      expect(headingsOf('To do')).toEqual([]);
    });

    it('draws no heading where categories are hidden, and each card says its own category', async () => {
      await showBoard({ rows: SORTED, sorted: true });

      expect(document.querySelector('[data-category-heading]')).toBeNull();
      expect(within(cardOf('Hagel')).getByTitle('Category: Natuur')).toBeVisible();
    });

    it('draws no heading where no card has a category', async () => {
      await showBoard({ rows: [NORTHWIND, ACME], sorted: true, categoryHeaded: true });

      expect(document.querySelector('[data-category-heading]')).toBeNull();
    });

    it('draws the chosen tab’s cards under their headings on a phone, one column a tab', async () => {
      screenOf(600);
      await showBoard({ ...headed, oneColumn: true });

      await userEvent.click(screen.getByRole('tab', { name: /^Applied/ }));

      expect([...document.querySelectorAll('[data-category-heading]')].map((one) => one.textContent)).toEqual(['Natuur2', 'Wiskunde1', 'No category1']);
    });

    it('moves only the card dragged between columns, away from every heading, which keeps its category', async () => {
      await showBoard(headed);

      await drag('Breuken', 'Interview');

      expect(sent().map(({ name, payload }) => [name, payload.itemId])).toEqual([['set_started', 'breuken']]);
    });

    it('keeps a card’s own category on it where its column draws no heading, as Done does', async () => {
      const FINISHED = anItem('klaar', 'Klaar', { category: 'Natuur', completedAt: '2026-11-22T08:00:00.000Z' });
      await showBoard({ ...headed, finished: [FINISHED] });

      expect(within(cardOf('Klaar')).getByTitle('Category: Natuur')).toBeVisible();
    });

    describe('with categories shown, a card is let go under a heading and takes its category, the sort deciding the place', () => {
      /** Lays the headings 30 tall and the cards 40 down a column, which jsdom does not. */
      function layOut(name: string) {
        let top = 0;
        column(name).querySelectorAll<HTMLElement>('[data-category-heading],[data-card]').forEach((element) => {
          const height = element.hasAttribute('data-category-heading') ? 30 : 40;
          const from = top;
          top += height;
          element.getBoundingClientRect = () => ({ top: from, height, bottom: from + height }) as DOMRect;
        });
      }
      /** Lets a card go on a column at a height, and says whether the pointer took the drop (a drop the pointer says no to is never made). */
      async function dragTo(title: string, onto: string, y: number) {
        const card = rowOf(title);
        const carried = dataTransfer();
        fireEvent.dragStart(card, { dataTransfer: carried });
        const over = createEvent.dragOver(column(onto), { dataTransfer: carried });
        Object.defineProperty(over, 'clientY', { value: y });
        const taken = !fireEvent(column(onto), over);
        if (taken) {
          const drop = createEvent.drop(column(onto), { dataTransfer: carried });
          Object.defineProperty(drop, 'clientY', { value: y });
          fireEvent(column(onto), drop);
        }
        fireEvent.dragEnd(card, { dataTransfer: carried });
        await act(async () => {});
        return taken;
      }
      const categories = () => sent().filter(({ name }) => name === 'set_item_category');

      // Applied: Natuur 0-30, Hagel 30-70, Regen 70-110, Wiskunde 110-140, Breuken 140-180, No category 180-210, Gewoon 210-250.
      // Interview: Natuur 0-30, Storm 30-70.

      it('takes the other column’s stage and the category of the heading it is let go under, and sends no order', async () => {
        await showBoard(headed);
        layOut('Interview');

        await dragTo('Breuken', 'Interview', 40);

        await waitFor(() => expect(sent().map(({ name }) => name)).toEqual(['set_started', 'set_item_category']));
        expect(sent()[0]!.payload).toMatchObject({ itemId: 'breuken', started: true, stageId: 'interview' });
        expect(sent()[1]!.payload).toMatchObject({ itemId: 'breuken', category: 'Natuur' });
        expect(held.mutate.mock.calls.some(([args]) => (args as { name: string }).name === 'add_item_to_panel')).toBe(false);
      });

      it('sends the category behind the column’s change, which was stamped first, so the server does not drop it as stale', async () => {
        await showBoard(headed);
        layOut('Interview');

        await dragTo('Breuken', 'Interview', 40);

        await waitFor(() => expect(sent()).toHaveLength(2));
        const behindOf = (name: string) => held.send.mock.calls.find(([args]) => (args as { name: string }).name === name)![1];
        expect(behindOf('set_started')).toBeDefined();
        expect(behindOf('set_item_category')).toBeInstanceOf(Promise);
      });

      it('changes only the category of a card let go under another heading in its own column, and sends no stage change', async () => {
        await showBoard(headed);
        layOut('Applied');

        await dragTo('Hagel', 'Applied', 120);

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_item_category', payload: { itemId: 'hagel', category: 'Wiskunde' } });
      });

      it('clears the category of a card let go under No category, in its own column', async () => {
        await showBoard(headed);
        layOut('Applied');

        await dragTo('Hagel', 'Applied', 200);

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_item_category', payload: { itemId: 'hagel', category: null } });
      });

      it('gives a card with no category the category of the heading it is let go under in another column', async () => {
        await showBoard(headed);
        layOut('Interview');

        await dragTo('Gewoon', 'Interview', 40);

        await waitFor(() => expect(sent().map(({ name }) => name)).toEqual(['set_started', 'set_item_category']));
        expect(categories()[0]!.payload).toMatchObject({ itemId: 'los', category: 'Natuur' });
      });

      it.each([
        { situation: 'on the column’s title, above every heading', y: -10 },
        { situation: 'in the room under its last card', y: 300 },
      ])('moves a card with no category let go on a column holding only other categories, $situation, and leaves it with none', async ({ y }) => {
        await showBoard(headed);
        layOut('Interview');

        await dragTo('Gewoon', 'Interview', y);

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_started', payload: { itemId: 'los', started: true, stageId: 'interview' } });
        expect(categories()).toEqual([]);
      });

      it('moves a card with no category let go on an empty column, which draws no heading, and leaves it with none', async () => {
        await showBoard(headed);

        await dragTo('Gewoon', 'To do', 10);

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_started', payload: { itemId: 'los', started: false } });
        expect(categories()).toEqual([]);
      });

      it('moves a card with no category let go on another column with categories hidden, under no heading at all', async () => {
        await showBoard({ rows: SORTED, sorted: true });

        await dragTo('Gewoon', 'Interview', 40);

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_started', payload: { itemId: 'los', stageId: 'interview' } });
      });

      it('says the move and the category in the bar, and puts the stage and the category back with one Undo', async () => {
        await showBoard(headed);
        layOut('Interview');
        await dragTo('Breuken', 'Interview', 40);
        await waitFor(() => expect(sent()).toHaveLength(2));
        expect(await screen.findByText('“Breuken” moved to Interview under Natuur')).toBeVisible();
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sent()).toHaveLength(2));

        expect(sent().find(({ name }) => name === 'set_started')!.payload).toMatchObject({ itemId: 'breuken', started: true, stageId: 'applied' });
        expect(sent().find(({ name }) => name === 'set_item_category')!.payload).toMatchObject({ itemId: 'breuken', category: 'Wiskunde' });
      });

      it('puts back only the category after a drop in its own column, with one Undo', async () => {
        await showBoard(headed);
        layOut('Applied');
        await dragTo('Hagel', 'Applied', 120);
        await waitFor(() => expect(sent()).toHaveLength(1));
        held.send.mockClear();

        await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sent()).toHaveLength(1));

        expect(sent()[0]).toMatchObject({ name: 'set_item_category', payload: { itemId: 'hagel', category: 'Natuur' } });
      });

      describe('says no to a drop that changes nothing: the pointer refuses it and nothing is sent', () => {
        it.each([
          { situation: 'under its own heading, in its own column', y: 50 },
          { situation: 'under its own heading, below its last card, before the next heading', y: 105 },
          { situation: 'on the column’s title, in its own column', y: -10 },
          { situation: 'in the room under the last card, in its own column', y: 300 },
        ])('a card let go $situation', async ({ y }) => {
          await showBoard(headed);
          layOut('Applied');

          const taken = await dragTo('Hagel', 'Applied', y);

          expect(taken).toBe(false);
          expect(sent()).toEqual([]);
        });

        it('a drop made all the same under its own heading in its own column sends nothing', async () => {
          await showBoard(headed);
          layOut('Applied');
          const carried = dataTransfer();
          fireEvent.dragStart(rowOf('Hagel'), { dataTransfer: carried });
          const drop = createEvent.drop(column('Applied'), { dataTransfer: carried });
          Object.defineProperty(drop, 'clientY', { value: 50 });
          fireEvent(column('Applied'), drop);
          await act(async () => {});

          expect(sent()).toEqual([]);
        });

        it('a card let go under its own category’s heading in another column takes the stage and keeps the category', async () => {
          await showBoard(headed);
          layOut('Interview');

          const taken = await dragTo('Hagel', 'Interview', 40);

          expect(taken).toBe(true);
          await waitFor(() => expect(sent()).toHaveLength(1));
          expect(sent()[0]).toMatchObject({ name: 'set_started', payload: { itemId: 'hagel', stageId: 'interview' } });
        });
      });

      describe('a refused part says which part and why', () => {
        it('sends the category nowhere where the stage change was refused, and says the card was not moved', async () => {
          // As the queue answers: what waits behind a refused change is refused with it.
          held.send.mockImplementation(((args?: { name?: string }, behind?: Promise<unknown>) =>
            args?.name === 'set_started'
              ? Promise.reject(new CommandRefused(409, 'That stage is gone.'))
              : behind
                ? behind.then(() => ({ ok: true, applied: true }))
                : Promise.resolve({ ok: true, applied: true })) as never);
          await showBoard(headed);
          layOut('Interview');

          await dragTo('Breuken', 'Interview', 40);

          expect(await screen.findByText(/“Breuken” was not moved to Interview\. That stage is gone\./)).toBeVisible();
          await act(async () => {});
          // The stage change said why; the category behind it says nothing more.
          expect(screen.queryByText(/did not become/)).toBeNull();
          const behindOf = (name: string) => held.send.mock.calls.find(([args]) => (args as { name: string }).name === name)![1] as Promise<unknown>;
          await expect(behindOf('set_item_category')).rejects.toThrow();
        });

        it('sends the category nowhere where the stage change was answered as stale, and says the card did not move because the item changed', async () => {
          held.send.mockImplementation(((args?: { name?: string }, behind?: Promise<unknown>) =>
            args?.name === 'set_started'
              ? Promise.resolve({ ok: true, applied: false })
              : behind
                ? behind.then(() => ({ ok: true, applied: true }))
                : Promise.resolve({ ok: true, applied: true })) as never);
          await showBoard(headed);
          layOut('Interview');

          await dragTo('Breuken', 'Interview', 40);

          expect(await screen.findByText(/“Breuken” was not moved to Interview\. That item changed somewhere else\./)).toBeVisible();
          await act(async () => {});
          expect(screen.queryByText(/did not become/)).toBeNull();
          const behindOf = (name: string) => held.send.mock.calls.find(([args]) => (args as { name: string }).name === name)![1] as Promise<unknown>;
          await expect(behindOf('set_item_category')).rejects.toThrow();
        });

        it('says the card was not moved where a drop on the column alone, away from every heading, was answered as stale', async () => {
          held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: false })) as never);
          await showBoard(headed);
          layOut('Interview');

          await dragTo('Gewoon', 'Interview', 300);

          expect(await screen.findByText(/“Gewoon” was not moved to Interview\. That item changed somewhere else\./)).toBeVisible();
        });

        it('says the category was refused after the stage was accepted, naming it, and keeps the stage', async () => {
          held.send.mockImplementation(((args?: { name?: string }) =>
            args?.name === 'set_item_category'
              ? Promise.reject(new CommandRefused(409, 'this Item changed while you were looking at it'))
              : Promise.resolve({ ok: true, applied: true })) as never);
          await showBoard(headed);
          layOut('Interview');

          await dragTo('Breuken', 'Interview', 40);

          expect(await screen.findByText(/“Breuken” did not become Natuur\. this Item changed while you were looking at it/)).toBeVisible();
          expect(sent().some(({ name }) => name === 'set_started')).toBe(true);
        });

        it('says what a refused clearing kept, not that a card with no category kept its category', async () => {
          held.send.mockImplementation(((args?: { name?: string }) =>
            args?.name === 'set_item_category'
              ? Promise.resolve({ ok: true, applied: false })
              : Promise.resolve({ ok: true, applied: true })) as never);
          await showBoard(headed);
          layOut('Applied');

          await dragTo('Hagel', 'Applied', 200);

          expect(await screen.findByText(/“Hagel” kept its category Natuur\. That item changed somewhere else\./)).toBeVisible();
        });
      });

      describe('a selection of several is not dragged under a heading', () => {
        afterEach(() => endEverySelection());

        it('three picked cards let go under another heading in another column take the column only, their categories unchanged', async () => {
          await showBoard(headed);
          layOut('Interview');
          const ids = ['hagel', 'regen', 'breuken'];
          liftItem(ids[0]!, 'jobs-panel', { ids, scope: dashboardScope('d') });
          updateSelection(dashboardScope('d'), () => ({ picked: new Set(ids), reachingFrom: null }));
          const carried = { types: [ITEM_BEING_DRAGGED], getData: (type: string) => (type === ITEM_BEING_DRAGGED ? ids[0]! : ''), setData: vi.fn(), dropEffect: '' };
          const drop = createEvent.drop(column('Interview'), { dataTransfer: carried });
          Object.defineProperty(drop, 'clientY', { value: 40 });
          fireEvent(column('Interview'), drop);
          await act(async () => {});

          await waitFor(() => expect(sent().filter(({ name }) => name === 'set_started')).toHaveLength(3));
          expect(categories()).toEqual([]);
        });
      });
    });

    it('refuses a card dragged within its column where the Panel is sorted and categories are not shown, and sends nothing', async () => {
      await showBoard({ rows: SORTED, sorted: true });
      const carried = dataTransfer();

      fireEvent.dragStart(rowOf('Hagel'), { dataTransfer: carried });
      const taken = !fireEvent.dragOver(column('Applied'), { dataTransfer: carried, clientY: 5 });
      fireEvent.drop(column('Applied'), { dataTransfer: carried, clientY: 5 });
      await act(async () => {});

      expect(taken).toBe(false);
      expect(sent()).toEqual([]);
    });
  });
});

describe('Panels', () => {
  describe('a named heading in a board’s column shows a + that opens Capture for that heading and column', () => {
    const started = '2026-11-20T09:00:00.000Z';
    const inCategory = (id: string, title: string, category: string | null, stageId: string | null) =>
      anItem(id, title, { category, ...(stageId ? { startedAt: started, stageId } : {}) });
    const HAGEL = inCategory('hagel', 'Hagel', 'Natuur', 'applied');
    const BREUKEN = inCategory('breuken', 'Breuken', 'Wiskunde', null);
    const LOS = inCategory('los', 'Gewoon', null, 'applied');
    const opened: CaptureOpening[] = [];
    const capture = (opening: CaptureOpening) => void opened.push(opening);
    const headed = { rows: [HAGEL, LOS, BREUKEN], sorted: true, categoryHeaded: true, capture };
    const plusIn = (name: string, key: string) =>
      within(column(name).querySelector<HTMLElement>(`[data-category-heading="${key}"]`)!).queryByRole('button', { name: /^Add an item to/ });

    beforeEach(() => {
      opened.length = 0;
    });

    it('in a stage’s column, opens Capture on the Panel with the category and that stage', async () => {
      await showBoard(headed);

      await userEvent.click(plusIn('Applied', 'natuur')!);

      expect(opened).toEqual([{ panelId: 'jobs-panel', name: 'Job search', workspaceId: 'ws-work', dashboardId: 'd', category: 'Natuur', column: { stageId: 'applied' } }]);
    });

    it('in To do, opens it with the category and no status', async () => {
      await showBoard(headed);

      await userEvent.click(plusIn('To do', 'wiskunde')!);

      expect(opened).toEqual([{ panelId: 'jobs-panel', name: 'Job search', workspaceId: 'ws-work', dashboardId: 'd', category: 'Wiskunde' }]);
    });

    it('names the column and the heading, and draws none on No category', async () => {
      await showBoard(headed);

      expect(plusIn('Applied', 'natuur')).toHaveAccessibleName('Add an item to Applied under Natuur');
      expect(plusIn('Applied', '')).toBeNull();
    });

    it('draws none on a phone, which has no hover to show it', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
      await showBoard(headed);

      expect(document.querySelector('[data-category-heading] button')).toBeNull();
    });

    it('draws none where nothing can open Capture', async () => {
      await showBoard({ ...headed, capture: undefined });
      expect(document.querySelector('[data-category-heading] button')).toBeNull();
    });
  });
});
