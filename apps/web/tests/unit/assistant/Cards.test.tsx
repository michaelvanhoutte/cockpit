import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { AssistantAct, AssistantConversation, AssistantEvent, AssistantReply } from '@cockpit/shared/assistant';
import { sendCommand } from '../../../src/api/client';
import { snapshotQuery, workspacesQuery } from '../../../src/api/queries';
import { Assistant } from '../../../src/assistant/Assistant';
import { Chart, OpensFromCards } from '../../../src/assistant/Cards';
import { resetStanding, stand } from '../../../src/offline';

/**
 * What the assistant shows in place of words, and what it asks of the tab that
 * sent the message ("Assistant: its answers are only text you then have to look
 * up yourself: show Items as cards and counts as a chart, and take you there",
 * issue 2408). The Worker is faked at the network, and so is the one command a
 * card sends; what the Worker checks before it asks, and which tab it asks, is
 * apps/api/tests/integration/http/assistant-takes-you.test.ts.
 */
vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  sendCommand: vi.fn(),
}));
const commands = vi.mocked(sendCommand);

const A_TIME = '2026-12-17T10:00:00.000Z';
const reply = (over: Partial<AssistantReply>): AssistantReply => ({ id: 'r1', position: 1, asked: 'What is overdue?', parts: [], status: 'done', reason: null, startedAt: A_TIME, settledAt: A_TIME, ...over });
const nothingYet: AssistantConversation = { conversation: null, replies: [], earlier: false, remembersFrom: null };
const holding = (...replies: AssistantReply[]): AssistantConversation => ({ ...nothingYet, conversation: replies[0]!.id, replies });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function aStream() {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) });
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    sends: (event: AssistantEvent) => act(async () => to.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))),
  };
}

const item = (id: string, over: object = {}) => ({
  id,
  workspaceId: 'ws-home',
  title: `Item ${id}`,
  completedAt: null,
  deletedAt: null,
  startedAt: null,
  waitingSince: null,
  nextAction: null,
  dueDate: null,
  priority: null,
  ...over,
});
const snapshotOf = (items: object[], filedOn = 'panel-1', panelName = 'Today') =>
  ({
    items,
    filings: items.map((one) => ({ itemId: (one as { id: string }).id, panelId: filedOn })),
    panels: [{ id: filedOn, name: panelName, dashboardId: 'dash-1' }],
    dashboards: [],
  }) as unknown as WorkspaceSnapshot;

let client: QueryClient;
let opened: [string, string][];
/** What the Worker says when the chat is opened, and to a message. */
let answers: (request: { method: string; path: string }) => Response;
let said: AssistantAct[];
let moves: number;

