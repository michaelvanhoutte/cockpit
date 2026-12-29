import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { chooseFromSubmenu, submenuEntries } from '../support/submenu';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  ChildRow,
  Dashboard,
  DigestStory,
  Filing,
  FilingSuggestion,
  FilterGroup,
  Item,
  Panel,
  PanelColumns,
  PossibleDuplicate,
  Workspace,
  WorkspaceSnapshot,
} from '@cockpit/shared';
import { CommandRefused } from '../../../src/api/client';
import { ITEM_BEING_DRAGGED } from '../../../src/dropAt';
import { landItem, liftItem, selectionCarried } from '../../../src/itemInTheAir';
import { dashboardScope, endSelection, inboxScope, pickedNow, shownOn, updateSelection, useEndingTheSelection } from '../../../src/selection';
import { DragKeyLabel } from '../../../src/components/DragKeyLabel';
import { ItemList } from '../../../src/components/ItemList';
import { CaptureOpenerContext, type CaptureOpening } from '../../../src/captureOpener';
import StageLossQuestion from '../../../src/components/StageLossQuestion';
import { forgetStageQuestion } from '../../../src/stageQuestion';
import { loadNestingDrag } from '../../../src/components/useNestingDrop';
import { foldEveryParent } from '../../../src/unfoldedParents';
import { UndoWhatJustHappened } from '../../../src/undo';
import { A_DESK, A_PHONE, onAScreen } from '../onAScreen';
import { extraInfoFor, subTaskOf, taskOn } from '../support/suggestions';
import { settleTheShowRequest, useShowRequest } from '../../../src/showItem';

/**
 * F1: the picker and what choosing in it sends. What a move then does to a
 * panel and to the Inbox is a query, proved against a real store in
 * apps/api/tests/integration/http/panel-items.test.ts; what is asked here is
 * the wiring - that the right panels are offered, in the right order, and that
 * choosing one sends a move naming that panel and the order it lands in.
 */

const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  /** Which Item holds which (issue 1825). */
  children: [] as ChildRow[],
  dashboards: [] as Dashboard[],
  panels: [] as Panel[],
  /** The Workspace's stage lists (issue 1895). */
  stageLists: [] as { id: string; stages: { id: string; name: string; deleted: boolean }[] }[],
  duplicates: [] as PossibleDuplicate[],
  /** The reading digest's stories, and the Panel it files them on (issue 2447). */
  stories: [] as DigestStory[],
  digestPanelId: null as string | null,
  /** The Claude runs open on Items, which a dismissal ends and its Undo names. */
  agentRuns: [] as NonNullable<WorkspaceSnapshot['agentRuns']>,
  /** The whiteboards' cards, which file an Item without a filing of their own. */
  cards: [] as { id: string; panelId: string; itemId: string; boxId: string | null; x: number; y: number }[],
  /** Every workspace of the account, which the picker offers as Inboxes. */
  workspaces: [] as Workspace[],
  mutate: vi.fn(),
  // Takes the change it is sent, so a test can answer differently per command -
  // refuse the third, or actually file it (`sendThatFiles`).
  send: vi.fn((_args?: unknown) => Promise.resolve()),
  error: null as Error | null,
  variables: undefined as { payload?: { itemId?: string } } | undefined,
  /** What the next change is refused with, if anything. */
  refuses: null as Error | null,
  /** That a change is still going. */
  pending: false,
  /** What a filing waits for, to hold its answer back: the screen has to move without it. */
  answer: null as Promise<unknown> | null,
  /** Every start of an agent asked for, and what it answers. */
  startAgent: vi.fn((_args?: unknown) => Promise.resolve()),
  /** Where the router was asked to go. */
  navigate: vi.fn((_args?: unknown) => Promise.resolve()),
}));

vi.mock('@tanstack/react-router', async () => ({
  ...(await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')),
  useNavigate: () => held.navigate,
}));

/** The Split window is `SplitDialog.test.tsx`'s: here, only that a menu opens it and on which Item. */
vi.mock('../../../src/components/SplitDialog', () => ({ default: ({ itemId }: { itemId: string }) => <div role="dialog" aria-label={`Split ${itemId}`} /> }));

/**
 * A mutation, in the shape the real one has: a refusal it *holds* rather than
 * one the test hands out.
 *
 * Written with state because the alternative is choreography. `reset` only
 * matters through what it takes off the screen, and a mock that returned a
 * fixed error made that unobservable - the only thing left to assert was that
 * reset had been called, which is what the testing skill rules out.
 *
 * `held.refuses` is what a change is refused with, so a test can make the next
 * one fail the way the server would.
 */
vi.mock('../../../src/api/queries', async () => {
  const { useState } = await vi.importActual<typeof import('react')>('react');
  return {
    useCommand: () => {
      const [error, setError] = useState<Error | null>(held.error);
      return {
        mutate: (args: unknown, options?: unknown) => {
          if (held.refuses) setError(held.refuses);
          held.mutate(args, options);
        },
        // Done, Dismiss and every filing are sent this way: the offer to undo is made at the click, so the row waits on nothing.
        mutateAsync: (args: unknown) => {
          held.mutate(args);
          if (held.answer) return held.answer;
          return held.refuses ? Promise.reject(held.refuses) : Promise.resolve({ ok: true, applied: true });
        },
        reset: () => setError(null),
        isPending: held.pending,
        error,
        // What the real mutation carries: the last change asked for. A refusal
        // is attributed by it, so a mock without it would make every refusal
        // look like somebody else's.
        variables: held.variables,
      };
    },
    useSendCommand: () => held.send,
    useStartAgent: () => ({ mutateAsync: held.startAgent }),
    ...(({ refusalFrom, whyNotDone }) => ({ refusalFrom, whyNotDone }))(
      await vi.importActual<typeof import('../../../src/api/queries')>('../../../src/api/queries'),
    ),
    workspacesQuery: {
      queryKey: ['workspaces'],
      queryFn: () => Promise.resolve({ workspaces: held.workspaces }),
    },
    // What the panels hold *now*, which the orders a run of filings carries are
    // built from. Reads `held` afresh, so a test whose `send` files something
    // sees it here the way the real one sees the re-read.
    useLatestSnapshot: () => (workspaceId: string) => Promise.resolve({
      workspace: { id: workspaceId },
      items: held.items,
      dashboards: held.dashboards,
      panels: held.panels,
      layouts: [],
      associations: [],
      attachments: [],
      series: [],
    itemFormPresentation: 'centered',
    followUpDays: 3,
    replyDays: 1,
    duplicates: held.duplicates,
      whiteboards: { layouts: [], boxes: [], lineKinds: [], links: [], lines: [], linkEnds: [], cards: held.cards },
      filings: held.filings,
      children: held.children,
      stageLists: held.stageLists,
      generatedAt: '2026-08-31T09:00:00.000Z',
    }),
    snapshotQuery: (workspaceId: string) => ({
      queryKey: ['snapshot', workspaceId],
    queryFn: (): Promise<WorkspaceSnapshot> =>
      Promise.resolve({
        workspace: {
          id: workspaceId,
          tenantId: 'tenant',
          name: 'Work',
          color: '#6f62b5',
          bar: '#dbd7ee',
          ground: '#e3e1f2',
          header: '#d2cdea',
        },
        items: held.items,
        dashboards: held.dashboards,
        panels: held.panels,
        layouts: [],
        associations: [],
        attachments: [],
        series: [],
    itemFormPresentation: 'centered',
    followUpDays: 3,
    replyDays: 1,
    duplicates: held.duplicates,
        whiteboards: { layouts: [], boxes: [], lineKinds: [], links: [], lines: [], linkEnds: [], cards: held.cards },
        filings: held.filings,
        children: held.children,
        stageLists: held.stageLists,
        stories: held.stories,
        digestPanelId: held.digestPanelId,
        agentRuns: held.agentRuns,
        generatedAt: '2026-08-31T09:00:00.000Z',
      } as WorkspaceSnapshot),
    }),
  };
});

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
    filingSuggestions: null,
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

const TODAY: Dashboard = { id: 'd-today', tenantId: 'tenant', workspaceId: 'ws-work', name: 'Today' };
const RESEARCH: Dashboard = {
  id: 'd-research',
  tenantId: 'tenant',
  workspaceId: 'ws-work',
  name: 'Research',
};

function aPanel(id: string, dashboardId: string, name: string): Panel {
  return { id, tenantId: 'tenant', dashboardId, name, kind: 'items' as const, neverPropose: false, filter: null, sort: null, columns: null };
}

function aWorkspace(id: string, name: string): Workspace {
  return {
    id,
    tenantId: 'tenant',
    name,
    color: '#6f62b5',
    bar: '#dbd7ee',
    ground: '#e3e1f2',
    header: '#d2cdea',
  };
}

const BART = anItem('11111111-1111-7111-8111-000000000001', 'Reply to Bart');
const LISA = anItem('11111111-1111-7111-8111-000000000002', 'Reply to Lisa');
const MAGGIE = anItem('11111111-1111-7111-8111-000000000003', 'Reply to Maggie');

/**
 * An item with a next action, which the row draws on a line of its own and no
 * dialog names it by: every other fixture here has none, so nothing else in this
 * file can tell a dialog naming the title from one naming the next action.
 */
const WITH_A_NEXT_ACTION: Item = {
  ...anItem('11111111-1111-7111-8111-000000000009', 'Part 11'),
  nextAction: 'Ask Novy about the part 11 tolerances',
};

/**
 * The box a drop is handled on: the rows and the empty message both sit inside
 * it, so it is one parent up from whichever of them is drawn.
 */
function theListBox(): HTMLElement {
  const rows = screen.queryByRole('list');
  return (rows ?? screen.getByText('Nothing to deal with.')).parentElement!;
}

/**
 * A row let go over the list.
 *
 * The snapshot has to have settled first: what a list can file is read from it,
 * and a drop against a list that has not read one yet finds no item and does
 * nothing at all - which reads exactly like the drop being refused.
 *
 * **The place cannot be aimed at here.** jsdom reports every rectangle as zero
 * and does not carry a pointer position through a drop event, so which gap a
 * position picks out is tests/unit/dropAt.test.ts's rule and the browser walk's.
 */
async function dropOnto(itemId: string, clientY = 1, keys: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) {
  await act(async () => {});
  await act(async () => {});
  const dataTransfer = {
    types: [ITEM_BEING_DRAGGED],
    getData: (type: string) => (type === ITEM_BEING_DRAGGED ? itemId : ''),
    setData: vi.fn(),
    dropEffect: '',
  };
  fireEvent.dragOver(theListBox(), { dataTransfer, clientY });
  // jsdom carries no key through a drag event, so each is put on the event itself, as `drag` does for a drop onto a row.
  const letGo = createEvent.drop(theListBox(), { dataTransfer, clientY });
  for (const [key, value] of Object.entries(keys)) Object.defineProperty(letGo, key, { value });
  fireEvent(theListBox(), letGo);
}

/** The cache the list reads the snapshot from, so a test can say what the re-read after a change finds. */
let theClient: QueryClient;

async function showList({
  items = [BART],
  openDashboardId = null as string | null,
  panelId = null as string | null,
  gathered = false,
  sorted = false,
  categoryHeaded = false,
  dateHeaded = false,
  groups = undefined as FilterGroup[] | undefined,
  groupByProposal = false,
  columns = null as PanelColumns | null,
  onTakeOffTheWhiteboard = undefined as (() => void) | undefined,
  asACardMenu = false,
  itsCard = undefined as { takeOff: () => Promise<unknown>; putBack: () => Promise<unknown> } | undefined,
  capture = undefined as ((opening: CaptureOpening) => void) | undefined,
}: {
  onTakeOffTheWhiteboard?: (() => void) | undefined;
  asACardMenu?: boolean;
  itsCard?: { takeOff: () => Promise<unknown>; putBack: () => Promise<unknown> } | undefined;
  capture?: ((opening: CaptureOpening) => void) | undefined;
  columns?: PanelColumns | null;
  groupByProposal?: boolean;
  items?: Item[];
  openDashboardId?: string | null;
  panelId?: string | null;
  gathered?: boolean;
  sorted?: boolean;
  categoryHeaded?: boolean;
  dateHeaded?: boolean;
  groups?: FilterGroup[] | undefined;
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  theClient = client;
  render(
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <CaptureOpenerContext.Provider value={capture ?? null}>
        <ItemList
          workspaceId="ws-work"
          items={items}
          openDashboardId={openDashboardId}
          panelId={panelId}
          gathered={gathered}
          sorted={sorted}
          categoryHeaded={categoryHeaded}
          dateHeaded={dateHeaded}
          groups={groups}
          groupByProposal={groupByProposal}
          columns={columns}
          onTakeOffTheWhiteboard={onTakeOffTheWhiteboard}
          itsCard={itsCard}
          asACardMenu={asACardMenu}
          emptyMessage="Nothing to deal with."
        />
        <StageLossQuestion />
        <DragKeyLabel />
        </CaptureOpenerContext.Provider>
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  // **Waited for, not flushed.** What a list can file is read from the
  // snapshot, and a drop against a list that has not read one yet does nothing
  // at all - which reads exactly like the drop being refused. Asked of the
  // cache rather than of the screen, because an empty list draws nothing that
  // says the read has happened.
  await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
  return userEvent.setup();
}

describe('Item editing', () => {
  describe('a dialog names an item the way its row does', () => {
    // The bug this holds: every dialog and undo offer read `title` directly
    // rather than asking what the row shows, so each named an item by a text
    // the row was not showing. Found in the browser, which is the only tier
    // that reads these dialogs - and this is the level that can hold it.
    it('names it by its title rather than by its next action, in the picker', async () => {
      const user = await showList({ items: [WITH_A_NEXT_ACTION], openDashboardId: TODAY.id });

      const dialog = await openFiling(user);

      expect(dialog).toHaveTextContent('Part 11');
      expect(dialog).not.toHaveTextContent('Ask Novy about the part 11 tolerances');
    });

    it('names it the same way in the offer to undo what just happened', async () => {
      // The offer waits for the change to land, which this file's mutation
      // never does by itself.
      held.mutate.mockImplementation((_args, options?: { onSuccess?: () => void }) =>
        options?.onSuccess?.(),
      );
      const user = await showList({ items: [WITH_A_NEXT_ACTION], openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      const offer = await screen.findByRole('status');
      expect(offer).toHaveTextContent('Part 11');
      expect(offer).not.toHaveTextContent('Ask Novy about the part 11 tolerances');
    });
  });

  describe('a list’s rows wear ↻ where the Item itself repeats', () => {
    it('says how often on the one that repeats, and nothing on the one that does not', async () => {
      await showList({ items: [{ ...BART, repeatFrequency: 'weekly', repeatAnchorOn: '2026-09-07' }, WITH_A_NEXT_ACTION] });

      const marks = screen.getAllByRole('img', { name: /^Recurring/ });
      expect(marks).toHaveLength(1);
      expect(marks[0]).toHaveAccessibleName('Recurring weekly on Monday');
      expect(marks[0]!.closest('li')).toHaveTextContent(BART.title!);
    });
  });
});

/** Move to… lives in the row's Place ▸ submenu, which opens the same window as an Inbox row's File…. */
async function openThePicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Item actions' }));
  return openPickerFromTheOpenMenu(user);
}

/** Move to… chosen from the row menu that is already open. */
async function openPickerFromTheOpenMenu(user: ReturnType<typeof userEvent.setup>) {
  await chooseFromSubmenu(user, 'Place', 'Move to…');
  return screen.findByRole('dialog');
}

/** Move to… › Child of an Item from the row menu that is open, with the Item called `title` picked: the way a row is put inside another. */
async function putInsideFromTheMenu(user: ReturnType<typeof userEvent.setup>, title: string) {
  const dialog = await openPickerFromTheOpenMenu(user);
  await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
  await user.click(within(dialog).getByRole('button', { name: title }));
}

/** File… is an Inbox row's one way to file, and its Panels are one choice away (issue 2039). */
async function openFiling(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Item actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'File…' }));
  return screen.findByRole('dialog');
}

/** What the picker offers to put the item, top to bottom - not the + that makes a panel. */
function offered(dialog: HTMLElement): string[] {
  return within(dialog)
    .getAllByRole('button')
    .filter((button) => !/^Add a panel to /.test(button.getAttribute('aria-label') ?? ''))
    .map((button) => button.textContent ?? '')
    .filter((label) => label !== 'Cancel');
}

beforeEach(() => {
  held.items = [BART];
  held.filings = [];
  held.stageLists = [];
  held.children = [];
  foldEveryParent();
  held.dashboards = [TODAY, RESEARCH];
  held.panels = [
    aPanel('p-falcon', TODAY.id, 'Falcon'),
    aPanel('p-anna', TODAY.id, 'Anna'),
    aPanel('p-reading', RESEARCH.id, 'To read'),
  ];
  held.workspaces = [aWorkspace('ws-work', 'Work'), aWorkspace('ws-home', 'Home')];
  held.duplicates = [];
  held.stories = [];
  held.digestPanelId = null;
  held.agentRuns = [];
  held.cards = [];
  held.error = null;
  held.variables = { payload: { itemId: BART.id } };
  held.refuses = null;
  held.pending = false;
  held.answer = null;
  held.mutate = vi.fn();
  held.send = vi.fn(() => Promise.resolve());
  held.navigate = vi.fn(() => Promise.resolve());
  localStorage.clear();
});

describe('Panels', () => {
  // An Inbox row files with File…; Move to… is a Panel row's, so these are asked of one (issue 2039).
  describe('moving an item offers every panel of the workspace, the dashboard you are on first', () => {
    const onFalcon = () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
    };

    it('lists every other Panel by Dashboard, and then the Inbox, leaving out the Panel the row is on', async () => {
      onFalcon();
      const user = await showList({ openDashboardId: RESEARCH.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);

      expect(offered(dialog)).toEqual(['Anna', 'To read', 'Inbox']);
      expect(within(dialog).queryByText('Suggested')).toBeNull();
    });

    it('offers the Inbox as somewhere to put it back', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-anna' });

      const dialog = await openThePicker(user);

      expect(within(dialog).getByRole('button', { name: /^Inbox/ })).toBeVisible();
    });
    /**
     * A panel that gathers what it shows draws nothing filed onto it, so an
     * item filed onto one would leave the Inbox and be
     * on no screen at all. Offered nowhere here, including in the
     * recently-filed-into list above the tree - which is the same rule, and
     * would be a second place to forget it.
     *
     * That the store refuses the filing anyway, however the request is made, is
     * proved in apps/api/tests/integration/http/panel-items.test.ts: the app's
     * scoping is presentation rather than protection.
     */
    it.each([
      { situation: 'one that gathers what it shows', kind: 'filter' as const },
    ])('offers no $situation', async ({ kind }) => {
      held.panels = [
        ...held.panels,
        { ...aPanel('p-words', TODAY.id, 'What matters'), kind },
      ];
      onFalcon();
      const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);

      expect(offered(dialog).join(' ')).not.toContain('What matters');
    });

    it('still opens for a workspace whose only dashboard has no panels, offering the Inbox', async () => {
      held.dashboards = [TODAY];
      held.panels = [];
      const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-gone' });

      const dialog = await openThePicker(user);

      expect(offered(dialog)).toEqual(['Inbox']);
    });
  });

  describe('choosing where an item goes files it there, at the top of that panel', () => {
    it('sends the panel and the order it lands in', async () => {
      held.items = [BART, anItem('11111111-1111-7111-8111-000000000002', 'Renew the domain')];
      held.filings = [{ panelId: 'p-falcon', itemId: held.items[1]!.id, position: 0 }];
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({
            itemId: BART.id,
            panelId: 'p-falcon',
            order: [BART.id, held.items[1]!.id],
            // Browsed to in File…, never a suggestion taken.
            how: 'chosen',
          }),
        }),
      );
    });

    it('names the items the panel holds but does not draw, so the move is not refused', async () => {
      // The regression: the order was built from what the panel *draws*, which
      // leaves out an item that has been finished while its filing stays. The
      // server compares against every filing, so a panel that had ever held a
      // completed item refused everything filed onto it afterwards, for good.
      const finished = anItem('11111111-1111-7111-8111-000000000003', 'Already handled');
      finished.completedAt = '2026-08-31T09:00:00.000Z';
      held.items = [BART, finished];
      held.filings = [{ panelId: 'p-falcon', itemId: finished.id, position: 0 }];
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      // Both of them named. Which comes first is not the claim: a row the panel
      // does not draw has no place on the screen for anything to be moved above
      // or below, so where it sits among the held order says nothing a person
      // could see.
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            order: expect.arrayContaining([BART.id, finished.id]),
          }),
        }),
      );
      expect(held.mutate.mock.calls[0]![0].payload.order).toHaveLength(2);
    });

    it('sends no order when it is being put back in the Inbox, which has none', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-anna' });

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: /^Inbox/ }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ panelId: null, order: [] }),
        }),
      );
    });

    it('takes the refusal away when the next question is opened', async () => {
      // A refusal is said above the rows once the picker has closed, and is about
      // the move it followed: the next question starts without it.
      held.refuses = new CommandRefused(409, 'this panel changed while you were looking at it');
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('this panel changed while you were looking at it');

      await openFiling(user);

      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not say one Item’s refusal in the question open about another', async () => {
      const lateAnswer = Promise.withResolvers<unknown>();
      held.answer = lateAnswer.promise;
      const other = anItem('11111111-1111-7111-8111-000000000002', 'Call Anna');
      const user = await showList({ items: [BART, other], openDashboardId: TODAY.id });

      const [first, second] = await screen.findAllByRole('button', { name: 'Item actions' });
      await user.click(first!);
      await user.click(await screen.findByRole('menuitem', { name: 'File…' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Falcon' }));
      // The second Item's question is open when the first one's refusal arrives.
      await user.click(second!);
      await user.click(await screen.findByRole('menuitem', { name: 'File…' }));
      const dialog = await screen.findByRole('dialog');
      lateAnswer.reject(new CommandRefused(409, 'this panel changed while you were looking at it'));

      await screen.findByText('this panel changed while you were looking at it');
      expect(within(dialog).queryByText('this panel changed while you were looking at it')).toBeNull();
    });

    it('closes the question and offers the way back at the click, before the server has answered', async () => {
      // The screen moves on the press: nothing waits for the answer.
      held.answer = new Promise(() => {});
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('“Reply to Bart” moved to Falcon');
      expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    });

    it('takes the way back off the bar when the filing is refused', async () => {
      held.refuses = new CommandRefused(409, 'this panel changed while you were looking at it');
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    });

    it('sends nothing when the question is cancelled', async () => {
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(held.mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  /**
   * "Propose where a captured note belongs, without filing it there" (issue
   * 298): taking a proposal calls `move` directly, the same function the
   * picker's own choice calls, so this is the same send the picker cases above
   * already prove the shape of - what is new here is only that a proposal
   * resolves to a Panel's name, and that taking it needs no dialog at all.
   */
  describe('a proposed panel is drawn as a chip, and taken with one click', () => {
    const proposed = { ...BART, filingSuggestions: [taskOn('p-falcon', 'sure', 'a Falcon question')] };

    it('draws what it does and the panel, resolved from the id the item carries', async () => {
      await showList({ items: [proposed] });

      const hover = 'On Falcon (Today ▸ Falcon) - a Falcon question (Claude is sure)';
      const chip = screen.getByRole('button', { name: hover });
      expect(chip).toHaveTextContent('On Falcon');
      expect(chip).toHaveAttribute('title', hover);
    });

    it('draws nothing where the dashboard of the panel proposed is not in the snapshot', async () => {
      held.dashboards = [RESEARCH];
      await showList({ items: [proposed] });

      expect(screen.queryByRole('button', { name: /^On/ })).toBeNull();
    });

    it('draws nothing where the panel proposed no longer exists', async () => {
      await showList({ items: [{ ...BART, filingSuggestions: [taskOn('p-gone')] }] });

      expect(screen.queryByRole('button', { name: /^On/ })).toBeNull();
    });

    it('sends the same move the picker would, naming the panel proposed, when taken at once', async () => {
      await showList({ items: [proposed] });

      // The chip opens File…, and a double-click with Alt held (like Enter on the row) takes the proposal there and then.
      fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon', how: 'suggestion' }),
        }),
      );
    });

    it('offers no chip once the item is filed - the only place a proposal is drawn', async () => {
      await showList({ items: [proposed], panelId: 'p-falcon' });

      expect(screen.queryByRole('button', { name: /^On/ })).toBeNull();
    });

    // "Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel" (issue 2040).
    it.each([
      { situation: 'a sure one is green', sureness: 'sure' as const, said: 'sure', colour: 'text-cat-green' },
      { situation: 'a likely one is amber', sureness: 'likely' as const, said: 'fairly sure', colour: 'text-cat-amber' },
      { situation: 'a guess is grey', sureness: 'maybe' as const, said: 'guessing', colour: 'text-cat-grey' },
    ])('$situation, and opens File… the same', async ({ sureness, said, colour }) => {
      const user = await showList({ items: [{ ...BART, filingSuggestions: [taskOn('p-falcon', sureness, 'a Falcon question')] }] });

      const chip = screen.getByRole('button', { name: /^On Falcon/ });
      expect(chip).toHaveAttribute('title', `On Falcon (Today ▸ Falcon) - a Falcon question (Claude is ${said})`);
      expect(chip.className).toContain(colour);
      await user.click(chip);

      // On an Inbox row the chip is one more way into File… (issue 2039): nothing is filed until a choice is made there.
      expect(await screen.findByRole('dialog')).toHaveTextContent('File “Reply to Bart”');
      expect(held.mutate).not.toHaveBeenCalled();
    });
  });

  describe('an Inbox row files with File…, and a Panel row keeps its menu', () => {
    const menuOf = async (user: Awaited<ReturnType<typeof showList>>) => {
      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      return (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent ?? '');
    };

    it('offers File… on an Inbox row, in place of Move to…, with no Place ▸ and no way to Combine', async () => {
      const user = await showList({ openDashboardId: TODAY.id });

      const entries = await menuOf(user);

      expect(entries).toContain('File…');
      for (const gone of ['Move to…', 'Add as child of…', 'Combine with…']) expect(entries).not.toContain(gone);
      expect(entries.some((entry) => /^(Place|Children)/.test(entry))).toBe(false);
    });

    it.each([
      { situation: 'one paragraph', description: 'Pay the rent before Friday.', greyed: true },
      { situation: 'no description at all', description: null, greyed: true },
      { situation: 'one list of three lines', description: '- Pay the rent\n- Book the ferry\n- Ask Sam', greyed: false },
    ])('greys out Split… on a row’s menu and says why only where there is nothing to cut between: $situation', async ({ description, greyed }) => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [{ ...BART, description }], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await menuOf(user);
      await submenuEntries(user, 'Children');

      const split = screen.getByRole('menuitem', { name: /^Split…/ });
      if (greyed) {
        expect(split).toHaveAttribute('aria-disabled', 'true');
        expect(split).toHaveTextContent('Nothing to split: it holds one paragraph');
      } else {
        expect(split).not.toHaveAttribute('aria-disabled');
        expect(split).not.toHaveTextContent('Nothing to split');
      }
    });

    it('groups a Panel row’s menu: Move to… in Place ▸, Split… in Children ▸, no File…, and no Add as child of…, Combine with… or Take out of', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [{ ...BART, description: 'Pay the rent.\n\nBook the ferry.' }], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const entries = await menuOf(user);

      expect(entries).not.toContain('File…');
      expect(entries.filter((entry) => /^(Place|Children)/.test(entry))).toEqual(['Place▸', 'Children▸']);
      expect(await submenuEntries(user, 'Place')).toEqual(['Move to…', 'Also show on…', 'Remove from this panel']);
      await user.keyboard('{ArrowLeft}');
      expect(await submenuEntries(user, 'Children')).toEqual(['Split…']);
      for (const gone of ['Add as child of…', 'Combine with…']) expect(entries).not.toContain(gone);
    });

    it('draws a Filter panel’s row with no Place ▸ and no Combine with…, since it has no Panel to move the Item from', async () => {
      const user = await showList({ openDashboardId: TODAY.id, gathered: true });

      const entries = await menuOf(user);

      expect(entries).not.toContain('File…');
      expect(entries).not.toContain('Combine with…');
      expect(entries.some((entry) => /^Place/.test(entry))).toBe(false);
    });
    it('opens File… for the row, on its menu entry', async () => {
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);

      expect(dialog).toHaveTextContent('File “Reply to Bart”');
      expect(within(dialog).getByText('Suggested')).toBeVisible();
      expect(within(dialog).getByText('Or choose yourself')).toBeVisible();
    });
  });

  /** "Keep a Panel out of proposals with Never propose" (issue 848). */
  describe('a chip naming a panel flagged Never propose is not drawn and cannot be taken', () => {
    const proposed = { ...BART, filingSuggestions: [taskOn('p-falcon', 'sure', 'a Falcon question')] };
    const flagFalcon = (neverPropose: boolean) => {
      held.panels = held.panels.map((panel) => (panel.id === 'p-falcon' ? { ...panel, neverPropose } : panel));
    };

    it.each([
      { situation: 'while the panel is flagged', flagged: true, chips: 0 },
      { situation: 'once the flag is cleared', flagged: false, chips: 1 },
    ])('draws the chip $situation as it should', async ({ flagged, chips }) => {
      flagFalcon(flagged);
      await showList({ items: [proposed] });

      expect(screen.queryAllByRole('button', { name: /^On Falcon/ })).toHaveLength(chips);
    });

    it('files nothing when the row is alt-double-clicked', async () => {
      flagFalcon(true);
      await showList({ items: [proposed] });

      fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

      expect(held.mutate.mock.calls.map(([sent]) => (sent as { name: string }).name)).not.toContain(
        'move_item_to_panel',
      );
    });
  });

  /**
   * "Group a Filter panel's items by the Dashboard or Panel they are filed on"
   * (issue 805): which groups there are is `packages/shared/tests/unit/domain/filter-groups.test.ts`'s; what is
   * asked here is that a row under a heading is told the right answer for where
   * it is drawn, which only a list reading the snapshot can decide.
   */
  describe('a row under a Panel heading', () => {
    const FILTER_ID = 'p-gather';
    const under = (name: string, panelId: string | null): FilterGroup => ({
      key: panelId ?? name,
      name,
      dashboardId: TODAY.id,
      dashboardName: panelId === null ? null : TODAY.name,
      panelId,
      items: [BART],
    });

    it('names no other Panel its item is filed on: a row draws no "also in" line', async () => {
      held.panels = [...held.panels, { ...aPanel(FILTER_ID, TODAY.id, 'Needs filing'), kind: 'filter' as const }];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
      ];

      await showList({ panelId: FILTER_ID, gathered: true, groups: [under('Falcon', 'p-falcon')] });

      expect(screen.queryByText(/^also in/)).toBeNull();
    });

    it('draws a heading per group with its own count, the Panel first and its Dashboard after', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];

      await showList({
        panelId: FILTER_ID,
        gathered: true,
        groups: [under('Falcon', 'p-falcon'), under('Today', null)],
      });

      const [panelHeading, dashboardHeading] = screen.getAllByRole('heading', { level: 4 });
      expect(within(panelHeading!).getByText('Falcon')).toBeVisible();
      expect(within(panelHeading!).getByText('· Today')).toBeVisible();
      expect(within(panelHeading!).getByText('1')).toBeVisible();
      expect(within(dashboardHeading!).getByText('Today')).toBeVisible();
      expect(within(dashboardHeading!).queryByText(/·/)).toBeNull();
    });

    describe('a heading goes to the Panel or Dashboard it names', () => {
      const ELSEWHERE = { id: 'd-privé', name: 'Privé' };
      const heading = (name: string, panelId: string | null, dashboard = TODAY as { id: string; name: string }): FilterGroup => ({
        key: panelId ?? dashboard.id,
        name,
        dashboardId: dashboard.id,
        dashboardName: panelId === null ? null : dashboard.name,
        panelId,
        items: [BART],
      });
      /** What the heading asked the board for, starting from no request: it is held across tests. */
      const shown = () => {
        const seen = renderHook(() => useShowRequest());
        if (seen.result.current) act(() => settleTheShowRequest(seen.result.current!));
        return seen;
      };

      it('switches to the Dashboard of a Panel on another one and asks to land on it, with no Items', async () => {
        const seen = shown();
        const user = await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Tasks', 'p-tasks', ELSEWHERE)],
        });

        await user.click(screen.getByRole('button', { name: 'Go to Tasks · Privé' }));

        expect(held.navigate).toHaveBeenCalledWith(
          expect.objectContaining({ params: { workspaceId: 'ws-work', dashboardId: ELSEWHERE.id } }),
        );
        expect(seen.result.current).toMatchObject({ dashboardId: ELSEWHERE.id, panelId: 'p-tasks', itemIds: [] });
      });

      it('asks to land on a Panel of the Dashboard already open without switching', async () => {
        const seen = shown();
        const user = await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Falcon', 'p-falcon')],
        });

        await user.click(screen.getByRole('button', { name: 'Go to Falcon · Today' }));

        expect(held.navigate).not.toHaveBeenCalled();
        expect(seen.result.current).toMatchObject({ dashboardId: TODAY.id, panelId: 'p-falcon', itemIds: [] });
      });

      it('goes on Enter from the keyboard as on a click', async () => {
        const seen = shown();
        const user = await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Tasks', 'p-tasks', ELSEWHERE)],
        });

        screen.getByRole('button', { name: 'Go to Tasks · Privé' }).focus();
        await user.keyboard('{Enter}');

        expect(held.navigate).toHaveBeenCalledTimes(1);
        expect(seen.result.current).toMatchObject({ panelId: 'p-tasks' });
      });

      it('switches to the Dashboard a Dashboard heading names, asking to land on no Panel', async () => {
        const seen = shown();
        const user = await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Privé', null, ELSEWHERE)],
        });

        await user.click(screen.getByRole('button', { name: 'Go to Privé' }));

        expect(held.navigate).toHaveBeenCalledWith(
          expect.objectContaining({ params: { workspaceId: 'ws-work', dashboardId: ELSEWHERE.id } }),
        );
        expect(seen.result.current).toBeNull();
      });

      it('does nothing on the Dashboard already open', async () => {
        const seen = shown();
        const user = await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Today', null)],
        });

        await user.click(screen.getByRole('button', { name: 'Go to Today' }));

        expect(held.navigate).not.toHaveBeenCalled();
        expect(seen.result.current).toBeNull();
      });

      it('names where it goes in a tooltip and keeps the count outside the button', async () => {
        await showList({
          panelId: 'p-gather',
          gathered: true,
          openDashboardId: TODAY.id,
          groups: [heading('Tasks', 'p-tasks', ELSEWHERE)],
        });

        const button = screen.getByRole('button', { name: 'Go to Tasks · Privé' });
        expect(button).toHaveAttribute('title', 'Go to Tasks · Privé');
        expect(button).toHaveTextContent('Tasks · Privé');
        // The count is the heading's other child, never inside the button.
        expect(button.parentElement!.lastElementChild).not.toBe(button);
        expect(button.contains(button.parentElement!.lastElementChild)).toBe(false);
      });
    });

    it('draws its rows as the one list where no heading holds them, rather than an empty well', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];

      await showList({ panelId: FILTER_ID, gathered: true, groups: [] });

      expect(screen.queryByRole('heading', { level: 4 })).toBeNull();
      expect(screen.getByText(BART.title)).toBeInTheDocument();
    });
  });

  describe('a grouped Filter panel draws each heading across the Panel with its own rows in columns under it', () => {
    const FILTER_ID = 'p-gather';
    const under = (name: string, panelId: string, items: Item[]): FilterGroup => ({
      key: panelId,
      name,
      dashboardId: TODAY.id,
      dashboardName: TODAY.name,
      panelId,
      items,
    });

    it('puts the columns on each group’s own list and leaves its heading outside them', async () => {
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: LISA.id, position: 1 },
        { panelId: 'p-anna', itemId: MAGGIE.id, position: 0 },
      ];

      await showList({
        items: [BART, LISA, MAGGIE],
        panelId: FILTER_ID,
        gathered: true,
        columns: 'medium',
        groups: [under('Falcon', 'p-falcon', [BART, LISA]), under('Anna', 'p-anna', [MAGGIE])],
      });

      const headings = screen.getAllByRole('heading', { level: 4 });
      expect(headings).toHaveLength(2);
      const underHeading = (heading: HTMLElement) =>
        [...heading.parentElement!.querySelectorAll<HTMLElement>('li[data-item-row]')].map((one) => one.dataset.itemId);
      for (const heading of headings) expect(heading.closest('div[style*="flex"]')).toBeNull();
      // Which heading a row sits under is structure, not layout.
      expect(underHeading(headings[0]!)).toEqual([BART.id, LISA.id]);
      expect(underHeading(headings[1]!)).toEqual([MAGGIE.id]);
    });

    it('stacks the rows under each heading per column, dealt by position within the group', async () => {
      const SIX = ['one', 'two', 'three'].map((title, at) => anItem(`11111111-1111-7111-8111-00000000009${at}`, title));
      held.items = SIX;
      held.filings = SIX.map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);

      try {
        await showList({
          items: SIX,
          panelId: FILTER_ID,
          gathered: true,
          columns: 'medium',
          groups: [under('Falcon', 'p-falcon', SIX)],
        });

        const heading = screen.getByRole('heading', { level: 4 });
        const stacks = [...heading.parentElement!.querySelectorAll<HTMLElement>('div[style*="flex"] > ul')];
        expect(stacks.map((stack) => [...stack.querySelectorAll<HTMLElement>('li[data-item-row]')].map((one) => one.dataset.itemId))).toEqual([
          [SIX[0]!.id, SIX[2]!.id],
          [SIX[1]!.id],
        ]);
      } finally {
        width.mockRestore();
      }
    });

    it('draws no columns on a list that was not set to them', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];

      await showList({ panelId: FILTER_ID, gathered: true, groups: [under('Falcon', 'p-falcon', [BART])] });

      expect(document.querySelector('div[style*="flex"] > ul')).toBeNull();
    });
  });

  describe('what just happened can be put back, until the offer runs out', () => {
    /** A move that really landed, which is what the offer of an undo waits for. */
    function movesFor(item: string) {
      held.mutate = vi.fn();
      return item;
    }

    it.each([
      {
        situation: 'filed out of the Inbox',
        filings: [] as { panelId: string; itemId: string; position: number }[],
        putBack: { panelId: null, order: [] as string[] },
      },
      {
        situation: 'moved from another panel',
        filings: [{ panelId: 'p-anna', itemId: BART.id, position: 1 }],
        putBack: { panelId: 'p-anna', order: [BART.id] },
      },
    ])('offers it back to where it was, $situation', async ({ filings, putBack }) => {
      held.filings = filings;
      movesFor(BART.id);
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
      expect(await screen.findByRole('status')).toHaveTextContent('“Reply to Bart” moved to Falcon');
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ itemId: BART.id, ...putBack }),
        }),
      );
    });

    it('puts it back on every panel it was on, not just the first', async () => {
      // A move takes the item off all of them, so an undo that named one would
      // lose the rest - which became possible the day an item could be on two
      // panels at once ("Ask whether to move an item to a panel or add it to
      // one", issue 142).
      const other = anItem('11111111-1111-7111-8111-000000000008', 'Renew the domain');
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
        { panelId: 'p-reading', itemId: other.id, position: 0 },
        { panelId: 'p-reading', itemId: BART.id, position: 1 },
      ];
      movesFor(BART.id);
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      // The first as a move, which takes it off Falcon; the second as an add,
      // which leaves the first alone.
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ panelId: 'p-anna', order: [BART.id] }),
        }),
      );
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'add_item_to_panel',
          payload: expect.objectContaining({ panelId: 'p-reading', order: [other.id, BART.id] }),
        }),
      );
    });

    it('puts it back in the order the panel it left was in, not at the top of it', async () => {
      const other = anItem('11111111-1111-7111-8111-000000000004', 'Renew the domain');
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-anna', itemId: other.id, position: 0 },
        { panelId: 'p-anna', itemId: BART.id, position: 1 },
      ];
      movesFor(BART.id);
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ panelId: 'p-anna', order: [other.id, BART.id] }),
        }),
      );
    });

    it('says the Inbox by name when that is where it went', async () => {
      movesFor(BART.id);
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-anna' });

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: /^Inbox/ }));

      expect(screen.getByRole('status')).toHaveTextContent('“Reply to Bart” moved to the Inbox');
    });
  });

  describe('a move that fails says why and leaves the item where it was', () => {
    it('says the server’s own words above the rows, with the item still there', async () => {
      held.refuses = new CommandRefused(
        409,
        'The order sent is not the order of that panel any more',
      );
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The order sent is not the order of that panel any more',
      );
      expect(screen.getByText('Reply to Bart')).toBeVisible();
    });

    it('says a change that never reached the server in plain words', async () => {
      held.refuses = new Error('network down');
      const user = await showList({ openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('That did not reach the server. Try again.');
    });
  });

  describe('a list with nothing in it says so', () => {
    it('says what it is empty of rather than showing an empty box', async () => {
      await showList({ items: [] });

      expect(await screen.findByText('Nothing to deal with.')).toBeVisible();
    });
  });
});

