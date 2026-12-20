import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A_DESK, A_PHONE, onAScreen } from '../onAScreen';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  MIN_ROW_HEIGHT,
  NO_DASHBOARD_FILTER,
  isFiltering,
  type DashboardFilter,
  dayOf,
} from '@cockpit/shared';
import type {
  AgentRun,
  Attachment,
  Dashboard,
  Filing,
  FilterCondition,
  FilterGrouping,
  Item,
  Layout,
  Panel,
  PanelSort,
} from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import { PanelBoard } from '../../../src/components/PanelBoard';
import { openSubmenu } from '../support/submenu';
import StageLossQuestion from '../../../src/components/StageLossQuestion';
import { forgetStageQuestion } from '../../../src/stageQuestion';
import { CaptureOpenerContext, type OpenCaptureOn } from '../../../src/captureOpener';
import { readDashboardFilter, writeDashboardFilter } from '../../../src/dashboardFilter';
import { askToShow } from '../../../src/showItem';
import { askToLand, forgetLanding } from '../../../src/landOnItem';
import {
  NOTHING_CHOSEN_TO_SHOW,
  NOTHING_FILED_HERE,
  NOTHING_MATCHES_YET,
} from '../../../src/whatThingsAre';
import { CommandRefused } from '../../../src/api/client';
import { UndoWhatJustHappened } from '../../../src/undo';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { landItem, liftItem } from '../../../src/itemInTheAir';
import { setPhoneFocus } from '../../../src/phoneFocus';
import { ReadingDigestOpener } from '../../../src/settingsOpener';
import { forgetEveryLaterShown, isLaterShown, setLaterShown } from '../../../src/laterItems';
import { dashboardScope, shownOn } from '../../../src/selection';
import { useCommand, useSendCommand } from '../../../src/api/queries';
import { entriesIn, isListedSection, usePanelListing } from '../../../src/panelList';
import type { PanelListEntry } from '../../../src/panelList';
import { renderHook } from '@testing-library/react';

/**
 * F1: what is under test is the board's own behaviour - what it sends, which
 * layout it sends it into, and what it does with an answer it does not like.
 * Which arrangement a screen produces is settled in
 * tests/unit/panels/arrangement.test.ts, and whether the store accepts what is
 * sent is settled against a real store in
 * apps/api/tests/integration/http/panels.test.ts. That the panels really fit
 * the screen without scrolling sideways needs a layout engine and is proved in
 * tests/e2e/panels.test.ts.
 */

/**
 * A board whose chunk does not arrive, or whose drawing throws: StageBoard is
 * the real one unless a case says it breaks (`theBoard.breaks`).
 */
const theBoard = vi.hoisted(() => ({ breaks: false }));
vi.mock('../../../src/components/StageBoard', async () => {
  const actual = await vi.importActual<typeof import('../../../src/components/StageBoard')>('../../../src/components/StageBoard');
  return {
    default: (props: React.ComponentProps<typeof actual.default>) => {
      if (theBoard.breaks) throw new Error('the board did not arrive');
      return actual.default(props);
    },
  };
});

// A whiteboard's picture is drawn with `@xyflow/react`, which a browser lays out; its menu and settings are this file's.
vi.mock('../../../src/whiteboard/Whiteboard', () => ({ default: () => null, BoardPicture: () => null }));

vi.mock('../../../src/api/queries', async () => {
  const actual = await vi.importActual<typeof import('../../../src/api/queries')>(
    '../../../src/api/queries',
  );
  return { ...actual, useCommand: vi.fn(), useSendCommand: vi.fn() };
});

// The form is the shell's: a row's request to open one is what a board owns.
const formOpened = vi.hoisted(() => vi.fn());
vi.mock('../../../src/itemForm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/itemForm')>()),
  useOpenItem: () => formOpened,
}));

const mockUseSendCommand = vi.mocked(useSendCommand);
const mockUseCommand = vi.mocked(useCommand);

const DASHBOARD: Dashboard = {
  id: 'today',
  tenantId: 'tenant',
  workspaceId: 'ws-work',
  name: 'Today',
};

/** A second dashboard of the same workspace, for the cases about moving a panel to one. */
const RESEARCH: Dashboard = {
  id: 'research',
  tenantId: 'tenant',
  workspaceId: 'ws-work',
  name: 'Research',
};

const PERSONAL: Dashboard = {
  id: 'personal',
  tenantId: 'tenant',
  workspaceId: 'ws-work',
  name: 'Personal',
};

function aPanel(id: string, name: string): Panel {
  return {
    id,
    tenantId: 'tenant',
    dashboardId: 'today',
    name,
    kind: 'items',
    neverPropose: false,
    filter: null,
    sort: null,
    columns: null,
  };
}

/** A whiteboard Panel ("Whiteboard Panels: the whiteboard is a pane every Dashboard carries…", issue 1917). */
function aWhiteboard(id: string, name: string): Panel {
  return { ...aPanel(id, name), kind: 'whiteboard' };
}

/**
 * Today, where whoever is running this is - the same reading the board takes
 * (`dayOf`), so a case about *due today* is about the board drawing the row
 * rather than about which day it is. Which items a window takes in is settled
 * against a fixed day in packages/shared/tests/unit/domain/filters.test.ts.
 */
const TODAY = dayOf(new Date());

/** The one condition there is today: due today, or already past. */
const DUE_TODAY: FilterCondition = { field: 'dueDate', window: 'today', orOverdue: true };

/** The shapes most cases are written in: *all* is a row per condition, *any* one row holding them all. */
type FilterMatch = 'all' | 'any';
function rowsFromAllOrAny(conditions: readonly FilterCondition[], match: FilterMatch): FilterCondition[][] {
  if (conditions.length === 0) return [];
  return match === 'any' ? [[...conditions]] : conditions.map((condition) => [condition]);
}

/** A Filter holding exactly these rows. */
function aFilterOfRows(id: string, name: string, rows: FilterCondition[][]): Panel {
  return { ...aPanel(id, name), kind: 'filter', filter: { sets: rows.length === 0 ? [] : [rows], groupBy: 'none' } };
}

/** A panel that gathers what it shows, with nothing chosen unless a case says otherwise. */
function aFilter(
  id: string,
  name: string,
  conditions: FilterCondition[] = [],
  match: FilterMatch = 'all',
  groupBy: FilterGrouping = 'none',
): Panel {
  return { ...aPanel(id, name), kind: 'filter', filter: { sets: rowsFromAllOrAny(conditions, match).length === 0 ? [] : [rowsFromAllOrAny(conditions, match)], groupBy } };
}

const PRIORITY_HIGH: FilterCondition = { field: 'priority', values: ['high'] };

/**
 * A layout of one row holding every panel, side by side - which is what the
 * flat arrangement these cases were written against drew, so a panel still has
 * somewhere to move left to.
 */
function aLayout(id: string, panelIds: string[]): Layout {
  return {
    id,
    tenantId: 'tenant',
    dashboardId: 'today',
    rows: [{ height: null, cells: panelIds.map((panelId) => ({ panelId, span: 12 })) }],
  };
}

/** The width the board reads, which is what decides whether it has to ask. */
function screenIs(width: number) {
  Object.defineProperty(globalThis, 'innerWidth', { value: width, configurable: true, writable: true });
}

