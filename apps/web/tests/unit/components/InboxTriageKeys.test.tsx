import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, type QueryClient as Client } from '@tanstack/react-query';
import type { Dashboard, Filing, Item, Panel, WorkspaceSnapshot } from '@cockpit/shared';
import { InboxPanel } from '../../../src/components/InboxPanel';
import { DropMenu } from '../../../src/components/DropMenu';
import { OpensItemForms } from '../../../src/itemForm';
import { CommandRefused } from '../../../src/api/client';
import { UndoWhatJustHappened } from '../../../src/undo';

/**
 * F1: the keys that act on the focused Inbox row ("Act on the focused Inbox row
 * with one key, and move on", issue 1111) and the command each one sends. What
 * the commands do to the Item is the filing, Done and dismissal suites'; here
 * a change that lands is played into the snapshot, so a row leaves the Inbox the
 * way it does once the server has answered.
 */
type Sent = { name: string; payload: Record<string, unknown> };
const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  dashboards: [] as Dashboard[],
  panels: [] as Panel[],
  sent: [] as unknown[],
  client: null as Client | null,
  apply: (_command: unknown): void => {},
  navigate: vi.fn((_args?: unknown) => Promise.resolve()),
}));

vi.mock('@tanstack/react-router', async () => ({
  ...(await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')),
  useNavigate: () => held.navigate,
  useSearch: () => ({}),
}));

vi.mock('../../../src/api/queries', async () => ({
  refusalFrom: (await vi.importActual<typeof import('../../../src/api/queries')>('../../../src/api/queries')).refusalFrom,
  // The empty Inbox's offer to connect mail reads who is signed in (issue 2205).
  meQuery: { queryKey: ['me'], queryFn: () => Promise.resolve({ user: { id: 'u-1' } }) },
  useCommand: () => ({
    mutate: (command: unknown, options?: { onSuccess?: () => void }) => {
      held.sent.push(command);
      held.apply(command);
      options?.onSuccess?.();
    },
    // Done and Dismiss are sent this way, the offer to undo being made at the click.
    mutateAsync: (command: unknown) => {
      held.sent.push(command);
      held.apply(command);
      return Promise.resolve({ ok: true, applied: true });
    },
    reset: () => {},
    isPending: false,
    error: null,
  }),
  // Async, like the real one: a refusal is a rejected answer, never a throw.
  useSendCommand: () => async (command: unknown) => {
    held.sent.push(command);
    held.apply(command);
    return Promise.resolve();
  },
  useStartAgent: () => ({ mutateAsync: () => Promise.resolve() }),
  workspacesQuery: { queryKey: ['workspaces'], queryFn: () => Promise.resolve({ workspaces: [] }) },
  useLatestSnapshot: () => () => Promise.resolve({ filings: [] }),
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: (): Promise<WorkspaceSnapshot> => Promise.resolve(snapshot()),
  }),
}));