describe('Panels', () => {
  describe('a dropped row is sent to the panel it was dropped on, in the place it was dropped', () => {
    /**
     * A row let go over the list, at a gap.
     *
     * **The place cannot be aimed at here.** jsdom reports every rectangle as
     * zero, so every row's middle is the same, and it does not carry a pointer
     * position through a drop event either. Which gap a position picks out is
     * tests/unit/dropAt.test.ts's rule and the browser walk's; what this asks
     * is that a drop reaches the right command with the right panel and the
     * right items in it, which is the wiring.
     */
    const dropOnTheList = dropOnto;

    it('files an item dropped onto a panel, naming that panel and the order', async () => {
      const other = anItem('11111111-1111-7111-8111-000000000005', 'Renew the domain');
      held.items = [BART, other];
      held.filings = [{ panelId: 'p-falcon', itemId: other.id, position: 0 }];
      await showList({ items: [other], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOnTheList(BART.id);

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({
            itemId: BART.id,
            panelId: 'p-falcon',
            // Both of them, in one order. *Which* order is not asked here:
            // jsdom has no layout engine and does not carry a pointer position
            // through a drop event either, so the place a drop picks out
            // belongs to tests/unit/dropAt.test.ts and to the browser walk.
            order: expect.arrayContaining([BART.id, other.id]),
          }),
        }),
      );
      expect(held.mutate.mock.calls[0]![0].payload.order).toHaveLength(2);
    });

    it('takes an item off every panel when it is dropped on the Inbox', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      await showList({ items: [], openDashboardId: null, panelId: null });

      await dropOnTheList(BART.id);

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ panelId: null, order: [] }),
        }),
      );
    });

    it('sends nothing for a drop that is not one of our rows', async () => {
      await showList({ openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});

      // A panel being dragged by its header across the list on its way
      // somewhere else.
      fireEvent.drop(theListBox(), {
        dataTransfer: { types: ['text/plain'], getData: () => 'a panel', setData: vi.fn() },
        clientY: 1,
      });

      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('sends nothing when a row is dragged about inside the Inbox', async () => {
      // The Inbox is by age and has no order, so there is nowhere in it for a
      // row to land: moving one to the Inbox it is already in changes nothing,
      // and it would still offer to be undone.
      held.filings = [];
      await showList({ items: [BART], openDashboardId: null, panelId: null });

      await dropOnTheList(BART.id);

      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('says why a drop was refused, where nothing else would say it', async () => {
      held.refuses = new CommandRefused(409, 'this panel changed while you were looking at it');
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOnto(BART.id);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'this panel changed while you were looking at it',
      );
    });

    it('sends nothing when a row is dropped exactly where it started', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOnTheList(BART.id);

      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('reorders a row dropped elsewhere in its own panel as an add, not a move', async () => {
      // jsdom carries no pointer position through a drop event (see
      // `dropOnto`, above), so every drop resolves to the gap before the
      // first row - which is nowhere to go for the first row itself, but a
      // real move for any other one.
      const other = anItem('11111111-1111-7111-8111-000000000005', 'Renew the domain');
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: other.id, position: 1 },
      ];
      await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOnTheList(other.id);

      // A move takes the item off every other panel showing it, which
      // reordering a row inside this one must not do.
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'add_item_to_panel',
          payload: expect.objectContaining({ panelId: 'p-falcon', order: [other.id, BART.id] }),
        }),
      );
    });

    it('counts the rows the panel draws, not the ones it only holds', async () => {
      // A filing outlives its item being finished, so a panel can hold a row it
      // does not draw. Counting a move among the held order instead of the
      // drawn one made a row dragged to the front rewrite the stored order and
      // change nothing on the screen.
      const finished = anItem('11111111-1111-7111-8111-000000000007', 'Already handled');
      finished.completedAt = '2026-08-31T09:00:00.000Z';
      const other = anItem('11111111-1111-7111-8111-000000000005', 'Renew the domain');
      held.items = [finished, BART, other];
      held.filings = [
        { panelId: 'p-falcon', itemId: finished.id, position: 0 },
        { panelId: 'p-falcon', itemId: BART.id, position: 1 },
        { panelId: 'p-falcon', itemId: other.id, position: 2 },
      ];
      await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOnTheList(other.id);

      // Ahead of the row it passed on the screen, and the row nobody can see
      // stays where it was.
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ order: [finished.id, other.id, BART.id] }),
        }),
      );
    });
  });

  describe('a row under day headings is let go within its day, and goes back when let go on another ("Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
    const madeOn = (item: Item, day: string): Item => ({ ...item, createdAt: `${day}T12:00:00.000Z` });
    const first = madeOn(anItem('11111111-1111-7111-8111-0000000000d1', 'Spiegel'), '2024-03-04');
    const second = madeOn(anItem('11111111-1111-7111-8111-0000000000d2', 'Gewoon'), '2024-03-04');
    const older = madeOn(anItem('11111111-1111-7111-8111-0000000000d3', 'Hagel'), '2024-03-02');
    beforeEach(landItem);

    /** Monday 0-110 (heading, Spiegel, Gewoon), Saturday 110-180 (heading, Hagel): laid out by hand, which jsdom does not. */
    function layOut() {
      let top = 0;
      document.querySelectorAll<HTMLElement>('[data-day-group]').forEach((group) => {
        const groupTop = top;
        group.querySelectorAll<HTMLElement>('[data-day-heading],[data-item-row]').forEach((element) => {
          const height = element.hasAttribute('data-day-heading') ? 30 : 40;
          const from = top;
          top += height;
          element.getBoundingClientRect = () => ({ top: from, height, bottom: from + height }) as DOMRect;
        });
        const bottom = top;
        group.getBoundingClientRect = () => ({ top: groupTop, height: bottom - groupTop, bottom }) as DOMRect;
      });
    }
    async function letGoAt(itemId: string, y: number, from: string | null = 'p-falcon') {
      liftItem(itemId, from);
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => itemId, setData: vi.fn(), dropEffect: '' };
      const box = document.querySelector('[data-day-group]')!.closest('ul')!.parentElement!;
      const over = createEvent.dragOver(box, { dataTransfer });
      Object.defineProperty(over, 'clientY', { value: y });
      Object.defineProperty(over, 'clientX', { value: 150 });
      const taken = !fireEvent(box, over);
      if (taken) {
        const drop = createEvent.drop(box, { dataTransfer });
        Object.defineProperty(drop, 'clientY', { value: y });
        Object.defineProperty(drop, 'clientX', { value: 150 });
        fireEvent(box, drop);
      }
      await act(async () => {});
      return taken;
    }
    async function showDays() {
      held.items = [first, older, second];
      held.filings = [
        { panelId: 'p-falcon', itemId: first.id, position: 0 },
        { panelId: 'p-falcon', itemId: older.id, position: 1 },
        { panelId: 'p-falcon', itemId: second.id, position: 2 },
      ];
      // The rows as the Panel draws them: a day at a time, newest first.
      await showList({ items: [first, second, older], openDashboardId: TODAY.id, panelId: 'p-falcon', dateHeaded: true });
      layOut();
    }

    it('heads each day, newest first, with the rows under it in the order they came', async () => {
      await showDays();

      expect([...document.querySelectorAll('[data-day-heading]')].map((one) => one.textContent)).toEqual(['Monday 4 March 20242', 'Saturday 2 March 20241']);
      expect([...document.querySelectorAll('[data-item-row]')].map((row) => (row as HTMLElement).dataset.itemId)).toEqual([first.id, second.id, older.id]);
    });

    it('sends the new order of the whole Panel when a row is let go lower within its own day, the other day’s row keeping its place', async () => {
      await showDays();

      // Spiegel let go below Gewoon, still inside Monday (30 + 40 + 40 = 110).
      await letGoAt(first.id, 105);

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'add_item_to_panel', payload: expect.objectContaining({ panelId: 'p-falcon', itemId: first.id, order: [older.id, second.id, first.id] }) }),
      );
    });

    it('draws the line only within its own day, and takes it away over another', async () => {
      await showDays();
      const lineDrawn = () => document.querySelectorAll('li[aria-hidden="true"].bg-accent').length;

      liftItem(first.id, 'p-falcon');
      const box = document.querySelector('[data-day-group]')!.closest('ul')!.parentElement!;
      const hover = (y: number) => {
        const over = createEvent.dragOver(box, { dataTransfer: { types: [ITEM_BEING_DRAGGED], getData: () => first.id, setData: vi.fn(), dropEffect: '' } });
        Object.defineProperty(over, 'clientY', { value: y });
        Object.defineProperty(over, 'clientX', { value: 150 });
        fireEvent(box, over);
      };
      hover(105);
      expect(lineDrawn()).toBe(1);
      hover(150);
      expect(lineDrawn()).toBe(0);
    });

    it('sends nothing, and the row goes back, when it is let go on another day', async () => {
      await showDays();

      // Not prevented is the pointer saying no.
      expect(await letGoAt(first.id, 150)).toBe(false);

      expect(held.mutate).not.toHaveBeenCalled();
    });

    describe('in columns, the days are dealt across them one at a time', () => {
      const third = madeOn(anItem('11111111-1111-7111-8111-0000000000d5', 'Donder'), '2024-03-04');

      /** Monday: Spiegel and Donder in the left column, Gewoon in the right (30-110); Saturday: Hagel on the left (140-180). */
      function layOutColumns() {
        const boxes: Record<string, [number, number]> = {
          [first.id]: [0, 30],
          [third.id]: [0, 70],
          [second.id]: [100, 30],
          [older.id]: [0, 140],
        };
        document.querySelectorAll<HTMLElement>('[data-day-group]').forEach((group) => {
          const heading = group.querySelector<HTMLElement>('[data-day-heading]')!;
          const rowsOfIt = [...group.querySelectorAll<HTMLElement>('[data-item-row]')];
          const top = Math.min(...rowsOfIt.map((row) => boxes[row.dataset.itemId!]![1])) - 30;
          heading.getBoundingClientRect = () => ({ top, height: 30, bottom: top + 30 }) as DOMRect;
          rowsOfIt.forEach((row) => {
            const [left, from] = boxes[row.dataset.itemId!]!;
            row.getBoundingClientRect = () => ({ left, top: from, width: 100, height: 40, bottom: from + 40 }) as DOMRect;
          });
          const bottom = Math.max(...rowsOfIt.map((row) => boxes[row.dataset.itemId!]![1] + 40));
          group.getBoundingClientRect = () => ({ top, height: bottom - top, bottom }) as DOMRect;
        });
      }
      async function showDaysInColumns() {
        held.items = [first, older, second, third];
        held.filings = [first, older, second, third].map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
        await showList({ items: [first, second, third, older], openDashboardId: TODAY.id, panelId: 'p-falcon', dateHeaded: true, columns: 'medium' });
        layOutColumns();
      }

      it('sends the new order when a row is let go on the right half of the row beside it, within its own day', async () => {
        const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
        try {
          await showDaysInColumns();
          expect(document.querySelectorAll('[data-column-stack]').length).toBeGreaterThan(1);

          // Spiegel let go on the right half of Gewoon, which is after it: Spiegel, Gewoon, Donder become Gewoon, Spiegel, Donder.
          await letGoAt(first.id, 50);

          expect(held.mutate).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'add_item_to_panel', payload: expect.objectContaining({ itemId: first.id, order: [older.id, second.id, first.id, third.id] }) }),
          );
        } finally {
          width.mockRestore();
        }
      });

      it('sends nothing, and says no, when it is let go on another day', async () => {
        const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
        try {
          await showDaysInColumns();

          expect(await letGoAt(first.id, 150)).toBe(false);

          expect(held.mutate).not.toHaveBeenCalled();
        } finally {
          width.mockRestore();
        }
      });
    });

    it('files a row arriving from elsewhere at the top, wherever it is let go', async () => {
      const arriving = anItem('11111111-1111-7111-8111-0000000000d4', 'Apply the patch');
      held.items = [first, older, second, arriving];
      held.filings = [
        { panelId: 'p-falcon', itemId: first.id, position: 0 },
        { panelId: 'p-falcon', itemId: older.id, position: 1 },
        { panelId: 'p-falcon', itemId: second.id, position: 2 },
      ];
      await showList({ items: [first, second, older], openDashboardId: TODAY.id, panelId: 'p-falcon', dateHeaded: true });
      layOut();

      await letGoAt(arriving.id, 105, null);

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ panelId: 'p-falcon', order: [arriving.id, first.id, older.id, second.id] }) }),
      );
    });
  });

  /**
   * Which order a sort draws is packages/shared/tests/unit/domain/sorting.test.ts; what is asked here
   * is what a sorted Panel's list does with a drop ("Sort a panel of items by
   * the fields you choose", issue 526). That a real drag gets there is the walk
   * in tests/e2e/filing.test.ts.
   */
  describe('a sorted panel takes no row it already holds, and files one arriving at the top of the order you set', () => {
    const other = anItem('11111111-1111-7111-8111-000000000005', 'Renew the domain');

    // Nothing in the air between cases, whatever the last one left carried.
    beforeEach(landItem);

    /** A row carried over the list, from wherever it was picked up; whether the list offered to take it. */
    function carryOver(itemId: string): boolean {
      liftItem(itemId);
      return fireEvent.dragOver(theListBox(), {
        dataTransfer: { types: [ITEM_BEING_DRAGGED], getData: () => itemId, setData: vi.fn(), dropEffect: '' },
      });
    }

    it('refuses a row it holds, whichever list it was picked up from, and sends nothing', async () => {
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: other.id, position: 1 },
        // Also on another panel, which is where this drag is picked up.
        { panelId: 'p-anna', itemId: other.id, position: 0 },
      ];
      await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });

      // Not prevented is the pointer saying no.
      expect(carryOver(other.id)).toBe(true);
      await dropOnto(other.id);

      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('asks move or add of a row it holds that was picked up from another Panel', async () => {
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: other.id, position: 1 },
        { panelId: 'p-anna', itemId: other.id, position: 0 },
      ];
      await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });

      liftItem(other.id, 'p-anna');
      const refused = fireEvent.dragOver(theListBox(), {
        dataTransfer: { types: [ITEM_BEING_DRAGGED], getData: () => other.id, setData: vi.fn(), dropEffect: '' },
      });
      await dropOnto(other.id);

      expect(refused).toBe(false);
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('Anna');
    });

    it('files a row from the Inbox at the top of the order you set, wherever it is let go', async () => {
      const arriving = anItem('11111111-1111-7111-8111-000000000006', 'Apply the patch');
      held.items = [BART, other, arriving];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: other.id, position: 1 },
      ];
      await showList({ items: [other, BART], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });

      expect(carryOver(arriving.id)).toBe(false);
      // Let go past the last row, which on a panel in the order you set lands
      // it at the bottom. jsdom lays nothing out and carries no pointer
      // position on a drop, so both are handed over here.
      document.querySelectorAll('[data-item-row]').forEach((row, at) => {
        row.getBoundingClientRect = () => ({ top: at * 40, height: 40 }) as DOMRect;
      });
      const drop = createEvent.drop(theListBox(), {
        dataTransfer: { types: [ITEM_BEING_DRAGGED], getData: () => arriving.id, setData: vi.fn() },
      });
      Object.defineProperty(drop, 'clientY', { value: 1000 });
      fireEvent(theListBox(), drop);

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          // Let go on a Panel by hand, never a suggestion taken.
          payload: expect.objectContaining({ panelId: 'p-falcon', order: [arriving.id, BART.id, other.id], how: 'chosen' }),
        }),
      );
    });
  });
});

describe('Panels', () => {
  describe('a drop from one panel onto another asks which it is, and sends what was chosen', () => {
    /** An item already filed on another panel, dropped onto this one. */
    async function dropFromAnotherPanel() {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await dropOnto(BART.id);
      return user;
    }

    it('asks, naming the item and the panel it was dropped on', async () => {
      await dropFromAnotherPanel();

      const question = await screen.findByRole('alertdialog');
      expect(question).toHaveTextContent('Move “Reply to Bart” to Falcon, or add it there as well?');
      expect(held.mutate).not.toHaveBeenCalled();
    });

    it.each([
      { key: 'Shift', keys: { shiftKey: true }, sends: 'move_item_to_panel' },
      { key: 'Ctrl', keys: { ctrlKey: true }, sends: 'add_item_to_panel' },
      { key: 'Option', keys: { altKey: true }, sends: 'add_item_to_panel' },
    ])('answers without asking when $key is held: sends $sends', async ({ keys, sends }) => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await dropOnto(BART.id, 1, keys);

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(held.mutate).toHaveBeenCalledTimes(1);
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: sends,
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon' }),
        }),
      );
    });

    it.each([
      { answer: 'Move it here', sends: 'move_item_to_panel' },
      { answer: 'Add it here as well', sends: 'add_item_to_panel' },
    ])('sends $sends when the answer is “$answer”', async ({ answer, sends }) => {
      const user = await dropFromAnotherPanel();

      await user.click(await screen.findByRole('button', { name: answer }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: sends,
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon' }),
        }),
      );
    });

    it.each([
      { situation: 'the question', open: 'ask' as const, cancel: 'Cancel' },
      { situation: 'the picker for adding', open: 'add' as const, cancel: 'Cancel' },
    ])('takes the refusal away when $situation is opened again', async ({ open }) => {
      // The same rule the move picker follows: a refusal is said above the rows
      // once the question has closed, and the next question starts without it.
      held.refuses = new CommandRefused(409, 'this panel changed while you were looking at it');
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];

      if (open === 'ask') {
        await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
        await dropOnto(BART.id);
        const question = await screen.findByRole('alertdialog');
        await userEvent.click(within(question).getByRole('button', { name: 'Move it here' }));
        expect(await screen.findByRole('alert')).toBeVisible();
        await dropOnto(BART.id);
        await screen.findByRole('alertdialog');
      } else {
        held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
        const user = await showList({
          items: [BART],
          openDashboardId: TODAY.id,
          panelId: 'p-falcon',
        });
        await user.click(screen.getByRole('button', { name: 'Item actions' }));
        await chooseFromSubmenu(user, 'Place', 'Also show on…');
        const picker = await screen.findByRole('dialog');
        await user.click(within(picker).getByRole('button', { name: 'Anna' }));
        expect(await screen.findByRole('alert')).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Item actions' }));
        await chooseFromSubmenu(user, 'Place', 'Also show on…');
        await screen.findByRole('dialog');
      }

      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('sends nothing when the question is cancelled, and leaves the item where it was', async () => {
      const user = await dropFromAnotherPanel();

      await user.click(await screen.findByRole('button', { name: 'Cancel' }));

      expect(held.mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it.each([
      {
        situation: 'a row arriving from the Inbox, which is what is filed nowhere',
        filings: [] as { panelId: string; itemId: string; position: number }[],
        drawn: [] as Item[],
      },
      {
        situation: 'a row already on this panel, which is being reordered',
        filings: [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }],
        drawn: [BART],
      },
    ])('does not ask about $situation', async ({ filings, drawn }) => {
      held.filings = filings;
      await showList({ items: drawn, openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await dropOnto(BART.id);

      expect(screen.queryByRole('alertdialog')).toBeNull();
      // A reorder that lands where it started sends nothing; a row from the
      // Inbox is filed. Either way, no question.
      if (drawn.length === 0) {
        expect(held.mutate).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'move_item_to_panel' }),
        );
      }
    });
  });

  describe('a row on a panel can be shown on another as well, or taken off this one', () => {
    async function aRowOnAPanel() {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      return showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });
    }

    it('offers both on a panel, and neither in the Inbox', async () => {
      const user = await aRowOnAPanel();
      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      expect(await submenuEntries(user, 'Place')).toEqual(expect.arrayContaining(['Also show on…', 'Remove from this panel']));

      cleanup();
      held.filings = [];
      const inbox = await showList({ openDashboardId: null, panelId: null });
      await inbox.click(screen.getByRole('button', { name: 'Item actions' }));
      await screen.findAllByRole('menuitem');

      expect(screen.queryByRole('menuitem', { name: /^Place/ })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Also show on…' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Remove from this panel' })).toBeNull();
    });

    it('opens the picker for adding, without the Inbox in it', async () => {
      const user = await aRowOnAPanel();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Also show on…');

      const picker = await screen.findByRole('dialog');
      expect(picker).toHaveTextContent('Also show “Reply to Bart” on');
      // Nothing can be added to the Inbox: it is what is filed nowhere.
      expect(within(picker).queryByRole('button', { name: /^Inbox/ })).toBeNull();

      await user.click(within(picker).getByRole('button', { name: 'Anna' }));
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'add_item_to_panel',
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-anna' }),
        }),
      );
    });

    it('does not offer a panel it is already on, since adding there would change nothing', async () => {
      // The add would change nothing, and its undo would take the item off a
      // panel it was legitimately on.
      const user = await aRowOnAPanel();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Also show on…');
      const picker = await screen.findByRole('dialog');

      expect(within(picker).queryByRole('button', { name: 'Falcon' })).toBeNull();
      expect(within(picker).getByRole('button', { name: 'Anna' })).toBeVisible();
    });

    it('takes it off this panel, naming this panel and no other', async () => {
      const user = await aRowOnAPanel();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Remove from this panel');

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'remove_item_from_panel',
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon' }),
        }),
      );
    });
  });

  describe('a move from a Panel’s row names that Panel, and offers no Panel the Item is on', () => {
    afterEach(landItem);
    const ON_FALCON_AND_ANNA = [
      { panelId: 'p-falcon', itemId: BART.id, position: 0 },
      { panelId: 'p-anna', itemId: BART.id, position: 0 },
    ];

    it('leaves out the Panel the row is on only, and offers the others and the Inbox', async () => {
      held.filings = ON_FALCON_AND_ANNA;
      const user = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);

      expect(offered(dialog)).toEqual(['Anna', 'To read', 'Inbox']);
    });

    it('names the Panel the row is on as the one it is moved from', async () => {
      held.filings = ON_FALCON_AND_ANNA;
      const user = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: 'To read' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ panelId: 'p-reading', fromPanelIds: ['p-falcon'] }),
        }),
      );
    });

    it('names no Panel when it is put in the Inbox, which takes it off every one', async () => {
      held.filings = ON_FALCON_AND_ANNA;
      const user = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: /^Inbox/ }));

      const payload = held.mutate.mock.calls[0]![0].payload as Record<string, unknown>;
      expect(payload).toMatchObject({ panelId: null });
      expect(payload).not.toHaveProperty('fromPanelIds');
    });

    it('names no Panel for a row in the Inbox, which is on none', async () => {
      const user = await showList({ items: [BART], openDashboardId: TODAY.id });

      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      const payload = held.mutate.mock.calls[0]![0].payload as Record<string, unknown>;
      expect(payload).toMatchObject({ panelId: 'p-falcon' });
      expect(payload).not.toHaveProperty('fromPanelIds');
    });
  });

  describe('a drop answered Move it here names the Panel it came from, and the question says so', () => {
    afterEach(landItem);

    /** Dropped from Anna onto Falcon, which holds it already or not. */
    async function droppedFromAnna(alsoOnFalcon: boolean) {
      held.filings = [
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
        ...(alsoOnFalcon ? [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }] : []),
      ];
      const user = await showList({
        items: alsoOnFalcon ? [BART] : [],
        openDashboardId: TODAY.id,
        panelId: 'p-falcon',
      });
      liftItem(BART.id, 'p-anna');
      await dropOnto(BART.id);
      return user;
    }

    it.each([
      { situation: 'a Panel it is not on', alsoOnFalcon: false },
      { situation: 'a Panel it is on already', alsoOnFalcon: true },
    ])('moving it onto $situation takes it off Anna only', async ({ alsoOnFalcon }) => {
      const user = await droppedFromAnna(alsoOnFalcon);

      const question = await screen.findByRole('alertdialog');
      expect(question).toHaveTextContent('Anna');
      await user.click(within(question).getByRole('button', { name: 'Move it here' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ panelId: 'p-falcon', fromPanelIds: ['p-anna'] }),
        }),
      );
    });

    it('is still a reorder when it was picked up from the Panel it is dropped on', async () => {
      const other = anItem('11111111-1111-7111-8111-000000000002', 'Renew the domain');
      held.items = [BART, other];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: other.id, position: 1 },
      ];
      await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      liftItem(other.id, 'p-falcon');

      await dropOnto(other.id);

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'add_item_to_panel' }),
      );
    });
  });

  describe('an Item dropped on a Panel of another stage list cannot be added there, and the question says why ("One flow per Item", issue 1994)', () => {
    const STAGED = { ...BART, startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
    const REASON = "Reply to Bart follows Falcon's stages, and an Item can be on one board with stages only.";

    /** Falcon follows Quiz's stages, Tasks another list, Twin Quiz's too and Anna none; the Item is in Beslist on Falcon. */
    function onTwoLists() {
      held.stageLists = [
        { id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] },
        { id: 'tasks-list', stages: [{ id: 'doing', name: 'Doing', deleted: false }] },
      ];
      held.panels = [
        { ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'quiz-list' } as Panel,
        { ...aPanel('p-tasks', TODAY.id, 'Tasks'), stageListId: 'tasks-list' } as Panel,
        { ...aPanel('p-twin', TODAY.id, 'Twin'), stageListId: 'quiz-list' } as Panel,
        aPanel('p-anna', TODAY.id, 'Anna'),
      ];
      held.items = [STAGED];
      held.filings = [{ panelId: 'p-falcon', itemId: STAGED.id, position: 0 }];
    }
    beforeEach(() => forgetStageQuestion());
    afterEach(() => {
      held.stageLists = [];
      landItem();
    });

    it('greys Add out with the reason under it, and Move names the Panel it leaves', async () => {
      onTwoLists();
      held.mutate = vi.fn();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      expect(within(question).getByRole('button', { name: 'Add it here as well' })).toBeDisabled();
      expect(within(question).getByText(REASON)).toBeVisible();
      expect(within(question).getByText('Moving it takes it off Falcon.')).toBeVisible();
      await user.click(within(question).getByRole('button', { name: 'Move it here' }));
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ panelId: 'p-tasks', fromPanelIds: ['p-falcon'] }) }),
      );
    });

    it('names every Panel of another list it is on, wherever it is, in the move', async () => {
      onTwoLists();
      held.panels = [...held.panels, aPanel('p-reading', TODAY.id, 'Reading')];
      held.filings = [
        { panelId: 'p-falcon', itemId: STAGED.id, position: 0 },
        { panelId: 'p-reading', itemId: STAGED.id, position: 0 },
      ];
      held.mutate = vi.fn();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      liftItem(STAGED.id, 'p-reading');

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      await user.click(within(question).getByRole('button', { name: 'Move it here' }));
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ panelId: 'p-tasks', fromPanelIds: ['p-reading', 'p-falcon'] }) }),
      );
    });

    it.each([
      { situation: 'a Panel sharing its list', panelId: 'p-twin' },
      { situation: 'a Panel without stages', panelId: 'p-anna' },
    ])('asks as before onto $situation, with Add offered', async ({ panelId }) => {
      onTwoLists();
      await showList({ items: [], openDashboardId: TODAY.id, panelId });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      expect(within(question).getByRole('button', { name: 'Add it here as well' })).toBeEnabled();
      expect(within(question).queryByText(REASON)).toBeNull();
    });

    it('shows the reason and sends nothing with Ctrl held', async () => {
      onTwoLists();
      held.mutate = vi.fn();
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id, 1, { ctrlKey: true });

      expect(await screen.findByText(REASON)).toBeVisible();
      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('moves with Shift held, asking about the stage it leaves, and names the Panel it leaves', async () => {
      onTwoLists();
      held.mutate = vi.fn();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id, 1, { shiftKey: true });

      expect(await screen.findByText('Reply to Bart leaves Beslist on Falcon.')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ fromPanelIds: ['p-falcon'] }) }),
      );
    });

    it('asks once for a dropped selection, Add greyed for all with the reason naming the Item, and Move names the Panel left', async () => {
      onTwoLists();
      const second = anItem('11111111-1111-7111-8111-0000000000c2', 'Chase the quote');
      held.items = [STAGED, second];
      held.filings = [STAGED, second].map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      held.mutate = vi.fn();
      held.send = vi.fn((_args?: unknown) => Promise.resolve());
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      const scope = dashboardScope(TODAY.id);
      act(() => {
        updateSelection(scope, () => ({ picked: new Set([STAGED.id, second.id]), reachingFrom: null }));
        liftItem(STAGED.id, 'p-falcon', { ids: [STAGED.id, second.id], scope });
      });

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      expect(within(question).getByRole('button', { name: 'Add them here as well' })).toBeDisabled();
      expect(within(question).getByText(REASON)).toBeVisible();
      await user.click(within(question).getByRole('button', { name: 'Move them here' }));
      await waitFor(() => expect(held.send).toHaveBeenCalled());
      expect(
        (held.send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][]).map(([call]) => [call.name, call.payload.itemId, call.payload.fromPanelIds]),
      ).toEqual([
        ['move_item_to_panel', STAGED.id, ['p-falcon']],
        ['set_started', STAGED.id, undefined],
        ['move_item_to_panel', second.id, ['p-falcon']],
      ]);
      endSelection();
    });

    const todoSent = () =>
      (held.send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][])
        .map(([call]) => call)
        .filter((call) => call.name === 'set_started');

    it.each([
      { how: 'a drop', go: async (user: Awaited<ReturnType<typeof showList>>) => {
        liftItem(STAGED.id, 'p-falcon');
        await dropOnto(STAGED.id);
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Move it here' }));
      } },
      { how: 'Shift', go: async (user: Awaited<ReturnType<typeof showList>>) => {
        liftItem(STAGED.id, 'p-falcon');
        await dropOnto(STAGED.id, 1, { shiftKey: true });
        await user.click(await screen.findByRole('button', { name: 'Continue' }));
      } },
      { how: 'the Move to… window', panel: 'p-falcon', go: async (user: Awaited<ReturnType<typeof showList>>) => {
        const dialog = await openThePicker(user);
        await user.click(within(dialog).getByRole('button', { name: 'Tasks' }));
        await user.click(await screen.findByRole('button', { name: 'Continue' }));
      } },
    ] as { how: string; panel?: string; go: (user: Awaited<ReturnType<typeof showList>>) => Promise<void> }[])('puts the Item at To do on moving it across lists with $how, and one Undo puts the stage back', async ({ go, panel }) => {
      onTwoLists();
      held.mutate = vi.fn();
      held.send = vi.fn((_args?: unknown) => Promise.resolve());
      const user = await showList({ items: [STAGED], openDashboardId: TODAY.id, panelId: panel ?? 'p-tasks' });

      await go(user);

      await waitFor(() => expect(todoSent()).toHaveLength(1));
      expect(todoSent()[0]!.payload).toEqual(expect.objectContaining({ itemId: STAGED.id, started: false }));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      // Its own status back, then the stage the move cleared (the same one, set once more where the first was refused).
      await waitFor(() => expect(todoSent()).toHaveLength(3));
      expect(todoSent().at(-1)!.payload).toEqual(expect.objectContaining({ itemId: STAGED.id, started: true, stageId: 'beslist' }));
    });

    it('leaves Panels of another list out of Also show on…', async () => {
      onTwoLists();
      const user = await showList({ items: [STAGED], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Also show on…');
      const picker = await screen.findByRole('dialog');

      expect(within(picker).queryByRole('button', { name: 'Tasks' })).toBeNull();
      expect(within(picker).getByRole('button', { name: 'Twin' })).toBeVisible();
      expect(within(picker).getByRole('button', { name: 'Anna' })).toBeVisible();
    });

    it('offers Move to… every Panel, and the move names the Panel of the other list', async () => {
      onTwoLists();
      held.mutate = vi.fn();
      const user = await showList({ items: [STAGED], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: 'Tasks' }));
      await user.click(await screen.findByRole('button', { name: 'Continue' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ panelId: 'p-tasks', fromPanelIds: ['p-falcon'] }) }),
      );
    });
  });

  describe('a change that would clear a stage says so first ("One flow per Item", issue 1993)', () => {
    const STAGED = { ...BART, startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;

    /** Falcon follows Quiz's stages and Anna has none, with the Item in Beslist on Falcon. */
    function staged() {
      held.stageLists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] }];
      held.panels = [{ ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'quiz-list' } as Panel, aPanel('p-anna', TODAY.id, 'Anna')];
      held.items = [STAGED];
      held.filings = [{ panelId: 'p-falcon', itemId: STAGED.id, position: 0 }];
    }
    beforeEach(() => forgetStageQuestion());
    afterEach(() => {
      held.stageLists = [];
      landItem();
    });

    it('carries the line in the move-or-add question, and sends the move on Move it here without asking again', async () => {
      staged();
      held.mutate = vi.fn();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-anna' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      expect(within(question).getByText('Reply to Bart leaves Beslist on Falcon.')).toBeVisible();
      await user.click(within(question).getByRole('button', { name: 'Move it here' }));
      expect(screen.queryByText('Reply to Bart leaves Beslist on Falcon.')).toBeNull();
      expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'move_item_to_panel' }));
    });

    it('says nothing where the move keeps the stage: onto a Panel that follows the same list', async () => {
      staged();
      held.panels = [...held.panels, { ...aPanel('p-twin', TODAY.id, 'Twin'), stageListId: 'quiz-list' } as Panel];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-twin' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id);

      const question = await screen.findByRole('alertdialog');
      expect(within(question).queryByText(/leaves Beslist/)).toBeNull();
    });

    it('asks Continue or Cancel with Shift held, which moves without the other question', async () => {
      staged();
      held.mutate = vi.fn();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-anna' });
      liftItem(STAGED.id, 'p-falcon');

      await dropOnto(STAGED.id, 1, { shiftKey: true });

      expect(await screen.findByText('Reply to Bart leaves Beslist on Falcon.')).toBeVisible();
      expect(held.mutate).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'move_item_to_panel' }));
    });

    it('asks before taking the Item off its last Panel of the list, sends nothing on Cancel, and Undo sets the stage again', async () => {
      staged();
      held.mutate = vi.fn();
      held.send = vi.fn((_args?: unknown) => Promise.resolve());
      const user = await showList({ items: [STAGED], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Remove from this panel');
      expect(await screen.findByText('Reply to Bart leaves Beslist on Falcon.')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(held.mutate).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Remove from this panel');
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'remove_item_from_panel' }));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_started' })));
      expect(held.send.mock.calls.map(([args]) => (args as { name: string }).name)).toEqual(['add_item_to_panel', 'set_started']);
      expect(held.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ itemId: STAGED.id, started: true, stageId: 'beslist' }) }),
      );
    });

    it('asks nothing of an Item with no stage', async () => {
      held.mutate = vi.fn();
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Remove from this panel');

      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'remove_item_from_panel' }));
    });
  });

  describe('what just happened can be put back, until the offer runs out', () => {
    it.each([
      { situation: 'adding it to a panel', entry: 'Also show on…', undoes: 'remove_item_from_panel' },
      {
        situation: 'taking it off a panel',
        entry: 'Remove from this panel',
        undoes: 'add_item_to_panel',
      },
    ])('offers the way back after $situation', async ({ entry, undoes }) => {
      held.mutate = vi.fn();
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await showList({
        items: [BART],
        openDashboardId: TODAY.id,
        panelId: 'p-falcon',
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', entry);
      if (entry === 'Also show on…') {
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Anna' }));
      }
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: undoes }));
    });
  });
});

