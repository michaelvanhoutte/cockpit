import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DigestPage, DigestPlace } from '@cockpit/shared/digest';
import { hasCheck } from '../../../src/savedReads';
import ManageReadingDigest, { lastDigestLine, placeLine } from '../../../src/components/ManageReadingDigest';

/**
 * F1: what Settings › Reading digest draws and what it asks to send ("Reading digest: there is nowhere to say what to read…",
 * issue 2445). What the server keeps, refuses and looks for is L2 (`apps/api/tests/integration/digest/`).
 */
const held = vi.hoisted(() => ({
  send: null as unknown as ReturnType<typeof vi.fn>,
  page: null as unknown as { current: unknown },
  look: null as unknown as ReturnType<typeof vi.fn<() => Promise<Response>>>,
  add: null as unknown as ReturnType<typeof vi.fn<(address: string) => Promise<Response>>>,
  suggest: null as unknown as ReturnType<typeof vi.fn<(words: string) => Promise<Response>>>,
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
            places: { $post: ({ json }: { json: { address: string } }) => held.add(json.address) },
            'suggest-places': { $post: ({ json }: { json: { words: string } }) => held.suggest(json.words) },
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
  places: [],
  hasConnection: true,
  canRead: true,
  ...over,
});
const turnedOn = (over: Partial<NonNullable<DigestPage['digest']>> = {}): DigestPage['digest'] => ({
  wants: 'coding agents',
  most: 10,
  outside: 2,
  categories: [],
  panelId: 'panel-1',
  // This device's own, so opening the page has no zone to send.
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  on: true,
  paused: null,
  last: null,
  ...over,
});

const aPlace = (over: Partial<DigestPlace> = {}): DigestPlace => ({ id: ID(50), name: 'Secnotes', address: 'https://secnotes.example/feed.xml', latestSubject: 'Hidden text in a pull request', latestAt: '2026-12-19T09:00:00.000Z', unreadable: false, ...over });

function open() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (workspaceId: string) => (
    <QueryClientProvider client={queries}>
      <ManageReadingDigest workspaceId={workspaceId} picker={<span>picker</span>} />
    </QueryClientProvider>
  );
  const view = render(page(WS));
  return { queries, unmount: view.unmount, switchTo: (workspaceId: string) => view.rerender(page(workspaceId)) };
}
const sent = () => held.send.mock.calls.map(([change]) => change as { name: string; payload: Record<string, unknown> });