function snapshot(): WorkspaceSnapshot {
  return {
    workspace: { id: 'ws-work', tenantId: 'tenant', name: 'Work', color: '#6f62b5', bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' },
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
    duplicates: [],
    filings: held.filings,
    agentRuns: [],
    generatedAt: '2026-08-31T09:00:00.000Z',
  } as WorkspaceSnapshot;
}

/** What the server's answer does to the snapshot, played in as the re-read would find it. */
const gone = new Map<string, Item>();
function play(command: unknown) {
  const { name, payload } = command as Sent;
  const id = payload.itemId as string;
  if ((name === 'set_done' && payload.done) || (name === 'set_dismissed' && payload.dismissed)) {
    gone.set(id, held.items.find((item) => item.id === id)!);
    held.items = held.items.filter((item) => item.id !== id);
  } else if (name === 'set_done' || name === 'set_dismissed') {
    held.items = [...held.items, gone.get(id)!];
  } else if (name === 'move_item_to_panel') {
    held.filings = held.filings.filter((filing) => filing.itemId !== id);
    if (payload.panelId) held.filings = [...held.filings, { panelId: payload.panelId as string, itemId: id, position: 0 }];
  }
  held.client?.setQueryData(['snapshot', 'ws-work'], snapshot());
}

let nextItem = 0;
function anItem(title: string, proposedPanelId: string | null = null): Item {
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
    filingSuggestions: proposedPanelId ? [{ kind: 'panel', panelId: proposedPanelId, category: null, reason: 'It reads like Falcon work', sureness: 'sure' }] : null,
    seriesId: null,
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
const FALCON: Panel = { id: 'p-falcon', tenantId: 'tenant', dashboardId: TODAY.id, name: 'Falcon', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null };

const HARBOR: Panel = { ...FALCON, id: 'p-harbor', name: 'Harbor' };

const rowOfTitle = (title: string) => screen.getByText(title).closest<HTMLElement>('[data-item-row]')!;
const idOf = (title: string) => rowOfTitle(title).getAttribute('data-item-id')!;
const sent = () => held.sent as Sent[];

async function showInbox(items: Item[]) {
  held.items = items;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  held.client = client;
  render(
    <QueryClientProvider client={client}>
      <OpensItemForms>
        <UndoWhatJustHappened>
          <InboxPanel workspaceId="ws-work" />
        </UndoWhatJustHappened>
      </OpensItemForms>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return userEvent.setup();
}

// Fetched on the first key in the app; here beforehand, so a key is read within the press rather than whenever the load finishes.
beforeAll(() => import('../../../src/inboxTriage'));

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('pointer'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  held.filings = [];
  held.dashboards = [TODAY];
  held.panels = [FALCON, HARBOR];
  held.sent = [];
  held.apply = play;
  gone.clear();
  held.navigate = vi.fn((_args?: unknown) => Promise.resolve());
});
afterEach(() => vi.unstubAllGlobals());

describe('Triage', () => {
  describe('one key acts on the focused Inbox row, and the focus moves on to the next', () => {
    it.each([
      { situation: 'Enter on a row with a proposal files it there', key: '{Enter}', name: 'move_item_to_panel', panel: FALCON.id },
      { situation: 'D marks it Done', key: 'd', name: 'set_done' },
      { situation: 'X dismisses it', key: 'x', name: 'set_dismissed' },
    ])('$situation, and the next row is focused', async ({ key, name, panel }) => {
      const user = await showInbox([anItem('First'), anItem('Second', FALCON.id), anItem('Third')]);
      act(() => rowOfTitle('Second').focus());
      const second = idOf('Second');

      await user.keyboard(key);

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ name, payload: { itemId: second, ...(panel ? { panelId: panel, how: 'suggestion' } : {}) } });
      await waitFor(() => expect(screen.queryByText('Second')).toBeNull());
      await waitFor(() => expect(rowOfTitle('Third')).toHaveFocus());
    });

    it('files nothing on Enter while the drop menu is open over the Inbox, and picks the focused entry instead', async () => {
      const user = await showInbox([anItem('First'), anItem('Second', FALCON.id), anItem('Third')]);
      act(() => rowOfTitle('Second').focus());
      const onAnswer = vi.fn();
      render(<DropMenu at={{ x: 10, y: 10 }} name="First" answers={['inside', 'merge']} onAnswer={onAnswer} />);

      // Pressed on the row, as when the focus is still there: the menu's key, not the Inbox's.
      act(() => {
        fireEvent.keyDown(rowOfTitle('Second'), { key: 'Enter' });
      });
      await user.keyboard('{Enter}');

      expect(onAnswer).toHaveBeenCalledWith('inside');
      expect(sent()).toEqual([]);
    });

    it('focuses the new last row when the last one was acted on', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('Second').focus());

      await user.keyboard('d');

      await waitFor(() => expect(rowOfTitle('First')).toHaveFocus());
    });

    it('has the docked form follow to the row it moves on to', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('First').focus());

      await user.keyboard('d');

      await waitFor(() => expect(rowOfTitle('Second')).toHaveFocus());
      const { search, replace } = held.navigate.mock.calls.at(-1)![0] as { search: (was: object) => object; replace: boolean };
      expect(replace).toBe(true);
      expect(search({})).toEqual({ item: idOf('Second') });
    });
    it('says there is no proposal, files nothing, and keeps the focus where Enter on a row with none is pressed', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('First').focus());

      await user.keyboard('{Enter}');

      expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was suggested');
      expect(sent()).toHaveLength(0);
      expect(rowOfTitle('First')).toHaveFocus();
    });

    it('files on the Panel chosen after M, then focuses the next row', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('First').focus());

      const first = idOf('First');
      await user.keyboard('m');
      const picker = await screen.findByRole('dialog');
      expect(sent()).toHaveLength(0);
      await user.click(within(picker).getByRole('button', { name: 'Falcon' }));

      // Picked by hand in Move to…, never a suggestion taken.
      expect(sent()[0]).toMatchObject({ name: 'move_item_to_panel', payload: { itemId: first, panelId: FALCON.id, how: 'chosen' } });
      await waitFor(() => expect(rowOfTitle('Second')).toHaveFocus());
    });

    it('files nothing and keeps the focus on the row when the picker opened by M is closed with Escape', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('First').focus());

      await user.keyboard('m');
      await screen.findByRole('dialog');
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(sent()).toHaveLength(0);
      expect(rowOfTitle('First')).toHaveFocus();
    });

    it('adds no keys on a phone, where Enter still opens the Item', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
      const user = await showInbox([anItem('First', FALCON.id)]);
      act(() => rowOfTitle('First').focus());

      await user.keyboard('d');
      await user.keyboard('{Enter}');

      expect(sent()).toHaveLength(0);
      expect(held.navigate).toHaveBeenCalled();
    });
  });

  describe('Z puts the last change back from the keyboard', () => {
    it('brings the Item back into the Inbox and focuses it', async () => {
      const user = await showInbox([anItem('First'), anItem('Second', FALCON.id), anItem('Third')]);
      act(() => rowOfTitle('Second').focus());
      await user.keyboard('{Enter}');
      await waitFor(() => expect(rowOfTitle('Third')).toHaveFocus());

      await user.keyboard('z');

      await waitFor(() => expect(rowOfTitle('Second')).toHaveFocus());
      expect(sent()[1]).toMatchObject({ name: 'move_item_to_panel', payload: { itemId: idOf('Second'), panelId: null } });
    });

    it('does nothing with nothing to undo', async () => {
      const user = await showInbox([anItem('First')]);
      act(() => rowOfTitle('First').focus());

      await user.keyboard('z');

      expect(sent()).toHaveLength(0);
      expect(rowOfTitle('First')).toHaveFocus();
    });
  });

  describe('O opens the Item in the Inbox, and Enter no longer does', () => {
    it('O opens the form of the focused row', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('Second').focus());

      await user.keyboard('o');

      expect(held.navigate).toHaveBeenCalledOnce();
      const { search } = held.navigate.mock.calls[0]![0] as { search: (was: object) => object };
      expect(search({})).toEqual({ item: idOf('Second') });
    });
  });

  describe('Ctrl+Enter is not a triage key', () => {
    it('still opens the focused Inbox row and files nothing', async () => {
      const user = await showInbox([anItem('First'), anItem('Second')]);
      act(() => rowOfTitle('Second').focus());

      await user.keyboard('{Control>}{Enter}{/Control}');

      await waitFor(() => expect(held.navigate).toHaveBeenCalledOnce());
      expect(held.sent).toEqual([]);
    });
  });

  describe('the keys are shown where their actions live', () => {
    it('names M, D, X and O in the row menu', async () => {
      const user = await showInbox([anItem('First')]);

      await user.click(screen.getByRole('button', { name: 'Item actions' }));

      const menu = await screen.findByRole('menu');
      for (const [entry, key] of [['Open', 'O'], ['File…', 'M'], ['Dismiss', 'X']] as const) {
        expect(within(menu).getByRole('menuitem', { name: entry })).toHaveAttribute('data-key', key);
      }
      await user.click(within(menu).getByRole('menuitem', { name: /Status/ }));
      expect(await screen.findByRole('menuitemradio', { name: 'Done' })).toHaveAttribute('data-key', 'D');
    });

    it("names Enter in the proposal chip's hover", async () => {
      await showInbox([anItem('First', FALCON.id)]);

      expect(screen.getByRole('button', { name: /Falcon/ })).toHaveAttribute('title', expect.stringContaining('Enter'));
    });
  });
});

