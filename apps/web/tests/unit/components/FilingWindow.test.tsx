import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChildRow, Dashboard, Filing, FilingSuggestion, Item, Panel } from '@cockpit/shared';
import FilingWindow from '../../../src/components/FilingWindow';
import { UndoWhatJustHappened } from '../../../src/undo';

/**
 * F1: what File… draws from the Workspace it is handed, and the change each way
 * of choosing sends. That a stored list is made, checked and replaced is the
 * server's (apps/api/tests/integration/http/filing-suggestions.test.ts); what
 * the list shows for a row that has just been captured is wired in ItemList's
 * tests; the layout at desk and phone width is walked in tests/e2e/filing.test.ts.
 */

const held = vi.hoisted(() => ({
  items: [] as Item[],
  dashboards: [] as Dashboard[],
  panels: [] as Panel[],
  filings: [] as Filing[],
  children: [] as ChildRow[],
  sent: [] as { name: string; payload: Record<string, unknown> }[],
}));

vi.mock('../../../src/api/useSnapshot', () => ({
  useSnapshot: () => ({
    data: {
      workspace: { id: 'ws', name: 'Work', color: '#6f62b5' },
      items: held.items,
      dashboards: held.dashboards,
      panels: held.panels,
      filings: held.filings,
      children: held.children,
      stageLists: [],
    },
  }),
}));

vi.mock('../../../src/api/queries', () => ({
  useSendCommand: () => (args: { name: string; payload: Record<string, unknown> }) => {
    held.sent.push(args);
    return Promise.resolve({ ok: true, applied: true });
  },
  useLatestSnapshot: () => () => Promise.reject(new Error('Undo is not walked here')),
  // What a ticked merge's rewrite settled as is mergeDrawn's to test: here it is still under way.
  rewriteHistoryForItemQuery: (itemId: string) => ({ queryKey: ['rewriteHistory', 'item', itemId], queryFn: () => Promise.resolve({ entries: [] }) }),
}));

function anItem(id: string, title: string, more: Partial<Item> = {}): Item {
  return {
    id,
    tenantId: 'tenant',
    workspaceId: 'ws',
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
    ...more,
  };
}

const NOTE_ID = '11111111-1111-7111-8111-000000000001';
const DENTIST_ID = '11111111-1111-7111-8111-000000000002';
const PROPOSAL_ID = '11111111-1111-7111-8111-000000000003';
const LOOSE_ID = '11111111-1111-7111-8111-000000000004';

const TODAY: Dashboard = { id: 'd-today', tenantId: 'tenant', workspaceId: 'ws', name: 'Today' };
const RESEARCH: Dashboard = { id: 'd-research', tenantId: 'tenant', workspaceId: 'ws', name: 'Research' };
const aPanel = (id: string, dashboardId: string, name: string): Panel => ({
  id,
  tenantId: 'tenant',
  dashboardId,
  name,
  kind: 'items' as const,
  neverPropose: false,
  filter: null,
  sort: null,
  columns: null,
});

const suggestion = (more: Partial<FilingSuggestion> & Pick<FilingSuggestion, 'kind'>, sureness: FilingSuggestion['sureness'] = 'likely'): FilingSuggestion =>
  ({ reason: 'it is about the same thing', sureness, ...(more.kind === 'panel' ? { category: null } : {}), ...more }) as FilingSuggestion;

function aNote(suggestions: FilingSuggestion[] | null | undefined, more: Partial<Item> = {}) {
  return anItem(NOTE_ID, 'Use the Ghent dentist', { filingSuggestions: suggestions, ...more });
}

async function show(note: Item, onPanel = vi.fn(), more: Partial<ComponentProps<typeof FilingWindow>> = {}) {
  held.items = [note, ...held.items.filter((one) => one.id !== note.id)];
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UndoWhatJustHappened>
        <FilingWindow workspaceId="ws" item={note} onClose={onClose} onPanel={onPanel} {...more} />
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole('dialog');
  return { user: userEvent.setup(), dialog, onClose, onPanel };
}

