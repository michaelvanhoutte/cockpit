import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DigestPage } from '@cockpit/shared/digest';
import { hasCheck } from '../../../src/savedReads';
import ManageReadingDigest from '../../../src/components/ManageReadingDigest';

/**
 * F1: what Settings › Reading digest draws and what it asks to send ("Reading digest: there is nowhere to say what to read…",
 * issue 2445). What the server keeps, refuses and looks for is L2 (`apps/api/tests/integration/digest/`).
 */
const held = vi.hoisted(() => ({
  send: null as unknown as ReturnType<typeof vi.fn>,
  page: null as unknown as { current: unknown },
  look: null as unknown as ReturnType<typeof vi.fn<() => Promise<Response>>>,
  offline: false,
  goTo: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('../../../src/api/queries', () => ({
  useSendCommand: () => held.send,
  whyNotDone: (failure: unknown) => (failure instanceof Error ? failure.message : 'That could not be done.'),
}));
vi.mock('../../../src/api/client', () => ({
  api: {
    v1: {
      workspaces: {
        ':workspaceId': {
          digest: {
            $get: () => Promise.resolve(new Response(JSON.stringify(held.page.current))),
            look: { $post: () => held.look() },
          },
        },
      },
    },
  },
  refusal: (what: string, status: number) => new Error(`${what} failed: ${status}`),
}));
vi.mock('../../../src/offline', () => ({ useIsOffline: () => held.offline }));

const WS = 'ws-1';
const ID = (n: number) => `0190${String(n).padStart(4, '0')}-0000-7000-8000-000000000000`;

const aPage = (over: Partial<DigestPage> = {}): DigestPage => ({
  digest: null,
  panels: [{ panelId: 'panel-1', dashboardId: 'dash-1', label: 'Reading › Digest' }],
  dashboards: [{ dashboardId: 'dash-1', name: 'Home' }],
  mailboxes: [{ connectorId: 'gmail', externalAccountKey: 'a', connectorName: 'Gmail', account: 'newsletters@example.test', looking: false, failure: null }],
  sources: [
    { id: ID(1), name: 'The Weekly', address: 'weekly@example.test', account: 'newsletters@example.test', latestSubject: 'Agents in practice', latestAt: '2026-12-18T07:00:00.000Z', added: false },
    { id: ID(2), name: 'Daily Dev', address: 'daily@example.test', account: 'newsletters@example.test', latestSubject: null, latestAt: null, added: true },
  ],
  hasConnection: true,
  ...over,
});
const turnedOn = (over: Partial<NonNullable<DigestPage['digest']>> = {}): DigestPage['digest'] => ({
  wants: 'coding agents',
  most: 10,
  outside: 2,
  categories: [],
  panelId: 'panel-1',
  timeZone: 'Europe/Brussels',
  on: true,
  paused: null,
  ...over,
});

function open() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queries}>
      <ManageReadingDigest workspaceId={WS} picker={<span>picker</span>} />
    </QueryClientProvider>,
  );
  return queries;
}
const sent = () => held.send.mock.calls.map(([change]) => change as { name: string; payload: Record<string, unknown> });

beforeEach(() => {
  held.send = vi.fn(() => Promise.resolve({ ok: true, applied: true }));
  held.page = { current: aPage() };
  held.look = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  held.offline = false;
});
afterEach(() => vi.restoreAllMocks());