describe('Selection', () => {
  const selectedCount = () => screen.queryByText(/^\d+ selected$/)?.textContent ?? null;

  const picked = (title: string) => rowOfTitle(title).classList.contains('row-picked');

  describe('in the Inbox the picked row and the focused row are one', () => {
    it('moves the pick alone with J and K from a row picked by a click', async () => {
      const user = await showInbox([anItem('A'), anItem('B'), anItem('C')]);
      await user.click(screen.getByText('B'));
      expect(picked('B')).toBe(true);

      await user.keyboard('j');
      expect([picked('A'), picked('B'), picked('C')]).toEqual([false, false, true]);
      expect(rowOfTitle('C')).toHaveFocus();

      await user.keyboard('k');
      await user.keyboard('k');
      expect([picked('A'), picked('B'), picked('C')]).toEqual([true, false, false]);
      expect(selectedCount()).toBeNull();
    });

    it('shows the bar when Shift+J extends a clicked row, and goes back to one with J', async () => {
      const user = await showInbox([anItem('A'), anItem('B'), anItem('C')]);
      await user.click(screen.getByText('A'));

      await user.keyboard('{Shift>}J{/Shift}');
      expect(selectedCount()).toBe('2 selected');

      await user.keyboard('j');
      expect(selectedCount()).toBeNull();
      expect([picked('A'), picked('B'), picked('C')]).toEqual([false, false, true]);
    });

    it.each([
      { situation: 'D marks it Done', key: 'd', name: 'set_done' },
      { situation: 'X dismisses it', key: 'x', name: 'set_dismissed' },
      { situation: 'Enter files it on its proposal', key: '{Enter}', name: 'move_item_to_panel' },
    ])('acts on the one row picked: $situation', async ({ key, name }) => {
      const user = await showInbox([anItem('First'), anItem('Second', FALCON.id), anItem('Third')]);
      await user.click(screen.getByText('Second'));
      const second = idOf('Second');

      await user.keyboard(key);

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ name, payload: { itemId: second } });
    });

    it('steps the single-row keys aside for two picked rows, and files the selection on Enter', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id), anItem('C')]);
      await user.click(screen.getByText('A'));
      await user.keyboard('{Shift>}J{/Shift}');

      await user.keyboard('d');

      expect(sent().filter((command) => command.name === 'set_done')).toHaveLength(0);
    });

    it('leaves X dismissing nothing while two rows are picked, so the bar’s Dismiss is the only way to dismiss a selection', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id), anItem('C')]);
      await user.click(screen.getByText('A'));
      await user.keyboard('{Shift>}J{/Shift}');

      await user.keyboard('x');

      expect(sent().filter((command) => command.name === 'set_dismissed')).toHaveLength(0);
      expect(screen.getByRole('button', { name: 'Dismiss' })).toBeEnabled();
    });
  });

  describe('Shift with J and K extends the selection from the focused row', () => {
    it('grows by a row with each Shift+J, shrinks with Shift+K, and goes back to the one row with a plain J', async () => {
      const user = await showInbox([anItem('A'), anItem('B'), anItem('C'), anItem('D')]);
      act(() => rowOfTitle('A').focus());

      await user.keyboard('{Shift>}J{/Shift}');
      await user.keyboard('{Shift>}J{/Shift}');
      expect(selectedCount()).toBe('3 selected');
      expect(rowOfTitle('C')).toHaveFocus();

      await user.keyboard('{Shift>}K{/Shift}');
      expect(selectedCount()).toBe('2 selected');
      expect(rowOfTitle('B')).toHaveFocus();

      await user.keyboard('j');
      expect(selectedCount()).toBeNull();
      expect(rowOfTitle('C')).toHaveFocus();
      expect(rowOfTitle('C')).toHaveClass('row-picked');
      expect(rowOfTitle('B')).not.toHaveClass('row-picked');
    });

    it('extends with Shift+ArrowDown the same way', async () => {
      const user = await showInbox([anItem('A'), anItem('B')]);
      act(() => rowOfTitle('A').focus());

      await user.keyboard('{Shift>}{ArrowDown}{/Shift}');

      expect(selectedCount()).toBe('2 selected');
    });
  });

  describe('Enter files each selected Item on its own proposed Panel', () => {
    const select = async (user: Awaited<ReturnType<typeof showInbox>>, from: string, rows: number) => {
      act(() => rowOfTitle(from).focus());
      for (let at = 1; at < rows; at++) await user.keyboard('{Shift>}J{/Shift}');
    };
    const moves = () => sent().filter((command) => command.name === 'move_item_to_panel');

    it('files the selection, not the focused row alone, when Enter comes before the selection has been extended', async () => {
      await showInbox([anItem('A', FALCON.id), anItem('B', HARBOR.id), anItem('C')]);
      act(() => rowOfTitle('A').focus());

      // All within one task: none of the extensions has been applied when Enter is pressed.
      act(() => {
        for (const key of ['J', 'J']) fireEvent.keyDown(document.activeElement!, { key, shiftKey: true });
        fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
      });

      await waitFor(() => expect(moves()).toHaveLength(2));
      expect(screen.queryByText('Nothing was suggested. M files it.')).toBeNull();
      expect(await screen.findByRole('status')).toHaveTextContent('2 items moved to their proposed Panels, 1 had no suggestion');
    });

    it('sends one filing per Item, each to its own proposal', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', HARBOR.id), anItem('C', FALCON.id)]);
      await select(user, 'A', 3);
      const [a, b, c] = ['A', 'B', 'C'].map(idOf);

      await user.keyboard('{Enter}');

      await waitFor(() => expect(moves()).toHaveLength(3));
      expect(moves().map((m) => [m.payload.itemId, m.payload.panelId])).toEqual([
        [a, FALCON.id],
        [b, HARBOR.id],
        [c, FALCON.id],
      ]);
      // Each one is the suggestion taken.
      expect(moves().map((m) => m.payload.how)).toEqual(['suggestion', 'suggestion', 'suggestion']);
      expect(await screen.findByRole('status')).toHaveTextContent('3 items moved');
    });

    it('sends nothing more where Enter is pressed again while a merge is still being filed', async () => {
      const offsite = anItem('Offsite');
      const user = await showInbox([
        { ...anItem('A'), filingSuggestions: [{ kind: 'merge', itemId: offsite.id, reason: 'a detail', sureness: 'sure' }] },
        { ...anItem('B'), filingSuggestions: [{ kind: 'merge', itemId: offsite.id, reason: 'a detail', sureness: 'sure' }] },
        offsite,
      ]);
      await select(user, 'A', 2);

      // In the same turn, so the second and third arrive while the first is still being fetched and filed.
      for (let press = 0; press < 3; press++) fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter' });

      await waitFor(() => expect(sent().filter((one) => one.name === 'merge_items')).toHaveLength(1));
      expect(sent().filter((one) => one.name === 'merge_items')).toHaveLength(1);
    });

    it('files a selection that mixes the three ways each its own way, with one Undo for all', async () => {
      const company = anItem('Company');
      const offsite = anItem('Offsite');
      const user = await showInbox([
        { ...anItem('A'), filingSuggestions: [{ kind: 'parent', itemId: company.id, reason: 'a step', sureness: 'sure' }] },
        { ...anItem('B'), filingSuggestions: [{ kind: 'merge', itemId: offsite.id, reason: 'a detail', sureness: 'likely' }] },
        anItem('C', FALCON.id),
        anItem('D'),
        company,
        offsite,
      ]);
      await select(user, 'A', 4);

      await user.keyboard('{Enter}');

      await waitFor(() => expect(sent().map((one) => one.name).sort()).toEqual(['merge_items', 'move_item_to_panel', 'put_inside']));
      expect(sent().map((one) => [one.name, one.payload.how]).sort()).toEqual([
        ['merge_items', 'suggestion'],
        ['move_item_to_panel', 'suggestion'],
        ['put_inside', 'suggestion'],
      ]);
      const status = await screen.findByRole('status');
      await waitFor(() => expect(status).toHaveTextContent('3 notes filed, 1 had no suggestion'));
      expect(within(status).getAllByRole('button', { name: 'Undo' })).toHaveLength(1);

      await user.click(within(status).getByRole('button', { name: 'Undo' }));

      // The Panel's move is in the one Undo too, not only the two filings that offered at the press.
      await waitFor(() => expect(sent().map((one) => one.name)).toEqual(expect.arrayContaining(['unmerge_items', 'remove_child'])));
      expect(sent().filter((one) => one.name === 'move_item_to_panel')).toHaveLength(2);
    });

    it('leaves an Item with no proposal where it is, and the bar says how many had none', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B'), anItem('C', HARBOR.id)]);
      await select(user, 'A', 3);

      await user.keyboard('{Enter}');

      await waitFor(() => expect(moves()).toHaveLength(2));
      expect(screen.getByText('B')).toBeInTheDocument();
      expect(await screen.findByRole('status')).toHaveTextContent('2 items moved to their proposed Panels, 1 had no suggestion');
      expect(selectedCount()).toBeNull();
      expect(rowOfTitle('B')).toHaveClass('row-picked');
    });

    it('keeps the title of the one moved Item, and says how many had none after it', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B'), anItem('C')]);
      await select(user, 'A', 3);

      await user.keyboard('{Enter}');

      expect(await screen.findByRole('status')).toHaveTextContent('“A” moved to Falcon, 2 had no suggestion');
    });

    it('moves nothing and names the refusal when the only filing is refused', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B')]);
      await select(user, 'A', 2);
      held.apply = () => {
        throw new CommandRefused(404, 'That Panel no longer exists.');
      };

      await user.keyboard('{Enter}');

      const bar = await screen.findByRole('status');
      await waitFor(() =>
        expect(bar).toHaveTextContent('1 had no suggestion, “A” was refused: That Panel no longer exists.'),
      );
      expect(within(bar).queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('moves nothing when none has a proposal, and says so', async () => {
      const user = await showInbox([anItem('A'), anItem('B')]);
      await select(user, 'A', 2);

      await user.keyboard('{Enter}');

      expect(await screen.findByRole('status')).toHaveTextContent('Neither of the 2 selected had a suggestion');
      expect(sent()).toHaveLength(0);
      expect(selectedCount()).toBe('2 selected');
    });

    it('is taken back whole by Undo on the bar', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', HARBOR.id)]);
      await select(user, 'A', 2);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(moves()).toHaveLength(2));

      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(moves()).toHaveLength(4));
      expect(moves().slice(2).map((m) => [m.payload.itemId, m.payload.panelId])).toEqual([
        [idOf('A'), null],
        [idOf('B'), null],
      ]);
    });

    it('keeps the others filed and names the one refused when a filing is refused partway', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', HARBOR.id), anItem('C', FALCON.id)]);
      await select(user, 'A', 3);
      const refused = idOf('B');
      const was = held.apply;
      held.apply = (command) => {
        if ((command as Sent).payload.itemId === refused) throw new CommandRefused(404, 'That Panel no longer exists.');
        was(command);
      };

      await user.keyboard('{Enter}');

      await waitFor(() => expect(moves()).toHaveLength(3));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          '2 items moved to Falcon, “B” was refused: That Panel no longer exists.',
        ),
      );
      expect(screen.getByText('B')).toBeInTheDocument();
    });

    it('leaves Enter on a single row with no selection filing just that row', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id)]);
      act(() => rowOfTitle('A').focus());

      await user.keyboard('{Enter}');

      await waitFor(() => expect(moves()).toHaveLength(1));
    });
  });
});

