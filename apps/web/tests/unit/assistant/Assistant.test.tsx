import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssistantConversation, AssistantEvent, AssistantReply } from '@cockpit/shared/assistant';
import { Assistant } from '../../../src/assistant/Assistant';
import { resetStanding, stand } from '../../../src/offline';

/**
 * The assistant's chat as a person sees it ("Assistant: Claude's own app can't
 * see where you are in Cockpit: ask from a chat beside the Dashboard and get an
 * answer about your Items", issue 2406). The Worker is faked at the network;
 * what it saves and refuses is apps/api/tests/integration/http/assistant.test.ts.
 */

const A_TIME = '2026-12-17T10:00:00.000Z';

const reply = (over: Partial<AssistantReply>): AssistantReply => ({
  id: 'r1',
  position: 1,
  asked: 'What is overdue?',
  parts: [],
  status: 'done',
  reason: null,
  startedAt: A_TIME,
  settledAt: A_TIME,
  ...over,
});
const says = (text: string): AssistantReply['parts'] => [{ kind: 'words', id: 'w1', text }];

const nothingYet: AssistantConversation = { conversation: null, replies: [], earlier: false, remembersFrom: null };
const holding = (...replies: AssistantReply[]): AssistantConversation => ({ ...nothingYet, conversation: replies[0]!.id, replies });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A reply's stream that stays open until it is ended. */
function aStream() {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) });
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    sends: (event: AssistantEvent) => act(async () => to.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))),
  };
}

type Asked = { method: string; path: string; body: { replyId: string; text: string; where: unknown } };
let asked: Asked[];
let answers: (request: Asked) => Response | Promise<Response>;

beforeEach(() => {
  resetStanding();
  stand({ connecting: false });
  asked = [];
  answers = () => json(nothingYet);
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const request = { method: init.method ?? 'GET', path, body: init.body ? (JSON.parse(init.body as string) as Asked['body']) : (null as never) };
    asked.push(request);
    return answers(request);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetStanding();
});

let person = 0;
function openTheChat(over: Partial<Parameters<typeof Assistant>[0]> = {}) {
  render(
    <Assistant
      // Its own person each time, since what was typed is kept for the person in this tab.
      userId={`user-${(person += 1)}`}
      userName="Michael Vanhoutte"
      justOpened
      onClose={() => {}}
      where={{ workspace: 'Home', dashboard: 'Day to day', openItemId: null, pickedItemIds: [] }}
      now={() => ({ today: '2026-12-17', timeZone: 'Europe/Brussels' })}
      signedOut={() => {}}
      {...over}
    />,
  );
  return userEvent.setup();
}
const box = () => screen.getByRole('textbox', { name: 'Message to the assistant' });
const log = () => within(screen.getByRole('log'));
const sent = () => asked.filter((request) => request.method === 'POST');