describe('Whiteboard', () => {
  // "Whiteboard card menu: Move to…, Also show on… and Add a child item…" (issue 2324): a card's menu is the menu of a row of its
  // whiteboard Panel, so what it offers is what a row on a Panel of items offers, under the same conditions.
  describe('a card’s menu offers what a row on a Panel of items offers', () => {
    const BOARD = 'p-board';
    const PLAN = { ...aPanel(BOARD, TODAY.id, 'Plan'), kind: 'whiteboard' as const };
    const CHAPTER = { ...anItem('11111111-1111-7111-8111-000000000061', 'Chapter 3') };
    const opened: CaptureOpening[] = [];
    const capture = (opening: CaptureOpening) => void opened.push(opening);

    beforeEach(() => {
      opened.length = 0;
      held.panels = [...held.panels, PLAN];
      // A card files its Item on a whiteboard without a row of its own, so there is no filing for the board to read.
      held.filings = [];
    });

    const aCard = (extra: Partial<Parameters<typeof showList>[0]> = {}) =>
      showList({ items: [BART], openDashboardId: TODAY.id, panelId: BOARD, onTakeOffTheWhiteboard: vi.fn(), asACardMenu: true, capture, ...extra });

    it('offers Move to…, Also show on… and Remove from this panel in Place ▸, and Add a child item… before Split… in Children ▸, which opens the Split window on its Item', async () => {
      const user = await aCard({ items: [{ ...BART, description: 'Pay the rent.\n\nBook the ferry.' }] });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));

      expect(await submenuEntries(user, 'Place')).toEqual(['Move to…', 'Also show on…', 'Remove from this panel']);
      await user.keyboard('{ArrowLeft}');
      expect(await submenuEntries(user, 'Children')).toEqual(['Add a child item…', 'Split…']);
      await user.click(screen.getByRole('menuitem', { name: 'Split…' }));
      expect(await screen.findByRole('dialog', { name: `Split ${BART.id}` })).toBeInTheDocument();
    });

    it('offers Move to this workspace where a row would, and not where it would not', async () => {
      const undecided = { ...BART, workspaceDecided: false };
      const user = await aCard({ items: [undecided] });
      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      expect(await submenuEntries(user, 'Place')).toEqual(['Move to this workspace', 'Move to…', 'Also show on…', 'Remove from this panel']);
      cleanup();

      const decided = await aCard();
      await decided.click(await screen.findByRole('button', { name: 'Item actions' }));
      expect(await submenuEntries(decided, 'Place')).not.toContain('Move to this workspace');
    });

    it('takes this card off alone with Remove from this panel, and sends no removal of the Item from the Panel', async () => {
      const takenOff = vi.fn();
      const user = await aCard({ onTakeOffTheWhiteboard: takenOff });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Remove from this panel');

      expect(takenOff).toHaveBeenCalledTimes(1);
      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('offers no Remove from this panel on a row with no card to take off, which stays on a Filter panel’s rows as it was', async () => {
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));

      // The row's own entry alone: a card's menu is the one that would draw it twice over.
      expect((await submenuEntries(user, 'Place')).filter((entry) => entry === 'Remove from this panel')).toHaveLength(1);
    });

    it('files the Item on the Panel chosen in Move to…, naming this whiteboard as the Panel it leaves', async () => {
      const user = await aCard();

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon', fromPanelIds: [BOARD] }) }),
      );
    });

    it('leaves the Panels the Item is on besides this card alone when it is moved', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await aCard();

      const dialog = await openThePicker(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

      const moved = held.mutate.mock.calls.map(([args]) => args as { name: string; payload: { fromPanelIds?: string[] } }).find((args) => args.name === 'move_item_to_panel');
      expect(moved?.payload.fromPanelIds).toEqual([BOARD]);
    });

    it('files the Item on one more Panel with Also show on…, and keeps the card', async () => {
      const takenOff = vi.fn();
      const user = await aCard({ onTakeOffTheWhiteboard: takenOff });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Also show on…');
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Falcon' }));

      expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'add_item_to_panel', payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon' }) }));
      expect(held.mutate).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'move_item_to_panel' }));
      expect(takenOff).not.toHaveBeenCalled();
    });

    it('opens Capture with the card’s Item as the parent from Add a child item…', async () => {
      const user = await aCard();

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Children', 'Add a child item…');

      expect(opened).toEqual([{ workspaceId: 'ws-work', dashboardId: TODAY.id, parent: { id: BART.id, name: BART.title } }]);
    });

    it('takes the card off when the Item is put inside another Item from Move to…, and Undo puts it back after the Item is back', async () => {
      held.items = [BART, CHAPTER];
      const takeOff = vi.fn(() => Promise.resolve());
      const putBack = vi.fn(() => Promise.resolve());
      const order: string[] = [];
      held.send = vi.fn((args?: unknown) => {
        order.push((args as { name: string }).name);
        return Promise.resolve();
      });
      takeOff.mockImplementation(() => (order.push('take_card_off'), Promise.resolve()));
      putBack.mockImplementation(() => (order.push('put_cards_back'), Promise.resolve()));
      const user = await aCard({ items: [BART], itsCard: { takeOff, putBack } });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');
      await waitFor(() => expect(takeOff).toHaveBeenCalledTimes(1));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(putBack).toHaveBeenCalledTimes(1));
      expect(order[0]).toBe('put_inside');
      expect(order.at(-1)).toBe('put_cards_back');
    });

    describe('where a card’s Item can be put, counting the cards it has on other whiteboards as places', () => {
      const OTHER = { ...aPanel('p-other', TODAY.id, 'Ideas'), kind: 'whiteboard' as const };
      const FREE = { ...aPanel('p-free', TODAY.id, 'Sketches'), kind: 'whiteboard' as const };
      const cardOn = (panelId: string) => ({ id: `card-${panelId}`, panelId, itemId: BART.id, boxId: null, x: 0, y: 0 });
      beforeEach(() => {
        held.panels = [...held.panels, OTHER, FREE];
        held.cards = [cardOn(BOARD), cardOn('p-other')];
      });

      it.each([
        { situation: 'Also show on…', open: (user: Awaited<ReturnType<typeof showList>>) => chooseFromSubmenu(user, 'Place', 'Also show on…') },
        { situation: 'Move to…', open: (user: Awaited<ReturnType<typeof showList>>) => chooseFromSubmenu(user, 'Place', 'Move to…') },
      ])('leaves out this whiteboard and every board the Item has a card on, in $situation', async ({ open }) => {
        const user = await aCard();
        await user.click(await screen.findByRole('button', { name: 'Item actions' }));
        await open(user);

        const picker = await screen.findByRole('dialog');
        expect(within(picker).getByRole('button', { name: 'Sketches' })).toBeVisible();
        expect(within(picker).queryByRole('button', { name: 'Ideas' })).toBeNull();
        expect(within(picker).queryByRole('button', { name: 'Plan' })).toBeNull();
      });

      it('still files it on a whiteboard it has no card on with Also show on…', async () => {
        const user = await aCard();
        await user.click(await screen.findByRole('button', { name: 'Item actions' }));
        await chooseFromSubmenu(user, 'Place', 'Also show on…');
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sketches' }));

        expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'add_item_to_panel', payload: expect.objectContaining({ panelId: 'p-free' }) }));
      });
    });

    it('reports nothing as shown to the Dashboard’s selection, so a pick on its Item is still let go of once the Item leaves', async () => {
      await aCard();

      expect(shownOn(dashboardScope(TODAY.id)).has(BART.id)).toBe(false);
      cleanup();
      await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      expect(shownOn(dashboardScope(TODAY.id)).has(BART.id)).toBe(true);
    });

    it('leaves the Panels of this Dashboard the Item is on when put inside another Item from Move to…, as dropping its card on a card does', async () => {
      held.items = [BART, CHAPTER];
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
      const user = await aCard({ itsCard: { takeOff: () => Promise.resolve(), putBack: () => Promise.resolve() } });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');

      await waitFor(() =>
        expect(held.send).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'put_inside', payload: expect.objectContaining({ leaves: [{ itemId: BART.id, panelId: 'p-falcon' }] }) }),
        ),
      );
    });

    describe('the Undo of Move to… puts the card back first, so the Item is never in the Inbox between', () => {
      const sentNames = () => (held.send.mock.calls as unknown as [{ name: string; payload: { cardIds?: string[]; panelId?: string | null } }][]).map(([args]) => args);

      it.each([
        { situation: 'the card was the Item’s only place', filings: [] as Filing[], then: ['put_cards_back', 'remove_item_from_panel'] },
        { situation: 'the Item was on another Panel as well', filings: [{ panelId: 'p-anna', itemId: BART.id, position: 0 }], then: ['put_cards_back', 'move_item_to_panel'] },
      ])('when $situation', async ({ filings, then }) => {
        held.filings = filings;
        held.answer = Promise.resolve({ ok: true, applied: true, cardsTakenOff: ['card-1'] });
        const user = await aCard();
        const dialog = await openThePicker(user);
        await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));

        await user.click(await screen.findByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sentNames().map((sent) => sent.name)).toEqual(then));
        expect(sentNames()[0]!.payload.cardIds).toEqual(['card-1']);
        // Never the Inbox: nothing is sent to it, and the Panel it went to is where it comes off.
        expect(sentNames().some((sent) => sent.name === 'move_item_to_panel' && sent.payload.panelId === null)).toBe(false);
        if (filings.length === 0) expect(sentNames()[1]!.payload.panelId).toBe('p-falcon');
      });
    });
  });
});

describe('Capture', () => {
  /**
   * F1: what the picker offers and what choosing in it sends. Which workspace
   * an item then belongs to, and which Inboxes it leaves, is a query proved
   * against a real store in apps/api/tests/integration/http/panel-items.test.ts.
   */
  const NOWHERE = { ...anItem('11111111-1111-7111-8111-000000000009', 'Where does this go'), workspaceDecided: false };

  describe('Move to this workspace settles an undecided Item in the Workspace you are looking at', () => {
    it('sends it to that Workspace’s Inbox', async () => {
      held.items = [NOWHERE];
      const user = await showList({ items: [NOWHERE] });

      await user.click(await screen.findByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Move to this workspace' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ itemId: NOWHERE.id, panelId: null, workspaceId: 'ws-work' }),
        }),
      );
    });
  });

  describe('deciding where an item belongs is not offered back, because it cannot be taken back', () => {
    it.each([
      {
        situation: 'a move that decided it',
        item: NOWHERE,
        offersTheWayBack: false,
      },
      {
        situation: 'a move of an item that already belonged here',
        item: anItem('11111111-1111-7111-8111-00000000000a', 'Reply to Bart'),
        offersTheWayBack: true,
      },
    ])('$situation', async ({ item, offersTheWayBack }) => {
      held.items = [item];
      const user = await showList({ items: [item] });
      held.mutate = vi.fn();

      const dialog = await openFiling(user);
      await user.click(within(dialog).getAllByRole('button', { name: 'Falcon' })[0]!);

      expect(screen.queryByRole('button', { name: 'Undo' }) !== null).toBe(offersTheWayBack);
    });
  });
});

/**
 * Picking several rows out of a list and filing them together ("Select several
 * items, and file them all in one go", issue 169).
 *
 * What a click on a tick *means* is tests/unit/selection.test.ts's, and the
 * orders a filing of several carries are tests/unit/filing.test.ts's. What is
 * asked here is the wiring: that every row offers a tick, that the bar shows
 * what is picked, and that choosing a panel sends one filing per row carrying
 * the order it was given. **The tick appearing on hover is not asked here at
 * all** - jsdom has no hover, so that half is the browser walk's.
 */

const RENEW = anItem('11111111-1111-7111-8111-000000000002', 'Renew the domain');
const CHASE = anItem('11111111-1111-7111-8111-000000000003', 'Chase the purchase order');
const THREE = [BART, RENEW, CHASE];

/**
 * Picks a row out by clicking anywhere on it with ctrl held, or reaches a span
 * across rows with shift held instead ("Pick a row by ctrl/shift-click
 * instead of aiming for a checkbox, and suspend single-row actions while a
 * selection is held", issue 438). What a ctrl/cmd-click and a shift-click each
 * mean is `afterClicking`'s, proved in `selection.test.ts` - what is asked
 * here is the wiring, so one modifier stands in for both a ctrl- and a
 * cmd-click.
 */
async function tick(user: ReturnType<typeof userEvent.setup>, item: Item, withShift = false) {
  const key = withShift ? '{Shift>}' : '{Control>}';
  const keyUp = withShift ? '{/Shift}' : '{/Control}';
  await user.keyboard(key);
  await user.click(screen.getByText(item.title));
  await user.keyboard(keyUp);
}

/**
 * Whether a row reads as picked - the only signal left on it once a click
 * anywhere on the row replaced the checkbox that used to carry `checked`.
 *
 * `classList.contains` rather than a substring match: a picked row under the
 * pointer also wears `hover:row-picked-hover`, which contains the picked class
 * as text without being it.
 */
function isPicked(item: Item): boolean {
  return screen.getByText(item.title).closest('li')?.classList.contains('row-picked') ?? false;
}

/** Move to… on the bar, which is a button where the row's own is a menu entry. */
async function fileWhatIsPicked(
  user: ReturnType<typeof userEvent.setup>,
  // The Inbox's entry carries its hint in the same name, so it is reached by
  // what it starts with rather than by the whole of it.
  panel: string | RegExp,
) {
  await user.click(screen.getByRole('button', { name: 'Move to…' }));
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: panel }));
}

/** Every filing sent, as the panel it named and the order it carried. */
function filingsSent(): { itemId: string; panelId: string | null; order: string[] }[] {
  return (held.send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][])
    .map(([args]) => args)
    .filter((args) => args.name === 'move_item_to_panel')
    .map(({ payload }) => ({
      itemId: payload.itemId as string,
      panelId: payload.panelId as string | null,
      order: payload.order as string[],
    }));
}

/**
 * A `send` that really files, and refuses an order that is not the panel's.
 *
 * **Both halves are what makes a run of filings provable here.** Each order is
 * built on what the panel holds by then, so a stub that changes nothing cannot
 * tell a correct run from one that names the same list every time; and the
 * server's rule - an order names exactly the panel's items plus the one
 * arriving (`orderIsNotOfThePanel`) - is the thing that would refuse a wrong
 * one, so a stub that accepts anything cannot tell either.
 */
function sendThatFiles() {
  held.send = vi.fn((args: unknown) => {
    const { name, payload } = args as {
      name: string;
      payload: { itemId: string; panelId: string | null; order: string[] };
    };
    if (name === 'remove_item_from_panel') {
      held.filings = held.filings.filter(
        (filing) => !(filing.itemId === payload.itemId && filing.panelId === payload.panelId),
      );
      return Promise.resolve();
    }
    if (payload.panelId) {
      const on = held.filings
        .filter((filing) => filing.panelId === payload.panelId)
        .map((filing) => filing.itemId);
      const expected = new Set([...on, payload.itemId]);
      const named = new Set(payload.order);
      if (named.size !== expected.size || [...named].some((id) => !expected.has(id))) {
        return Promise.reject(
          new CommandRefused(409, 'this panel changed while you were looking at it'),
        );
      }
    }
    // A move takes it off every panel first; an add leaves the others alone.
    if (name === 'move_item_to_panel') {
      held.filings = held.filings.filter((filing) => filing.itemId !== payload.itemId);
    }
    if (payload.panelId) {
      const panelId = payload.panelId;
      held.filings = [
        ...held.filings.filter((filing) => filing.panelId !== panelId),
        ...payload.order.map((itemId, position) => ({ panelId, itemId, position })),
      ];
    }
    return Promise.resolve();
  });
}

/** What a panel holds, in order, as the fake store has it. */
function nowOn(panelId: string): string[] {
  return held.filings
    .filter((filing) => filing.panelId === panelId)
    .sort((a, b) => a.position - b.position)
    .map((filing) => filing.itemId);
}

/** Refuses every filing after the first `after` of them have gone through. */
function refusesAfter(after: number) {
  let sent = 0;
  held.send = vi.fn(() => {
    sent += 1;
    return sent > after
      ? Promise.reject(new CommandRefused(409, 'this panel changed while you were looking at it'))
      : Promise.resolve();
  });
}

/** A plain click on a row's title, which is what a mouse does. */
async function click(user: ReturnType<typeof userEvent.setup>, item: Item) {
  await user.click(screen.getByText(item.title));
}

describe('Selection', () => {
  describe('a plain click picks that row alone, replacing any selection', () => {
    it('picks the one row when nothing is held, with no bar', async () => {
      const user = await showList({ items: THREE });

      await click(user, BART);

      expect(isPicked(BART)).toBe(true);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('leaves only the clicked row picked when three were held', async () => {
      const user = await showList({ items: THREE });
      for (const item of THREE) await tick(user, item);
      expect(screen.getByText('3 selected')).toBeVisible();

      await click(user, RENEW);

      expect(isPicked(RENEW)).toBe(true);
      expect(isPicked(BART)).toBe(false);
      expect(isPicked(CHASE)).toBe(false);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('moves the pick to another row, and a ctrl-click or shift-click after it builds on it', async () => {
      const user = await showList({ items: THREE });
      await click(user, BART);
      await click(user, RENEW);
      expect(isPicked(BART)).toBe(false);

      await tick(user, BART);
      expect(screen.getByText('2 selected')).toBeVisible();

      await click(user, BART);
      await tick(user, CHASE, true);
      expect(screen.getByText('3 selected')).toBeVisible();
    });
  });

  describe('one picked row suspends none of its own actions, and several do', () => {
    const triggers = () => screen.getAllByLabelText('Item actions');

    it('keeps every row’s menu, and the ✓ on a Panel’s rows, while one row is picked', async () => {
      const user = await showList({ items: THREE, panelId: 'p-falcon', openDashboardId: TODAY.id });

      await click(user, BART);

      for (const trigger of triggers()) expect(trigger).not.toHaveAttribute('aria-disabled', 'true');
      expect(screen.getAllByRole('button', { name: 'Mark done' })).toHaveLength(3);
    });

    it('keeps no ✓ to press on any row, and every row’s menu unavailable, while two rows are picked', async () => {
      const user = await showList({ items: THREE, panelId: 'p-falcon', openDashboardId: TODAY.id });

      await click(user, BART);
      await tick(user, RENEW);

      for (const trigger of triggers()) expect(trigger).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByRole('button', { name: 'Mark done' })).not.toBeInTheDocument();
    });

    it('opens the menu of the row picked, and dismisses it from there', async () => {
      const user = await showList({ items: THREE, panelId: 'p-falcon', openDashboardId: TODAY.id });
      await click(user, BART);

      fireEvent.contextMenu(screen.getByText(BART.title));
      await user.click(await screen.findByRole('menuitem', { name: /^Dismiss/ }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'set_dismissed', payload: expect.objectContaining({ itemId: BART.id }) }),
      );
    });
  });

  describe('on a touch device one picked row is a selection, as it always was', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      { situation: 'a finger', coarse: true, bar: true, suspended: true },
      { situation: 'a pointer', coarse: false, bar: false, suspended: false },
    ])('with $situation, one picked row shows the bar: $bar, and suspends the row menus: $suspended', async ({ coarse, bar, suspended }) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: coarse && query.includes('coarse'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const user = await showList({ items: THREE });

      await tick(user, BART);

      expect(screen.queryByText('1 selected') !== null).toBe(bar);
      for (const trigger of screen.getAllByLabelText('Item actions')) {
        expect(trigger.getAttribute('aria-disabled') === 'true').toBe(suspended);
      }
    });
  });

  describe('a right-click on another row moves a single pick to it, and leaves several alone', () => {
    it('picks the row right-clicked alone, so the highlighted row is the one whose menu opens', async () => {
      const user = await showList({ items: THREE });
      await click(user, BART);

      fireEvent.contextMenu(screen.getByText(RENEW.title));

      expect(isPicked(RENEW)).toBe(true);
      expect(isPicked(BART)).toBe(false);
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();
    });

    it('leaves two picked rows as they are, and opens no menu', async () => {
      const user = await showList({ items: THREE });
      await tick(user, BART);
      await tick(user, CHASE);

      fireEvent.contextMenu(screen.getByText(RENEW.title));

      expect(isPicked(RENEW)).toBe(false);
      expect(screen.getByText('2 selected')).toBeVisible();
      expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    });
  });

  describe('Escape and a click on empty space end the selection, however many rows it holds', () => {
    const endsItself = () => renderHook(() => useEndingTheSelection());
    const ways = [
      { situation: 'Escape', end: () => fireEvent.keyDown(document.body, { key: 'Escape' }) },
      { situation: 'a click on empty space', end: () => fireEvent.click(document.body) },
    ];

    it.each(ways)('ends one picked row on $situation', async ({ end }) => {
      const user = await showList({ items: THREE });
      endsItself();
      await click(user, BART);

      end();

      expect(isPicked(BART)).toBe(false);
    });

    it.each(ways)('ends two picked rows on $situation, and the bar goes', async ({ end }) => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      end();

      expect(isPicked(BART)).toBe(false);
      expect(isPicked(RENEW)).toBe(false);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('is kept by a click on a control, and by an Escape a menu has already claimed', async () => {
      const user = await showList({ items: THREE, panelId: 'p-falcon', openDashboardId: TODAY.id });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      fireEvent.click(screen.getAllByLabelText('Item actions')[0]!);
      const claimed = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      claimed.preventDefault();
      document.dispatchEvent(claimed);

      expect(isPicked(BART)).toBe(true);
      expect(isPicked(RENEW)).toBe(true);
    });

    it('is kept by a click on the selection bar’s blank area', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      fireEvent.click(screen.getByText('2 selected').closest('[data-selection-bar]')!);

      expect(screen.getByText('2 selected')).toBeVisible();
    });

    it('is kept by Escape while typing in a field', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);
      const field = document.body.appendChild(document.createElement('input'));

      fireEvent.keyDown(field, { key: 'Escape' });
      field.remove();

      expect(screen.getByText('2 selected')).toBeVisible();
    });

    it('is kept by the click a browser fires at the end of a drag', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 90, clientY: 60, detail: 1 });

      expect(screen.getByText('2 selected')).toBeVisible();
    });

    it('is kept by a click whose press began on a control, as a menu opening on the press leaves it', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      fireEvent.pointerDown(screen.getByRole('button', { name: 'Clear' }), { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });

      expect(screen.getByText('2 selected')).toBeVisible();
    });

    it('is kept by the press that closes a menu or window by landing outside it, and the click it leaves on the page', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);
      const menu = document.body.appendChild(document.createElement('div'));
      menu.setAttribute('role', 'menu');

      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      menu.remove();
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });
      expect(screen.getByText('2 selected')).toBeVisible();

      // The next click, with nothing open at its press, drops them.
      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('is ended by a click on empty space while the docked form is open, which closes on no press', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);
      const docked = document.body.appendChild(document.createElement('div'));
      docked.setAttribute('role', 'dialog');
      docked.setAttribute('data-docked-form', '');

      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });
      docked.remove();

      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('is kept by a click on what is drawn on the whiteboard and on its still picture, and ended by one on its pane', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);
      const board = document.body.appendChild(document.createElement('div'));
      board.innerHTML =
        '<div class="react-flow__pane"></div><div class="react-flow__node"><span id="in-node"></span></div><svg><g data-free-line="x"><line id="in-line"></line></g></svg><div data-line-label="y"></div><div data-whiteboard-picture="plan"><span id="in-picture"></span></div>';

      for (const drawn of ['#in-node', '#in-line', '[data-line-label]', '#in-picture']) fireEvent.click(board.querySelector(drawn)!);
      expect(screen.getByText('2 selected')).toBeVisible();

      fireEvent.click(board.querySelector('.react-flow__pane')!);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
      board.remove();
    });

    it('is not ended by an Escape that a handler on the window acted on, wherever it was registered, and is by the next', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);
      let acting = true;
      // Registered after the hook, as a drag's or a tool's is.
      const handler = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && acting) event.preventDefault();
      };
      window.addEventListener('keydown', handler);

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.getByText('2 selected')).toBeVisible();

      acting = false;
      fireEvent.keyDown(document.body, { key: 'Escape' });
      window.removeEventListener('keydown', handler);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('forgets a press that was cancelled or became a drag, and one the keyboard clicked has none', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      const pick = async () => {
        await tick(user, BART);
        await tick(user, RENEW);
      };

      await pick();
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Clear' }), { clientX: 10, clientY: 10 });
      fireEvent.pointerCancel(document.body);
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();

      await pick();
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Clear' }), { clientX: 10, clientY: 10 });
      fireEvent.dragStart(document.body);
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();

      await pick();
      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 300, clientY: 300, detail: 0 });
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('ends on a click that went down and came up in the same place', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      fireEvent.pointerDown(document.body, { clientX: 10, clientY: 10 });
      fireEvent.click(document.body, { clientX: 10, clientY: 10, detail: 1 });

      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('is kept by a tap on empty space, which a phone makes', async () => {
      const user = await showList({ items: THREE });
      endsItself();
      await tick(user, BART);
      await tick(user, RENEW);

      const tap = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(tap, 'pointerType', { value: 'touch' });
      fireEvent(document.body, tap);

      expect(screen.getByText('2 selected')).toBeVisible();
    });
  });

  describe('what is picked out of a list is offered together, and only while something is picked', () => {
    it('offers nothing until a row is picked', async () => {
      await showList({ items: THREE });

      expect(screen.queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it.each([
      { situation: 'two rows picked', picking: [BART, CHASE], says: '2 selected' },
      { situation: 'every row picked', picking: THREE, says: '3 selected' },
    ])('says $situation', async ({ picking, says }) => {
      const user = await showList({ items: THREE });

      for (const item of picking) await tick(user, item);

      expect(screen.getByText(says)).toBeVisible();
    });

    it('draws no bar for one picked row, however it was picked, and brings one with the second', async () => {
      const user = await showList({ items: THREE });

      await tick(user, BART);
      expect(isPicked(BART)).toBe(true);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();

      await tick(user, RENEW);
      expect(screen.getByText('2 selected')).toBeVisible();

      await tick(user, RENEW);
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
      expect(isPicked(BART)).toBe(true);
    });

    it('goes away again when the last row is put back', async () => {
      const user = await showList({ items: THREE });

      await tick(user, BART);
      await tick(user, BART);

      expect(screen.queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();
    });

    it('goes away when Clear is chosen, and nothing is sent', async () => {
      const user = await showList({ items: THREE });
      await tick(user, BART);
      await tick(user, RENEW);

      await user.click(screen.getByRole('button', { name: 'Clear' }));

      expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
      expect(held.send).not.toHaveBeenCalled();
    });

    it('ends the other scope’s selection when one is started here', async () => {
      // The Inbox is drawn beside a Dashboard's Panel, and each holds a selection
      // of its own - one at a time. Only provable with both on screen, which is
      // why it is here rather than in selection.test.ts.
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <UndoWhatJustHappened>
            <ItemList
              workspaceId="ws-work"
              items={[BART]}
              openDashboardId={null}
              emptyMessage="Nothing to deal with."
            />
            <ItemList
              workspaceId="ws-work"
              items={[RENEW]}
              openDashboardId={TODAY.id}
              panelId="p-falcon"
              emptyMessage="Nothing filed here yet."
            />
          </UndoWhatJustHappened>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
      const user = userEvent.setup();

      await tick(user, BART);
      expect(isPicked(BART)).toBe(true);

      await tick(user, RENEW);

      // The Inbox let go of what it was holding, and its bar with it; the
      // Panel's own bar is the board's (`DashboardSelection`), not drawn here.
      expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
      expect(isPicked(BART)).toBe(false);
      expect(isPicked(RENEW)).toBe(true);
    });

    it('does not pick a row up again when it comes back to the list', async () => {
      // Leaving the list has to *drop* a row from the selection, not merely
      // hide it: move one out from its own menu and undo that move, and it
      // came back already ticked, with the count up by one and the next
      // Move to… quietly carrying an item nobody had picked.
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const list = (items: Item[]) => (
        <QueryClientProvider client={client}>
          <UndoWhatJustHappened>
            <ItemList
              workspaceId="ws-work"
              items={items}
              openDashboardId={TODAY.id}
              emptyMessage="Nothing to deal with."
            />
          </UndoWhatJustHappened>
        </QueryClientProvider>
      );
      held.items = [BART, RENEW];
      const { rerender } = render(list([BART, RENEW]));
      await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
      const user = userEvent.setup();
      await tick(user, BART);
      await tick(user, RENEW);
      expect(screen.getByText('2 selected')).toBeVisible();

      // Gone from the list, and back again.
      rerender(list([RENEW]));
      await waitFor(() => expect(screen.queryByText('2 selected')).not.toBeInTheDocument());
      expect(isPicked(RENEW)).toBe(true);
      rerender(list([BART, RENEW]));

      expect(isPicked(RENEW)).toBe(true);
      expect(isPicked(BART)).toBe(false);
    });

    it('takes the question away when every row it was about has left the list', async () => {
      // The rows picked are what the list still draws, so all of them can go
      // while the question is open - finished on another device, filed from a
      // phone. A question about no items has no answer: choosing a panel would
      // send nothing and say nothing, leaving Cancel as the only way out.
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const list = (items: Item[]) => (
        <QueryClientProvider client={client}>
          <UndoWhatJustHappened>
            <ItemList
              workspaceId="ws-work"
              items={items}
              openDashboardId={TODAY.id}
              emptyMessage="Nothing to deal with."
            />
          </UndoWhatJustHappened>
        </QueryClientProvider>
      );
      const { rerender } = render(list([BART, RENEW]));
      await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
      const user = userEvent.setup();
      await tick(user, BART);
      await tick(user, RENEW);
      await user.click(screen.getByRole('button', { name: 'Move to…' }));
      expect(await screen.findByRole('dialog')).toBeVisible();

      rerender(list([]));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('reaches across the rows between when a tick is clicked holding shift', async () => {
      // The wiring the pure rule cannot hold: that the click carries whether
      // shift was down. Which rows a span covers is selection.test.ts's.
      const user = await showList({ items: THREE });

      await tick(user, BART);
      await tick(user, CHASE, true);

      expect(screen.getByText('3 selected')).toBeVisible();
    });
  });
});

describe('Triage', () => {
  describe('filing what is picked files every row, in the order the list shows them', () => {
    it('sends one filing per row, onto the panel picked, in the order the list shows them', async () => {
      // **What each order contains is tests/unit/filing.test.ts's**, table-tested
      // there including the shapes this arrangement has. What is asked here is
      // the wiring, and `sendThatFiles` is what makes that provable without
      // repeating the arithmetic: it refuses an order that is not the panel's,
      // exactly as the server does, so a run that built them wrongly would not
      // reach the arrangement asserted at the end.
      held.items = THREE;
      held.filings = [{ panelId: 'p-falcon', itemId: 'held-already', position: 0 }];
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });

      await tick(user, BART);
      await tick(user, CHASE);
      await fileWhatIsPicked(user, 'Falcon');

      await waitFor(() => expect(filingsSent()).toHaveLength(2));
      expect(filingsSent().map((filing) => filing.itemId)).toEqual([BART.id, CHASE.id]);
      expect(filingsSent().every((filing) => filing.panelId === 'p-falcon')).toBe(true);
      // The panel reads as the selection, then what it already held.
      expect(nowOn('p-falcon')).toEqual([BART.id, CHASE.id, 'held-already']);
    });

    it('sends no order when they go back to the Inbox, which is by age', async () => {
      held.items = THREE;
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });

      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, /^Inbox/);

      await waitFor(() => expect(filingsSent()).toHaveLength(2));
      expect(filingsSent()).toEqual([
        { itemId: BART.id, panelId: null, order: [] },
        { itemId: RENEW.id, panelId: null, order: [] },
      ]);
    });

    it('names no Panel to take them off when what is picked is in the Inbox', async () => {
      held.items = THREE;
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });

      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, 'Falcon');

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
      for (const [call] of held.send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][]) {
        expect(call.name).toBe('move_item_to_panel');
        expect(call.payload).toMatchObject({ panelId: 'p-falcon' });
        expect(call.payload).not.toHaveProperty('fromPanelIds');
      }
    });
    it('empties the selection once they have all gone', async () => {
      held.items = THREE;
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });

      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, 'Falcon');

      await waitFor(() => expect(screen.queryByText('2 selected')).not.toBeInTheDocument());
    });
  });

  describe('a filing that is refused goes back with the ones built on it, and what did not move is picked again', () => {
    it('hands every row over before the first is answered, so each can be refused in turn', async () => {
      held.items = THREE;
      refusesAfter(1);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      // All three: the one that went and the two that were built on the Panel
      // as it was drawn, which the server refuses in turn.
      await waitFor(() => expect(filingsSent()).toHaveLength(3));
    });

    it('closes the question and offers the way back before the server has answered the first', async () => {
      held.items = THREE;
      held.send = vi.fn(() => new Promise(() => {}));
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(held.send).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('status')).toHaveTextContent('3 items moved to Falcon');
      expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
      expect(screen.queryByText('3 selected')).not.toBeInTheDocument();
    });

    it.each([
      { situation: 'one of three went', after: 1, left: '2 selected' },
      { situation: 'the very first was refused', after: 0, left: '3 selected' },
    ])('leaves what did not move picked when $situation', async ({ after, left }) => {
      held.items = THREE;
      refusesAfter(after);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      expect(await screen.findByText(left)).toBeVisible();
    });

    it('takes the reason away with the selection it was about', async () => {
      // A refusal outlives the picker it was shown in, so without this it came
      // back over a later selection that had nothing to do with it: refuse a
      // filing, cancel, Clear, then pick a different row and the old message
      // was there waiting.
      held.items = THREE;
      refusesAfter(0);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('this panel changed while you were looking at it');

      // Unticking the last rows rather than pressing Clear: the reason has to go
      // with the selection however the selection goes, and Clear is the one
      // route that used to be handled.
      await tick(user, BART);
      await tick(user, RENEW);
      await tick(user, CHASE);

      expect(isPicked(CHASE)).toBe(true);
      expect(
        screen.queryByText('this panel changed while you were looking at it'),
      ).not.toBeInTheDocument();
    });

    it('closes the question, so the way back underneath it can be reached', async () => {
      // The picker is a modal dialog: while it is up nothing outside it takes a
      // click, and the offer to undo what *did* move is outside it. Leaving it
      // open over the refusal cost one click to dismiss and a second to press,
      // with the offer running out on its own in between.
      held.items = THREE;
      refusesAfter(1);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible();
    });

    it('says why, in the words it was refused in', async () => {
      held.items = THREE;
      refusesAfter(1);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      expect(
        await screen.findByText('this panel changed while you were looking at it'),
      ).toBeVisible();
    });
  });

  describe('the way back after filing several offers what happened, not what was asked for', () => {
    it.each([
      { situation: 'all of them went', after: 3, says: '3 items moved to Falcon' },
      { situation: 'only some of them went', after: 1, says: '1 of 3 items moved to Falcon' },
    ])('$situation', async ({ after, says }) => {
      held.items = THREE;
      refusesAfter(after);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);

      await fileWhatIsPicked(user, 'Falcon');

      expect(await screen.findByText(says)).toBeVisible();
    });

    it('offers nothing back when one of them belonged to no workspace yet', async () => {
      // Filing such an item is also what settles where it belongs, and that
      // question is asked once - so the way back could only leave it in this
      // workspace's Inbox, not in every workspace's, which is not where it was.
      // One offer covers the whole run, so one of them is enough to withhold
      // it; the single move withholds it for the same reason.
      const nowhere = {
        ...anItem('11111111-1111-7111-8111-00000000000b', 'Where does this go'),
        workspaceDecided: false,
      };
      held.items = [BART, nowhere];
      const user = await showList({ items: [BART, nowhere], openDashboardId: TODAY.id });

      await tick(user, BART);
      await tick(user, nowhere);
      await fileWhatIsPicked(user, 'Falcon');

      await waitFor(() => expect(filingsSent()).toHaveLength(2));
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    });

    it.each([
      {
        situation: 'both came off the same panel',
        filings: [
          { panelId: 'p-falcon', itemId: BART.id, position: 0 },
          { panelId: 'p-falcon', itemId: 'held-already', position: 1 },
          { panelId: 'p-falcon', itemId: RENEW.id, position: 2 },
        ],
        onto: 'Anna',
      },
      {
        // The overlap: one of them was already on the panel everything is
        // filed onto, so while it is being put back that panel is still
        // holding the other - which its order has to name or be refused.
        situation: 'one was already on the panel they were filed onto',
        filings: [
          { panelId: 'p-anna', itemId: 'held-already', position: 0 },
          { panelId: 'p-anna', itemId: BART.id, position: 1 },
          { panelId: 'p-falcon', itemId: RENEW.id, position: 0 },
        ],
        onto: 'Anna',
      },
    ])('leaves every panel as it was when $situation', async ({ filings, onto }) => {
      held.items = THREE;
      held.filings = filings;
      sendThatFiles();
      const was = { falcon: nowOn('p-falcon'), anna: nowOn('p-anna') };
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, onto);
      await screen.findByText(`2 items moved to ${onto}`);

      await user.click(screen.getByRole('button', { name: 'Undo' }));

      // Nothing refused on the way back, and both panels arranged exactly as
      // they were - which is the whole of what putting it back means.
      await waitFor(() => expect(nowOn('p-falcon')).toEqual(was.falcon));
      expect(nowOn('p-anna')).toEqual(was.anna);
      expect(screen.queryByText(/could not|changed while/)).not.toBeInTheDocument();
    });
  });
});