describe('Reading digest', () => {
  describe('Settings › Reading digest names what is missing beside a Turn on that waits', () => {
    it('says what to read comes first, then that a newsletter has to be added, then offers the first digest', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ sources: aPage().sources.map((one) => ({ ...one, added: false })) });
      open();
      const turnOn = await screen.findByRole('button', { name: 'Turn on' });

      expect(turnOn).toBeDisabled();
      expect(screen.getByText('Say what you want to read first')).toBeVisible();

      await user.type(screen.getByRole('textbox', { name: /What you want to read/ }), 'coding agents');
      expect(screen.getByText('Add a newsletter first')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Add The Weekly' }));
      expect(await screen.findByText('Makes a first digest from the last 7 days')).toBeVisible();
      expect(turnOn).toBeEnabled();
      expect(sent().map((one) => one.name)).toEqual(['set_newsletter_read']);
    });

    it('names the connector from the page, and lists each newsletter with its latest subject and an Add or Added toggle', async () => {
      open();

      const list = await screen.findByRole('list', { name: 'Newsletters' });
      expect(screen.getByText(/Found in this Workspace’s Gmail/)).toBeVisible();
      expect(within(list).getByText('Latest: Agents in practice')).toBeVisible();
      expect(within(list).getByRole('button', { name: 'Add The Weekly' })).toHaveTextContent('Add');
      expect(within(list).getByRole('button', { name: 'Added Daily Dev' })).toHaveTextContent('Added');
    });

    it('says a mailbox is being looked through, and what went wrong with one that failed', async () => {
      held.page.current = aPage({
        mailboxes: [{ connectorId: 'gmail', externalAccountKey: 'a', connectorName: 'Gmail', account: 'a@example.test', looking: true, failure: 'Connect again.' }],
      });
      open();

      expect(await screen.findByText('Looking through your mail…')).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent('Gmail, a@example.test: Connect again.');
    });
  });

  describe('Settings › Reading digest turns on with a Panel that is there, or a new one', () => {
    it('sends everything it holds with the Panel that was picked, and the new Panel first in the list before it is on', async () => {
      const user = userEvent.setup();
      open();
      const where = await screen.findByRole('combobox', { name: 'Put the stories on' });
      expect(within(where).getAllByRole('option').map((one) => one.textContent)).toEqual(['A new Panel named Digest', 'Reading › Digest']);

      await user.type(screen.getByRole('textbox', { name: /What you want to read/ }), '  coding agents ');
      await user.selectOptions(where, 'Reading › Digest');
      await user.click(screen.getByRole('button', { name: 'Turn on' }));

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({
        name: 'turn_on_digest',
        payload: { workspaceId: WS, wants: 'coding agents', most: 10, outside: 2, categories: [], panel: { kind: 'existing', panelId: 'panel-1' } },
      });
    });

    it('makes a new Dashboard for a new Panel when asked to, named Reading', async () => {
      const user = userEvent.setup();
      open();
      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), 'coding agents');
      await user.selectOptions(screen.getByRole('combobox', { name: 'on the Dashboard' }), 'A new Dashboard named Reading');
      await user.click(screen.getByRole('button', { name: 'Turn on' }));

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.payload.panel).toMatchObject({ kind: 'new-dashboard', dashboardName: 'Reading' });
    });
  });

  describe('Settings › Reading digest keeps each setting as it is finished, once it is on', () => {
    it('sends the words on leaving the box, alone', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      open();
      const box = await screen.findByRole('textbox', { name: /What you want to read/ });
      await user.clear(box);
      await user.type(box, 'rust');
      await user.tab();

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ name: 'set_digest_settings', payload: { wants: 'rust' } });
      expect(Object.keys(sent()[0]!.payload).sort()).toEqual(['commandId', 'issuedAt', 'wants', 'workspaceId']);
    });

    it('lowers the second number with the first when the first goes under it', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn({ most: 10, outside: 4 }) });
      open();
      const most = await screen.findByRole('spinbutton', { name: 'Stories a day' });
      await user.clear(most);
      await user.type(most, '3');
      await user.tab();

      expect(screen.getByRole('spinbutton', { name: 'A little outside what you wrote' })).toHaveValue(3);
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.payload).toMatchObject({ most: 3 });
    });

    it('offers a new Panel after the Panels that are there, and makes it on Make Panel', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      open();
      const where = await screen.findByRole('combobox', { name: 'Put the stories on' });
      expect(within(where).getAllByRole('option').map((one) => one.textContent)).toEqual(['Reading › Digest', 'A new Panel named Digest']);

      await user.selectOptions(where, 'A new Panel named Digest');
      expect(sent()).toHaveLength(0);
      await user.click(screen.getByRole('button', { name: 'Make Panel' }));

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.payload.panel).toMatchObject({ kind: 'new', dashboardId: 'dash-1' });
    });

    it('turns off from the status line', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      open();
      await user.click(await screen.findByRole('button', { name: 'Turn off' }));

      await waitFor(() => expect(sent().map((one) => one.name)).toEqual(['turn_off_digest']));
    });

    it('says the Panel was deleted, and asks for another', async () => {
      held.page.current = aPage({ digest: turnedOn({ panelId: null, paused: 'panel-deleted' }), panels: [] });
      open();

      expect(await screen.findByText('The Panel was deleted. Choose another.')).toBeVisible();
    });
  });

  describe('Settings › Reading digest is not there without a mailbox or a connection', () => {
    it('points to Connections where the Workspace has none', async () => {
      held.page.current = aPage({ hasConnection: false, mailboxes: [], sources: [] });
      open();

      expect(await screen.findByRole('button', { name: 'Connections' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
    });

    it('says it needs a connection while offline, and asks nothing', async () => {
      held.offline = true;
      open();

      expect(await screen.findByText(/needs a connection/)).toBeVisible();
      expect(held.look).not.toHaveBeenCalled();
    });

    it('asks for a look through the mailboxes when it opens', async () => {
      open();
      await screen.findByRole('button', { name: 'Turn on' });

      expect(held.look).toHaveBeenCalledTimes(1);
    });
  });

  describe('Settings › Reading digest keeps nothing of the page on the device', () => {
    it('has no saved-read check for the page or for whether it is offered', () => {
      expect(hasCheck(['digest', WS])).toBe(false);
      expect(hasCheck(['digest-offered'])).toBe(false);
    });
  });
});