function anItem(id: string, title: string): Item {
  return {
    id,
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
    completedAt: null,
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

function showBoard({
  panels = [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')],
  /**
   * Every panel of the workspace, which the page passes unfiltered where
   * `panels` above is this dashboard's alone. This dashboard's, unless a case is
   * about a Panel on another one - which only a Filter can be, filings being
   * the one thing read workspace-wide.
   */
  panelsInWorkspace = panels,
  // Just this one dashboard unless a case wants another to move to - most
  // cases here are about drag-and-drop mechanics, not about moving a panel
  // off the dashboard.
  dashboards = [DASHBOARD] as Dashboard[],
  layouts = [] as Layout[],
  items = [] as Item[],
  attachments = [] as Attachment[],
  agentRuns = [] as AgentRun[],
  filings = [] as Filing[],
  childRows = [] as { parentId: string; childId: string; position: number }[],
  /** The cards on the Workspace's whiteboards. */
  boardCards,
  /** The refusal every change is answered with, where a case is about one. */
  error,
  /** What a Panel's + and **Add an item…** open Capture with; none offers neither. */
  opensCapture,
  /** Draws the undo bar, for a case about what it says. */
  withUndoBar = false,
  /** The Workspace's stage lists, which Panel settings and the questions about stages read. */
  stageLists,
  /** The Panel the Workspace's digest files its stories on, and what opens Settings > Reading digest (issue 2447). */
  digestPanelId,
  opensTheDigest,
}: {
  panels?: Panel[];
  panelsInWorkspace?: Panel[];
  dashboards?: Dashboard[];
  layouts?: Layout[];
  items?: Item[];
  attachments?: Attachment[];
  agentRuns?: AgentRun[];
  filings?: Filing[];
  childRows?: { parentId: string; childId: string; position: number }[];
  boardCards?: { panelId: string; itemId: string }[] | undefined;
  error?: Error;
  opensCapture?: OpenCaptureOn;
  withUndoBar?: boolean;
  stageLists?: StageList[];
  digestPanelId?: string;
  opensTheDigest?: () => void;
} = {}) {
  // The board never waits on the answer: a refusal comes back as a rejection, which it says in the undo bar.
  const mutate = vi.fn(async (_args, options?: { onSuccess?: () => void; onError?: (error: Error) => void }) => {
    if (error) {
      options?.onError?.(error);
      throw error;
    }
    options?.onSuccess?.();
    return { ok: true as const, applied: true };
  });
  mockUseSendCommand.mockReturnValue(mutate as never);
  // A filing the list sends itself (a row let go in its Panel) is handed to the same mock as the board's own changes.
  mockUseCommand.mockReturnValue({ mutate, mutateAsync: (args: unknown) => { mutate(args); return Promise.resolve(); }, reset: vi.fn(), isPending: false, error: null, variables: undefined } as never);  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const board = (
    drawing: Panel[],
    drawnItems: Item[] = items,
    drawnAttachments: Attachment[] = attachments,
    drawnRuns: AgentRun[] = agentRuns,
  ) => {
    const drawn = (
    <QueryClientProvider client={client}>
      <ReadingDigestOpener.Provider value={opensTheDigest ?? null}>
      <CaptureOpenerContext.Provider value={opensCapture ?? null}>
        <PanelBoard
          workspaceId="ws-work"
          dashboard={DASHBOARD}
          dashboards={dashboards}
          panels={drawing}
          panelsInWorkspace={panelsInWorkspace}
          layouts={layouts}
          items={drawnItems}
          attachments={drawnAttachments}
          agentRuns={drawnRuns}
          filings={filings}
          childRows={childRows}
          stageLists={stageLists}
          boardCards={boardCards}
        />
      </CaptureOpenerContext.Provider>
      </ReadingDigestOpener.Provider>
    </QueryClientProvider>
    );
    return withUndoBar ? <UndoWhatJustHappened>{drawn}</UndoWhatJustHappened> : drawn;
  };
  if (digestPanelId) client.setQueryData(['snapshot', 'ws-work'], { digestPanelId, items: [], filings: [], panels, dashboards });
  const { unmount, rerender } = render(board(panels));
  // `redrawnWith` is the next
  // snapshot arriving under a board already on screen - a change made on
  // another device, which is not the same as this one being re-opened.
  return {
    mutate,
    unmount,
    redrawnWith: (next: Panel[]) => rerender(board(next)),
    /** The next snapshot arriving with an item changed, or an attachment added. */
    /** The next snapshot arriving with the open runs changed. */
    redrawnWithRuns: (next: AgentRun[]) => rerender(board(panels, items, attachments, next)),
    redrawnWithItems: (next: Item[], nextAttachments: Attachment[] = attachments) =>
      rerender(board(panels, next, nextAttachments)),
    user: userEvent.setup(),
  };
}

/**
 * Opens a panel's menu the way a real right-click does. A browser focuses a
 * focusable target on the mousedown a right-click carries, before the
 * `contextmenu` event that follows it - which is what Radix reads back to
 * know what to return focus to once the menu closes. jsdom takes no such
 * default action on a mousedown, so it is taken here by hand; a real header
 * needs no help doing this.
 */
function openMenu(panel: string) {
  const header = handleOf(panel);
  header.focus();
  fireEvent.contextMenu(header);
}

/**
 * What a panel offers is in the panel's own menu, opened by right-click on
 * its header - one of the ways a dashboard's or a workspace's own tab opens
 * its too (`WorkspaceTabs.test.tsx`, `menuOf`), and (unlike a tab) also from
 * the visible button on the header, proven separately below.
 */
async function choose(user: ReturnType<typeof userEvent.setup>, panel: string, entry: string) {
  openMenu(panel);
  await user.click(await screen.findByRole('menuitem', { name: entry }));
}

/** Opens the Panel settings form from a panel's menu, on the tab named when one is, and returns it. */
async function openSettings(user: ReturnType<typeof userEvent.setup>, panel: string, tab?: string) {
  await choose(user, panel, 'Settings…');
  const form = await screen.findByRole('dialog', { name: 'Panel settings' });
  if (tab) await user.click(within(form).getByRole('tab', { name: tab }));
  return form;
}

/** The visible "..." button on a panel's header, its own way into the same menu. */
function menuButtonOf(panelName: string) {
  return screen.getByRole('button', { name: `Actions for ${panelName}` });
}

/** Opens *+ Add a condition* and chooses one field from its menu - what every case that adds a row does first. */
async function addCondition(user: ReturnType<typeof userEvent.setup>, field: string) {
  await user.click(await screen.findByRole('button', { name: '+ And…' }));
  await user.click(await screen.findByRole('menuitem', { name: field }));
}

/** Opens a values card's *+ Field* list, so its checkboxes can be read or ticked. */
async function openList(user: ReturnType<typeof userEvent.setup>, field: string) {
  await user.click(await screen.findByRole('button', { name: `+ ${field}` }));
  await screen.findAllByRole('checkbox');
}

/** Ticks one value in a values card's list and closes the list again, the way a person adds a chip. */
async function pick(user: ReturnType<typeof userEvent.setup>, field: string, value: string) {
  await openList(user, field);
  await user.click(screen.getByRole('checkbox', { name: value }));
  await user.keyboard('{Escape}');
}

/**
 * What a panel drag carries. Without one every handler reads `types` off null
 * and the drop is a no-op - which a test expecting *no* change would pass on,
 * for entirely the wrong reason.
 *
 * Empty, because a panel drag is the absence of `ITEM_BEING_DRAGGED`: that mark
 * is what a row of a panel's list carries, and it is how a panel being moved is
 * told apart from an item being filed.
 */
/**
 * Lays the board out, because jsdom does not.
 *
 * A drag asks where the rows and the panels actually are (`panels/dragging.ts`)
 * and jsdom measures every element as zero pixels in the same place, so a drag
 * driven here would read every pointer position as the first slot of the first
 * row. The geometry is handed over instead: rows 100 tall, stacked with the
 * 22-pixel seam the board opens between them, and the panels across a row
 * splitting 0-600 evenly.
 *
 * What this stands in for is the page's measurements, and only those. That the
 * page really puts the rows where this says is the browser's half, and is the
 * walk in tests/e2e/panels.test.ts.
 *
 * Called after the pick-up rather than before: picking a panel up opens the
 * seams, which redraws the board, and a stub put on a node before that is a
 * stub on whatever React decides to keep.
 */
function layOut() {
  const rows = [...document.querySelectorAll('[data-panel-row]')];
  rows.forEach((row, index) => {
    const top = index * 122;
    // A width as well as a band, because sizing a row asks how wide it is - a
    // column is a twelfth of the row, and a twelfth of nothing is nothing.
    row.getBoundingClientRect = () =>
      ({ top, bottom: top + 100, left: 0, right: 600 }) as DOMRect;
    const cells = [...row.querySelectorAll('[data-panel-cell]')];
    const width = 600 / cells.length;
    cells.forEach((cell, at) => {
      cell.getBoundingClientRect = () =>
        ({ left: at * width, right: (at + 1) * width }) as DOMRect;
    });
  });
  return rows.length;
}

/**
 * Whether the gaps between the rows have opened up, which is the board saying a
 * panel is in the air. Read off the height they are drawn at rather than off a
 * class: it is the rows moving apart that is the affordance.
 */
function seamsAreOpen() {
  return screen.getAllByTestId('row-seam').every((seam) => seam.style.height === '22px');
}

/** The board itself, which no rearrangement unmounts - and so what holds the pointer. */
function boardEl() {
  return document.querySelector('[data-panel-row]')!.parentElement!;
}

/** The header a panel is dragged by, and the trigger its own menu opens from. */
function handleOf(panelName: string) {
  return screen.getByRole('region', { name: panelName }).querySelector('header')!;
}

/**
 * Drags a panel by its header to a point, and lets it go there.
 *
 * The board is measured between the pick-up and the move, which is the order a
 * real drag has: the seams open when the panel leaves the ground, and where
 * everything is is read from the board as drawn.
 */
function dragTo(panelName: string, point: { x: number; y: number }, andDrop = true) {
  const handle = handleOf(panelName);
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
  layOut();
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: point.x, clientY: point.y });
  // Where the drop lands, for a drop onto a dashboard tab to read - a real
  // release happens wherever the last move left off.
  if (andDrop) fireEvent.pointerUp(handle, { pointerId: 1, clientX: point.x, clientY: point.y });
}

/**
 * A dashboard's tab, standing in for the one `DashboardBar` draws - which is
 * not part of this board's own tree, so a drop onto it is read off a plain
 * element carrying the same `data-dashboard-tab-id` (`panels/dashboardDrop.ts`).
 */
function aTabElement(dashboardId: string, rect: { left: number; right: number; top: number; bottom: number }) {
  const tab = document.createElement('a');
  tab.setAttribute('data-dashboard-tab-id', dashboardId);
  tab.getBoundingClientRect = () => rect as DOMRect;
  document.body.appendChild(tab);
  return tab;
}

/** Where the pointer has to be to land in the slot before `panelName` on its row. */
function slotBefore(panelName: string): { x: number; y: number } {
  const rows = [...document.querySelectorAll('[data-panel-row]')];
  for (const [index, row] of rows.entries()) {
    const cells = [...row.querySelectorAll('[data-panel-cell]')];
    const at = cells.findIndex((cell) => cell.getAttribute('data-panel-cell') === panelName);
    if (at === -1) continue;
    const width = 600 / cells.length;
    return { x: at * width + 1, y: index * 122 + 50 };
  }
  throw new Error(`no panel with id ${panelName} is on the board`);
}

/** Where the pointer has to be to land in the gap above row `at`. */
const gapAbove = (at: number) => ({ x: 300, y: at * 122 - 11 });

/** The arrangement the board is drawing, as the panels on each line. */
function drawnLines(): string[][] {
  return [...document.querySelectorAll('[data-panel-row]')].map((row) =>
    [...row.querySelectorAll('[data-panel-cell]')].map(
      (cell) => cell.getAttribute('data-panel-cell')!,
    ),
  );
}

/** The arrangement the last save_layout carried, as the panels on each line. */
function sentRows(mutate: ReturnType<typeof vi.fn>): string[][] {
  const [asked] = mutate.mock.calls.at(-1)!;
  return asked.payload.rows.map((row: { cells: { panelId: string }[] }) =>
    row.cells.map((cell) => cell.panelId),
  );
}

/** The same, flattened, for the cases that are about the order and not the lines. */
function sentOrder(mutate: ReturnType<typeof vi.fn>): string[] {
  return sentRows(mutate).flat();
}

/** How tall the last save_layout said each row is. */
function sentHeights(mutate: ReturnType<typeof vi.fn>): (number | null)[] {
  const [asked] = mutate.mock.calls.at(-1)!;
  return asked.payload.rows.map((row: { height: number | null }) => row.height);
}

/** What share of its row the last save_layout gave each panel, row by row. */
function sentSpans(mutate: ReturnType<typeof vi.fn>): number[][] {
  const [asked] = mutate.mock.calls.at(-1)!;
  return asked.payload.rows.map((row: { cells: { span: number }[] }) =>
    row.cells.map((cell) => cell.span),
  );
}

/** How tall the board is drawing each row right now, which is not what it has sent. */
function drawnHeights(): string[] {
  return [...document.querySelectorAll('[data-panel-row]')].map(
    (row) => (row as HTMLElement).style.height,
  );
}

/**
 * A whole column of a row, in the pixels `layOut` measures one in: the rows are
 * 600 wide there, and a column is a twelfth of the row.
 */
const ONE_COLUMN = 600 / 12;

/**
 * Drags the line under row `rowIndex` by `byY` pixels.
 *
 * `layOut` first, because this gesture measures the row the moment it is taken
 * hold of - a row without a height of its own has one only on the page, and
 * jsdom measures every element as nothing. The rows are 100 tall there, so a
 * drag of 200 asks for 300.
 */
function dragRowLine(rowIndex: number, byY: number, andLetGo = true) {
  layOut();
  const line = screen.getAllByTestId('row-line')[rowIndex]!;
  fireEvent.pointerDown(line, { button: 0, pointerId: 1, clientX: 300, clientY: 0 });
  fireEvent.pointerMove(line, { pointerId: 1, clientX: 300, clientY: byY });
  if (andLetGo) fireEvent.pointerUp(line, { pointerId: 1 });
}

/** Lets go of a line left in hand by `dragRowLine(..., false)`. */
function letGoOfRowLine() {
  fireEvent.pointerUp(window, { pointerId: 1 });
}

/** Drags the line to the right of the panel at `at` on the first row, by `byX` pixels. */
function dragColumnLine(at: number, byX: number) {
  layOut();
  const line = screen.getAllByTestId('column-line')[at]!;
  fireEvent.pointerDown(line, { button: 0, pointerId: 1, clientX: 0, clientY: 50 });
  fireEvent.pointerMove(line, { pointerId: 1, clientX: byX, clientY: 50 });
  fireEvent.pointerUp(line, { pointerId: 1 });
}

beforeEach(() => {
  screenIs(1280);
  onAScreen(A_DESK);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setPhoneFocus(null);
  // `aTabElement` appends straight to `document.body`, outside anything RTL's
  // own cleanup unmounts - so it is not there to leak into the next case.
  document.querySelectorAll('[data-dashboard-tab-id]').forEach((tab) => tab.remove());
});

describe('Panels', () => {
  describe('a dashboard with nothing on it says the next step (issue 2239), the drawing of it being EmptyDashboard.test.tsx’s', () => {
    it('says it has no Panels and offers + Add a Panel', async () => {
      showBoard({ panels: [] });

      expect(await screen.findByText('This Dashboard has no Panels yet')).toBeVisible();
      expect(screen.getByRole('button', { name: '+ Add a Panel' })).toBeVisible();
    });
  });

  describe('a panel’s menu opens from its own header, the way a tab’s does', () => {
    it('opens on a right-click anywhere on the header, not only on a control', () => {
      showBoard();

      openMenu('Project Falcon');

      expect(screen.getByRole('menuitem', { name: 'Settings…' })).toBeVisible();
    });

    it.each([
      {
        situation: 'a panel of items',
        panel: aPanel('falcon', 'Project Falcon'),
        offers: ['Settings…'],
        never: ['Rename', 'Never propose', 'Sort…', 'Colour…'],
      },
      {
        situation: 'a filter',
        panel: aFilter('due', 'Due soon'),
        offers: ['Settings…', 'Filter…'],
        never: ['Rename', 'Sort…', 'Colour…'],
      },
    ])('offers Settings… in place of Rename and the toggles on $situation', async ({ panel, offers, never }) => {
      showBoard({ panels: [panel] });

      openMenu(panel.name);

      await screen.findByRole('menuitem', { name: 'Settings…' });
      for (const entry of offers) expect(screen.getByRole('menuitem', { name: entry })).toBeVisible();
      for (const entry of never) {
        expect(screen.queryByRole('menuitem', { name: entry })).toBeNull();
        expect(screen.queryByRole('menuitemcheckbox', { name: entry })).toBeNull();
      }
    });

    it('can be reached by keyboard, so the browser’s own menu key has something to open it from', () => {
      showBoard();

      expect(handleOf('Project Falcon')).toHaveAttribute('tabindex', '0');
    });

    it.each([{ key: 'Enter' }, { key: ' ' }])(
      'opens on $key too, since the browser’s own menu key does not exist on every keyboard',
      ({ key }) => {
        // Found in review: macOS has no key that fires the browser's own menu
        // key, and a panel's header - unlike a tab's `Link` - activates
        // nothing else on Enter, so without this a keyboard-only Mac user has
        // no way to reach a panel's menu at all.
        showBoard();

        fireEvent.keyDown(handleOf('Project Falcon'), { key });
        expect(screen.getByRole('menuitem', { name: 'Settings…' })).toBeVisible();
      },
    );

    it('leaves a plain click on the header as the drag it is, opening nothing', async () => {
      // `userEvent`, not bare `fireEvent.click`: a real mouse click carries
      // `detail` 1 or more, which is the one thing telling it apart from the
      // screen reader's own activation click `opensOnActivate` reads below -
      // `fireEvent.click` defaults `detail` to 0, indistinguishable from that.
      const { user } = showBoard();

      await user.click(handleOf('Project Falcon'));

      expect(screen.queryByRole('menuitem')).toBeNull();
    });

    it('opens on the click a screen reader’s own activation gesture sends, which a pointer never does', () => {
      // Found in review: `role="group"` is not a widget role, so VoiceOver's
      // VO+Space (or the double-tap it stands in for on iOS) is delivered as
      // a `click` with no pointer behind it rather than as the `keydown`
      // `opensOnKey` reads - the same `detail` 0 `opensOnPress` already reads
      // to tell a keyboard's Enter on a tab from a real press.
      showBoard();

      fireEvent.click(handleOf('Project Falcon'), { detail: 0 });

      expect(screen.getByRole('menuitem', { name: 'Settings…' })).toBeVisible();
    });

    it('leaves a touch on the header for Radix’s own long press, not the drag', () => {
      // Found in review: the header is both the drag handle and the menu's
      // trigger now, and picking the panel up moves pointer capture off the
      // header before Radix ever sees a release - so a drag started here on
      // every touch, mouse or not, would silently arm a menu that could never
      // close, and starve `SurfaceMenu`'s long press of the touch it needs to
      // open at all. `pointerType` is the whole of what tells the two apart,
      // the same guard `tabDrag.ts` carries for the same reason.
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const lifted = () => screen.getByRole('region', { name: 'To read' }).className;

      fireEvent.pointerDown(handleOf('To read'), {
        button: 0,
        pointerId: 1,
        pointerType: 'touch',
      });

      expect(lifted()).not.toContain('opacity-40');
      expect(seamsAreOpen()).toBe(false);
    });

    it('names the header for what it opens, since right-click and the menu key still land there rather than on the button', () => {
      // Found in review: a bare header nested in a section computes to
      // ARIA's `generic` role, which prohibits a name - `role="group"` is
      // what makes the label and the popup hint legal as well as present,
      // without pruning what is inside it the way `role="button"` would
      // have (a second finding on the first fix).
      showBoard();

      const header = handleOf('Project Falcon');
      expect(header).toHaveAttribute('role', 'group');
      expect(header).toHaveAttribute('aria-label', 'Actions for Project Falcon');
      expect(header).toHaveAttribute('aria-haspopup', 'menu');
    });

    it('keeps what is inside the header its own, named role rather than swallowing it', () => {
      // The header's role names the header; it must not also swallow the
      // heading and the count into itself the way `role="button"`'s
      // presentational children would have.
      showBoard({
        panels: [aPanel('falcon', 'What matters')],
      });

      expect(screen.getByRole('heading', { name: 'What matters' })).toBeVisible();
    });

  });

  describe('a panel also carries a visible button for the same menu, unlike a tab', () => {
    it('opens it on a click, with the same entries a right-click offers', async () => {
      const { user } = showBoard();

      await user.click(menuButtonOf('Project Falcon'));

      // `findByRole`, not `getByRole`: unlike `openMenu`'s synchronous
      // `fireEvent.contextMenu`, `user.click` runs across several
      // microtasks, so the portalled menu content is not guaranteed mounted
      // in the same tick the click resolves in (found in review).
      expect(await screen.findByRole('menuitem', { name: 'Settings…' })).toBeVisible();
    });

    it('names itself for what it opens, the same name the header carries', () => {
      showBoard();

      expect(menuButtonOf('Project Falcon')).toHaveAttribute('aria-haspopup', 'menu');
    });

    it('opens on Enter while it is the one focused, not the header underneath it', async () => {
      // Found in review: Enter bubbles from the button to the header's own
      // `opensOnKey`, which centres on `event.currentTarget` - the header,
      // once it is the one running - and its `preventDefault` swallows the
      // key before the browser can turn it into this button's own click.
      // Centring is what tells the two apart, so the header and the button
      // are given distinct rectangles and the real `contextmenu` this opens
      // with is read back off `document`, past both of `SurfaceMenu`'s own
      // fakes for the same event.
      const { user } = showBoard();
      const header = handleOf('Project Falcon');
      const button = menuButtonOf('Project Falcon');
      header.getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 400, height: 40 }) as DOMRect;
      button.getBoundingClientRect = () =>
        ({ x: 380, y: 10, width: 20, height: 20 }) as DOMRect;
      const openedAt: number[] = [];
      document.addEventListener('contextmenu', (event) => openedAt.push(event.clientX), {
        once: true,
      });
      button.focus();

      await user.keyboard('{Enter}');

      expect(openedAt).toEqual([390]);
    });

    it('leaves the header’s own drag alone, rather than being read as a press on it', () => {
      // The button sits inside the header, which is the drag handle -
      // `onPointerDown`'s own `closest('button, ...')` guard is what this
      // proves against a real element rather than only by reading the guard.
      // A bare `pointerDown` with no matching `pointerUp`, the same as
      // the touch guard just above: a full `user.click` cycle clears any
      // lift on its own `pointerup` regardless of whether the guard ran,
      // which would pass even with the guard deleted (found in review).
      showBoard();
      const lifted = () => screen.getByRole('region', { name: 'Project Falcon' }).className;

      fireEvent.pointerDown(menuButtonOf('Project Falcon'), {
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
      });

      expect(lifted()).not.toContain('opacity-40');
    });

  });

  describe('what a panel offers is in the panel’s own menu, and none of it needs a pointer', () => {
    it('opens the Panel settings form from Settings…, on the name it has', async () => {
      const { user } = showBoard();

      await openSettings(user, 'Project Falcon');

      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Project Falcon');
    });

    it('asks before deleting it, and says what it takes with it', async () => {
      const { user, mutate } = showBoard();

      await choose(user, 'To read', 'Delete');
      expect(
        screen.getByText('Delete To read? It goes from every layout of this dashboard.'),
      ).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Yes, delete To read' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('delete_panel');
      expect(asked.payload.panelId).toBe('reading');
    });

    describe('says which stages going or changing a Panel clears ("One flow per Item", issue 1993)', () => {
      const QUIZ_LIST = { id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] };
      const staged = { ...anItem('offsite', 'Offsite'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
      const quiz = { ...aPanel('quiz', 'Quiz'), stageListId: 'quiz-list' } as Panel;
      const filed = [{ itemId: 'offsite', panelId: 'quiz', position: 0 }] as Filing[];

      it('names the Item that loses its stage in the question before the Panel is deleted', async () => {
        const { user } = showBoard({ panels: [quiz], items: [staged], filings: filed, stageLists: [QUIZ_LIST] });

        await choose(user, 'Quiz', 'Delete');

        expect(screen.getByText('Delete Quiz? It goes from every layout of this dashboard. Offsite loses its stage Beslist.')).toBeVisible();
      });

      it('says nothing of stages where none is lost', async () => {
        const { user } = showBoard({ panels: [quiz], items: [{ ...staged, stageId: null, startedAt: null } as Item], filings: filed, stageLists: [QUIZ_LIST] });

        await choose(user, 'Quiz', 'Delete');

        expect(screen.getByText('Delete Quiz? It goes from every layout of this dashboard.')).toBeVisible();
      });

      it('asks when Save would switch the Stages off, keeps the form open on Cancel, and sends the stages on Continue', async () => {
        forgetStageQuestion();
        const { user, mutate } = showBoard({ panels: [quiz], items: [staged], filings: filed, stageLists: [QUIZ_LIST] });
        render(<StageLossQuestion />);
        const form = await openSettings(user, 'Quiz', 'Stages');
        await user.click(within(form).getByRole('radio', { name: 'None — one In progress column' }));

        await user.click(within(form).getByRole('button', { name: 'Save' }));
        const question = await screen.findByRole('alertdialog');
        expect(within(question).getByText('Saving these Stages clears the stage Beslist of Offsite on Quiz.')).toBeVisible();
        await user.click(within(question).getByRole('button', { name: 'Cancel' }));
        expect(mutate).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: 'Panel settings' })).toBeVisible();

        await user.click(within(form).getByRole('button', { name: 'Save' }));
        await user.click(await screen.findByRole('button', { name: 'Continue' }));
        expect(mutate.mock.calls.map(([asked]) => asked.name)).toEqual(['set_panel_stages']);
      });
    });

    describe('Save asks to take Items off the Panels of another list ("One flow per Item", issue 1994)', () => {
      const lists = [
        { id: 'tasks-list', stages: [{ id: 'doing', name: 'Doing', deleted: false }], endings: [] },
        { id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }], endings: [] },
        { id: 'psy-list', stages: [{ id: 'intake', name: 'Intake', deleted: false }], endings: [] },
      ];
      const tasks = { ...aPanel('tasks', 'Tasks'), stageListId: 'tasks-list' } as Panel;
      const quiz = { ...aPanel('quiz', 'Quiz'), stageListId: 'quiz-list' } as Panel;
      const psy = { ...aPanel('psy', 'Psycholoog'), stageListId: 'psy-list' } as Panel;
      const names = ['Offsite', 'Plan', 'Quiz night', 'Intake'].map((title, at) => anItem(`i${at}`, title));
      const filings = names.flatMap((item, at) => [
        { itemId: item.id, panelId: 'tasks', position: at },
        { itemId: item.id, panelId: 'psy', position: at },
      ]) as Filing[];

      it('names the count and the other Panel, keeps the form open on Cancel, and sends the stages naming the filings on Continue', async () => {
        forgetStageQuestion();
        const { user, mutate } = showBoard({ panels: [tasks], panelsInWorkspace: [tasks, quiz, psy], items: names, filings, stageLists: lists });
        render(<StageLossQuestion />);
        const form = await openSettings(user, 'Tasks', 'Stages');
        await user.click(within(form).getByRole('radio', { name: 'Same as' }));
        await user.selectOptions(within(form).getByLabelText('Same stages as'), 'quiz');

        await user.click(within(form).getByRole('button', { name: 'Save' }));
        const question = await screen.findByRole('alertdialog');
        expect(within(question).getByText("4 Items here also follow Psycholoog's stages. Take them off Psycholoog?")).toBeVisible();
        await user.click(within(question).getByRole('button', { name: 'Cancel' }));
        expect(mutate).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: 'Panel settings' })).toBeVisible();

        await user.click(within(form).getByRole('button', { name: 'Save' }));
        await user.click(await screen.findByRole('button', { name: 'Continue' }));
        const [sent] = mutate.mock.calls.map(([asked]) => asked);
        expect(sent.name).toBe('set_panel_stages');
        expect(sent.payload.takesOff).toEqual(names.map((item) => ({ itemId: item.id, panelId: 'psy' })));
      });

      it('asks nothing where the new list is the one the other Panel follows', async () => {
        forgetStageQuestion();
        const { user, mutate } = showBoard({ panels: [tasks], panelsInWorkspace: [tasks, quiz, psy], items: names, filings, stageLists: lists });
        const form = await openSettings(user, 'Tasks', 'Stages');
        await user.click(within(form).getByRole('radio', { name: 'Same as' }));
        await user.selectOptions(within(form).getByLabelText('Same stages as'), 'psy');

        await user.click(within(form).getByRole('button', { name: 'Save' }));

        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(mutate.mock.calls.map(([asked]) => asked.payload.takesOff)).toEqual([undefined]);
      });
    });

    it('names the board when the panel going is a whiteboard', async () => {
      const { user } = showBoard({ panels: [aWhiteboard('plan', 'Plan')] });

      await choose(user, 'Plan', 'Delete');

      expect(
        screen.getByText('Delete Plan? Its cards, boxes and lines go too, and it goes from every layout of this dashboard.'),
      ).toBeVisible();
    });

    it('names a live Filter that looks at it, and that it would then show nothing', async () => {
      const project = aPanel('reading', 'To read');
      const due = aFilter('due', 'Due soon', [{ field: 'panel', values: ['reading'] }]);
      const { user } = showBoard({
        panels: [project],
        panelsInWorkspace: [project, due],
      });

      await choose(user, 'To read', 'Delete');

      expect(
        screen.getByText(
          'Delete To read? It goes from every layout of this dashboard. Due soon uses it as a Panel condition. Due soon will then show nothing.',
        ),
      ).toBeVisible();
    });

    it('names two live Filters that look at it, saying only the one left with nothing would show nothing', async () => {
      const project = aPanel('reading', 'To read');
      const other = aPanel('other', 'Somewhere else');
      const emptied = aFilter('due', 'Due soon', [{ field: 'panel', values: ['reading'] }]);
      const keptGoing = aFilter('over', 'Overdue', [
        { field: 'panel', values: ['reading', 'other'] },
      ]);
      const { user } = showBoard({
        panels: [project],
        panelsInWorkspace: [project, other, emptied, keptGoing],
      });

      await choose(user, 'To read', 'Delete');

      expect(
        screen.getByText(
          'Delete To read? It goes from every layout of this dashboard. Due soon and Overdue use it as a Panel condition. Due soon will then show nothing.',
        ),
      ).toBeVisible();
    });

    it.each([
      { situation: 'cancelled', answer: 'Cancel' },
      { situation: 'dismissed with Escape', answer: null },
    ])('sends nothing when the question is $situation', async ({ answer }) => {
      const { user, mutate } = showBoard();

      await choose(user, 'To read', 'Delete');
      if (answer) await user.click(screen.getByRole('button', { name: answer }));
      else await user.keyboard('{Escape}');

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.getByRole('region', { name: 'To read' })).toBeVisible();
    });

    it.each(['Wider', 'Narrower', 'Taller', 'Shorter'])(
      'offers no %s, resizing being the corner grip’s alone',
      (gone) => {
        // Four step-at-a-time entries in a menu read on every panel, beside a
        // gesture that does the whole thing at once.
        showBoard();

        openMenu('Project Falcon');

        expect(screen.queryByRole('menuitem', { name: new RegExp(`^${gone}`) })).toBeNull();
        // And the count, so they cannot come back under other words: select
        // all, settings, show as board, show as board by due date, group by
        // date, group by category, move to another dashboard, delete.
        expect(screen.getAllByRole('menuitem')).toHaveLength(8);
      },
    );
  });

  describe('a panel moves to another dashboard from its own menu', () => {
    it('says why it cannot be chosen on a workspace with no other dashboard', async () => {
      showBoard({ dashboards: [DASHBOARD] });

      openMenu('Project Falcon');

      expect(
        screen.getByRole('menuitem', {
          name: 'Move to another dashboard: This workspace has no other dashboard',
        }),
      ).toHaveAttribute('aria-disabled', 'true');
    });

    it('does nothing when chosen while unavailable', async () => {
      const { user, mutate } = showBoard({ dashboards: [DASHBOARD] });

      openMenu('Project Falcon');
      await user.click(
        await screen.findByRole('menuitem', {
          name: 'Move to another dashboard: This workspace has no other dashboard',
        }),
      );

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens a picker listing the workspace’s other dashboards, in tab order', async () => {
      const { user } = showBoard({ dashboards: [DASHBOARD, RESEARCH, PERSONAL] });

      await choose(user, 'Project Falcon', 'Move to another dashboard');

      // Found rather than got: the picker is fetched once it is chosen.
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('button', { name: 'Research' })).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Personal' })).toBeVisible();
      // The dashboard the panel is already on is never offered as somewhere
      // to move it to.
      expect(within(dialog).queryByRole('button', { name: 'Today' })).toBeNull();
    });

    it('sends the move, naming the panel and the dashboard picked', async () => {
      const { user, mutate } = showBoard({ dashboards: [DASHBOARD, RESEARCH] });

      await choose(user, 'Project Falcon', 'Move to another dashboard');
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Research' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('move_panel_to_dashboard');
      expect(asked.payload.panelId).toBe('falcon');
      expect(asked.payload.dashboardId).toBe('research');
    });

    it('sends nothing when the picker is cancelled', async () => {
      const { user, mutate } = showBoard({ dashboards: [DASHBOARD, RESEARCH] });

      await choose(user, 'Project Falcon', 'Move to another dashboard');
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  describe('changing the arrangement changes the layout you are on, and asks nothing', () => {
    it('draws the dashboard from its one layout, with no list of screen sizes to read', () => {
      // Another dashboard's layout beside it, as the workspace's snapshot
      // carries every dashboard's.
      showBoard({
        layouts: [
          { ...aLayout('elsewhere', ['falcon', 'reading']), dashboardId: 'research' },
          {
            ...aLayout('mine', []),
            rows: [
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
              { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
            ],
          },
        ],
      });

      expect(drawnLines()).toEqual([['reading'], ['falcon']]);
    });

    it('changes the layout on screen, asking nothing', async () => {
      const layouts = [aLayout('mine', ['falcon', 'reading'])];
      const { mutate } = showBoard({ layouts });

      dragTo('To read', slotBefore('falcon'));

      expect(screen.queryByRole('alertdialog')).toBeNull();
      const [asked] = mutate.mock.calls[0]!;
      expect(asked.payload.layoutId).toBe('mine');
      expect(sentOrder(mutate)).toEqual(['reading', 'falcon']);
    });

    it('makes the first arrangement of a dashboard nobody has arranged without naming a screen size or a width', async () => {
      // There is nothing to change and nothing worth interrupting a drag to
      // ask: the first move makes the dashboard's one layout (`save_layout`).
      screenIs(1280);
      const { mutate } = showBoard();

      dragTo('To read', slotBefore('falcon'));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('save_layout');
      expect(asked.payload).not.toHaveProperty('screenSizeId');
      expect(asked.payload).not.toHaveProperty('screenWidth');
    });

    it('sends nothing when the gesture leaves the arrangement where it already was', async () => {
      // Dropped back where it already is - on its own slot. A gesture
      // happened, and what it asks for is what the layout already holds;
      // sending it would make every abandoned drag a write.
      const { mutate } = showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });

      dragTo('Project Falcon', slotBefore('falcon'));

      expect(mutate).not.toHaveBeenCalled();
    });

    it('puts a panel on a line of its own when it is let go in the gap', async () => {
      // The seam between two rows is the gesture that makes a row, and it is
      // the one thing the wrapping grid had no way to express.
      const { mutate } = showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });

      dragTo('To read', gapAbove(0));

      expect(sentRows(mutate)).toEqual([['reading'], ['falcon']]);
    });

    it('draws a row at the height it was given, and one with none at the floor', async () => {
      // The conversion from the arrangement that came before this hands every
      // row the height its panels were drawn at (changes.ts, `0013-panel-rows`)
      // so that nothing changes size on the day it lands - which only holds if
      // the height is read back out. A row nobody has ever sized has none, and
      // is as tall as what is on it, never below the floor.
      showBoard({
        layouts: [
          {
            ...aLayout('laptop', ['falcon']),
            rows: [
              { height: 248, cells: [{ panelId: 'falcon', span: 12 }] },
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
            ],
          },
        ],
      });

      const rows = screen
        .getAllByRole('region')
        .map((panel) => (panel.closest('[data-panel-row]') as HTMLElement).style);

      expect(rows[0]!.height).toBe('248px');
      expect(rows[1]!.height).toBe('');
      expect(rows[1]!.minHeight).toBe(`${MIN_ROW_HEIGHT}px`);
    });

    it('closes the gaps again when a panel is picked up and let go nowhere', async () => {
      // The seams open to be aimed at, so they have to close when there is no
      // longer anything to aim.
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      expect(seamsAreOpen()).toBe(true);

      fireEvent.pointerUp(handle, { pointerId: 1 });

      expect(seamsAreOpen()).toBe(false);
    });

    it('draws the panels moved while the drag is on, and sends nothing until it ends', async () => {
      // The whole of this gesture: what is under the hand is the arrangement
      // the drop will keep. Before this the board drew nothing at all while a
      // panel was in the air - not the panel that had been picked up, not the
      // side it would land on - so the only way to find out what a drag meant
      // was to finish it.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });

      dragTo('To read', gapAbove(0), false);

      expect(drawnLines()).toEqual([['reading'], ['falcon']]);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('marks the panel that is in the air, and unmarks it once it lands', async () => {
      // A gesture with no sign that it has begun is one you find out about
      // afterwards: the panel picked up used to be drawn exactly as it was.
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const lifted = () => screen.getByRole('region', { name: 'To read' }).className;
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      expect(lifted()).toContain('opacity-40');

      fireEvent.pointerUp(handle, { pointerId: 1 });

      expect(lifted()).not.toContain('opacity-40');
    });

    it('puts the panels back and sends nothing when the browser takes the gesture', async () => {
      // A touch that became a scroll, or the window losing focus. The panels
      // have already moved on screen by then, so leaving them there would be
      // a change nobody asked for and nobody sent.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
      fireEvent.pointerMove(handle, { pointerId: 1, ...{ clientX: 300, clientY: -11 } });
      expect(drawnLines()).toEqual([['reading'], ['falcon']]);

      fireEvent.pointerCancel(handle, { pointerId: 1 });

      // Back on the one row the layout stores, which is where they started.
      expect(drawnLines()).toEqual([['falcon', 'reading']]);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('keeps following the pointer after the panels have moved once', async () => {
      // Found in the browser, and invisible to a case that only moves once. A
      // panel that joins another row is drawn under a different parent, so
      // React remounts it - and the drag was holding the pointer on the header
      // it started on, which goes with the node. It answered the first move and
      // then went deaf, so the board sat showing an arrangement the pointer had
      // long since left. The board holds the pointer now, and it outlives every
      // rearrangement.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
      // Onto its own line above everything, which moves it between rows.
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300, clientY: -11 });
      expect(drawnLines()).toEqual([['reading'], ['falcon']]);

      // And on, back onto the row it left but ahead of the panel there - which
      // is a different arrangement from the one it started in, so a drag that
      // had gone deaf would send nothing at all.
      layOut();
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: 172 });
      fireEvent.pointerUp(handle, { pointerId: 1 });

      expect(sentRows(mutate)).toEqual([['reading', 'falcon']]);
    });

    it('puts the panels back and sends nothing when the drag is abandoned with Escape', async () => {
      // Escape abandons the innermost thing that is open everywhere else in the
      // app, and a drag in progress had nothing to abandon: the only way out
      // was to drop the panel somewhere and move it back.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300, clientY: -11 });
      expect(drawnLines()).toEqual([['reading'], ['falcon']]);

      fireEvent.keyDown(window, { key: 'Escape' });

      expect(drawnLines()).toEqual([['falcon', 'reading']]);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('ends the drag when the panel is let go away from the board', async () => {
      // The pointer is captured, so a release reaches the board wherever it
      // lands - unless the browser refused the capture, which it is allowed to
      // do. The board would then sit lifted around a drag that was over.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300, clientY: -11 });

      fireEvent.pointerUp(window, { pointerId: 1 });

      expect(seamsAreOpen()).toBe(false);
      expect(sentRows(mutate)).toEqual([['reading'], ['falcon']]);
    });

    it('holds the arrangement while the pointer sits on the panel it just moved', async () => {
      // Found in review. The rows a drag measures are the rows as drawn, and
      // what is drawn already has the panel moved - so an ordinary position,
      // anywhere on the half of the row it has just joined, resolves to
      // beside itself. `movedBeside` refuses that by handing back the
      // arrangement at pick-up, which threw the preview away and flung the
      // panel home; a drop landing on one of those frames sent nothing at
      // all, having visibly moved the panel.
      const { mutate } = showBoard({
        layouts: [
          {
            ...aLayout('laptop', ['falcon']),
            rows: [
              { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
            ],
          },
        ],
      });
      const handle = handleOf('To read');

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
      // Onto the right-hand half of the row above, which joins it.
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500, clientY: 50 });
      expect(drawnLines()).toEqual([['falcon', 'reading']]);

      // The same spot again, which is now inside the panel own slot. Fired at
      // the board rather than the header: the header went with the row the
      // panel left, and a captured pointer delivers to the board anyway.
      layOut();
      fireEvent.pointerMove(boardEl(), { pointerId: 1, clientX: 500, clientY: 50 });

      expect(drawnLines()).toEqual([['falcon', 'reading']]);

      // On the window, which is where a captured pointer delivers a release -
      // and the only node still in the tree, the header having been redrawn
      // on another row.
      fireEvent.pointerUp(window, { pointerId: 1 });
      expect(sentRows(mutate)).toEqual([['falcon', 'reading']]);
    });

    it('starts the drag even where the browser refuses the pointer', async () => {
      // Capture keeps the moves coming once the pointer has left the board, and
      // the browser is free to refuse it for a pointer it does not consider
      // active. Taken before the drag was recorded, that refusal threw and the
      // line that begins the drag never ran - so the gesture silently did
      // nothing at all. It is worth having and it is not worth the gesture.
      const refused = vi
        .spyOn(Element.prototype, 'setPointerCapture')
        .mockImplementation(() => {
          throw new DOMException('no such pointer', 'NotFoundError');
        });
      try {
        const { mutate } = showBoard({
          layouts: [aLayout('laptop', ['falcon', 'reading'])],
        });
        const handle = handleOf('To read');

        fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
        expect(seamsAreOpen()).toBe(true);

        layOut();
        fireEvent.pointerMove(boardEl(), { pointerId: 1, clientX: 300, clientY: -11 });
        fireEvent.pointerUp(window, { pointerId: 1 });

        expect(sentRows(mutate)).toEqual([['reading'], ['falcon']]);
      } finally {
        refused.mockRestore();
      }
    });

    it('sends nothing for a drag that ends where it started', async () => {
      // Every wander that comes home is one of these, and sending it would
      // make a change out of a gesture that changed nothing.
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });

      dragTo('To read', slotBefore('reading'));

      expect(mutate).not.toHaveBeenCalled();
    });
  });

  describe('dropping a dragged panel on another dashboard’s tab moves it there', () => {
    /** Off the board entirely - where a dashboard's own tab strip actually sits. */
    const onTheTab = { x: 40, y: -400 };

    it('sends the same move the picker would, rather than an arrangement', async () => {
      const { mutate } = showBoard({
        dashboards: [DASHBOARD, RESEARCH],
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      aTabElement('research', { left: 0, right: 80, top: -420, bottom: -380 });

      dragTo('Project Falcon', onTheTab);

      expect(mutate).toHaveBeenCalledTimes(1);
      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('move_panel_to_dashboard');
      expect(asked.payload.panelId).toBe('falcon');
      expect(asked.payload.dashboardId).toBe('research');
    });

    it('changes nothing when dropped on the tab of the dashboard already open', async () => {
      // Mirrors "a drag that ends where it started" (above): the drop is read
      // as no target at all, since it is the dashboard already open - so what
      // is left is a drag ending exactly where it started, on the board it
      // never left.
      const { mutate } = showBoard({
        dashboards: [DASHBOARD, RESEARCH],
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });
      const point = slotBefore('falcon');
      aTabElement('today', {
        left: point.x - 5,
        right: point.x + 5,
        top: point.y - 5,
        bottom: point.y + 5,
      });

      dragTo('Project Falcon', point);

      expect(mutate).not.toHaveBeenCalled();
    });
  });

  describe('the line under a row sets how tall it is, and the line between two panels how much each takes', () => {
    /** One panel, so the board has the one row these are about. */
    const oneRow = { panels: [aPanel('falcon', 'Project Falcon')] };

    it('keeps the height the line was dragged to, and sends nothing until the hand stops', () => {
      // The whole gesture: what is under the hand is the size letting go will
      // keep. Sending as the pointer moved would be a change per pixel.
      const { mutate } = showBoard({
        ...oneRow,
        layouts: [aLayout('laptop', ['falcon'])],
      });

      dragRowLine(0, 200, false);
      expect(drawnHeights()).toEqual(['300px']);
      expect(mutate).not.toHaveBeenCalled();

      letGoOfRowLine();
      expect(sentHeights(mutate)).toEqual([300]);
    });

    it('gives one panel what the other gives up, and leaves the row adding up to a whole', () => {
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });

      dragColumnLine(0, ONE_COLUMN);

      expect(sentSpans(mutate)).toEqual([[7, 5]]);
    });

    it('puts a row back to being as tall as what is in it when the line is double-clicked', () => {
      // The only way back: a drag always leaves a number behind, and the height
      // a row has without one is not a number anything could drag to.
      const { mutate } = showBoard({
        ...oneRow,
        layouts: [
          {
            ...aLayout('laptop', ['falcon']),
            rows: [{ height: 400, cells: [{ panelId: 'falcon', span: 12 }] }],
          },
        ],
      });

      fireEvent.doubleClick(screen.getAllByTestId('row-line')[0]!);

      expect(sentHeights(mutate)).toEqual([null]);
    });

    it.each([
      { situation: 'a row already the height it is being dragged to', act: () => dragRowLine(0, 0) },
      { situation: 'a line moved less than a whole column', act: () => dragColumnLine(0, 4) },
    ])('sends nothing for $situation', ({ act }) => {
      const { mutate } = showBoard({
        layouts: [aLayout('laptop', ['falcon', 'reading'])],
      });

      act();

      expect(mutate).not.toHaveBeenCalled();
    });

    it('takes no hold of a line pressed with anything but the primary button', () => {
      // A right-click opens a menu over the line, so no release ever reaches
      // the handler - and a gesture begun by it would go on sizing the row
      // under every mouse move until some later click ended it.
      const { mutate } = showBoard({
        ...oneRow,
        layouts: [aLayout('laptop', ['falcon'])],
      });

      layOut();
      const line = screen.getAllByTestId('row-line')[0]!;
      fireEvent.pointerDown(line, { button: 2, pointerId: 1, clientX: 300, clientY: 0 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 300, clientY: 200 });

      expect(drawnHeights()).toEqual(['']);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('sizes the row the line belongs to and leaves every other row alone', () => {
      const { mutate } = showBoard({
        layouts: [
          {
            ...aLayout('laptop', ['falcon']),
            rows: [
              { height: 240, cells: [{ panelId: 'falcon', span: 12 }] },
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
            ],
          },
        ],
      });

      // The second of the two lines, which is the one under the second row.
      dragRowLine(1, 200);

      expect(sentHeights(mutate)).toEqual([240, 300]);
      expect(sentRows(mutate)).toEqual([['falcon'], ['reading']]);
    });
  });

  describe('a size the hand did not finish setting is not kept', () => {
    it.each([
      {
        situation: 'the gesture is abandoned with Escape',
        end: () => fireEvent.keyDown(window, { key: 'Escape' }),
      },
      {
        situation: 'the browser takes the gesture back',
        end: () => fireEvent.pointerCancel(window, { pointerId: 1 }),
      },
    ])('puts the row back and sends nothing when $situation', ({ end }) => {
      const { mutate } = showBoard({
        panels: [aPanel('falcon', 'Project Falcon')],
        layouts: [aLayout('laptop', ['falcon'])],
      });

      dragRowLine(0, 200, false);
      expect(drawnHeights()).toEqual(['300px']);

      end();

      expect(drawnHeights()).toEqual(['']);
      expect(mutate).not.toHaveBeenCalled();
    });
  });

  describe('while a panel is in the air the lines between the rows are the drag’s', () => {
    it('takes the lines away for the length of a drag and gives them back when it lands', () => {
      // The seam a panel is dropped into and the line that sizes a row are the
      // same four pixels, so only one of them can mean anything at a time.
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const handle = handleOf('To read');
      expect(screen.queryAllByTestId('row-line')).not.toHaveLength(0);

      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse' });
      expect(screen.queryAllByTestId('row-line')).toHaveLength(0);
      expect(screen.queryAllByTestId('column-line')).toHaveLength(0);

      fireEvent.pointerUp(handle, { pointerId: 1 });

      expect(screen.queryAllByTestId('row-line')).not.toHaveLength(0);
    });

    // One line per row and none above the first, so every row has exactly the
    // one under it to pull and a dashboard with nothing on it has none at all.
    it.each([
      { situation: 'no panels on it at all', panels: [] as Panel[], lines: 0 },
      { situation: 'one row', panels: [aPanel('falcon', 'Project Falcon')], lines: 1 },
      {
        situation: 'two rows',
        panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')],
        lines: 2,
      },
    ])('gives a dashboard with $situation $lines of them', ({ panels, lines }) => {
      showBoard({ panels, layouts: [aLayout('laptop', ['falcon'])] });

      expect(screen.queryAllByTestId('row-line')).toHaveLength(lines);
    });
  });

  /** "Phone shell: Panel cards that open a Panel full screen" (issue 2329). */
  describe('a phone is drawn as a card for each Panel and offers nothing to rearrange with', () => {
    const rowsDrawn = () => document.querySelectorAll('[data-panel-row]').length;
    const cardNames = () => [...document.querySelectorAll('[data-phone-panel]')].map((card) => card.getAttribute('data-phone-panel'));
    afterEach(() => act(() => setPhoneFocus(null)));

    it('draws a card for each Panel in the order the layout is read on a wider screen, and no Panel', () => {
      screenIs(375);
      showBoard({ layouts: [aLayout('laptop', ['reading', 'falcon'])] });

      expect(cardNames()).toEqual(['To read', 'Project Falcon']);
      expect(screen.queryAllByRole('region')).toHaveLength(0);
      expect(rowsDrawn()).toBe(0);
    });

    it('takes away every line and the grab that rearranging is done with', () => {
      screenIs(375);
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });

      expect(screen.queryAllByTestId('row-line')).toHaveLength(0);
      expect(screen.queryAllByTestId('column-line')).toHaveLength(0);
      expect(screen.queryAllByTestId('row-seam')).toHaveLength(0);
    });

    it('keeps nothing of a drag the window was shrunk to a phone in the middle of', () => {
      const { mutate } = showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const point = slotBefore('falcon');
      dragTo('To read', point, false);

      act(() => {
        screenIs(375);
        window.dispatchEvent(new Event('resize'));
      });
      fireEvent.pointerUp(document.body, { pointerId: 1, clientX: point.x, clientY: point.y });

      expect(mutate).not.toHaveBeenCalled();
    });

    it('switches between the layout and the cards as the window crosses the line, without a reload', () => {
      screenIs(1280);
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      expect(rowsDrawn()).toBe(1);
      expect(screen.queryAllByTestId('column-line')).toHaveLength(1);

      act(() => {
        screenIs(767);
        window.dispatchEvent(new Event('resize'));
      });
      expect(cardNames()).toEqual(['Project Falcon', 'To read']);
      expect(rowsDrawn()).toBe(0);

      act(() => {
        screenIs(768);
        window.dispatchEvent(new Event('resize'));
      });
      // The arrangement is back: at 768 two Panels each have 384px side by
      // side, so the row holds both with its divider.
      expect(cardNames()).toEqual([]);
      expect(rowsDrawn()).toBe(1);
      expect(screen.queryAllByTestId('column-line')).toHaveLength(1);
    });

    it('draws a Section as a heading among the cards, and the cards end with Add a Panel', () => {
      screenIs(375);
      showBoard({
        layouts: [
          {
            ...aLayout('mine', []),
            rows: [
              { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
              { height: null, title: 'This week', cells: [] },
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
            ],
          },
        ],
      });

      const list = document.querySelector('[data-phone-list]')!;
      expect([...list.children].map((one) => one.getAttribute('data-phone-panel') ?? one.textContent)).toEqual([
        '2 Panels · 0 items',
        'Project Falcon',
        'This week',
        'To read',
        '+ Add a Panel',
      ]);
      expect(within(list as HTMLElement).getByRole('heading', { name: 'This week' })).toBeVisible();
    });

    it('opens the Panel alone from its card, steps to the next and the previous in the layout’s order, and goes back to the cards', async () => {
      screenIs(375);
      const { user } = showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading', 'later'])], panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read'), aPanel('later', 'Later on')] });

      await user.click(document.querySelector<HTMLElement>('[data-phone-panel="To read"]')!);
      expect(panelOrderOnScreen()).toEqual(['To read']);
      expect(screen.getByRole('button', { name: /Project Falcon/ })).toBeVisible();

      await user.click(screen.getByRole('button', { name: /Later on/ }));
      expect(panelOrderOnScreen()).toEqual(['Later on']);
      // The last Panel has no next.
      expect(screen.queryByRole('button', { name: /›$/ })).toBeNull();

      await user.click(screen.getByRole('button', { name: /To read/ }));
      expect(panelOrderOnScreen()).toEqual(['To read']);

      await user.click(screen.getByRole('button', { name: /Today/ }));
      expect(cardNames()).toEqual(['Project Falcon', 'To read', 'Later on']);
    });

    it('draws a Panel the Dashboard filter hides as a card reading 0, and opens it empty', async () => {
      screenIs(375);
      const BART = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      writeDashboardFilter(localStorage, 'today', { ...NO_DASHBOARD_FILTER, text: 'bart' });
      const { user } = showBoard({
        panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')],
        items: [BART],
        filings: [{ panelId: 'falcon', itemId: BART.id, position: 0 }],
      });

      const hidden = document.querySelector<HTMLElement>('[data-phone-panel="To read"]')!;
      expect(hidden).toHaveTextContent(/^To read0/);
      expect(document.querySelector('[data-phone-panel="Project Falcon"]')).toHaveTextContent('1');
      expect(document.querySelector('[data-phone-list]')).toHaveTextContent('2 Panels · 1 item');

      await user.click(hidden);
      expect(panelOrderOnScreen()).toEqual(['To read']);
    });
  });

});

