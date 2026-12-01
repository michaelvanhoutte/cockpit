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
    claudeProposals: null,
    seriesId: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: null,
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

async function show(note: Item, onPanel = vi.fn()) {
  held.items = [note, ...held.items.filter((one) => one.id !== note.id)];
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UndoWhatJustHappened>
        <FilingWindow workspaceId="ws" item={note} onClose={onClose} onPanel={onPanel} />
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
        situation: 'a Panel showing categories reads Task on, under the heading, in its Dashboard',
        list: [suggestion({ kind: 'panel', panelId: 'p-falcon', category: 'Health' }, 'sure')],
        reads: 'Task on Falcon · under HealthinWork ▸ TodaySureEnter',
      },
      {
        situation: 'an Item on a Panel reads Sub-task of, in its Dashboard and Panel',
        list: [suggestion({ kind: 'parent', itemId: PROPOSAL_ID })],
        reads: 'Sub-task of Send Acme my feedbackinWork ▸ Today ▸ FalconLikelyEnter',
      },
      {
        situation: 'an Item in the Inbox reads Extra info for, in the Inbox',
        list: [suggestion({ kind: 'merge', itemId: DENTIST_ID }, 'maybe')],
        reads: 'Extra info for Make dentist appointmentinWork ▸ InboxGuessEnter',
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

      expect(onPanel).toHaveBeenCalledWith('p-falcon', 'Health');
      expect(onClose).toHaveBeenCalled();
    });

    it('puts the note inside the Item for a Sub-task, and offers Undo', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'parent', itemId: DENTIST_ID })]));

      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent.map((one) => one.name)).toEqual(['put_inside']);
      expect(held.sent[0]!.payload).toMatchObject({ parentId: DENTIST_ID, childIds: [NOTE_ID] });
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent('added to Make dentist appointment');
    });

    it('merges for Extra info into the existing Item itself, naming it as the one merged into, with Undo and no rewrite', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID })], { description: 'make sure I use the Ghent dentist' }));

      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
      expect(held.sent[0]!.payload).toEqual(expect.objectContaining({ itemId: DENTIST_ID, into: DENTIST_ID, originalIds: [DENTIST_ID, NOTE_ID] }));
      expect(held.sent[0]!.payload).not.toHaveProperty('rewrite');
      expect(held.sent[0]!.payload).not.toHaveProperty('title');
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent('Merged into “Make dentist appointment”');
    });

    it('does not offer a merge into an Item that finishes from a source, nor of a note that does', async () => {
      held.items = [anItem(DENTIST_ID, 'Make dentist appointment', { source: 'gmail' })];
      const { dialog } = await show(aNote([suggestion({ kind: 'merge', itemId: DENTIST_ID }), suggestion({ kind: 'parent', itemId: DENTIST_ID })]));

      expect(suggested(dialog).map((text) => text.split('inWork')[0])).toEqual(['Sub-task of Make dentist appointment']);
    });
  });

  describe('File… lets you choose yourself from what the switch says', () => {
    it('lists Panels under their Dashboards, with its line, and sends a move for the one picked', async () => {
      const onPanel = vi.fn();
      const { user, dialog } = await show(aNote([]), onPanel);

      expect(chosenFrom(dialog)).toEqual(['Today', 'Falcon', 'Research', 'To read']);
      expect(within(dialog).getByText('It becomes a task of its own on the Panel you pick.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'To read' }));

      expect(onPanel).toHaveBeenCalledWith('p-reading', null);
    });

    it('lists open Items under their Panel and then the Inbox for a Sub-task, never the note itself', async () => {
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' }));

      expect(chosenFrom(dialog)).toEqual(['Today ▸ Falcon', 'Send Acme my feedback', 'Inbox', 'Make dentist appointment', 'Pay the invoice']);
      expect(within(dialog).getByText('It goes inside the Item you pick, as one of its steps.')).toBeInTheDocument();
    });

    it('files an Item inside another where it is drawn, so it is listed under that Item’s place', async () => {
      held.children = [{ parentId: PROPOSAL_ID, childId: LOOSE_ID } as ChildRow];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('radio', { name: 'Extra info for an Item' }));

      expect(chosenFrom(dialog)).toEqual(['Today ▸ Falcon', 'Send Acme my feedback', 'Pay the invoice', 'Inbox', 'Make dentist appointment']);
    });

    it('narrows the list as you type, and Enter takes the first match', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-falcon' })]));

      await user.click(within(dialog).getByRole('radio', { name: 'Extra info for an Item' }));
      await user.type(within(dialog).getByRole('searchbox'), 'dentist');
      expect(chosenFrom(dialog)).toEqual(['Inbox', 'Make dentist appointment']);
      await user.keyboard('{Enter}');

      expect(held.sent.map((one) => one.name)).toEqual(['merge_items']);
    });

    it('says under the merge that its words are added below, with a tickbox to have Claude rewrite instead, off each time the window opens', async () => {
      const first = await show(aNote([]));
      await first.user.click(within(first.dialog).getByRole('radio', { name: 'Extra info for an Item' }));

      expect(within(first.dialog).getByText('Its words are added below the description of the Item you pick.')).toBeInTheDocument();
      const tickbox = within(first.dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' });
      expect(tickbox).not.toBeChecked();
      await first.user.click(tickbox);
      expect(tickbox).toBeChecked();
      // Only the merge asks it.
      await first.user.click(within(first.dialog).getByRole('radio', { name: 'Sub-task of an Item' }));
      expect(within(first.dialog).queryByRole('checkbox')).toBeNull();
      cleanup();

      const again = await show(aNote([]));
      await again.user.click(within(again.dialog).getByRole('radio', { name: 'Extra info for an Item' }));
      expect(within(again.dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' })).not.toBeChecked();
    });

    it.each([
      { situation: 'ticked, the merge asks Claude to rewrite the Item merged into', tick: true, sends: { rewrite: true } },
      { situation: 'left off, the merge asks nothing of Claude', tick: false, sends: {} },
    ])('$situation', async ({ tick, sends }) => {
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('radio', { name: 'Extra info for an Item' }));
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

      await user.click(within(dialog).getByRole('radio', { name: 'Extra info for an Item' }));
      await user.click(within(dialog).getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' }));
      if (back) await user.click(within(dialog).getByRole('radio', { name: 'Task on a Panel' }));
      await user.click(dialog.querySelector<HTMLElement>('[data-suggestion]')!);

      expect(held.sent[0]!.payload.rewrite === true).toBe(asks);
    });

    it('says Nothing here yet for a Workspace with no open Items, and Nothing matches for a search that finds none', async () => {
      held.items = [];
      held.filings = [];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' }));
      expect(within(dialog).getByText('Nothing here yet')).toBeInTheDocument();
      await user.type(within(dialog).getByRole('searchbox'), 'zzz');
      expect(within(dialog).getByText('Nothing matches “zzz”')).toBeInTheDocument();
    });

    it('reaches all of 300 open Items, and a search finds one by name', async () => {
      held.items = Array.from({ length: 300 }, (_, i) => anItem(`22222222-2222-7222-8222-${String(i).padStart(12, '0')}`, `Open Item ${i}`));
      held.filings = [];
      const { user, dialog } = await show(aNote([]));

      await user.click(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' }));
      expect(dialog.querySelectorAll('[data-choice]')).toHaveLength(300);
      await user.type(within(dialog).getByRole('searchbox'), 'Open Item 299');
      expect(chosenFrom(dialog)).toEqual(['Inbox', 'Open Item 299']);
    });

    it('offers no Item waiting in every Inbox, which belongs to no Workspace to hold anything in', async () => {
      held.items = [...held.items, anItem('11111111-1111-7111-8111-000000000009', 'Somewhere', { workspaceDecided: false })];
      const { user, dialog } = await show(aNote([suggestion({ kind: 'parent', itemId: '11111111-1111-7111-8111-000000000009' })]));

      await user.click(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' }));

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

      expect(suggested(dialog)).toEqual(['Extra info for Pay the invoiceinWork ▸ InboxLikelyEnter']);
      await user.click(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' }));
      expect(chosenFrom(dialog)).not.toContain('Pay the invoice');
      await user.click(within(dialog).getByRole('radio', { name: 'Extra info for an Item' }));
      expect(chosenFrom(dialog)).toContain('Pay the invoice');
    });

    it('leaves the arrow keys to the mode switch, which steps its own radios', async () => {
      const { user, dialog } = await show(aNote([suggestion({ kind: 'panel', panelId: 'p-falcon' })]));

      within(dialog).getByRole('radio', { name: 'Task on a Panel' }).focus();
      await user.keyboard('{ArrowDown}');

      expect(within(dialog).getByRole('radio', { name: 'Sub-task of an Item' })).toBeChecked();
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