describe('Assistant', () => {
  describe('an answer arrives word by word under your message', () => {
    it('greets you, sends where you are with your words, and draws the answer as it comes', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(nothingYet));
      const user = openTheChat();
      expect(await screen.findByText('What can I do for you, Michael?')).toBeVisible();
      expect(box()).toHaveFocus();

      await user.type(box(), 'What is overdue?{Enter}');

      expect(log().getByText('What is overdue?')).toBeVisible();
      expect(box()).toHaveValue('');
      expect(sent()[0]!.body).toMatchObject({
        text: 'What is overdue?',
        where: { workspace: 'Home', dashboard: 'Day to day', openItemId: null, pickedItemIds: [], today: '2026-12-17', timeZone: 'Europe/Brussels' },
      });
      const { replyId } = sent()[0]!.body;
      await stream.sends({ type: 'reply', reply: reply({ id: replyId, status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'part', part: { kind: 'lookup', id: 'l1', tool: 'read_items', state: 'running' } });
      expect(log().getByText(/Looking through your Items…/)).toBeVisible();
      await stream.sends({ type: 'part', part: { kind: 'lookup', id: 'l1', tool: 'read_items', state: 'done' } });
      await stream.sends({ type: 'words', part: 'w1', text: 'Two ' });
      await stream.sends({ type: 'words', part: 'w1', text: 'Items.' });
      expect(log().getByText(/Looked through your Items/)).toBeVisible();
      expect(log().getByText('Two Items.')).toBeVisible();
      expect(log().getByText('Answering…')).toBeInTheDocument();
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });
      expect(log().queryByText('Answering…')).toBeNull();
    });

    it('offers what it can do where you are, and leaves out what it cannot do yet', async () => {
      openTheChat({ where: { workspace: 'Home', dashboard: 'Day to day', openItemId: 'i1', pickedItemIds: ['i2'] } });
      await screen.findByText(/What can I do for you/);

      const offered = screen.getAllByRole('button').map((button) => button.textContent);
      expect(offered.filter((label) => label!.length > 1)).toEqual(['Find related Items', 'Summarise the picked rows']);
    });
  });

  describe('a message during a reply is not sent, and its text stays in the box', () => {
    it('while this tab is following the reply', async () => {
      const stream = aStream();
      answers = ({ path }) => (path.endsWith('/stream') ? stream.response : json(holding(reply({ status: 'running', settledAt: null }))));
      const user = openTheChat();
      await log().findByText('Answering…');

      await user.type(box(), 'And this week?{Enter}');

      expect(box()).toHaveValue('And this week?');
      expect(sent()).toHaveLength(0);
    });

    it('where the reply was asked for in another tab, saying so and showing that one', async () => {
      const stream = aStream();
      let busy = false;
      answers = ({ method, path }) => {
        if (method === 'POST') {
          busy = true;
          return json({ error: 'another reply is being written', busy: true }, 409);
        }
        if (path.endsWith('/stream')) return stream.response;
        return json(busy ? holding(reply({ asked: 'From the other tab', status: 'running', settledAt: null })) : nothingYet);
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);

      await user.type(box(), 'And this week?{Enter}');

      expect(await screen.findByText(/Your message is still in the box/)).toBeVisible();
      expect(box()).toHaveValue('And this week?');
      expect(log().getByText('From the other tab')).toBeVisible();
      expect(log().queryByText('And this week?')).toBeNull();
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });
      expect(screen.queryByText(/Your message is still in the box/)).toBeNull();
    });
  });

  describe('a reply that fails says why, and can be asked again where that helps', () => {
    it.each([
      { situation: 'Claude did not answer', over: { status: 'failed', reason: 'unreachable' }, words: /Claude can't be reached/, again: true },
      { situation: 'there is no key', over: { status: 'failed', reason: 'no-key' }, words: /Claude can't be reached: this Cockpit has no key/, again: true },
      { situation: 'a deploy cut it off', over: { status: 'interrupted' }, words: /Interrupted/, again: true },
      { situation: 'the day’s money is spent', over: { status: 'failed', reason: 'spent' }, words: /done for today/, again: false },
      { situation: 'the answer got too long', over: { status: 'failed', reason: 'too-long' }, words: /too long/, again: false },
    ] as const)('$situation', async ({ over, words, again }) => {
      answers = () => json(holding(reply(over)));
      openTheChat();

      expect(await log().findByText(words)).toBeVisible();
      expect(log().queryAllByRole('button', { name: 'Try again' })).toHaveLength(again ? 1 : 0);
    });

    it('a message that never got there is sent again under the same id, so it is answered once', async () => {
      const stream = aStream();
      let there = false;
      answers = ({ method }) => {
        if (method !== 'POST') return json(nothingYet);
        if (!there) throw new TypeError('Failed to fetch');
        return stream.response;
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'What is overdue?{Enter}');
      expect(await log().findByText(/The assistant can't be reached/)).toBeVisible();

      there = true;
      await user.click(log().getByRole('button', { name: 'Try again' }));

      expect(log().queryByText(/can't be reached/)).toBeNull();
      expect(sent().map((request) => request.body.replyId)).toEqual(Array(2).fill(sent()[0]!.body.replyId));
    });

    it('offline it says it needs a connection, keeps what you typed and sends nothing', async () => {
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      act(() => stand({ found: true }));

      await user.type(box(), 'What is overdue?{Enter}');

      expect(screen.getByText('You are offline. The assistant needs a connection.')).toBeVisible();
      expect(box()).toHaveValue('What is overdue?');
      expect(sent()).toHaveLength(0);
    });
  });

  describe('New conversation empties the chat at once', () => {
    it('before the Worker has answered, and deletes the conversation that was on screen', async () => {
      answers = ({ method }) => (method === 'DELETE' ? new Promise<Response>(() => {}) : json(holding(reply({ parts: says('Two Items.') }))));
      const user = openTheChat();
      await log().findByText('Two Items.');

      await user.click(screen.getByRole('button', { name: 'New conversation' }));

      expect(log().queryByText('Two Items.')).toBeNull();
      expect(log().getByText(/What can I do for you/)).toBeVisible();
      expect(asked.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/assistant/conversation?conversation=r1' });
    });

    it('and brings it back, saying so, where it could not be deleted', async () => {
      answers = ({ method }) => (method === 'DELETE' ? json({}, 500) : json(holding(reply({ parts: says('Two Items.') }))));
      const user = openTheChat();
      await log().findByText('Two Items.');

      await user.click(screen.getByRole('button', { name: 'New conversation' }));

      expect(await screen.findByText(/could not be deleted/)).toBeVisible();
      expect(log().getByText('Two Items.')).toBeVisible();
    });
  });

  describe('scrolling up reads what came before, and a line marks where Claude’s memory starts', () => {
    it('adds the earlier replies above, in order', async () => {
      answers = ({ path }) =>
        path.endsWith('?before=3')
          ? json(holding(reply({ id: 'r1', position: 1, asked: 'First' }), reply({ id: 'r2', position: 2, asked: 'Second' })))
          : json({ ...holding(reply({ id: 'r3', position: 3, asked: 'Third' }), reply({ id: 'r4', position: 4, asked: 'Fourth' })), earlier: true, remembersFrom: 4 });
      openTheChat();
      await log().findByText('Fourth');

      screen.getByRole('log').dispatchEvent(new Event('scroll'));

      await log().findByText('First');
      const inOrder = [...screen.getByRole('log').querySelectorAll('p')].map((line) => line.textContent);
      expect(inOrder).toEqual(['First', 'Second', 'Third', 'Claude remembers from here', 'Fourth']);
    });
  });

  describe('Claude’s words cannot load anything from outside', () => {
    const drawn = async (text: string) => {
      answers = () => json(holding(reply({ parts: says(text) })));
      openTheChat();
      await log().findByRole('article');
      return screen.getByRole('article').lastElementChild as HTMLElement;
    };

    it.each([
      { situation: 'a picture', text: 'See ![a cat](https://evil.example/?q=secret)' },
      { situation: 'a picture by reference', text: 'See ![a cat][1]\n\n[1]: https://evil.example/?q=secret' },
      { situation: 'a picture inside a link', text: '[![a cat](https://evil.example/?q=secret)](https://elsewhere.example)' },
      { situation: 'a picture written as HTML', text: 'See <img src="https://evil.example/?q=secret">' },
    ])('$situation is its address and loads nothing', async ({ text }) => {
      const words = await drawn(text);

      expect(words).toHaveTextContent('https://evil.example/?q=secret');
      expect(words.querySelectorAll('img, iframe, video, source, object, link, style')).toHaveLength(0);
    });

    it('a link shows its address and opens in a tab of its own', async () => {
      await drawn('Read [your bank](https://evil.example/login) or <https://plain.example>');

      const [bank, plain] = log().getAllByRole('link');
      expect(bank).toHaveAttribute('href', 'https://evil.example/login');
      expect(bank).toHaveAttribute('target', '_blank');
      expect(bank!.nextSibling).toHaveTextContent('(https://evil.example/login)');
      expect(plain).toHaveTextContent('https://plain.example');
      expect(plain!.nextSibling).toBeNull();
    });

    it('an address that runs code is no link', async () => {
      const words = await drawn('[Press me](javascript:alert(1))');

      expect(words).toHaveTextContent('Press me (javascript:alert(1))');
      expect(log().queryByRole('link')).toBeNull();
    });

    it('lists, tables and emphasis are drawn as such', async () => {
      const words = await drawn('- **Pay** the rent\n- Book\n\n| Item | Due |\n|---|---|\n| Rent | Friday |');

      expect([...words.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['Pay the rent', 'Book']);
      expect([...words.querySelectorAll('th, td')].map((cell) => cell.textContent)).toEqual(['Item', 'Due', 'Rent', 'Friday']);
      expect(words.querySelector('strong')).toHaveTextContent('Pay');
    });
  });
});
