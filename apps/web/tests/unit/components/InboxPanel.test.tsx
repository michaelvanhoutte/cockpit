import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Filing, Item, WorkspaceSnapshot } from '@cockpit/shared';
import { InboxHeading, InboxPanel } from '../../../src/components/InboxPanel';
import { DockedItemContext, type DockedItem } from '../../../src/itemForm';
import { askToLand, forgetLanding } from '../../../src/landOnItem';
import { ConnectionHistoryOpener } from '../../../src/settingsOpener';
import { taskOn } from '../support/suggestions';

/**
 * F1: what the Inbox holds is a view over the snapshot evaluated in the
 * client, and the snapshot itself does not change here - there is no query to
 * prove against a database. Which items the server puts in the snapshot at all
 * (dismissed and tombstoned ones are left out) is proved in
 * apps/api/tests/integration against a real one.
 *
 * It is asked of the Inbox itself rather than of a screen, because the Inbox is
 * rendered in two places now - a column beside the dashboards, and a screen of
 * its own on a narrow one ("Show the Inbox beside the dashboards instead of as
 * a tab", issue 117) - and what it holds cannot depend on which. Which of the
 * two a workspace shows is in tests/unit/router.test.tsx.
 *
 * The name and the count are a component of their own, because on a wide screen
 * they are drawn in the dashboard band rather than over the column ("Cockpit
 * Shell Explorations", artboard 2c). Both are rendered here, which is the pair
 * a person actually sees; that the shell puts them in the two places is in
 * tests/unit/pages/Layout.test.tsx.
 */
const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  presentation: 'centered' as 'centered' | 'docked',
  // Only the grouped Inbox reads these: a group needs a Panel to be proposed.
  dashboards: [] as unknown[],
  panels: [] as unknown[],
  // What the Workspace read lists as connected, and the guides the account has settled (the offer to connect mail, issue 2205).
  checkable: [] as { sourceAccountId: string; name: string }[],
  guides: [{ name: 'core', how: 'skipped', settledAt: '2026-12-01T09:00:00.000Z' }] as { name: string; how: string; settledAt: string }[],
}));

vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'], queryFn: () => Promise.resolve({ user: { id: 'u-1' } }) },
  useCommand: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  useSendCommand: () => vi.fn(() => Promise.resolve()),
  // An Inbox row takes no agent, so nothing here starts one.
  useStartAgent: () => ({ mutateAsync: () => Promise.resolve() }),
  // Read by the picker inside the list, for the Inboxes it offers an item
  // that belongs to no workspace. Nothing here opens it, so it is empty.
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () => Promise.resolve({ workspaces: [] }),
  },
  // Only read while a run of filings is in flight, which nothing here starts.
  useLatestSnapshot: () => () => Promise.resolve({ filings: [] }),
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: (): Promise<WorkspaceSnapshot> =>
      Promise.resolve({
        workspace: { id: workspaceId, tenantId: 'tenant', name: 'Work', color: '#6f62b5', bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' },
        items: held.items,
        dashboards: held.dashboards,
        panels: held.panels,
        layouts: [],
        associations: [],
        attachments: [],
        series: [],
    itemFormPresentation: held.presentation,
    followUpDays: 3,
    replyDays: 1,
    duplicates: [],
        filings: held.filings,
        checkable: held.checkable,
        mailboxes: [],
        guides: held.guides,
        agentRuns: [],
        generatedAt: '2026-08-31T09:00:00.000Z',
      } as WorkspaceSnapshot),
  }),
  // Read by the Inbox heading's own "Suggestions…" entry: one
  // refinement, saying which query it came from.
  rewriteHistoryForWorkspaceQuery: (workspaceId: string) => ({
    queryKey: ['rewriteHistory', 'workspace', workspaceId],
    queryFn: () =>
      Promise.resolve({
        entries: [
          {
            id: 'refinement-1',
            itemId: '11111111-1111-7111-8111-000000000099',
            titleBefore: 'call ann',
            titleAfter: null,
            descriptionBefore: null,
            descriptionAfter: null,
            proposedPanelName: null,
            status: 'left-as-is',
            message: `read across ${workspaceId}`,
            attemptedAt: '2026-10-01T09:00:00.000Z',
            looksAt: 'texts-and-panel',
            suggestedPanelBefore: null,
            suggestedPanelAfter: null,
          },
        ],
      }),
  }),
}));

let nextItem = 0;

function anItem(title: string, completedAt: string | null = null): Item {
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
    seriesId: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: null,
    colour: null,
    sourceResolvedAt: null,
    nextAction: null,
    completedAt,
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

/** The workspace as a person sees it, holding exactly these items. */
async function showWorkspace(
  items: Item[],
  filings: Filing[] = [],
  dock: DockedItem = { openId: null, show: () => {} },
) {
  held.items = items;
  held.filings = filings;
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DockedItemContext.Provider value={dock}>
        <ConnectionHistoryOpener.Provider value={() => {}}>
          <InboxHeading workspaceId="ws-work" />
          <InboxPanel workspaceId="ws-work" />
        </ConnectionHistoryOpener.Provider>
      </DockedItemContext.Provider>
    </QueryClientProvider>,
  );
  // The heading is up before the snapshot, on no data at all: the panel is
  // drawn once it has arrived.
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return container;
}