/** "File a proposal group in one action, and offer Show and Also show on… after it" (issue 1167). */
describe('Triage', () => {
  const moves = () => sent().filter((command) => command.name === 'move_item_to_panel');
  const shiftEnter = (user: Awaited<ReturnType<typeof showInbox>>) => user.keyboard('{Shift>}{Enter}{/Shift}');

  describe('Shift+Enter on an Inbox row files its group, or the row alone outside one, and moves the focus past it', () => {
    it('files both rows of a group of two and focuses the first row after the group', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('Lone', HARBOR.id), anItem('B', FALCON.id), anItem('Plain')]);
      const [a, b] = [idOf('A'), idOf('B')];
      act(() => rowOfTitle('A').focus());

      await shiftEnter(user);

      await waitFor(() => expect(moves()).toHaveLength(2));
      expect(moves().map((move) => [move.payload.itemId, move.payload.panelId])).toEqual([
        [a, FALCON.id],
        [b, FALCON.id],
      ]);
      await waitFor(() => expect(rowOfTitle('Lone')).toHaveFocus());
    });

    it('focuses the row before the group when nothing comes after the last group', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id), anItem('C', HARBOR.id), anItem('D', HARBOR.id)]);
      act(() => rowOfTitle('D').focus());

      await shiftEnter(user);

      await waitFor(() => expect(moves()).toHaveLength(2));
      expect(moves().map((move) => move.payload.panelId)).toEqual([HARBOR.id, HARBOR.id]);
      await waitFor(() => expect(rowOfTitle('B')).toHaveFocus());
    });

    it('files just that row when it is outside a group, and focuses the row before the last', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', HARBOR.id)]);
      const b = idOf('B');
      act(() => rowOfTitle('B').focus());

      await shiftEnter(user);

      await waitFor(() => expect(moves()).toHaveLength(1));
      expect(moves()[0]!.payload).toMatchObject({ itemId: b, panelId: HARBOR.id });
      await waitFor(() => expect(rowOfTitle('A')).toHaveFocus());
    });

    it('files nothing and says no Panel was proposed under a row with none', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('Plain')]);
      act(() => rowOfTitle('Plain').focus());

      await shiftEnter(user);

      expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was suggested');
      expect(sent()).toHaveLength(0);
      expect(rowOfTitle('Plain')).toHaveFocus();
    });

    it.each([
      { situation: 'a selection is held', press: '{Shift>}{Enter}{/Shift}', selecting: true },
      { situation: 'Ctrl is also held', press: '{Control>}{Shift>}{Enter}{/Shift}{/Control}', selecting: false },
      { situation: 'Alt is also held', press: '{Alt>}{Shift>}{Enter}{/Shift}{/Alt}', selecting: false },
      { situation: '⌘ is also held', press: '{Meta>}{Shift>}{Enter}{/Shift}{/Meta}', selecting: false },
    ])('files nothing when $situation', async ({ press, selecting }) => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id), anItem('C')]);
      act(() => rowOfTitle('A').focus());
      if (selecting) await user.keyboard('{Shift>}J{/Shift}');

      await user.keyboard(press);

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent()).toHaveLength(0);
    });

    it('files nothing from a field', async () => {
      const user = await showInbox([anItem('A', FALCON.id), anItem('B', FALCON.id)]);
      const field = document.createElement('input');
      document.body.append(field);
      field.focus();

      await shiftEnter(user);

      expect(sent()).toHaveLength(0);
      field.remove();
    });
  });

  describe('filing by proposal offers Show and Also show on… when everything landed on one Panel, and Undo alone when it did not', () => {
    const select = async (user: Awaited<ReturnType<typeof showInbox>>, from: string, rows: number) => {
      act(() => rowOfTitle(from).focus());
      for (let at = 1; at < rows; at++) await user.keyboard('{Shift>}J{/Shift}');
      await user.keyboard('{Enter}');
    };
    const barOffers = async () =>
      within(await screen.findByRole('status'))
        .getAllByRole('button')
        .map((button) => button.textContent);

    it.each([
      { situation: 'Enter on a selection all proposed for one Panel', panels: [FALCON.id, FALCON.id], undecided: false, offers: ['Show', 'Also show on…', 'Undo'] },
      { situation: 'Enter on a selection proposed for two Panels', panels: [FALCON.id, HARBOR.id], undecided: false, offers: ['Undo'] },
      { situation: 'Enter on a selection of one Panel when one belonged to no Workspace', panels: [FALCON.id, FALCON.id], undecided: true, offers: ['Show', 'Also show on…'] },
    ])('$situation', async ({ panels, undecided, offers }) => {
      const [first, second] = panels.map((panel, at) => anItem(at === 0 ? 'A' : 'B', panel));
      const user = await showInbox([first!, undecided ? { ...second!, workspaceDecided: false } : second!]);

      await select(user, 'A', 2);

      await waitFor(() => expect(moves()).toHaveLength(2));
      expect(await barOffers()).toEqual(offers);
    });
  });
});
