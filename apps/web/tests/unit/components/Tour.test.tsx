import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SettledGuide, WorkspaceSnapshot } from '@cockpit/shared';
import { Tour } from '../../../src/tour/Tour';
import { stand } from '../../../src/offline';

/**
 * F1: when the core tour is drawn, what finishing or skipping it sends, and what two tabs do
 * ("Getting started: a new account on a computer is left to read the written guide…", issue
 * 2192). The checks behind each step are `tests/unit/tour/theTour.test.ts`; the walk through
 * every step against a real store, a real sign-in trip and the mail stub is
 * `tests/e2e/getting-started.test.ts`.
 */
const held = vi.hoisted(() => ({
  data: undefined as unknown,
  send: null as unknown as ReturnType<typeof vi.fn>,
  forget: null as unknown as ReturnType<typeof vi.fn<() => void>>,
  navigate: null as unknown as ReturnType<typeof vi.fn>,
  path: '/w/ws',
  connectors: [
    { id: 'gmail', displayName: 'Gmail', choice: { question: 'Bring in conversations', options: [{ value: 'label', label: 'L' }, { value: 'star', label: 'S' }] }, names: { noun: 'label', example: 'x' }, pulled: true },
    { id: 'outlook', displayName: 'Outlook', choice: { question: 'Bring in messages', options: [{ value: 'flag', label: 'F' }, { value: 'category', label: 'C' }] }, names: { noun: 'category', example: 'x' }, pulled: true, asksOwnAlias: true },
  ] as unknown[],
  accounts: [] as unknown[],
  /** The read of the Workspace's connections: landed, still on its way, or failed. */
  accountsRead: 'read' as 'read' | 'pending' | 'failed',
  leaveFor: null as unknown as ReturnType<typeof vi.fn<(path: string) => void>>,
}));

vi.mock('../../../src/api/useSnapshot', () => ({ useSnapshot: () => ({ data: held.data }) }));
vi.mock('../../../src/api/queries', () => ({ useSendCommand: () => held.send }));
vi.mock('../../../src/undo', () => ({ forgetWhatJustHappened: () => held.forget() }));
// The mail card reads the connectors and the connections the Workspace has, and leaves for the sign-in by a whole-page navigation.
vi.mock('../../../src/connectTrip', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/connectTrip')>()),
  fetchRegisteredConnectors: () => Promise.resolve({ connectors: held.connectors }),
  leaveFor: (path: string) => held.leaveFor(path),
}));
vi.mock('../../../src/api/sourceAccounts', () => ({
  useSourceAccounts: () => (held.accountsRead === 'read' ? { data: { sourceAccounts: held.accounts } } : { isError: held.accountsRead === 'failed' }),
}));
// Only the phone's first run goes from page to page; the router itself is the shell's.
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => held.navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) => select({ location: { pathname: held.path } }),
}));

const MAIL_CONNECTORS = held.connectors;
/** A trip the first run started and has not come back from. */
const A_TRIP = JSON.stringify({ connectorId: 'gmail', choice: 'star', at: 0 });
const ACCOUNT = 'user-1';
const SETTLED: SettledGuide = { name: 'core', how: 'finished', settledAt: '2026-12-01T09:00:00.000Z' };

function workspace(guides: SettledGuide[] | undefined, extra: { items?: unknown[] } = {}): WorkspaceSnapshot {
  return {
    items: extra.items ?? [],
    panels: [{ id: 'p1', name: 'Panel 1', kind: 'items' }],
    filings: [],
    children: [],
    ...(guides ? { guides } : {}),
  } as unknown as WorkspaceSnapshot;
}