/**
 * The panels as they are drawn, in order - which is the arrangement on screen.
 *
 * `hidden: true` because a question is a modal dialog: Radix marks the rest of
 * the page `aria-hidden` while one is open, and the whole point of two of the
 * cases here is what the page behind the question looks like.
 */
function panelOrderOnScreen(): string[] {
  return screen
    .getAllByRole('region', { hidden: true })
    .map((region) => region.getAttribute('aria-label') ?? '')
    .filter(Boolean);
}

describe('Panels', () => {
  /** "Keep a Panel out of proposals with Never propose" (issue 848). */
  describe('a panel of items adds an Item through Capture, from a + on its header', () => {
    it('opens Capture holding the Panel from the + on its header', async () => {
      const opensCapture = vi.fn();
      const { user } = showBoard({ opensCapture });

      await user.click(
        within(screen.getByRole('region', { name: 'Project Falcon' })).getByRole('button', {
          name: 'Add an item to Project Falcon',
        }),
      );

      expect(opensCapture).toHaveBeenCalledWith({ panelId: 'falcon', name: 'Project Falcon', workspaceId: 'ws-work', dashboardId: 'today' });
    });

    it('opens Capture holding the Panel from Add an item… in its menu', async () => {
      const opensCapture = vi.fn();
      const { user } = showBoard({ opensCapture });

      await choose(user, 'To read', 'Add an item…');

      expect(opensCapture).toHaveBeenCalledWith({ panelId: 'reading', name: 'To read', workspaceId: 'ws-work', dashboardId: 'today' });
    });

    it.each([
      {
        situation: 'a filter',
        panel: {
          ...aPanel('due', 'What matters'),
          kind: 'filter' as const,
          filter: { sets: [], groupBy: 'none' as const },
        },
      },
    ])('offers neither the + nor the menu entry on $situation', async ({ panel }) => {
      showBoard({ panels: [panel], opensCapture: vi.fn() });

      expect(screen.queryByRole('button', { name: /Add an item to/ })).toBeNull();
      openMenu('What matters');
      expect(await screen.findByRole('menuitem', { name: 'Settings…' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Add an item…' })).toBeNull();
    });

    it('has no + Add an item row on any panel', () => {
      showBoard({ opensCapture: vi.fn() });

      expect(screen.queryByRole('button', { name: '+ Add an item' })).toBeNull();
      expect(screen.queryByText('+ Add an item')).toBeNull();
    });
  });

  describe('Inbox suggestions are offered on a panel of items, ticked unless Never propose is set', () => {
    it.each([
      { situation: 'a panel not set to Never propose', neverPropose: false, ticked: true },
      { situation: 'a panel set to Never propose', neverPropose: true, ticked: false },
    ])('opens on $situation with the suggestion ticked as it is', async ({ neverPropose, ticked }) => {
      const { user } = showBoard({
        panels: [{ ...aPanel('falcon', 'Project Falcon'), neverPropose }],
      });

      await openSettings(user, 'Project Falcon', 'Inbox');

      const box = screen.getByRole('checkbox', {
        name: 'Suggest Project Falcon for new items in the Inbox',
      });
      if (ticked) expect(box).toBeChecked();
      else expect(box).not.toBeChecked();
    });

    it.each([
      { situation: 'setting it', neverPropose: false, sends: true },
      { situation: 'clearing it', neverPropose: true, sends: false },
    ])('$situation sends the inverse of the tick, and nothing else', async ({ neverPropose, sends }) => {
      const { mutate, user } = showBoard({
        panels: [{ ...aPanel('falcon', 'Project Falcon'), neverPropose }],
      });

      await openSettings(user, 'Project Falcon', 'Inbox');
      await user.click(
        screen.getByRole('checkbox', { name: 'Suggest Project Falcon for new items in the Inbox' }),
      );
      await user.click(screen.getByRole('button', { name: 'Save' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_panel_settings');
      expect(asked.payload).toEqual(expect.objectContaining({ panelId: 'falcon', neverPropose: sends }));
      expect(asked.payload).not.toHaveProperty('name');
    });

    it.each([
      { situation: 'a filter', panel: aFilter('due', 'What matters') },
    ])('is not offered on $situation', async ({ panel }) => {
      const { user } = showBoard({ panels: [panel] });

      await openSettings(user, 'What matters');

      expect(screen.queryByRole('checkbox', { name: /Suggest/ })).toBeNull();
    });
  });

  describe('the Notes tab says where New section goes in the description of an Item on a panel ("Description notebook: today\u2019s notes need a heading typed by hand", issue 1959)', () => {
    it('opens on At the bottom for a Panel never set, and on At the top for one set to top', async () => {
      const never = showBoard();
      const bottom = await openSettings(never.user, 'Project Falcon', 'Notes');
      expect(within(bottom).getByRole('radio', { name: 'At the bottom' })).toBeChecked();
      never.unmount();

      const { user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), newSectionsAt: 'top' as const }] });
      const top = await openSettings(user, 'Project Falcon', 'Notes');

      expect(within(top).getByRole('radio', { name: 'At the top' })).toBeChecked();
    });

    it('sends top when it is chosen, and only that', async () => {
      const { mutate, user } = showBoard();
      const form = await openSettings(user, 'Project Falcon', 'Notes');

      await user.click(within(form).getByRole('radio', { name: 'At the top' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_panel_settings');
      expect(asked.payload).toEqual(expect.objectContaining({ panelId: 'falcon', newSectionsAt: 'top' }));
      expect(asked.payload).not.toHaveProperty('name');
    });

    it('sends null when a Panel set to top is set back to the bottom', async () => {
      const { mutate, user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), newSectionsAt: 'top' as const }] });
      const form = await openSettings(user, 'Project Falcon', 'Notes');

      await user.click(within(form).getByRole('radio', { name: 'At the bottom' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate.mock.calls[0]![0].payload).toEqual(expect.objectContaining({ newSectionsAt: null }));
    });

    it('is not offered on a filter, which holds no Item to add notes to', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'What matters')] });

      await openSettings(user, 'What matters');

      expect(screen.queryByRole('tab', { name: 'Notes' })).toBeNull();
    });
  });

  describe('the How it looks section groups the items by date or by category, or not at all ("Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
    it('opens on the grouping the Panel has, and sends the one chosen, and only that', async () => {
      const { mutate, user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), sort: [{ field: 'title', direction: 'asc' as const }], groupedBy: 'category' as const }] });
      const form = await openSettings(user, 'Project Falcon');
      expect(within(form).getByRole('radio', { name: 'By category' })).toBeChecked();

      await user.click(within(form).getByRole('radio', { name: 'By date' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_panel_settings');
      expect(asked.payload).toEqual(expect.objectContaining({ panelId: 'falcon', groupedBy: 'date' }));
      expect(asked.payload).not.toHaveProperty('name');
    });

    it('greys By category under Manual, which has no order to put the headings in, while By date is offered', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');

      expect(within(form).getByRole('radio', { name: 'By category' })).toBeDisabled();
      expect(within(form).getByRole('radio', { name: 'By date' })).toBeEnabled();
      expect(within(form).getByRole('radio', { name: 'Not grouped' })).toBeChecked();
    });

    it('is not offered on a Filter, which draws no headings, nor on a board by due date', async () => {
      const filter = showBoard({ panels: [aFilter('due', 'What matters')] });
      const form = await openSettings(filter.user, 'What matters');
      expect(within(form).queryByRole('radio', { name: 'By date' })).toBeNull();
      filter.unmount();

      const { user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), view: 'due' as const }] });
      const dueForm = await openSettings(user, 'Project Falcon');
      expect(within(dueForm).queryByRole('radio', { name: 'By date' })).toBeNull();
    });
  });

  describe('the How it looks section offers one list or columns, opening on what the Panel holds', () => {
    /** The well of every Panel is 1532 wide, which jsdom would otherwise report as nothing. */
    let width: PropertyDescriptor | undefined;
    beforeEach(() => {
      width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get() {
          return (this as HTMLElement).dataset.dragScroll === 'panel' ? 1532 : 0;
        },
      });
    });
    afterEach(() => {
      if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    });

    it('opens on Keep one list for a Panel never set, with no widths shown', async () => {
      const { user } = showBoard();

      const form = await openSettings(user, 'Project Falcon');

      expect(within(form).getByRole('radio', { name: 'Keep one list' })).toBeChecked();
      expect(within(form).queryByRole('radio', { name: /Medium/ })).toBeNull();
    });

    it('shows the widths with Medium chosen once Split into columns is chosen', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');

      await user.click(within(form).getByRole('radio', { name: 'Split into columns' }));

      expect(within(form).getByRole('radio', { name: /^Narrow/ })).not.toBeChecked();
      expect(within(form).getByRole('radio', { name: /^Medium/ })).toBeChecked();
      expect(within(form).getByRole('radio', { name: /^Wide/ })).not.toBeChecked();
    });

    it('opens on Split into columns and Wide for a Panel set to Wide', async () => {
      const { user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), columns: 'wide' }] });

      const form = await openSettings(user, 'Project Falcon');

      expect(within(form).getByRole('radio', { name: 'Split into columns' })).toBeChecked();
      expect(within(form).getByRole('radio', { name: /^Wide/ })).toBeChecked();
    });

    it('says how many columns the width chosen gives in the width the Panel is drawn at', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');
      await user.click(within(form).getByRole('radio', { name: 'Split into columns' }));

      // The count is set in bold, so the sentence spans more than one text node.
      const saysItGives = (columns: string) => (_: string, element: Element | null) =>
        element?.tagName === 'P' && (element.textContent ?? '').startsWith(`Here that gives ${columns}.`);
      expect(within(form).getByText(saysItGives('3 columns'))).toBeVisible();
      await user.click(within(form).getByRole('radio', { name: /^Wide/ }));
      expect(within(form).getByText(saysItGives('2 columns'))).toBeVisible();
    });

    it('sends only the columns when that is all that changed, and one list as null', async () => {
      const { mutate, user } = showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), columns: 'narrow' }] });
      const form = await openSettings(user, 'Project Falcon');

      await user.click(within(form).getByRole('radio', { name: /^Wide/ }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      const [widened] = mutate.mock.calls[0]!;
      expect(widened.payload).toEqual(expect.objectContaining({ panelId: 'falcon', columns: 'wide' }));
      expect(widened.payload).not.toHaveProperty('name');

      const again = await openSettings(user, 'Project Falcon');
      await user.click(within(again).getByRole('radio', { name: 'Keep one list' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      const [back] = mutate.mock.calls[1]!;
      expect(back.payload).toEqual(expect.objectContaining({ panelId: 'falcon', columns: null }));
    });

    it('sends nothing for a choice that was made and unmade', async () => {
      const { mutate, user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');

      await user.click(within(form).getByRole('radio', { name: 'Split into columns' }));
      await user.click(within(form).getByRole('radio', { name: 'Keep one list' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).not.toHaveBeenCalled();
    });

    it('offers a Filter the same choice', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      const form = await openSettings(user, 'Due soon');

      expect(within(form).getByRole('radio', { name: 'Keep one list' })).toBeChecked();
    });
  });

  describe('the Panel settings form says what kind of Panel it is, and shows the groups that kind has as tabs in a fixed order', () => {
    it.each([
      {
        situation: 'a panel of items',
        panel: aPanel('falcon', 'Project Falcon'),
        says: 'A panel of items: it holds what you file onto it.',
        tabs: ['How it looks', 'Sort', 'Colour', 'Stages', 'Inbox', 'Notes'],
      },
      {
        situation: 'a filter',
        panel: aFilter('due', 'Due soon'),
        says: 'A filter panel: it collects items from every panel in this workspace that match its rules.',
        tabs: ['How it looks', 'Sort', 'Colour'],
      },
      {
        situation: 'a whiteboard, whose one group, Colour, has no tab bar',
        panel: aWhiteboard('plan', 'Plan'),
        says: 'A whiteboard: cards, boxes and lines you draw, opened from the dashboard.',
        tabs: [],
      },
    ])('$situation', async ({ panel, says, tabs }) => {
      const { user } = showBoard({ panels: [panel] });

      const form = await openSettings(user, panel.name);

      expect(within(form).getByText(says)).toBeVisible();
      expect(within(form).queryAllByRole('tab').map((one) => one.textContent)).toEqual(tabs);
      expect(within(form).getByRole('textbox', { name: 'Name' })).toBeVisible();
    });

    it('gives a filter a Sort tab with no Manual to go back to', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      const form = await openSettings(user, 'Due soon', 'Sort');

      expect(within(form).queryByRole('radio', { name: 'Manual' })).toBeNull();
    });

    it.each([
      { situation: 'switching to Stages and cancelling', tab: 'Stages', leave: 'Cancel' },
      { situation: 'switching to Colour and saving', tab: 'Colour', leave: 'Save' },
    ])('opens on its first tab every time, after $situation', async ({ tab, leave }) => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon', tab);
      if (leave === 'Save') await user.click(within(form).getByRole('radio', { name: 'Teal' }));

      await user.click(within(form).getByRole('button', { name: leave }));
      const again = await openSettings(user, 'Project Falcon');

      expect(within(again).getByRole('tab', { name: 'How it looks' })).toHaveAttribute('aria-selected', 'true');
      expect(within(again).getAllByRole('tab', { selected: true })).toHaveLength(1);
      expect(within(again).getByRole('radio', { name: 'Keep one list' })).toBeVisible();
    });

    it('moves between its tabs with the arrow keys, Home and End, and says which tab holds which panel', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');
      const tab = (name: string) => within(form).getByRole('tab', { name });

      tab('How it looks').focus();
      await user.keyboard('{ArrowRight}');
      expect(tab('Sort')).toHaveFocus();
      expect(tab('Sort')).toHaveAttribute('aria-selected', 'true');
      expect(within(form).getByRole('tabpanel', { name: 'Sort' })).toBeVisible();
      await user.keyboard('{End}');
      expect(tab('Notes')).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{ArrowRight}');
      expect(tab('How it looks')).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{ArrowLeft}');
      expect(tab('Notes')).toHaveFocus();
      await user.keyboard('{Home}');
      expect(tab('How it looks')).toHaveFocus();
    });

    it('sends its stages as a change of their own, beside the rest of what changed', async () => {
      const { mutate, user } = showBoard();

      await openSettings(user, 'Project Falcon');
      await user.type(screen.getByRole('textbox', { name: 'Name' }), ' 2');
      await user.click(screen.getByRole('tab', { name: 'Stages' }));
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      const sent = mutate.mock.calls.map(([asked]) => asked as { name: string; payload: Record<string, unknown> });
      expect(sent.map((one) => one.name).sort()).toEqual(['set_panel_settings', 'set_panel_stages']);
      expect(sent.find((one) => one.name === 'set_panel_settings')?.payload).not.toHaveProperty('stages');
      expect(sent.find((one) => one.name === 'set_panel_stages')?.payload).toEqual(
        expect.objectContaining({
          panelId: 'falcon',
          stages: { use: 'own', listId: expect.any(String), stages: [{ id: expect.any(String), name: 'Applied' }] },
        }),
      );
    });

    /** Chooses Sorted by Title on the Sort tab, which is open. */
    async function sortByTitle(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('radio', { name: 'Sorted' }));
      await user.click(screen.getByRole('button', { name: '+ Sort by…' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Title' }));
    }

    /** The names of the changes the last Save sent, in the order they were sent. */
    const sentNames = (mutate: ReturnType<typeof vi.fn>) => mutate.mock.calls.map(([asked]) => (asked as { name: string }).name);

    it.each([
      {
        situation: 'only the sort',
        change: async (user: ReturnType<typeof userEvent.setup>) => {
          await openSettings(user, 'Project Falcon', 'Sort');
          await sortByTitle(user);
        },
        sends: ['set_panel_sort'],
      },
      {
        situation: 'only the colour',
        change: async (user: ReturnType<typeof userEvent.setup>) => {
          await openSettings(user, 'Project Falcon', 'Colour');
          await user.click(screen.getByRole('radio', { name: 'Teal' }));
        },
        sends: ['set_panel_colour'],
      },
      {
        situation: 'the name, a stage, the sort and the colour, one on each tab',
        change: async (user: ReturnType<typeof userEvent.setup>) => {
          const form = await openSettings(user, 'Project Falcon');
          await user.type(within(form).getByRole('textbox', { name: 'Name' }), ' 2');
          await user.click(within(form).getByRole('tab', { name: 'Colour' }));
          await user.click(screen.getByRole('radio', { name: 'Teal' }));
          await user.click(within(form).getByRole('tab', { name: 'Stages' }));
          await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
          await user.click(screen.getByRole('button', { name: '+ Add step' }));
          await user.keyboard('Applied');
          await user.click(within(form).getByRole('tab', { name: 'Sort' }));
          await sortByTitle(user);
          await user.click(within(form).getByRole('tab', { name: 'Inbox' }));
        },
        sends: ['set_panel_stages', 'set_panel_settings', 'set_panel_sort', 'set_panel_colour'],
      },
    ])('sends $situation, in the order stages, settings, sort, colour', async ({ change, sends }) => {
      const { mutate, user } = showBoard();

      await change(user);
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(sentNames(mutate)).toEqual(sends);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('sends the sort and the colour as the whole of each, and Manual and None as null', async () => {
      const { mutate, user } = showBoard({
        panels: [{ ...aPanel('falcon', 'Project Falcon'), sort: [{ field: 'title', direction: 'asc' }], colour: 'teal' }],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(screen.getByRole('radio', { name: 'Manual' }));
      await user.click(screen.getByRole('tab', { name: 'Colour' }));
      await user.click(screen.getByRole('radio', { name: 'None' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate.mock.calls.map(([asked]) => [asked.name, asked.payload.sort, asked.payload.colour])).toEqual([
        ['set_panel_sort', null, undefined],
        ['set_panel_colour', undefined, null],
      ]);
    });

    it('does not send a colour another tab changed after the form opened, when only the sort was changed here', async () => {
      const { mutate, user, redrawnWith } = showBoard();

      await openSettings(user, 'Project Falcon', 'Sort');
      redrawnWith([{ ...aPanel('falcon', 'Project Falcon'), colour: 'rose' }, aPanel('reading', 'To read')]);
      await sortByTitle(user);
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(sentNames(mutate)).toEqual(['set_panel_sort']);
    });

    it('does not send back a name another tab changed after the form opened, when only the sort was changed here', async () => {
      const { mutate, user, redrawnWith } = showBoard();

      await openSettings(user, 'Project Falcon', 'Sort');
      redrawnWith([aPanel('falcon', 'Project Falcon 2'), aPanel('reading', 'To read')]);
      await sortByTitle(user);
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(sentNames(mutate)).toEqual(['set_panel_sort']);
    });

    it('marks a tab that stops Save, shown or not, with its reason, until it is fixed', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon', 'Stages');
      await user.click(within(form).getByRole('radio', { name: 'Its own stages' }));
      await user.click(within(form).getByRole('button', { name: '+ Add step' }));

      await user.click(within(form).getByRole('tab', { name: 'Inbox' }));

      const stages = within(form).getByRole('tab', { name: 'Stages' });
      expect(stages).toHaveAccessibleDescription('Stages: Every stage needs a name.');
      expect(within(form).getByText('Stages: Every stage needs a name.')).toBeVisible();
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(stages.querySelector('[data-problem-mark]')).not.toBeNull();

      await user.click(stages);
      expect(stages.querySelector('[data-problem-mark]')).not.toBeNull();
      await user.type(within(form).getByRole('textbox', { name: 'Stage 1' }), 'Applied');

      expect(stages).not.toHaveAccessibleDescription();
      expect(stages.querySelector('[data-problem-mark]')).toBeNull();
      expect(within(form).queryByText(/Every stage needs a name/)).toBeNull();
      expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('marks the Sort tab when Sorted has nothing to sort by, and unmarks it once something is chosen', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(within(form).getByRole('radio', { name: 'Sorted' }));

      await user.click(within(form).getByRole('tab', { name: 'Colour' }));

      expect(within(form).getByRole('tab', { name: 'Sort' })).toHaveAccessibleDescription('Sort: Choose what to sort by.');
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();

      await user.click(within(form).getByRole('tab', { name: 'Sort' }));
      await sortByTitle(user);

      expect(within(form).queryByText(/^Sort: Choose what/)).toBeNull();
      expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('disables Save for a blank name without marking any tab, since the name sits above them', async () => {
      const { user } = showBoard();
      const form = await openSettings(user, 'Project Falcon');

      await user.clear(within(form).getByRole('textbox', { name: 'Name' }));

      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      for (const tab of within(form).getAllByRole('tab')) expect(tab).not.toHaveAccessibleDescription();
    });

    it('names the group that was refused, and still draws the others', async () => {
      const { mutate, user } = showBoard({ withUndoBar: true });
      mutate.mockImplementation(async (asked: { name: string }) => {
        if (asked.name === 'set_panel_sort') throw new Error('refused');
        return { ok: true as const, applied: true };
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      await sortByTitle(user);
      await user.click(screen.getByRole('tab', { name: 'Colour' }));
      await user.click(screen.getByRole('radio', { name: 'Teal' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByText(/The sort of “Project Falcon” was not saved\./)).toBeVisible();
      expect(sentNames(mutate)).toEqual(['set_panel_sort', 'set_panel_colour']);
    });

    it('sends nothing when nothing changed, and closes', async () => {
      const { mutate, user } = showBoard();

      await openSettings(user, 'Project Falcon');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('closes at the click, without waiting for the answer', async () => {
      const { user } = showBoard();

      await openSettings(user, 'Project Falcon');
      await user.type(screen.getByRole('textbox', { name: 'Name' }), ' 2');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('trims the name it sends', async () => {
      const { mutate, user } = showBoard();

      await openSettings(user, 'Project Falcon');
      const box = screen.getByRole('textbox', { name: 'Name' });
      await user.clear(box);
      await user.type(box, '  Falcon  ');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_panel_settings');
      expect(asked.payload).toEqual(expect.objectContaining({ panelId: 'falcon', name: 'Falcon' }));
    });

    it('does not offer to save a name with nothing in it', async () => {
      const { user } = showBoard();

      await openSettings(user, 'Project Falcon');
      await user.clear(screen.getByRole('textbox', { name: 'Name' }));

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it.each([
      {
        way: 'Cancel',
        leave: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole('button', { name: 'Cancel' }));
        },
      },
      {
        way: 'Escape',
        leave: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.keyboard('{Escape}');
        },
      },
    ])('discards what was typed on $way, so reopening shows the old name', async ({ leave }) => {
      const { mutate, user } = showBoard();

      await openSettings(user, 'Project Falcon');
      await user.type(screen.getByRole('textbox', { name: 'Name' }), ' changed');
      await leave(user);
      expect(screen.queryByRole('dialog')).toBeNull();
      await openSettings(user, 'Project Falcon');

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Project Falcon');
    });
  });

  describe('a dashboard draws each panel with the items filed on it', () => {
    it('hands each panel the items filed on it, and says so when one has none', async () => {
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      const domain = anItem('11111111-1111-7111-8111-000000000002', 'Renew the domain');
      // Already in position order: that a panel *sorts* by position is
      // apps/web/tests/unit/filing.test.ts's rule, and re-proving it here would
      // be the same calculation twice. What is asked here is that the board
      // hands each panel its own items at all.
      showBoard({
        items: [bart, domain],
        filings: [
          { panelId: 'falcon', itemId: bart.id, position: 0 },
          { panelId: 'falcon', itemId: domain.id, position: 1 },
        ],
      });

      const falcon = await screen.findByRole('region', { name: 'Project Falcon' });
      expect(within(falcon).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        expect.stringContaining('Reply to Bart'),
        expect.stringContaining('Renew the domain'),
      ]);

      const reading = await screen.findByRole('region', { name: 'To read' });
      expect(within(reading).getByText(NOTHING_FILED_HERE)).toBeVisible();
    });
  });

  /**
   * Which order a sort puts rows in is packages/shared/tests/unit/domain/sorting.test.ts; what is
   * asked here is that the board draws a sorted Panel through it, says so, and
   * that the Sort tab opens on what is stored and sends the whole sort.
   */
  describe('a sorted panel says so beside its name, and draws its rows by the sort', () => {
    const BY_TITLE: PanelSort = [{ field: 'title', direction: 'asc' }];

    it('reads the sort back on hover and draws the rows by it, where a Manual panel has no mark', async () => {
      const zebra = anItem('11111111-1111-7111-8111-000000000001', 'Zebra crossing');
      const apple = anItem('11111111-1111-7111-8111-000000000002', 'Apple harvest');
      showBoard({
        panels: [aSortedPanel('falcon', 'Project Falcon', BY_TITLE), aPanel('reading', 'To read')],
        items: [zebra, apple],
        filings: [
          { panelId: 'falcon', itemId: zebra.id, position: 0 },
          { panelId: 'falcon', itemId: apple.id, position: 1 },
          { panelId: 'reading', itemId: zebra.id, position: 0 },
          { panelId: 'reading', itemId: apple.id, position: 1 },
        ],
      });

      const falcon = await screen.findByRole('region', { name: 'Project Falcon' });
      expect(within(falcon).getByRole('img', { name: 'Sorted: Title ascending' })).toBeVisible();
      expect(within(falcon).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        expect.stringContaining('Apple harvest'),
        expect.stringContaining('Zebra crossing'),
      ]);

      const reading = screen.getByRole('region', { name: 'To read' });
      expect(within(reading).queryByRole('img', { name: /Sorted/ })).toBeNull();
      expect(within(reading).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        expect.stringContaining('Zebra crossing'),
        expect.stringContaining('Apple harvest'),
      ]);
    });

    it('marks a Filter that has a sort of its own, and none that goes by the order nobody changed', async () => {
      showBoard({
        panels: [
          { ...aFilter('due', 'Due soon'), sort: BY_TITLE },
          aFilter('other', 'Other filter'),
        ],
      });

      const sorted = await screen.findByRole('region', { name: 'Due soon' });
      expect(within(sorted).getByRole('img', { name: 'Sorted: Title ascending' })).toBeVisible();
      const unsorted = screen.getByRole('region', { name: 'Other filter' });
      expect(within(unsorted).queryByRole('img', { name: /Sorted/ })).toBeNull();
    });
  });

  describe('the Sort tab opens on what is stored and saves the whole sort', () => {
    const MODE = 'Manual or sorted';

    /** Opens *+ Sort by…* or *+ Then by…* and chooses one field. */
    async function addCriterion(user: ReturnType<typeof userEvent.setup>, field: string) {
      await user.click(await screen.findByRole('button', { name: /^\+ (Sort|Then) by…$/ }));
      await user.click(await screen.findByRole('menuitem', { name: field }));
    }

    /** What the last change sent as the sort. */
    function sentSort(mutate: ReturnType<typeof vi.fn>) {
      const [asked] = mutate.mock.calls.at(-1)!;
      expect(asked.name).toBe('set_panel_sort');
      return asked.payload.sort;
    }

    it('opens on Manual for a panel never sorted, and on its rows for one that is', async () => {
      const { user } = showBoard({
        panels: [
          aPanel('falcon', 'Project Falcon'),
          aSortedPanel('reading', 'To read', [
            { field: 'dueDate', direction: 'asc' },
            { field: 'priority', direction: 'desc' },
          ]),
        ],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      expect(await screen.findByRole('radio', { name: 'Manual' })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await openSettings(user, 'To read', 'Sort');
      expect(await screen.findByRole('radio', { name: 'Sorted' })).toBeChecked();
      expect(screen.getByRole('radiogroup', { name: 'Due date direction' })).toBeVisible();
      expect(within(screen.getByRole('radiogroup', { name: 'Priority direction' })).getByRole('radio', { name: 'Descending' })).toBeChecked();
    });

    it('asks a Filter without the Manual switch, opens on what it goes by, and never removes the last row', async () => {
      const { user, mutate } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await openSettings(user, 'Due soon', 'Sort');

      expect(await screen.findByRole('radiogroup', { name: 'Due date direction' })).toBeVisible();
      expect(screen.queryByRole('radiogroup', { name: MODE })).toBeNull();
      expect(within(screen.getByRole('radiogroup', { name: 'Due date direction' })).getByRole('radio', { name: 'Ascending' })).toBeChecked();
      expect(within(screen.getByRole('radiogroup', { name: 'Priority direction' })).getByRole('radio', { name: 'Descending' })).toBeChecked();
      expect(within(screen.getByRole('radiogroup', { name: 'Created direction' })).getByRole('radio', { name: 'Ascending' })).toBeChecked();

      await user.click(screen.getByRole('button', { name: 'Remove Priority' }));
      await user.click(screen.getByRole('button', { name: 'Remove Created' }));
      expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(sentSort(mutate)).toEqual([{ field: 'dueDate', direction: 'asc' }]);
    });

    it('offers each field once, starts Priority on Descending and every other on Ascending, and says what each direction means', async () => {
      const { user, mutate } = showBoard();

      await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(await screen.findByRole('radio', { name: 'Sorted' }));
      await addCriterion(user, 'Priority');
      await addCriterion(user, 'Title');

      await user.click(screen.getByRole('button', { name: '+ Then by…' }));
      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
        'Created',
        'Due date',
      ]);
      await user.keyboard('{Escape}');

      const priority = screen.getByRole('radiogroup', { name: 'Priority direction' });
      expect(within(priority).getByRole('radio', { name: 'Descending' })).toBeChecked();
      expect(within(priority).getByText('Ascending').closest('label')).toHaveAttribute('title', 'Low to High');
      const title = screen.getByRole('radiogroup', { name: 'Title direction' });
      expect(within(title).getByRole('radio', { name: 'Ascending' })).toBeChecked();

      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(sentSort(mutate)).toEqual([
        { field: 'priority', direction: 'desc' },
        { field: 'title', direction: 'asc' },
      ]);
    });

    it('never offers Category, which is switched on the Panel header', async () => {
      const { user } = showBoard();

      await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(await screen.findByRole('radio', { name: 'Sorted' }));
      await user.click(screen.getByRole('button', { name: '+ Sort by…' }));

      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual(['Title', 'Priority', 'Created', 'Due date']);
    });

    it('still offers Category on a Filter, which has no header switch and draws no headings', async () => {
      const { user } = showBoard({ panels: [aFilter('soon', 'Soon')] });

      await openSettings(user, 'Soon', 'Sort');
      await user.click(screen.getByRole('button', { name: '+ Then by…' }));

      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toContain('Category');
    });

    it('opens a Panel stored as Category then Due date on one row, and saves it without Category', async () => {
      const { user, mutate } = showBoard({
        panels: [
          aSortedPanel('falcon', 'Project Falcon', [
            { field: 'category', direction: 'asc' },
            { field: 'dueDate', direction: 'asc' },
          ]),
        ],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      expect(screen.queryByRole('radiogroup', { name: 'Category direction' })).toBeNull();
      await user.click(within(screen.getByRole('radiogroup', { name: 'Due date direction' })).getByRole('radio', { name: 'Descending' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(sentSort(mutate)).toEqual([{ field: 'dueDate', direction: 'desc' }]);
    });

    it('stops offering to add once every field has a row', async () => {
      const { user } = showBoard();

      await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(await screen.findByRole('radio', { name: 'Sorted' }));
      for (const field of ['Title', 'Priority', 'Created', 'Due date']) await addCriterion(user, field);

      expect(screen.queryByRole('button', { name: '+ Then by…' })).toBeNull();
    });

    it('moves a row up and down, and never removes the last one', async () => {
      const { user, mutate } = showBoard({
        panels: [
          aSortedPanel('falcon', 'Project Falcon', [
            { field: 'dueDate', direction: 'asc' },
            { field: 'priority', direction: 'desc' },
          ]),
        ],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      expect(await screen.findByRole('button', { name: 'Move Due date up' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Move Priority down' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Move Priority up' }));
      await user.click(screen.getByRole('button', { name: 'Remove Due date' }));

      expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(sentSort(mutate)).toEqual([{ field: 'priority', direction: 'desc' }]);
    });

    it('keeps the rows through Manual and back, and saves Manual as no sort at all', async () => {
      const { user, mutate } = showBoard({
        panels: [aSortedPanel('falcon', 'Project Falcon', [{ field: 'dueDate', direction: 'asc' }])],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      await user.click(await screen.findByRole('radio', { name: 'Manual' }));
      expect(screen.queryByRole('radiogroup', { name: 'Due date direction' })).toBeNull();
      await user.click(screen.getByRole('radio', { name: 'Sorted' }));
      expect(screen.getByRole('radiogroup', { name: 'Due date direction' })).toBeVisible();

      await user.click(screen.getByRole('radio', { name: 'Manual' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(sentSort(mutate)).toBeNull();
    });

    it.each([
      { situation: 'Cancel', leave: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Cancel' })) },
      { situation: 'Escape', leave: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
    ])('discards what was changed on $situation, and opens again on what is stored', async ({ leave }) => {
      const { user, mutate } = showBoard({
        panels: [aSortedPanel('falcon', 'Project Falcon', [{ field: 'dueDate', direction: 'asc' }])],
      });

      await openSettings(user, 'Project Falcon', 'Sort');
      await addCriterion(user, 'Title');
      await user.click(screen.getByRole('radio', { name: 'Manual' }));
      await leave(user);

      expect(mutate).not.toHaveBeenCalled();
      await openSettings(user, 'Project Falcon', 'Sort');
      expect(await screen.findByRole('radio', { name: 'Sorted' })).toBeChecked();
      expect(screen.queryByRole('radiogroup', { name: 'Title direction' })).toBeNull();
      expect(screen.getByRole('radio', { name: 'Sorted' }).closest('[role="dialog"]')).toHaveTextContent(SORTED_DESCRIPTION);
    });
  });
});

/** What the Sort tab says while Sorted is chosen. */
const SORTED_DESCRIPTION ='By the first of these, then the next wherever two tie, then the order you set.';

/** A panel of items drawing its rows by a sort. */
function aSortedPanel(id: string, name: string, sort: PanelSort): Panel {
  return { ...aPanel(id, name), sort };
}

describe('Onboarding', () => {
  /**
   * An empty panel says what a Panel holds and how to fill it (issue 2239),
   * whatever has or has not been filed in the workspace.
   */
  describe('an empty panel says what it holds and how to fill it', () => {
    const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
    it.each([
      { situation: 'nothing has been filed anywhere in the workspace', items: [], filings: [] },
      {
        situation: 'something has been filed on another panel',
        items: [bart],
        filings: [{ panelId: 'falcon', itemId: bart.id, position: 0 }],
      },
    ])('when $situation', async ({ items, filings }) => {
      showBoard({ items, filings });

      const reading = await screen.findByRole('region', { name: 'To read' });
      expect(within(reading).getByText(NOTHING_FILED_HERE)).toBeVisible();
    });
  });

  /**
   * What a Filter gathers is worked out in packages/shared/tests/unit/domain/filters.test.ts against
   * the items and filings alone; what is asked here is the panel's own
   * behaviour - what it says while nothing has been chosen, what its menu
   * offers, what it sends, and what it refuses to take.
   */
  describe('a panel that gathers what it shows says so until somebody chooses what that is', () => {
    it('says to choose from its menu, and shows no rows at all', async () => {
      // An item that would match if anything had been chosen, so this cannot
      // pass merely for want of something to draw.
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      showBoard({
        panels: [aFilter('due', 'Due soon')],
        items: [{ ...bart, dueDate: TODAY }],
        filings: [{ panelId: 'falcon', itemId: bart.id, position: 0 }],
      });

      const due = await screen.findByRole('region', { name: 'Due soon' });
      expect(within(due).getByText(NOTHING_CHOSEN_TO_SHOW)).toBeVisible();
      expect(within(due).queryByRole('listitem')).toBeNull();
    });

    it('draws the items it gathers once it has been told what to show', async () => {
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      showBoard({
        panels: [aFilter('due', 'Due soon', [DUE_TODAY])],
        items: [{ ...bart, dueDate: TODAY }],
        filings: [{ panelId: 'falcon', itemId: bart.id, position: 0 }],
      });

      const due = await screen.findByRole('region', { name: 'Due soon' });
      expect(within(due).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        expect.stringContaining('Reply to Bart'),
      ]);
      expect(within(due).queryByText(NOTHING_CHOSEN_TO_SHOW)).toBeNull();
    });

    it('reads its conditions back beside its name', async () => {
      showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY])] });

      const due = await screen.findByRole('region', { name: 'Due soon' });
      expect(within(due).getByRole('img', { name: 'Shows due today or overdue' })).toBeVisible();
    });

    it('sends what was chosen, and opens again on it', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Due date');
      await user.selectOptions(screen.getByRole('combobox', { name: /Due date is/ }), 'week');
      await user.click(screen.getByRole('checkbox', { name: 'or overdue' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({
            panelId: 'due',
            sets: [[[{ field: 'dueDate', window: 'week', orOverdue: false }]]],
          }),
        }),
      );
    });

    it('opens on the conditions the panel already has', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY])] });

      await choose(user, 'Due soon', 'Filter…');

      expect(await screen.findByRole('combobox', { name: /Due date is/ })).toHaveValue('today');
      expect(screen.getByRole('checkbox', { name: 'or overdue' })).toBeChecked();
    });

    it('keeps the rows being added when the same filter is saved on another device', async () => {
      // The question is read once and is the person's from then on: a snapshot
      // arriving under it would otherwise take a half-finished row away with
      // no way back, where everywhere else here the later save stands.
      const { user, redrawnWith } = showBoard({ panels: [aFilter('due', 'Due soon')] });
      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Due date');
      await user.selectOptions(screen.getByRole('combobox', { name: /Due date is/ }), 'month');

      redrawnWith([aFilter('due', 'Due soon', [DUE_TODAY])]);

      expect(screen.getByRole('combobox', { name: /Due date is/ })).toHaveValue('month');
    });

    it('saves with nothing left, which puts it back to saying nothing has been chosen', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY])] });

      await choose(user, 'Due soon', 'Filter…');
      await user.click(await screen.findByRole('button', { name: 'Remove condition 1' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({ sets: [] }),
        }),
      );
    });

    describe('it joins sets with or, each set holding rows joined by and', () => {
      const AGENT: FilterCondition = { field: 'agent' };
      const aFilterOfSets = (sets: FilterCondition[][][]): Panel => ({
        ...aPanel('due', 'Due soon'),
        kind: 'filter',
        filter: { sets, groupBy: 'none' },
      });
      const sentSets = (mutate: ReturnType<typeof showBoard>['mutate']) =>
        (mutate.mock.calls.at(-1)![0] as { payload: { sets: FilterCondition[][][] } }).payload.sets;

      it('draws one set as the rows alone: no outline, no or line, no funnel reading', async () => {
        const { user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY], [PRIORITY_HIGH]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Save' });

        expect(screen.queryByRole('group', { name: /^Set / })).toBeNull();
        expect(screen.queryByText('or', { selector: 'div' })).toBeNull();
        expect(screen.queryByText('Funnel reads:')).toBeNull();
        expect(screen.getByRole('button', { name: '+ Or another set…' })).toBeVisible();
      });

      it('draws two sets outlined with an or line between them and an + And… in each', async () => {
        const { user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY]], [[AGENT]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Save' });

        expect(screen.getByRole('group', { name: 'Set 1' })).toBeVisible();
        expect(screen.getByRole('group', { name: 'Set 2' })).toBeVisible();
        expect(screen.getByText('or', { selector: 'div' })).toBeVisible();
        expect(screen.getByRole('button', { name: '+ And… to set 1' })).toBeVisible();
        expect(screen.getByRole('button', { name: '+ And… to set 2' })).toBeVisible();
        expect(screen.getAllByText('Where')).toHaveLength(2);
      });

      it('starts a second set from + Or another set…, through the same list of fields', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ Or another set…' }));
        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
          'Due date',
          'Priority',
          'Panel',
          'Dashboard',
          'Status',
          'Waiting',
          'Agent running',
        ]);
        await user.click(screen.getByRole('menuitem', { name: 'Agent running' }));

        expect(screen.getByRole('group', { name: 'Set 2' })).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sentSets(mutate)).toEqual([[[DUE_TODAY]], [[AGENT]]]);
      });

      it('adds a row to the set whose + And… is pressed, and to that set only', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY]], [[AGENT]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ And… to set 2' }));
        await user.click(await screen.findByRole('menuitem', { name: 'Priority' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(sentSets(mutate)).toEqual([[[DUE_TODAY]], [[AGENT], [{ field: 'priority', values: [] }]]]);
      });

      it('takes a set out with its last condition, and draws as one set again', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY]], [[AGENT]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));

        expect(screen.queryByRole('group', { name: /^Set / })).toBeNull();
        expect(screen.queryByText('Funnel reads:')).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sentSets(mutate)).toEqual([[[DUE_TODAY]]]);
      });

      it('sends every set in order, and reads the sentence the funnel will give', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfSets([[[DUE_TODAY], [PRIORITY_HIGH]], [[AGENT]]])] });

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Save' });
        expect(screen.getByText(/Funnel reads:/).parentElement).toHaveTextContent(
          'Funnel reads: (Due today or overdue and Priority is High) or Agent running',
        );
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(sentSets(mutate)).toEqual([[[DUE_TODAY], [PRIORITY_HIGH]], [[AGENT]]]);
      });

      it('shows a Filter panel of two sets with its funnel reading both on hover', async () => {
        showBoard({ panels: [aFilterOfSets([[[DUE_TODAY], [PRIORITY_HIGH]], [[AGENT]]])] });

        const due = await screen.findByRole('region', { name: 'Due soon' });
        expect(
          within(due).getByRole('img', { name: 'Shows (due today or overdue and priority is high) or agent running' }),
        ).toBeVisible();
      });
    });

    describe('it joins its rows with and, and a row’s alternatives with or', () => {
      const ROWS = [[DUE_TODAY, PRIORITY_HIGH], [{ field: 'panel', values: [] } as FilterCondition]];
      const sentRows = (mutate: ReturnType<typeof showBoard>['mutate']) =>
        (mutate.mock.calls.at(-1)![0] as { payload: { sets: FilterCondition[][][] } }).payload.sets[0] ?? [];

      it('reads Where, then and, as fixed words, with no choice of joiner', async () => {
        const { user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', [[DUE_TODAY], [PRIORITY_HIGH]])] });

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Save' });

        expect(screen.getByText('Where')).toBeVisible();
        expect(screen.getByText('and', { selector: 'span' })).toBeVisible();
        expect(screen.queryByRole('combobox', { name: 'How the conditions combine' })).toBeNull();
        expect(screen.queryByText('or', { selector: 'span' })).toBeNull();
      });

      it('puts or between the cards of a row of several, and nothing in a row of one', async () => {
        const { user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', ROWS)] });

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Save' });

        expect(screen.getAllByText('or', { selector: 'span' })).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: /^Remove condition/ })).toHaveLength(3);
        expect(screen.getByText('Where')).toBeVisible();
        expect(screen.getAllByText('and', { selector: 'span' })).toHaveLength(1);
      });

      it('sends the rows as they were opened when nothing is changed', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', ROWS)] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Save' }));

        expect(sentRows(mutate)).toEqual(ROWS);
      });

      it('adds an alternative to the row whose + Or… is pressed, offering only fields that row lacks', async () => {
        const { mutate, user } = showBoard({
          panels: [aFilterOfRows('due', 'Due soon', [[DUE_TODAY, PRIORITY_HIGH], [PRIORITY_HIGH]])],
        });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ Or… to row 1' }));
        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
          'Panel',
          'Dashboard',
          'Status',
          'Waiting',
          'Agent running',
        ]);
        await user.keyboard('{Escape}');

        await user.click(screen.getByRole('button', { name: '+ Or… to row 2' }));
        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
          'Due date',
          'Panel',
          'Dashboard',
          'Status',
          'Waiting',
          'Agent running',
        ]);
        await user.click(screen.getByRole('menuitem', { name: 'Due date' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(sentRows(mutate)).toEqual([[DUE_TODAY, PRIORITY_HIGH], [PRIORITY_HIGH, DUE_TODAY]]);
      });

      it('adds a row under the rows with + And…, offering every field, even one another row holds', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', [[PRIORITY_HIGH]])] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ And…' }));
        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
          'Due date',
          'Priority',
          'Panel',
          'Dashboard',
          'Status',
          'Waiting',
          'Agent running',
        ]);
        await user.click(screen.getByRole('menuitem', { name: 'Priority' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(sentRows(mutate)).toEqual([[PRIORITY_HIGH], [{ field: 'priority', values: [] }]]);
      });

      it('stops offering + Or… on a row holding every field, and + And… never stops', async () => {
        const everything: FilterCondition[] = [
          DUE_TODAY,
          PRIORITY_HIGH,
          { field: 'panel', values: [] },
          { field: 'dashboard', values: [] },
          { field: 'status' },
          { field: 'waiting' },
          { field: 'agent' },
        ];
        const { user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', [everything])] });

        await choose(user, 'Due soon', 'Filter…');
        // Waited for through a card the question is certain to draw, so the
        // absences below read a question that has arrived (the lazy boundary).
        await screen.findByRole('button', { name: 'Remove condition 1' });

        expect(screen.queryByRole('button', { name: /^\+ Or…/ })).toBeNull();
        expect(screen.getByRole('button', { name: '+ And…' })).toBeVisible();
      });

      it('offers Agent running from + Or… on a row without it, and not on a row that holds it', async () => {
        const { user } = showBoard({
          panels: [aFilterOfRows('due', 'Due soon', [[PRIORITY_HIGH], [{ field: 'agent' }]])],
        });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ Or… to row 1' }));
        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toContain('Agent running');
        await user.keyboard('{Escape}');
        await user.click(screen.getByRole('button', { name: '+ Or… to row 2' }));

        expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).not.toContain(
          'Agent running',
        );
      });

      it('draws Agent running as its field name and a cross alone, and saves it in its row', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', [[PRIORITY_HIGH]])] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: '+ Or… to row 1' }));
        await user.click(screen.getByRole('menuitem', { name: 'Agent running' }));

        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('Agent running', { selector: 'span' })).toBeVisible();
        // Beside Priority's own is or is not, it has no operator and no values.
        expect(within(dialog).getAllByRole('combobox')).toHaveLength(1);
        expect(within(dialog).queryByRole('group', { name: 'Agent running' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Remove condition 2' })).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(sentRows(mutate)).toEqual([[PRIORITY_HIGH, { field: 'agent' }]]);
      });

      it('reads Agent running back in the funnel beside its name', async () => {
        showBoard({
          panels: [aFilterOfRows('due', 'Due soon', [[DUE_TODAY, { field: 'agent' }], [{ field: 'status' }]])],
        });

        const due = await screen.findByRole('region', { name: 'Due soon' });
        expect(within(due).getByRole('img', { name: /^Shows / })).toHaveAttribute(
          'title',
          '(Due today or overdue or Agent running) and Status is In progress',
        );
      });

      it('gathers an Item filed elsewhere as its run starts, and lets it go as the run ends', async () => {
        const rent = anItem('11111111-1111-7111-8111-000000000001', 'Pay the rent');
        const { redrawnWithRuns } = showBoard({
          panels: [
            aPanel('falcon', 'Project Falcon'),
            aFilterOfRows('running', 'With an agent', [[{ field: 'agent' }]]),
          ],
          items: [rent],
          filings: [{ panelId: 'falcon', itemId: rent.id, position: 0 }],
        });
        const gathered = await screen.findByRole('region', { name: 'With an agent' });
        expect(within(gathered).queryByText(/Pay the rent/)).toBeNull();

        redrawnWithRuns([{ itemId: rent.id, status: 'starting' } as AgentRun]);
        expect(within(gathered).getByText(/Pay the rent/)).toBeVisible();

        redrawnWithRuns([]);
        expect(within(gathered).queryByText(/Pay the rent/)).toBeNull();
      });

      it('draws a box that is down to one condition as a plain card again, and keeps it as a row', async () => {
        const { mutate, user } = showBoard({
          panels: [aFilterOfRows('due', 'Due soon', [[DUE_TODAY, PRIORITY_HIGH], [{ field: 'panel', values: [] }]])],
        });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));

        expect(screen.queryByText('or', { selector: 'span' })).toBeNull();
        expect(screen.getByText('and', { selector: 'span' })).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sentRows(mutate)).toEqual([[DUE_TODAY], [{ field: 'panel', values: [] }]]);
      });

      it('removes the row when its only condition is removed, and moves Where to the next', async () => {
        const { mutate, user } = showBoard({
          panels: [aFilterOfRows('due', 'Due soon', [[DUE_TODAY], [PRIORITY_HIGH]])],
        });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Remove condition 1' }));

        expect(screen.getByText('Where')).toBeVisible();
        expect(screen.queryByText('and', { selector: 'span' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sentRows(mutate)).toEqual([[PRIORITY_HIGH]]);
      });

      it('removes the condition whose own cross is pressed and keeps the others in order', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', ROWS)] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));

        expect(screen.getAllByRole('button', { name: /^Remove condition/ })).toHaveLength(2);
        expect(screen.queryByRole('combobox', { name: 'Priority is or is not' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sentRows(mutate)).toEqual([[DUE_TODAY], [{ field: 'panel', values: [] }]]);
      });

      it('saves nothing where it is cancelled', async () => {
        const { mutate, user } = showBoard({ panels: [aFilterOfRows('due', 'Due soon', ROWS)] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Remove condition 1' }));
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(mutate).not.toHaveBeenCalled();
      });

      it('reads what it shows as any of them, beside its name', async () => {
        showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY, PRIORITY_HIGH], 'any')] });

        const due = await screen.findByRole('region', { name: 'Due soon' });
        expect(
          within(due).getByRole('img', {
            name: 'Shows any of: due today or overdue; priority is high',
          }),
        ).toBeVisible();
      });

      it('draws an item meeting one condition, where all of them would draw nothing', async () => {
        const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
        showBoard({
          panels: [aFilter('due', 'Due soon', [DUE_TODAY, PRIORITY_HIGH], 'any')],
          items: [{ ...bart, dueDate: TODAY, priority: 'low' }],
          filings: [{ panelId: 'falcon', itemId: bart.id, position: 0 }],
        });

        const due = await screen.findByRole('region', { name: 'Due soon' });
        expect(within(due).getByText(/Reply to Bart/)).toBeVisible();
      });
    });

    describe('it can draw its items under a heading per Dashboard or per Panel', () => {
      const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
      const bart = { ...anItem(ID(1), 'Reply to Bart'), dueDate: TODAY };
      const anna = { ...anItem(ID(2), 'Call Anna'), dueDate: TODAY };
      const falcon = aPanel('falcon', 'Project Falcon');
      const reading = { ...aPanel('reading', 'To read'), dashboardId: 'research' };
      /** Bart is filed on both Panels, Anna on the one on the other Dashboard. */
      const FILED = [
        { panelId: 'falcon', itemId: bart.id, position: 0 },
        { panelId: 'reading', itemId: bart.id, position: 0 },
        { panelId: 'reading', itemId: anna.id, position: 1 },
      ];
      function aGroupedBoard(groupBy: FilterGrouping, more: Parameters<typeof showBoard>[0] = {}) {
        const gathers = aFilter('due', 'Due soon', [DUE_TODAY], 'all', groupBy);
        return showBoard({
          panels: [falcon, gathers],
          panelsInWorkspace: [falcon, reading, gathers],
          dashboards: [DASHBOARD, RESEARCH],
          items: [bart, anna],
          filings: FILED,
          ...more,
        });
      }
      /** The headings a Filter draws as their text, each with the titles of the rows under it. */
      function groupsOf(panelName: string) {
        const region = screen.getByRole('region', { name: panelName });
        return within(region)
          .queryAllByRole('heading', { level: 4 })
          .map((heading) => ({
            heading: heading.textContent,
            rows: within(heading.parentElement!)
              .getAllByRole('listitem')
              .map((row) => (row.textContent ?? '').replace(/.*(Reply to Bart|Call Anna).*/, '$1')),
          }));
      }

      it.each([
        {
          situation: 'nothing, which is the one list it always was',
          groupBy: 'none' as const,
          groups: [],
        },
        {
          situation: 'Panel, the Panel first and its Dashboard after',
          groupBy: 'panel' as const,
          groups: [
            { heading: 'Project Falcon · Today1', rows: ['Reply to Bart'] },
            { heading: 'To read · Research2', rows: ['Reply to Bart', 'Call Anna'] },
          ],
        },
        {
          situation: 'Dashboard',
          groupBy: 'dashboard' as const,
          groups: [
            { heading: 'Today1', rows: ['Reply to Bart'] },
            { heading: 'Research2', rows: ['Reply to Bart', 'Call Anna'] },
          ],
        },
      ])('grouped by $situation, counting the Items once however many headings hold them', async ({ groupBy, groups }) => {
        aGroupedBoard(groupBy);

        await screen.findByRole('region', { name: 'Due soon' });

        expect(groupsOf('Due soon')).toEqual(groups);
        // Two Items, though Bart is under both headings.
        expect(within(handleOf('Due soon')).getByText('2')).toBeVisible();
      });

      it('leaves out a heading the Dashboard filter has emptied', async () => {
        // Anna is on To read alone, so Project Falcon is left with nothing.
        filterTheDashboard({ text: 'anna' });
        aGroupedBoard('panel');

        await screen.findByRole('region', { name: 'Due soon' });

        expect(groupsOf('Due soon')).toEqual([{ heading: 'To read · Research1', rows: ['Call Anna'] }]);
      });

      it('says what it is grouped by in the funnel beside its name', async () => {
        aGroupedBoard('panel');

        const due = await screen.findByRole('region', { name: 'Due soon' });

        expect(
          within(due).getByRole('img', { name: 'Shows due today or overdue; grouped by panel' }),
        ).toBeVisible();
      });
    });

    describe('it applies its grouping and the Dashboard filter to the Items of every set at once', () => {
      const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
      // Bart meets the Due set; Anna, on another Panel, meets only the Priority set.
      const bart = { ...anItem(ID(1), 'Reply to Bart'), dueDate: TODAY, priority: 'high' as const };
      const anna = { ...anItem(ID(2), 'Call Anna'), priority: 'normal' as const };
      const falcon = aPanel('falcon', 'Project Falcon');
      const reading = { ...aPanel('reading', 'To read'), dashboardId: 'research' };
      const twoSets = (groupBy: FilterGrouping): Panel => ({
        ...aPanel('due', 'Due soon'),
        kind: 'filter',
        filter: { sets: [[[DUE_TODAY]], [[{ field: 'priority', values: ['normal'] }]]], groupBy },
      });
      function aTwoSetBoard(groupBy: FilterGrouping) {
        return showBoard({
          panels: [falcon, twoSets(groupBy)],
          panelsInWorkspace: [falcon, reading, twoSets(groupBy)],
          dashboards: [DASHBOARD, RESEARCH],
          items: [bart, anna],
          filings: [
            { panelId: 'falcon', itemId: bart.id, position: 0 },
            { panelId: 'reading', itemId: anna.id, position: 0 },
          ],
        });
      }

      it('draws an Item that meets only the second set under its own Panel heading', async () => {
        aTwoSetBoard('panel');

        const region = await screen.findByRole('region', { name: 'Due soon' });
        const headings = within(region).getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent);

        expect(headings).toEqual(['Project Falcon · Today1', 'To read · Research1']);
        expect(within(region).getByText(/Call Anna/)).toBeVisible();
      });

      it('hides an Item from the second set that the Dashboard filter does not allow', async () => {
        filterTheDashboard({ priorities: ['high'] });
        aTwoSetBoard('none');

        // Anna is Normal, so the Dashboard filter takes her out of the Filter panel though she meets its second set.
        await screen.findByRole('region', { name: 'Due soon' });
        expect(rowsOf('Due soon')).toEqual([expect.stringContaining('Reply to Bart')]);
      });

      it('counts an Item once and lists the Items of both sets together', async () => {
        aTwoSetBoard('none');

        await screen.findByRole('region', { name: 'Due soon' });

        expect(rowsOf('Due soon').map((row) => row.replace(/.*(Reply to Bart|Call Anna).*/, '$1')).toSorted()).toEqual([
          'Call Anna',
          'Reply to Bart',
        ]);
        expect(within(handleOf('Due soon')).getByText('2')).toBeVisible();
      });
    });

    describe('it asks for the grouping beside the conditions and saves both at once', () => {
      const GROUP_BY = 'Group by';

      it('opens on none, and on the grouping the Filter already has', async () => {
        const { user } = showBoard({
          panels: [aFilter('due', 'Due soon', [DUE_TODAY]), aFilter('other', 'Other', [DUE_TODAY], 'all', 'panel')],
        });

        await choose(user, 'Due soon', 'Filter…');
        expect(await screen.findByRole('radio', { name: 'None' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('radiogroup', { name: GROUP_BY })).toBeNull());

        await choose(user, 'Other', 'Filter…');
        expect(await screen.findByRole('radio', { name: 'Panel' })).toBeChecked();
      });

      it('says under the choice what each grouping does', async () => {
        const { user } = showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY])] });

        await choose(user, 'Due soon', 'Filter…');
        expect(await screen.findByText('One list.')).toBeVisible();

        await user.click(screen.getByRole('radio', { name: 'Dashboard' }));
        expect(screen.getByText('A heading per Dashboard, its matching items under it.')).toBeVisible();

        await user.click(screen.getByRole('radio', { name: 'Panel' }));
        expect(screen.getByText(/^A heading per Panel, such as "Errands · Day to day"\./)).toBeVisible();
        expect(screen.queryByText('One list.')).toBeNull();
      });

      it('sends the grouping with the conditions', async () => {
        const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon', [DUE_TODAY], 'any')] });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('radio', { name: 'Dashboard' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(mutate).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'set_panel_filter',
            payload: expect.objectContaining({ sets: [[[DUE_TODAY]]], groupBy: 'dashboard' }),
          }),
        );
      });

      it('saves nothing where it is cancelled, and opens again on what is stored', async () => {
        const { mutate, user } = showBoard({
          panels: [aFilter('due', 'Due soon', [DUE_TODAY], 'all', 'panel')],
        });

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('radio', { name: 'Dashboard' }));
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('radiogroup', { name: GROUP_BY })).toBeNull());
        await choose(user, 'Due soon', 'Filter…');

        expect(mutate).not.toHaveBeenCalled();
        expect(await screen.findByRole('radio', { name: 'Panel' })).toBeChecked();
      });

    });

    it('is not asked what a panel of items shows', async () => {
      const { user } = showBoard({
        panels: [aPanel('falcon', 'Project Falcon')],
      });

      for (const panel of ['Project Falcon']) {
        openMenu(panel);
        expect(await screen.findByRole('menuitem', { name: 'Settings…' })).toBeVisible();
        expect(screen.queryByRole('menuitem', { name: 'Filter…' })).toBeNull();
        await user.keyboard('{Escape}');
      }
    });

    it('takes no row dropped on it, so its rows cannot be put in an order', async () => {
      // The third way an item reaches a panel, after the picker and a direct
      // request - and the one a Filter has a list for, which is why it needs a
      // case of its own.
      //
      // Two rows, and the second one dragged: dropped at the top, that is a
      // reorder on any other panel, which is exactly what a gathered list must
      // not accept.
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      const domain = anItem('11111111-1111-7111-8111-000000000002', 'Renew the domain');
      const { mutate } = showBoard({
        panels: [aFilter('due', 'Due soon', [DUE_TODAY])],
        items: [
          { ...bart, dueDate: TODAY },
          { ...domain, dueDate: TODAY },
        ],
        filings: [
          { panelId: 'falcon', itemId: bart.id, position: 0 },
          { panelId: 'falcon', itemId: domain.id, position: 1 },
        ],
      });
      const due = await screen.findByRole('region', { name: 'Due soon' });
      // On the list rather than on the panel, because that is where the target
      // is: an event fired on the section never reaches a handler inside it.
      const rows = within(due).getByRole('list');

      const carrying = { types: [ITEM_BEING_DRAGGED], getData: () => domain.id, setData: vi.fn() };
      fireEvent.dragOver(rows, { dataTransfer: carrying });
      fireEvent.drop(rows, { dataTransfer: carrying });

      expect(mutate).not.toHaveBeenCalled();
    });

    it('gathers nothing from a filing onto a filter on another dashboard', async () => {
      // A board is handed this dashboard's panels to draw and the workspace's
      // to answer filings with, because whether a filing files is a fact about
      // the Panel it names: a Filter on the next dashboard along still gathers
      // rather than holds. Without the second list this row would be drawn
      // here while the Inbox - which always reads workspace-wide - went on
      // holding it, the same Item in two places at once.
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      const here = aFilter('due', 'Due soon', [DUE_TODAY]);
      const elsewhere = { ...aFilter('over-there', 'Due elsewhere'), dashboardId: 'research' };
      showBoard({
        panels: [here],
        panelsInWorkspace: [here, elsewhere],
        items: [{ ...bart, dueDate: TODAY }],
        filings: [{ panelId: elsewhere.id, itemId: bart.id, position: 0 }],
      });

      const due = await screen.findByRole('region', { name: 'Due soon' });
      expect(within(due).queryByText(/Reply to Bart/)).toBeNull();
      expect(within(due).getByText(NOTHING_MATCHES_YET)).toBeVisible();
    });

    it('offers a row the usual menu without Move to…, and without taking it off a panel it was never filed on', async () => {
      const bart = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
      const { user } = showBoard({
        panels: [aFilter('due', 'Due soon', [DUE_TODAY])],
        items: [{ ...bart, dueDate: TODAY }],
        filings: [{ panelId: 'falcon', itemId: bart.id, position: 0 }],
      });
      const due = await screen.findByRole('region', { name: 'Due soon' });

      await user.click(within(due).getByRole('button', { name: 'Item actions' }));

      expect(await openSubmenu(user, 'Place')).toHaveLength(1);
      expect(screen.getByRole('menuitem', { name: 'Also show on…' })).toBeVisible();
      expect(screen.queryByRole('menuitem', { name: 'Move to…' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Remove from this panel' })).toBeNull();
    });

    /**
     * What a Priority, a Type or a Panel condition sends, and what its
     * checkboxes offer, is worked out here; that any of them actually gathers
     * or excludes an item is settled against items and filings alone in
     * packages/shared/tests/unit/domain/filters.test.ts.
     */
    it('sends a Priority condition’s chosen levels', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Priority');
      await pick(user, 'Priority', 'High');
      await pick(user, 'Priority', 'Normal');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({
            panelId: 'due',
            sets: [[[{ field: 'priority', values: ['high', 'normal'] }]]],
          }),
        }),
      );
    });

    it('sends a Panel condition’s chosen panels, offered only from the workspace’s items panels', async () => {
      const project = aPanel('project', 'Project Falcon');
      const due = aFilter('due', 'Due soon');
      const { mutate, user } = showBoard({
        panels: [due],
        panelsInWorkspace: [due, project],
      });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Panel');
      // Never a Filter - not itself, and not any other: nothing is ever filed
      // onto one ("Filter a Filter panel by panel, and name the Filters a
      // panel's deletion affects", issue 465).
      await openList(user, 'Panel');
      expect(screen.queryByRole('checkbox', { name: 'Due soon' })).toBeNull();
      await user.click(screen.getByRole('checkbox', { name: 'Project Falcon' }));
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({
            panelId: 'due',
            sets: [[[{ field: 'panel', values: ['project'] }]]],
          }),
        }),
      );
    });

    /**
     * That an exclusion matches what it should is settled in
     * packages/shared/tests/unit/domain/filters.test.ts; what is worked out here is that every
     * values card offers the choice, opens on *is*, and sends what was chosen
     * ("Include or exclude a Filter panel condition's values...", issue 908).
     */
    it.each(['Priority', 'Panel', 'Dashboard', 'Status'])(
      'opens a new %s card on is, and offers is not beside it',
      async (field) => {
        const { user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

        await choose(user, 'Due soon', 'Filter…');
        await addCondition(user, field);

        const operator = screen.getByRole('combobox', { name: `${field} is or is not` });
        expect(operator).toHaveValue('is');
        expect(within(operator).getByRole('option', { name: 'is not' })).toBeVisible();
      },
    );

    it('opens a stored exclusion on is not', async () => {
      const { user } = showBoard({
        panels: [aFilter('due', 'Due soon', [{ field: 'priority', values: ['low'], exclude: true }])],
      });

      await choose(user, 'Due soon', 'Filter…');

      expect(await screen.findByRole('combobox', { name: 'Priority is or is not' })).toHaveValue('not');
    });

    it('sends the exclusion and the value ticked once is not is chosen', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Priority');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Priority is or is not' }), 'is not');
      await pick(user, 'Priority', 'Low');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({
            sets: [[[{ field: 'priority', values: ['low'], exclude: true }]]],
          }),
        }),
      );
    });

    it('offers a Status card To do and In progress but not Done or Waiting for reply, and sends what is ticked', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Status');
      await openList(user, 'Status');
      expect(screen.getByRole('checkbox', { name: 'To do' })).toBeVisible();
      expect(screen.getByRole('checkbox', { name: 'In progress' })).toBeChecked();
      expect(screen.queryByRole('checkbox', { name: 'Waiting for reply' })).toBeNull();
      expect(screen.queryByRole('checkbox', { name: 'Done' })).toBeNull();
      await user.click(screen.getByRole('checkbox', { name: 'To do' }));
      await user.click(screen.getByRole('checkbox', { name: 'In progress' }));
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({ sets: [[[{ field: 'status', values: ['to_do'] }]]] }),
        }),
      );
    });

    it('adds a Waiting condition that reads is, switches to is not, and saves it with no values', async () => {
      const { mutate, user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await addCondition(user, 'Waiting');
      expect(await screen.findByRole('combobox', { name: 'Waiting is or is not' })).toHaveValue('is');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Waiting is or is not' }), 'not');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_panel_filter',
          payload: expect.objectContaining({ sets: [[[{ field: 'waiting', exclude: true }]]] }),
        }),
      );
    });

    it('opens a Status stored before it took values with In progress ticked', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'Due soon', [{ field: 'status' }])] });

      await choose(user, 'Due soon', 'Filter…');

      await openList(user, 'Status');
      expect(screen.getByRole('checkbox', { name: 'In progress' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'To do' })).not.toBeChecked();
    });

    describe('a values card shows what it holds as chips and changes them from a list', () => {
      const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'];
      /** A Filter holding these conditions, in a Workspace of this many items Panels to choose from. */
      const withPanels = (count: number, conditions: FilterCondition[] = []) => {
        const filter = aFilter('due', 'Due soon', conditions);
        const named = NAMES.slice(0, count).map((name) => aPanel(`panel-${name}`, name));
        return showBoard({ panels: [filter], panelsInWorkspace: [filter, ...named] });
      };
      const chipsOf = () =>
        screen.queryAllByRole('button', { name: /^Take .* out$/ }).map((cross) => cross.getAttribute('aria-label'));

      it('adds a chip for a value ticked in the list, and sends it', async () => {
        const { mutate, user } = withPanels(2);

        await choose(user, 'Due soon', 'Filter…');
        await addCondition(user, 'Panel');
        await pick(user, 'Panel', 'Bravo');

        expect(chipsOf()).toEqual(['Take Bravo out']);
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(mutate).toHaveBeenCalledWith(
          expect.objectContaining({
            payload: expect.objectContaining({ sets: [[[{ field: 'panel', values: ['panel-Bravo'] }]]] }),
          }),
        );
      });

      it('closes the list on Escape without closing the Filter, and hands focus back to its button', async () => {
        const { user } = withPanels(2, [{ field: 'panel', values: [] }]);

        await choose(user, 'Due soon', 'Filter…');
        const trigger = await screen.findByRole('button', { name: '+ Panel' });
        trigger.focus();
        await user.keyboard('{Enter}');
        await screen.findAllByRole('checkbox');
        await user.keyboard('{Tab}{ }');
        expect(chipsOf().length).toBe(1);
        await user.keyboard('{Escape}');

        expect(screen.queryAllByRole('checkbox')).toEqual([]);
        expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
        expect(trigger).toHaveFocus();
      });

      it('takes the chip away and unticks the value when its own cross is pressed', async () => {
        const { user } = withPanels(2, [{ field: 'panel', values: ['panel-Alpha', 'panel-Bravo'] }]);

        await choose(user, 'Due soon', 'Filter…');
        await user.click(await screen.findByRole('button', { name: 'Take Alpha out' }));

        expect(chipsOf()).toEqual(['Take Bravo out']);
        await openList(user, 'Panel');
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
        expect(screen.getByRole('checkbox', { name: 'Bravo' })).toBeChecked();
      });

      it('takes the chip away when its value is unticked in the list', async () => {
        const { user } = withPanels(2, [{ field: 'panel', values: ['panel-Alpha'] }]);

        await choose(user, 'Due soon', 'Filter…');
        await openList(user, 'Panel');
        await user.click(screen.getByRole('checkbox', { name: 'Alpha' }));

        expect(chipsOf()).toEqual([]);
      });

      it('shows no chip and offers no checkbox for a Panel since deleted', async () => {
        const { user } = withPanels(2, [{ field: 'panel', values: ['panel-gone', 'panel-Alpha'] }]);

        await choose(user, 'Due soon', 'Filter…');
        await screen.findByRole('button', { name: 'Take Alpha out' });
        await openList(user, 'Panel');

        expect(chipsOf()).toEqual(['Take Alpha out']);
        expect(screen.getAllByRole('checkbox')).toHaveLength(2);
      });

      it.each([
        { situation: 'six Panels', count: 6, searchable: false },
        { situation: 'seven Panels', count: 7, searchable: true },
      ])('offers a search box for $situation: $searchable', async ({ count, searchable }) => {
        const { user } = withPanels(count, [{ field: 'panel', values: [] }]);

        await choose(user, 'Due soon', 'Filter…');
        await openList(user, 'Panel');

        expect(screen.getAllByRole('checkbox')).toHaveLength(count);
        expect(screen.queryByRole('searchbox') !== null).toBe(searchable);
      });

      it('narrows the list to the names containing what is typed, and says so when none do', async () => {
        const { user } = withPanels(7, [{ field: 'panel', values: [] }]);

        await choose(user, 'Due soon', 'Filter…');
        await openList(user, 'Panel');
        await user.type(screen.getByRole('searchbox'), 'ho');
        expect(screen.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)).toEqual(['Echo']);

        await user.clear(screen.getByRole('searchbox'));
        await user.type(screen.getByRole('searchbox'), 'zzz');
        expect(screen.queryAllByRole('checkbox')).toEqual([]);
        expect(screen.getByText('No match.')).toBeVisible();
      });

      describe('Panels are listed under their Dashboard, in the order its board draws them', () => {
        const ANNA = aPanel('anna', 'Anna');
        const FALCON = aPanel('falcon', 'Project Falcon');
        const PAPERS = { ...aPanel('papers', 'Papers'), dashboardId: 'research' };
        const MORE = ['Reading', 'Talks', 'Grants', 'Teaching'].map((name) => ({ ...aPanel(name, name), dashboardId: 'research' }));
        const DUE = aFilter('due', 'Due soon', [{ field: 'panel', values: [] }]);
        /** Today's board draws Anna before Project Falcon, which was made first. */
        const LAYOUT = aLayout('layout-today', ['anna', 'falcon', 'due']);
        const board = () =>
          showBoard({
            panels: [DUE, FALCON, ANNA],
            panelsInWorkspace: [DUE, FALCON, ANNA, PAPERS, ...MORE],
            dashboards: [DASHBOARD, RESEARCH],
            layouts: [LAYOUT],
          });
        const listed = () => screen.getAllByRole('checkbox').map((box) => box.parentElement?.textContent);

        it('lists each Dashboard’s Panels under its name, Dashboards in tab order and Panels in board order, never a Filter', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await openList(user, 'Panel');

          expect(listed()).toEqual(['Anna', 'Project Falcon', 'Papers', 'Reading', 'Talks', 'Grants', 'Teaching']);
          const list = screen.getAllByRole('checkbox')[0]!.closest('[role="dialog"]') as HTMLElement;
          expect(within(list).getByText('Today')).toBeVisible();
          expect(within(list).getByText('Research')).toBeVisible();
        });

        it('keeps all of a Dashboard’s Panels when its name is searched', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await openList(user, 'Panel');
          await user.type(screen.getByRole('searchbox'), 'resea');

          expect(listed()).toEqual(['Papers', 'Reading', 'Talks', 'Grants', 'Teaching']);
          await user.clear(screen.getByRole('searchbox'));
          await user.type(screen.getByRole('searchbox'), 'toda');
          expect(listed()).toEqual(['Anna', 'Project Falcon']);
        });

        it('names the Panel and its Dashboard on a chosen Panel’s chip', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await pick(user, 'Panel', 'Papers');

          const chip = screen.getByRole('button', { name: 'Take Papers out' }).parentElement!;
          expect(chip).toHaveTextContent(/Papers\s*·\s*Research/);
        });
      });

      describe('a Dashboard condition is offered once, its values chosen from the Workspace’s Dashboards', () => {
        const FILTER = aFilter('due', 'Due soon');
        const board = (panels: Panel[] = [FILTER]) =>
          showBoard({ panels, panelsInWorkspace: panels, dashboards: [DASHBOARD, RESEARCH, PERSONAL] });

        it('offers Dashboard on a row’s + Or… menu until the row has one, and not again', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await addCondition(user, 'Dashboard');
          await user.click(await screen.findByRole('button', { name: '+ Or… to row 1' }));

          expect(screen.queryByRole('menuitem', { name: 'Dashboard' })).toBeNull();
          expect(screen.getByRole('menuitem', { name: 'Panel' })).toBeVisible();
        });

        it('lists every Dashboard in tab order, with no All items', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await addCondition(user, 'Dashboard');
          await openList(user, 'Dashboard');

          expect(screen.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)).toEqual([
            'Today',
            'Research',
            'Personal',
          ]);
          expect(screen.queryByRole('checkbox', { name: /all items/i })).toBeNull();
        });

        it('names a chosen Dashboard on its chip alone, struck through under is not', async () => {
          const { user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await addCondition(user, 'Dashboard');
          await pick(user, 'Dashboard', 'Research');
          const chip = screen.getByRole('button', { name: 'Take Research out' }).parentElement!;
          expect(chip).toHaveTextContent(/^Research×$/);
          expect(within(chip).getByText('Research')).not.toHaveClass('line-through');

          await user.selectOptions(screen.getByRole('combobox', { name: 'Dashboard is or is not' }), 'is not');
          expect(within(chip).getByText('Research')).toHaveClass('line-through');
        });

        it('sends what was chosen', async () => {
          const { mutate, user } = board();

          await choose(user, 'Due soon', 'Filter…');
          await addCondition(user, 'Dashboard');
          await user.selectOptions(screen.getByRole('combobox', { name: 'Dashboard is or is not' }), 'is not');
          await pick(user, 'Dashboard', 'Personal');
          await user.click(screen.getByRole('button', { name: 'Save' }));
          expect(mutate).toHaveBeenCalledWith(
            expect.objectContaining({
              name: 'set_panel_filter',
              payload: expect.objectContaining({
                sets: [[[{ field: 'dashboard', values: ['personal'], exclude: true }]]],
              }),
            }),
          );
        });

        it('opens a stored Dashboard condition as saved', async () => {
          const stored = aFilter('due', 'Due soon', [{ field: 'dashboard', values: ['personal'], exclude: true }]);
          const { user } = board([stored]);

          await choose(user, 'Due soon', 'Filter…');

          expect(await screen.findByRole('combobox', { name: 'Dashboard is or is not' })).toHaveValue('not');
          expect(screen.getByRole('button', { name: 'Take Personal out' })).toBeVisible();
        });
      });
    });

    it('offers Due date, Priority, Panel, Dashboard, Status, Waiting and Agent running on its add menu, and no Type', async () => {
      const { user } = showBoard({ panels: [aFilter('due', 'Due soon')] });

      await choose(user, 'Due soon', 'Filter…');
      await user.click(await screen.findByRole('button', { name: '+ And…' }));

      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual([
        'Due date',
        'Priority',
        'Panel',
        'Dashboard',
        'Status',
        'Waiting',
        'Agent running',
      ]);
    });

    it('reads a Priority and a Due date condition back on hover', async () => {
      showBoard({
        panels: [aFilter('due', 'Due soon', [{ field: 'priority', values: ['high'] }, DUE_TODAY])],
      });

      const due = await screen.findByRole('region', { name: 'Due soon' });
      expect(
        within(due).getByRole('img', { name: 'Shows priority is high and due today or overdue' }),
      ).toBeVisible();
    });
  });
});