/** The Suggested rows as drawn, each as the text a person reads. */
function suggested(dialog: HTMLElement): string[] {
  return [...dialog.querySelectorAll<HTMLElement>('[data-suggestion]')].map((row) => row.textContent ?? '');
}

/** The rows of Or choose yourself, headings included, in order. */
function chosenFrom(dialog: HTMLElement): string[] {
  return [...dialog.querySelectorAll<HTMLElement>('h3, [data-choice]')].map((el) => el.textContent ?? '').filter((text) => text !== 'Suggested' && text !== 'Or choose yourself');
}

beforeEach(() => {
  held.sent = [];
  held.dashboards = [TODAY, RESEARCH];
  held.panels = [aPanel('p-falcon', TODAY.id, 'Falcon'), aPanel('p-reading', RESEARCH.id, 'To read')];
  held.items = [
    anItem(DENTIST_ID, 'Make dentist appointment'),
    anItem(PROPOSAL_ID, 'Send Acme my feedback'),
    anItem(LOOSE_ID, 'Pay the invoice'),
  ];
  held.filings = [
    { panelId: 'p-falcon', itemId: PROPOSAL_ID, position: 0 },
  ];
  held.children = [];
});

describe('Triage', () => {
  describe('File… says what each suggestion ends up as, and where', () => {
    it.each([
      {
        situation: 'a Panel showing categories reads On, under the heading, in its Dashboard',
        list: [suggestion({ kind: 'panel', panelId: 'p-falcon', category: 'Health' }, 'sure')],
        reads: 'On Falcon · under HealthinWork ▸ TodaySureEnter',
      },
      {
        situation: 'an Item on a Panel reads Child of, in its Dashboard and Panel',
        list: [suggestion({ kind: 'parent', itemId: PROPOSAL_ID })],
        reads: 'Child of Send Acme my feedbackinWork ▸ Today ▸ FalconLikelyEnter',
      },
      {
        situation: 'an Item in the Inbox reads Merge into, in the Inbox',
        list: [suggestion({ kind: 'merge', itemId: DENTIST_ID }, 'maybe')],
        reads: 'Merge into Make dentist appointmentinWork ▸ InboxGuessEnter',
      },
    ])('$situation', async ({ list, reads }) => {
      const { dialog } = await show(aNote(list));

      expect(suggested(dialog)).toEqual([reads]);
    });

    it('colours Sure green, Likely amber and a Guess grey', async () => {
      const { dialog } = await show(
        aNote([
          suggestion({ kind: 'parent', itemId: DENTIST_ID }, 'likely'),
          suggestion({ kind: 'parent', itemId: PROPOSAL_ID }, 'maybe'),
          suggestion({ kind: 'panel', panelId: 'p-reading' }, 'likely'),
        ]),
      );

      const pills = ['Likely', 'Guess'].map((word) => within(dialog).getAllByText(word)[0]!.className);
      expect(pills[0]).toContain('text-cat-amber');
      expect(pills[1]).toContain('text-cat-grey');
    });

    it('says why on hover, and highlights the first', async () => {
      const { dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID }), suggestion({ kind: 'panel', panelId: 'p-falcon' })]));

      const rows = [...dialog.querySelectorAll<HTMLElement>('[data-suggestion]')];
      expect(rows[0]).toHaveAttribute('title', expect.stringContaining('it is about the same thing'));
      expect(rows[0]!.className).toContain('bg-accent-tint');
      expect(rows[1]!.className.split(' ')).not.toContain('bg-accent-tint');
    });
  });

  describe('File… shows what it has, whatever the list is', () => {
    it.each([
      { situation: 'a note just captured, whose first list has not landed, says it is working it out', list: null, says: 'Working it out…', changed: new Date().toISOString() },
      { situation: 'a held copy from before there were lists, just captured, says it is working it out', list: undefined, says: 'Working it out…', changed: new Date().toISOString() },
      { situation: 'a note with no list long after it was captured (before lists, no job ran, or a filing cleared it) has nothing to suggest', list: null, says: 'Nothing to suggest', changed: '2026-08-31T08:00:00.000Z' },
      { situation: 'a note with an empty list says there is nothing to suggest', list: [], says: 'Nothing to suggest', changed: new Date().toISOString() },
      {
        situation: 'a note whose only target has finished since says there is nothing to suggest',
        list: [suggestion({ kind: 'parent', itemId: '11111111-1111-7111-8111-0000000000ff' })],
        says: 'Nothing to suggest',
        changed: new Date().toISOString(),
      },
    ])('$situation', async ({ list, says, changed }) => {
      const { dialog } = await show(aNote(list, { createdAt: changed, updatedAt: changed }));

      expect(within(dialog).getByText(says)).toBeInTheDocument();
      expect(suggested(dialog)).toEqual([]);
      // Choosing yourself still works.
      expect(chosenFrom(dialog)).toContain('Falcon');
    });
  });

  describe('File… files the way the suggestion says, with Undo', () => {
    it('takes the first on Enter, as a move to the Panel with the heading it names', async () => {
      const onPanel = vi.fn();
      const { user, onClose } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-falcon', category: 'Health' }), suggestion({ kind: 'merge', itemId: DENTIST_ID })]), onPanel);

      await user.keyboard('{Enter}');

      expect(onPanel).toHaveBeenCalledWith('p-falcon', 'Health', 'suggestion');
      expect(onClose).toHaveBeenCalled();
    });

    it('puts the note inside the Item for Child of an Item, and offers Undo', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'parent', itemId: DENTIST_ID })]));

      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent.map((one) => one.name)).toEqual(['put_inside']);
      expect(held.sent[0]!.payload).toMatchObject({ parentId: DENTIST_ID, childIds: [NOTE_ID], how: 'suggestion' });
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent('added to Make dentist appointment');
    });

    it('merges for Merge into an Item into the existing Item itself, naming it as the one merged into, with Undo and no rewrite', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID })], { description: 'make sure I use the Ghent dentist' }));

      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
      expect(held.sent[0]!.payload).toEqual(expect.objectContaining({ itemId: DENTIST_ID, into: DENTIST_ID, originalIds: [DENTIST_ID, NOTE_ID], how: 'suggestion' }));
      expect(held.sent[0]!.payload).not.toHaveProperty('rewrite');
      expect(held.sent[0]!.payload).not.toHaveProperty('title');
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent('Merged into “Make dentist appointment”');
    });

    it('does not offer a merge into an Item that finishes from a source, nor of a note that does', async () => {
      held.items = [anItem(DENTIST_ID, 'Make dentist appointment', { source: 'gmail' })];
      const { dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID }), suggestion({ kind: 'parent', itemId: DENTIST_ID })]));

      expect(suggested(dialog).map((text) => text.split('inWork')[0])).toEqual(['Child of Make dentist appointment']);
    });
  });

  describe('File… lets you choose yourself from what the switch says', () => {
    it('lists Panels under their Dashboards, with its line, and sends a move for the one picked', async () => {
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel);

      expect(chosenFrom(dialog)).toEqual(['Today', 'Falcon', 'Research', 'To read']);
      expect(within(dialog).getByText('It goes on the Panel you pick.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'To read' }));

      expect(onPanel).toHaveBeenCalledWith('p-reading', null, 'chosen');
    });

    it('lists a whiteboard among the Panels, where a card files the Item, and sends a move for it', async () => {
      held.panels = [...held.panels, { ...aPanel('p-plan', TODAY.id, 'Plan'), kind: 'whiteboard' as const }];
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel);

      expect(chosenFrom(dialog)).toEqual(['Today', 'Falcon', 'Plan', 'Research', 'To read']);
      await user.click(within(dialog).getByRole('button', { name: 'Plan' }));

      expect(onPanel).toHaveBeenCalledWith('p-plan', null, 'chosen');
    });

    it('says a place browsed to under Child of an Item and Merge into an Item was chosen by hand', async () => {
      const inside = await show(aNote([]));
      await inside.user.click(within(inside.dialog).getByRole('tab', { name: 'Child of an Item' }));
      await inside.user.click(within(inside.dialog).getByRole('button', { name: 'Make dentist appointment' }));
      cleanup();
      const merging = await show(aNote([]));
      await merging.user.click(within(merging.dialog).getByRole('tab', { name: 'Merge into an Item' }));
      await merging.user.click(within(merging.dialog).getByRole('button', { name: 'Make dentist appointment' }));

      expect(held.sent.map((one) => [one.name, one.payload.how])).toEqual([
        ['put_inside', 'chosen'],
        ['merge_items', 'chosen'],
      ]);
    });

    it('lists open Items under their Panel and then the Inbox for Child of an Item, never the note itself', async () => {
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));

      expect(chosenFrom(dialog)).toEqual(['Today ▸ Falcon', 'Send Acme my feedback', 'Inbox', 'Make dentist appointment', 'Pay the invoice']);
      expect(within(dialog).getByText('It becomes a child of the Item you pick.')).toBeInTheDocument();
    });

    it('files an Item inside another where it is drawn, so it is listed under that Item’s place', async () => {
      held.children = [{ parentId: PROPOSAL_ID, childId: LOOSE_ID } as ChildRow];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));

      expect(chosenFrom(dialog)).toEqual(['Today ▸ Falcon', 'Send Acme my feedback', 'Pay the invoice', 'Inbox', 'Make dentist appointment']);
    });

    it('narrows the list as you type, and Enter takes the first match', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-falcon' })]));

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      await user.type(within(dialog).getByRole('searchbox'), 'dentist');
      expect(chosenFrom(dialog)).toEqual(['Inbox', 'Make dentist appointment']);
      await user.keyboard('{Enter}');

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
    });

    it('says under the merge that its words are added below, with a tickbox to have Claude rewrite instead, off each time the window opens', async () => {
      const first = await show(aNote([]));
      await first.user.click(within(first.dialog).getByRole('tab', { name: 'Merge into an Item' }));

      expect(within(first.dialog).getByText('Its words are added below the description of the Item you pick.')).toBeInTheDocument();
      const tickbox = within(first.dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' });
      expect(tickbox).not.toBeChecked();
      await first.user.click(tickbox);
      expect(tickbox).toBeChecked();
      // Only the merge asks it.
      await first.user.click(within(first.dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(within(first.dialog).queryByRole('checkbox')).toBeNull();
      cleanup();

      const again = await show(aNote([]));
      await again.user.click(within(again.dialog).getByRole('tab', { name: 'Merge into an Item' }));
      expect(within(again.dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' })).not.toBeChecked();
    });

    it.each([
      { situation: 'ticked, the merge asks Claude to rewrite the Item merged into', tick: true, sends: { rewrite: true } },
      { situation: 'left off, the merge asks nothing of Claude', tick: false, sends: {} },
    ])('$situation', async ({ tick, sends }) => {
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      if (tick) await user.click(within(dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' }));
      await user.click(within(dialog).getByRole('button', { name: 'Make dentist appointment' }));

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
      const { rewrite } = held.sent[0]!.payload;
      expect(rewrite === undefined ? {} : { rewrite }).toEqual(sends);
    });

    it.each([
      { situation: 'asks for a rewrite from a merge suggestion while the tickbox is shown ticked', back: false, asks: true },
      { situation: 'asks none once another tab hides the tickbox, ticked or not', back: true, asks: false },
    ])('$situation', async ({ back, asks }) => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID })]));

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      await user.click(within(dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' }));
      if (back) await user.click(within(dialog).getByRole('tab', { name: 'On a Panel' }));
      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent[0]!.payload.rewrite === true).toBe(asks);
    });

    it('says Nothing here yet for a Workspace with no open Items, and Nothing matches for a search that finds none', async () => {
      held.items = [];
      held.filings = [];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(within(dialog).getByText('Nothing here yet')).toBeInTheDocument();
      await user.type(within(dialog).getByRole('searchbox'), 'zzz');
      expect(within(dialog).getByText('Nothing matches “zzz”')).toBeInTheDocument();
    });

    it('reaches all of 300 open Items, and a search finds one by name', async () => {
      held.items = Array.from({ length: 300 }, (_, i) => anItem(`22222222-2222-7222-8222-${String(i).padStart(12, '0')}`, `Open Item ${i}`));
      held.filings = [];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(dialog.querySelectorAll('[data-choice]')).toHaveLength(300);
      await user.type(within(dialog).getByRole('searchbox'), 'Open Item 299');
      expect(chosenFrom(dialog)).toEqual(['Inbox', 'Open Item 299']);
    });

    it('offers no Item waiting in every Inbox, which belongs to no Workspace to hold anything in', async () => {
      held.items = [...held.items, anItem('11111111-1111-7111-8111-000000000009', 'Somewhere', { workspaceDecided: false })];
      const { user, dialog } = await show(aNote([suggestion({ kind: 'parent', itemId: '11111111-1111-7111-8111-000000000009' })]));

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));

      expect(suggested(dialog)).toEqual([]);
      expect(chosenFrom(dialog)).not.toContain('Somewhere');
    });

    it('turns Working it out… into Nothing to suggest once the list is late', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const justNow = new Date().toISOString();
        held.items = [aNote(null, { createdAt: justNow, updatedAt: justNow })];
        render(
          <QueryClientProvider client={new QueryClient()}>
            <UndoWhatJustHappened>
              <FilingWindow workspaceId="ws" item={held.items[0]!} onClose={vi.fn()} onPanel={vi.fn()} />
            </UndoWhatJustHappened>
          </QueryClientProvider>,
        );
        expect(screen.getByText('Working it out…')).toBeInTheDocument();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(4 * 60_000);
        });

        expect(screen.getByText('Nothing to suggest')).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('offers no Item inside the note to put it in, which would put the note inside itself, but still lets it be merged into', async () => {
      held.children = [{ parentId: NOTE_ID, childId: LOOSE_ID } as ChildRow];
      const { user, dialog } = await show(aNote([suggestion({ kind: 'parent', itemId: LOOSE_ID }), suggestion({ kind: 'merge', itemId: LOOSE_ID })]));

      expect(suggested(dialog)).toEqual(['Merge into Pay the invoiceinWork ▸ InboxLikelyEnter']);
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(chosenFrom(dialog)).not.toContain('Pay the invoice');
      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      expect(chosenFrom(dialog)).toContain('Pay the invoice');
    });

    it('steps the tabs with the arrow keys, Home and End, and the explanation follows the open one', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-falcon' })]));
      const tab = (name: string) => within(dialog).getByRole('tab', { name });

      tab('On a Panel').focus();
      await user.keyboard('{ArrowRight}');
      expect(tab('Child of an Item')).toHaveAttribute('aria-selected', 'true');
      expect(tab('Child of an Item')).toHaveFocus();
      expect(within(dialog).getByRole('tabpanel')).toHaveTextContent('It becomes a child of the Item you pick.');
      await user.keyboard('{End}');
      expect(tab('Merge into an Item')).toHaveAttribute('aria-selected', 'true');
      expect(within(dialog).getByRole('tabpanel')).toHaveTextContent('Its words are added below the description of the Item you pick.');
      await user.keyboard('{ArrowRight}');
      expect(tab('On a Panel')).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{ArrowLeft}');
      expect(tab('Merge into an Item')).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{Home}');
      expect(tab('On a Panel')).toHaveAttribute('aria-selected', 'true');
    });

    it('draws each way as a tab, the open one selected and the others not, with its page labelled by it', async () => {
      const { dialog } = await show(aNote([]));

      const tabs = within(dialog).getAllByRole('tab');

      expect(tabs.map((one) => [one.textContent, one.getAttribute('aria-selected')])).toEqual([
        ['On a Panel', 'true'],
        ['Child of an Item', 'false'],
        ['Merge into an Item', 'false'],
      ]);
      expect(within(dialog).getByRole('tabpanel')).toHaveAccessibleName('On a Panel');
    });
    it('does not let Enter on an empty search file the first row of the list', async () => {
      const onPanel = vi.fn();
      const { user } = await show(aNote([]), onPanel);

      await user.keyboard('{Enter}');

      expect(onPanel).not.toHaveBeenCalled();
      expect(held.sent).toEqual([]);
    });
  });
});