/**
 * Show and Also show on… on the undo bar after a selection is moved onto a
 * Panel ("Show and Also show on… after moving a selection", issue 850). A
 * single move's are above; what the bar does with them is undo.test.tsx's, and
 * where Show lands is PanelBoard.test.tsx's.
 */
describe('Selection', () => {
  const barOffers = () =>
    within(screen.getByRole('status'))
      .getAllByRole('button')
      .map((button) => button.textContent);
  /** What a re-read of the snapshot finds once the fake store has changed. */
  const reRead = () =>
    act(() => {
      theClient.setQueryData(['snapshot', 'ws-work'], (old: WorkspaceSnapshot) => ({
        ...old,
        filings: held.filings,
      }));
    });
  /** What Show has asked the board to bring the screen to. */
  function AskedFor() {
    const request = useShowRequest();
    return <output data-testid="asked">{request ? request.itemIds.join(',') : ''}</output>;
  }

  describe('a moved selection’s bar acts on exactly the items that moved', () => {
    it('adds every moved item to the panel picked, and one Undo takes them all off again', async () => {
      held.items = THREE;
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, RENEW);
      await tick(user, CHASE);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('3 items moved to Falcon');
      reRead();
      expect(barOffers()).toEqual(['Show', 'Also show on…', 'Undo']);

      await user.click(screen.getByRole('button', { name: 'Also show on…' }));
      const picker = await screen.findByRole('dialog');
      expect(picker).toHaveTextContent('Also show 3 Items on…');
      expect(within(picker).queryByRole('button', { name: 'Falcon' })).toBeNull();
      await user.click(within(picker).getByRole('button', { name: 'Anna' }));

      expect(await screen.findByText('3 items added to Anna')).toBeVisible();
      expect(nowOn('p-anna').sort()).toEqual([BART.id, RENEW.id, CHASE.id].sort());
      expect(nowOn('p-falcon').sort()).toEqual([BART.id, RENEW.id, CHASE.id].sort());
      expect(barOffers()).toEqual(['Undo']);

      await user.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(nowOn('p-anna')).toEqual([]));
      expect(nowOn('p-falcon').sort()).toEqual([BART.id, RENEW.id, CHASE.id].sort());
    });

    it('still takes off the rest when one added was taken off meanwhile', async () => {
      held.items = THREE;
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('3 items moved to Falcon');
      reRead();
      // The server refuses to take off what is not on the panel. Installed
      // before the add, since the Undo is built with the send in force then.
      const real = held.send;
      held.send = vi.fn((args: unknown) => {
        const { name, payload } = args as { name: string; payload: { itemId: string; panelId: string } };
        const filed = held.filings.some((f) => f.itemId === payload.itemId && f.panelId === payload.panelId);
        return name === 'remove_item_from_panel' && !filed
          ? Promise.reject(new CommandRefused(409, 'it is not on that panel'))
          : real(args as never);
      }) as typeof held.send;
      await user.click(screen.getByRole('button', { name: 'Also show on…' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Anna' }));
      await screen.findByText('3 items added to Anna');
      held.filings = held.filings.filter((f) => !(f.panelId === 'p-anna' && f.itemId === BART.id));
      reRead();

      await user.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(nowOn('p-anna')).toEqual([]));
      expect(screen.queryByText(/changed while/)).not.toBeInTheDocument();
    });

    it('offers back only what was added when an add is refused part way', async () => {
      held.items = THREE;
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('3 items moved to Falcon');
      reRead();
      const real = held.send;
      let adds = 0;
      held.send = vi.fn((args: unknown) =>
        (args as { name: string }).name === 'add_item_to_panel' && ++adds === 3
          ? Promise.reject(new CommandRefused(409, 'this panel changed while you were looking at it'))
          : real(args as never),
      ) as typeof held.send;
      await user.click(screen.getByRole('button', { name: 'Also show on…' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Anna' }));

      expect(await screen.findByText('2 of 3 items added to Anna')).toBeVisible();
      expect(nowOn('p-anna')).toHaveLength(2);
      reRead();
      await user.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(nowOn('p-anna')).toEqual([]));
    });

    it('covers only the two that moved when one was refused', async () => {
      held.items = THREE;
      refusesAfter(2);
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      for (const item of THREE) await tick(user, item);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('2 of 3 items moved to Falcon');
      held.panels = held.panels.map((panel) =>
        panel.id === 'p-falcon' ? { ...panel, dashboardId: TODAY.id } : panel,
      );
      render(<AskedFor />);

      await user.click(screen.getByRole('button', { name: 'Show' }));

      await waitFor(() => expect(screen.getByTestId('asked')).toHaveTextContent(`${BART.id},${RENEW.id}`));
      expect(screen.getByTestId('asked')).not.toHaveTextContent(CHASE.id);
    });

    it('asks to be shown every moved row on the panel’s dashboard', async () => {
      held.items = THREE;
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, CHASE);
      await fileWhatIsPicked(user, 'Falcon');
      await screen.findByText('2 items moved to Falcon');
      render(<AskedFor />);

      await user.click(screen.getByRole('button', { name: 'Show' }));

      await waitFor(() =>
        expect(held.navigate).toHaveBeenCalledWith(
          expect.objectContaining({ params: { workspaceId: 'ws-work', dashboardId: TODAY.id } }),
        ),
      );
      expect(screen.getByTestId('asked')).toHaveTextContent(`${BART.id},${CHASE.id}`);
    });

    it('offers Show and Also show on… without Undo when one picked item was undecided', async () => {
      const nowhere = {
        ...anItem('11111111-1111-7111-8111-00000000000b', 'Where does this go'),
        workspaceDecided: false,
      };
      held.items = [BART, nowhere];
      const user = await showList({ items: [BART, nowhere], openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, nowhere);
      await fileWhatIsPicked(user, 'Falcon');

      await screen.findByText('2 items moved to Falcon');
      expect(barOffers()).toEqual(['Show', 'Also show on…']);
    });

    it('offers Undo alone after a selection is moved to the Inbox', async () => {
      held.items = THREE;
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: RENEW.id, position: 1 },
      ];
      const user = await showList({ items: THREE, openDashboardId: TODAY.id });
      await tick(user, BART);
      await tick(user, RENEW);
      await fileWhatIsPicked(user, /^Inbox/);

      await screen.findByText('2 items moved to the Inbox');
      expect(barOffers()).toEqual(['Undo']);
    });
  });
});

/**
 * "Say a flagged pair is not a duplicate" (issue 408): the row's menu offers
 * a way to settle whatever the list resolved it to be paired with
 * (`itemsThatMayBeDuplicates`, `pairedWith`) - which pair, and the command it
 * sends, is this list's own answer; that a row draws the mark and the menu
 * entry at all is `ItemRow.test.tsx`'s.
 */
describe('Triage', () => {
  describe('a flagged pair can be settled as not a duplicate', () => {
    const OTHER = anItem('11111111-1111-7111-8111-000000000006', 'Another note about the same thing');

    it('settles the pair from the row menu, and offers it back', async () => {
      held.items = [BART, OTHER];
      held.duplicates = [{ itemId: BART.id, otherItemId: OTHER.id }];
      const user = await showList({ items: [BART, OTHER] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Not a duplicate' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: BART.id,
            otherItemId: OTHER.id,
            settled: true,
          }),
        }),
      );

      expect(await screen.findByRole('status')).toHaveTextContent('is not a duplicate');

      held.send.mockClear();
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: BART.id,
            otherItemId: OTHER.id,
            settled: false,
          }),
        }),
      );
    });

    /**
     * A pair the row's own mark was never drawn from must not be settled by
     * it either. `data.duplicates` can name a pair whose other half has
     * since been finished with - `itemsThatMayBeDuplicates` leaves such a
     * pair out of the mark, so `pairedWith` alone (every raw pair,
     * unfiltered) is the wrong read for what this menu entry may act on.
     *
     * **A filed other half is a different case since issue 410**, and no
     * longer excluded here: an Inbox row goes on being told about a pair
     * whatever the other half's own state is, filed included - see
     * `tests/unit/duplicates.test.ts` for that rule on its own.
     */
    it('settles only the pair the row is actually flagged for, not one whose other half is finished with', async () => {
      const DONE = anItem('11111111-1111-7111-8111-000000000007', 'A third note, already done');
      DONE.completedAt = '2026-08-31T09:00:00.000Z';
      held.items = [BART, OTHER, DONE];
      held.duplicates = [
        { itemId: BART.id, otherItemId: OTHER.id },
        { itemId: BART.id, otherItemId: DONE.id },
      ];
      const user = await showList({ items: [BART, OTHER, DONE] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Not a duplicate' }));

      expect(held.send).toHaveBeenCalledTimes(1);
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ itemId: BART.id, otherItemId: OTHER.id }),
        }),
      );
      expect(held.send).not.toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ otherItemId: DONE.id }),
        }),
      );
    });

    /**
     * Several pairs are independent commands, so one being refused must not
     * cost the way back for the ones that landed - `Promise.allSettled`
     * rather than `Promise.all` is what this proves.
     */
    it('offers the way back for the pairs that settled, when one of several is refused', async () => {
      const THIRD = anItem('11111111-1111-7111-8111-000000000008', 'A third note saying the same thing');
      held.items = [BART, OTHER, THIRD];
      held.duplicates = [
        { itemId: BART.id, otherItemId: OTHER.id },
        { itemId: BART.id, otherItemId: THIRD.id },
      ];
      held.send.mockImplementation((args: unknown) => {
        const otherItemId = (args as { payload: { otherItemId: string } }).payload.otherItemId;
        return otherItemId === THIRD.id
          ? Promise.reject(new Error('That did not reach the server. Try again.'))
          : Promise.resolve();
      });
      const user = await showList({ items: [BART, OTHER, THIRD] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Not a duplicate' }));

      // The bar says which pair stayed marked and why, and keeps the way back for the other.
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('is still marked as a possible duplicate. That did not reach the server.'));

      held.send.mockClear();
      held.send.mockImplementation(() => Promise.resolve());
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      // Only the pair that actually settled is put back.
      expect(held.send).toHaveBeenCalledTimes(1);
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ otherItemId: OTHER.id, settled: false }),
        }),
      );
    });

    it('dismisses the row from its menu as a duplicate', async () => {
      held.items = [BART, OTHER];
      held.duplicates = [{ itemId: BART.id, otherItemId: OTHER.id }];
      const user = await showList({ items: [BART, OTHER] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Dismiss as duplicate' }));

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_dismissed',
          payload: expect.objectContaining({ itemId: BART.id, dismissed: true }),
        }),
      );
    });

    it('offers no dismissal as a duplicate on a row that is not flagged', async () => {
      held.items = [BART, OTHER];
      held.duplicates = [];
      const user = await showList({ items: [BART, OTHER] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));

      expect(screen.queryByRole('menuitem', { name: 'Dismiss as duplicate' })).toBeNull();
    });

    it('says in words that the row may repeat another, the hover naming that note', async () => {
      held.items = [BART, OTHER];
      held.duplicates = [{ itemId: BART.id, otherItemId: OTHER.id }];
      await showList({ items: [BART, OTHER] });

      const chips = screen.getAllByText('Duplicate?');
      expect(chips.map((chip) => chip.getAttribute('title'))).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Another note about the same thing'),
          expect.stringContaining('Reply to Bart'),
        ]),
      );
    });

    it('draws no chip once the other note has been dismissed', async () => {
      held.items = [BART, { ...OTHER, completedAt: '2026-08-12T10:00:00.000Z' }];
      held.duplicates = [{ itemId: BART.id, otherItemId: OTHER.id }];
      await showList({ items: [BART] });

      expect(screen.queryByText('Duplicate?')).toBeNull();
    });

    it('offers nothing where there is no pair to settle', async () => {
      held.items = [BART, OTHER];
      held.duplicates = [];
      const user = await showList({ items: [BART, OTHER] });

      const theRow = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Reply to Bart'))!;
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));

      expect(screen.queryByRole('menuitem', { name: 'Not a duplicate' })).toBeNull();
    });
  });
});

describe('Panels', () => {
  describe('a card shows the possible duplicate mark when paired with another filed item', () => {
    const CARD_ONE = anItem('11111111-1111-7111-8111-000000000009', 'Filed note one');
    const CARD_TWO = anItem('11111111-1111-7111-8111-000000000010', 'Filed note two');
    const PANEL_ID = 'pn-focus';

    /**
     * One wiring case is enough here: that a filed card's menu draws "Not a
     * duplicate" at all is what this proves, and which panel each half
     * landed on is a distinction `itemsThatMayBeDuplicates` itself already
     * settles in `tests/unit/duplicates.test.ts` - re-proving it against the
     * DOM a second time would be coverage duplicated upward.
     */
    it('marks a card when paired with another filed item', async () => {
      const OTHER_PANEL = 'pn-other';
      held.items = [CARD_ONE, CARD_TWO];
      held.filings = [
        { panelId: PANEL_ID, itemId: CARD_ONE.id, position: 0 },
        { panelId: OTHER_PANEL, itemId: CARD_TWO.id, position: 0 },
      ];
      held.duplicates = [{ itemId: CARD_ONE.id, otherItemId: CARD_TWO.id }];
      held.dashboards = [TODAY];
      held.panels = [
        aPanel(PANEL_ID, TODAY.id, 'Focus'),
        aPanel(OTHER_PANEL, TODAY.id, 'Other'),
      ];

      const user = await showList({
        items: [CARD_ONE],
        panelId: PANEL_ID,
      });

      const theRow = screen.getByRole('listitem');
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));

      expect(await screen.findByRole('menuitem', { name: 'Not a duplicate' })).toBeInTheDocument();
    });

    it('does not mark a card when its pair is in the inbox', async () => {
      held.items = [CARD_ONE, CARD_TWO];
      held.filings = [{ panelId: PANEL_ID, itemId: CARD_ONE.id, position: 0 }];
      held.duplicates = [{ itemId: CARD_ONE.id, otherItemId: CARD_TWO.id }];
      held.dashboards = [TODAY];
      held.panels = [aPanel(PANEL_ID, TODAY.id, 'Focus')];

      const user = await showList({
        items: [CARD_ONE],
        panelId: PANEL_ID,
      });

      const theRow = screen.getByRole('listitem');
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));

      expect(screen.queryByRole('menuitem', { name: 'Not a duplicate' })).toBeNull();
    });

    /**
     * The rule is not symmetric (issue 410's own text): a filed card asking
     * about an Inbox note stays quiet, but the Inbox row itself goes on
     * being told - it is still waiting to be triaged, and filing the other
     * half of the pair does not answer that question. Asked of the Inbox's
     * own list rather than the card's, since that is a different `ItemList`
     * (`panelId: null`) from the one the card above is drawn in.
     *
     * Settled all the way through rather than just checked for presence:
     * that the mark survives its partner being filed is a calculation
     * `duplicates.test.ts` already proves; what only this test can prove is
     * that the row's own "Not a duplicate" actually settles *this* pair -
     * itself the Inbox item, its filed partner the other half - and not
     * something `pairedWith` alone would have gotten wrong.
     */
    it('settles from the Inbox row a pair whose other half is filed, offering it back', async () => {
      held.items = [CARD_ONE, CARD_TWO];
      held.filings = [{ panelId: PANEL_ID, itemId: CARD_ONE.id, position: 0 }];
      held.duplicates = [{ itemId: CARD_ONE.id, otherItemId: CARD_TWO.id }];

      const user = await showList({ items: [CARD_TWO] });

      const theRow = screen.getByRole('listitem');
      await user.click(within(theRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Not a duplicate' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: CARD_TWO.id,
            otherItemId: CARD_ONE.id,
            settled: true,
          }),
        }),
      );

      expect(await screen.findByRole('status')).toHaveTextContent('is not a duplicate');

      held.send.mockClear();
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: CARD_TWO.id,
            otherItemId: CARD_ONE.id,
            settled: false,
          }),
        }),
      );
    });

    it('can settle a duplicate pair from a card, offering the way back', async () => {
      held.items = [CARD_ONE, CARD_TWO];
      held.filings = [
        { panelId: PANEL_ID, itemId: CARD_ONE.id, position: 0 },
        { panelId: PANEL_ID, itemId: CARD_TWO.id, position: 1 },
      ];
      held.duplicates = [{ itemId: CARD_ONE.id, otherItemId: CARD_TWO.id }];
      held.dashboards = [TODAY];
      held.panels = [aPanel(PANEL_ID, TODAY.id, 'Focus')];

      const user = await showList({
        items: [CARD_ONE, CARD_TWO],
        panelId: PANEL_ID,
      });

      const rows = screen.getAllByRole('listitem');
      const theCardRow = rows.find((li) => li.textContent?.includes('Filed note one'))!;
      await user.click(within(theCardRow).getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Not a duplicate' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: CARD_ONE.id,
            otherItemId: CARD_TWO.id,
            settled: true,
          }),
        }),
      );

      expect(await screen.findByRole('status')).toHaveTextContent('is not a duplicate');

      held.send.mockClear();
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: CARD_ONE.id,
            otherItemId: CARD_TWO.id,
            settled: false,
          }),
        }),
      );
    });
  });
});

/**
 * Show and Also show on… on the undo bar after an Item is moved onto a Panel
 * ("Show and Also show on… in the undo bar after moving an Item", issue 849).
 * What the bar does with them (a bar without Undo, the title cut short) is
 * tests/unit/undo.test.tsx's; where Show lands is tests/unit/components/
 * PanelBoard.test.tsx's.
 */
describe('Panels', () => {
  /** The buttons the bar is offering, left to right. */
  const barOffers = () =>
    within(screen.getByRole('status'))
      .getAllByRole('button')
      .map((button) => button.textContent);
  const landing = () => {
    held.mutate = vi.fn();
  };
  const proposed = { ...BART, filingSuggestions: [taskOn('p-falcon', 'sure', 'a Falcon question')] };

  describe('a move of one item onto a panel offers Show and Also show on…, and nothing else does', () => {
    it.each([
      {
        situation: 'moved from the menu’s File…',
        offers: ['Show', 'Also show on…', 'Undo'],
        make: async () => {
          const user = await showList({ openDashboardId: TODAY.id });
          const dialog = await openFiling(user);
          await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
        },
      },
      {
        situation: 'moved by taking its proposal at once',
        offers: ['Show', 'Also show on…', 'Undo'],
        make: async () => {
          await showList({ items: [proposed] });
          fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });
        },
      },
      {
        situation: 'moved by a drop from the Inbox onto a panel',
        offers: ['Show', 'Also show on…', 'Undo'],
        make: async () => {
          await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
          await dropOnto(BART.id);
        },
      },
      {
        situation: 'moved to the Inbox',
        offers: ['Undo'],
        make: async () => {
          held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
          const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-anna' });
          const dialog = await openThePicker(user);
          await user.click(within(dialog).getByRole('button', { name: /^Inbox/ }));
        },
      },
      {
        situation: 'reordered within a panel',
        offers: ['Undo'],
        make: async () => {
          const other = anItem('11111111-1111-7111-8111-000000000005', 'Renew the domain');
          held.items = [BART, other];
          held.filings = [
            { panelId: 'p-falcon', itemId: BART.id, position: 0 },
            { panelId: 'p-falcon', itemId: other.id, position: 1 },
          ];
          await showList({ items: [BART, other], openDashboardId: TODAY.id, panelId: 'p-falcon' });
          await dropOnto(other.id);
        },
      },
      {
        situation: 'added with Also show on…',
        offers: ['Undo'],
        make: async () => {
          held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }];
          const user = await showList({ openDashboardId: TODAY.id, panelId: 'p-falcon' });
          await user.click(screen.getByRole('button', { name: 'Item actions' }));
          await chooseFromSubmenu(user, 'Place', 'Also show on…');
          await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Anna' }));
        },
      },
      {
        situation: 'an undecided item moved onto a panel, which cannot be put back',
        offers: ['Show', 'Also show on…'],
        make: async () => {
          const undecided = { ...BART, workspaceDecided: false };
          held.items = [undecided];
          const user = await showList({ items: [undecided] });
          const dialog = await openFiling(user);
          await user.click(within(dialog).getAllByRole('button', { name: 'Falcon' })[0]!);
        },
      },
    ])('$situation', async ({ make, offers }) => {
      landing();
      await make();

      expect(barOffers()).toEqual(offers);
    });
  });

  describe('Also show on… from the bar adds the item to a second panel without leaving where you are', () => {
    it('opens the picker leaving out every panel the item is on by then, and offers Undo of the add alone', async () => {
      landing();
      const user = await showList({ openDashboardId: TODAY.id });
      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'Falcon' }));
      // What the re-read after the move finds, and a move made meanwhile in
      // another tab: the item is on Falcon, and now also on Anna. The window reads the Workspace itself once open, so the
      // read is told the same.
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
      ];
      act(() => {
        theClient.setQueryData(['snapshot', 'ws-work'], (old: WorkspaceSnapshot) => ({
          ...old,
          filings: [
            { panelId: 'p-falcon', itemId: BART.id, position: 0 },
            { panelId: 'p-anna', itemId: BART.id, position: 0 },
          ],
        }));
      });

      await user.click(screen.getByRole('button', { name: 'Also show on…' }));

      const picker = await screen.findByRole('dialog');
      expect(picker).toHaveTextContent('Also show “Reply to Bart” on');
      expect(within(picker).queryByRole('button', { name: 'Falcon' })).toBeNull();
      expect(within(picker).queryByRole('button', { name: 'Anna' })).toBeNull();
      await user.click(within(picker).getByRole('button', { name: 'To read' }));
      expect(held.mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: 'add_item_to_panel',
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-reading' }),
        }),
      );
      expect(screen.getByRole('status')).toHaveTextContent('“Reply to Bart” added to To read');
      expect(barOffers()).toEqual(['Undo']);
      expect(held.navigate).not.toHaveBeenCalled();
    });
  });

  describe('Show goes to the dashboard holding the panel the item was moved to', () => {
    it('asks the router for that dashboard, as the panel is found when it is pressed', async () => {
      landing();
      const user = await showList({ openDashboardId: TODAY.id });
      const dialog = await openFiling(user);
      await user.click(within(dialog).getByRole('button', { name: 'To read' }));
      // The panel was moved to another dashboard before Show was pressed.
      held.panels = held.panels.map((panel) =>
        panel.id === 'p-reading' ? { ...panel, dashboardId: TODAY.id } : panel,
      );

      await user.click(screen.getByRole('button', { name: 'Show' }));

      await waitFor(() =>
        expect(held.navigate).toHaveBeenCalledWith(
          expect.objectContaining({ params: { workspaceId: 'ws-work', dashboardId: TODAY.id } }),
        ),
      );
      expect(screen.queryByRole('status')).toBeNull();
    });
  });
});