/** Puts a Dashboard filter on the Dashboard these cases draw, where the board reads it from. */
function filterTheDashboard(fields: Partial<DashboardFilter>) {
  writeDashboardFilter(localStorage, DASHBOARD.id, { ...NO_DASHBOARD_FILTER, ...fields });
}

/** What a panel lists, as the text of its rows. */
function rowsOf(panelName: string) {
  const region = screen.getByRole('region', { name: panelName });
  return within(region)
    .queryAllByRole('listitem')
    .map((row) => row.textContent ?? '');
}

describe('Dashboards', () => {
  const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
  const vatHigh = { ...anItem(ID(1), 'VAT return'), priority: 'high' as const };
  const vatLow = { ...anItem(ID(2), 'VAT refund'), priority: 'low' as const };
  const rentHigh = { ...anItem(ID(3), 'Pay the rent'), priority: 'high' as const };
  const FILED = [
    { panelId: 'falcon', itemId: ID(1), position: 0 },
    { panelId: 'falcon', itemId: ID(2), position: 1 },
    { panelId: 'falcon', itemId: ID(3), position: 2 },
  ];

  const ITEMS = [vatHigh, vatLow, rentHigh];
  /** A Panel of items holding all three Items, a Filter, and a Panel of items holding none. */
  const ALL_PANELS = [
    aPanel('falcon', 'Project Falcon'),
    aFilter('highs', 'The highs', [PRIORITY_HIGH]),
    aPanel('reading', 'To read'),
  ];

  function aFilteredBoard(more: Parameters<typeof showBoard>[0] = {}) {
    return showBoard({
      panels: ALL_PANELS,
      items: ITEMS,
      filings: FILED,
      ...more,
    });
  }

  describe('a Dashboard filter shows, on every panel of items and Filter panel, only the Items meeting its conditions', () => {
    it('narrows a panel of items, a Filter panel and each header count', async () => {
      filterTheDashboard({ text: 'vat' });
      aFilteredBoard();

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(rowsOf('Project Falcon')).toEqual([
        expect.stringContaining('VAT return'),
        expect.stringContaining('VAT refund'),
      ]);
      // A Filter panel shows the intersection of its own conditions and the Dashboard's.
      expect(rowsOf('The highs')).toEqual([expect.stringContaining('VAT return')]);
      expect(within(handleOf('Project Falcon')).getByText('2')).toBeVisible();
      expect(within(handleOf('The highs')).getByText('1')).toBeVisible();
    });

    it.each([
      { situation: 'a panel of items with nothing matching', hidden: 'Elsewhere' },
      { situation: 'a panel of items that held nothing before the filter', hidden: 'To read' },
    ])('does not draw $situation', async ({ hidden }) => {
      filterTheDashboard({ text: 'vat' });
      aFilteredBoard({
        panels: [...ALL_PANELS, aPanel('elsewhere', 'Elsewhere')],
        items: [...ITEMS, anItem(ID(4), 'Water bill')],
        filings: [...FILED, { panelId: 'elsewhere', itemId: ID(4), position: 0 }],
      });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.queryByRole('region', { name: hidden })).toBeNull();
    });

    it.each([
      { situation: 'one of its cards holds an Item that matches', cards: [{ panelId: 'plan', itemId: ID(1) }, { panelId: 'plan', itemId: ID(2) }], shown: true, said: null },
      { situation: 'no card holds an Item that matches', cards: [{ panelId: 'plan', itemId: ID(4) }], shown: false, said: '1 panel hidden' },
      { situation: 'the cards were not read at all', cards: undefined, shown: true, said: null },
      { situation: 'it has no card', cards: [], shown: false, said: '1 panel hidden' },
    ])('draws a whiteboard Panel only while a card of it holds an Item the filter lets through: $situation', async ({ cards, shown, said }) => {
      filterTheDashboard({ text: 'vat' });
      aFilteredBoard({
        panels: [aPanel('falcon', 'Project Falcon'), aWhiteboard('plan', 'Plan')],
        items: [...ITEMS, anItem(ID(4), 'Water bill')],
        boardCards: cards,
      });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.queryByRole('region', { name: 'Plan' }) !== null).toBe(shown);
      if (said) expect(screen.getByRole('status')).toHaveTextContent(said);
    });

    it('draws a board whose Done holds a matching Item finished in the last day, and still hides a list holding only that', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-22T09:00:00.000Z'));
      try {
        filterTheDashboard({ text: 'vat' });
        const finishedVat = { ...anItem(ID(4), 'VAT filed'), completedAt: '2026-11-22T08:00:00.000Z' };
        aFilteredBoard({
          panels: [{ ...aPanel('boardy', 'As a board'), view: 'board' }, aPanel('listy', 'As a list'), aPanel('falcon', 'Project Falcon')],
          items: [...ITEMS, finishedVat],
          filings: [...FILED, { panelId: 'boardy', itemId: ID(4), position: 0 }, { panelId: 'listy', itemId: ID(4), position: 0 }],
        });

        await screen.findByRole('region', { name: 'Project Falcon' });
        expect(screen.getByRole('region', { name: 'As a board' })).toBeTruthy();
        expect(screen.queryByRole('region', { name: 'As a list' })).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('draws a Filter panel only where its own conditions and the Dashboard filter have Items in common', async () => {
      filterTheDashboard({ priorities: ['low'] });
      aFilteredBoard({ panels: [aPanel('falcon', 'Project Falcon'), aFilter('highs', 'The highs', [PRIORITY_HIGH])] });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.queryByRole('region', { name: 'The highs' })).toBeNull();
    });

    it('draws every panel exactly as unfiltered where no condition is set, with no count', async () => {
      aFilteredBoard();

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(rowsOf('Project Falcon')).toHaveLength(3);
      expect(rowsOf('The highs')).toHaveLength(2);
      expect(screen.getByRole('region', { name: 'To read' })).toBeVisible();
      expect(screen.queryByText(/hidden/)).toBeNull();
    });

    it('reads attachments off the Items, and shows Items that hold one', async () => {
      filterTheDashboard({ attachments: 'with' });
      aFilteredBoard({ attachments: [{ itemId: ID(3) } as Attachment] });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(rowsOf('Project Falcon')).toEqual([expect.stringContaining('Pay the rent')]);
    });
  });

  describe('Agent running shows only the Items with an open run', () => {
    const runOn = (n: number, status: AgentRun['status'] = 'working') => ({ itemId: ID(n), status }) as AgentRun;

    it('narrows a panel of items and a Filter panel, meeting its own conditions too, to Items with a run', async () => {
      filterTheDashboard({ agentRunning: true });
      aFilteredBoard({ agentRuns: [runOn(2), runOn(3, 'failed')] });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(rowsOf('Project Falcon')).toEqual([
        expect.stringContaining('VAT refund'),
        expect.stringContaining('Pay the rent'),
      ]);
      // The highs are 1 and 3; only 3 has a run.
      expect(rowsOf('The highs')).toEqual([expect.stringContaining('Pay the rent')]);
      expect(within(handleOf('Project Falcon')).getByText('2')).toBeVisible();
      expect(within(handleOf('The highs')).getByText('1')).toBeVisible();
    });

    it('draws no panel where nothing has a run', async () => {
      filterTheDashboard({ agentRunning: true });
      aFilteredBoard();

      expect(await screen.findByText('No panel has an item matching the filter.')).toBeVisible();
      expect(screen.queryAllByRole('region')).toEqual([]);
    });

    it('follows a run as it starts and finishes', async () => {
      filterTheDashboard({ agentRunning: true });
      const { redrawnWithRuns } = aFilteredBoard({ agentRuns: [runOn(1)] });
      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(rowsOf('Project Falcon')).toEqual([expect.stringContaining('VAT return')]);

      redrawnWithRuns([runOn(1), runOn(2, 'starting')]);
      expect(rowsOf('Project Falcon')).toHaveLength(2);

      redrawnWithRuns([]);
      expect(screen.queryByRole('region', { name: 'Project Falcon' })).toBeNull();
    });
  });

  describe('what is drawn follows the Items as they change', () => {
    it('drops an Item that stops matching and shows one that starts to', async () => {
      filterTheDashboard({ text: 'vat' });
      const { redrawnWithItems } = aFilteredBoard();
      await screen.findByRole('region', { name: 'Project Falcon' });

      redrawnWithItems([{ ...vatHigh, title: 'Tax return' }, vatLow, { ...rentHigh, title: 'VAT rent' }]);

      expect(rowsOf('Project Falcon')).toEqual([
        expect.stringContaining('VAT refund'),
        expect.stringContaining('VAT rent'),
      ]);
    });

    it('shows an Item that comes to hold an attachment, and the panel it is on with it', async () => {
      filterTheDashboard({ attachments: 'with' });
      const { redrawnWithItems } = aFilteredBoard();
      await screen.findByText('No panel has an item matching the filter.');

      redrawnWithItems([vatHigh, vatLow, rentHigh], [{ itemId: ID(2) } as Attachment]);

      expect(rowsOf('Project Falcon')).toEqual([expect.stringContaining('VAT refund')]);
    });

    it('takes a panel away when its only matching Item stops matching, and counts it', async () => {
      filterTheDashboard({ text: 'refund' });
      const { redrawnWithItems } = aFilteredBoard();
      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.getByText('2 panels hidden')).toBeVisible();

      redrawnWithItems([vatHigh, { ...vatLow, title: 'VAT rebate' }, rentHigh]);

      expect(screen.queryByRole('region', { name: 'Project Falcon' })).toBeNull();
      expect(screen.getByText('No panel has an item matching the filter.')).toBeVisible();
    });

    it('brings a panel back when an Item on it comes to match, and the count goes down', async () => {
      filterTheDashboard({ text: 'rebate' });
      const { redrawnWithItems } = aFilteredBoard();
      await screen.findByText('No panel has an item matching the filter.');
      expect(screen.getByText('3 panels hidden')).toBeVisible();

      redrawnWithItems([vatHigh, { ...vatLow, title: 'VAT rebate' }, rentHigh]);

      expect(rowsOf('Project Falcon')).toEqual([expect.stringContaining('VAT rebate')]);
      expect(screen.getByText('2 panels hidden')).toBeVisible();
    });
  });

  describe('the bar says how many panels the filter hid', () => {
    it('says nothing where no panel is hidden', async () => {
      filterTheDashboard({ text: 'vat' });
      aFilteredBoard({ panels: [aPanel('falcon', 'Project Falcon')] });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.queryByText(/hidden/)).toBeNull();
    });

    it.each([
      { situation: 'one panel', panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')], said: '1 panel hidden' },
      { situation: 'two panels', panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read'), aPanel('elsewhere', 'Elsewhere')], said: '2 panels hidden' },
    ])('says $said where the filter hid $situation', async ({ panels, said }) => {
      filterTheDashboard({ text: 'vat' });
      aFilteredBoard({ panels });

      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.getByText(said)).toBeVisible();
    });

    it('says so on the board, with the count, where the filter hid every panel', async () => {
      filterTheDashboard({ text: 'zzz' });
      aFilteredBoard();

      expect(await screen.findByText('No panel has an item matching the filter.')).toBeVisible();
      expect(screen.getByText('3 panels hidden')).toBeVisible();
    });

    it('keeps the invitation, and says no count, on a dashboard with no panels', async () => {
      filterTheDashboard({ text: 'vat' });
      showBoard({ panels: [] });

      expect(await screen.findByText('This Dashboard has no Panels yet')).toBeVisible();
      expect(screen.queryByText(/hidden/)).toBeNull();
      expect(screen.queryByText('No panel has an item matching the filter.')).toBeNull();
    });
  });

  describe('the panels left in a row share it in their proportions', () => {
    const SHARES_3_3_6: Layout = {
      ...aLayout('wide', []),
      rows: [
        {
          height: null,
          cells: [
            { panelId: 'falcon', span: 3 },
            { panelId: 'reading', span: 3 },
            { panelId: 'highs', span: 6 },
          ],
        },
        { height: null, cells: [{ panelId: 'notes', span: 12 }] },
      ],
    };

    it('draws 1 : 2 where the first of 3 : 3 : 6 is hidden, and no row for panels all hidden', async () => {
      filterTheDashboard({ priorities: ['high'] });
      showBoard({
        panels: [
          aPanel('falcon', 'Project Falcon'),
          aPanel('reading', 'To read'),
          aFilter('highs', 'The highs', [PRIORITY_HIGH]),
          aPanel('notes', 'Notes'),
        ],
        layouts: [SHARES_3_3_6],
        items: [vatHigh, rentHigh, vatLow],
        filings: [
          { panelId: 'falcon', itemId: ID(2), position: 0 },
          { panelId: 'reading', itemId: ID(1), position: 0 },
        ],
      });

      await screen.findByRole('region', { name: 'To read' });
      expect(screen.queryByRole('region', { name: 'Project Falcon' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
      const rows = [...document.querySelectorAll<HTMLElement>('[data-panel-row]')];
      expect(rows).toHaveLength(1);
      const shares = [...rows[0]!.style.gridTemplateColumns.matchAll(/minmax\(240px, ([\d.]+)fr\)/g)].map((m) =>
        Number(m[1]),
      );
      expect(shares).toHaveLength(2);
      expect(shares[1]! / shares[0]!).toBeCloseTo(2);
    });

    it('keeps a panel mounted when the row above it is hidden', async () => {
      filterTheDashboard({ text: 'vat' });
      const { redrawnWithItems } = showBoard({
        panels: [aPanel('reading', 'To read'), aPanel('falcon', 'Project Falcon')],
        layouts: [
          {
            ...aLayout('wide', []),
            rows: [
              { height: null, cells: [{ panelId: 'reading', span: 12 }] },
              { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
            ],
          },
        ],
        items: [vatHigh, vatLow],
        filings: [
          { panelId: 'reading', itemId: ID(1), position: 0 },
          { panelId: 'falcon', itemId: ID(2), position: 0 },
        ],
      });
      const falcon = await screen.findByRole('region', { name: 'Project Falcon' });

      redrawnWithItems([{ ...vatHigh, title: 'Tax return' }, vatLow]);

      expect(screen.queryByRole('region', { name: 'To read' })).toBeNull();
      // The same element, not a new one: a remount would drop what was typed into it.
      expect(screen.getByRole('region', { name: 'Project Falcon' })).toBe(falcon);
    });
  });

  describe('while filtered, nothing about the arrangement can change', () => {
    const SIDE_BY_SIDE = [aLayout('wide', ['falcon', 'reading'])];
    const TWO = [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')];
    const BOTH_MATCHING = {
      items: [vatHigh, vatLow],
      filings: [
        { panelId: 'falcon', itemId: ID(1), position: 0 },
        { panelId: 'reading', itemId: ID(2), position: 0 },
      ],
    };

    it('offers a line between two panels where the board is not filtered', async () => {
      showBoard({ panels: TWO, layouts: SIDE_BY_SIDE });
      await screen.findByRole('region', { name: 'Project Falcon' });
      expect(screen.getAllByTestId('column-line')).toHaveLength(1);
    });

    it('offers no line between two panels, and a header drag sends nothing', async () => {
      filterTheDashboard({ text: 'vat' });
      const { mutate } = showBoard({ panels: TWO, layouts: SIDE_BY_SIDE, ...BOTH_MATCHING });
      await screen.findByRole('region', { name: 'Project Falcon' });

      expect(screen.queryAllByTestId('column-line')).toHaveLength(0);
      dragTo('Project Falcon', { x: 500, y: 150 });

      expect(mutate).not.toHaveBeenCalled();
    });

    it('says to clear the dashboard filter where a panel is moved to another dashboard', async () => {
      filterTheDashboard({ text: 'vat' });
      showBoard({ dashboards: [DASHBOARD, RESEARCH], items: [vatHigh], filings: [{ panelId: 'falcon', itemId: ID(1), position: 0 }] });
      await screen.findByRole('region', { name: 'Project Falcon' });

      openMenu('Project Falcon');

      expect(
        await screen.findByRole('menuitem', {
          name: 'Move to another dashboard: Clear the dashboard filter to move a panel',
        }),
      ).toHaveAttribute('aria-disabled', 'true');
    });
  });
});

describe('Panels', () => {
  describe('while a panel is in the air every panel is its header alone and every row a header tall', () => {
    const BART = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
    const TALL = {
      ...aLayout('laptop', ['falcon']),
      rows: [
        { height: 600, cells: [{ panelId: 'falcon', span: 6 }, { panelId: 'notes', span: 6 }] },
        { height: null, cells: [{ panelId: 'due', span: 6 }, { panelId: 'reading', span: 6 }] },
      ],
    };
    const board = (extra: Parameters<typeof showBoard>[0] = {}) =>
      showBoard({
        panels: [
          aPanel('falcon', 'Project Falcon'),
          aPanel('notes', 'Notes'),
          aFilter('due', 'Due today', [DUE_TODAY]),
          aPanel('reading', 'To read'),
        ],
        layouts: [TALL],
        items: [BART],
        filings: [{ panelId: 'falcon', itemId: BART.id, position: 0 }],
        ...extra,
      });
    const regions = () => screen.getAllByRole('region');
    const rowStyles = () =>
      [...document.querySelectorAll<HTMLElement>('[data-panel-row]')].map((row) => row.style);
    const pickUp = (name: string) =>
      fireEvent.pointerDown(handleOf(name), { button: 0, pointerId: 1, pointerType: 'mouse' });

    it('draws each kind of panel as its header alone, the one in hand too, and the rows as tall as a header', () => {
      board();
      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).getAllByRole('listitem')).toHaveLength(1);
      expect(rowStyles()[0]!.height).toBe('600px');

      pickUp('To read');

      for (const region of regions()) {
        expect(within(region).queryAllByRole('listitem')).toHaveLength(0);
        notShown(within(region).queryByText(NOTHING_FILED_HERE));
        notShown(within(region).queryByText('Some prose'));
        expect(within(region).queryByRole('textbox')).toBeNull();
        expect(within(region).getByRole('heading', { level: 3 })).toBeVisible();
      }
      expect(screen.getByRole('region', { name: 'To read' }).className).toContain('opacity-40');
      for (const style of rowStyles()) {
        expect(style.height).toBe('');
        expect(style.minHeight).toBe('');
      }
    });

    // Hidden rather than unmounted: absent from the page, still held by it.
    const notShown = (element: HTMLElement | null) => {
      if (element) expect(element).not.toBeVisible();
    };

    it.each([
      { situation: 'dropped on the board', end: () => fireEvent.pointerUp(window, { pointerId: 1 }) },
      { situation: 'abandoned with Escape', end: () => fireEvent.keyDown(window, { key: 'Escape' }) },
      { situation: 'taken back by the browser', end: () => fireEvent.pointerCancel(window, { pointerId: 1 }) },
    ])('opens everything again when it is $situation', ({ end }) => {
      board();
      pickUp('To read');
      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).queryAllByRole('listitem')).toHaveLength(0);

      end();

      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).getAllByRole('listitem')).toHaveLength(1);
      expect(rowStyles()[0]!.height).toBe('600px');
      expect(rowStyles()[1]!.minHeight).toBe(`${MIN_ROW_HEIGHT}px`);
    });

    it('opens the board it left when the panel is dropped on another dashboard’s tab', () => {
      board({ dashboards: [DASHBOARD, RESEARCH] });
      aTabElement(RESEARCH.id, { left: 0, right: 100, top: 0, bottom: 30 });
      pickUp('To read');
      layOut();

      fireEvent.pointerUp(window, { pointerId: 1, clientX: 50, clientY: 15 });

      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).getAllByRole('listitem')).toHaveLength(1);
      expect(rowStyles()[0]!.height).toBe('600px');
    });

    it('opens without a fuss when the panel in hand was deleted in another tab', () => {
      const { redrawnWith } = board();
      pickUp('To read');
      redrawnWith([aPanel('falcon', 'Project Falcon')]);

      expect(() => fireEvent.keyDown(window, { key: 'Escape' })).not.toThrow();

      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).getAllByRole('listitem')).toHaveLength(1);
    });

    it.each([
      { situation: 'the line under a row', take: () => dragRowLine(0, 100, false) },
      { situation: 'the line between two panels', take: () => dragColumnLine(0, ONE_COLUMN) },
    ])('collapses nothing while $situation is taken and moved', ({ take }) => {
      board();
      // A column drag ends on its own pointer-up; the row line is left in hand.
      take();

      for (const name of ['Project Falcon', 'Notes', 'To read']) {
        expect(screen.getByRole('region', { name })).toBeVisible();
      }
      expect(within(screen.getByRole('region', { name: 'Project Falcon' })).getAllByRole('listitem')).toHaveLength(1);
    });
  });
});

