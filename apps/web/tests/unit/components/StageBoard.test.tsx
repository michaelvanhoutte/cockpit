import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_DASHBOARD_FILTER, type AgentRun, type ChildRow, type Filing, type Item, type Panel, type PanelContents, type WorkspaceSnapshot } from '@cockpit/shared';
import StageBoard from '../../../src/components/StageBoard';
import { foldEveryParent } from '../../../src/unfoldedParents';
import { UndoWhatJustHappened } from '../../../src/undo';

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
  /** What the measured width of the board is, where a test has one to say. */
  width: null as number | null,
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
  render(
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <StageBoard
          panel={JOBS_PANEL}
          workspaceId="ws-work"
          rows={rows}
          sorted={over.sorted ?? false}
          gathered={over.gathered ?? false}
          contents={contentsOf(JOBS_PANEL, [...rows, ...(over.finished ?? [])])}
        />
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  // The Workspace's read, which names the stages, has landed once their columns are drawn.
  if (over.oneColumn) await screen.findByRole('tab', { name: /^Applied/ });
  else await screen.findByRole('region', { name: 'Applied' });
  await act(async () => {});
}

const column = (name: string) => screen.getByRole('region', { name });

/** Picks a card up and lets it go on a column. */
async function drag(title: string, onto: string) {
  const card = screen.getByRole('button', { name: title }).closest('li')!;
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
  held.width = null;
  screenOf(1280);
  localStorage.clear();
  held.runs = [];
  // The board's own clock, so what was finished "in the last day" is the same on every run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T09:00:00.000Z'));
  foldEveryParent();
});
afterEach(() => {
  cleanup();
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
      expect(within(column('Interview')).getByText('2 of 3 done')).toBeTruthy();
      // The child filed on the Panel is inside its parent's card, not a card of its own.
      expect(within(column('To do')).queryByText('Email recruiter')).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Unfold Acme loop' }));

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
      const card = screen.getByRole('button', { name: 'First' }).closest('li')!;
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
        screen.getByRole('button', { name: one.title }).closest('li')!.getBoundingClientRect = () => ({ top: at * 100, height: 100 }) as DOMRect;
      });
      const carried = dataTransfer();

      fireEvent.dragStart(screen.getByRole('button', { name: dragged }).closest('li')!, { dataTransfer: carried });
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
      const card = screen.getByRole('button', { name: 'Newer' }).closest('li')!;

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
      const card = screen.getByRole('button', { name: 'First' }).closest('li')!;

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
      expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Northwind' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Acme' })).toBeNull();
    });
  });

  describe('a card moves by its tab at a desk and by Status on a phone', () => {
    it('drag a card onto another tab, and it is moved to that stage', async () => {
      held.width = 380;
      await showBoard({ oneColumn: true });
      const card = screen.getByRole('button', { name: 'Northwind' }).closest('li')!;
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
      const card = screen.getByRole('button', { name: 'Northwind' }).closest('li')!;
      const carried = dataTransfer();

      fireEvent.dragStart(card, { dataTransfer: carried });
      for (const tab of [/^To do/, /^Unsupported/]) {
        fireEvent.dragOver(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
        fireEvent.drop(screen.getByRole('tab', { name: tab }), { dataTransfer: carried });
      }
      await act(async () => {});

      expect(sent()).toEqual([]);
    });

    it('on a phone, Status on a card offers the columns, ticks its own, and choosing a stage moves it', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });
      expect(screen.getByRole('button', { name: 'Northwind' }).closest('li')!.getAttribute('draggable')).toBe('false');

      await userEvent.click(screen.getByRole('button', { name: 'Status of Northwind' }));
      const sheet = screen.getByRole('dialog');
      expect(within(sheet).getAllByRole('radio').map((one) => one.textContent)).toEqual(['To do✓', 'Applied', 'Interview', 'Done']);
      expect(within(sheet).getByRole('radio', { name: /^To do/ }).getAttribute('aria-checked')).toBe('true');
      await userEvent.click(within(sheet).getByRole('radio', { name: 'Interview' }));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(sent().map(({ name, payload }) => [name, payload.itemId, payload.started, payload.stageId])).toEqual([['set_started', 'northwind', true, 'interview']]);
    });

    it('on a finger at a desk’s width, a narrow Panel’s card has Status as well as a drag', async () => {
      vi.stubGlobal(
        'matchMedia',
        (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
      );
      try {
        held.width = 380;
        await showBoard({ oneColumn: true });
        // A mouse beside a finger still drags: draggable stays, and touch ignores it.
        expect(screen.getByRole('button', { name: 'Northwind' }).closest('li')!.getAttribute('draggable')).toBe('true');
        expect(screen.getByRole('button', { name: 'Status of Northwind' })).toBeTruthy();
        expect(screen.queryByText(/Drag a card onto a tab/)).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('on a phone, choosing the stage the card is at sends nothing, and Done finishes it with an Undo', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });

      await userEvent.click(screen.getByRole('button', { name: 'Status of Northwind' }));
      await userEvent.click(screen.getByRole('radio', { name: /^To do/ }));
      expect(sent()).toEqual([]);

      await userEvent.click(screen.getByRole('button', { name: 'Status of Northwind' }));
      await userEvent.click(screen.getByRole('radio', { name: 'Done' }));
      expect(sent().map(({ name }) => name)).toEqual(['set_done']);
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    });

    it('on a phone, a waiting card’s sheet stops the wait and asks to wait again', async () => {
      screenOf(390);
      await showBoard({ oneColumn: true });
      await userEvent.click(screen.getByRole('tab', { name: /^Applied/ }));

      await userEvent.click(screen.getByRole('button', { name: 'Status of Acme' }));
      expect(screen.getByRole('button', { name: 'Wait again…' })).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));

      expect(sent().map(({ name, payload }) => [name, payload.itemId])).toEqual([['stop_waiting', 'acme']]);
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