/** "Group the Inbox's rows under a header per proposed Panel" (issue 1166). */
describe('Triage', () => {
  let made = 0;
  const proposedFor = (title: string, panelId: string | null, fit: 'clear' | 'closest' = 'clear'): Item => ({
    ...anItem(`22222222-2222-7222-8222-${String(made++).padStart(12, '0')}`, title),
    filingSuggestions: panelId ? [taskOn(panelId, fit === 'clear' ? 'sure' : 'maybe')] : null,
  });
  const showInbox = (items: Item[]) => showList({ items, groupByProposal: true });
  // The group headings only: the `Other` heading has no name to select by.
  const headers = () =>
    screen
      .queryAllByRole('heading', { level: 4 })
      .filter((heading) => within(heading).queryByTitle('Select this group'))
      .map((heading) => within(heading).getByTitle('Select this group').textContent);
  const otherHeading = () => screen.queryByRole('heading', { level: 4, name: /^Other/ });
  const titlesInOrder = () =>
    [...document.querySelectorAll('li[data-item-row]')].map((row) => row.textContent!.replace(/^\W+/, '').slice(0, 3));

  describe('the Inbox groups its rows under a header for each Panel proposed for two or more of them', () => {
    it.each([
      {
        situation: 'two Items proposed for one Panel are one group of two',
        items: [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon')],
        headers: ['→ Today ▸ Falcon · 2'],
      },
      {
        situation: 'a Panel proposed for one Item alone gets no header',
        items: [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-anna')],
        headers: [],
      },
      {
        situation: 'a sure and a guess for one Panel share a group',
        items: [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon', 'closest')],
        headers: ['→ Today ▸ Falcon · 2'],
      },
      {
        situation: 'an Item with no proposal joins no group',
        items: [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', null), proposedFor('Ccc', 'p-falcon')],
        headers: ['→ Today ▸ Falcon · 2'],
      },
      {
        situation: 'a Panel deleted since is no group',
        items: [proposedFor('Aaa', 'p-gone'), proposedFor('Bbb', 'p-gone')],
        headers: [],
      },
    ])('$situation', async ({ items, headers: expected }) => {
      await showInbox(items);

      expect(headers()).toEqual(expected);
    });

    it('makes no group of a Panel set to Never propose', async () => {
      held.panels = held.panels.map((panel) => (panel.id === 'p-falcon' ? { ...panel, neverPropose: true } : panel));
      await showInbox([proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon')]);

      expect(headers()).toEqual([]);
      expect(screen.queryByText(/^→/)).toBeNull();
    });

    it('draws every other row after the groups, in the Inbox order', async () => {
      await showInbox([
        proposedFor('Aaa', 'p-anna'),
        proposedFor('Bbb', null),
        proposedFor('Ccc', 'p-falcon'),
        proposedFor('Ddd', 'p-anna'),
        proposedFor('Eee', 'p-reading'),
      ]);

      expect(titlesInOrder()).toEqual(['Aaa', 'Ddd', 'Bbb', 'Ccc', 'Eee']);
    });

    it('keeps the Inbox order where every Item is proposed for a different Panel', async () => {
      await showInbox([proposedFor('Aaa', 'p-reading'), proposedFor('Bbb', 'p-falcon'), proposedFor('Ccc', 'p-anna')]);

      expect(headers()).toEqual([]);
      expect(titlesInOrder()).toEqual(['Aaa', 'Bbb', 'Ccc']);
    });

    it('says there is nothing to deal with when the Inbox is empty', async () => {
      await showInbox([]);

      expect(screen.getByText('Nothing to deal with.')).toBeVisible();
    });
  });

  describe('the groups follow the order of the Dashboards and then of their Panels, whatever their counts', () => {
    const pair = (panel: string, prefix: string) => [proposedFor(`${prefix}1`, panel), proposedFor(`${prefix}2`, panel)];

    it.each([
      {
        situation: 'groups on two Dashboards, the first Dashboard first',
        dashboards: [TODAY, RESEARCH],
        items: [...pair('p-reading', 'Read'), ...pair('p-falcon', 'Fal')],
        order: ['Today ▸ Falcon', 'Research ▸ To read'],
      },
      {
        situation: 'the same groups when the Dashboards are the other way round',
        dashboards: [RESEARCH, TODAY],
        items: [...pair('p-falcon', 'Fal'), ...pair('p-reading', 'Read')],
        order: ['Research ▸ To read', 'Today ▸ Falcon'],
      },
      {
        situation: 'two groups on one Dashboard in the order its Panels are arranged',
        dashboards: [TODAY, RESEARCH],
        items: [...pair('p-anna', 'Ann'), ...pair('p-falcon', 'Fal')],
        order: ['Today ▸ Falcon', 'Today ▸ Anna'],
      },
      {
        situation: 'a second group that is larger than the first',
        dashboards: [TODAY, RESEARCH],
        items: [...pair('p-falcon', 'Fal'), ...pair('p-anna', 'Ann'), proposedFor('Ann3', 'p-anna')],
        order: ['Today ▸ Falcon', 'Today ▸ Anna'],
      },
    ])('$situation', async ({ dashboards, items, order }) => {
      held.dashboards = dashboards;
      await showInbox(items);

      expect(headers().map((text) => text!.replace(/^→ /, '').replace(/ · .*$/, ''))).toEqual(order);
    });
  });

  describe('a click on the name of a group selects exactly the rows of that group', () => {
    it.each([
      { situation: 'with nothing selected', before: [] as string[] },
      { situation: 'replacing the rows of another group that were selected', before: ['Ann1'] },
    ])('$situation', async ({ before }) => {
      const items = [
        proposedFor('Fal1', 'p-falcon'),
        proposedFor('Fal2', 'p-falcon'),
        proposedFor('Ann1', 'p-anna'),
        proposedFor('Ann2', 'p-anna'),
      ];
      const user = await showInbox(items);
      const item = (title: string) => items.find((one) => one.title === title)!;
      for (const title of before) await tick(user, item(title));

      await user.click(screen.getByRole('button', { name: /^→ Today ▸s?Falcon/ }));

      expect(screen.getByText('2 selected')).toBeVisible();
      for (const title of ['Fal1', 'Fal2']) expect(isPicked(item(title))).toBe(true);
      for (const title of ['Ann1', 'Ann2']) expect(isPicked(item(title))).toBe(false);
    });
  });

  describe('a shift-click reaches across the rows as the groups draw them', () => {
    it('picks the two rows and none between them in the Inbox order that the groups moved away', async () => {
      const items = [
        proposedFor('Fal1', 'p-falcon'),
        proposedFor('Mid1', 'p-anna'),
        proposedFor('Fal2', 'p-falcon'),
      ];
      const user = await showInbox(items);

      await tick(user, items[0]!);
      await tick(user, items[2]!, true);

      expect(screen.getByText('2 selected')).toBeVisible();
      expect(isPicked(items[1]!)).toBe(false);
    });
  });

  describe('once the Inbox shows a proposal group, the rows outside every group sit under an Other heading, and only then', () => {
    it('draws Other · 2 after the last group, over both other rows in the Inbox order', async () => {
      await showInbox([
        proposedFor('Aaa', 'p-anna'),
        proposedFor('Bbb', null),
        proposedFor('Ccc', 'p-falcon'),
        proposedFor('Ddd', 'p-anna'),
        proposedFor('Eee', 'p-reading'),
        proposedFor('Fff', 'p-falcon'),
      ]);

      const other = otherHeading()!;
      expect(other).toHaveTextContent('Other · 2');
      const groupRows = [...document.querySelectorAll('[data-proposal-group] li[data-item-row]')];
      const under = [...other.parentElement!.querySelectorAll('li[data-item-row]')];
      expect(under.map((row) => /Bbb|Eee/.exec(row.textContent!)?.[0])).toEqual(['Bbb', 'Eee']);
      for (const row of groupRows) {
        expect(other.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
      }
      expect(headers()).toHaveLength(2);
    });

    it.each([
      {
        situation: 'a group and no other rows',
        items: () => [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon')],
      },
      {
        situation: 'no group, every proposal unshared',
        items: () => [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-anna'), proposedFor('Ccc', null)],
      },
      { situation: 'no proposal at all', items: () => [proposedFor('Aaa', null), proposedFor('Bbb', null)] },
    ])('draws no heading with $situation', async ({ items }) => {
      await showInbox(items());

      expect(otherHeading()).toBeNull();
    });

    it('gives the heading no File all and a name that selects nothing', async () => {
      const user = await showInbox([
        proposedFor('Aaa', 'p-falcon'),
        proposedFor('Bbb', 'p-falcon'),
        proposedFor('Ccc', null),
      ]);
      const other = otherHeading()!;

      expect(within(other).queryByRole('button')).toBeNull();
      await user.click(within(other).getByText('Other'));

      expect(screen.queryByText(/selected$/)).toBeNull();
      expect(screen.getAllByRole('button', { name: 'File all' })).toHaveLength(1);
    });
  });

  describe('the Other heading follows a regroup', () => {
    const regrouping = async (first: Item[]) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const list = (items: Item[]) => (
        <QueryClientProvider client={client}>
          <UndoWhatJustHappened>
            <ItemList workspaceId="ws-work" items={items} openDashboardId={null} groupByProposal emptyMessage="Nothing to deal with." />
          </UndoWhatJustHappened>
        </QueryClientProvider>
      );
      const { rerender } = render(list(first));
      await waitFor(() => expect(client.getQueryData(['snapshot', 'ws-work'])).toBeDefined());
      return (items: Item[]) => rerender(list(items));
    };

    it('appears over the rows left outside a group a proposal has just formed', async () => {
      const [a, b, c] = [proposedFor('Aaa', null), proposedFor('Bbb', null), proposedFor('Ccc', null)];
      const show = await regrouping([a, b, c]);
      expect(otherHeading()).toBeNull();

      show([{ ...a, filingSuggestions: [taskOn('p-falcon')] }, { ...b, filingSuggestions: [taskOn('p-falcon')] }, c]);

      await waitFor(() => expect(otherHeading()).toHaveTextContent('Other · 1'));
    });

    it('goes when the last group is filed, the rest drawing as before', async () => {
      const [a, b, c] = [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon'), proposedFor('Ccc', null)];
      const show = await regrouping([a, b, c]);
      expect(otherHeading()).not.toBeNull();

      show([c]);

      await waitFor(() => expect(otherHeading()).toBeNull());
      expect(screen.getByText('Ccc')).toBeVisible();
    });

    it('counts one fewer when a row joins a group', async () => {
      const [a, b, c, d] = [proposedFor('Aaa', 'p-falcon'), proposedFor('Bbb', 'p-falcon'), proposedFor('Ccc', null), proposedFor('Ddd', null)];
      const show = await regrouping([a, b, c, d]);
      expect(otherHeading()).toHaveTextContent('Other · 2');

      show([a, b, { ...c, filingSuggestions: [taskOn('p-falcon')] }, d]);

      await waitFor(() => expect(otherHeading()).toHaveTextContent('Other · 1'));
    });
  });

  describe('File all on a group header files every Item of the group on its Panel, with one Undo', () => {
    const barOffers = () =>
      within(screen.getByRole('status'))
        .getAllByRole('button')
        .map((button) => button.textContent);
    const group = () => [proposedFor('Fal1', 'p-falcon'), proposedFor('Fal2', 'p-falcon', 'closest'), proposedFor('Fal3', 'p-falcon')];

    it('files all three, the closest too, and the bar says so and offers the way on', async () => {
      const items = [...group(), proposedFor('Ann1', 'p-anna')];
      held.items = items;
      sendThatFiles();
      const user = await showInbox(items);

      await user.click(screen.getByRole('button', { name: 'File all' }));

      await screen.findByText('3 items moved to Falcon');
      expect(nowOn('p-falcon').sort()).toEqual(items.slice(0, 3).map((item) => item.id).sort());
      expect(nowOn('p-anna')).toEqual([]);
      expect(barOffers()).toEqual(['Show', 'Also show on…', 'Undo']);
    });

    it('puts all three back with Undo', async () => {
      const items = group();
      held.items = items;
      sendThatFiles();
      const user = await showInbox(items);
      await user.click(screen.getByRole('button', { name: 'File all' }));
      await screen.findByText('3 items moved to Falcon');

      await user.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() =>
        expect(
          (held.send.mock.calls as unknown as [{ name: string; payload: { panelId: string | null } }][]).filter(
            ([args]) => args.name === 'move_item_to_panel' && args.payload.panelId === null,
          ),
        ).toHaveLength(3),
      );
    });

    it('files every Item of the group without waiting for the server to answer the first', async () => {
      const items = group();
      held.items = items;
      const filing = Promise.withResolvers<void>();
      held.send = vi.fn(() => filing.promise);
      const user = await showInbox(items);

      await user.click(await screen.findByRole('button', { name: 'File all' }));

      // Drawn after the chunk that files them has loaded, so wait for the three.
      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
      expect(await screen.findByRole('status')).toHaveTextContent('3 items moved to Falcon');
      expect(barOffers()).toContain('Undo');
      filing.resolve();
    });

    it('adds every moved Item to the Panel chosen in Also show on…, with one Undo of the add', async () => {
      const items = group();
      held.items = items;
      sendThatFiles();
      const user = await showInbox(items);
      await user.click(screen.getByRole('button', { name: 'File all' }));
      await screen.findByText('3 items moved to Falcon');

      await user.click(screen.getByRole('button', { name: 'Also show on…' }));
      const picker = await screen.findByRole('dialog');
      expect(picker).toHaveTextContent('Also show 3 Items on…');
      await user.click(within(picker).getByRole('button', { name: 'Anna' }));

      expect(await screen.findByText('3 items added to Anna')).toBeVisible();
      expect(nowOn('p-anna').sort()).toEqual(items.map((item) => item.id).sort());
      expect(barOffers()).toEqual(['Undo']);
    });

    it('offers Show and Also show on… without Undo when one of them belonged to no Workspace', async () => {
      const items = group();
      items[1] = { ...items[1]!, workspaceDecided: false };
      held.items = items;
      sendThatFiles();
      const user = await showInbox(items);

      await user.click(screen.getByRole('button', { name: 'File all' }));

      await screen.findByText('3 items moved to Falcon');
      expect(barOffers()).toEqual(['Show', 'Also show on…']);
    });
  });

  describe('inside a group the chip of a row reads File, and outside it names what it does and to what', () => {
    it('reads File, coloured by how sure it is, and opens File… for that row', async () => {
      const user = await showInbox([proposedFor('Fal1', 'p-falcon'), proposedFor('Fal2', 'p-falcon', 'closest')]);

      const [first, second] = screen.getAllByRole('button', { name: /^On Falcon/ });
      expect(first).toHaveTextContent(/^File$/);
      expect(second).toHaveTextContent(/^File$/);
      expect(first!.className).toContain('text-cat-green');
      expect(second!.className).toContain('text-cat-grey');

      await user.click(first!);

      expect(await screen.findByRole('dialog')).toHaveTextContent('File “Fal1”');
      expect(held.mutate).not.toHaveBeenCalled();
    });

    it('keeps the full chip on a row after the groups', async () => {
      await showInbox([proposedFor('Fal1', 'p-falcon'), proposedFor('Fal2', 'p-falcon'), proposedFor('Ann1', 'p-anna')]);

      expect(screen.getByRole('button', { name: /^On Anna/ })).toHaveTextContent('On Anna');
    });
  });

  // "Inbox filing suggestions: a chip naming a Panel two Dashboards share is ambiguous" (issue 2129).
  describe('a chip names the Dashboard too where two Panels of the Workspace share the Panel’s name', () => {
    const TASKS_HELD = [aPanel('p-tasks-today', TODAY.id, 'Tasks'), aPanel('p-tasks-research', RESEARCH.id, 'Tasks')];

    it.each([
      { situation: 'two Panels named Tasks, on Today and Research', panels: TASKS_HELD, on: 'p-tasks-research', chip: 'On Research ▸ Tasks' },
      { situation: 'the other Tasks is the one proposed', panels: TASKS_HELD, on: 'p-tasks-today', chip: 'On Today ▸ Tasks' },
      { situation: 'one Panel named Tasks in the Workspace', panels: [TASKS_HELD[0]!], on: 'p-tasks-today', chip: 'On Tasks' },
      { situation: 'the other Tasks Panel was deleted', panels: [TASKS_HELD[1]!], on: 'p-tasks-research', chip: 'On Tasks' },
      {
        situation: 'names differing only in case',
        panels: [TASKS_HELD[0]!, aPanel('p-tasks-research', RESEARCH.id, 'tasks')],
        on: 'p-tasks-research',
        chip: 'On Research ▸ tasks',
      },
    ])('$situation reads $chip', async ({ panels, on, chip }) => {
      held.panels = panels;
      await showInbox([proposedFor('Aaa', on)]);

      expect(screen.getByRole('button', { name: /^On Tasks/i })).toHaveTextContent(new RegExp(`^${chip}$`));
    });

    it('leaves a Child of chip as the Item’s title, whatever the Panels are called', async () => {
      held.panels = TASKS_HELD;
      const target = anItem('55555555-5555-7555-8555-000000000001', 'Tasks');
      held.items = [target];
      const note = { ...proposedFor('Aaa', null), filingSuggestions: [subTaskOf(target.id)] };
      held.items = [note, target];
      await showInbox([note]);

      expect(screen.getByRole('button', { name: /^Child of Tasks/ })).toHaveTextContent(/^Child of Tasks$/);
    });

    it('leaves a chip inside a group reading File', async () => {
      held.panels = TASKS_HELD;
      await showInbox([proposedFor('Aaa', 'p-tasks-research'), proposedFor('Bbb', 'p-tasks-research')]);

      for (const chip of screen.getAllByRole('button', { name: /^On Tasks/ })) expect(chip).toHaveTextContent(/^File$/);
    });
  });

  /**
   * "Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel" (issue 2040): the chip, the
   * groups and the quick ways read the top of a note's list, whichever of the three ways it names.
   */
  describe('the chip, groups, Enter and File all act on the top suggestion of any kind', () => {
    const COMPANY = anItem('33333333-3333-7333-8333-000000000001', 'Company X proposal');
    const OTHER = anItem('33333333-3333-7333-8333-000000000002', 'Plan the offsite');
    const note = (title: string, ...list: FilingSuggestion[]): Item => ({
      ...anItem(`44444444-4444-7444-8444-${String(made++).padStart(12, '0')}`, title),
      filingSuggestions: list,
    });
    const showNotes = (notes: Item[], targets: Item[] = [COMPANY, OTHER]) => {
      held.items = [...notes, ...targets];
      sendThatFiles();
      return showInbox(notes);
    };
    const sent = (name: string) =>
      held.send.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> }).filter((one) => one.name === name);

    describe('the chip names it, coloured by how sure it is', () => {
      it.each([
        { situation: 'a sub-task', list: [subTaskOf(COMPANY.id, 'sure')], words: 'Child of Company X proposal', colour: 'text-cat-green' },
        { situation: 'extra info', list: [extraInfoFor(COMPANY.id, 'likely')], words: 'Merge into Company X proposal', colour: 'text-cat-amber' },
        { situation: 'a Panel', list: [taskOn('p-falcon', 'maybe')], words: 'On Falcon', colour: 'text-cat-grey' },
      ])('$situation', async ({ list, words, colour }) => {
        await showNotes([note('Aaa', ...list)]);

        const chip = screen.getByRole('button', { name: new RegExp(`^${words}`) });
        expect(chip).toHaveTextContent(words);
        expect(chip.className).toContain(colour);
      });

      it('reads the next one where the top one’s Item has finished since', async () => {
        const finished = { ...COMPANY, completedAt: '2026-09-01T10:00:00.000Z' };
        await showNotes([note('Aaa', subTaskOf(COMPANY.id, 'sure'), taskOn('p-falcon', 'likely'))], [finished, OTHER]);

        expect(screen.queryByRole('button', { name: /^Child of/ })).toBeNull();
        expect(screen.getByRole('button', { name: /^On Falcon/ })).toBeVisible();
      });

      it('draws no chip for an empty list', async () => {
        await showNotes([note('Aaa')]);

        expect(screen.queryByRole('button', { name: /^(On|Child of|Merge into)/ })).toBeNull();
      });
    });

    describe('rows group under what their top suggestion names', () => {
      it('puts two rows whose top is the same Item as extra info in one group, the header naming the Item and the count', async () => {
        await showNotes([note('Aaa', extraInfoFor(COMPANY.id)), note('Bbb', extraInfoFor(COMPANY.id))]);

        expect(headers()).toEqual(['Merge into Company X proposal · 2']);
      });

      it('leaves one row alone with its target under no group at all', async () => {
        await showNotes([note('Aaa', extraInfoFor(COMPANY.id)), note('Bbb', subTaskOf(OTHER.id))]);

        expect(headers()).toEqual([]);
        expect(otherHeading()).toBeNull();
      });

      it('makes two groups of the same Item as a sub-task and as extra info', async () => {
        await showNotes([
          note('Aaa', subTaskOf(COMPANY.id)),
          note('Bbb', extraInfoFor(COMPANY.id)),
          note('Ccc', subTaskOf(COMPANY.id)),
          note('Ddd', extraInfoFor(COMPANY.id)),
          note('Eee', taskOn('p-falcon')),
        ]);

        expect(headers()).toEqual(['Child of Company X proposal · 2', 'Merge into Company X proposal · 2']);
        expect(otherHeading()).toHaveTextContent('Other · 1');
      });

      it('draws the Panels’ groups first, then the Items’', async () => {
        await showNotes([
          note('Aaa', extraInfoFor(COMPANY.id)),
          note('Bbb', extraInfoFor(COMPANY.id)),
          note('Ccc', taskOn('p-falcon')),
          note('Ddd', taskOn('p-falcon')),
        ]);

        expect(headers()).toEqual(['→ Today ▸ Falcon · 2', 'Merge into Company X proposal · 2']);
      });
    });

    describe('the fast ways take the top suggestion at once', () => {
      it('puts a row inside its Item on an Alt-double-click, as Enter does, with Undo', async () => {
        const notes = [note('Aaa', subTaskOf(COMPANY.id))];
        await showNotes(notes);

        fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

        await waitFor(() => expect(sent('put_inside')).toHaveLength(1));
        expect(sent('put_inside')[0]!.payload).toMatchObject({ parentId: COMPANY.id, childIds: [notes[0]!.id] });
        expect(await screen.findByRole('status')).toHaveTextContent('added to Company X proposal');
        expect(within(screen.getByRole('status')).getByRole('button', { name: 'Undo' })).toBeVisible();
      });

      it('moves a row to its Panel and gives it the category the suggestion named', async () => {
        const notes = [note('Aaa', taskOn('p-falcon', 'sure', 'a reason', 'Birds'))];
        await showNotes(notes);

        fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

        await waitFor(() => expect(sent('set_item_category')).toHaveLength(1));
        expect(sent('set_item_category')[0]!.payload).toMatchObject({ itemId: notes[0]!.id, category: 'Birds' });
        expect(held.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'move_item_to_panel', payload: expect.objectContaining({ panelId: 'p-falcon' }) }));
      });

      it('files File all on a Merge into group of three as one merge into the Item itself, asking no rewrite, with one Undo', async () => {
        const notes = [note('Aaa', extraInfoFor(COMPANY.id)), note('Bbb', extraInfoFor(COMPANY.id, 'likely')), note('Ccc', extraInfoFor(COMPANY.id, 'maybe'))];
        const user = await showNotes(notes);

        await user.click(screen.getByRole('button', { name: 'File all' }));

        await waitFor(() => expect(sent('merge_items')).toHaveLength(1));
        expect(sent('merge_items')[0]!.payload).toMatchObject({
          itemId: COMPANY.id,
          originalIds: [COMPANY.id, ...notes.map((one) => one.id)],
          into: COMPANY.id,
        });
        expect(sent('merge_items')[0]!.payload).not.toHaveProperty('rewrite');
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('3 notes merged into “Company X proposal”');
        await user.click(within(status).getByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sent('unmerge_items')).toHaveLength(1));
        expect(sent('unmerge_items')[0]!.payload).toMatchObject({ itemId: COMPANY.id, originalIds: notes.map((one) => one.id) });
      });

      it('files File all on a Child of group as all put inside, with one Undo', async () => {
        const notes = [note('Aaa', subTaskOf(COMPANY.id)), note('Bbb', subTaskOf(COMPANY.id)), note('Ccc', subTaskOf(COMPANY.id))];
        const user = await showNotes(notes);

        await user.click(screen.getByRole('button', { name: 'File all' }));

        await waitFor(() => expect(sent('put_inside').length).toBeGreaterThan(0));
        expect(sent('put_inside').flatMap((one) => one.payload.childIds as string[]).sort()).toEqual(notes.map((one) => one.id).sort());
        expect(sent('put_inside').every((one) => one.payload.parentId === COMPANY.id)).toBe(true);
        expect(await screen.findByRole('status')).toHaveTextContent('3 Items added to Company X proposal');
        expect(within(screen.getByRole('status')).getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
      });

    });
  });
});

describe('Selection', () => {
  describe('dragging a picked row carries every picked row, and the row you drag is the one picked', () => {
    // Nothing carried or picked between cases, whatever the last one left.
    beforeEach(() => {
      landItem();
      endSelection();
    });
    afterEach(() => {
      landItem();
      endSelection();
    });

    const rowOf = (item: Item) => screen.getByText(item.title).closest('li')!;
    /**
     * The drag begun on a row, with the transfer a browser would hand over. The pick that begins with it is made a
     * tick after the event returns, as the picture under the pointer is taken when it does, so it is waited for.
     */
    async function grab(item: Item) {
      const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' };
      fireEvent.dragStart(rowOf(item), { dataTransfer });
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
      return dataTransfer;
    }

    it.each([
      { situation: 'two picked, the grabbed one the later', picks: [BART, CHASE], grabbed: CHASE },
      { situation: 'two picked, the grabbed one the earlier', picks: [BART, CHASE], grabbed: BART },
      // Picked last, drawn first: the order is the list's, not the clicks'.
      { situation: 'picked in the order opposite to the one drawn', picks: [CHASE, BART], grabbed: CHASE },
    ])('carries both picked rows, as the list draws them: $situation', async ({ picks, grabbed }) => {
      const user = await showList({ items: THREE });
      for (const item of picks) await tick(user, item);

      await grab(grabbed);

      expect(selectionCarried()?.ids).toEqual([BART.id, CHASE.id]);
    });

    it('picks the row dragged, and carries it alone, when none is picked', async () => {
      await showList({ items: THREE });

      await grab(BART);

      expect(selectionCarried()).toBeNull();
      expect(isPicked(BART)).toBe(true);
      expect(isPicked(CHASE)).toBe(false);
    });

    it('carries one picked row alone and leaves it picked', async () => {
      const user = await showList({ items: THREE });
      await tick(user, BART);

      await grab(BART);

      expect(selectionCarried()).toBeNull();
      expect(isPicked(BART)).toBe(true);
    });

    it.each([
      { situation: 'with no key held', key: null },
      // Ctrl on the press would add a row to the pick when it is clicked; a drag is not a click, so it carries the row alone.
      { situation: 'with Ctrl held', key: 'Control' },
    ])('picks an unpicked row alone, letting the picked ones go, and carries it alone: $situation', async ({ key }) => {
      const user = await showList({ items: THREE });
      await tick(user, BART);
      await tick(user, CHASE);
      if (key) await user.keyboard(`{${key}>}`);

      await grab(RENEW);
      if (key) await user.keyboard(`{/${key}}`);

      expect(selectionCarried()).toBeNull();
      expect(isPicked(RENEW)).toBe(true);
      expect(isPicked(BART)).toBe(false);
      expect(isPicked(CHASE)).toBe(false);
      expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
    });

    it('leaves the row picked where it was when the drag is cancelled', async () => {
      await showList({ items: THREE });

      await grab(RENEW);
      fireEvent.dragEnd(rowOf(RENEW));
      await act(async () => {});

      expect(isPicked(RENEW)).toBe(true);
    });

    it('says how many the grabbed row stands for, under the pointer', async () => {
      const user = await showList({ items: THREE });
      for (const item of THREE) await tick(user, item);
      const said: string[] = [];
      const dataTransfer = {
        setData: vi.fn(),
        setDragImage: (el: HTMLElement) => said.push(el.textContent ?? ''),
        effectAllowed: '',
      };

      fireEvent.dragStart(rowOf(RENEW), { dataTransfer });

      expect(said).toEqual(['3 items']);
    });

    it('fades the picked rows where they stand, and clears it when the drag ends', async () => {
      const user = await showList({ items: THREE });
      await tick(user, BART);
      await tick(user, CHASE);
      const faded = (item: Item) => rowOf(item).classList.contains('opacity-40');

      await grab(BART);

      await waitFor(() => expect(faded(BART)).toBe(true));
      expect(faded(CHASE)).toBe(true);
      expect(faded(RENEW)).toBe(false);
      fireEvent.dragEnd(rowOf(BART));
      await waitFor(() => expect(faded(BART)).toBe(false));
      expect(faded(CHASE)).toBe(false);
    });
  });

  /**
   * "Show what a held Shift or Ctrl does as a row is dragged" (issue 2030): a row let go is picked where it lands, in that
   * list's selection, set by the drop once the filing has taken it out of the list it left. The Dashboard's selection and the
   * Inbox's are one held at a time, so what a drop leaves picked is read from both.
   */
  describe('after the drop the row is picked where it landed', () => {
    const FALCON = aPanel('p-falcon', TODAY.id, 'Falcon');
    const ANNA = aPanel('p-anna', TODAY.id, 'Anna');
    const ELSEWHERE = aPanel('p-lab', RESEARCH.id, 'Lab');
    const dashboard = () => dashboardScope(TODAY.id);
    const inbox = () => inboxScope('ws-work');
    const pickedIn = (scope: string) => [...pickedNow(scope)];

    beforeEach(() => {
      landItem();
      endSelection();
      held.panels = [FALCON, ANNA, ELSEWHERE];
      held.dashboards = [TODAY, RESEARCH];
      held.items = [BART];
      held.filings = [];
    });
    afterEach(() => {
      landItem();
      endSelection();
      held.answer = null;
      held.refuses = null;
    });

    /** The row lifted from where it was picked, as its own drag start does. */
    function lift(scope: string, from: string | null) {
      act(() => {
        updateSelection(scope, () => ({ picked: new Set([BART.id]), reachingFrom: BART.id }));
        liftItem(BART.id, from);
      });
    }

    it.each([
      { situation: 'from Panel A onto Panel B', from: 'p-anna', picked: dashboard(), keys: { shiftKey: true }, leaves: null },
      { situation: 'from the Inbox onto a Panel', from: null, picked: dashboard(), keys: {}, leaves: inbox() },
      { situation: 'onto a Panel of another Dashboard, reached by its tab', from: 'p-anna', picked: dashboardScope(RESEARCH.id), keys: { shiftKey: true }, leaves: null },
    ])('$situation: picked on the Dashboard it landed on', async ({ from, picked, keys, leaves }) => {
      held.filings = from ? [{ panelId: from, itemId: BART.id, position: 0 }] : [];
      const target = picked === dashboard() ? 'p-falcon' : 'p-lab';
      const open = picked === dashboard() ? TODAY.id : RESEARCH.id;
      await showList({ items: [], openDashboardId: open, panelId: target });
      lift(from ? dashboard() : inbox(), from);

      await dropOnto(BART.id, 1, keys);

      expect(pickedIn(picked)).toEqual([BART.id]);
      if (leaves) expect(pickedIn(leaves)).toEqual([]);
    });

    it('from a Panel into the Inbox: picked in the Inbox', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      await showList({ items: [] });
      lift(dashboard(), 'p-anna');

      await dropOnto(BART.id);

      expect(pickedIn(inbox())).toEqual([BART.id]);
      expect(pickedIn(dashboard())).toEqual([]);
    });

    it('is picked where it was, with nothing sent, while the question is open and after Cancel', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      lift(dashboard(), 'p-anna');

      await dropOnto(BART.id);
      await screen.findByRole('alertdialog');
      expect(pickedIn(dashboard())).toEqual([BART.id]);
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(held.mutate).not.toHaveBeenCalled();
      expect(pickedIn(dashboard())).toEqual([BART.id]);
    });

    it('is picked where it landed once the question is answered', async () => {
      // Picked on another Dashboard's Panel, so the answer is what moves the pick across.
      held.filings = [{ panelId: 'p-lab', itemId: BART.id, position: 0 }];
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      lift(dashboardScope(RESEARCH.id), 'p-lab');

      await dropOnto(BART.id);
      await user.click(await screen.findByRole('button', { name: 'Add it here as well' }));

      await waitFor(() => expect(pickedIn(dashboard())).toEqual([BART.id]));
    });

    it('goes back to where it was when the filing is refused', async () => {
      held.refuses = new CommandRefused(409, 'this panel changed while you were looking at it');
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      lift(inbox(), null);

      await dropOnto(BART.id);

      await waitFor(() => expect(pickedIn(inbox())).toEqual([BART.id]));
      expect(pickedIn(dashboard())).toEqual([]);
    });

    it('stays picked where it landed while the filing waits for its answer, and after it, with no timer', async () => {
      let answered!: () => void;
      held.answer = new Promise((resolve) => (answered = () => resolve({ ok: true, applied: true })));
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      lift(inbox(), null);

      await dropOnto(BART.id);
      // The lists of the Dashboard do not draw it yet, and the pick is not taken away for that.
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 700))));
      expect(pickedIn(dashboard())).toEqual([BART.id]);
      answered();
      await act(async () => {});

      expect(pickedIn(dashboard())).toEqual([BART.id]);
    });
  });
});