beforeEach(() => {
  resetStanding();
  stand({ connecting: false });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(workspacesQuery.queryKey, { workspaces: ([{ id: 'ws-home', name: 'Home' }, { id: 'ws-work', name: 'Work' }] as unknown) as never });
  client.setQueryData(snapshotQuery('ws-home').queryKey, snapshotOf([item('a'), item('b', { title: 'Call Ada', completedAt: A_TIME }), item('x', { deletedAt: A_TIME, title: 'Old news' })]));
  client.setQueryData(snapshotQuery('ws-work').queryKey, snapshotOf([item('w', { workspaceId: 'ws-work', title: 'Work thing' })], 'panel-w', 'Plan'));
  opened = [];
  said = [];
  moves = 0;
  commands.mockReset();
  answers = () => json(nothingYet);
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => answers({ method: init.method ?? 'GET', path }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetStanding();
});

let person = 0;
function openTheChat({ moved = true, onClose = () => {} }: { moved?: boolean | 'unsaved'; onClose?: () => void } = {}) {
  render(
    <QueryClientProvider client={client}>
      <OpensFromCards.Provider value={(itemId, workspaceId) => opened.push([itemId, workspaceId])}>
        <Assistant
          userId={`user-${(person += 1)}`}
          userName={undefined}
          justOpened={false}
          onClose={onClose}
          where={{ workspace: 'Home', dashboard: 'Day to day', openItemId: null, pickedItemIds: [] }}
          now={() => ({ today: '2026-12-17', timeZone: 'Europe/Brussels' })}
          signedOut={() => {}}
          acting={{
            perform: (todo) => {
              said.push(todo);
              return moved;
            },
            afterMoving: () => {
              moves += 1;
            },
          }}
        />
      </OpensFromCards.Provider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const log = () => within(screen.getByRole('log'));
const cards = (ids: string[], title: string | null = 'Late'): AssistantReply['parts'] => [{ kind: 'items', id: 't1', title, ids }];

describe('Assistant', () => {
  describe('a card shows its Item as it is now', () => {
    it('draws what the Item holds, with where it is, and follows a rename and a tick-off made after the answer', async () => {
      answers = () => json(holding(reply({ parts: cards(['a', 'w']) })));
      openTheChat();

      expect(await log().findByText('Late')).toBeVisible();
      expect(log().getByText('Item a')).toBeVisible();
      expect(log().getByText('Home · Today')).toBeVisible();
      expect(log().getByText('Work · Plan')).toBeVisible();

      act(() => {
        client.setQueryData(snapshotQuery('ws-home').queryKey, snapshotOf([item('a', { title: 'Pay the rent', completedAt: A_TIME })]));
      });

      const renamed = await log().findByText('Pay the rent');
      expect(renamed).toHaveClass('line-through');
      expect(log().getByRole('checkbox', { name: 'Pay the rent done' })).toBeChecked();
    });

    it('says an Item is dismissed and opens nothing from it, and that one it cannot find is finished or gone', async () => {
      answers = () => json(holding(reply({ parts: cards(['x', 'zzz']) })));
      const user = openTheChat();

      expect(await log().findByText(/Dismissed:/)).toBeVisible();
      expect(log().getByText('Old news')).toHaveClass('line-through');
      expect(log().getByText('Finished a while ago, or deleted')).toBeVisible();
      expect(log().queryAllByRole('checkbox')).toHaveLength(0);
      await user.click(log().getByText('Old news'));
      expect(opened).toEqual([]);
    });

    it('says it could not read an Item, and not that it is gone, where its Workspace could not be read', async () => {
      client.removeQueries({ queryKey: snapshotQuery('ws-work').queryKey });
      answers = ({ path }) => (path.includes('ws-work') ? json({ error: 'down' }, 500) : json(holding(reply({ parts: cards(['a', 'w']) }))));
      openTheChat();

      expect(await log().findByText('Could not read this Item')).toBeVisible();
      expect(log().getByText('Item a')).toBeVisible();
      expect(log().queryByText('Finished a while ago, or deleted')).toBeNull();
    });

    it('opens its Item where the Item is, in another Workspace too', async () => {
      answers = () => json(holding(reply({ parts: cards(['a', 'w']) })));
      const user = openTheChat();

      await user.click(await log().findByText('Item a'));
      await user.click(log().getByText('Work thing'));

      expect(opened).toEqual([
        ['a', 'ws-home'],
        ['w', 'ws-work'],
      ]);
    });

    it('ticks an Item off as its own row does, and says why, in the app’s words, where the command is refused', async () => {
      answers = () => json(holding(reply({ parts: cards(['a']) })));
      commands.mockResolvedValue({ ok: true, applied: true });
      const user = openTheChat();

      await user.click(await log().findByRole('checkbox', { name: 'Item a done' }));

      await waitFor(() => expect(commands).toHaveBeenCalledTimes(1));
      expect(commands.mock.calls[0]!.slice(0, 2)).toMatchObject(['set_done', { workspaceId: 'ws-home', itemId: 'a', done: true }]);

      commands.mockRejectedValue(new Error('refused'));
      await user.click(log().getByRole('checkbox', { name: 'Item a done' }));
      expect(await log().findByRole('status')).toHaveTextContent('That did not reach the server. Try again.');
    });
  });

  describe('a chart shows its counts', () => {
    const bars = (data: { label: string; value: number }[], unit?: string) => {
      render(<Chart title="Open Items" unit={unit} data={data} />);
      const widths = () => screen.getAllByRole('definition').map((value) => value.previousElementSibling!.firstElementChild as HTMLElement).map((bar) => bar.style.width);
      return widths;
    };

    it('one bar fills its row', () => {
      expect(bars([{ label: 'Inbox', value: 4 }], 'Items')()).toEqual(['100%']);
      expect(screen.getByText('4 Items')).toBeVisible();
    });

    it('many bars are in proportion, and a zero has no width but still a number', () => {
      expect(bars([{ label: 'Today', value: 8 }, { label: 'Soon', value: 2 }, { label: 'Never', value: 0 }])()).toEqual(['100%', '25%', '0%']);
      expect(screen.getByText('0')).toBeVisible();
    });

    it('values under one are in proportion too, so the longest bar fills its row', () => {
      expect(bars([{ label: 'A', value: 0.5 }, { label: 'B', value: 0.25 }])()).toEqual(['100%', '50%']);
    });

    it('all zeros draw no bar and divide by nothing', () => {
      expect(bars([{ label: 'A', value: 0 }, { label: 'B', value: 0 }])()).toEqual(['0%', '0%']);
    });

    it('a long name is cut to its row and is whole in its tooltip', () => {
      const label = 'A very long name for a Panel that does not fit in seven rems';
      bars([{ label, value: 1 }]);
      expect(screen.getByTitle(label)).toHaveClass('truncate');
    });

    it('is drawn from the part of a reply, with its title', async () => {
      answers = () => json(holding(reply({ parts: [{ kind: 'chart', id: 't2', title: 'Per Panel', unit: null, data: [{ label: 'Today', value: 3 }] }] })));
      openTheChat();
      expect(await log().findByText('Per Panel')).toBeVisible();
    });
  });

  describe('what the assistant asks of the tab is done by the tab that sent the message, once', () => {
    const goTo: AssistantAct = { kind: 'go_to', workspaceId: 'ws-work', page: 'workspace', dashboardId: null };
    const sending = async (user: ReturnType<typeof userEvent.setup>) => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(nothingYet));
      await user.type(await screen.findByRole('textbox', { name: 'Message to the assistant' }), 'Take me to Work{Enter}');
      await stream.sends({ type: 'reply', reply: reply({ status: 'running', settledAt: null }), remembersFrom: null });
      return stream;
    };

    it('does each act as it arrives, and once where the same one comes again', async () => {
      const user = openTheChat();
      const stream = await sending(user);

      await stream.sends({ type: 'act', id: 'a1', act: goTo });
      await stream.sends({ type: 'act', id: 'a1', act: goTo });
      await stream.sends({ type: 'act', id: 'a2', act: { kind: 'pick_items', dashboardId: 'd', workspaceId: 'ws-work', itemIds: ['w'] } });

      await waitFor(() => expect(said).toHaveLength(2));
      expect(said.map((one) => one.kind)).toEqual(['go_to', 'pick_items']);
    });

    it('does nothing in a tab that opens the chat while a reply is written, or reads it after, whatever is in it', async () => {
      const stream = aStream();
      answers = ({ path }) => (path.endsWith('/stream') ? stream.response : json(holding(reply({ status: 'running', settledAt: null, parts: [{ kind: 'lookup', id: 'a1', tool: 'go_to', state: 'done' }] }))));
      openTheChat();
      await log().findByText('Answering…');

      await stream.sends({ type: 'act', id: 'a1', act: goTo });
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });

      expect(log().getByText('Went there')).toBeVisible();
      expect(said).toEqual([]);
      expect(moves).toBe(0);
    });

    it('lets the screen know after the reply that moved you has ended, once, and not for one that moved nothing', async () => {
      const user = openTheChat();
      const stream = await sending(user);
      await stream.sends({ type: 'act', id: 'a1', act: goTo });
      await waitFor(() => expect(said).toHaveLength(1));
      expect(moves).toBe(0);

      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });

      await waitFor(() => expect(moves).toBe(1));
    });

    it('leaves the screen alone where nothing moved you', async () => {
      const user = openTheChat({ moved: false });
      const stream = await sending(user);
      await stream.sends({ type: 'act', id: 'a1', act: goTo });
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });

      await waitFor(() => expect(said).toHaveLength(1));
      expect(moves).toBe(0);
    });

    it.each([
      { tool: 'open_item', act: { kind: 'open_item', itemId: 'i9', workspaceId: null } as AssistantAct, line: 'Not opened: you have unsaved changes', other: 'Went there' },
      { tool: 'go_to', act: goTo, line: 'Not gone there: you have unsaved changes', other: 'Opened it' },
      { tool: 'show_on_dashboard', act: { kind: 'show_on_dashboard', itemId: 'i9', workspaceId: 'ws-work' } as AssistantAct, line: 'Not shown on the Dashboard: you have unsaved changes', other: 'Went there' },
      { tool: 'filter_dashboard', act: { kind: 'filter_dashboard', dashboardId: 'd', workspaceId: 'ws-work', filter: { text: '', statuses: [], priorities: [], due: null, waiting: false } } as AssistantAct, line: 'Not filtered: you have unsaved changes', other: 'Went there' },
      { tool: 'pick_items', act: { kind: 'pick_items', dashboardId: 'd', workspaceId: 'ws-work', itemIds: ['w'] } as AssistantAct, line: 'Not picked: you have unsaved changes', other: 'Went there' },
    ])('says $tool was not made, where the screen refused it for unsaved changes, and only that one', async ({ tool, act, line, other }) => {
      const user = openTheChat({ moved: 'unsaved' });
      // The parts are drawn on the reply the tab sent, so its id is read off the message.
      let replyId = '';
      vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
        if (init.method === 'POST' && typeof init.body === 'string') replyId = (JSON.parse(init.body) as { replyId: string }).replyId;
        return answers({ method: init.method ?? 'GET', path });
      });
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(nothingYet));
      await user.type(await screen.findByRole('textbox', { name: 'Message to the assistant' }), 'Open it{Enter}');
      await stream.sends({ type: 'reply', reply: reply({ id: replyId, status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'part', part: { kind: 'lookup', id: 'a1', tool, state: 'done' } });
      await stream.sends({ type: 'part', part: { kind: 'lookup', id: 'a2', tool: tool === 'go_to' ? 'open_item' : 'go_to', state: 'done' } });
      await stream.sends({ type: 'act', id: 'a1', act });
      await waitFor(() => expect(log().getByText(line)).toBeVisible());
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });

      // The part on which no move was refused still says what it says, and a refused move does not close the chat on a phone.
      expect(log().getByText(other)).toBeVisible();
      expect(moves).toBe(0);
    });
  });
});