describe('Triage', () => {
  describe('the Inbox holds every item you still have to deal with, and nothing you finished', () => {
    it.each([
      { situation: 'an item you still have to deal with', finished: null, shown: true },
      {
        situation: 'an item you are finished with',
        finished: '2026-08-31T09:00:00.000Z',
        shown: false,
      },
    ])('$situation', async ({ finished, shown }) => {
      const inbox = await showWorkspace([anItem('Buy milk', finished)]);

      const row = within(inbox).queryByRole('listitem');
      if (shown) {
        expect(row).not.toBeNull();
        expect(within(row!).getByText('Buy milk')).toBeVisible();
      } else {
        expect(row).toBeNull();
        expect(screen.queryByText('Buy milk')).toBeNull();
      }
    });
  });
});

describe('Panels', () => {
  describe('the Inbox holds every item you still have to deal with that is filed nowhere', () => {
    it('leaves out an item that is filed on a panel, and stops counting it', async () => {
      const filed = anItem('Reply to Bart');
      const loose = anItem('Buy milk');

      const inbox = await showWorkspace([filed, loose], [
        { panelId: 'p-falcon', itemId: filed.id, position: 0 },
      ]);

      expect(within(inbox).queryByText('Reply to Bart')).toBeNull();
      expect(within(inbox).getByText('Buy milk')).toBeVisible();
      expect(within(inbox).getByText('1')).toBeVisible();
    });
  });
});

describe('Onboarding', () => {
  describe('the Inbox says nothing about how to file, whatever has been filed', () => {
    it.each([
      { situation: 'it holds something and nothing has been filed', filedToo: false },
      { situation: 'it holds something and something has been filed elsewhere', filedToo: true },
    ])('when $situation', async ({ filedToo }) => {
      const filed = anItem('Reply to Bart');
      const loose = anItem('Buy milk');

      const inbox = await showWorkspace(
        filedToo ? [filed, loose] : [loose],
        filedToo ? [{ panelId: 'p-falcon', itemId: filed.id, position: 0 }] : [],
      );

      expect(within(inbox).getByText('Buy milk')).toBeVisible();
      expect(within(inbox).queryByText(/to file it/)).toBeNull();
    });
  });
});

describe('Capture', () => {
  describe('the header is the only way in to capturing', () => {
    it('has no note box and no capture button in the Inbox', async () => {
      const inbox = await showWorkspace([anItem('Buy milk')]);

      expect(within(inbox).queryByLabelText('Capture a note or to-do')).toBeNull();
      expect(within(inbox).queryByRole('button', { name: 'Capture' })).toBeNull();
    });
  });
});