/** The first run on a phone, as the shell draws it: with a query client for the mail card, and the trip's way back where there is one. */
function phoneTour(over: { back?: React.ComponentProps<typeof Tour>['back']; onBackTaken?: () => void; guest?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const drawn = () => (
    <QueryClientProvider client={client}>
      <Tour workspaceId="ws" account={ACCOUNT} guest={over.guest ?? false} phone back={over.back ?? null} onBackTaken={over.onBackTaken ?? (() => {})} openConnections={() => {}} />
    </QueryClientProvider>
  );
  held.data = workspace([]);
  const view = render(drawn());
  return { ...view, again: () => view.rerender(drawn()) };
}

function open(guides: SettledGuide[] | undefined, over: { guest?: boolean; phone?: boolean } = {}) {
  held.data = workspace(guides);
  const view = render(<Tour workspaceId="ws" account={ACCOUNT} guest={over.guest ?? false} phone={over.phone ?? false} openConnections={() => {}} />);
  return {
    /** What this tab holds once another tab's settle has been read. */
    readBack: (now: SettledGuide[]) => {
      held.data = workspace(now);
      view.rerender(<Tour workspaceId="ws" account={ACCOUNT} guest={over.guest ?? false} phone={over.phone ?? false} openConnections={() => {}} />);
    },
    unmount: view.unmount,
  };
}

/** The tab's own session storage, as a reload keeps it. */
function leftAt(step: string, ctx: Record<string, unknown> = {}, replayed = false) {
  sessionStorage.setItem(
    `cockpit-tour:${ACCOUNT}`,
    JSON.stringify({
      workspaceId: 'ws',
      step,
      replayed,
      ctx: {
        baseItems: [],
        basePanels: ['p1'],
        newItemId: null,
        secondItemId: null,
        ignored: [],
        newPanelId: null,
        panelName: 'Home',
        since: 0,
        readTimedOut: false,
        otherPanelName: 'Panel 1',
        mailIds: [],
        mailSince: null,
        settingsSeen: false,
        mailConnector: null,
        mailMark: null,
        mailNotConnected: false,
        mailRefused: null,
        skipMail: false,
        noMail: false,
        ...ctx,
      },
    }),
  );
}

const sent = () => held.send.mock.calls.map(([change]) => change as { name: string; payload: Record<string, unknown> });
const tour = () => screen.queryByRole('region', { name: /./ });

// The tour is a chunk the page fetches when it is about to start (`Tour.tsx`): fetched once here, so the walks below read it as the
// page does once it has it.
beforeAll(async () => {
  held.data = workspace([]);
  const warm = render(<Tour workspaceId="ws" account="warm-up" guest={false} openConnections={() => {}} />);
  await screen.findByRole('region', { name: 'Welcome to Cockpit' });
  warm.unmount();
  const warmPhone = render(<Tour workspaceId="ws" account="warm-up" guest={false} phone openConnections={() => {}} />);
  await screen.findByRole('region', { name: 'Welcome to Cockpit' });
  warmPhone.unmount();
  sessionStorage.clear();
});

beforeEach(() => {
  held.navigate = vi.fn();
  held.leaveFor = vi.fn();
  held.connectors = MAIL_CONNECTORS;
  held.accounts = [];
  held.accountsRead = 'read';
  held.path = '/w/ws';
  held.send = vi.fn(() => Promise.resolve({ ok: true, applied: true }));
  held.forget = vi.fn();
  sessionStorage.clear();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  stand({ found: false });
  vi.useRealTimers();
});

describe('Onboarding', () => {
  describe('the core tour starts by itself exactly where its account has not settled it', () => {
    it('opens on the welcome for an account with no core guide settled', async () => {
      open([]);

      expect(await screen.findByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
      expect(screen.getByText(/A reply you owe is in your mail/)).toBeVisible();
      expect(screen.getByText(/then your mail: three minutes\./)).toBeVisible();
    });

    it('starts nothing for an account that settled it, and ? offers it again', async () => {
      const user = userEvent.setup();
      open([SETTLED]);

      expect(tour()).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Tours' }));
      await user.click(screen.getByRole('button', { name: /Getting started/ }));
      expect(screen.getByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
    });

    it('starts nothing from a copy that says nothing about guides', () => {
      open(undefined);

      expect(tour()).toBeNull();
    });
  });

  describe('the tour keeps its place across leaving the page', () => {
    it('is back on the mail step after the page reloads there', () => {
      leftAt('mail');
      open([]);

      expect(screen.getByRole('region', { name: 'Now bring your mail in' })).toBeVisible();
    });

    it('starts again at Welcome when ? is pressed mid-way, not at the step it had saved', async () => {
      const user = userEvent.setup();
      leftAt('capture');
      open([]);
      expect(await screen.findByRole('region', { name: 'Capture a note' })).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Tours' }));
      await user.click(screen.getByRole('button', { name: /Getting started/ }));

      expect(await screen.findByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
    });

    it('does not carry what it noticed on one Workspace over to another', () => {
      leftAt('mail');
      held.data = workspace([]);
      render(<Tour workspaceId="other-ws" account={ACCOUNT} guest={false} openConnections={() => {}} />);

      expect(screen.getByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
    });

    it('closes Capture once it has the note, so the reading is what is on screen', async () => {
      leftAt('capture', { basePanels: ['p1'] });
      held.data = workspace([], { items: [{ id: 'note-1', source: 'internal' }] });
      const escapes = vi.fn();
      const count = (event: KeyboardEvent) => event.key === 'Escape' && escapes();
      window.addEventListener('keydown', count);
      try {
        render(<Tour workspaceId="ws" account={ACCOUNT} guest={false} openConnections={() => {}} />);
        // Not inside the render that noticed the note, whose own commit may be putting Capture's Escape back up.
        expect(escapes).not.toHaveBeenCalled();

        await waitFor(() => expect(escapes).toHaveBeenCalledTimes(1));
      } finally {
        window.removeEventListener('keydown', count);
      }
    });

    it('starts again at Welcome when the step it was left on no longer exists', () => {
      leftAt('a-step-a-deploy-removed');
      open([]);

      expect(screen.getByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
    });
  });

  describe('finishing or skipping settles the guide once, takes away the practice notes and their Undo, and leaves filed mail alone', () => {
    it('settles finished, dismisses both practice notes, and clears the Undo, as one burst', async () => {
      const user = userEvent.setup();
      leftAt('end', { newItemId: 'note-1', secondItemId: 'note-2', mailIds: ['mail-1'] });
      held.data = workspace([], {
        items: [
          { id: 'note-1', source: 'internal' },
          { id: 'note-2', source: 'internal' },
          { id: 'mail-1', source: 'gmail' },
        ],
      });
      render(<Tour workspaceId="ws" account={ACCOUNT} guest={false} openConnections={() => {}} />);

      await user.click(screen.getByRole('button', { name: 'Let’s go' }));

      const changes = sent();
      expect(changes.map((change) => change.name)).toEqual(['settle_guide', 'set_dismissed', 'set_dismissed']);
      expect(changes[0]!.payload).toMatchObject({ name: 'core', how: 'finished', workspaceId: 'account' });
      expect(changes.slice(1).map((change) => change.payload.itemId)).toEqual(['note-1', 'note-2']);
      expect(held.forget).toHaveBeenCalled();
      expect(tour()).toBeNull();
      expect(sessionStorage.getItem(`cockpit-tour:${ACCOUNT}`)).toBeNull();
    });

    it('settles skipped after the first note, and dismisses only that note', async () => {
      const user = userEvent.setup();
      leftAt('reading', { newItemId: 'note-1' });
      held.data = workspace([], { items: [{ id: 'note-1', source: 'internal' }] });
      render(<Tour workspaceId="ws" account={ACCOUNT} guest={false} openConnections={() => {}} />);

      await user.click(screen.getByRole('button', { name: 'Skip tour' }));

      expect(sent().map((change) => [change.name, change.payload.how ?? change.payload.itemId])).toEqual([
        ['settle_guide', 'skipped'],
        ['set_dismissed', 'note-1'],
      ]);
    });

    it('sends nothing to settle for the guest, and remembers the tour in this browser', async () => {
      const user = userEvent.setup();
      const view = open([], { guest: true });

      await user.click(screen.getByRole('button', { name: 'Skip tour' }));

      expect(sent().filter((change) => change.name === 'settle_guide')).toEqual([]);
      view.unmount();
      open([], { guest: true });
      expect(tour()).toBeNull();
    });

    it('settles nothing again when the tour was offered from ? on an account that has settled it, and still takes the notes away', async () => {
      const user = userEvent.setup();
      leftAt('end', { newItemId: 'note-1' }, true);
      held.data = workspace([SETTLED], { items: [{ id: 'note-1', source: 'internal' }] });
      render(<Tour workspaceId="ws" account={ACCOUNT} guest={false} openConnections={() => {}} />);

      await user.click(screen.getByRole('button', { name: 'Let’s go' }));

      expect(sent().map((change) => change.name)).toEqual(['set_dismissed']);
    });
  });

  describe('the tour steps back while a row is dragged, and is whole again when the drag ends however it ends', () => {
    it('is faded while dragging and back when the drop was stopped by the list it landed on', () => {
      open([]);
      const row = document.createElement('div');
      const list = document.createElement('div');
      list.addEventListener('drop', (event) => event.stopPropagation());
      list.append(row);
      document.body.append(list);
      const bubble = screen.getByRole('region', { name: 'Welcome to Cockpit' });

      act(() => void row.dispatchEvent(new Event('dragstart', { bubbles: true })));
      expect(bubble.style.opacity).toBe('0.25');
      act(() => void row.dispatchEvent(new Event('drop', { bubbles: true })));

      expect(bubble.style.opacity).toBe('1');
      list.remove();
    });

    it('is back when the dragged row has left the page and its drag end reached nobody', () => {
      open([]);
      const row = document.createElement('div');
      document.body.append(row);
      const bubble = screen.getByRole('region', { name: 'Welcome to Cockpit' });

      act(() => void row.dispatchEvent(new Event('dragstart', { bubbles: true })));
      row.remove();
      act(() => void row.dispatchEvent(new Event('dragend', { bubbles: true })));
      expect(bubble.style.opacity).toBe('0.25');
      act(() => void document.body.dispatchEvent(new Event('pointermove', { bubbles: true })));

      expect(bubble.style.opacity).toBe('1');
    });
  });

  describe('two tabs of one new account', () => {
    it('closes this tour when the other tab finishes while this one is at Welcome', () => {
      const view = open([]);
      expect(screen.getByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();

      act(() => view.readBack([SETTLED]));

      expect(tour()).toBeNull();
      expect(sent()).toEqual([]);
    });

    it('carries on to its end when the other tab finishes while this one is past Welcome', () => {
      leftAt('capture');
      const view = open([]);

      act(() => view.readBack([SETTLED]));

      expect(screen.getByRole('region', { name: 'Capture a note' })).toBeVisible();
    });
  });

  describe('a finish or skip the server was not told of is kept on the device and sent once it can be', () => {
    const marker = () => localStorage.getItem(`cockpit-tour-settle:${ACCOUNT}`);
    const keep = (how: string) => localStorage.setItem(`cockpit-tour-settle:${ACCOUNT}`, JSON.stringify({ how, at: '2026-12-07T09:00:00.000Z' }));
    const settles = () => sent().filter((change) => change.name === 'settle_guide');

    it('starts nothing on the next open when the finish could not be sent', async () => {
      const user = userEvent.setup();
      held.send = vi.fn(() => Promise.reject(new Error('offline')));
      leftAt('end');
      const first = open([]);
      await user.click(screen.getByRole('button', { name: 'Let’s go' }));
      first.unmount();
      expect(marker()).not.toBeNull();

      open([]);

      expect(tour()).toBeNull();
    });

    it('sends one settle with the kept finish or skip when reopened online with no core row', () => {
      keep('skipped');
      const view = open([]);
      act(() => view.readBack([]));

      expect(settles().map((change) => change.payload)).toHaveLength(1);
      expect(settles()[0]!.payload).toMatchObject({ name: 'core', how: 'skipped', workspaceId: 'account' });
      expect(tour()).toBeNull();
    });

    it('sends nothing while offline, and sends once the app is back', () => {
      keep('finished');
      stand({ found: true });
      open([]);
      expect(settles()).toEqual([]);

      act(() => stand({ found: false }));

      expect(settles()).toHaveLength(1);
    });

    it('sends the finish made offline once the app is back, in the same mount', async () => {
      const user = userEvent.setup();
      held.send = vi.fn(() => Promise.reject(new Error('offline')));
      stand({ found: true });
      leftAt('end');
      open([]);
      await user.click(screen.getByRole('button', { name: 'Let’s go' }));
      expect(settles()).toHaveLength(1);
      held.send = vi.fn(() => Promise.resolve({ ok: true, applied: true }));

      act(() => stand({ found: false }));

      expect(settles()).toHaveLength(1);
      expect(settles()[0]!.payload).toMatchObject({ how: 'finished' });
    });

    it('takes the marker away when a copy carries the core row, and sends nothing', () => {
      keep('finished');

      open([SETTLED]);

      expect(marker()).toBeNull();
      expect(settles()).toEqual([]);
    });

    it('keeps the marker until the server has answered the settle', async () => {
      let answer!: (value: unknown) => void;
      held.send = vi.fn(() => new Promise((resolve) => (answer = resolve)));
      keep('finished');
      const view = open([]);
      act(() => view.readBack([SETTLED]));
      expect(marker()).not.toBeNull();

      await act(async () => answer({ ok: true }));

      expect(marker()).toBeNull();
    });

    it('leaves the guest as it was: nothing sent, nothing kept but the browser memory', async () => {
      const user = userEvent.setup();
      leftAt('end');
      open([], { guest: true });
      await user.click(screen.getByRole('button', { name: 'Let’s go' }));

      expect(settles()).toEqual([]);
      expect(marker()).toBeNull();
    });
  });

  describe('the first run on a phone is the same guide, so one device settling it settles every device', () => {
    it('starts on a phone for an account with no core guide settled, and a card offers the first step', async () => {
      open([], { phone: true });

      const card = await screen.findByRole('region', { name: 'Welcome to Cockpit' });
      expect(card).toBeVisible();
      expect(screen.getByText(/Your mail, your chats, your head/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Show me →' })).toBeVisible();
    });

    it('starts nothing on a phone for an account that settled it on a computer, and the profile menu offers it again', async () => {
      held.data = workspace([SETTLED]);
      const phoneTour = (askedFor: number) => <Tour workspaceId="ws" account={ACCOUNT} guest={false} phone askedFor={askedFor} openConnections={() => {}} />;
      const view = render(phoneTour(0));
      expect(tour()).toBeNull();

      view.rerender(phoneTour(1));

      expect(await screen.findByRole('region', { name: 'Welcome to Cockpit' })).toBeVisible();
    });

    it('does not offer it again when a Workspace change remounts it with the menu’s count already raised', () => {
      held.data = workspace([SETTLED]);

      render(<Tour workspaceId="ws" account={ACCOUNT} guest={false} phone askedFor={3} openConnections={() => {}} />);

      expect(tour()).toBeNull();
    });

    it('settles the same core guide on a phone, finished or skipped, and sends no dismissal', async () => {
      const user = userEvent.setup();
      leftAt('end');
      open([], { phone: true });

      await user.click(screen.getByRole('button', { name: 'Let’s go' }));

      expect(sent().map((change) => [change.name, change.payload.name, change.payload.how])).toEqual([['settle_guide', 'core', 'finished']]);
      expect(tour()).toBeNull();
      expect(sessionStorage.getItem(`cockpit-tour:${ACCOUNT}`)).toBeNull();
    });

    it('settles skipped from the first card', async () => {
      const user = userEvent.setup();
      open([], { phone: true });

      await user.click(await screen.findByRole('button', { name: 'Skip' }));

      expect(sent().map((change) => [change.name, change.payload.how])).toEqual([['settle_guide', 'skipped']]);
    });

    it('is back on the mail step after the page reloads there', async () => {
      leftAt('mail');
      phoneTour();

      expect(screen.getByRole('region', { name: 'Bring your mail in' })).toBeVisible();
    });

    it('asks for the mail in the card itself: Connect Gmail, Connect Outlook and Not now, and nothing that opens Settings', async () => {
      leftAt('mail');
      phoneTour();

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      await waitFor(() => expect(within(card).getByRole('button', { name: 'Connect Gmail' })).toBeEnabled());
      expect(within(card).getByRole('button', { name: 'Connect Outlook' })).toBeEnabled();
      expect(within(card).getByRole('button', { name: 'Not now' })).toBeVisible();
      expect(within(card).getByText(/Every mail you star in Gmail or flag in Outlook turns up here/)).toBeVisible();
      expect(within(card).queryByRole('button', { name: /Connect Gmail or Outlook/ })).toBeNull();
    });

    it.each([
      { button: 'Connect Gmail', id: 'gmail', answers: 'choice=star&filesByName=false&dueInDays=none' },
      { button: 'Connect Outlook', id: 'outlook', answers: 'choice=flag&filesByName=false&dueInDays=none&ownAlias=none' },
    ])('$button leaves for the sign-in following the mark its words name, and keeps the trip to come back to the first run', async ({ button, id, answers }) => {
      const user = userEvent.setup();
      leftAt('mail');
      phoneTour();

      await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: button }));

      expect(held.leaveFor).toHaveBeenCalledWith(`/v1/workspaces/ws/connections/${id}/connect?${answers}`);
      expect(JSON.parse(sessionStorage.getItem('cockpit-tour-trip')!)).toMatchObject({ connectorId: id, choice: id === 'gmail' ? 'star' : 'flag' });
    });

    it('says a connection the account already has, and offers Next beside connecting the other', async () => {
      const user = userEvent.setup();
      held.accounts = [{ id: 'sa-1', connectorId: 'gmail', follows: 'label' }];
      leftAt('mail');
      phoneTour();

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      expect(await within(card).findByText('Gmail is already connected.')).toBeVisible();
      expect(within(card).queryByRole('button', { name: 'Connect Gmail' })).toBeNull();
      expect(within(card).getByRole('button', { name: 'Connect Outlook' })).toBeVisible();
      expect(within(card).queryByRole('button', { name: 'Not now' })).toBeNull();

      await user.click(within(card).getByRole('button', { name: 'Next →' }));

      expect(await screen.findByRole('region', { name: 'Your mail, in Cockpit' })).toHaveTextContent('Gmail is connected. Label a mail Cockpit in Gmail');
    });

    it('lands on the step after connecting when the trip comes back connected, with Next at once and what to mark', async () => {
      const taken = vi.fn();
      leftAt('mail');
      phoneTour({ back: { connectorId: 'gmail', choice: 'star', at: 0, outcome: 'connected' }, onBackTaken: taken });

      const card = await screen.findByRole('region', { name: 'Your mail, in Cockpit' }, { timeout: 3000 });

      expect(taken).toHaveBeenCalled();
      expect(card).toHaveTextContent('Gmail is connected. Star a mail in Gmail and it turns up here within a few minutes. Finish it here and the star comes off there.');
      expect(within(card).getByRole('button', { name: 'Next →' })).toBeVisible();
    });

    it('says the mail has come, on the card that was telling what to mark, once some turns up while it is up', async () => {
      leftAt('arriving', { mailConnector: 'gmail', mailMark: 'star' });
      const view = phoneTour();
      const card = screen.getByRole('region', { name: 'Your mail, in Cockpit' });
      expect(card).toHaveTextContent('Star a mail in Gmail');
      expect(within(card).getByRole('button', { name: 'Next →' })).toBeVisible();

      held.data = workspace([], { items: [{ id: 'mail-1', source: 'gmail' }] });
      view.again();

      // Noticed on the render, drawn on the next tick of the card's clock.
      await waitFor(() => expect(screen.getByRole('region', { name: 'Your mail, in Cockpit' })).toHaveTextContent('This came from your mail'));
    });

    it('stays on the mail step and says it did not connect when the trip comes back refused, with the buttons still there', async () => {
      leftAt('mail');
      phoneTour({ back: { connectorId: 'outlook', choice: 'flag', at: 0, outcome: 'refused' } });

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      expect(await within(card).findByRole('alert')).toHaveTextContent('That did not connect.');
      expect(within(card).getByRole('button', { name: 'Connect Gmail' })).toBeVisible();
      expect(within(card).getByRole('button', { name: 'Connect Outlook' })).toBeVisible();
      expect(within(card).getByRole('button', { name: 'Not now' })).toBeVisible();
    });

    it('says why in the connector’s own sentence where the refusal came with a code, as Settings does', async () => {
      held.connectors = [...MAIL_CONNECTORS.slice(0, 1), { ...(MAIL_CONNECTORS[1] as object), refusals: { 'personal-account': 'Use a work or school account.' } }];
      leftAt('mail');
      phoneTour({ back: { connectorId: 'outlook', choice: 'flag', at: 0, outcome: 'refused', because: { connectorId: 'outlook', code: 'personal-account' } } });

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('Use a work or school account.'));
      expect(within(card).getByRole('alert')).not.toHaveTextContent('That did not connect.');
    });

    it('offers only the mailboxes this environment can connect', async () => {
      held.connectors = MAIL_CONNECTORS.slice(0, 1);
      leftAt('mail');
      phoneTour();

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      await waitFor(() => expect(within(card).getByRole('button', { name: 'Connect Gmail' })).toBeEnabled());
      expect(within(card).queryByRole('button', { name: 'Connect Outlook' })).toBeNull();
      expect(within(card).getByRole('button', { name: 'Not now' })).toBeVisible();
    });

    it('Not now drops a trip started and given up, so a later Connect in Settings is not taken for the first run’s', async () => {
      const user = userEvent.setup();
      sessionStorage.setItem('cockpit-tour-trip', A_TRIP);
      leftAt('mail');
      phoneTour();

      await user.click(screen.getByRole('button', { name: 'Not now' }));

      expect(sessionStorage.getItem('cockpit-tour-trip')).toBeNull();
    });

    it('Skip drops it too', async () => {
      const user = userEvent.setup();
      sessionStorage.setItem('cockpit-tour-trip', A_TRIP);
      leftAt('mail');
      phoneTour();

      await user.click(screen.getByRole('button', { name: 'Skip' }));

      expect(sessionStorage.getItem('cockpit-tour-trip')).toBeNull();
    });

    it('keeps no refusal said before once Connect is pressed again, so a try given up with Back is not told it', async () => {
      const user = userEvent.setup();
      leftAt('mail', { mailNotConnected: true, mailRefused: { connectorId: 'outlook', code: 'personal-account' } });
      phoneTour();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Gmail' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Connect Gmail' }));

      const kept = JSON.parse(sessionStorage.getItem(`cockpit-tour:${ACCOUNT}`)!) as { ctx: { mailNotConnected: boolean; mailRefused: unknown } };
      expect(kept.ctx).toMatchObject({ mailNotConnected: false, mailRefused: null });
    });

    it('offers no Connect until the connections are read, since one already connected is said and not offered again', async () => {
      held.accountsRead = 'pending';
      leftAt('mail');
      const view = phoneTour();

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      // The connectors have landed once the card would otherwise have enabled its buttons.
      await act(async () => {
        await Promise.resolve();
      });
      view.again();
      expect(within(card).getByRole('button', { name: 'Connect Gmail' })).toBeDisabled();
      expect(within(card).getByRole('button', { name: 'Not now' })).toBeEnabled();
    });

    it('says mail cannot be connected now where the connections could not be read, and leaves Not now', async () => {
      held.accountsRead = 'failed';
      leftAt('mail');
      phoneTour();

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      expect(within(card).getByRole('alert')).toHaveTextContent('Mail cannot be connected right now.');
      expect(within(card).queryByRole('button', { name: /Connect/ })).toBeNull();
      expect(within(card).getByRole('button', { name: 'Not now' })).toBeVisible();
    });

    it('offers the guest no Connect, since it connects nothing, and Not now', async () => {
      leftAt('mail');
      phoneTour({ guest: true });

      const card = screen.getByRole('region', { name: 'Bring your mail in' });
      expect(within(card).getByText('Sign in with Google to connect your own.')).toBeVisible();
      expect(within(card).queryByRole('button', { name: /Connect/ })).toBeNull();
    });

    it('goes to the page a step happens on when the step opens, and nowhere on a computer', () => {
      leftAt('capture');
      open([], { phone: true });
      expect(held.navigate).toHaveBeenCalledWith({ to: '/capture' });

      held.navigate = vi.fn();
      cleanup();
      leftAt('capture');
      open([]);
      expect(held.navigate).not.toHaveBeenCalled();
    });

    it('keeps the guest’s first run in this browser, and sends nothing', async () => {
      const user = userEvent.setup();
      const view = open([], { guest: true, phone: true });

      await user.click(await screen.findByRole('button', { name: 'Skip' }));

      expect(sent()).toEqual([]);
      view.unmount();
      open([], { guest: true, phone: true });
      expect(tour()).toBeNull();
    });

    it('keeps a finish made offline on the device and sends it once back, as on a computer', async () => {
      const user = userEvent.setup();
      held.send = vi.fn(() => Promise.reject(new Error('offline')));
      stand({ found: true });
      leftAt('end');
      open([], { phone: true });
      await user.click(screen.getByRole('button', { name: 'Let’s go' }));
      expect(localStorage.getItem(`cockpit-tour-settle:${ACCOUNT}`)).not.toBeNull();
      held.send = vi.fn(() => Promise.resolve({ ok: true, applied: true }));

      act(() => stand({ found: false }));

      expect(sent().filter((change) => change.name === 'settle_guide')).toHaveLength(1);
    });

    it('has no floating ? button of its own, since it would sit over the last row’s actions', () => {
      open([SETTLED], { phone: true });

      expect(screen.queryByRole('button', { name: 'Tours' })).toBeNull();
    });
  });
});