describe('Triage', () => {
  describe('a selection dropped on a panel is filed as the bar’s Move to… files it, where it was dropped', () => {
    beforeEach(() => {
      landItem();
      endSelection();
    });
    afterEach(() => {
      landItem();
      endSelection();
    });

    const dashboardOfTheDrag = () => dashboardScope(TODAY.id);
    /** What is picked, and the drag of one of them in the air - which the row's own drag start does, proved above. */
    function carry(grabbed: Item, picked: Item[], scope: string = dashboardOfTheDrag()) {
      act(() => {
        updateSelection(scope, () => ({ picked: new Set(picked.map((item) => item.id)), reachingFrom: null }));
        liftItem(grabbed.id, null, { ids: picked.map((item) => item.id), scope });
      });
    }
    const OTHER = anItem('11111111-1111-7111-8111-0000000000a1', 'Order the sample');
    const sentCalls = () =>
      (held.send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][]).map(
        ([call]) => [call.name, call.payload.itemId, call.payload.fromPanelIds ?? null],
      );

    // **The place cannot be aimed at here**, for the reason `dropOnto` gives: a
    // drop in jsdom is always above every row. Which gap a position picks out is
    // tests/unit/dropAt.test.ts's rule (`placeSeveralAmongHeld`) and the walk's.
    it('lands rows from the Inbox together at the landing line, in the order the list showed them, asking nothing', async () => {
      held.items = [...THREE, OTHER];
      held.filings = [{ panelId: 'p-falcon', itemId: OTHER.id, position: 0 }];
      sendThatFiles();
      await showList({ items: [OTHER], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      carry(CHASE, [BART, CHASE], inboxScope('ws-work'));

      await dropOnto(CHASE.id);

      await waitFor(() => expect(nowOn('p-falcon')).toEqual([BART.id, CHASE.id, OTHER.id]));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('asks nothing of rows already on the panel, gathers them at the landing line, and offers Undo alone', async () => {
      held.items = THREE;
      held.filings = THREE.map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      sendThatFiles();
      const user = await showList({ items: THREE, openDashboardId: TODAY.id, panelId: 'p-falcon' });
      carry(BART, [BART, CHASE]);

      await dropOnto(BART.id);

      await waitFor(() => expect(nowOn('p-falcon')).toEqual([BART.id, CHASE.id, RENEW.id]));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(await screen.findByText('2 items moved in Falcon')).toBeVisible();
      expect(within(screen.getByRole('status')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Undo']);
      await user.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(nowOn('p-falcon')).toEqual([BART.id, RENEW.id, CHASE.id]));
    });

    it('sends nothing when they are dropped where they already sit together', async () => {
      held.items = THREE;
      const inOrder = [CHASE, BART, RENEW];
      held.filings = inOrder.map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      sendThatFiles();
      await showList({ items: inOrder, openDashboardId: TODAY.id, panelId: 'p-falcon' });
      carry(CHASE, [CHASE, BART]);

      await dropOnto(CHASE.id);

      expect(held.send).not.toHaveBeenCalled();
      expect(held.mutate).not.toHaveBeenCalled();
    });

    describe('with some picked rows on other panels, it asks once, for all of them', () => {
      const ON_ANNA = { panelId: 'p-anna', itemId: BART.id, position: 0 };
      // Another Dashboard's Panel, which a move from this Dashboard leaves alone.
      const ON_READING = { panelId: 'p-reading', itemId: CHASE.id, position: 0 };

      async function droppedOnFalcon(keys: Parameters<typeof dropOnto>[2] = {}) {
        held.items = THREE;
        held.filings = [ON_ANNA, ON_READING];
        sendThatFiles();
        const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
        carry(BART, THREE);
        await dropOnto(BART.id, 1, keys);
        return user;
      }

      it.each([
        { key: 'Shift', keys: { shiftKey: true }, sends: ['move_item_to_panel', 'move_item_to_panel', 'add_item_to_panel'] },
        { key: 'Ctrl', keys: { ctrlKey: true }, sends: Array(3).fill('add_item_to_panel') as string[] },
      ])('answers for all of them without asking when $key is held', async ({ keys, sends }) => {
        await droppedOnFalcon(keys);

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(sentCalls().map(([name]) => name)).toEqual(sends);
      });

      it('asks one question naming how many and where, and files nothing yet', async () => {
        await droppedOnFalcon();

        expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
        expect(screen.getByRole('alertdialog')).toHaveTextContent(
          'Move these 3 items to Falcon, or add them there as well?',
        );
        expect(held.send).not.toHaveBeenCalled();
      });

      it('takes each off the panels of this dashboard on Move, and leaves other dashboards’ alone', async () => {
        const user = await droppedOnFalcon();

        await user.click(await screen.findByRole('button', { name: 'Move them here' }));

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
        expect(sentCalls()).toEqual([
          ['move_item_to_panel', BART.id, ['p-anna']],
          // From the Inbox: nothing to leave.
          ['move_item_to_panel', RENEW.id, null],
          // Only on another dashboard: nothing here to leave, so it is added.
          ['add_item_to_panel', CHASE.id, null],
        ]);
        expect(nowOn('p-falcon')).toEqual([BART.id, RENEW.id, CHASE.id]);
        expect(nowOn('p-anna')).toEqual([]);
        expect(nowOn('p-reading')).toEqual([CHASE.id]);
      });

      it('leaves every source on Add it here as well', async () => {
        const user = await droppedOnFalcon();

        await user.click(await screen.findByRole('button', { name: 'Add them here as well' }));

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
        expect(sentCalls().map(([name]) => name)).toEqual(Array(3).fill('add_item_to_panel'));
        expect(nowOn('p-anna')).toEqual([BART.id]);
        expect(nowOn('p-reading')).toEqual([CHASE.id]);
      });

      it('files only what is still picked when it is answered, not what was picked when it was asked', async () => {
        const user = await droppedOnFalcon();
        await screen.findByRole('alertdialog');
        act(() =>
          updateSelection(dashboardOfTheDrag(), () => ({
            picked: new Set([BART.id, RENEW.id]),
            reachingFrom: null,
          })),
        );

        await user.click(await screen.findByRole('button', { name: 'Move them here' }));

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
        expect(sentCalls().map(([, itemId]) => itemId)).toEqual([BART.id, RENEW.id]);
      });

      it('files nothing when cancelled, and the selection is still held', async () => {
        const user = await droppedOnFalcon();

        await user.click(await screen.findByRole('button', { name: 'Cancel' }));

        expect(held.send).not.toHaveBeenCalled();
        expect(pickedNow(dashboardOfTheDrag()).size).toBe(3);
      });
    });

    it('puts them at the top of the order a sorted panel is set in, wherever they were let go', async () => {
      held.items = [BART, CHASE, OTHER];
      held.filings = [{ panelId: 'p-falcon', itemId: OTHER.id, position: 0 }];
      sendThatFiles();
      await showList({ items: [OTHER], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });
      carry(CHASE, [BART, CHASE], inboxScope('ws-work'));

      await dropOnto(CHASE.id);

      await waitFor(() => expect(nowOn('p-falcon')).toEqual([BART.id, CHASE.id, OTHER.id]));
    });

    it('takes every one off every panel when dropped on the Inbox, leaving one that is in it already', async () => {
      held.items = THREE;
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
        { panelId: 'p-anna', itemId: CHASE.id, position: 1 },
      ];
      sendThatFiles();
      await showList({ items: [RENEW], openDashboardId: null, panelId: null });
      carry(BART, THREE);

      await dropOnto(BART.id);

      await waitFor(() => expect(filingsSent()).toHaveLength(2));
      expect(filingsSent()).toEqual([
        { itemId: BART.id, panelId: null, order: [] },
        { itemId: CHASE.id, panelId: null, order: [] },
      ]);
      expect(nowOn('p-falcon')).toEqual([]);
      expect(nowOn('p-anna')).toEqual([]);
      expect(await screen.findByText('2 items moved to the Inbox')).toBeVisible();
      expect(within(screen.getByRole('status')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Undo']);
    });

    it('takes no drop on a Filter panel', async () => {
      held.items = THREE;
      await showList({ items: [OTHER], openDashboardId: TODAY.id, panelId: 'p-falcon', gathered: true });
      carry(CHASE, [BART, CHASE], inboxScope('ws-work'));

      const refused = fireEvent.dragOver(theListBox(), {
        dataTransfer: { types: [ITEM_BEING_DRAGGED], getData: () => CHASE.id, setData: vi.fn(), dropEffect: '' },
      });
      await dropOnto(CHASE.id);

      // Not prevented is the pointer saying no.
      expect(refused).toBe(true);
      expect(held.send).not.toHaveBeenCalled();
    });

    describe('filing hands every row over at once, and the ones refused go back', () => {
      it('leaves what did not move picked, and says what did and why the rest did not', async () => {
        held.items = THREE;
        refusesAfter(1);
        await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
        carry(BART, THREE, inboxScope('ws-work'));

        await dropOnto(BART.id);

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
        expect(await screen.findByText('1 of 3 items moved to Falcon')).toBeVisible();
        await waitFor(() => expect([...pickedNow(inboxScope('ws-work'))]).toEqual([RENEW.id, CHASE.id]));
        expect(screen.getByText('this panel changed while you were looking at it')).toBeVisible();
      });

      it('sends the whole drop before the first is answered', async () => {
        held.items = THREE;
        const answer = Promise.withResolvers<void>();
        held.send = vi.fn(() => answer.promise);
        await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
        carry(BART, THREE, inboxScope('ws-work'));

        await dropOnto(BART.id);

        await waitFor(() => expect(held.send).toHaveBeenCalledTimes(3));
        expect(await screen.findByRole('status')).toHaveTextContent('3 items moved to Falcon');
        await act(async () => answer.resolve());
      });

      it('counts the run in the bar, however many were picked', async () => {
        const fifty = Array.from({ length: 50 }, (_, at) =>
          anItem(`11111111-1111-7111-8111-${String(at + 100).padStart(12, '0')}`, `Row ${at}`),
        );
        held.items = fifty;
        sendThatFiles();
        await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
        carry(fifty[0]!, fifty, inboxScope('ws-work'));

        await dropOnto(fifty[0]!.id);

        expect(await screen.findByText('50 items moved to Falcon', {}, { timeout: 4000 })).toBeVisible();
      });
    });

    it('offers Show, Also show on… and Undo for all of them, and Undo puts each back', async () => {
      held.items = THREE;
      sendThatFiles();
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      carry(BART, THREE, inboxScope('ws-work'));

      await dropOnto(BART.id);

      expect(await screen.findByText('3 items moved to Falcon')).toBeVisible();
      expect(within(screen.getByRole('status')).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Show',
        'Also show on…',
        'Undo',
      ]);
      await user.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(nowOn('p-falcon')).toEqual([]));
    });

    it('leaves out a row filed elsewhere while the drag was in the air, and the count follows', async () => {
      held.items = THREE;
      sendThatFiles();
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      carry(BART, THREE, inboxScope('ws-work'));
      // Another tab files it, so no list shows it and the selection lets it go.
      act(() =>
        updateSelection(inboxScope('ws-work'), (was) => ({
          picked: new Set([...was.picked].filter((id) => id !== RENEW.id)),
          reachingFrom: null,
        })),
      );

      await dropOnto(BART.id);

      expect(await screen.findByText('2 items moved to Falcon')).toBeVisible();
      expect(nowOn('p-falcon')).toEqual([BART.id, CHASE.id]);
    });
  });
});

describe('Panels', () => {
  /**
   * "Brainstorming: an Item can't hold other Items" (issue 1825): the POC's
   * child rows. Which children the snapshot carries, and the counts, are
   * proved against a real store (apps/api/tests/integration/http/item-children.test.ts);
   * dragging a child row only exists in a browser
   * (tests/e2e/panels.test.ts).
   */
  describe('in a Panel, a parent shows once as an expander row with its children as full rows under it', () => {
    const CHAPTER: Item = { ...anItem('11111111-1111-7111-8111-000000000020', 'Chapter 3'), childrenCount: 3, childrenDone: 2 };
    const STORM = anItem('11111111-1111-7111-8111-000000000021', 'Storm scene');
    const FERRY = anItem('11111111-1111-7111-8111-000000000022', 'Ferry scene');

    beforeEach(() => {
      held.items = [CHAPTER, STORM, FERRY];
      held.filings = [{ panelId: 'p-falcon', itemId: CHAPTER.id, position: 0 }];
      held.children = [
        { parentId: CHAPTER.id, childId: FERRY.id, position: 1 },
        { parentId: CHAPTER.id, childId: STORM.id, position: 0 },
      ];
    });
    afterEach(() => vi.unstubAllGlobals());

    const onAPanel = () => showList({ items: [CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });
    const childRows = () => document.querySelector(`[data-child-rows="${CHAPTER.id}"]`) as HTMLElement | null;

    it('says how many it holds and how many are done, and shows none of them until unfolded', async () => {
      await onAPanel();

      expect(screen.getByText('Chapter 3')).toBeInTheDocument();
      expect(screen.getByText('· 2 of 3 done')).toBeInTheDocument();
      expect(screen.queryByText('Storm scene')).not.toBeInTheDocument();
    });

    it('shows the children in its order on unfolding, hides them on folding, and never picks the row', async () => {
      const user = await onAPanel();

      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
      expect(within(childRows()!).getAllByText(/scene$/).map((title) => title.textContent)).toEqual(['Storm scene', 'Ferry scene']);

      await user.click(screen.getByRole('button', { name: 'Fold Chapter 3' }));
      expect(childRows()).toBeNull();
      expect(pickedNow(dashboardScope(TODAY.id)).size).toBe(0);
    });

    it('in columns, draws the children in the parent’s own column and the next Item in the other, in reading order after the parent', async () => {
      const NEXT = anItem('11111111-1111-7111-8111-000000000023', 'Next cell');
      const THIRD = anItem('11111111-1111-7111-8111-000000000024', 'Third cell');
      held.items = [CHAPTER, STORM, FERRY, NEXT, THIRD];
      held.filings = [
        { panelId: 'p-falcon', itemId: CHAPTER.id, position: 0 },
        { panelId: 'p-falcon', itemId: NEXT.id, position: 1 },
        { panelId: 'p-falcon', itemId: THIRD.id, position: 2 },
      ];
      const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);

      try {
        const user = await showList({ items: [CHAPTER, NEXT, THIRD], openDashboardId: TODAY.id, panelId: 'p-falcon', columns: 'medium' });
        await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
        await screen.findByText('Storm scene');

        // Two columns, each its own stack: the parent and the third Item on the left, the second Item on the right.
        const stacks = [...document.querySelectorAll<HTMLElement>('div[style*="flex"] > ul')];
        expect(stacks).toHaveLength(2);
        expect(stacks.map((stack) => [...stack.querySelectorAll<HTMLElement>('li[data-item-row]')].map((row) => row.dataset.itemId))).toEqual([
          [CHAPTER.id, STORM.id, FERRY.id, THIRD.id],
          [NEXT.id],
        ]);
        // The children are in the parent's stack, so no other column grows with them.
        expect(stacks[0]!.contains(childRows())).toBe(true);
        expect(stacks[1]!.contains(childRows())).toBe(false);
      } finally {
        width.mockRestore();
      }
    });

    it('in columns, a shift-click spans the Items in reading order, not down a column', async () => {
      const ITEMS = ['one', 'two', 'three', 'four', 'five'].map((title, at) => anItem(`11111111-1111-7111-8111-0000000000a${at}`, title));
      held.items = ITEMS;
      held.filings = ITEMS.map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);

      try {
        const user = await showList({ items: ITEMS, openDashboardId: TODAY.id, panelId: 'p-falcon', columns: 'medium' });
        await tick(user, ITEMS[0]!);
        await tick(user, ITEMS[3]!, true);

        // Drawn as 1, 3, 5 / 2, 4, the span from 1 to 4 is still 1, 2, 3 and 4.
        expect(ITEMS.map((item) => isPicked(item))).toEqual([true, true, true, true, false]);
      } finally {
        width.mockRestore();
      }
    });

    it('in columns, draws one list when the width holds one column', async () => {
      const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(375);

      try {
        await showList({ items: [CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon', columns: 'medium' });

        expect(document.querySelector('div[style*="flex"] > ul')).toBeNull();
      } finally {
        width.mockRestore();
      }
    });

    it('takes the child out of its parent when Out of the parent is chosen in its Move to…', async () => {
      const user = await onAPanel();
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));

      const storm = within(childRows()!).getByText('Storm scene').closest('li')!;
      await user.click(within(storm).getByRole('button', { name: 'Item actions' }));
      const dialog = await openPickerFromTheOpenMenu(user);
      expect(within(dialog).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent('Out of Chapter 3');
      await user.click(within(dialog).getAllByRole('button')[0]!);

      expect(held.send).toHaveBeenCalledWith(
        // On a Panel it is filed right under the parent and out of it, in one change ("Panels and parents: taking a child out of a parent would leave a moved child nowhere", issue 1877).
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ itemId: STORM.id, panelId: 'p-falcon', fromParentIds: [CHAPTER.id] }),
        }),
      );
    });

    it('names the grandparent in a grandchild’s Out of group, which is where picking it puts the grandchild, and still offers the Inbox', async () => {
      const HOLDER = { ...STORM, childrenCount: 1, childrenDone: 0 };
      const GRAND = anItem('11111111-1111-7111-8111-000000000029', 'Wave detail');
      held.items = [CHAPTER, HOLDER, FERRY, GRAND];
      held.children = [
        { parentId: CHAPTER.id, childId: HOLDER.id, position: 0 },
        { parentId: HOLDER.id, childId: GRAND.id, position: 0 },
      ];
      const user = await onAPanel();
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
      await user.click(await screen.findByRole('button', { name: 'Unfold Storm scene' }));

      const grand = (await within(document.querySelector(`[data-child-rows="${HOLDER.id}"]`) as HTMLElement).findByText('Wave detail')).closest('li')!;
      await user.click(within(grand).getByRole('button', { name: 'Item actions' }));
      const dialog = await openPickerFromTheOpenMenu(user);

      expect(within(dialog).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent('Out of Storm scene');
      expect(within(dialog).getAllByRole('button')[0]).toHaveTextContent('Chapter 3');
      expect(within(dialog).getByRole('button', { name: 'Inbox' })).toBeVisible();
      await user.click(within(dialog).getAllByRole('button')[0]!);
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'put_inside', payload: expect.objectContaining({ parentId: CHAPTER.id, childIds: [GRAND.id] }) }),
      );
    });

    it.each([
      { situation: 'a parent holding Items', row: CHAPTER, name: 'Chapter 3' },
      { situation: 'a row that never held anything', row: STORM, name: 'Storm scene' },
    ])('has neither Keep its story up to date nor Rewrite from its children on the row menu of $situation', async ({ row, name }) => {
      held.items = [row, STORM, FERRY];
      held.filings = [{ panelId: 'p-falcon', itemId: row.id, position: 0 }];
      const user = await showList({ items: [row], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await user.click(within(screen.getByText(name).closest('li')!).getByRole('button', { name: 'Item actions' }));
      await screen.findByRole('menuitem', { name: 'Open' });

      expect(screen.queryByRole('menuitem', { name: 'Rewrite from its children' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: /Keep its story up to date/ })).toBeNull();
    });

    /** Storm moved to the Inbox from its row under Chapter 3, unfolded on the Panel. */
    async function moveStormToTheInbox() {
      const user = await onAPanel();
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
      const storm = (await within(await waitFor(() => childRows()!)).findByText('Storm scene')).closest('li')!;
      await user.click(within(storm).getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Move to…');
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Inbox/ }));
      await waitFor(() => expect(held.mutate).toHaveBeenCalled());
      // Anything sent behind the move's answer has been sent by now.
      await act(() => import('../../../src/puttingBack'));
      return user;
    }

    it('moves a child to the Inbox with the one move, which takes it out of the Item holding it, and nothing after it', async () => {
      await moveStormToTheInbox();

      expect(held.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ itemId: STORM.id, panelId: null }) }),
      );
      // A change sent behind it could undo one made in between, such as putting it inside Chapter 3 again.
      expect(held.send).not.toHaveBeenCalled();
    });

    it('puts a child moved to the Inbox back inside the Item holding it where it was, with Undo', async () => {
      // Taken out by the move, as the server does, so the order Undo sends is built from what the parent holds by then.
      held.mutate = vi.fn((args: unknown) => {
        const { payload } = args as { payload: { itemId: string } };
        held.children = held.children.filter((row) => row.childId !== payload.itemId);
      });
      const user = await moveStormToTheInbox();
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() =>
        expect(held.send).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'put_inside', payload: expect.objectContaining({ parentId: CHAPTER.id, childIds: [STORM.id], order: [STORM.id, FERRY.id] }) }),
        ),
      );
      expect(held.send).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'add_children' }));
    });

    it('puts a child inside another Item from its Move to…, out of the parent it was drawn under', async () => {
      const user = await onAPanel();
      // Found rather than got: the unfolder is a lazy chunk, so a sync query races its load (issue 1851).
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));

      const storm = (await within(await waitFor(() => childRows()!)).findByText('Storm scene')).closest('li')!;
      await user.click(within(storm).getByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Ferry scene');

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'put_inside',
          payload: expect.objectContaining({ parentId: FERRY.id, childIds: [STORM.id], leaves: [{ itemId: STORM.id, parentId: CHAPTER.id }] }),
        }),
      );
    });
    it('carries a child row picked in the Inbox in the Inbox’s bar', async () => {
      held.filings = [];
      const user = await showList({ items: [CHAPTER, BART] });
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));

      await tick(user, STORM);
      await tick(user, BART);

      expect(screen.getByText('2 selected')).toBeInTheDocument();
    });

    it('moves picked children to the Inbox with one move each, and nothing after them', async () => {
      held.filings = [];
      const user = await showList({ items: [CHAPTER, BART] });
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));

      await tick(user, STORM);
      await tick(user, BART);
      await fileWhatIsPicked(user, /^Inbox/);
      await waitFor(() => expect(filingsSent()).toHaveLength(2));
      await act(() => Promise.resolve());

      expect(held.send).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'remove_child' }));
    });

    it.each([
      { situation: 'at a phone’s width', desk: false },
      { situation: 'at a desk’s width', desk: true },
    ])('indents the children under the parent $situation', async ({ desk }) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desk && query.includes('min-width'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const user = await onAPanel();

      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));

      const parentRow = screen.getByText('Chapter 3').closest('li')!;
      expect(parentRow.nextElementSibling).toBe(childRows());
      expect(childRows()!.className).toContain('pl-5');
      expect(within(childRows()!).getByText('Storm scene')).toBeInTheDocument();
    });
  });

  describe('putting staged Items inside a parent says which stages it clears first, once for all of them ("One flow per Item", issue 1993)', () => {
    const CHAPTER = anItem('11111111-1111-7111-8111-000000000030', 'Chapter 3');
    const OFFSITE = { ...anItem('11111111-1111-7111-8111-000000000041', 'Offsite'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
    const PLAN = { ...anItem('11111111-1111-7111-8111-000000000042', 'Plan'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
    beforeEach(() => {
      forgetStageQuestion();
      held.stageLists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] }];
      held.panels = [{ ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'quiz-list' } as Panel];
      held.filings = [OFFSITE, PLAN].map((item) => ({ panelId: 'p-falcon', itemId: item.id, position: 0 }));
      held.items = [OFFSITE, PLAN, CHAPTER];
      held.send = vi.fn((_args?: unknown) => Promise.resolve());
    });
    afterEach(() => {
      held.stageLists = [];
    });

    it('Move to… › Child of an Item asks, names the stage, sends nothing on Cancel and the change on Continue', async () => {
      const user = await showList({ items: [OFFSITE, CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      const row = screen.getByText('Offsite').closest('li')!;
      await user.click(within(row).getByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');

      expect(await screen.findByText('Putting Offsite inside Chapter 3 clears its stage Beslist.')).toBeVisible();
      expect(held.send).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(held.send).not.toHaveBeenCalled();
    });

    it('goes on after Continue, and Undo sets the stage again behind taking it out', async () => {
      const user = await showList({ items: [OFFSITE, CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      const row = screen.getByText('Offsite').closest('li')!;
      await user.click(within(row).getByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'put_inside' }));
      held.send.mockClear();

      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_started' })));
      const names = held.send.mock.calls.map(([args]) => (args as { name: string }).name);
      expect(names.at(-1)).toBe('set_started');
      expect(held.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ itemId: OFFSITE.id, started: true, stageId: 'beslist' }) }),
      );
    });

    it('asks once for several picked, naming them both', async () => {
      const user = await showList({ items: [OFFSITE, PLAN, CHAPTER] });
      await tick(user, OFFSITE);
      await tick(user, PLAN);
      await user.click(screen.getByRole('button', { name: 'Move to…' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      await user.click(within(dialog).getByRole('button', { name: 'Chapter 3' }));

      expect(await screen.findByText('Putting Offsite and Plan inside Chapter 3 clears their stages (Beslist).')).toBeVisible();
      expect(held.send).not.toHaveBeenCalled();
    });

    it('asks nothing of an Item with no stage', async () => {
      held.stageLists = [];
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }, { panelId: 'p-falcon', itemId: CHAPTER.id, position: 1 }];
      const user = await showList({ items: [BART, CHAPTER], panelId: 'p-falcon' });
      held.items = [BART, CHAPTER];
      const row = screen.getByText('Reply to Bart').closest('li')!;
      await user.click(within(row).getByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');

      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'put_inside' }));
    });
  });

  describe('Move to… › Child of an Item puts the chosen Items inside the Item picked, with Undo', () => {
    const CHAPTER = anItem('11111111-1111-7111-8111-000000000030', 'Chapter 3');

    it('offers the other open Items and sends what was picked', async () => {
      held.items = [BART, CHAPTER];
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }, { panelId: 'p-falcon', itemId: CHAPTER.id, position: 1 }];
      const user = await showList({ items: [BART, CHAPTER], panelId: 'p-falcon' });

      const bart = screen.getByText('Reply to Bart').closest('li')!;
      await user.click(within(bart).getByRole('button', { name: 'Item actions' }));
      const dialog = await openPickerFromTheOpenMenu(user);
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(within(dialog).queryByRole('button', { name: 'Reply to Bart' })).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Chapter 3' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'put_inside', payload: expect.objectContaining({ parentId: CHAPTER.id, childIds: [BART.id], order: [BART.id], leaves: [{ itemId: BART.id, panelId: 'p-falcon' }] }) }),
      );
      expect(await screen.findByRole('status')).toHaveTextContent('“Reply to Bart” added to Chapter 3');
    });

    it('puts every picked row inside it from the selection’s Move to…, and ends the selection', async () => {
      held.items = [BART, LISA, CHAPTER];
      const user = await showList({ items: [BART, LISA, CHAPTER] });
      await tick(user, BART);
      await tick(user, LISA);

      await user.click(screen.getByRole('button', { name: 'Move to…' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      await user.click(within(dialog).getByRole('button', { name: 'Chapter 3' }));

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'put_inside', payload: expect.objectContaining({ parentId: CHAPTER.id, childIds: [BART.id, LISA.id], order: [BART.id, LISA.id] }) }),
      );
    });

    it('moves a row off its Panel when put inside the Item picked, and Undo files it back there and takes it out, in one change', async () => {
      held.items = [BART, CHAPTER];
      held.dashboards = [TODAY];
      held.panels = [aPanel('p-falcon', TODAY.id, 'Falcon')];
      held.filings = [
        { panelId: 'p-falcon', itemId: BART.id, position: 0 },
        { panelId: 'p-falcon', itemId: CHAPTER.id, position: 1 },
      ];
      const user = await showList({ items: [BART, CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      const bart = screen.getByText('Reply to Bart').closest('li')!;
      await user.click(within(bart).getByRole('button', { name: 'Item actions' }));
      await putInsideFromTheMenu(user, 'Chapter 3');

      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'put_inside',
          payload: expect.objectContaining({
            parentId: CHAPTER.id,
            childIds: [BART.id],
            order: [BART.id],
            leaves: [{ itemId: BART.id, panelId: 'p-falcon' }],
          }),
        }),
      );
      held.send.mockClear();
      await user.click(within(await screen.findByRole('status')).getByRole('button', { name: 'Undo' }));

      // One change: back on the Panel and out of the new parent (issue 1859).
      await waitFor(() => expect(held.send.mock.calls.map(([args]) => (args as { name: string }).name)).toEqual(['move_item_to_panel']));
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'move_item_to_panel',
          payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon', fromParentIds: [CHAPTER.id] }),
        }),
      );
    });


    it('offers no Item waiting in every Inbox, which belongs to no Workspace to hold anything in', async () => {
      const waiting = { ...anItem('11111111-1111-7111-8111-000000000031', 'Somewhere'), workspaceDecided: false };
      held.items = [BART, CHAPTER, waiting];
      held.filings = [{ panelId: 'p-falcon', itemId: BART.id, position: 0 }, { panelId: 'p-falcon', itemId: CHAPTER.id, position: 1 }, { panelId: 'p-falcon', itemId: waiting.id, position: 2 }];
      const user = await showList({ items: [BART, CHAPTER, waiting], panelId: 'p-falcon' });

      const bart = screen.getByText('Reply to Bart').closest('li')!;
      await user.click(within(bart).getByRole('button', { name: 'Item actions' }));
      const dialog = await openPickerFromTheOpenMenu(user);
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));

      expect(within(dialog).getByRole('button', { name: 'Chapter 3' })).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Somewhere' })).not.toBeInTheDocument();
    });
  });
});