describe('Panels', () => {
  describe('a whole row is moved by a grip at its left edge', () => {
    const THREE_ROWS: Layout = {
      ...aLayout('laptop', ['falcon']),
      rows: [
        { height: 300, cells: [{ panelId: 'falcon', span: 12 }] },
        { height: null, cells: [{ panelId: 'notes', span: 4 }, { panelId: 'due', span: 8 }] },
        { height: 150, cells: [{ panelId: 'reading', span: 12 }] },
      ],
    };
    const board = (extra: Parameters<typeof showBoard>[0] = {}) =>
      showBoard({
        panels: [
          aPanel('falcon', 'Project Falcon'),
          aPanel('notes', 'Notes'),
          aPanel('due', 'Due'),
          aPanel('reading', 'To read'),
        ],
        layouts: [THREE_ROWS],
        ...extra,
      });
    const grips = () => screen.queryAllByTestId('row-grip');
    /** Takes the grip of row `at` the way a mouse does, then measures the collapsed board. */
    const take = (at: number) => {
      fireEvent.pointerDown(grips()[at]!, { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
    };
    /** The middles of the rows `layOut` draws: 50, 172 and 294. */
    const ROW_MIDDLE = [50, 172, 294];
    const moveTo = (y: number) =>
      fireEvent.pointerMove(boardEl(), { pointerId: 1, clientX: 300, clientY: y });

    it('is offered on every row, and picks the row up as a Panel is picked up', () => {
      board();
      expect(grips()).toHaveLength(3);

      take(2);

      expect(screen.getByRole('region', { name: 'To read' }).className).toContain('opacity-40');
      expect(screen.getByRole('region', { name: 'Project Falcon' }).className).not.toContain('opacity-40');
    });

    it('collapses every Panel to its header and every row to a header tall', () => {
      board();
      expect(document.querySelector<HTMLElement>('[data-panel-row]')!.style.height).toBe('300px');

      take(0);

      for (const row of document.querySelectorAll<HTMLElement>('[data-panel-row]')) {
        expect(row.style.height).toBe('');
        expect(row.style.minHeight).toBe('');
      }
    });

    it('draws every Panel of the lifted row as lifted, and the others as they are', () => {
      board();

      take(1);

      expect(screen.getByRole('region', { name: 'Notes' }).className).toContain('opacity-40');
      expect(screen.getByRole('region', { name: 'Due' }).className).toContain('opacity-40');
      expect(screen.getByRole('region', { name: 'Project Falcon' }).className).not.toContain('opacity-40');
    });

    it('moves the row between the others as the pointer passes their middles, keeping its Panels together', () => {
      board();
      take(0);

      moveTo(ROW_MIDDLE[1]! - 10);
      expect(drawnLines()).toEqual([['falcon'], ['notes', 'due'], ['reading']]);

      moveTo(ROW_MIDDLE[1]! + 10);
      expect(drawnLines()).toEqual([['notes', 'due'], ['falcon'], ['reading']]);

      moveTo(ROW_MIDDLE[2]! + 10);
      expect(drawnLines()).toEqual([['notes', 'due'], ['reading'], ['falcon']]);
    });

    it('sends one save naming the new order, heights and shares travelling with their rows', () => {
      const { mutate } = board();
      take(0);
      moveTo(ROW_MIDDLE[1]! + 10);

      fireEvent.pointerUp(boardEl(), { pointerId: 1, clientX: 300, clientY: ROW_MIDDLE[1]! + 10 });

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(sentRows(mutate)).toEqual([['notes', 'due'], ['falcon'], ['reading']]);
      expect(sentHeights(mutate)).toEqual([null, 300, 150]);
      expect(sentSpans(mutate)).toEqual([[4, 8], [12], [12]]);
    });

    it('sends one save, not two, for a release inside the board that reaches the window as well', () => {
      const { mutate } = board();
      take(2);
      moveTo(10);

      fireEvent.pointerUp(boardEl(), { pointerId: 1, clientX: 300, clientY: 10 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 300, clientY: 10 });

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(sentRows(mutate)).toEqual([['reading'], ['falcon'], ['notes', 'due']]);
    });

    it('sends nothing for a row dropped where it started', () => {
      const { mutate } = board();
      take(1);
      moveTo(ROW_MIDDLE[2]! + 10);
      moveTo(ROW_MIDDLE[1]!);

      fireEvent.pointerUp(boardEl(), { pointerId: 1, clientX: 300, clientY: ROW_MIDDLE[1]! });

      expect(mutate).not.toHaveBeenCalled();
    });

    it.each([
      { situation: 'Escape', end: () => fireEvent.keyDown(window, { key: 'Escape' }) },
      { situation: 'the pointer cancelled', end: () => fireEvent.pointerCancel(window, { pointerId: 1 }) },
    ])('sends nothing and puts the rows back on $situation', ({ end }) => {
      const { mutate } = board();
      take(0);
      moveTo(ROW_MIDDLE[2]! + 10);
      expect(drawnLines()[2]).toEqual(['falcon']);

      end();

      expect(drawnLines()).toEqual([['falcon'], ['notes', 'due'], ['reading']]);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('is not dropped on a dashboard tab, which only a Panel can be', () => {
      const { mutate } = board({ dashboards: [DASHBOARD, RESEARCH] });
      aTabElement(RESEARCH.id, { left: 0, right: 100, top: -40, bottom: -10 });
      take(0);

      fireEvent.pointerUp(window, { pointerId: 1, clientX: 50, clientY: -20 });

      expect(mutate.mock.calls.some(([asked]) => asked.name === 'move_panel_to_dashboard')).toBe(false);
    });

    it('offers no grip at phone width', () => {
      screenIs(375);
      board();

      expect(grips()).toHaveLength(0);
    });

    it('offers no grip on a filtered dashboard', () => {
      filterTheDashboard({ text: 'bart' });
      board();

      expect(grips()).toHaveLength(0);
    });

    it('offers no grip while a Panel is in the air, and gives it back once it lands', () => {
      board();

      fireEvent.pointerDown(handleOf('To read'), { button: 0, pointerId: 1, pointerType: 'mouse' });
      expect(grips()).toHaveLength(0);

      fireEvent.pointerUp(window, { pointerId: 1 });
      expect(grips()).toHaveLength(3);
    });

    it('offers no grip while an Item is dragged to be filed, so no drop lands on it', () => {
      board();

      fireEvent.dragStart(window);
      expect(grips()).toHaveLength(0);

      fireEvent.dragEnd(window);
      expect(grips()).toHaveLength(3);
    });

    it.each([
      { situation: 'a touch', press: { button: 0, pointerType: 'touch' } },
      { situation: 'a right-click', press: { button: 2, pointerType: 'mouse' } },
    ])('picks nothing up on $situation', ({ press }) => {
      board();

      fireEvent.pointerDown(grips()[0]!, { pointerId: 1, ...press });

      expect(screen.getByRole('region', { name: 'Project Falcon' }).className).not.toContain('opacity-40');
      expect(grips()).toHaveLength(3);
    });
  });
});

describe('Dashboards', () => {
  /** What the board hands the Panel list, read the way the shell reads it. */
  function listed() {
    const { result } = renderHook(() => usePanelListing());
    return result;
  }
  /** Each row as the titles and counts the list would draw, `-` where there is no count. */
  const namesIn = (result: ReturnType<typeof listed>) =>
    result.current?.rows.filter((row): row is readonly PanelListEntry[] => !isListedSection(row)).map((row) => row.map((entry) => `${entry.title} ${entry.count ?? '-'}`));

  describe('the Panel list names each Panel the board draws, in reading order, with the count the board shows', () => {
    const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
    const four = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => aPanel(id, `Panel ${id}`));
    const rowsOfOneTwoAndFour: Layout = {
      id: 'laptop',
      tenantId: 'tenant',
      dashboardId: 'today',
      rows: [
        { height: null, cells: [{ panelId: 'a', span: 12 }] },
        {
          height: null,
          cells: [
            { panelId: 'b', span: 6 },
            { panelId: 'c', span: 6 },
          ],
        },
        { height: null, cells: ['d', 'e', 'f', 'g'].map((panelId) => ({ panelId, span: 3 })) },
      ],
    };

    it('lists the Panels row by row, left to right, each with its count', () => {
      screenIs(1280);
      const result = listed();
      showBoard({
        panels: four,
        layouts: [rowsOfOneTwoAndFour],
        items: [anItem(ID(1), 'One'), anItem(ID(2), 'Two')],
        filings: [
          { panelId: 'b', itemId: ID(1), position: 0 },
          { panelId: 'b', itemId: ID(2), position: 1 },
        ],
      });

      expect(namesIn(result)).toEqual([
        ['Panel a 0'],
        ['Panel b 2', 'Panel c 0'],
        ['Panel d 0', 'Panel e 0', 'Panel f 0', 'Panel g 0'],
      ]);
    });

    it('lists every Panel of a filtered Dashboard, marking those it leaves undrawn, each with its matching count', () => {
      screenIs(1280);
      const result = listed();
      filterTheDashboard({ text: 'vat' });
      showBoard({
        panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read'), aPanel('notes', 'Notes')],
        items: [anItem(ID(1), 'VAT return'), anItem(ID(2), 'VAT refund'), anItem(ID(3), 'Pay the rent')],
        filings: [
          { panelId: 'falcon', itemId: ID(1), position: 0 },
          { panelId: 'falcon', itemId: ID(2), position: 1 },
          { panelId: 'falcon', itemId: ID(3), position: 2 },
        ],
      });

      expect(namesIn(result)).toEqual([['Project Falcon 2', 'To read 0', 'Notes 0']]);
      expect(entriesIn(result.current?.rows ?? []).map((entry) => entry.hidden)).toEqual([false, true, true]);
    });

    it('follows a Panel added, renamed or deleted, as the next snapshot says', () => {
      screenIs(1280);
      const result = listed();
      const { redrawnWith } = showBoard({ panels: [aPanel('falcon', 'Project Falcon')] });
      expect(namesIn(result)).toEqual([['Project Falcon 0']]);

      redrawnWith([aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')]);
      expect(namesIn(result)).toEqual([['Project Falcon 0', 'To read 0']]);

      redrawnWith([aPanel('falcon', 'Falcon, renamed'), aPanel('reading', 'To read')]);
      expect(namesIn(result)).toEqual([['Falcon, renamed 0', 'To read 0']]);

      redrawnWith([aPanel('reading', 'To read')]);
      expect(namesIn(result)).toEqual([['To read 0']]);
    });

    it('says nothing once the board has left, rather than listing Panels that are gone', () => {
      screenIs(1280);
      const result = listed();
      const { unmount } = showBoard();
      expect(result.current).not.toBeNull();

      unmount();

      expect(result.current).toBeNull();
    });
  });

  describe('a click on a Panel in the list outlines that Panel briefly', () => {
    it('outlines the Panel it names, and only that one, until the moment is over', () => {
      vi.useFakeTimers();
      try {
        screenIs(1280);
        const result = listed();
        showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
        const cellOf = (name: string) => screen.getByRole('region', { name }).closest('[data-panel-cell]')!;

        act(() => result.current!.jumpTo('reading'));

        expect(cellOf('To read')).toHaveAttribute('data-jumped-to');
        expect(cellOf('Project Falcon')).not.toHaveAttribute('data-jumped-to');

        act(() => void vi.advanceTimersByTime(5000));

        expect(cellOf('To read')).not.toHaveAttribute('data-jumped-to');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('a jump leaves the Panel’s header in view, below the Dashboard filter bar that sticks to the top', () => {
    it('scrolls to the header minus the height of the bar, and to the header alone with no bar', () => {
      screenIs(1280);
      const result = listed();
      showBoard({ layouts: [aLayout('laptop', ['falcon', 'reading'])] });
      const scroller = screen.getByRole('region', { name: 'To read' }).closest<HTMLElement>('body > div')!;
      scroller.setAttribute('data-drag-scroll', 'dashboard');
      scroller.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
      const scrollTo = vi.fn();
      scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
      const header = screen.getByRole('region', { name: 'To read' }).closest('[data-panel-cell]')!.querySelector('header')!;
      header.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;

      act(() => result.current!.jumpTo('reading'));
      expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 400 }));

      const bar = document.createElement('div');
      bar.className = 'sticky top-0 z-20';
      bar.getBoundingClientRect = () => ({ height: 56 }) as DOMRect;
      scroller.appendChild(bar);

      act(() => result.current!.jumpTo('reading'));
      expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 344 }));
    });
  });
});

describe('Dashboards', () => {
  describe('Show on the undo bar brings the screen to an item, where it was moved to', () => {
    const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
    const vat = anItem(ID(1), 'VAT return');
    const rent = anItem(ID(2), 'Pay the rent');
    const FILED = [
      { panelId: 'falcon', itemId: ID(1), position: 0 },
      { panelId: 'falcon', itemId: ID(2), position: 1 },
    ];
    const rowOf = (title: string) => screen.getByText(title).closest<HTMLElement>('[data-item-id]')!;
    const cellOf = (name: string) => screen.getByRole('region', { name }).closest('[data-panel-cell]')!;
    const show = (itemId: string | string[], panelId = 'falcon', dashboardId = DASHBOARD.id) =>
      act(() => askToShow({ dashboardId, panelId, itemIds: [itemId].flat() }));

    beforeEach(() => {
      screenIs(1280);
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      localStorage.clear();
    });

    it('jumps to the panel and highlights the item’s row for a moment', () => {
      showBoard({ items: [vat, rent], filings: FILED, layouts: [aLayout('laptop', ['falcon', 'reading'])] });

      show(ID(2));

      expect(cellOf('Project Falcon')).toHaveAttribute('data-jumped-to');
      expect(rowOf('Pay the rent')).toHaveAttribute('data-shown');
      expect(rowOf('VAT return')).not.toHaveAttribute('data-shown');

      act(() => void vi.advanceTimersByTime(5000));

      expect(rowOf('Pay the rent')).not.toHaveAttribute('data-shown');
    });

    it('highlights every row of a moved selection, and no other', () => {
      showBoard({ items: [vat, rent, anItem(ID(3), 'Book the venue')], filings: [...FILED, { panelId: 'falcon', itemId: ID(3), position: 2 }] });

      show([ID(1), ID(3)]);

      expect(rowOf('VAT return')).toHaveAttribute('data-shown');
      expect(rowOf('Book the venue')).toHaveAttribute('data-shown');
      expect(rowOf('Pay the rent')).not.toHaveAttribute('data-shown');

      act(() => void vi.advanceTimersByTime(5000));

      expect(document.querySelector('[data-shown]')).toBeNull();
    });

    it('clears a dashboard filter that hides the row first, the way going to a panel does', () => {
      filterTheDashboard({ text: 'vat' });
      showBoard({ items: [vat, rent], filings: FILED });
      expect(screen.queryByText('Pay the rent')).toBeNull();

      show(ID(2));

      expect(isFiltering(readDashboardFilter(localStorage, DASHBOARD.id))).toBe(false);
      expect(rowOf('Pay the rent')).toHaveAttribute('data-shown');
    });

    it('clears a dashboard filter that hides the whole panel, whether or not the item is still on it', () => {
      filterTheDashboard({ text: 'vat' });
      showBoard({ items: [vat], filings: [FILED[0]!] });

      show(ID(2), 'reading');

      expect(isFiltering(readDashboardFilter(localStorage, DASHBOARD.id))).toBe(false);
      expect(cellOf('To read')).toHaveAttribute('data-jumped-to');
    });

    it('jumps to the panel with nothing highlighted where the item has been moved off it meanwhile', () => {
      showBoard({ items: [vat, rent], filings: [FILED[0]!] });

      show(ID(2));

      expect(cellOf('Project Falcon')).toHaveAttribute('data-jumped-to');
      expect(document.querySelector('[data-shown]')).toBeNull();
    });

    it('waits for the dashboard it names, and does nothing to this one', () => {
      showBoard({ items: [vat, rent], filings: FILED });

      show(ID(2), 'falcon', 'some-other-dashboard');

      expect(document.querySelector('[data-shown]')).toBeNull();
      expect(document.querySelector('[data-jumped-to]')).toBeNull();
    });
  });
});

describe('Dashboards', () => {
  describe('Find lands on an Item’s row of this Dashboard, outlined or focused, clearing a filter that hides it', () => {
    const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
    const vat = anItem(ID(1), 'VAT return');
    const rent = anItem(ID(2), 'Pay the rent');
    const FILED = [
      { panelId: 'falcon', itemId: ID(1), position: 0 },
      { panelId: 'falcon', itemId: ID(2), position: 1 },
    ];
    const rowOf = (title: string) => screen.getByText(title).closest<HTMLElement>('[data-item-id]')!;
    const land = (itemId: string, focus: boolean, dashboardId = DASHBOARD.id) =>
      act(() => askToLand({ itemId, place: { kind: 'panel', dashboardId, panelId: 'falcon' }, focus }));

    beforeEach(() => {
      screenIs(1280);
      vi.useFakeTimers();
      formOpened.mockClear();
    });
    afterEach(() => {
      act(() => forgetLanding());
      vi.useRealTimers();
      localStorage.clear();
    });

    it('outlines the row for a moment without taking the focus', () => {
      showBoard({ items: [vat, rent], filings: FILED });

      land(ID(2), false);

      expect(rowOf('Pay the rent')).toHaveAttribute('data-shown');
      expect(rowOf('Pay the rent')).not.toHaveFocus();
      expect(rowOf('VAT return')).not.toHaveAttribute('data-shown');
      act(() => void vi.advanceTimersByTime(5000));
      expect(rowOf('Pay the rent')).not.toHaveAttribute('data-shown');
    });

    it('focuses the row on Enter, outlined until focus leaves it', () => {
      showBoard({ items: [vat, rent], filings: FILED });

      land(ID(2), true);

      expect(rowOf('Pay the rent')).toHaveFocus();
      expect(rowOf('Pay the rent')).toHaveAttribute('data-shown');
      act(() => rowOf('Pay the rent').blur());
      expect(rowOf('Pay the rent')).not.toHaveAttribute('data-shown');
    });

    it('opens no form for a landing that is not a double-click', () => {
      showBoard({ items: [vat, rent], filings: FILED });

      land(ID(2), true);

      expect(formOpened).not.toHaveBeenCalled();
    });

    it('opens the form of the row a double-click on a Find result asked for, and no other row', () => {
      showBoard({ items: [vat, rent], filings: FILED });

      act(() => askToLand({ itemId: ID(2), place: { kind: 'panel', dashboardId: DASHBOARD.id, panelId: 'falcon' }, focus: true, open: true }));

      expect(formOpened.mock.calls).toEqual([[ID(2)]]);
    });

    it('clears a Dashboard filter that hides the row, then lands', () => {
      filterTheDashboard({ text: 'vat' });
      showBoard({ items: [vat, rent], filings: FILED });
      expect(screen.queryByText('Pay the rent')).toBeNull();

      land(ID(2), true);

      expect(isFiltering(readDashboardFilter(localStorage, DASHBOARD.id))).toBe(false);
      expect(rowOf('Pay the rent')).toHaveFocus();
    });

    describe('an Item a Filter panel gathers here, filed on a Panel of another Dashboard', () => {
      const away: Panel = { ...aPanel('away', 'Elsewhere'), dashboardId: 'other' };
      const due = aFilter('due', 'Due today', [DUE_TODAY]);
      const dueItem = { ...anItem(ID(3), 'Send the invoice'), dueDate: TODAY } as Item;
      const gathered = () =>
        showBoard({
          panels: [aPanel('falcon', 'Project Falcon'), due],
          panelsInWorkspace: [aPanel('falcon', 'Project Falcon'), due, away],
          items: [vat, dueItem],
          filings: [
            { panelId: 'falcon', itemId: ID(1), position: 0 },
            { panelId: 'away', itemId: ID(3), position: 0 },
          ],
        });
      const landOnFilter = () =>
        act(() => askToLand({ itemId: ID(3), place: { kind: 'panel', dashboardId: DASHBOARD.id, panelId: 'due' }, focus: true }));

      it('focuses its row in the Filter panel, outlined', () => {
        gathered();

        landOnFilter();

        expect(rowOf('Send the invoice')).toHaveFocus();
        expect(rowOf('Send the invoice')).toHaveAttribute('data-shown');
        expect(screen.getByRole('region', { name: 'Due today' })).toContainElement(rowOf('Send the invoice'));
      });

      it('clears a Dashboard filter that hides it, then lands on the row', () => {
        filterTheDashboard({ text: 'vat' });
        gathered();
        expect(screen.queryByText('Send the invoice')).toBeNull();

        landOnFilter();

        expect(isFiltering(readDashboardFilter(localStorage, DASHBOARD.id))).toBe(false);
        expect(rowOf('Send the invoice')).toHaveFocus();
      });
    });

    it('does nothing for another Dashboard’s request, and settles one for an Item no longer on the Panel', () => {
      showBoard({ items: [vat, rent], filings: [FILED[0]!] });

      land(ID(2), false, 'some-other-dashboard');
      land(ID(2), false);

      expect(document.querySelector('[data-shown]')).toBeNull();
    });
  });
});
/**
 * F1: a Section on the board ("Add, rename and delete a titled Section on a
 * Dashboard", issue 896). Where it is placed is
 * apps/web/tests/unit/panels/arrangement.test.ts; what is asked here is how
 * the board draws it and what its menu offers.
 */
describe('Layouts', () => {
  const withASection: Layout = {
    id: 'mine',
    tenantId: 'tenant',
    dashboardId: 'today',
    rows: [
      { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
      { height: null, title: 'This week', cells: [] },
      { height: null, cells: [{ panelId: 'reading', span: 12 }] },
    ],
  };

  describe('a Section is drawn as a band with its title, no count and no box, and its menu offers Rename and Delete only', () => {
    it('draws its title between the rows it sits between, as no Panel', () => {
      showBoard({ layouts: [withASection] });

      const band = screen.getByRole('heading', { name: 'This week' }).closest('[data-panel-row]')!;
      expect(band).toHaveTextContent(/^This week$/);
      expect(band.querySelector('section')).toBeNull();
      const rows = [...document.querySelectorAll('[data-panel-row]')];
      expect(rows.indexOf(band)).toBe(1);
      expect(panelOrderOnScreen()).toEqual(['Project Falcon', 'To read']);
    });

    it('offers Rename and Delete, and nothing a Panel offers', async () => {
      const { user } = showBoard({ layouts: [withASection] });

      await user.click(menuButtonOf('This week'));

      const entries = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      expect(entries).toEqual(['Rename', 'Delete']);
    });
  });

  /**
   * "Hide a Section the filter empties, and head Go to panel's Panels with
   * their Sections", issue 898. Which Section stays is
   * apps/web/tests/unit/panels/arrangement.test.ts; asked here is what the
   * board draws and says of it.
   */
  describe('while a Dashboard filter is on, a Section is drawn only while a Panel under it is, and is never counted', () => {
    const vat = { ...anItem('11111111-1111-7111-8111-000000000001', 'VAT return') };
    const sectioned: Layout = {
      ...withASection,
      rows: [
        { height: null, title: 'Earlier', cells: [] },
        { height: null, cells: [{ panelId: 'falcon', span: 12 }] },
        { height: null, title: 'Midweek', cells: [] },
        { height: null, cells: [{ panelId: 'reading', span: 12 }] },
        { height: null, title: 'Later', cells: [] },
        { height: null, cells: [{ panelId: 'other', span: 12 }] },
      ],
    };
    const filteredBoard = (text: string) => {
      filterTheDashboard({ text });
      return showBoard({
        panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read'), aPanel('other', 'Other')],
        layouts: [sectioned],
        items: [vat, anItem('11111111-1111-7111-8111-000000000002', 'Water bill')],
        filings: [
          { panelId: 'falcon', itemId: vat.id, position: 0 },
          { panelId: 'other', itemId: vat.id, position: 0 },
        ],
      });
    };

    it('draws the Sections that still have a Panel, and not the one whose only Panel is hidden', () => {
      filteredBoard('vat');

      expect(panelOrderOnScreen()).toEqual(['Project Falcon', 'Other']);
      expect(screen.getByText('Earlier')).toBeVisible();
      expect(screen.getByText('Later')).toBeVisible();
      expect(screen.queryByText('Midweek')).toBeNull();
    });

    it('counts the Panel it hid and not the Section', () => {
      filteredBoard('vat');

      expect(screen.getByRole('status')).toHaveTextContent('This dashboard is filtered, 1 panel hidden');
    });

    it('says no Panel matches, with no Section drawn, where every Panel is hidden', () => {
      filteredBoard('zzz');

      expect(screen.getByText('No panel has an item matching the filter.')).toBeVisible();
      expect(screen.queryByText('Earlier')).toBeNull();
      expect(screen.queryByText('Later')).toBeNull();
    });

    it('hands the Panel list every Section in its place, the hidden one too', () => {
      const { result } = renderHook(() => usePanelListing());
      filteredBoard('vat');

      expect(
        result.current?.rows.map((row) =>
          isListedSection(row) ? `# ${row.section}` : row.map((entry) => entry.title).join(', '),
        ),
      ).toEqual(['# Earlier', 'Project Falcon', '# Midweek', 'To read', '# Later', 'Other']);
    });

    it('draws every Section again where the filter is not on', () => {
      showBoard({ layouts: [sectioned], panels: [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read'), aPanel('other', 'Other')] });

      expect(['Earlier', 'Midweek', 'Later'].map((title) => screen.queryByText(title) !== null)).toEqual([true, true, true]);
    });
  });

  /**
   * A Section dragged by its band ("Drag a Section between a Dashboard's rows,
   * and keep Panels off its line", issue 897). Where it is placed is
   * apps/web/tests/unit/panels/dragging.test.ts; what is asked here is that the
   * board wires the band to it, and sends one save.
   */
  describe('a Section is dragged by its band, and nothing shares its line', () => {
    /** What is on each row: a Section's title, or the Panels across it. */
    const onTheBoard = () =>
      [...document.querySelectorAll('[data-panel-row]')].map((row) =>
        row.hasAttribute('data-section')
          ? (row.textContent ?? '')
          : [...row.querySelectorAll('[data-panel-cell]')].map((cell) => cell.getAttribute('data-panel-cell')!),
      );
    const sentOnTheBoard = (mutate: ReturnType<typeof vi.fn>) => {
      const [asked] = mutate.mock.calls.at(-1)!;
      return asked.payload.rows.map((row: { title?: string; cells: { panelId: string }[] }) =>
        row.title ?? row.cells.map((cell) => cell.panelId),
      );
    };
    const bandOf = (title: string) => screen.getByRole('heading', { name: title }).closest('header')!;
    const takeBand = (title: string) => {
      fireEvent.pointerDown(bandOf(title), { button: 0, pointerId: 1, pointerType: 'mouse' });
      layOut();
    };
    const moveTo = (y: number) => fireEvent.pointerMove(boardEl(), { pointerId: 1, clientX: 300, clientY: y });
    const letGoAt = (y: number) => fireEvent.pointerUp(boardEl(), { pointerId: 1, clientX: 300, clientY: y });

    it.each([
      { situation: 'to above the first row', y: 10, becomes: ['This week', ['falcon'], ['reading']] },
      { situation: 'to the gap between two rows', y: 110, becomes: [['falcon'], 'This week', ['reading']] },
    ])('sends one save placing it $situation by the pointer’s height', ({ y, becomes }) => {
      const { mutate } = showBoard({ layouts: [{ ...withASection, rows: [withASection.rows[0]!, withASection.rows[2]!, withASection.rows[1]!] }] });
      takeBand('This week');

      moveTo(y);
      expect(onTheBoard()).toEqual(becomes);
      letGoAt(y);

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(sentOnTheBoard(mutate)).toEqual(becomes);
    });

    it('draws the band lifted while it is in the air', () => {
      showBoard({ layouts: [withASection] });

      takeBand('This week');

      expect(bandOf('This week').className).toContain('opacity-40');
    });

    it('sends nothing for a Section released where it started, and puts the rows back on Escape', () => {
      const { mutate } = showBoard({ layouts: [withASection] });
      takeBand('This week');
      moveTo(10);
      moveTo(180);

      letGoAt(180);
      expect(mutate).not.toHaveBeenCalled();

      takeBand('This week');
      moveTo(10);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onTheBoard()).toEqual([['falcon'], 'This week', ['reading']]);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('shows nothing happening for a Panel dropped on a Section’s line', () => {
      const { mutate } = showBoard({ layouts: [withASection] });

      dragTo('Project Falcon', { x: 300, y: 172 });

      expect(mutate).not.toHaveBeenCalled();
      expect(onTheBoard()).toEqual([['falcon'], 'This week', ['reading']]);
    });

    it('gives a Panel dropped in the gap under a Section a row of its own there', () => {
      const { mutate } = showBoard({ layouts: [withASection] });

      // Let go on the window: the Panel's header is drawn under another parent by then, and the board is what holds the pointer.
      dragTo('Project Falcon', { x: 300, y: 233 }, false);
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 300, clientY: 233 });

      expect(sentOnTheBoard(mutate)).toEqual(['This week', ['falcon'], ['reading']]);
    });

    it('draws no line to size a Section’s row, and keeps the line under the row above it', () => {
      showBoard({ layouts: [withASection] });

      // Under the first row (sizing it) and under the last (sizing it): none under the Section.
      expect(screen.getAllByTestId('row-line')).toHaveLength(2);
    });

    it('is not picked up from its menu button, while it is renamed, or on a phone', async () => {
      const { user } = showBoard({ layouts: [withASection] });

      fireEvent.pointerDown(menuButtonOf('This week'), { button: 0, pointerId: 1, pointerType: 'mouse' });
      expect(seamsAreOpen()).toBe(false);

      await user.click(menuButtonOf('This week'));
      await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
      fireEvent.pointerDown(screen.getByLabelText('New title for This week').closest('header')!, {
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
      });
      expect(seamsAreOpen()).toBe(false);
    });

    it('is a heading among a phone’s Panel cards, with no band to pick up', () => {
      screenIs(375);
      showBoard({ layouts: [withASection] });

      expect(screen.getByRole('heading', { name: 'This week' }).closest('header')).toBeNull();
      expect(screen.queryAllByTestId('row-seam')).toHaveLength(0);
    });
  });
});

describe('Panels', () => {
  describe('a Panel of items sets aside the Items due more than 30 days out, and its menu shows them', () => {
    const ID = (n: number) => `11111111-1111-7111-8111-00000000000${n}`;
    const near = { ...anItem(ID(1), 'Renew passport'), dueDate: '2026-11-25' };
    const edge = { ...anItem(ID(2), 'Book the dentist'), dueDate: '2026-12-20' };
    const far = { ...anItem(ID(3), 'Cancel NordVPN'), dueDate: '2028-02-01' };
    const farToo = { ...anItem(ID(4), 'Renew the lease'), dueDate: '2027-05-01' };
    const filed = (...rows: Item[]): Filing[] => rows.map((item, position) => ({ panelId: 'tasks', itemId: item.id, position }));
    const board = (extra: Parameters<typeof showBoard>[0] = {}) =>
      showBoard({
        panels: [aPanel('tasks', 'Tasks'), aPanel('reading', 'To read')],
        items: [near, edge, far, farToo],
        filings: filed(near, edge, far, farToo),
        ...extra,
      });
    const header = () => within(handleOf('Tasks'));

    beforeEach(() => {
      // Only the date is held still, so the board reads 20 Nov 2026 and timers run as usual.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
      localStorage.clear();
    });
    afterEach(() => {
      vi.useRealTimers();
      act(() => forgetEveryLaterShown(localStorage));
    });

    it('draws the rows within 30 days and says how many are later after the count', () => {
      board();

      expect(rowsOf('Tasks')).toEqual([expect.stringContaining('Renew passport'), expect.stringContaining('Book the dentist')]);
      expect(header().getByText('2')).toBeVisible();
      expect(header().getByRole('button', { name: '· 2 later' })).toBeVisible();
    });

    it('adds nothing to the header where no Item is later', () => {
      board({ items: [near, edge], filings: filed(near, edge) });

      expect(header().queryByText(/later/)).toBeNull();
    });

    it('shows the later rows and the full count on a click of the count’s suffix', async () => {
      const { user } = board();

      await user.click(header().getByRole('button', { name: '· 2 later' }));

      expect(rowsOf('Tasks')).toHaveLength(4);
      expect(header().getByText('4')).toBeVisible();
      expect(header().queryByText(/later/)).toBeNull();
    });

    it.each([
      { rows: [near, edge, far], entry: 'Show 1 later item' },
      { rows: [near, edge, far, farToo], entry: 'Show 2 later items' },
    ])('offers $entry while they are hidden, and Hide later items once shown', async ({ rows, entry }) => {
      const { user } = board({ items: rows, filings: filed(...rows) });

      await user.click(menuButtonOf('Tasks'));
      await user.click(await screen.findByRole('menuitem', { name: entry }));

      expect(rowsOf('Tasks')).toHaveLength(rows.length);
      await user.click(menuButtonOf('Tasks'));
      expect(await screen.findByRole('menuitem', { name: 'Hide later items' })).toBeVisible();
      expect(screen.queryByRole('menuitem', { name: /Show \d+ later/ })).toBeNull();
    });

    it('offers neither entry on a Panel with no later Item', async () => {
      const { user } = board({ items: [near], filings: filed(near) });

      await user.click(menuButtonOf('Tasks'));

      await screen.findByRole('menuitem', { name: 'Settings…' });
      expect(screen.queryByRole('menuitem', { name: /later item/ })).toBeNull();
    });

    it('says in the bar when the next Item of a repeating one is due, and its Show draws it', async () => {
      const next: Item = { ...anItem(ID(6), 'Pay the rent'), dueDate: '2027-02-28', repeatFrequency: 'quarterly' };
      const { user, redrawnWithItems } = board({ items: [near], filings: filed(near, next), withUndoBar: true });

      redrawnWithItems([near, next]);

      const bar = await screen.findByRole('status');
      expect(bar).toHaveTextContent(/Next “Pay the rent” is due .*2027/);
      expect(rowsOf('Tasks')).toEqual([expect.stringContaining('Renew passport')]);
      expect(header().getByRole('button', { name: '· 1 later' })).toBeVisible();

      await user.click(within(bar).getByRole('button', { name: 'Show' }));

      expect(rowsOf('Tasks')).toEqual([expect.stringContaining('Renew passport'), expect.stringContaining('Pay the rent')]);
      expect(header().queryByText(/later/)).toBeNull();
      expect(screen.queryByText(/is due/)).toBeNull();
    });

    it('keeps the choice to the Panel it was made on', async () => {
      const readingFar = { ...anItem(ID(5), 'Read the manual'), dueDate: '2027-06-01' };
      const { user } = board({
        items: [near, far, readingFar],
        filings: [...filed(near, far), { panelId: 'reading', itemId: readingFar.id, position: 0 }],
      });

      await user.click(menuButtonOf('Tasks'));
      await user.click(await screen.findByRole('menuitem', { name: 'Show 1 later item' }));

      expect(rowsOf('Tasks')).toHaveLength(2);
      expect(rowsOf('To read')).toEqual([]);
    });

    it('remembers the choice for a board drawn again, and forgets it at sign-out', async () => {
      const { user, unmount } = board();
      await user.click(header().getByRole('button', { name: '· 2 later' }));
      unmount();

      board();
      expect(rowsOf('Tasks')).toHaveLength(4);

      act(() => forgetEveryLaterShown(localStorage));
      expect(isLaterShown('tasks')).toBe(false);
    });

    it('shows them for this visit where the browser refuses to store the choice', () => {
      const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('refused');
      });
      board();

      act(() => setLaterShown('tasks', true));

      expect(rowsOf('Tasks')).toHaveLength(4);
      refuse.mockRestore();
    });

    it('does not draw a Panel the Dashboard filter leaves with only later matches', () => {
      writeDashboardFilter(localStorage, 'today', { ...NO_DASHBOARD_FILTER, text: 'NordVPN' });
      board();

      expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull();
    });

    it('leaves later Items out of what Select all picks, and picks them once shown', () => {
      board();
      expect([...shownOn(dashboardScope('today'), true)]).toEqual([near.id, edge.id]);

      act(() => setLaterShown('tasks', true));
      expect([...shownOn(dashboardScope('today'), true)]).toEqual([near.id, edge.id, far.id, farToo.id]);
    });

    it('counts a child due 60 days out under a shown parent as later', () => {
      const farChild = { ...anItem(ID(6), 'Renew the contract'), dueDate: '2027-01-19' };
      const parent = { ...near, childrenCount: 1, childrenDone: 0 };
      board({
        items: [parent, farChild],
        filings: filed(parent),
        childRows: [{ parentId: parent.id, childId: farChild.id, position: 0 }],
      });

      expect(header().getByRole('button', { name: '· 1 later' })).toBeVisible();
    });

    it('shows the later Items when Find lands on one, and outlines its row', () => {
      board();

      act(() => askToLand({ itemId: far.id, place: { kind: 'panel', dashboardId: DASHBOARD.id, panelId: 'tasks' }, focus: false }));

      expect(isLaterShown('tasks')).toBe(true);
      expect(screen.getByText('Cancel NordVPN').closest('[data-item-id]')).toHaveAttribute('data-shown');
      act(() => forgetLanding());
    });

    it('leaves the later Items hidden when Find lands on a near child of a shown row', () => {
      const nearChild = { ...anItem(ID(6), 'Pick up the photos'), dueDate: '2026-11-22' };
      const parent = { ...near, childrenCount: 1, childrenDone: 0 };
      board({
        items: [parent, far, nearChild],
        filings: filed(parent, far),
        childRows: [{ parentId: parent.id, childId: nearChild.id, position: 0 }],
      });

      act(() => askToLand({ itemId: nearChild.id, place: { kind: 'panel', dashboardId: DASHBOARD.id, panelId: 'tasks' }, focus: false }));

      expect(isLaterShown('tasks')).toBe(false);
      act(() => forgetLanding());
    });

  });
});

describe('Panels', () => {
  describe('the colour shows as a Panel’s header and border in the list, and nowhere else', () => {
    const header = (panel: string) => handleOf(panel);
    const region = (panel: string) => screen.getByRole('region', { name: panel });
    const coloured = { ...aPanel('falcon', 'Project Falcon'), colour: 'teal' as const };

    /** A Panel with one Item filed on it, so there is a row the colour must leave alone. */
    const withARow = (panels: Panel[]) => ({
      panels,
      items: [anItem('one', 'Answer Tom')],
      filings: [{ panelId: 'falcon', itemId: 'one', position: 0 }],
    });

    it.each([
      { situation: 'a desk', width: A_DESK },
      { situation: 'a phone', width: A_PHONE },
    ])('paints the header and the border of a coloured Panel on $situation, and no row or other Panel', ({ width }) => {
      screenIs(width);
      onAScreen(width);
      showBoard(withARow([coloured, aPanel('reading', 'To read')]));
      // A phone draws a Panel when its card is opened: its card carries the colour, and the Panel is then drawn as on a desk.
      if (width === A_PHONE) {
        const card = document.querySelector<HTMLElement>('[data-phone-panel="Project Falcon"]')!;
        expect(card.style.borderLeft).toContain('var(--color-cat-teal)');
        expect(document.querySelector<HTMLElement>('[data-phone-panel="To read"]')!.style.borderLeft).toBe('');
        act(() => card.click());
      }

      expect(header('Project Falcon').style.background).toBe('var(--color-cat-teal-tint)');
      // Its faint text is drawn soft, so it holds its contrast on the tint.
      expect(header('Project Falcon').style.getPropertyValue('--color-ink-faint')).toBe('var(--color-ink-soft)');
      expect(within(header('Project Falcon')).getByRole('heading', { name: 'Project Falcon' }).style.color).toBe('var(--color-cat-teal)');
      expect(region('Project Falcon').style.borderColor).toBe('var(--color-cat-teal)');
      // Heavier than the hairline every other Panel has, so it reads at a glance.
      expect(region('Project Falcon').style.borderWidth).toBe('2px');
      // Nothing inside it is tinted or dotted: the colour is the Panel's, not its Items'.
      const row = region('Project Falcon').querySelector('[data-item-id]')!;
      expect(row).not.toBeNull();
      expect(row.outerHTML).not.toMatch(/--color-cat-/);
      for (const inside of region('Project Falcon').querySelectorAll('[data-item-id], [data-item-id] *')) {
        expect((inside as HTMLElement).style.background).toBe('');
        expect((inside as HTMLElement).style.borderColor).toBe('');
      }
      // A Panel with none is drawn as it always was.
      if (width === A_PHONE) act(() => screen.getByRole('button', { name: /To read/ }).click());
      expect(header('To read').style.background).toBe('');
      expect(region('To read').style.borderColor).toBe('');
      expect(region('To read').style.borderWidth).toBe('');
      expect(region('To read').outerHTML).not.toMatch(/--color-cat-/);
    });

    it.each([
      { situation: 'Cancel', leave: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Cancel' })) },
      { situation: 'Escape', leave: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
    ])('sends nothing and keeps the Panel’s colour when a colour is picked and the form left on $situation', async ({ leave }) => {
      const { user, mutate } = showBoard({ panels: [coloured] });

      await openSettings(user, 'Project Falcon', 'Colour');
      await user.click(screen.getByRole('radio', { name: 'Rose' }));
      await leave(user);

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mutate).not.toHaveBeenCalled();
      expect(header('Project Falcon').style.background).toBe('var(--color-cat-teal-tint)');
    });

    it('does not paint the Panel for a colour picked until Save is pressed', async () => {
      const { user } = showBoard({ panels: [coloured] });

      await openSettings(user, 'Project Falcon', 'Colour');
      await user.click(screen.getByRole('radio', { name: 'Rose' }));

      expect(screen.getByRole('dialog')).toBeVisible();
      // Behind the form, which hides what is under it from the accessibility tree.
      const falcon = screen.getByRole('region', { name: 'Project Falcon', hidden: true });
      expect(falcon.style.borderColor).toBe('var(--color-cat-teal)');
    });

    it('draws a Panel set to None as one never coloured', () => {
      showBoard({ panels: [{ ...aPanel('falcon', 'Project Falcon'), colour: null }, aPanel('reading', 'To read')] });

      expect(region('Project Falcon').outerHTML).not.toMatch(/--color-cat-/);
      expect(region('To read').outerHTML).not.toMatch(/--color-cat-/);
    });

    it('sends the colour chosen on its tab on Save, marks the one it has, and None sends null', async () => {
      const { user, mutate } = showBoard({ panels: [coloured] });

      await openSettings(user, 'Project Falcon', 'Colour');
      const swatches = within(screen.getByRole('radiogroup', { name: 'Colour' }));
      expect(swatches.getAllByRole('radio')).toHaveLength(9);
      expect(swatches.getByRole('radio', { name: 'Teal' })).toBeChecked();
      await user.click(swatches.getByRole('radio', { name: 'Rose' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_colour', payload: { panelId: 'falcon', colour: 'rose' } });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      await openSettings(user, 'Project Falcon', 'Colour');
      await user.click(screen.getByRole('radio', { name: 'None' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_colour', payload: { panelId: 'falcon', colour: null } });
    });
  });

  describe('no Panel menu offers a card size, which is set in the opened whiteboard\'s toolbar ("Whiteboard cards: switch the card size with one button in the whiteboard toolbar, not the Panel menu", issue 2351)', () => {
    it('offers none on a whiteboard\'s menu', async () => {
      const { user } = showBoard({ panels: [aWhiteboard('plan', 'Plan')] });

      openMenu('Plan');
      await screen.findByRole('menuitem', { name: 'Settings…' });

      expect(screen.queryByRole('menuitemcheckbox', { name: /Card size/ })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: /Card size/ })).toBeNull();
      await user.keyboard('{Escape}');
    });
  });

  describe('a Panel of items is grouped by date or by category from its header, its menu and its settings, and only where it can be ("Item categories: showing them is a Sort criterion you have to edit the sort for…", issue 2017, and "Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
    const REASON = 'Categories need a sort: choose one in Settings › Sort.';
    const natuur = { ...anItem('11111111-1111-7111-8111-0000000000c1', 'Hagel'), category: 'Natuur' };
    const muziek = { ...anItem('11111111-1111-7111-8111-0000000000c2', 'Spiegel'), category: 'Muziek' };
    const plain = anItem('11111111-1111-7111-8111-0000000000c3', 'Gewoon');
    const filed = (...items: Item[]) => ({
      items,
      filings: items.map((item, position) => ({ panelId: 'jobs', itemId: item.id, position })),
    });
    const sorted = (over: Partial<Panel> = {}): Panel => ({ ...aPanel('jobs', 'Job search'), sort: [{ field: 'title', direction: 'asc' }], ...over });
    const byCategory = () => screen.queryByRole('button', { name: 'Group Job search by category' });
    const byDate = () => screen.queryByRole('button', { name: 'Group Job search by date' });
    /** An Item created on a day long past, at midday so no time zone moves it a day. */
    const madeOn = (item: Item, day: string): Item => ({ ...item, createdAt: `${day}T12:00:00.000Z` });
    const monday = (item: Item) => madeOn(item, '2024-03-04');
    const saturday = (item: Item) => madeOn(item, '2024-03-02');

    it('offers neither button where no Item has a category and it is not grouped, and the choice is in its menu', async () => {
      const { user } = showBoard({ panels: [sorted()], ...filed(plain) });

      expect(byCategory()).toBeNull();
      expect(byDate()).toBeNull();
      openMenu('Job search');
      expect(await screen.findByRole('menuitem', { name: 'Group by date' })).toBeVisible();
      expect(screen.getByRole('menuitem', { name: 'Group by category' })).toBeVisible();
      await user.keyboard('{Escape}');
    });

    it('offers both buttons where an Item has a category, and sends the choice of the one pressed', async () => {
      const { user, mutate } = showBoard({ panels: [sorted()], ...filed(natuur, plain) });
      expect(byCategory()).toHaveAttribute('aria-pressed', 'false');
      expect(byDate()).toHaveAttribute('aria-pressed', 'false');

      await user.click(byDate()!);
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', groupedBy: 'date' } });

      await user.click(byCategory()!);
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', groupedBy: 'category' } });
    });

    it('offers both buttons on a Panel grouped by date though no Item has a category, the pressed one shown pressed, and pressing it turns grouping off', async () => {
      const { user, mutate } = showBoard({ panels: [sorted({ groupedBy: 'date' })], ...filed(plain) });

      expect(byDate()).toHaveAttribute('aria-pressed', 'true');
      expect(byCategory()).toHaveAttribute('aria-pressed', 'false');
      await user.click(byDate()!);

      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', groupedBy: 'none' } });
    });

    it('draws the category headings, pressed, and the menu then says Stop grouping by category', async () => {
      const { user, mutate } = showBoard({ panels: [sorted({ showCategories: true })], ...filed(natuur, muziek, plain) });

      expect(byCategory()).toHaveAttribute('aria-pressed', 'true');
      const headings = within(screen.getByRole('region', { name: 'Job search' })).getAllByText(/^(Muziek|Natuur|No category)$/);
      expect(headings.map((heading) => heading.textContent)).toEqual(['Muziek', 'Natuur', 'No category']);

      await choose(user, 'Job search', 'Stop grouping by category');
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', groupedBy: 'none' } });
    });

    it('groups from the menu where the header has no room for the buttons', async () => {
      const { user, mutate } = showBoard({ panels: [sorted()], ...filed(natuur) });

      await choose(user, 'Job search', 'Group by date');

      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', groupedBy: 'date' } });
    });

    it('greys By category under Manual, says why on hover and when tapped, and sends nothing, while By date is not greyed', async () => {
      const { user, mutate } = showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), showCategories: true }], ...filed(natuur) });

      expect(byDate()).not.toHaveAttribute('aria-disabled', 'true');
      expect(byCategory()).toHaveAttribute('aria-disabled', 'true');
      expect(byCategory()).toHaveAttribute('title', REASON);
      await user.click(byCategory()!);

      expect(await screen.findByRole('status')).toHaveTextContent(REASON);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('says the same reason in the menu under Manual, and does not send, while Group by date is offered', async () => {
      const { user, mutate } = showBoard({ panels: [aPanel('jobs', 'Job search')], ...filed(natuur) });

      openMenu('Job search');
      const entry = await screen.findByRole('menuitem', { name: /Group by category/ });
      expect(entry).toHaveAttribute('aria-disabled', 'true');
      expect(entry).toHaveTextContent(REASON);
      expect(screen.getByRole('menuitem', { name: 'Group by date' })).not.toHaveAttribute('aria-disabled', 'true');
      await user.click(entry);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('offers no grouping on a Filter, nor on a board by due date', async () => {
      showBoard({ panels: [{ ...aFilter('soon', 'Soon'), sort: [{ field: 'title', direction: 'asc' }] }], items: [natuur] });
      expect(screen.queryByRole('button', { name: 'Group Soon by category' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Group Soon by date' })).toBeNull();

      cleanup();
      const { user } = showBoard({ panels: [sorted({ view: 'due', groupedBy: 'date' })], ...filed(natuur) });
      expect(byDate()).toBeNull();
      expect(byCategory()).toBeNull();
      openMenu('Job search');
      await screen.findByRole('menuitem', { name: 'Settings…' });
      expect(screen.queryByRole('menuitem', { name: /Group by/ })).toBeNull();
      await user.keyboard('{Escape}');
    });

    it('puts the headings back and says why when the server refuses', async () => {
      const { user } = showBoard({ panels: [sorted()], ...filed(natuur), withUndoBar: true, error: new Error('Nope') });

      await user.click(byCategory()!);

      expect(await screen.findByText(/was not grouped by category/)).toBeVisible();
    });

    describe('a Panel grouped by date draws a heading per day its Items were created, newest day first', () => {
      const headings = () => within(screen.getByRole('region', { name: 'Job search' })).getAllByText(/^(Monday 4 March 2024|Saturday 2 March 2024)$/).map((one) => one.textContent);

      it('draws each Item under its day, the days newest first whatever order the Panel holds', () => {
        showBoard({ panels: [sorted({ groupedBy: 'date' })], ...filed(saturday(natuur), monday(muziek), monday(plain)) });

        expect(headings()).toEqual(['Monday 4 March 2024', 'Saturday 2 March 2024']);
        const rows = within(screen.getByRole('region', { name: 'Job search' })).getAllByText(/^(Hagel|Spiegel|Gewoon)$/);
        // The Panel is sorted by title, which orders the rows inside a day.
        expect(rows.map((row) => row.textContent)).toEqual(['Gewoon', 'Spiegel', 'Hagel']);
      });

      it('draws them under Manual too, each day in the order the Panel holds', () => {
        showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), groupedBy: 'date' }], ...filed(monday(natuur), saturday(muziek), monday(plain)) });

        expect(headings()).toEqual(['Monday 4 March 2024', 'Saturday 2 March 2024']);
        const rows = within(screen.getByRole('region', { name: 'Job search' })).getAllByText(/^(Hagel|Spiegel|Gewoon)$/);
        expect(rows.map((row) => row.textContent)).toEqual(['Hagel', 'Gewoon', 'Spiegel']);
      });

      it('draws the day headings in the columns of a board by step, as it does categories', () => {
        showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), view: 'board', groupedBy: 'date' }], ...filed(saturday(natuur), monday(muziek)) });

        return waitFor(() => expect(headings()).toEqual(['Monday 4 March 2024', 'Saturday 2 March 2024']));
      });

      it('draws none on a board by due date', () => {
        showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), view: 'due', groupedBy: 'date' }], ...filed(saturday(natuur), monday(muziek)) });

        expect(within(screen.getByRole('region', { name: 'Job search' })).queryByText(/March 2024/)).toBeNull();
      });
    });

    describe('a row is let go under another heading and takes that category, whatever else the Panel is doing ("Item categories: a card can\'t be dragged to another category on a sorted Panel…", issue 2018)', () => {
      /** Muziek 0-70 (heading, Spiegel), Natuur 70-140 (heading, Hagel): laid out by hand, which jsdom does not. */
      function layOut() {
        let top = 0;
        document.querySelectorAll<HTMLElement>('[data-category-group]').forEach((group) => {
          const groupTop = top;
          group.querySelectorAll<HTMLElement>('[data-category-heading],[data-item-row]').forEach((element) => {
            const height = element.hasAttribute('data-category-heading') ? 30 : 40;
            const from = top;
            top += height;
            element.getBoundingClientRect = () => ({ top: from, height, bottom: from + height }) as DOMRect;
          });
          const bottom = top;
          group.getBoundingClientRect = () => ({ top: groupTop, height: bottom - groupTop, bottom }) as DOMRect;
        });
      }
      async function letGoAt(itemId: string, y: number) {
        liftItem(itemId, 'jobs');
        const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => itemId, setData: vi.fn(), dropEffect: '' };
        const box = document.querySelector('[data-category-group]')!.closest('ul')!.parentElement!;
        const over = createEvent.dragOver(box, { dataTransfer });
        Object.defineProperty(over, 'clientY', { value: y });
        const taken = !fireEvent(box, over);
        if (taken) {
          const drop = createEvent.drop(box, { dataTransfer });
          Object.defineProperty(drop, 'clientY', { value: y });
          fireEvent(box, drop);
        }
        await act(async () => {});
        landItem();
        return taken;
      }
      const categorySent = (mutate: ReturnType<typeof showBoard>['mutate']) =>
        mutate.mock.calls.map(([args]) => args as { name: string; payload: { category?: string | null } }).filter((one) => one.name === 'set_item_category');

      it('takes it while a Dashboard filter is on', async () => {
        // Both rows match the filter, so both stay drawn.
        filterTheDashboard({ text: 'e' });
        const { mutate } = showBoard({ panels: [sorted({ showCategories: true })], ...filed(natuur, muziek) });
        layOut();

        expect(await letGoAt(natuur.id, 30)).toBe(true);

        expect(categorySent(mutate).map((one) => one.payload.category)).toEqual(['Muziek']);
      });

      it('takes it with no filter on, in the same place', async () => {
        const { mutate } = showBoard({ panels: [sorted({ showCategories: true })], ...filed(natuur, muziek) });
        layOut();

        expect(await letGoAt(natuur.id, 30)).toBe(true);

        expect(categorySent(mutate).map((one) => one.payload.category)).toEqual(['Muziek']);
      });
    });
  });

  describe('a Panel of items or a Filter switches between list and board from its header ("Board view: a Panel can only be a list", issue 1896)', () => {
    const region = (panel: string) => screen.getByRole('region', { name: panel });
    const switchOf = (panelName: string) => within(within(region(panelName)).getByRole('group', { name: 'View' }));

    it('says which view it is in and sends the other when it is pressed', async () => {
      const { user, mutate } = showBoard({ panels: [aPanel('jobs', 'Job search')] });
      expect(switchOf('Job search').getByRole('button', { name: 'Show Job search as a list' })).toHaveAttribute('aria-pressed', 'true');

      await user.click(switchOf('Job search').getByRole('button', { name: 'Show Job search as a board' }));

      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', view: 'board' } });
    });

    it('presses the one it is already in without sending anything, and the menu offers the other way', async () => {
      const { user, mutate } = showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), view: 'board' }] });
      expect(switchOf('Job search').getByRole('button', { name: 'Show Job search as a board' })).toHaveAttribute('aria-pressed', 'true');

      await user.click(switchOf('Job search').getByRole('button', { name: 'Show Job search as a board' }));
      expect(mutate).not.toHaveBeenCalled();

      await choose(user, 'Job search', 'Show as list');
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'jobs', view: 'list' } });
    });

    it('draws the list where the board does not arrive, rather than taking the Dashboard down', async () => {
      theBoard.breaks = true;
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), view: 'board' }] });

        expect(await screen.findByRole('region', { name: 'Job search' })).toBeTruthy();
        expect(screen.queryByRole('group', { name: 'Job search as a board' })).toBeNull();
      } finally {
        theBoard.breaks = false;
        quiet.mockRestore();
      }
    });

    it('offers Select all on a board, whose cards are rows to pick', () => {
      showBoard({ panels: [{ ...aPanel('jobs', 'Job search'), view: 'board' }] });

      openMenu('Job search');

      // This Panel holds nothing, which is the one reason left for it to be unavailable.
      expect(screen.getByRole('menuitem', { name: 'Select all: This panel has no items' })).toBeTruthy();
    });

    it('is on a Filter too', () => {
      showBoard({ panels: [{ ...aPanel('due', 'Due soon'), kind: 'filter', filter: { sets: [], groupBy: 'none' } }] });

      expect(within(region('Due soon')).getByRole('group', { name: 'View' })).toBeTruthy();
    });
  });

  describe('a Panel of items or a Filter is also drawn as a board by due date, chosen from the same control ("Panels: tasks can\'t be seen or planned by when they are due…", issue 2220)', () => {
    const region = (panel: string) => screen.getByRole('region', { name: panel });
    const switchOf = (panelName: string) => within(within(region(panelName)).getByRole('group', { name: 'View' }));
    const buttonsOf = (panelName: string) => switchOf(panelName).getAllByRole('button').map((one) => [one.getAttribute('aria-label'), one.getAttribute('aria-pressed')]);
    const entries = () => screen.getAllByRole('menuitem').map((one) => one.textContent);
    const ID = (n: number) => `11111111-1111-7111-8111-00000000010${n}`;
    const later = { ...anItem(ID(1), 'Cancel NordVPN'), dueDate: '2099-02-01', category: 'Admin' };
    const soon = { ...anItem(ID(2), 'Renew passport'), dueDate: '2026-11-25', category: 'Admin' };
    const filed = (...rows: Item[]): Filing[] => rows.map((item, position) => ({ panelId: 'tasks', itemId: item.id, position }));
    const due = (): Panel => ({ ...aPanel('tasks', 'Tasks'), view: 'due', sort: [{ field: 'title', direction: 'asc' }] });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
      localStorage.clear();
    });
    afterEach(() => {
      vi.useRealTimers();
      act(() => forgetEveryLaterShown(localStorage));
    });

    it('offers three views with the list pressed, and the menu the two not shown', async () => {
      showBoard({ panels: [aPanel('tasks', 'Tasks')] });

      expect(buttonsOf('Tasks')).toEqual([
        ['Show Tasks as a list', 'true'],
        ['Show Tasks as a board', 'false'],
        ['Show Tasks as a board by due date', 'false'],
      ]);
      openMenu('Tasks');
      await screen.findByRole('menuitem', { name: 'Settings…' });
      expect(entries()).toEqual(expect.arrayContaining(['Show as board', 'Show as board by due date']));
      expect(entries()).not.toContain('Show as list');
    });

    it('presses the board by due date, and the menu offers the list and the board by step', async () => {
      showBoard({ panels: [due()] });

      expect(buttonsOf('Tasks')).toEqual([
        ['Show Tasks as a list', 'false'],
        ['Show Tasks as a board', 'false'],
        ['Show Tasks as a board by due date', 'true'],
      ]);
      openMenu('Tasks');
      await screen.findByRole('menuitem', { name: 'Settings…' });
      expect(entries()).toEqual(expect.arrayContaining(['Show as list', 'Show as board']));
      expect(entries()).not.toContain('Show as board by due date');
    });

    it('sends the view when its button is pressed, and when the menu names it', async () => {
      const { user, mutate } = showBoard({ panels: [aPanel('tasks', 'Tasks')] });

      await user.click(switchOf('Tasks').getByRole('button', { name: 'Show Tasks as a board by due date' }));
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'tasks', view: 'due' } });

      await choose(user, 'Tasks', 'Show as board by due date');
      expect(mutate.mock.calls.at(-1)![0]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'tasks', view: 'due' } });
    });

    it('is the same control on a Filter, and none on a whiteboard', () => {
      showBoard({ panels: [{ ...aPanel('soon', 'Due soon'), kind: 'filter', filter: { sets: [], groupBy: 'none' } }, aWhiteboard('plan', 'Plan')] });

      expect(buttonsOf('Due soon')).toHaveLength(3);
      expect(within(region('Plan')).queryByRole('group', { name: 'View' })).toBeNull();
    });

    it('draws the columns, and no category switch on the header or in the menu', async () => {
      showBoard({ panels: [due()], items: [soon, later], filings: filed(soon, later) });

      expect(await within(region('Tasks')).findByRole('group', { name: 'Tasks as a board by due date' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Show categories in Tasks' })).toBeNull();
      openMenu('Tasks');
      await screen.findByRole('menuitem', { name: 'Settings…' });
      expect(screen.queryByRole('menuitem', { name: /categories/ })).toBeNull();
    });

    it('counts every open Item with none set aside as later, the far one in the Later column', async () => {
      showBoard({ panels: [due()], items: [soon, later], filings: filed(soon, later) });

      const board = await within(region('Tasks')).findByRole('group', { name: 'Tasks as a board by due date' });
      expect(within(handleOf('Tasks')).getByText('2')).toBeVisible();
      expect(within(handleOf('Tasks')).queryByText(/later/)).toBeNull();
      expect(within(within(board).getByRole('region', { name: 'Later' })).getByText('Cancel NordVPN')).toBeTruthy();
    });
  });
});

