import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { AssistantConversation, AssistantEvent, AssistantReply } from '@cockpit/shared/assistant';
import { snapshotQuery, workspacesQuery } from '../../../src/api/queries';
import { Assistant } from '../../../src/assistant/Assistant';
import { resetStanding, stand } from '../../../src/offline';

/**
 * The list of new Items the assistant proposes from pasted text, as a person
 * edits it ("Assistant: turning a page of pasted notes into Items means adding
 * them one by one: propose a list you edit before any is added", issue 2410). The
 * Worker is faked at the network; that it adds exactly what was kept, once each,
 * is apps/api/tests/integration/http/assistant-list.test.ts.
 */

const A_TIME = '2026-12-17T10:00:00.000Z';
const proposal = { description: null, nextAction: null, priority: null, dueDate: null, workspaceId: 'ws-home', panelId: null };
type Row = AssistantListPartRow;
type AssistantListPartRow = Extract<AssistantReply['parts'][number], { kind: 'list' }>['items'][number];
const row = (nth: number, title: string, over: Partial<Row> = {}): Row => ({ id: `l1~${nth}`, what: 'add', itemId: null, workspaceId: null, title, fields: [], why: null, state: 'asked', proposal, ...over });
const list = (items: Row[], answer: 'waiting' | 'yes' | 'no' = 'waiting'): AssistantReply['parts'] => [{ kind: 'list', id: 'l1', answer, items }];

const reply = (over: Partial<AssistantReply>): AssistantReply => ({ id: 'r1', position: 1, asked: 'Notes: ...', parts: [], status: 'waiting', reason: null, startedAt: A_TIME, settledAt: null, ...over });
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

const snapshot = {
  items: [],
  filings: [],
  panels: [
    { id: 'p-today', name: 'Today', dashboardId: 'd1', kind: 'items' },
    { id: 'p-bills', name: 'Bills', dashboardId: 'd1', kind: 'items' },
  ],
  dashboards: [{ id: 'd1', name: 'Day to day' }],
  layouts: [],
} as unknown as WorkspaceSnapshot;

let client: QueryClient;
type Asked = { method: string; path: string; body: { yes?: boolean; items?: Record<string, unknown>[] } | null };
let asked: Asked[];
let answers: (request: Asked) => Response;

beforeEach(() => {
  resetStanding();
  stand({ connecting: false });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(workspacesQuery.queryKey, { workspaces: [{ id: 'ws-home', name: 'Home' }] as never });
  client.setQueryData(snapshotQuery('ws-home').queryKey, snapshot);
  asked = [];
  answers = () => json(nothingYet);
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const request = { method: init.method ?? 'GET', path, body: init.body ? JSON.parse(init.body as string) : null };
    asked.push(request);
    return answers(request);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetStanding();
});