describe('Panels', () => {
  /**
   * "Drag to nest in Panels and the Inbox" (issue 1857): a row let go on the
   * middle half of another asks Child of or Merge into ("Drag to nest: dropping a row on an Item always makes it a child, with no way to merge it instead", issue 2113). jsdom has no layout, so each row
   * is given a box here and the pointer is aimed with `clientY`; the same
   * arithmetic is tests/unit/nesting.test.ts's rule.
   */
  describe('a row dropped on the middle of another row asks Child of or Merge into, and sends nothing until one is picked', () => {
    const MIDDLE = 120;
    const TOP_QUARTER = 103;

    // The drag's code is fetched as a list mounts; here it is in hand before the first drag.
    beforeAll(async () => {
      await loadNestingDrag();
    });

    // The rest is counted from the events' times ("Drag to nest: nothing shows that a drop between rows files an Item on the Panel", issue 1982),
    // so the clock is the test's: it only ever moves on, since the aim outlives a test.
    let clock = 10_000;
    beforeEach(() => {
      clock += 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
    });
    afterEach(() => {
      vi.mocked(performance.now).mockRestore();
    });

    /** The pointer resting on `row` at `clientY`, as the browser's repeated `dragover` says it, until the half second is up. */
    function rest(row: HTMLElement, itemId: string, clientY: number) {
      for (let tick = 0; tick < 6; tick += 1) {
        drag('dragOver', row, itemId, clientY);
        clock += 100;
      }
    }

    /** The row of an Item, with the box it would have: 40 tall, from y = 100. */
    function rowOf(itemId: string): HTMLElement {
      const row = document.querySelector<HTMLElement>(`[data-item-row][data-item-id="${itemId}"]`)!;
      row.getBoundingClientRect = () => ({ top: 100, height: 40, left: 0, width: 300 }) as DOMRect;
      return row;
    }

    const transfer = (itemId: string) => ({
      types: [ITEM_BEING_DRAGGED],
      getData: (type: string) => (type === ITEM_BEING_DRAGGED ? itemId : ''),
      setData: vi.fn(),
      dropEffect: '',
    });

    /** Picks `itemId` up from where it was, as its row does, and lets go on `onto` at `clientY`. */
    async function dropOntoRow(itemId: string, onto: string, clientY = MIDDLE, from: string | null = null, keys = {}) {
      await act(async () => {});
      liftItem(itemId, from);
      const row = rowOf(onto);
      rest(row, itemId, clientY);
      drag('drop', row, itemId, clientY, keys);
      await settle();
    }

    /** What a drop comes to is fetched once let go (`RowDropOutcome`), so the change is sent a few turns later. */
    async function settle() {
      await act(async () => {
        await import('../../../src/components/RowDropOutcome');
        for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    /**
     * jsdom carries neither the pointer's position nor the keys held through a drag event,
     * so each is put on the event itself, as the drop test of a gap's place does.
     */
    function drag(kind: 'dragOver' | 'drop', row: HTMLElement, itemId: string, clientY: number, keys: Record<string, boolean> = {}) {
      const event = createEvent[kind](row, { dataTransfer: transfer(itemId) });
      Object.defineProperty(event, 'clientY', { value: clientY });
      Object.defineProperty(event, 'clientX', { value: 150 });
      for (const [key, value] of Object.entries(keys)) Object.defineProperty(event, key, { value });
      return fireEvent(row, event);
    }

    const puttingInside = () =>
      held.send.mock.calls
        .map(([args]) => args as { name: string; payload: Record<string, unknown> })
        .filter((args) => args.name === 'put_inside');

    const onFalcon = (...ids: string[]) => ids.map((itemId, position) => ({ panelId: 'p-falcon', itemId, position }));

    const theMenu = () => screen.findByRole('menu', { name: 'Dropped on an Item' });
    const entriesOfTheMenu = async () => within(await theMenu()).getAllByRole('menuitem').map((entry) => entry.textContent);
    /** Picks an entry of the menu the drop asked, and lets what it sends settle. */
    async function pick(name: string) {
      await userEvent.click(within(await theMenu()).getByRole('menuitem', { name }));
      await settle();
    }
    const sentOf = (name: string) =>
      held.send.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> }).filter((args) => args.name === name);

    it.each([
      { key: 'Shift', keys: { shiftKey: true } },
      { key: 'Ctrl', keys: { ctrlKey: true } },
      { key: 'Option', keys: { altKey: true } },
    ])('says no key label at the pointer with $key held over a row armed to take it inside, since the drop asks whatever is held', async ({ keys }) => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');
      rest(rowOf(LISA.id), BART.id, MIDDLE);

      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE, keys);
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));

      expect(document.querySelector('[data-drag-key-label]')).toBeNull();
      expect(within(rowOf(LISA.id)).getByText('Child or merge')).toBeInTheDocument();
      landItem();
    });

    it('says nothing over a row not yet armed to take it inside, whatever key is held', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');

      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE, { shiftKey: true });
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));

      expect(document.querySelector('[data-drag-key-label]')).toBeNull();
    });

    it('shows the row it would go inside outlined and tinted, with no line drawn between rows', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');

      rest(rowOf(LISA.id), BART.id, MIDDLE);

      expect(rowOf(LISA.id)).toHaveAttribute('data-receiving');
      expect(within(rowOf(LISA.id)).getByText('Child or merge')).toBeInTheDocument();
      // The row is the only thing outlined: the Panel's own outline, label and line are gone.
      expect(theListBox()).not.toHaveAttribute('data-filing-here');
      expect(screen.queryByText('File on Falcon')).toBeNull();
      expect(document.querySelector('li[aria-hidden="true"].bg-accent')).toBeNull();
      landItem();
    });

    it('outlines the Panel, not the row, until the pointer has rested on the row', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');

      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE);

      expect(rowOf(LISA.id)).not.toHaveAttribute('data-receiving');
      expect(theListBox()).toHaveAttribute('data-filing-here');
      expect(screen.getByText('File on Falcon')).toBeInTheDocument();
      landItem();
    });

    it('outlines the Panel again, and waits afresh, once the pointer leaves the row it rested on', async () => {
      held.items = [BART, LISA, MAGGIE];
      held.filings = onFalcon(BART.id, LISA.id, MAGGIE.id);
      await showList({ items: [BART, LISA, MAGGIE], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');
      rest(rowOf(LISA.id), BART.id, MIDDLE);
      expect(rowOf(LISA.id)).toHaveAttribute('data-receiving');

      drag('dragOver', rowOf(MAGGIE.id), BART.id, MIDDLE);

      expect(rowOf(LISA.id)).not.toHaveAttribute('data-receiving');
      expect(rowOf(MAGGIE.id)).not.toHaveAttribute('data-receiving');
      expect(screen.getByText('File on Falcon')).toBeInTheDocument();
      landItem();
    });

    describe('a list a drop would file in is outlined and says where', () => {
      /** BART carried from the Panel it is on over the list's own box, off every row. */
      async function carryOver(show: () => Promise<unknown>) {
        held.items = [BART, LISA];
        held.filings = onFalcon(BART.id, LISA.id);
        await show();
        await act(async () => {});
        liftItem(BART.id, 'p-falcon');
        const accepted = !drag('dragOver', theListBox(), BART.id, 1);
        return accepted;
      }

      it('says File on the Panel for an unsorted Panel, and draws the landing line as it always did', async () => {
        await carryOver(() => showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' }));

        expect(theListBox()).toHaveAttribute('data-filing-here');
        expect(screen.getByText('File on Falcon')).toBeInTheDocument();
        expect(document.querySelector('li[aria-hidden="true"].bg-accent')).not.toBeNull();
        landItem();
      });

      it('says File on the Panel for a sorted Panel, with no line', async () => {
        held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }, ...onFalcon(LISA.id)];
        held.items = [BART, LISA];
        await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });
        await act(async () => {});
        liftItem(BART.id, 'p-anna');

        drag('dragOver', theListBox(), BART.id, 1);

        expect(theListBox()).toHaveAttribute('data-filing-here');
        expect(screen.getByText('File on Falcon')).toBeInTheDocument();
        expect(document.querySelector('li[aria-hidden="true"].bg-accent')).toBeNull();
        landItem();
      });

      it('says File on the Panel for a Panel in columns', async () => {
        await carryOver(() => showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon', columns: 'medium' }));

        expect(screen.getByText('File on Falcon')).toBeInTheDocument();
        landItem();
      });

      it('says Put in the Inbox for the Inbox, to a row carried from a Panel', async () => {
        await carryOver(() => showList({ items: [LISA] }));

        expect(screen.getByText('Put in the Inbox')).toBeInTheDocument();
        landItem();
      });

      it('outlines nothing in the Inbox for one of its own rows, which has nowhere new to go there', async () => {
        await showList({ items: [BART, LISA] });
        await act(async () => {});
        liftItem(BART.id, null);

        drag('dragOver', theListBox(), BART.id, 1);

        expect(theListBox()).not.toHaveAttribute('data-filing-here');
        landItem();
      });

      it('outlines nothing on a Filter panel, which takes no drop', async () => {
        await carryOver(() => showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon', gathered: true }));

        expect(theListBox()).not.toHaveAttribute('data-filing-here');
        landItem();
      });

      it('takes the outline away when the drag leaves the list, ends or drops', async () => {
        await carryOver(() => showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' }));
        expect(theListBox()).toHaveAttribute('data-filing-here');

        fireEvent.dragLeave(theListBox(), { relatedTarget: document.body });
        expect(theListBox()).not.toHaveAttribute('data-filing-here');

        drag('dragOver', theListBox(), BART.id, 1);
        expect(theListBox()).toHaveAttribute('data-filing-here');
        fireEvent.dragEnd(document.body);
        expect(theListBox()).not.toHaveAttribute('data-filing-here');
        landItem();
      });
    });

    it('files the row on the Panel, not inside the row, when let go before the rest', async () => {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }, ...onFalcon(LISA.id)];
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-anna');

      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE);
      drag('drop', rowOf(LISA.id), BART.id, MIDDLE);
      await settle();

      expect(puttingInside()).toHaveLength(0);
      // It is the Panel's own question, move or add, that is asked.
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('Reply to Bart');
      expect(screen.queryByText('File on Falcon')).toBeNull();
    });

    it('starts a new drag with no rest counted, even over the row the last one rested on', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');
      rest(rowOf(LISA.id), BART.id, MIDDLE);
      // Cancelled with Escape: the drag ends with no drop.
      fireEvent.dragEnd(document.body);
      landItem();

      fireEvent.dragStart(document.body);
      liftItem(BART.id, 'p-falcon');
      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE);

      expect(rowOf(LISA.id)).not.toHaveAttribute('data-receiving');
      landItem();
    });

    it('files the row on the Panel when let go after the half second but before a drag-over has shown the row armed', async () => {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }, ...onFalcon(LISA.id)];
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-anna');

      // A browser repeating drag-over slowly: the last one, at 0.4 s, still drew File on Falcon.
      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE);
      clock += 400;
      drag('dragOver', rowOf(LISA.id), BART.id, MIDDLE);
      expect(screen.getByText('File on Falcon')).toBeInTheDocument();
      clock += 150;
      drag('drop', rowOf(LISA.id), BART.id, MIDDLE);
      await settle();

      expect(puttingInside()).toHaveLength(0);
    });

    it('asks at the pointer and sends nothing when a row of the same Panel is let go on the middle of another; Child of sends one put-inside leaving the Panel', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOntoRow(BART.id, LISA.id, MIDDLE, 'p-falcon');

      expect(await entriesOfTheMenu()).toEqual(['Child of Reply to Lisa', 'Merge into Reply to Lisa']);
      expect(held.send).not.toHaveBeenCalled();
      await pick('Child of Reply to Lisa');
      expect(puttingInside()).toHaveLength(1);
      expect(puttingInside()[0]!.payload).toMatchObject({
        parentId: LISA.id,
        childIds: [BART.id],
        order: [BART.id],
        leaves: [{ itemId: BART.id, panelId: 'p-falcon' }],
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('keeps the gap for the top quarter of a row, which puts nothing inside and asks nothing', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOntoRow(BART.id, LISA.id, TOP_QUARTER, 'p-falcon');

      expect(puttingInside()).toHaveLength(0);
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('says no to the dragged Item’s own row before it is let go', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, 'p-falcon');

      rest(rowOf(BART.id), BART.id, MIDDLE);
      const accepted = !drag('dragOver', rowOf(BART.id), BART.id, MIDDLE);

      expect(accepted).toBe(false);
      expect(rowOf(BART.id)).not.toHaveAttribute('data-receiving');
      landItem();
    });

    it('takes a drop onto a row on a sorted Panel that already holds the row dropped', async () => {
      held.items = [BART, LISA];
      held.filings = onFalcon(BART.id, LISA.id);
      await showList({ items: [BART, LISA], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted: true });

      await dropOntoRow(BART.id, LISA.id, MIDDLE, 'p-falcon');
      await pick('Child of Reply to Lisa');

      expect(puttingInside()).toHaveLength(1);
    });

    it('moves a row from another Panel inside with Child of, leaving that Panel, and asks no move or add as well', async () => {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }, ...onFalcon(LISA.id)];
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOntoRow(BART.id, LISA.id, MIDDLE, 'p-anna');

      expect(puttingInside()).toHaveLength(0);
      await pick('Child of Reply to Lisa');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(puttingInside()[0]!.payload).toMatchObject({ leaves: [{ itemId: BART.id, panelId: 'p-anna' }] });
    });

    it.each([
      { key: 'no key', keys: {} },
      { key: 'Shift', keys: { shiftKey: true } },
      { key: 'Ctrl', keys: { ctrlKey: true } },
      { key: 'Option', keys: { altKey: true } },
    ])('asks Child of or Merge into with $key held, and sends nothing', async ({ keys }) => {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }, ...onFalcon(LISA.id)];
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dropOntoRow(BART.id, LISA.id, MIDDLE, 'p-anna', keys);

      expect(await entriesOfTheMenu()).toEqual(['Child of Reply to Lisa', 'Merge into Reply to Lisa']);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(held.send).not.toHaveBeenCalled();
    });

    it('puts an Inbox row inside another Inbox row with Child of, leaving nothing', async () => {
      held.items = [BART, LISA];
      await showList({ items: [BART, LISA] });

      await dropOntoRow(BART.id, LISA.id);
      await pick('Child of Reply to Lisa');

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(puttingInside()[0]!.payload).toMatchObject({ parentId: LISA.id, childIds: [BART.id], leaves: [] });
    });

    it('puts a whole selection inside in one change', async () => {
      held.items = [BART, LISA, MAGGIE];
      await showList({ items: [BART, LISA, MAGGIE] });
      updateSelection(inboxScope('ws-work'), () => ({ picked: new Set([BART.id, MAGGIE.id]), reachingFrom: null }));
      await act(async () => {});
      liftItem(BART.id, null, { ids: [BART.id, MAGGIE.id], scope: inboxScope('ws-work') });
      const row = rowOf(LISA.id);

      rest(row, BART.id, MIDDLE);
      drag('drop', row, BART.id, MIDDLE);
      await settle();

      // Asked once for the whole selection.
      expect(await theMenu()).toBeInTheDocument();
      expect(held.send).not.toHaveBeenCalled();
      await pick('Child of Reply to Lisa');

      expect(puttingInside()).toHaveLength(1);
      expect(puttingInside()[0]!.payload).toMatchObject({ parentId: LISA.id, childIds: [BART.id, MAGGIE.id] });
      endSelection(inboxScope('ws-work'));
    });

    it('says why when the change is refused', async () => {
      held.items = [BART, LISA];
      held.send = vi.fn(() => Promise.reject(new CommandRefused(409, 'this item changed while you were looking at it: try the move again')));
      await showList({ items: [BART, LISA] });

      await dropOntoRow(BART.id, LISA.id);
      await pick('Child of Reply to Lisa');

      expect(await screen.findByRole('alert')).toHaveTextContent('this item changed while you were looking at it');
    });

    /** A selection of `ids` picked in the Inbox, one of them lifted, and let go on `onto`'s middle. */
    async function dropSelectionOnRow(ids: readonly string[], onto: string) {
      updateSelection(inboxScope('ws-work'), () => ({ picked: new Set(ids), reachingFrom: null }));
      await act(async () => {});
      liftItem(ids[0]!, null, { ids: [...ids], scope: inboxScope('ws-work') });
      const row = rowOf(onto);
      rest(row, ids[0]!, MIDDLE);
      drag('drop', row, ids[0]!, MIDDLE);
      await settle();
    }

    /** What another tab does to the Workspace this tab holds. */
    const another = (change: (items: Item[]) => Item[]) =>
      act(async () => {
        theClient.setQueryData(['snapshot', 'ws-work'], (old: WorkspaceSnapshot) => ({ ...old, items: change(old.items) }));
      });

    describe('Merge into', () => {
      it('merges one row into the Item it was let go on, asking for no rewrite, with one Undo', async () => {
        held.items = [BART, LISA];
        const user = await showList({ items: [BART, LISA] });

        await dropOntoRow(BART.id, LISA.id);
        await pick('Merge into Reply to Lisa');

        expect(sentOf('merge_items')).toHaveLength(1);
        expect(sentOf('merge_items')[0]!.payload).toMatchObject({ itemId: LISA.id, into: LISA.id, originalIds: [LISA.id, BART.id] });
        expect(sentOf('merge_items')[0]!.payload).not.toHaveProperty('rewrite');
        expect(puttingInside()).toHaveLength(0);
        expect(await screen.findByText('Merged into “Reply to Lisa”')).toBeVisible();
        held.send.mockClear();

        await user.click(screen.getByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sentOf('unmerge_items')).toHaveLength(1));
        expect(sentOf('unmerge_items')[0]!.payload).toMatchObject({ itemId: LISA.id, originalIds: [BART.id] });
      });

      it('merges a selection of three in one change, says how many, and one Undo brings them all back', async () => {
        const [A, B, C] = [BART, MAGGIE, anItem('11111111-1111-7111-8111-000000000004', 'Reply to Homer')];
        held.items = [A, B, C, LISA];
        const user = await showList({ items: [A, B, C, LISA] });

        await dropSelectionOnRow([A.id, B.id, C.id], LISA.id);
        expect(await theMenu()).toBeInTheDocument();
        expect(held.send).not.toHaveBeenCalled();
        await pick('Merge into Reply to Lisa');

        expect(sentOf('merge_items')).toHaveLength(1);
        expect(sentOf('merge_items')[0]!.payload).toMatchObject({ into: LISA.id, originalIds: [LISA.id, A.id, B.id, C.id] });
        expect(await screen.findByText('3 notes merged into “Reply to Lisa”')).toBeVisible();
        held.send.mockClear();
        await user.click(screen.getByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(sentOf('unmerge_items')).toHaveLength(1));
        expect(sentOf('unmerge_items')[0]!.payload).toMatchObject({ originalIds: [A.id, B.id, C.id] });
        endSelection(inboxScope('ws-work'));
      });

      const many = (count: number) =>
        Array.from({ length: count }, (_, at) => anItem(`11111111-1111-7111-8111-${String(at + 100).padStart(12, '0')}`, `Row ${at}`));

      it('merges a selection of 49 in one change', async () => {
        const notes = many(49);
        held.items = [LISA, ...notes];
        await showList({ items: [LISA] });

        await dropSelectionOnRow(notes.map((note) => note.id), LISA.id);
        await pick('Merge into Reply to Lisa');

        expect(sentOf('merge_items')).toHaveLength(1);
        expect((sentOf('merge_items')[0]!.payload.originalIds as string[]).length).toBe(50);
        endSelection(inboxScope('ws-work'));
      });

      it('refuses a selection of 50 before sending, and the rows stay picked', async () => {
        const notes = many(50);
        held.items = [LISA, ...notes];
        await showList({ items: [LISA] });

        await dropSelectionOnRow(notes.map((note) => note.id), LISA.id);
        await pick('Merge into Reply to Lisa');

        expect(await screen.findByRole('alert')).toHaveTextContent("Can't merge more than 49 Items into one at once");
        expect(held.send).not.toHaveBeenCalled();
        expect(pickedNow(inboxScope('ws-work')).size).toBe(50);
        endSelection(inboxScope('ws-work'));
      });

      it('reads every Inbox again after the answer when a carried note is in no Workspace yet', async () => {
        const loose = { ...BART, workspaceDecided: false };
        held.items = [loose, LISA];
        await showList({ items: [LISA] });
        const reads = vi.spyOn(theClient, 'invalidateQueries');

        await dropOntoRow(loose.id, LISA.id);
        await pick('Merge into Reply to Lisa');

        await waitFor(() => expect(reads).toHaveBeenCalledWith({ queryKey: ['snapshot'] }));
      });

      it('sends once when an entry is pressed twice quickly', async () => {
        held.items = [BART, LISA];
        const user = await showList({ items: [BART, LISA] });
        await dropOntoRow(BART.id, LISA.id);

        await user.dblClick(within(await theMenu()).getByRole('menuitem', { name: 'Merge into Reply to Lisa' }));
        await settle();

        expect(sentOf('merge_items')).toHaveLength(1);
      });
    });

    describe('what the menu offers follows the rules Move to… has', () => {
      it('offers only Child of onto an Item from a source, which a merge refuses', async () => {
        const mail = { ...LISA, source: 'gmail' } as Item;
        held.items = [BART, mail];
        await showList({ items: [BART, mail] });

        await dropOntoRow(BART.id, mail.id);

        expect(await entriesOfTheMenu()).toEqual(['Child of Reply to Lisa']);
      });

      it('offers only Child of for a selection holding one Item from a source', async () => {
        const mail = { ...MAGGIE, source: 'gmail' } as Item;
        held.items = [BART, mail, LISA];
        await showList({ items: [LISA] });

        await dropSelectionOnRow([BART.id, mail.id], LISA.id);

        expect(await entriesOfTheMenu()).toEqual(['Child of Reply to Lisa']);
        endSelection(inboxScope('ws-work'));
      });

      it('offers only Merge into onto its own parent', async () => {
        held.items = [BART, LISA];
        held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
        held.filings = onFalcon(LISA.id);
        await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

        await dropOntoRow(BART.id, LISA.id, MIDDLE, 'p-falcon');

        expect(await entriesOfTheMenu()).toEqual(['Merge into Reply to Lisa']);
      });

      it('never arms a note waiting in every Inbox, which takes neither', async () => {
        const waiting = { ...LISA, workspaceDecided: false };
        held.items = [BART, waiting];
        await showList({ items: [BART, waiting] });
        await act(async () => {});
        liftItem(BART.id, null);

        rest(rowOf(waiting.id), BART.id, MIDDLE);

        expect(rowOf(waiting.id)).not.toHaveAttribute('data-receiving');
        landItem();
      });
    });

    describe('the menu is cancelled, or goes stale while it is open', () => {
      it('sends nothing on Escape, and the rows stay picked', async () => {
        held.items = [BART, MAGGIE, LISA];
        await showList({ items: [LISA] });
        await dropSelectionOnRow([BART.id, MAGGIE.id], LISA.id);
        await theMenu();

        await userEvent.keyboard('{Escape}');
        await act(async () => {});

        expect(screen.queryByRole('menu')).toBeNull();
        expect(held.send).not.toHaveBeenCalled();
        expect([...pickedNow(inboxScope('ws-work'))]).toEqual([BART.id, MAGGIE.id]);
        endSelection(inboxScope('ws-work'));
      });

      it('sends nothing on a press outside the menu, and the rows stay picked', async () => {
        held.items = [BART, MAGGIE, LISA];
        await showList({ items: [LISA] });
        await dropSelectionOnRow([BART.id, MAGGIE.id], LISA.id);
        const menu = await theMenu();

        fireEvent.pointerDown(menu.previousElementSibling!);
        await act(async () => {});

        expect(screen.queryByRole('menu')).toBeNull();
        expect(held.send).not.toHaveBeenCalled();
        expect([...pickedNow(inboxScope('ws-work'))]).toEqual([BART.id, MAGGIE.id]);
        endSelection(inboxScope('ws-work'));
      });

      it('closes, sending nothing, when the Item let go on is merged away in another tab', async () => {
        held.items = [BART, LISA];
        await showList({ items: [BART, LISA] });
        await dropOntoRow(BART.id, LISA.id);
        await theMenu();

        await another((items) => items.filter((item) => item.id !== LISA.id));

        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        expect(held.send).not.toHaveBeenCalled();
      });

      it('leaves out an Item finished in another tab, and closes where none is left', async () => {
        held.items = [BART, MAGGIE, LISA];
        await showList({ items: [LISA] });
        await dropSelectionOnRow([BART.id, MAGGIE.id], LISA.id);
        await theMenu();

        await another((items) => items.map((item) => (item.id === MAGGIE.id ? { ...item, completedAt: '2026-08-31T09:30:00.000Z' } : item)));
        await pick('Merge into Reply to Lisa');

        expect(sentOf('merge_items')[0]!.payload.originalIds).toEqual([LISA.id, BART.id]);
        endSelection(inboxScope('ws-work'));
      });

      it('closes where every Item carried is finished in another tab', async () => {
        held.items = [BART, LISA];
        await showList({ items: [BART, LISA] });
        await dropOntoRow(BART.id, LISA.id);
        await theMenu();

        await another((items) => items.map((item) => (item.id === BART.id ? { ...item, completedAt: '2026-08-31T09:30:00.000Z' } : item)));

        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        expect(held.send).not.toHaveBeenCalled();
      });
    });

    describe('Child of says the stage it clears under itself, and asks nothing more ("One flow per Item", issue 1993)', () => {
      const CHAPTER = anItem('11111111-1111-7111-8111-000000000030', 'Chapter 3');
      const OFFSITE = { ...anItem('11111111-1111-7111-8111-000000000041', 'Offsite'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
      const PLAN = { ...anItem('11111111-1111-7111-8111-000000000042', 'Plan'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
      beforeEach(() => {
        forgetStageQuestion();
        held.stageLists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] }];
        held.panels = [{ ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'quiz-list' } as Panel];
        held.filings = [OFFSITE, PLAN, CHAPTER].map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
        held.items = [OFFSITE, PLAN, CHAPTER];
      });
      afterEach(() => {
        held.stageLists = [];
      });

      it('names the stage in the menu, sends nothing until Child of, then asks no second question, and Undo sets the stage again', async () => {
        const user = await showList({ items: [OFFSITE, CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });

        await dropOntoRow(OFFSITE.id, CHAPTER.id, MIDDLE, 'p-falcon');

        expect(await screen.findByText('Putting Offsite inside Chapter 3 clears its stage Beslist.')).toBeVisible();
        expect(held.send).not.toHaveBeenCalled();
        await pick('Child of Chapter 3');
        expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
        expect(puttingInside()).toHaveLength(1);
        held.send.mockClear();

        await user.click(await screen.findByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sentOf('set_started')).toHaveLength(1));
        expect(sentOf('set_started')[0]!.payload).toMatchObject({ itemId: OFFSITE.id, started: true, stageId: 'beslist' });
      });

      it('says one line naming both for a selection where two Items have stages', async () => {
        await showList({ items: [CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon' });

        await dropSelectionOnRow([OFFSITE.id, PLAN.id], CHAPTER.id);

        expect(await screen.findByText('Putting Offsite and Plan inside Chapter 3 clears their stages (Beslist).')).toBeVisible();
        endSelection(inboxScope('ws-work'));
      });

      it('says no line for an Item with no stage', async () => {
        held.items = [BART, CHAPTER];
        await showList({ items: [BART, CHAPTER] });

        await dropOntoRow(BART.id, CHAPTER.id);

        await theMenu();
        expect(screen.queryByText(/clears/)).toBeNull();
      });
    });
  });
});

describe('Panels', () => {
  /**
   * "Drag to nest in Panels and the Inbox" (issue 1859): a child dragged out of its
   * parent and let go among a list's own rows leaves that parent. Where among them is
   * tests/unit/dropAt.test.ts's rule; what is asked here is which change each landing sends.
   */
  describe('a child dragged out of its parent leaves it, by where it is let go', () => {
    /** BART is a child of LISA, who is filed on Falcon. */
    function bartInsideLisa(lisaOn = 'p-falcon') {
      held.items = [BART, LISA];
      held.filings = [{ panelId: lisaOn, itemId: LISA.id, position: 0 }];
      held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
    }
    /** Picks BART up from LISA's unfolded rows, as the row does, and lets go on the list. */
    async function dragOut(keys: { shiftKey?: boolean; ctrlKey?: boolean } = {}) {
      await act(async () => {});
      liftItem(BART.id, null, null, LISA.id);
      await dropOnto(BART.id, 1, keys);
      // What a drag out does is decided in its own chunk, fetched on the drop.
      await act(async () => {
        await import('../../../src/draggingOut');
      });
    }
    const sent = (name: string) =>
      held.mutate.mock.calls.map(([args]) => args as { name: string; payload: Record<string, unknown> }).filter((args) => args.name === name);

    it('files it among its own Panel’s rows and takes it out of the parent, without asking', async () => {
      bartInsideLisa();
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut();

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(sent('move_item_to_panel')).toHaveLength(1);
      expect(sent('move_item_to_panel')[0]!.payload).toMatchObject({
        itemId: BART.id,
        panelId: 'p-falcon',
        order: [BART.id, LISA.id],
        fromPanelIds: ['p-falcon'],
        fromParentIds: [LISA.id],
      });
    });

    it('asks move or add among another Panel’s rows, and Move takes it out where Add leaves it inside', async () => {
      bartInsideLisa('p-anna');
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut();

      const question = await screen.findByRole('alertdialog');
      expect(question).toHaveTextContent('Move “Reply to Bart” to Falcon, or add it there as well?');
      expect(question).toHaveTextContent('Moving it takes it off Reply to Lisa; adding it leaves it there.');
      expect(held.mutate).not.toHaveBeenCalled();
      await user.click(within(question).getByRole('button', { name: 'Move it here' }));
      expect(sent('move_item_to_panel')[0]!.payload).toMatchObject({ itemId: BART.id, panelId: 'p-falcon', fromParentIds: [LISA.id] });
    });

    it('adds it there, leaving it inside the parent, when Add is answered', async () => {
      bartInsideLisa('p-anna');
      const user = await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut();
      await user.click(await screen.findByRole('button', { name: 'Add it here as well' }));

      expect(sent('add_item_to_panel')).toHaveLength(1);
      expect(sent('move_item_to_panel')).toHaveLength(0);
      expect(sent('add_item_to_panel')[0]!.payload).not.toHaveProperty('fromParentIds');
    });

    it.each([
      { key: 'Shift', keys: { shiftKey: true }, sends: 'move_item_to_panel', leavesParent: true },
      { key: 'Ctrl', keys: { ctrlKey: true }, sends: 'add_item_to_panel', leavesParent: false },
    ])('answers without asking when $key is held among another Panel’s rows', async ({ keys, sends, leavesParent }) => {
      bartInsideLisa('p-anna');
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut(keys);

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(sent(sends)).toHaveLength(1);
      expect('fromParentIds' in sent(sends)[0]!.payload).toBe(leavesParent);
    });

    it('still names the Panels it comes off, and leaves no parent, when its row has gone from the copy', async () => {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-falcon', itemId: LISA.id, position: 0 }];
      held.children = [];
      await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut();

      // A parent it may no longer be inside, or that is gone, would refuse the whole filing.
      expect(sent('move_item_to_panel')[0]!.payload).toMatchObject({ fromPanelIds: ['p-falcon'], fromParentIds: [] });
    });

    it('asks without naming a parent the copy does not hold', async () => {
      held.items = [BART];
      held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });

      await dragOut();

      expect(await screen.findByRole('alertdialog')).toHaveTextContent('Adding it leaves it on the panels it is on now.');
    });

    it('takes it out by the parent’s id when the copy no longer holds the parent, and says why a refusal', async () => {
      held.items = [BART];
      held.send = vi.fn(() => Promise.reject(new CommandRefused(404, 'that item is gone')));
      await showList({ items: [] });

      await dragOut();

      expect(await screen.findByRole('alert')).toHaveTextContent('that item is gone');
      expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'remove_child', payload: expect.objectContaining({ parentId: LISA.id }) }));
    });

    it('takes it out of that parent only among the Inbox’s rows', async () => {
      held.items = [BART, LISA];
      held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
      await showList({ items: [LISA] });

      await dragOut();

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(1));
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'remove_child', payload: expect.objectContaining({ parentId: LISA.id, childId: BART.id }) }),
      );
      expect(held.mutate).not.toHaveBeenCalled();
    });
  });

  describe('Undo of a drag out puts back both halves', () => {
    function bartInsideLisa() {
      held.items = [BART, LISA];
      held.filings = [{ panelId: 'p-falcon', itemId: LISA.id, position: 0 }];
      held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
    }

    it('puts it back inside the parent at its old place and off the Panel it was filed on', async () => {
      bartInsideLisa();
      const user = await showList({ items: [LISA], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await act(async () => {});
      liftItem(BART.id, null, null, LISA.id);
      await dropOnto(BART.id);

      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
      // Inside its parent first, then off the Panel it landed on, never through the Inbox.
      expect(held.send.mock.calls.map(([args]) => (args as { name: string }).name)).toEqual(['put_inside', 'remove_item_from_panel']);
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'put_inside',
          payload: expect.objectContaining({ parentId: LISA.id, childIds: [BART.id], order: [BART.id], leaves: [] }),
        }),
      );
      expect(held.send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'remove_item_from_panel', payload: expect.objectContaining({ itemId: BART.id, panelId: 'p-falcon' }) }),
      );
    });

    it('puts it back inside the parent when it was taken out to the Inbox', async () => {
      held.items = [BART, LISA];
      held.children = [{ parentId: LISA.id, childId: BART.id, position: 0 }];
      const user = await showList({ items: [LISA] });
      await act(async () => {});
      liftItem(BART.id, null, null, LISA.id);
      await dropOnto(BART.id);
      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(1));

      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
      expect(held.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'add_children', payload: expect.objectContaining({ parentId: LISA.id, childIds: [BART.id] }) }),
      );
    });
  });
});