describe('Panels', () => {
  describe('a Panel of a kind this version cannot draw is drawn with its name, colour and menu, and nothing in it', () => {
    /** A kind a later release made: what a rollback meets. */
    const unknown = { ...aPanel('plan', 'Plan'), kind: 'timeline', colour: 'teal' as const };

    it('draws its name in its colour, and no rows, count, text or view switch', async () => {
      showBoard({
        panels: [unknown, aPanel('falcon', 'Project Falcon')],
        items: [anItem('one', 'Answer Tom')],
        filings: [{ panelId: 'falcon', itemId: 'one', position: 0 }],
      });

      expect(await screen.findByText('Answer Tom')).toBeInTheDocument();
      const plan = screen.getByRole('region', { name: 'Plan' });
      expect(within(handleOf('Plan')).getByRole('heading', { name: 'Plan' }).style.color).toBe('var(--color-cat-teal)');
      expect(plan.style.borderColor).toBe('var(--color-cat-teal)');
      expect(within(plan).queryByRole('list')).toBeNull();
      expect(within(plan).queryByText('0')).toBeNull();
      expect(within(plan).queryByText(NOTHING_FILED_HERE)).toBeNull();
      expect(within(plan).queryByRole('textbox')).toBeNull();
      expect(within(plan).queryByRole('group', { name: 'View' })).toBeNull();
      expect(within(plan).queryByRole('button', { name: 'Add an item to Plan' })).toBeNull();
    });

    it('offers what any Panel offers in its menu, and nothing about rows', async () => {
      showBoard({ panels: [unknown], dashboards: [DASHBOARD, RESEARCH] });
      openMenu('Plan');

      const offered = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      expect(offered).toEqual(['Settings…', 'Move to another dashboard', 'Delete']);
    });

    it('asks only its name and colour in its settings, with no tab bar, saying this version cannot show it', async () => {
      const { user } = showBoard({ panels: [unknown] });
      const settings = await openSettings(user, 'Plan');

      expect(within(settings).getByText(/cannot show/)).toBeInTheDocument();
      expect(within(settings).getByRole('textbox', { name: /name/i })).toBeInTheDocument();
      expect(within(settings).queryByText('When the panel is wide enough')).toBeNull();
      expect(within(settings).queryByText(/stages/i)).toBeNull();
      expect(within(settings).queryByRole('tablist')).toBeNull();
      expect(within(settings).getByRole('radiogroup', { name: 'Colour' })).toBeVisible();
    });
  });
});