describe('Suggestions', () => {
  describe('is named for what it is wherever a person meets it, and an item row has no entry for it', () => {
    it("opens the Inbox's own changes from the Inbox menu, in a window of the same name", async () => {
      const user = userEvent.setup();
      await showWorkspace([anItem('Buy milk')]);

      await user.click(screen.getByRole('button', { name: 'Actions for the Inbox' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Suggestions…' }));

      const dialog = await screen.findByRole('dialog', { name: 'Suggestions' });
      expect(await within(dialog).findByText('Read across ws-work')).toBeVisible();
      expect(within(dialog).getByRole('columnheader', { name: 'Item' })).toBeVisible();
    });
  });
});

describe('Dashboards', () => {
  describe('Find lands on an Item of the Inbox, focusing its row', () => {
    it('focuses the row asked for, outlined, and settles the request', async () => {
      await showWorkspace([anItem('Buy milk'), anItem('Call Ann')]);
      const row = screen.getByText('Call Ann').closest<HTMLElement>('[data-item-id]')!;

      act(() => askToLand({ itemId: row.getAttribute('data-item-id')!, place: { kind: 'inbox' }, focus: true }));

      expect(row).toHaveFocus();
      expect(row).toHaveAttribute('data-shown');
      act(() => forgetLanding());
    });
  });
});

describe('Triage', () => {
  describe('J and K, and the arrows, move the focus through the Inbox, the docked form following', () => {
    const atADesk = (desk: boolean) =>
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: desk, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const rowOfTitle = (title: string) => screen.getByText(title).closest<HTMLElement>('[data-item-row]')!;
    const idOf = (title: string) => rowOfTitle(title).getAttribute('data-item-id')!;

    beforeEach(() => {
      atADesk(true);
      held.presentation = 'centered';
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      held.presentation = 'centered';
      held.dashboards = [];
      held.panels = [];
    });

    it.each([
      { situation: 'J', key: 'j', from: 'Second', to: 'Third' },
      { situation: 'the down arrow', key: '{ArrowDown}', from: 'Second', to: 'Third' },
      { situation: 'K', key: 'k', from: 'Second', to: 'First' },
      { situation: 'the up arrow', key: '{ArrowUp}', from: 'Second', to: 'First' },
      { situation: 'J on the last row', key: 'j', from: 'Third', to: 'Third' },
      { situation: 'K on the first row', key: 'k', from: 'First', to: 'First' },
    ])('$situation moves the focus from $from to $to', async ({ key, from, to }) => {
      const user = userEvent.setup();
      await showWorkspace([anItem('First'), anItem('Second'), anItem('Third')]);
      act(() => rowOfTitle(from).focus());

      await user.keyboard(key);

      expect(rowOfTitle(to)).toHaveFocus();
    });

    it('steps from a group\'s last row to the first row under Other, the heading being no row', async () => {
      const panel = { id: 'p-falcon', tenantId: 'tenant', dashboardId: 'd-today', name: 'Falcon', kind: 'items', neverPropose: false, filter: null, sort: null, columns: null };
      held.dashboards = [{ id: 'd-today', tenantId: 'tenant', workspaceId: 'ws-work', name: 'Today' }];
      held.panels = [panel];
      const proposed = (title: string) => ({ ...anItem(title), filingSuggestions: [taskOn('p-falcon')] });
      const user = userEvent.setup();
      await showWorkspace([anItem('Loose'), proposed('Grouped one'), proposed('Grouped two')]);
      expect(screen.getByRole('heading', { name: /^Other/ })).toHaveTextContent('Other · 1');
      act(() => rowOfTitle('Grouped two').focus());

      await user.keyboard('{ArrowDown}');

      expect(rowOfTitle('Loose')).toHaveFocus();
    });

    it('does nothing in an empty Inbox', async () => {
      const user = userEvent.setup();
      await showWorkspace([]);

      await user.keyboard('j');

      expect(document.body).toHaveFocus();
    });

    it('shows the focused Item in a form docked open, keeping the keyboard on the row', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'anything', show });
      act(() => rowOfTitle('First').focus());

      await user.keyboard('j');

      expect(show).toHaveBeenCalledExactlyOnceWith(idOf('Second'), { keepFocus: true });
      expect(rowOfTitle('Second')).toHaveFocus();
    });

    it.each(['centered', 'docked'] as const)(
      'opens the form docked for this opening where none is open, the account centering or docking it (%s)',
      async (presentation) => {
        const user = userEvent.setup();
        const show = vi.fn();
        held.presentation = presentation;
        await showWorkspace([anItem('First'), anItem('Second')], [], { openId: null, show });
        act(() => rowOfTitle('First').focus());

        await user.keyboard('j');

        expect(show).toHaveBeenCalledExactlyOnceWith(idOf('Second'), { keepFocus: true });
        expect(rowOfTitle('Second')).toHaveFocus();
      },
    );

    it('leaves J to the keyboard in a field', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      const field = document.createElement('input');
      rowOfTitle('First').append(field);
      act(() => field.focus());

      await user.keyboard('j');

      expect(field).toHaveValue('j');
      expect(show).not.toHaveBeenCalled();
    });

    it('does nothing while a menu is open', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      document.body.append(menu);

      await user.keyboard('j');

      expect(show).not.toHaveBeenCalled();
      menu.remove();
    });

    it.each([
      { situation: 'the Item form docked beside the list', mark: 'data-docked-form', moves: true },
      { situation: 'a window', mark: 'data-other', moves: false },
    ])('with $situation open, the focus moves: $moves', async ({ mark, moves }) => {
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());
      const window = document.createElement('div');
      window.setAttribute('role', 'dialog');
      window.setAttribute(mark, '');
      document.body.append(window);

      await user.keyboard('j');

      expect(show).toHaveBeenCalledTimes(moves ? 1 : 0);
      window.remove();
    });

    it('adds no keys on a phone', async () => {
      atADesk(false);
      const user = userEvent.setup();
      const show = vi.fn();
      await showWorkspace([anItem('First'), anItem('Second')], [], { openId: 'x', show });
      act(() => rowOfTitle('First').focus());

      await user.keyboard('j');

      expect(rowOfTitle('First')).toHaveFocus();
      expect(show).not.toHaveBeenCalled();
    });
  });
});

describe('Onboarding', () => {
  describe('an empty Inbox offers connecting mail only at a desk, with nothing connected', () => {
    const atADesk = (desk: boolean) =>
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: desk, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    afterEach(() => {
      vi.unstubAllGlobals();
      held.checkable = [];
    });

    it.each([
      { situation: 'empty, nothing connected, at a desk', items: [] as string[], connected: false, desk: true, offered: true },
      { situation: 'a connection exists', items: [], connected: true, desk: true, offered: false },
      { situation: 'the Inbox holds an Item', items: ['Buy milk'], connected: false, desk: true, offered: false },
      { situation: 'a phone, which connects mail in its tour', items: [], connected: false, desk: false, offered: false },
    ])('$situation: offered $offered', async ({ items, connected, desk, offered }) => {
      atADesk(desk);
      held.checkable = connected ? [{ sourceAccountId: 'sa-1', name: 'Gmail · me@example.com' }] : [];
      await showWorkspace(items.map((title) => anItem(title)));

      if (offered) expect(await screen.findByRole('note', { name: 'Connect mail' })).toBeVisible();
      else {
        await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
        expect(screen.queryByRole('note', { name: 'Connect mail' })).toBeNull();
      }
    });
  });
});