/**
 * F1: *Move to…* and *Also show on…* open this window too ("Panels: a new Item can't be added straight inside another
 * Item or under a category heading, the row menu is too long to scan, and filing has three sets of names", issue 2087),
 * with the same three ways and no Suggested part. What each way sends once chosen is the list's own and is proved there.
 */
describe('Panels', () => {
  const onInbox = vi.fn();
  const onInside = vi.fn();
  const onTakeOut = vi.fn();
  const MOVE = { from: 'p-falcon' as string | null, inbox: true, onInbox, onInside };
  const title = (dialog: HTMLElement) => within(dialog).getByRole('heading', { level: 2 }).textContent;
  const placeRows = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('h3, [data-choice]')].map((el) => el.textContent ?? '');

  beforeEach(() => {
    onInbox.mockReset();
    onInside.mockReset();
    onTakeOut.mockReset();
  });

  describe('Move to… opens the window with its three ways and no suggestions, the Panel the row is on left out', () => {
    it('names the Item, has no Suggested part, and lists the other Panels by Dashboard and then the Inbox', async () => {
      const { dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-reading' })]), vi.fn(), { asMove: MOVE });

      expect(title(dialog)).toBe('Move “Use the Ghent dentist”');
      expect(within(dialog).queryByText('Suggested')).toBeNull();
      expect(dialog.querySelector('[data-suggestion]')).toBeNull();
      expect(within(dialog).getAllByRole('tab').map((one) => one.textContent)).toEqual(['On a Panel', 'Child of an Item', 'Merge into an Item']);
      expect(placeRows(dialog)).toEqual(['Research', 'To read', 'Inbox', 'Inbox']);
      expect(within(dialog).getByText('It goes on the Panel you pick.')).toBeInTheDocument();
    });

    it('lists a whiteboard among the other Panels, and moves it there', async () => {
      held.panels = [...held.panels, { ...aPanel('p-plan', TODAY.id, 'Plan'), kind: 'whiteboard' as const }];
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel, { asMove: MOVE });

      expect(placeRows(dialog)).toEqual(['Today', 'Plan', 'Research', 'To read', 'Inbox', 'Inbox']);
      await user.click(within(dialog).getByRole('button', { name: 'Plan' }));

      expect(onPanel).toHaveBeenCalledWith('p-plan', null, 'chosen');
    });

    it('moves it on the Panel picked, or to the Inbox', async () => {
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel, { asMove: MOVE });

      await user.click(within(dialog).getByRole('button', { name: 'To read' }));
      expect(onPanel).toHaveBeenCalledWith('p-reading', null, 'chosen');
    });

    it('moves it to the Inbox with the list’s own move to the Inbox', async () => {
      const { user, dialog } = await show(aNote([]), vi.fn(), { asMove: MOVE });

      await user.click(dialog.querySelectorAll<HTMLElement>('[data-choice]')[1]!);

      expect(onInbox).toHaveBeenCalledOnce();
    });

    it('offers the Inbox for a row that is not on a Panel only where it is somewhere else', async () => {
      const { dialog } = await show(aNote([]), vi.fn(), { asMove: { ...MOVE, inbox: false } });

      expect(placeRows(dialog)).not.toContain('Inbox');
    });

    it('puts it inside the Item picked through the list’s own put inside, never the note itself', async () => {
      const { user, dialog } = await show(aNote([]), vi.fn(), { asMove: MOVE });

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(placeRows(dialog)).not.toContain('Use the Ghent dentist');
      await user.click(within(dialog).getByRole('button', { name: 'Make dentist appointment' }));

      expect(onInside).toHaveBeenCalledWith(expect.objectContaining({ id: DENTIST_ID }));
      expect(held.sent).toEqual([]);
    });

    it('merges it into the Item picked, which stays itself, with one Undo', async () => {
      const { user, dialog } = await show(aNote([], { description: 'with the Ghent dentist' }), vi.fn(), { asMove: MOVE });

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      await user.click(within(dialog).getByRole('button', { name: 'Make dentist appointment' }));

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
      expect(held.sent[0]!.payload).toMatchObject({ itemId: DENTIST_ID, into: DENTIST_ID, originalIds: [DENTIST_ID, NOTE_ID] });
      expect(held.sent[0]!.payload).not.toHaveProperty('title');
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent('Merged into “Make dentist appointment”');
    });

    it('says what the window is for to a screen reader', async () => {
      const { dialog } = await show(aNote([]), vi.fn(), { asMove: MOVE });

      expect(dialog).toHaveAccessibleDescription(expect.stringMatching(/^Move the Item/));
    });
  });

  describe('a child’s Move to… puts the place its parent is drawn in first, and picking it takes the child out of the parent', () => {
    const OUT = { parent: 'Send Acme my feedback', place: 'Falcon', onTakeOut };

    it('heads the list with Out of the parent and the Panel it is drawn on', async () => {
      const { dialog } = await show(aNote([]), vi.fn(), { asMove: { ...MOVE, from: null, outOf: OUT } });

      expect(placeRows(dialog).slice(0, 2)).toEqual(['Out of Send Acme my feedback', 'Falcon']);
    });

    it('takes it out of the parent when that place is picked', async () => {
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel, { asMove: { ...MOVE, from: null, outOf: OUT } });

      await user.click(dialog.querySelector<HTMLElement>('[data-choice]')!);

      expect(onTakeOut).toHaveBeenCalledOnce();
      expect(onPanel).not.toHaveBeenCalled();
    });

    it('leaves it out once the search no longer matches that place', async () => {
      const { user, dialog } = await show(aNote([]), vi.fn(), { asMove: { ...MOVE, from: null, outOf: OUT } });

      await user.type(within(dialog).getByRole('searchbox'), 'read');

      expect(placeRows(dialog)).toEqual(['Research', 'To read']);
    });
  });

  describe('a selection’s Move to… is asked once for every picked Item', () => {
    const picked = () => [anItem(DENTIST_ID, 'Make dentist appointment'), anItem(LOOSE_ID, 'Pay the invoice'), anItem(PROPOSAL_ID, 'Send Acme my feedback')];

    it('is titled for how many, says They go, and offers none of the picked Items to put them inside', async () => {
      const several = picked();
      const { user, dialog } = await show(several[0]!, vi.fn(), { asMove: { ...MOVE, from: null }, several });

      expect(title(dialog)).toBe('Move 3 Items');
      expect(within(dialog).getByText('They go on the Panel you pick.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(within(dialog).getByText('They become children of the Item you pick.')).toBeInTheDocument();
      // Every Item of the Workspace is picked, so none is left to put them inside.
      expect(placeRows(dialog)).toEqual([]);
      expect(within(dialog).getByText('Nothing here yet')).toBeInTheDocument();
    });

    it('merges every picked Item into the Item chosen in one change, and says it is placed for the selection to end', async () => {
      const afterPlacing = vi.fn();
      const several = picked();
      held.items = [...held.items, anItem(NOTE_ID, 'The Item to merge into')];
      const { user, dialog } = await show(several[0]!, vi.fn(), { asMove: { ...MOVE, from: null }, several, afterPlacing });

      await user.click(within(dialog).getByRole('tab', { name: 'Merge into an Item' }));
      await user.click(within(dialog).getByRole('button', { name: 'The Item to merge into' }));

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
      expect(held.sent[0]!.payload).toMatchObject({ into: NOTE_ID, originalIds: [NOTE_ID, DENTIST_ID, LOOSE_ID, PROPOSAL_ID] });
      expect(afterPlacing).toHaveBeenCalledOnce();
    });
  });

  describe('Also show on… opens the window with On a Panel and Child of an Item only, and adds without moving', () => {
    const ALSO = { alreadyOn: ['p-falcon'], cannotTake: [] as string[], onChildOf: vi.fn() };

    it('names the Item, has no Merge tab and no suggestions, and says it stays where it is', async () => {
      const { dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-reading' })]), vi.fn(), { asAlso: ALSO });

      expect(title(dialog)).toBe('Also show “Use the Ghent dentist” on…');
      expect(within(dialog).getAllByRole('tab').map((one) => one.textContent)).toEqual(['On a Panel', 'Child of an Item']);
      expect(within(dialog).queryByText('Suggested')).toBeNull();
      expect(within(dialog).getByText('It also shows on the Panel you pick, and stays where it is.')).toBeInTheDocument();
      expect(dialog).toHaveAccessibleDescription(expect.stringMatching(/^Also show the Item/));
    });

    it.each([
      { situation: 'the Panels it is already on', alreadyOn: ['p-falcon'], cannotTake: [] as string[], left: ['Research', 'To read'] },
      { situation: 'the Panels of another stage list', alreadyOn: [] as string[], cannotTake: ['p-reading'], left: ['Today', 'Falcon'] },
    ])('leaves out $situation, and no Inbox', async ({ alreadyOn, cannotTake, left }) => {
      const { dialog } = await show(aNote([]), vi.fn(), { asAlso: { ...ALSO, alreadyOn, cannotTake } });

      expect(placeRows(dialog)).toEqual(left);
    });

    it('adds it to the Panel picked through the list’s own add', async () => {
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel, { asAlso: ALSO });

      await user.click(within(dialog).getByRole('button', { name: 'To read' }));
      expect(onPanel).toHaveBeenCalledWith('p-reading', null, 'chosen');
    });

    it('adds it as a child of the Item picked', async () => {
      const onChildOf = vi.fn();
      const { user, dialog } = await show(aNote([]), vi.fn(), { asAlso: { ...ALSO, onChildOf } });

      await user.click(within(dialog).getByRole('tab', { name: 'Child of an Item' }));
      expect(within(dialog).getByText('It also becomes a child of the Item you pick, and stays where it is.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Make dentist appointment' }));

      expect(onChildOf).toHaveBeenCalledWith(expect.objectContaining({ id: DENTIST_ID }));
      expect(held.sent).toEqual([]);
    });

    it('is titled for how many, and says They also, for a selection', async () => {
      const several = [anItem(DENTIST_ID, 'Make dentist appointment'), anItem(LOOSE_ID, 'Pay the invoice')];
      const { dialog } = await show(several[0]!, vi.fn(), { asAlso: ALSO, several });

      expect(title(dialog)).toBe('Also show 2 Items on…');
      expect(within(dialog).getByText('They also show on the Panel you pick, and stay where they are.')).toBeInTheDocument();
    });
  });
});