describe('Reading digest', () => {
  describe('the digest’s Panel has a link in its header to the digest’s settings (issue 2447)', () => {
    const link = (panel: string) => within(handleOf(panel)).queryByRole('button', { name: 'Reading digest' });
    const stories = [aPanel('falcon', 'Project Falcon'), aPanel('reading', 'To read')];

    it('is on the digest’s Panel only, and opens the digest’s settings', async () => {
      const opened = vi.fn();
      onAScreen(A_DESK);
      const { user } = showBoard({ panels: stories, digestPanelId: 'reading', opensTheDigest: opened });

      await waitFor(() => expect(link('To read')).not.toBeNull());
      expect(link('Project Falcon')).toBeNull();
      await user.click(link('To read')!);

      expect(opened).toHaveBeenCalledTimes(1);
    });

    it('is not on a phone, where Settings holds no such page', async () => {
      onAScreen(A_PHONE);
      showBoard({ panels: stories, digestPanelId: 'reading', opensTheDigest: vi.fn() });
      await act(async () => {});

      expect(link('To read')).toBeNull();
    });

    it('is not on a Panel once the digest files its stories on another, nor where nothing can open Settings', async () => {
      onAScreen(A_DESK);
      showBoard({ panels: stories, digestPanelId: 'falcon', opensTheDigest: vi.fn() });
      await waitFor(() => expect(link('Project Falcon')).not.toBeNull());
      expect(link('To read')).toBeNull();
      cleanup();

      showBoard({ panels: stories, digestPanelId: 'falcon' });
      await act(async () => {});
      expect(link('Project Falcon')).toBeNull();
    });
  });
});