let person = 0;
function openTheChat(where: Partial<Parameters<typeof Assistant>[0]['where']> = {}) {
  render(
    <QueryClientProvider client={client}>
      <Assistant
        userId={`user-${(person += 1)}`}
        userName={undefined}
        justOpened={false}
        onClose={() => {}}
        where={{ workspace: 'Home', dashboard: 'Day to day', openItemId: null, pickedItemIds: [], ...where }}
        now={() => ({ today: '2026-12-17', timeZone: 'Europe/Brussels' })}
        signedOut={() => {}}
      />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const log = () => within(screen.getByRole('log'));
const answered = () => asked.filter((request) => request.path.endsWith('/answer'));

const notes = [row(1, 'Pay the rent', { proposal: { ...proposal, dueDate: '2026-12-20', panelId: 'p-bills' } }), row(2, 'Book the dentist', { proposal: { ...proposal, priority: 'high' } }), row(3, 'Call Ada')];

describe('Assistant', () => {
  describe.each([
    { screen: 'desk', width: 1440 },
    { screen: 'phone', width: 390 },
  ])('a list of new Items on the $screen is edited row by row before any is added', ({ width }) => {
    beforeEach(() => {
      vi.stubGlobal('innerWidth', width);
    });

    it('shows each row with its title, date, priority and Panel as proposed, and Add says how many', async () => {
      answers = ({ method }) => (method === 'POST' ? aStream().response : json(holding(reply({ parts: list(notes) }))));
      openTheChat();

      expect(await log().findByText('New Items to add')).toBeVisible();
      const rows = log().getAllByRole('listitem');
      expect(rows).toHaveLength(3);
      expect(within(rows[0]!).getByRole('textbox', { name: 'Title' })).toHaveValue('Pay the rent');
      expect(within(rows[0]!).getByLabelText('Due date')).toHaveValue('2026-12-20');
      expect(within(rows[0]!).getByRole('combobox', { name: 'Panel' })).toHaveDisplayValue('Bills');
      expect(within(rows[1]!).getByRole('combobox', { name: 'Priority' })).toHaveDisplayValue('High');
      expect(within(rows[2]!).getByRole('combobox', { name: 'Panel' })).toHaveDisplayValue('Inbox');
      expect(screen.getByRole('button', { name: 'Add 3' })).toBeEnabled();
      expect(asked.filter((request) => request.method === 'POST')).toEqual([]);
    });

    it('Add sends the Items as they were left: a title edited, a date and a Panel changed, one unticked', async () => {
      answers = ({ method }) => (method === 'POST' ? aStream().response : json(holding(reply({ parts: list(notes) }))));
      const user = openTheChat();
      const rows = (await log().findAllByRole('listitem')).map((one) => within(one));

      await user.clear(rows[0]!.getByRole('textbox', { name: 'Title' }));
      // The title wraps on a phone, but is one line: Enter adds none and a tab becomes a space.
      await user.type(rows[0]!.getByRole('textbox', { name: 'Title' }), 'Pay the rent {Enter}today');
      await user.selectOptions(rows[0]!.getByRole('combobox', { name: 'Panel' }), 'Today');
      await user.clear(rows[0]!.getByLabelText('Due date'));
      await user.type(rows[0]!.getByLabelText('Due date'), '2026-12-21');
      await user.click(rows[1]!.getByRole('checkbox', { name: 'Keep Book the dentist' }));
      expect(screen.getByRole('button', { name: 'Add 2' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Add 2' }));

      expect(answered()).toHaveLength(1);
      expect(answered()[0]!.body).toEqual({
        yes: true,
        items: [
          { id: 'l1~1', title: 'Pay the rent today', description: null, nextAction: null, priority: null, dueDate: '2026-12-21', panelId: 'p-today' },
          { id: 'l1~3', title: 'Call Ada', description: null, nextAction: null, priority: null, dueDate: null, panelId: null },
        ],
      });
      expect(screen.queryByRole('button', { name: 'Add 2' })).toBeNull();
    });

    it('an empty title on a row kept stops Add, and unticking the row lets it go', async () => {
      answers = () => json(holding(reply({ parts: list(notes) })));
      const user = openTheChat();
      const rows = (await log().findAllByRole('listitem')).map((one) => within(one));

      await user.clear(rows[2]!.getByRole('textbox', { name: 'Title' }));

      expect(screen.getByRole('button', { name: 'Add 3' })).toBeDisabled();
      expect(log().getByText('Give each Item you keep a title, or untick it.')).toBeVisible();
      await user.click(rows[2]!.getByRole('checkbox', { name: /^Keep/ }));
      expect(screen.getByRole('button', { name: 'Add 2' })).toBeEnabled();
    });

    it('with none kept Add cannot be pressed, and Cancel answers no', async () => {
      answers = ({ method }) => (method === 'POST' ? aStream().response : json(holding(reply({ parts: list(notes) }))));
      const user = openTheChat();
      const boxes = await log().findAllByRole('checkbox');
      expect(boxes).toHaveLength(3);
      for (const box of boxes) await user.click(box);

      expect(screen.getByRole('button', { name: 'Add 0' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(answered()[0]!.body).toEqual({ yes: false });
    });

    it('once added, each row says what became of it, and a Panel gone says it went to the Inbox', async () => {
      const done = list(
        [
          row(1, 'Pay the rent', { state: 'done', fields: [{ field: 'panels', from: null, to: 'Bills' }] }),
          row(2, 'Book the dentist', { state: 'declined' }),
          row(3, 'Call Ada', { state: 'done', why: 'Its Panel was deleted, so it went to the Inbox.' }),
        ],
        'yes',
      );
      answers = () => json(holding(reply({ status: 'done', settledAt: A_TIME, parts: done })));
      openTheChat();

      expect(await log().findByText('Added 2 of 2')).toBeVisible();
      expect(log().getByText(/Its Panel was deleted, so it went to the Inbox/)).toBeVisible();
      expect(log().queryByRole('button', { name: /^Add/ })).toBeNull();
      expect(log().queryByRole('textbox', { name: 'Title' })).toBeNull();
    });
  });
});