beforeEach(() => {
  held.send = vi.fn(() => Promise.resolve({ ok: true, applied: true }));
  held.page = { current: aPage() };
  held.look = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  held.add = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  held.suggest = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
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
      expect(screen.getByText('Add a place or a newsletter first')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Add The Weekly' }));
      expect(await screen.findByText('Makes a first digest from the last 7 days')).toBeVisible();
      expect(turnOn).toBeEnabled();
      expect(sent().map((one) => one.name)).toEqual(['set_newsletter_read']);
    });

    it('says a Panel has to be chosen where the one it had is gone and the digest is off', async () => {
      held.page.current = aPage({ digest: turnedOn({ on: false, panelId: null }), panels: [] });
      open();

      expect(await screen.findByText('Choose a Panel first')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
      expect(screen.queryByText('Makes a first digest from the last 7 days')).toBeNull();
    });

    it('names the connector from the page, and lists each newsletter with its latest subject and an Add or Added toggle', async () => {
      open();

      const list = await screen.findByRole('list', { name: 'Newsletters' });
      expect(screen.getByText(/Found in this Workspace’s Gmail/)).toBeVisible();
      expect(within(list).getByText('Latest: Agents in practice')).toBeVisible();
      expect(within(list).getByRole('button', { name: 'Add The Weekly' })).toHaveTextContent('Add');
      expect(within(list).getByRole('button', { name: 'Added Daily Dev' })).toHaveTextContent('Added');
      // An added newsletter's button is solid, as drawn, not a tint.
      expect(within(list).getByRole('button', { name: 'Added Daily Dev' })).toHaveClass('bg-accent');
      expect(within(list).getByRole('button', { name: 'Add The Weekly' })).not.toHaveClass('bg-accent');
    });

    it('says nothing was found only once the look is answered, and not beside a mailbox that failed', async () => {
      let answer: (reply: Response) => void = () => undefined;
      held.look.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
      held.page.current = aPage({ sources: [] });
      open();

      expect(await screen.findByText('Looking through your mail…')).toBeVisible();
      expect(screen.queryByText(/No newsletters were found/)).toBeNull();
      answer(new Response('{}', { status: 200 }));
      expect(await screen.findByText('No newsletters were found in the last 30 days.')).toBeVisible();
    });

    it('says the mail could not be looked through where asking for the look failed, and not that nothing was found', async () => {
      held.look.mockImplementation(() => Promise.resolve(new Response('{}', { status: 500 })));
      held.page.current = aPage({ sources: [] });
      open();

      expect(await screen.findByRole('alert')).toHaveTextContent('Your mail could not be looked through.');
      expect(screen.queryByText(/No newsletters were found/)).toBeNull();
    });

    it('does not take another Workspace’s answer to a look for its own', async () => {
      const answers: Record<string, (reply: Response) => void> = {};
      let asked = 0;
      held.look.mockImplementation(() => new Promise<Response>((resolve) => (answers[`ask-${(asked += 1)}`] = resolve)));
      held.page.current = aPage({ sources: [] });
      const { switchTo } = open();
      await waitFor(() => expect(asked).toBe(1));
      switchTo('ws-2');
      await waitFor(() => expect(asked).toBe(2));

      answers['ask-1']!(new Response('{}', { status: 200 }));

      await waitFor(() => expect(screen.getByText('Looking through your mail…')).toBeVisible());
      expect(screen.queryByText(/No newsletters were found/)).toBeNull();
    });

    it('does not say nothing was found where the mailbox could not be looked through', async () => {
      held.page.current = aPage({
        sources: [],
        mailboxes: [{ connectorId: 'gmail', externalAccountKey: 'a', connectorName: 'Gmail', account: 'a@example.test', looking: false, failure: 'Connect again.' }],
      });
      open();

      expect(await screen.findByRole('alert')).toHaveTextContent('Connect again.');
      await waitFor(() => expect(held.look).toHaveBeenCalled());
      expect(screen.queryByText(/No newsletters were found/)).toBeNull();
    });

    it('names the account of each newsletter where the Workspace has several mailboxes, and lists every one found', async () => {
      const mailbox = (key: string) => ({ connectorId: 'gmail', externalAccountKey: key, connectorName: 'Gmail', account: `${key}@example.test`, looking: false, failure: null });
      held.page.current = aPage({
        mailboxes: [mailbox('a'), mailbox('b')],
        sources: Array.from({ length: 6 }, (_, n) => ({ id: ID(n + 1), name: `News ${n}`, address: `n${n}@example.test`, account: n % 2 === 0 ? 'a@example.test' : 'b@example.test', latestSubject: `Issue ${n}`, latestAt: null, added: false })),
      });
      open();

      const list = await screen.findByRole('list', { name: 'Newsletters' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(6);
      expect(within(list).getAllByText('b@example.test')).toHaveLength(3);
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
    it('sends this device’s time zone alone on opening, where another was kept', async () => {
      const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
      held.page.current = aPage({ digest: turnedOn({ timeZone: here === 'Asia/Tokyo' ? 'Europe/Brussels' : 'Asia/Tokyo' }) });
      open();

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ name: 'set_digest_settings', payload: { timeZone: here } });
      expect(Object.keys(sent()[0]!.payload).sort()).toEqual(['commandId', 'issuedAt', 'timeZone', 'workspaceId']);
    });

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

  describe('Settings › Reading digest says what became of the last digest', () => {
    const last = (over: Partial<NonNullable<NonNullable<DigestPage['digest']>['last']>>) => ({
      state: 'made' as const,
      first: false,
      at: new Date().toISOString(), // clock-ok: the page says today from the real clock
      stories: 3,
      places: 0,
      newsletters: 1,
      failure: null,
      missed: 0,
      ...over,
    });
    const now = new Date(2026, 11, 20, 9, 30);
    const at = (day: number) => new Date(2026, 11, day, 5, 40).toISOString();

    it('says the first digest is being made from the last 7 days', async () => {
      held.page.current = aPage({ digest: turnedOn({ last: last({ state: 'making', first: true, stories: 0, newsletters: 0 }) }) });
      open();

      expect(await screen.findByText('The first digest is being made from the last 7 days')).toBeVisible();
    });

    it('says a digest made today, with its stories and newsletters counted', async () => {
      const today = new Date().toISOString(); // clock-ok: the page says today from the real clock
      held.page.current = aPage({ digest: turnedOn({ last: last({ at: today }) }) });
      open();

      expect(await screen.findByText('Last digest: today, 3 stories from 1 newsletter.')).toBeVisible();
    });

    it.each([
      ['made yesterday', last({ at: at(19) }), 'Last digest: yesterday, 3 stories from 1 newsletter.'],
      ['made today, one story', last({ at: at(20), stories: 1 }), 'Last digest: today, 1 story from 1 newsletter.'],
      ['with no stories', last({ at: at(20), stories: 0, newsletters: 0 }), 'Last digest: today, no stories.'],
      ['two newsletters', last({ at: at(20), stories: 5, newsletters: 2 }), 'Last digest: today, 5 stories from 2 newsletters.'],
      ['a morning that failed', last({ state: 'failed', at: at(20), failure: 'Your mailboxes could not be looked through' }), 'This morning’s digest could not be made: Your mailboxes could not be looked through.'],
      ['a morning that failed yesterday', last({ state: 'failed', at: at(19), failure: 'Claude could not choose.' }), 'The digest of yesterday could not be made: Claude could not choose.'],
      ['places and newsletters', last({ at: at(20), stories: 6, places: 3, newsletters: 2 }), 'Last digest: today, 6 stories from 3 places and 2 newsletters.'],
      ['one place alone', last({ at: at(20), stories: 2, places: 1, newsletters: 0 }), 'Last digest: today, 2 stories from 1 place.'],
      ['one mailbox missed', last({ at: at(20), missed: 1 }), 'Last digest: today, 3 stories from 1 newsletter. 1 mailbox could not be looked through.'],
    ])('says it for %s', (_case, digest, line) => {
      expect(lastDigestLine(digest, now)).toBe(line);
    });

    it('says nothing under On before any digest was made', async () => {
      held.page.current = aPage({ digest: turnedOn({ last: null }) });
      open();

      await screen.findByText('On.');
      expect(screen.queryByText(/Last digest|is being made|could not be made/)).toBeNull();
    });
  });

  describe('Settings › Reading digest cannot be turned on where nothing can read newsletters', () => {
    it('leaves Turn on off with the reason, and asks for no look', async () => {
      held.page.current = aPage({ canRead: false });
      open();

      expect(await screen.findByRole('button', { name: 'Turn on' })).toBeDisabled();
      expect(screen.getByText('Newsletters cannot be read here: this environment has no key for Claude')).toBeVisible();
      expect(screen.getByText('Nothing is looked through here: this environment has no key for Claude.')).toBeVisible();
      expect(held.look).not.toHaveBeenCalled();
    });
  });

  describe('Settings › Reading digest keeps the drawing: no heading on its status, categories beside their box', () => {
    it('draws the status without a heading, on or off', async () => {
      held.page.current = aPage({ digest: turnedOn() });
      open();
      await screen.findByRole('button', { name: 'Turn off' });

      expect(screen.queryByRole('group', { name: 'Status' })).toBeNull();
      expect(screen.getByText(/Ready every morning by 07:00/)).toBeVisible();
    });

    it('stands the box for a new category in the row of the categories', async () => {
      held.page.current = aPage({ digest: turnedOn({ categories: ['Security'] }) });
      open();
      const box = await screen.findByRole('textbox', { name: 'Add a category' });

      expect(within(box.closest('ul')!).getByText('Security')).toBeVisible();
    });
  });

  describe('Settings › Reading digest says the words are required once it is on', () => {
    it('sends nothing for words emptied and says so beside the box, keeping the box as typed', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      open();
      const box = await screen.findByRole('textbox', { name: /What you want to read/ });
      await user.clear(box);
      await user.tab();

      expect(sent()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent('Say what you want to read.');
      expect(box).toHaveValue('');
      await user.type(box, 'rust');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('Settings › Reading digest sends what is typed when Settings closes or another section or Workspace is picked', () => {
    it('sends words typed and not yet left, once, when the page goes without a blur', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      const { unmount } = open();
      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), ' and rust');
      unmount();

      expect(sent()).toHaveLength(1);
      expect(sent()[0]).toMatchObject({ name: 'set_digest_settings', payload: { wants: 'coding agents and rust', workspaceId: WS } });
    });

    it('does not send a second time what leaving the box already sent', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      const { unmount } = open();
      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), ' and rust');
      await user.tab();
      await waitFor(() => expect(sent()).toHaveLength(1));
      unmount();

      expect(sent()).toHaveLength(1);
    });

    it('sends a number typed and a category typed, each alone', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      const { unmount } = open();
      const most = await screen.findByRole('spinbutton', { name: 'Stories a day' });
      await user.clear(most);
      await user.type(most, '5');
      await user.type(screen.getByRole('textbox', { name: 'Add a category' }), 'Security');
      unmount();

      expect(sent().map((one) => Object.keys(one.payload).filter((key) => !['commandId', 'issuedAt', 'workspaceId'].includes(key)))).toEqual([['most'], ['categories']]);
    });

    it('sends the words to the Workspace they were typed for when another is picked', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ digest: turnedOn() });
      const { switchTo } = open();
      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), ' and rust');
      switchTo('ws-2');

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.payload).toMatchObject({ workspaceId: WS, wants: 'coding agents and rust' });
    });

    it('sends nothing for a digest that is not on yet: its draft is only sent by Turn on', async () => {
      const user = userEvent.setup();
      const { unmount } = open();
      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), 'coding agents');
      unmount();

      expect(sent()).toHaveLength(0);
    });
  });

  describe('Settings › Reading digest shows the digest of the Workspace that is picked', () => {
    it('draws the other Workspace’s words once it is picked', async () => {
      held.page.current = aPage({ digest: turnedOn({ wants: 'coding agents' }) });
      const { switchTo } = open();
      expect(await screen.findByRole('textbox', { name: /What you want to read/ })).toHaveValue('coding agents');

      held.page.current = aPage({ digest: turnedOn({ wants: 'gardening' }) });
      switchTo('ws-2');

      await waitFor(() => expect(screen.getByRole('textbox', { name: /What you want to read/ })).toHaveValue('gardening'));
    });
  });

  describe('Settings › Reading digest works without a mailbox, on places alone', () => {
    it('points to Connections for newsletters where the Workspace has none, and still offers places', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ hasConnection: false, mailboxes: [], sources: [] });
      open();

      expect(await screen.findByRole('button', { name: 'Connections' })).toBeVisible();
      expect(screen.getByRole('textbox', { name: 'Address of a site' })).toBeVisible();
      await user.type(screen.getByRole('textbox', { name: /What you want to read/ }), 'coding agents');
      expect(screen.getByText('Add a place or a newsletter first')).toBeVisible();
    });

    it('lets Turn on be pressed with a place and no newsletter', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ hasConnection: false, mailboxes: [], sources: [], places: [aPlace()] });
      open();

      await user.type(await screen.findByRole('textbox', { name: /What you want to read/ }), 'coding agents');

      expect(screen.getByRole('button', { name: 'Turn on' })).toBeEnabled();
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

  describe('Settings › Reading digest lists the places to watch', () => {
    const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    const typeAddress = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
      await user.type(await screen.findByRole('textbox', { name: 'Address of a site' }), text);
    };

    it('adds the address typed, waits for the site, and empties the field once it is added', async () => {
      const user = userEvent.setup();
      let finish: (response: Response) => void = () => {};
      held.add = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)));
      open();
      await typeAddress(user, 'secnotes.example');

      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(held.add).toHaveBeenCalledWith('secnotes.example');
      expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('Looking for the site’s news feed…');
      finish(await answer({ added: true, place: aPlace() }));
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Address of a site' })).toHaveValue(''));
    });

    it('keeps what was typed and says why, under the address, where the place cannot be added', async () => {
      const user = userEvent.setup();
      held.add = vi.fn(() => answer({ added: false, why: 'No news feed was found on plain.example, so it can’t be added.' }));
      open();
      await typeAddress(user, 'plain.example');

      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('No news feed was found on plain.example, so it can’t be added.');
      expect(screen.getByRole('textbox', { name: 'Address of a site' })).toHaveValue('plain.example');
      await user.type(screen.getByRole('textbox', { name: 'Address of a site' }), 'x');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says the address could not be added where the server could not be asked', async () => {
      const user = userEvent.setup();
      held.add = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
      open();
      await typeAddress(user, 'secnotes.example');

      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('could not be added');
    });

    it('adds nothing where no address is typed', async () => {
      open();

      expect(await screen.findByRole('button', { name: 'Add' })).toBeDisabled();
    });

    it.each([
      ['its latest post', aPlace(), 'Latest: Hidden text in a pull request'],
      ['a place with nothing new for 30 days', aPlace({ latestAt: '2026-10-01T09:00:00.000Z' }), 'Nothing new for 30 days'],
      ['a place that could not be read this morning', aPlace({ unreadable: true }), 'Could not be read this morning. Tried again tomorrow.'],
      ['a place not readable that is also quiet, which says unreadable', aPlace({ unreadable: true, latestAt: '2026-10-01T09:00:00.000Z' }), 'Could not be read this morning. Tried again tomorrow.'],
    ])('says, for %s, what is under its name', (_case, place, line) => {
      expect(placeLine(place, new Date(2026, 11, 20, 9, 30)).line).toBe(line);
    });

    it('lists each place with its name and takes one off at once, asking the server to', async () => {
      const user = userEvent.setup();
      held.page.current = aPage({ places: [aPlace(), aPlace({ id: ID(51), name: 'Dev Digest' })] });
      open();
      const list = await screen.findByRole('list', { name: 'Places to watch' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(2);

      await user.click(within(list).getByRole('button', { name: 'Remove Secnotes' }));

      await waitFor(() => expect(within(screen.getByRole('list', { name: 'Places to watch' })).getAllByRole('listitem')).toHaveLength(1));
      expect(sent().map((one) => one.name)).toEqual(['set_newsletter_read']);
      expect(sent()[0]?.payload).toMatchObject({ sourceId: ID(50), read: false });
    });
  });

  describe('Settings › Reading digest lets Claude suggest places to watch', () => {
    const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    const proposal = (name: string, over: Record<string, unknown> = {}) => ({ name, address: `https://${name.toLowerCase().replace(/ /g, '')}.example/feed`, why: `why ${name}`, latestSubject: `Latest of ${name}`, latestAt: '2026-12-19T09:00:00.000Z', ...over });
    const asked = (places: ReturnType<typeof proposal>[]) => answer({ asked: true, places });
    const press = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByRole('button', { name: 'Suggest places' }));

    beforeEach(() => {
      held.page.current = aPage({ digest: turnedOn({ wants: 'coding agents' }) });
    });

    it('says Claude is looking while it is, then lists each place with the reason and its latest post', async () => {
      const user = userEvent.setup();
      let finish: (response: Response) => void = () => {};
      held.suggest = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)));
      open();

      await press(user);

      expect(held.suggest).toHaveBeenCalledWith('coding agents');
      expect(screen.getByRole('status')).toHaveTextContent('Claude is looking for places that fit, and checking that each can be read…');
      finish(await asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Hacker News'), proposal('Tiny DB'), proposal('Quiet Site'), proposal('Weekly Agents')]));
      const list = await screen.findByRole('list', { name: 'Suggested places' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(6);
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Secnotes · why Secnotes');
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Latest: Latest of Secnotes');
      expect(screen.queryByText(/found nothing more/)).toBeNull();
    });

    it('sends the words as they stand, though they are not saved, and is greyed while there are none', async () => {
      const user = userEvent.setup();
      held.page.current = aPage();
      held.suggest = vi.fn(() => asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Tiny DB')]));
      open();
      const button = await screen.findByRole('button', { name: 'Suggest places' });
      expect(button).toBeDisabled();

      await user.type(screen.getByRole('textbox', { name: /read/i }), 'security');
      await user.click(button);

      expect(held.suggest).toHaveBeenCalledWith('security');
      expect(sent()).toEqual([]);
    });

    it('says so, with an address to paste, where only one place is left, and where none is', async () => {
      const user = userEvent.setup();
      held.suggest = vi.fn(() => asked([proposal('Secnotes')]));
      open();
      await press(user);
      expect(await screen.findByText('Claude found nothing more that fits. You can paste an address.')).toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Suggested places' })).toBeInTheDocument();

      held.suggest = vi.fn(() => asked([]));
      await press(user);

      await waitFor(() => expect(screen.queryByRole('list', { name: 'Suggested places' })).toBeNull());
      expect(screen.getByText('Claude found nothing more that fits. You can paste an address.')).toBeInTheDocument();
    });

    it('moves a place to the list with Add, adding it by its feed, and says when all of them are added', async () => {
      const user = userEvent.setup();
      held.suggest = vi.fn(() => asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Tiny DB')]));
      held.add = vi.fn(() => answer({ added: true, place: aPlace() }));
      open();
      await press(user);

      await user.click(await screen.findByRole('button', { name: 'Add Secnotes' }));

      expect(held.add).toHaveBeenCalledWith('https://secnotes.example/feed');
      await waitFor(() => expect(within(screen.getByRole('list', { name: 'Suggested places' })).getAllByRole('listitem')).toHaveLength(2));
      await user.click(screen.getByRole('button', { name: 'Add Dev Digest' }));
      await user.click(screen.getByRole('button', { name: 'Add Tiny DB' }));
      expect(await screen.findByText('You added all of them.')).toBeInTheDocument();
    });

    it('puts a place back with the reason where it cannot be added', async () => {
      const user = userEvent.setup();
      held.suggest = vi.fn(() => asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Tiny DB')]));
      held.add = vi.fn(() => answer({ added: false, why: 'Secnotes could not be read just now.' }));
      open();
      await press(user);

      await user.click(await screen.findByRole('button', { name: 'Add Secnotes' }));

      expect(await screen.findByText('Secnotes could not be read just now.')).toBeInTheDocument();
      expect(within(screen.getByRole('list', { name: 'Suggested places' })).getAllByRole('listitem')).toHaveLength(3);
    });

    it('puts a failed place back only into the list it was taken from, not into one asked for since', async () => {
      const user = userEvent.setup();
      let fail: (response: Response) => void = () => {};
      held.suggest = vi.fn(() => asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Tiny DB')]));
      held.add = vi.fn(() => new Promise<Response>((resolve) => (fail = resolve)));
      open();
      await press(user);
      await user.click(await screen.findByRole('button', { name: 'Add Secnotes' }));

      held.suggest = vi.fn(() => asked([proposal('Weekly Agents'), proposal('Quiet Site'), proposal('Hacker News')]));
      await press(user);
      expect(await screen.findByRole('button', { name: 'Add Weekly Agents' })).toBeInTheDocument();
      fail(await answer({ added: false, why: 'Secnotes could not be read just now.' }));

      await waitFor(() => expect(held.add).toHaveBeenCalledTimes(1));
      expect(within(screen.getByRole('list', { name: 'Suggested places' })).getAllByRole('listitem')).toHaveLength(3);
      expect(screen.queryByRole('button', { name: 'Add Secnotes' })).toBeNull();
    });

    it('forgets the places with Close, and keeps none the next time the page opens', async () => {
      const user = userEvent.setup();
      held.suggest = vi.fn(() => asked([proposal('Secnotes'), proposal('Dev Digest'), proposal('Tiny DB')]));
      const first = open();
      await press(user);
      await screen.findByRole('list', { name: 'Suggested places' });

      await user.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('list', { name: 'Suggested places' })).toBeNull();

      await press(user);
      await screen.findByRole('list', { name: 'Suggested places' });
      first.unmount();
      open();
      await screen.findByRole('button', { name: 'Suggest places' });
      expect(screen.queryByRole('list', { name: 'Suggested places' })).toBeNull();
    });

    it('says why Claude was not asked, and that it could not be where the server fails', async () => {
      const user = userEvent.setup();
      held.suggest = vi.fn(() => answer({ asked: false, why: 'Places were suggested too often in the last hour. Try again later, or paste an address.' }));
      open();
      await press(user);
      expect(await screen.findByRole('alert')).toHaveTextContent('Places were suggested too often in the last hour.');

      held.suggest = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
      await press(user);

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Claude could not be asked. Paste an address, or try again.'));
    });
  });

  describe('Settings › Reading digest keeps nothing of the page on the device', () => {
    it('has no saved-read check for the page or for whether it is offered', () => {
      expect(hasCheck(['digest', WS])).toBe(false);
      expect(hasCheck(['digest-offered'])).toBe(false);
    });
  });
});