describe('Ordering', () => {
  /**
   * "Drag to nest: drag children to reorder them" (issue 1858): a parent's unfolded
   * children take a drop between them. jsdom has no layout, so each row is given
   * a box and the pointer is aimed with `clientY`; the gap-to-order arithmetic is
   * tests/unit/nesting.test.ts's rule.
   */
  describe('a parent’s unfolded children take a drop between them', () => {
    const CHAPTER = { ...anItem('11111111-1111-7111-8111-000000000020', 'Chapter 3'), childrenCount: 2, childrenDone: 0 };
    const STORM = anItem('11111111-1111-7111-8111-000000000021', 'Storm scene');
    const FERRY = anItem('11111111-1111-7111-8111-000000000022', 'Ferry scene');
    /** Within a row's top quarter, which is the gap above it, and the gap below the last row. */
    const ABOVE_STORM = 103;
    const BELOW_FERRY = 177;

    // The drag's code is fetched as a list mounts, and what a drop comes to once let go, so the first drop waits on neither.
    beforeAll(async () => {
      await loadNestingDrag();
      await import('../../../src/components/RowDropOutcome');
      await import('../../../src/components/HeldRows');
    });

    beforeEach(() => {
      held.items = [CHAPTER, STORM, FERRY, BART];
      held.filings = [
        { panelId: 'p-falcon', itemId: CHAPTER.id, position: 0 },
        { panelId: 'p-falcon', itemId: BART.id, position: 1 },
      ];
      held.children = [
        { parentId: CHAPTER.id, childId: STORM.id, position: 0 },
        { parentId: CHAPTER.id, childId: FERRY.id, position: 1 },
      ];
    });

    async function unfolded(sorted = false) {
      const user = await showList({ items: [CHAPTER, BART], openDashboardId: TODAY.id, panelId: 'p-falcon', sorted });
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
      await screen.findByText('Storm scene');
    }

    /** A child's row, every child given the box it would have: 40 tall, the first from y = 100. */
    function childRow(item: Item): HTMLElement {
      const rowOf = (of: Item) => document.querySelector<HTMLElement>(`[data-child-rows] [data-item-row][data-item-id="${of.id}"]`)!;
      [STORM, FERRY].forEach((child, at) => {
        rowOf(child).getBoundingClientRect = () => ({ top: 100 + at * 40, height: 40, left: 0, width: 300 }) as DOMRect;
      });
      return rowOf(item);
    }
    const lineAmongChildren = () => document.querySelector('[data-child-rows] li[aria-hidden="true"].bg-accent');

    function drag(kind: 'dragOver' | 'drop', row: HTMLElement, itemId: string, clientY: number) {
      const event = createEvent[kind](row, {
        dataTransfer: {
          types: [ITEM_BEING_DRAGGED],
          getData: (type: string) => (type === ITEM_BEING_DRAGGED ? itemId : ''),
          setData: vi.fn(),
          dropEffect: '',
        },
      });
      Object.defineProperty(event, 'clientY', { value: clientY });
      Object.defineProperty(event, 'clientX', { value: 150 });
      return fireEvent(row, event);
    }

    const puttingInside = () =>
      held.send.mock.calls
        .map(([args]) => args as { name: string; payload: Record<string, unknown> })
        .filter((args) => args.name === 'put_inside');

    async function settle() {
      await act(async () => {
        await import('../../../src/components/RowDropOutcome');
        for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    it('shows where a dragged row would land, as a line between the two children under the pointer', async () => {
      await unfolded();
      liftItem(FERRY.id, null, null, CHAPTER.id);

      drag('dragOver', childRow(STORM), FERRY.id, ABOVE_STORM);

      expect(lineAmongChildren()).not.toBeNull();
      landItem();
    });

    it('outlines the parent’s list, Inside it, and no longer the Panel around it', async () => {
      await unfolded();
      liftItem(FERRY.id, null, null, CHAPTER.id);
      // The Panel's own rows first, then in among the children.
      drag('dragOver', document.querySelector<HTMLElement>('[data-item-row][data-item-id="' + BART.id + '"]')!, FERRY.id, 1);
      drag('dragOver', childRow(STORM), FERRY.id, ABOVE_STORM);

      expect(document.querySelectorAll('[data-filing-here]')).toHaveLength(1);
      expect(screen.getByText('Inside Chapter 3')).toBeInTheDocument();
      expect(screen.queryByText('File on Falcon')).toBeNull();
      landItem();
    });

    it('draws no line, and says no, to a child dragged among its own siblings on a sorted Panel', async () => {
      await unfolded(true);
      liftItem(FERRY.id, null, null, CHAPTER.id);

      const accepted = !drag('dragOver', childRow(STORM), FERRY.id, ABOVE_STORM);

      expect(accepted).toBe(false);
      expect(lineAmongChildren()).toBeNull();
      landItem();
    });

    it('sends the parent’s whole order, in one change, when a child is let go above its sibling', async () => {
      await unfolded();
      liftItem(FERRY.id, null, null, CHAPTER.id);
      const row = childRow(STORM);

      drag('dragOver', row, FERRY.id, ABOVE_STORM);
      drag('drop', row, FERRY.id, ABOVE_STORM);
      await settle();

      expect(puttingInside()).toHaveLength(1);
      expect(puttingInside()[0]!.payload).toMatchObject({ parentId: CHAPTER.id, childIds: [FERRY.id], order: [FERRY.id, STORM.id], leaves: [] });
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('sends nothing when a child is let go where it started', async () => {
      await unfolded();
      liftItem(STORM.id, null, null, CHAPTER.id);
      const row = childRow(STORM);

      drag('dragOver', row, STORM.id, ABOVE_STORM);
      drag('drop', row, STORM.id, ABOVE_STORM);
      await settle();

      expect(puttingInside()).toHaveLength(0);
    });

    it('lands a row from the Panel’s top level between the children, taking it off the Panel without asking', async () => {
      await unfolded();
      liftItem(BART.id, 'p-falcon');
      const row = childRow(FERRY);

      drag('dragOver', row, BART.id, ABOVE_STORM + 40);
      drag('drop', row, BART.id, ABOVE_STORM + 40);
      await settle();

      expect(puttingInside()[0]!.payload).toMatchObject({
        parentId: CHAPTER.id,
        childIds: [BART.id],
        order: [STORM.id, BART.id, FERRY.id],
        leaves: [{ itemId: BART.id, panelId: 'p-falcon' }],
      });
    });

    it('lands a row from elsewhere at the end on a sorted Panel, wherever it was let go, with no line', async () => {
      await unfolded(true);
      liftItem(BART.id, 'p-falcon');
      const row = childRow(STORM);

      const accepted = !drag('dragOver', row, BART.id, ABOVE_STORM);
      drag('drop', row, BART.id, ABOVE_STORM);
      await settle();

      expect(accepted).toBe(true);
      expect(lineAmongChildren()).toBeNull();
      expect(puttingInside()[0]!.payload).toMatchObject({ order: [STORM.id, FERRY.id, BART.id] });
    });

    it('says no to the parent let go among its own children', async () => {
      await unfolded();
      liftItem(CHAPTER.id, 'p-falcon');

      const accepted = !drag('dragOver', childRow(STORM), CHAPTER.id, BELOW_FERRY);

      expect(accepted).toBe(false);
      landItem();
    });
  });
});

describe('Panels', () => {
  describe('a Panel with categories shown is drawn under a heading per category, and only then', () => {
    const inCategory = (id: string, title: string, category: string | null): Item => ({ ...anItem(id, title), category });
    const WISKUNDE = inCategory('11111111-1111-7111-8111-0000000000a1', 'Breuken', 'Wiskunde');
    const NATUUR = inCategory('11111111-1111-7111-8111-0000000000a2', 'Hagel', 'Natuur');
    const NATUUR_AGAIN = inCategory('11111111-1111-7111-8111-0000000000a3', 'Regen', 'natuur');
    const NONE = inCategory('11111111-1111-7111-8111-0000000000a4', 'Gewoon', null);
    /** What each heading says, with its count, and the rows under it. */
    const headings = () =>
      [...document.querySelectorAll<HTMLElement>('[data-category-heading]')].map((heading) => [
        heading.textContent,
        [...heading.parentElement!.querySelectorAll<HTMLElement>('[data-item-row]')].map((row) => row.dataset.itemId),
      ]);

    it('heads each category with its count and its rows, the spelling of the first Item, and a grey No category last', async () => {
      await showList({ items: [NATUUR, NATUUR_AGAIN, WISKUNDE, NONE], panelId: 'p-falcon', openDashboardId: TODAY.id, sorted: true, categoryHeaded: true });

      expect(headings()).toEqual([
        ['Natuur2', [NATUUR.id, NATUUR_AGAIN.id]],
        ['Wiskunde1', [WISKUNDE.id]],
        ['No category1', [NONE.id]],
      ]);
      // A heading is a card-coloured line with a hairline under it; the grey No category is no longer ruled apart.
      expect(document.querySelector('[data-category-heading=""]')).toHaveClass('border-shade/8', 'bg-card');
      expect(document.querySelector('[data-category-heading="wiskunde"]')).toHaveClass('border-shade/8', 'bg-card');
    });

    it('opens Also show on… and Move to… for a row under a heading, as for any row, leaving out the Panel the row is on', async () => {
      held.filings = [NATUUR, WISKUNDE].map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      const user = await showList({ items: [NATUUR, WISKUNDE], panelId: 'p-falcon', openDashboardId: TODAY.id, sorted: true, categoryHeaded: true });

      await user.click(within(document.querySelector<HTMLElement>(`[data-item-id="${NATUUR.id}"]`)!).getByRole('button', { name: 'Item actions' }));
      await chooseFromSubmenu(user, 'Place', 'Also show on…');
      const also = await screen.findByRole('dialog');

      expect(also).toHaveTextContent('Also show “Hagel” on…');
      expect(offered(also)).toEqual(['Anna', 'To read']);
      await user.click(within(also).getByRole('button', { name: 'Cancel' }));

      await user.click(within(document.querySelector<HTMLElement>(`[data-item-id="${NATUUR.id}"]`)!).getByRole('button', { name: 'Item actions' }));
      const moving = await openPickerFromTheOpenMenu(user);
      expect(moving).toHaveTextContent('Move “Hagel”');
    });

    it('says nothing of a row’s own category under its heading', async () => {
      await showList({ items: [NATUUR], panelId: 'p-falcon', sorted: true, categoryHeaded: true });

      expect(screen.queryByTitle('Category: Natuur')).toBeNull();
    });

    it.each([
      { situation: 'categories are hidden', rows: [WISKUNDE, NATUUR] },
      { situation: 'categories are hidden and a row has none', rows: [WISKUNDE, NATUUR, NONE] },
    ])('draws no heading, and a label on each row, where $situation', async ({ rows }) => {
      await showList({ items: rows, panelId: 'p-falcon', sorted: true, categoryHeaded: false });

      expect(document.querySelector('[data-category-heading]')).toBeNull();
      expect(screen.getByTitle('Category: Natuur')).toBeVisible();
    });

    it('draws no heading where no row has a category', async () => {
      await showList({ items: [NONE, anItem('11111111-1111-7111-8111-0000000000a5', 'Ook gewoon')], panelId: 'p-falcon', sorted: true, categoryHeaded: true });

      expect(document.querySelector('[data-category-heading]')).toBeNull();
    });

    it('draws the same headings in the one list on a phone', async () => {
      onAScreen(A_PHONE);
      try {
        await showList({ items: [NATUUR, WISKUNDE, NONE], panelId: 'p-falcon', sorted: true, categoryHeaded: true });

        expect(headings().map(([heading]) => heading)).toEqual(['Natuur1', 'Wiskunde1', 'No category1']);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('draws every heading of thirty categories, in order, in one list that scrolls', async () => {
      const many = Array.from({ length: 30 }, (_, at) => inCategory(`11111111-1111-7111-8111-0000000001${String(at).padStart(2, '0')}`, `Item ${at}`, `Cat ${String(at).padStart(2, '0')}`));
      await showList({ items: many, panelId: 'p-falcon', sorted: true, categoryHeaded: true });

      expect(headings().map(([heading]) => heading)).toEqual(many.map((one) => `${one.category}1`));
    });
  });

  describe('with categories shown, a row is let go under a heading and takes its category, the sort deciding the place', () => {
    const inCategory = (id: string, title: string, category: string | null): Item => ({ ...anItem(id, title), category });
    const BREUKEN = inCategory('11111111-1111-7111-8111-0000000000b1', 'Breuken', 'Wiskunde');
    const HAGEL = inCategory('11111111-1111-7111-8111-0000000000b2', 'Hagel', 'Natuur');
    const MACHT = inCategory('11111111-1111-7111-8111-0000000000b3', 'Machten', 'Wiskunde');
    const LOS = inCategory('11111111-1111-7111-8111-0000000000b4', 'Gewoon', null);
    /** As the list draws them: Natuur, Wiskunde, No category. */
    const DRAWN = [HAGEL, BREUKEN, MACHT, LOS];

    beforeEach(landItem);

    /**
     * Lays the headings 30 tall and the rows 40 down the page, in the order they are drawn, which jsdom does not, and each
     * group from its heading to its last row: Natuur 0-70, Wiskunde 70-180, No category 180-250.
     */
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

    async function show(options: { categoryHeaded?: boolean } = {}) {
      held.items = DRAWN;
      held.filings = DRAWN.map((item, position) => ({ panelId: 'p-falcon', itemId: item.id, position }));
      await showList({
        items: DRAWN,
        panelId: 'p-falcon',
        openDashboardId: TODAY.id,
        sorted: true,
        categoryHeaded: options.categoryHeaded ?? true,
      });
      layOut();
    }

    /** A row let go at a height, which jsdom does not carry through a drop on its own; whether the pointer took the drop, which is whether it was made. */
    async function letGoAt(itemId: string, y: number, from: string | null = null) {
      await act(async () => {});
      liftItem(itemId, from);
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => itemId, setData: vi.fn(), dropEffect: '' };
      // The list's own box: the one holding the headings' list where there are headings, and the rows' where there are none.
      const box = document.querySelector('[data-category-group]')?.closest('ul')?.parentElement ?? theListBox();
      const over = createEvent.dragOver(box, { dataTransfer });
      Object.defineProperty(over, 'clientY', { value: y });
      const taken = !fireEvent(box, over);
      if (taken) {
        const drop = createEvent.drop(box, { dataTransfer });
        Object.defineProperty(drop, 'clientY', { value: y });
        fireEvent(box, drop);
      }
      return taken;
    }
    const categories = () => held.send.mock.calls.map(([args]) => args as { name: string; payload: { category?: string | null } }).filter((one) => one.name === 'set_item_category');
    const orders = () => held.mutate.mock.calls.map(([args]) => args as { name: string }).filter((one) => one.name === 'add_item_to_panel');

    it('gives a row let go under another heading that category, and sends no order', async () => {
      await show();

      expect(await letGoAt(BREUKEN.id, 40)).toBe(true);

      expect(categories().map((one) => one.payload.category)).toEqual(['Natuur']);
      expect(orders()).toEqual([]);
      expect(held.send.mock.calls.map(([args]) => (args as { name: string }).name)).toEqual(['set_item_category']);
    });

    it('clears the category of a row let go under No category', async () => {
      await show();

      await letGoAt(HAGEL.id, 220);

      expect(categories().map((one) => one.payload.category)).toEqual([null]);
    });

    it('gives a row with no category the category of the heading it is let go under', async () => {
      await show();

      await letGoAt(LOS.id, 150);

      expect(categories().map((one) => one.payload.category)).toEqual(['Wiskunde']);
    });

    it('says the move in the bar, and puts the category back with one Undo', async () => {
      await show();
      await letGoAt(BREUKEN.id, 40);
      expect(await screen.findByText('“Breuken” moved under Natuur')).toBeVisible();
      held.send.mockClear();

      await userEvent.setup().click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send.mock.calls.map(([args]) => (args as { name: string }).name)).toEqual(['set_item_category']);
      expect(categories().map((one) => one.payload.category)).toEqual(['Wiskunde']);
    });

    it.each([
      { situation: 'under its own heading', y: 150 },
      { situation: 'under its own heading, on the heading itself', y: 75 },
      { situation: 'above every heading', y: -10 },
      { situation: 'below the last row, in the room the list leaves', y: 300 },
    ])('says no to a row let go $situation: the pointer refuses it and nothing is sent', async ({ y }) => {
      await show();

      // Not prevented is the pointer saying no.
      expect(await letGoAt(BREUKEN.id, y)).toBe(false);

      expect(held.mutate).not.toHaveBeenCalled();
      expect(held.send).not.toHaveBeenCalled();
    });

    it('says no to a row dragged within a sorted Panel where categories are not shown, as before', async () => {
      await show({ categoryHeaded: false });

      expect(await letGoAt(BREUKEN.id, 40)).toBe(false);

      expect(held.mutate).not.toHaveBeenCalled();
      expect(held.send).not.toHaveBeenCalled();
    });

    it('says no to a selection of several let go under another heading, which is not dragged among headings', async () => {
      await show();
      const scope = dashboardScope(TODAY.id);
      const ids = [BREUKEN.id, MACHT.id];
      updateSelection(scope, () => ({ picked: new Set(ids), reachingFrom: null }));
      liftItem(BREUKEN.id, 'p-falcon', { ids, scope });
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => BREUKEN.id, setData: vi.fn(), dropEffect: '' };
      const box = document.querySelector('[data-category-group]')!.closest('ul')!.parentElement!;
      const over = createEvent.dragOver(box, { dataTransfer });
      Object.defineProperty(over, 'clientY', { value: 40 });

      expect(fireEvent(box, over)).toBe(true);

      expect(categories()).toEqual([]);
      endSelection(scope);
    });

    it('highlights the heading a row of this Panel is over, and none for a row lifted from another Panel, which is filed as any arriving row is', async () => {
      await show();
      await act(async () => {});
      const dataTransfer = { types: [ITEM_BEING_DRAGGED], getData: () => BREUKEN.id, setData: vi.fn(), dropEffect: '' };
      const box = document.querySelector('[data-category-group]')!.closest('ul')!.parentElement!;
      const hover = () => {
        const over = createEvent.dragOver(box, { dataTransfer });
        Object.defineProperty(over, 'clientY', { value: 40 });
        fireEvent(box, over);
      };
      const highlighted = () => [...document.querySelectorAll('[data-category-heading].bg-accent-tint')].map((heading) => heading.textContent);

      liftItem(BREUKEN.id, 'p-falcon');
      hover();
      expect(highlighted()).toEqual(['Natuur1']);

      liftItem(BREUKEN.id, 'p-other');
      hover();
      expect(highlighted()).toEqual([]);
    });

    it('says why the category was refused, naming it, and leaves the row where it is', async () => {
      held.send.mockImplementation((args?: unknown) =>
        (args as { name?: string } | undefined)?.name === 'set_item_category'
          ? Promise.reject(new CommandRefused(409, 'this Item changed while you were looking at it'))
          : Promise.resolve(),
      );
      await show();

      await letGoAt(BREUKEN.id, 40);

      expect(await screen.findByText(/“Breuken” did not become Natuur\. this Item changed while you were looking at it/)).toBeVisible();
    });

    it('says the row changed somewhere else where the server answers the category as stale', async () => {
      held.send.mockImplementation((() => Promise.resolve({ ok: true, applied: false })) as never);
      await show();

      await letGoAt(BREUKEN.id, 40);

      expect(await screen.findByText(/“Breuken” did not become Natuur\. That item changed somewhere else\./)).toBeVisible();
    });
  });

  describe('moving a selection takes stages off the Items that leave the last Panel of their list, asked once ("One flow per Item", issue 1993)', () => {
    const OFFSITE = { ...anItem('11111111-1111-7111-8111-000000000041', 'Offsite'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
    const PLAN = { ...anItem('11111111-1111-7111-8111-000000000042', 'Plan'), startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
    beforeEach(() => {
      forgetStageQuestion();
      held.stageLists = [{ id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] }];
      held.panels = [{ ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'quiz-list' } as Panel, aPanel('p-anna', TODAY.id, 'Anna')];
      held.filings = [OFFSITE, PLAN].map((item) => ({ panelId: 'p-falcon', itemId: item.id, position: 0 }));
      held.items = [OFFSITE, PLAN];
      held.send = vi.fn((_args?: unknown) => Promise.resolve());
    });
    afterEach(() => {
      held.stageLists = [];
    });

    it('names both Items, sends nothing on Cancel, and files both on Continue', async () => {
      const user = await showList({ items: [OFFSITE, PLAN], openDashboardId: TODAY.id });
      await tick(user, OFFSITE);
      await tick(user, PLAN);

      await fileWhatIsPicked(user, 'Anna');

      expect(await screen.findByText('Offsite and Plan leave their stages (Beslist).')).toBeVisible();
      expect(filingsSent()).toEqual([]);
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(filingsSent()).toEqual([]);

      await fileWhatIsPicked(user, 'Anna');
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(filingsSent().map((one) => one.itemId)).toEqual([OFFSITE.id, PLAN.id]));
    });

    it('asks nothing where the selection keeps its stages: moved to a Panel of the same list', async () => {
      held.panels = [...held.panels, { ...aPanel('p-twin', TODAY.id, 'Twin'), stageListId: 'quiz-list' } as Panel];
      const user = await showList({ items: [OFFSITE, PLAN], openDashboardId: TODAY.id });
      await tick(user, OFFSITE);
      await tick(user, PLAN);

      await fileWhatIsPicked(user, 'Twin');

      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      await waitFor(() => expect(filingsSent()).toHaveLength(2));
    });
  });
});

/**
 * "Show what a held Shift or Ctrl does as a row is dragged" (issue 2030). Which of the answers each situation comes to
 * is `whatLettingGoDoes`'s (tests/unit/dragKeys.test.ts); what is asked here is the wiring: that a list says it at the
 * pointer, follows the key while the row is held still, and takes it away with the drag.
 */
describe('Panels', () => {
  describe('the label at the pointer says what a held key makes letting go do, and goes with the drag', () => {
    const FALCON = aPanel('p-falcon', TODAY.id, 'Falcon');
    const ANNA = aPanel('p-anna', TODAY.id, 'Anna');
    const label = () => document.querySelector('[data-drag-key-label]');
    /** Long enough for a label to have been drawn, which the screen takes a turn to do, so a label that is absent is absent. */
    const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
    const carriedAs = (itemId: string) => ({ types: [ITEM_BEING_DRAGGED], getData: () => itemId, setData: vi.fn(), dropEffect: '' });
    /** A browser repeats `dragover` while the pointer is still, which is how a key pressed or released is read. jsdom carries no key or place through one. */
    function hold(on: HTMLElement, itemId: string, keys: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean }) {
      const event = createEvent.dragOver(on, { dataTransfer: carriedAs(itemId) });
      for (const [key, value] of Object.entries({ clientX: 30, clientY: 50, ...keys })) Object.defineProperty(event, key, { value });
      fireEvent(on, event);
    }

    beforeEach(() => {
      landItem();
      held.panels = [FALCON, ANNA];
      held.dashboards = [TODAY];
      held.items = [BART];
      // On Anna, where it is picked up, and so on a Panel when it is held over Falcon.
      held.filings = [{ panelId: 'p-anna', itemId: BART.id, position: 0 }];
    });
    afterEach(() => {
      landItem();
      held.stageLists = [];
    });

    it.each([
      { key: 'Shift', keys: { shiftKey: true }, says: '→ Move' },
      { key: 'Ctrl', keys: { ctrlKey: true }, says: '+ Add' },
      { key: 'Option', keys: { altKey: true }, says: '+ Add' },
    ])('over a Panel the row was not picked up from, $key says $says and no key says nothing', async ({ keys, says }) => {
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      liftItem(BART.id, 'p-anna');

      hold(theListBox(), BART.id, {});
      await settle();
      expect(label()).toBeNull();
      hold(theListBox(), BART.id, keys);

      await waitFor(() => expect(label()).toHaveTextContent(says));
      expect(label()).not.toHaveAttribute('data-refused');
    });

    it('follows the key pressed, swapped and released while the row is held still', async () => {
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      liftItem(BART.id, 'p-anna');

      hold(theListBox(), BART.id, { shiftKey: true });
      await waitFor(() => expect(label()).toHaveTextContent('→ Move'));
      hold(theListBox(), BART.id, { ctrlKey: true });
      await waitFor(() => expect(label()).toHaveTextContent('+ Add'));
      hold(theListBox(), BART.id, {});

      await waitFor(() => expect(label()).toBeNull());
    });

    it('goes when the pointer leaves for somewhere that takes no drop, and when the drag ends or is let go', async () => {
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      liftItem(BART.id, 'p-anna');
      const speaks = async () => {
        hold(theListBox(), BART.id, { ctrlKey: true });
        await waitFor(() => expect(label()).not.toBeNull());
      };

      await speaks();
      hold(document.body, BART.id, { ctrlKey: true });
      await waitFor(() => expect(label()).toBeNull());

      await speaks();
      fireEvent.dragEnd(document.body);
      await waitFor(() => expect(label()).toBeNull());

      await speaks();
      await dropOnto(BART.id, 1, { ctrlKey: true });
      await waitFor(() => expect(label()).toBeNull());
    });

    it("says Can't add, greyed out of what is offered, where the Item follows another stage list than the Panel", async () => {
      const staged = { ...BART, startedAt: '2026-11-20T09:00:00.000Z', stageId: 'beslist' } as Item;
      held.stageLists = [
        { id: 'quiz-list', stages: [{ id: 'beslist', name: 'Beslist', deleted: false }] },
        { id: 'tasks-list', stages: [{ id: 'doing', name: 'Doing', deleted: false }] },
      ];
      held.panels = [
        { ...FALCON, stageListId: 'quiz-list' } as Panel,
        { ...aPanel('p-tasks', TODAY.id, 'Tasks'), stageListId: 'tasks-list' } as Panel,
      ];
      held.items = [staged];
      held.filings = [{ panelId: 'p-falcon', itemId: staged.id, position: 0 }];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-tasks' });
      liftItem(staged.id, 'p-falcon');

      hold(theListBox(), staged.id, { ctrlKey: true });

      await waitFor(() => expect(label()).toHaveTextContent("Can't add"));
      expect(label()).toHaveAttribute('data-refused');
    });

    it.each([
      { situation: 'the Panel it was picked up from, with Shift', panel: 'p-anna', keys: { shiftKey: true } },
      { situation: 'the Panel it was picked up from, with Ctrl', panel: 'p-anna', keys: { ctrlKey: true } },
    ])('says nothing over $situation, where a key only reorders', async ({ panel, keys }) => {
      await showList({ items: [BART], openDashboardId: TODAY.id, panelId: panel });
      liftItem(BART.id, 'p-anna');

      hold(theListBox(), BART.id, keys);
      await settle();

      expect(label()).toBeNull();
    });

    it.each([
      { situation: 'Ctrl', keys: { ctrlKey: true } },
      { situation: 'Shift', keys: { shiftKey: true } },
    ])('says nothing over a Panel for a row from the Inbox, with $situation, which a key changes nothing for', async ({ keys }) => {
      held.filings = [];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      liftItem(BART.id, null);

      hold(theListBox(), BART.id, keys);
      await settle();

      expect(label()).toBeNull();
    });

    it.each([
      { situation: 'Shift', keys: { shiftKey: true }, says: '→ Move' },
      { situation: 'Ctrl', keys: { ctrlKey: true }, says: null },
    ])('over the Inbox, for a row from a Panel, $situation says $says', async ({ keys, says }) => {
      await showList({ items: [] });
      liftItem(BART.id, 'p-anna');

      hold(theListBox(), BART.id, keys);
      await settle();

      if (says === null) expect(label()).toBeNull();
      else expect(label()).toHaveTextContent(says);
    });

    it('says nothing over a Filter panel, which takes no drop, whatever key is held', async () => {
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon', gathered: true });
      liftItem(BART.id, 'p-anna');

      hold(theListBox(), BART.id, { shiftKey: true });
      await settle();
      hold(theListBox(), BART.id, { ctrlKey: true });
      await settle();

      expect(label()).toBeNull();
    });

    it('says + Add for a selection carried from another Panel, with Ctrl held', async () => {
      const second = anItem('11111111-1111-7111-8111-0000000000d2', 'Chase the quote');
      held.items = [BART, second];
      held.filings = [
        { panelId: 'p-anna', itemId: BART.id, position: 0 },
        { panelId: 'p-anna', itemId: second.id, position: 1 },
      ];
      await showList({ items: [], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      act(() => {
        updateSelection(dashboardScope(TODAY.id), () => ({ picked: new Set([BART.id, second.id]), reachingFrom: null }));
        liftItem(BART.id, 'p-anna', { ids: [BART.id, second.id], scope: dashboardScope(TODAY.id) });
      });

      hold(theListBox(), BART.id, { ctrlKey: true });

      await waitFor(() => expect(label()).toHaveTextContent('+ Add'));
      endSelection();
    });
  });
});

describe('Panels', () => {
  describe('Add a child item… is on every row of a Panel of items, and opens Capture for that row', () => {
    const CHAPTER: Item = { ...anItem('11111111-1111-7111-8111-000000000051', 'Chapter 3'), childrenCount: 2, childrenDone: 0 };
    const STORM = anItem('11111111-1111-7111-8111-000000000052', 'Storm scene');
    const FERRY = anItem('11111111-1111-7111-8111-000000000053', 'Ferry scene');
    const opened: CaptureOpening[] = [];
    const capture = (opening: CaptureOpening) => void opened.push(opening);

    beforeEach(() => {
      opened.length = 0;
      held.items = [CHAPTER, STORM, FERRY, BART];
      held.filings = [
        { panelId: 'p-falcon', itemId: CHAPTER.id, position: 0 },
        { panelId: 'p-falcon', itemId: BART.id, position: 1 },
      ];
      held.children = [
        { parentId: CHAPTER.id, childId: STORM.id, position: 0 },
        { parentId: CHAPTER.id, childId: FERRY.id, position: 1 },
      ];
    });

    const menuOf = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
      const row = screen.getByText(title).closest('[data-item-row]') as HTMLElement;
      await user.click(within(row).getByRole('button', { name: 'Item actions' }));
    };

    it.each([
      { situation: 'a row already holding children', title: 'Chapter 3', parent: CHAPTER },
      { situation: 'a row holding none', title: 'Reply to Bart', parent: BART },
    ])('$situation names itself as the parent, in its own Workspace and on its Dashboard', async ({ title, parent }) => {
      const user = await showList({ items: [CHAPTER, BART], openDashboardId: TODAY.id, panelId: 'p-falcon', capture });
      await menuOf(user, title);

      await chooseFromSubmenu(user, 'Children', 'Add a child item…');

      expect(opened).toEqual([{ workspaceId: 'ws-work', dashboardId: TODAY.id, parent: { id: parent.id, name: parent.title } }]);
    });

    it('a child row unfolded under its parent offers it too, one level deeper', async () => {
      const user = await showList({ items: [CHAPTER], openDashboardId: TODAY.id, panelId: 'p-falcon', capture });
      await user.click(await screen.findByRole('button', { name: 'Unfold Chapter 3' }));
      await menuOf(user, 'Storm scene');

      await chooseFromSubmenu(user, 'Children', 'Add a child item…');

      expect(opened).toEqual([{ workspaceId: 'ws-work', dashboardId: TODAY.id, parent: { id: STORM.id, name: 'Storm scene' } }]);
    });

    it('is not offered in the Inbox, nor on a Filter panel’s rows, nor where nothing can open Capture', async () => {
      const inbox = await showList({ items: [BART], capture });
      await menuOf(inbox, 'Reply to Bart');
      expect(screen.queryByRole('menuitem', { name: 'Add a child item…' })).toBeNull();
      cleanup();

      held.panels = [...held.panels, { ...aPanel('p-filter', TODAY.id, 'Overdue'), kind: 'filter' as const }];
      const filter = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-filter', gathered: true, capture });
      await menuOf(filter, 'Reply to Bart');
      expect(await submenuEntries(filter, 'Children')).not.toContain('Add a child item…');
      cleanup();

      const nowhere = await showList({ items: [BART], openDashboardId: TODAY.id, panelId: 'p-falcon' });
      await menuOf(nowhere, 'Reply to Bart');
      expect(await submenuEntries(nowhere, 'Children')).not.toContain('Add a child item…');
    });
  });

  describe('a named category heading shows a + that opens Capture for it, only on a Panel of items showing categories', () => {
    const inCategory = (id: string, title: string, category: string | null): Item => ({ ...anItem(id, title), category });
    const NATUUR = inCategory('11111111-1111-7111-8111-0000000000c1', 'Hagel', 'Natuur');
    const NONE = inCategory('11111111-1111-7111-8111-0000000000c2', 'Gewoon', null);
    const opened: CaptureOpening[] = [];
    const capture = (opening: CaptureOpening) => void opened.push(opening);
    const headed = { items: [NATUUR, NONE], panelId: 'p-falcon', openDashboardId: TODAY.id, sorted: true, categoryHeaded: true, capture };
    const plusOn = (key: string) => within(document.querySelector<HTMLElement>(`[data-category-heading="${key}"]`)!).queryByRole('button', { name: /^Add an item under/ });
    afterEach(() => vi.unstubAllGlobals());

    beforeEach(() => {
      opened.length = 0;
    });

    it('draws a + on NATUUR, reachable from the keyboard, and none on No category', async () => {
      await showList(headed);

      expect(plusOn('natuur')).toHaveAccessibleName('Add an item under Natuur');
      expect(plusOn('')).toBeNull();
    });

    it('pressed, opens Capture on the Panel with the category', async () => {
      const user = await showList(headed);

      await user.click(plusOn('natuur')!);

      expect(opened).toEqual([{ panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work', dashboardId: TODAY.id, category: 'Natuur' }]);
    });

    it('draws none under a finger, which has no hover to show it', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('coarse'), addEventListener: () => {}, removeEventListener: () => {} }));

      await showList(headed);

      expect(plusOn('natuur')).toBeNull();
    });

    it('draws none where nothing can open Capture, or where the Panel shows no categories', async () => {
      await showList({ ...headed, capture: undefined });
      expect(plusOn('natuur')).toBeNull();
      cleanup();

      await showList({ ...headed, categoryHeaded: false });
      expect(document.querySelector('[data-category-heading]')).toBeNull();
    });
  });
});

describe('Reading digest', () => {
  describe('a story looks like one wherever it is', () => {
    const RUST = { ...anItem('22222222-2222-7222-8222-000000000001', 'Rust async, one year on'), category: 'Rust', createdAt: '2026-08-31T08:00:00.000Z' };
    const AGENTS = { ...anItem('22222222-2222-7222-8222-000000000002', 'Agents that test themselves'), createdAt: '2026-08-31T09:00:00.000Z' };
    const mail = (name: string, id: string) => ({ name, subject: 'Issue', receivedAt: '2026-08-31T07:00:00.000Z', link: null, connectorId: 'gmail', sourceRef: id });
    const rustStory: DigestStory = { itemId: RUST.id, rating: null, link: null, mails: [mail('Data Notes', 'a'), mail('Weekly', 'b'), mail('Data Notes', 'c')] };
    const agentsStory: DigestStory = { itemId: AGENTS.id, rating: 'up', link: null, mails: [mail('Weekly', 'd')] };

    beforeEach(() => {
      // The day a row names is counted from now, which is fixed here so the year is left out.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-02T09:00:00.000Z'));
      held.stories = [rustStory, agentsStory];
      held.digestPanelId = 'p-falcon';
      held.items = [RUST, AGENTS];
      held.filings = [
        { panelId: 'p-falcon', itemId: RUST.id, position: 0 },
        { panelId: 'p-falcon', itemId: AGENTS.id, position: 1 },
      ];
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const rowOf = (item: Item) => document.querySelector<HTMLElement>(`[data-item-row][data-item-id="${item.id}"]`)!;
    const lineOf = (item: Item) => rowOf(item).querySelector('[data-story-line]')?.textContent;
    const show = (more: Parameters<typeof showList>[0] = {}) => showList({ items: [RUST, AGENTS], openDashboardId: TODAY.id, panelId: 'p-falcon', ...more });

    it('names the newsletters, once each, and the day it came in, when the Panel is not grouped', async () => {
      await show();

      expect(lineOf(RUST)).toBe('Data Notes, Weekly · Monday 31 August');
      expect(lineOf(AGENTS)).toBe('Weekly · Monday 31 August');
    });

    it('names the category instead of the day where the Panel is grouped by date, and none for an Item with none', async () => {
      await show({ dateHeaded: true });

      expect(lineOf(RUST)).toBe('Data Notes, Weekly · Rust');
      expect(lineOf(AGENTS)).toBe('Weekly');
      expect(rowOf(RUST).querySelector('[title="Category: Rust"]')).toBeNull();
    });

    it('names the day again where the Panel is grouped by category, whose heading already says the category', async () => {
      await show({ categoryHeaded: true, sorted: true });

      expect(lineOf(RUST)).toBe('Data Notes, Weekly · Monday 31 August');
    });

    it('draws ✓ then thumb down on every row, no thumb up and no ✓ of a hover, on a desk and on a phone', async () => {
      for (const width of [A_DESK, A_PHONE]) {
        onAScreen(width);
        await show();

        for (const item of [RUST, AGENTS]) {
          expect([...rowOf(item).querySelectorAll('[data-story-buttons] button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Read', 'Not for me']);
          expect(within(rowOf(item)).queryByRole('button', { name: 'Mark done' })).toBeNull();
          expect(within(rowOf(item)).getByRole('button', { name: 'Not for me' })).toHaveAttribute('aria-pressed', 'false');
        }
        cleanup();
      }
    });

    it('draws no ✓ on a finished story, and keeps its thumb down', async () => {
      await show({ items: [{ ...RUST, completedAt: '2026-09-02T08:00:00.000Z' }] });

      expect(within(rowOf(RUST)).queryByRole('button', { name: 'Read' })).toBeNull();
      expect(within(rowOf(RUST)).getByRole('button', { name: 'Not for me' })).toBeInTheDocument();
    });

    it('does nothing on ✓ or thumb down while several rows are picked', async () => {
      await show();

      act(() => updateSelection(dashboardScope(TODAY.id), () => ({ picked: new Set([RUST.id, AGENTS.id]), reachingFrom: null })));

      for (const name of ['Read', 'Not for me']) expect(within(rowOf(AGENTS)).getByRole('button', { name })).toBeDisabled();
      act(() => endSelection(dashboardScope(TODAY.id)));
    });

    it('draws no thumb and no newsletter line on a row of another Panel, nor on an Item that is no story', async () => {
      held.filings = [{ panelId: 'p-anna', itemId: RUST.id, position: 0 }];
      await showList({ items: [RUST, BART], openDashboardId: TODAY.id, panelId: 'p-anna' });

      expect(document.querySelector('[data-story-buttons]')).toBeNull();
      expect(document.querySelector('[data-story-line]')).toBeNull();
      // The ✓ of a hover as on any row.
      expect(within(rowOf(RUST)).getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    });

    it('leaves the rows behind with no thumbs once the digest files its stories on another Panel', async () => {
      held.digestPanelId = 'p-anna';

      await show();

      expect(document.querySelector('[data-story-buttons]')).toBeNull();
      expect(lineOf(RUST)).toBeUndefined();
    });

    it('marks a story done on ✓, asking for no ending where the Panel has several, and Undo names its Claude run and stage', async () => {
      held.stageLists = [{ id: 'list-1', stages: [], endings: [{ id: 'e1', name: 'Rejected', deleted: false }, { id: 'e2', name: 'Withdrew', deleted: false }] } as never];
      held.panels = [{ ...aPanel('p-falcon', TODAY.id, 'Falcon'), stageListId: 'list-1' }];
      held.agentRuns = [{ id: '33333333-3333-7333-8333-000000000001', itemId: RUST.id } as (typeof held.agentRuns)[number]];
      const staged = { ...RUST, stageId: '44444444-4444-7444-8444-000000000001' };
      const user = await show({ items: [staged, AGENTS] });

      await user.click(within(rowOf(RUST)).getByRole('button', { name: 'Read' }));
      expect(await screen.findByRole('status')).toHaveTextContent('“Rust async, one year on” marked done');
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'set_done', payload: expect.objectContaining({ itemId: RUST.id, done: true }) }));
      expect(held.send.mock.calls[0]![0]).not.toHaveProperty('payload.endingId');
      expect(held.send).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'set_done', payload: expect.objectContaining({ done: false, stageId: staged.stageId, reopensRunId: '33333333-3333-7333-8333-000000000001' }) }));
    });

    it('dismisses with a down, and offers Undo, which sends the thumb there was, brings the Item back and has its Claude run back', async () => {
      held.agentRuns = [{ id: '33333333-3333-7333-8333-000000000001', itemId: AGENTS.id } as (typeof held.agentRuns)[number]];
      const user = await show();

      await user.click(within(rowOf(AGENTS)).getByRole('button', { name: 'Not for me' }));
      expect(await screen.findByRole('status')).toHaveTextContent('“Agents that test themselves” dismissed');
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'rate_story', payload: expect.objectContaining({ itemId: AGENTS.id, rating: 'down' }) }));
      expect(held.send).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'rate_story', payload: expect.objectContaining({ itemId: AGENTS.id, rating: 'up', bringsBack: true, reopensRunId: '33333333-3333-7333-8333-000000000001' }) }));
    });

    it('names no run in the Undo of a down on an Item with none', async () => {
      const user = await show();

      await user.click(within(rowOf(AGENTS)).getByRole('button', { name: 'Not for me' }));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(held.send).toHaveBeenNthCalledWith(2, expect.objectContaining({ payload: expect.not.objectContaining({ reopensRunId: expect.anything() }) }));
    });

    it.each([
      { situation: 'a ✓', button: 'Read', says: 'was not marked done' },
      { situation: 'a down', button: 'Not for me', says: 'was not dismissed' },
    ])('says so when $situation is refused', async ({ button, says }) => {
      held.send = vi.fn(() => Promise.reject(new Error('Offline')));
      const user = await show();

      await user.click(within(rowOf(RUST)).getByRole('button', { name: button }));

      expect(await screen.findByText(`“Rust async, one year on” ${says}. That did not reach the server. Try again.`)).toBeInTheDocument();
    });
  });
});