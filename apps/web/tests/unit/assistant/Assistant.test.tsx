import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssistantConversation, AssistantEvent, AssistantReply } from '@cockpit/shared/assistant';
import { Assistant } from '../../../src/assistant/Assistant';
import { resetStanding, stand } from '../../../src/offline';
import { weekdayDayLabel } from '../../../src/dateFormat';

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

type Asked = { method: string; path: string; body: { replyId: string; text: string; where: unknown }; files: File[]; signal: AbortSignal | null | undefined };

/** What a request sent: its JSON, or for a message with files, the form's message and its files. */
function bodyOf(body: RequestInit['body']): Pick<Asked, 'body' | 'files'> {
  if (body instanceof FormData) return { body: JSON.parse(body.get('message') as string) as Asked['body'], files: body.getAll('file') as File[] };
  return { body: body ? (JSON.parse(body as string) as Asked['body']) : (null as never), files: [] };
}
let asked: Asked[];
let answers: (request: Asked) => Response | Promise<Response>;

beforeEach(() => {
  resetStanding();
  stand({ connecting: false });
  asked = [];
  answers = () => json(nothingYet);
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const request = { method: init.method ?? 'GET', path, ...bodyOf(init.body), signal: init.signal };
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

    it.each([
      { place: 'an open Item and picked rows', openItemId: 'i1', pickedItemIds: ['i2'], offers: ['Break it into steps', 'Suggest a next action', 'Find related Items', 'Plan them over this week', 'Summarise the picked rows'] },
      { place: 'nothing open or picked', openItemId: null, pickedItemIds: [], offers: ['Sort out my Inbox', 'What needs me today?', 'Chart this Workspace', 'Turn text into Items'] },
    ])('offers what it can do with $place, and says under the box that it asks before it deletes', async ({ openItemId, pickedItemIds, offers }) => {
      openTheChat({ where: { workspace: 'Home', dashboard: 'Day to day', openItemId, pickedItemIds } });
      await screen.findByText(/What can I do for you/);

      const offered = screen.getAllByRole('button').map((button) => button.textContent);
      expect(offered.filter((label) => label!.length > 1)).toEqual(offers);
      expect(screen.getByText('It can be wrong. It asks before it deletes.')).toBeVisible();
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
      { situation: 'a deploy cut it off, which has Continue in its place', over: { status: 'interrupted' }, words: /Interrupted/, again: false },
      { situation: 'the day’s money is spent', over: { status: 'failed', reason: 'spent' }, words: /done for today/, again: false },
      { situation: 'a file would cost more than a day to read', over: { status: 'failed', reason: 'too-long-to-read' }, words: /This file is too long to read in a day/, again: false },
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

    it('a message that never got there is still there once the connection is back', async () => {
      answers = ({ method }) => {
        if (method === 'POST') throw new TypeError('Failed to fetch');
        return json(holding(reply({ asked: 'From before' })));
      };
      const user = openTheChat();
      await log().findByText('From before');
      await user.type(box(), 'And this week?{Enter}');
      await log().findByText(/Your message was not sent/);

      act(() => stand({ found: true }));
      act(() => stand({ found: false }));

      await vi.waitFor(() => expect(asked.filter((request) => request.method === 'GET')).toHaveLength(2));
      expect(await log().findByRole('button', { name: 'Try again' })).toBeVisible();
      expect(log().getByText('And this week?')).toBeVisible();
    });

    it('a message being sent as the connection goes is not lost either', async () => {
      answers = ({ method, signal }) =>
        method === 'POST' ? new Promise<Response>((_, refuse) => signal!.addEventListener('abort', () => refuse(signal!.reason as Error))) : json(nothingYet);
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'And this week?{Enter}');

      act(() => stand({ found: true }));

      expect(await log().findByText(/Your message was not sent/)).toBeVisible();
      expect(log().getByText('And this week?')).toBeVisible();
    });

    it('one sent again while another tab’s is being answered goes back in the box', async () => {
      let there = false;
      answers = ({ method, path }) => {
        if (path.endsWith('/stream')) return aStream().response;
        if (method !== 'POST') return json(there ? holding(reply({ asked: 'From the other tab', status: 'running', settledAt: null })) : nothingYet);
        if (!there) throw new TypeError('Failed to fetch');
        return json({ error: 'another reply is being written', busy: true }, 409);
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'And this week?{Enter}');
      await log().findByText(/Your message was not sent/);

      there = true;
      await user.type(box(), 'And next?');
      await user.click(log().getByRole('button', { name: 'Try again' }));

      expect(await screen.findByText(/Your message is still in the box/)).toBeVisible();
      expect(box()).toHaveValue('And this week?\nAnd next?');
    });

    it('one this version does not know the reason of still reads, with the rest of the conversation', async () => {
      answers = () => json(holding(reply({ asked: 'First' }), reply({ id: 'r2', position: 2, status: 'failed', reason: 'made-up-later' as never })));
      openTheChat();

      expect(await log().findByText('First')).toBeVisible();
      expect(log().getByText(/Something went wrong in Cockpit/)).toBeVisible();
    });

    it('an answer whose connection broke is shown as it was saved, also where another tab has asked since', async () => {
      const mine = reply({ status: 'running', settledAt: null });
      const next = reply({ id: 'r2', position: 2, asked: 'From the other tab', status: 'running', settledAt: null });
      let reads = 0;
      answers = ({ path }) => {
        if (path.endsWith('/r1/stream')) return json({}, 404);
        if (path.endsWith('/r2/stream')) return aStream().response;
        return json((reads += 1) === 1 ? holding(mine) : holding(reply({ parts: says('Two Items.') }), next));
      };
      openTheChat();

      expect(await log().findByText('Two Items.')).toBeVisible();
      expect(log().getByText('From the other tab')).toBeVisible();
      expect(asked.some((request) => request.path.endsWith('/r2/stream'))).toBe(true);
      expect(log().queryByText(/connection was lost/)).toBeNull();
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

    it('and shows the one another tab began since, saying so, where it was that one that is kept', async () => {
      let deleted = false;
      answers = ({ method }) => {
        if (method === 'DELETE') {
          deleted = true;
          return json({ result: 'nothing' });
        }
        return json(deleted ? holding(reply({ id: 'r9', asked: 'From the other tab' })) : holding(reply({ parts: says('Two Items.') })));
      };
      const user = openTheChat();
      await log().findByText('Two Items.');

      await user.click(screen.getByRole('button', { name: 'New conversation' }));

      expect(await screen.findByText(/begun in another tab/)).toBeVisible();
      expect(log().getByText('From the other tab')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'New conversation' }));
      expect(asked.filter((request) => request.method === 'DELETE').at(-1)!.path).toContain('conversation=r9');
    });

    it('a second time before the first is done, and sends no message typed in between', async () => {
      let done = () => {};
      answers = ({ method }) =>
        method === 'DELETE' ? new Promise<Response>((resolve) => (done = () => resolve(json({ result: 'deleted' })))) : json(holding(reply({ parts: says('Two Items.') })));
      const user = openTheChat();
      await log().findByText('Two Items.');
      await user.click(screen.getByRole('button', { name: 'New conversation' }));
      const first = done;
      await user.type(box(), 'Never mind{Enter}');

      await user.click(screen.getByRole('button', { name: 'New conversation' }));
      await act(async () => {
        first();
        done();
      });

      expect(log().queryByText('Never mind')).toBeNull();
      expect(sent()).toHaveLength(0);
    });

    it('and brings it back, saying so, where it could not be deleted', async () => {
      answers = ({ method }) => (method === 'DELETE' ? json({}, 500) : json(holding(reply({ parts: says('Two Items.') }))));
      const user = openTheChat();
      await log().findByText('Two Items.');

      await user.click(screen.getByRole('button', { name: 'New conversation' }));

      expect(await screen.findByText(/could not be deleted/)).toBeVisible();
      expect(log().getByText('Two Items.')).toBeVisible();
    });

    it('also where it was pressed twice', async () => {
      let fail = () => {};
      answers = ({ method }) =>
        method === 'DELETE' ? new Promise<Response>((resolve) => (fail = () => resolve(json({}, 500)))) : json(holding(reply({ parts: says('Two Items.') })));
      const user = openTheChat();
      await log().findByText('Two Items.');

      await user.dblClick(screen.getByRole('button', { name: 'New conversation' }));
      await act(async () => fail());

      expect(await screen.findByText(/could not be deleted/)).toBeVisible();
      expect(log().getByText('Two Items.')).toBeVisible();
    });
  });

  describe('Stop ends the answer at once and keeps its words', () => {
    /** A chat with a reply running in it, its stream open. */
    async function aRunningReply() {
      const stream = aStream();
      let stopped = () => {};
      const stopAnswered = new Promise<void>((resolve) => (stopped = resolve));
      answers = ({ method, path }) => {
        if (path.endsWith('/stop')) return stopAnswered.then(() => json({ result: 'stopped' }));
        if (method === 'POST') return sent().filter((one) => one.path.endsWith('/messages')).length === 1 ? stream.response : aStream().response;
        return json(nothingYet);
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'What is overdue?{Enter}');
      const { replyId } = sent()[0]!.body;
      await stream.sends({ type: 'reply', reply: reply({ id: replyId, status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'words', part: 'w1', text: 'Two Items' });
      return { user, stream, replyId, stopAnswered: stopped };
    }

    it('takes the place of Send while a reply runs, and draws it stopped before the Worker has answered', async () => {
      const { user, replyId } = await aRunningReply();
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Stop' }));

      expect(log().getByText('Stopped.')).toBeVisible();
      expect(log().getByText('Two Items')).toBeVisible();
      expect(log().queryByText('Answering…')).toBeNull();
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
      expect(asked.filter((request) => request.path === `/v1/assistant/replies/${replyId}/stop` && request.method === 'POST')).toHaveLength(1);
    });

    it('is not told of a message typed after it until the Worker has answered it, so the two never meet', async () => {
      const { user, stopAnswered } = await aRunningReply();
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      await user.type(box(), 'Something else{Enter}');
      // Drawn at once, and not sent while the Worker still writes the old answer.
      expect(log().getByText('Something else')).toBeVisible();
      const messages = () => sent().filter((request) => request.path.endsWith('/messages'));
      expect(messages()).toHaveLength(1);

      stopAnswered();

      await vi.waitFor(() => expect(messages()).toHaveLength(2));
      expect(messages()[1]!.body.text).toBe('Something else');
    });

    it('where the Worker had ended it already, shows the end it reached', async () => {
      const { user, stream } = await aRunningReply();
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });
      expect(log().queryByText('Stopped.')).toBeNull();
      expect(log().getByText('Two Items')).toBeVisible();
    });

    it('on a message still waiting for the first Stop, ends it without ever sending it', async () => {
      const { user, stopAnswered } = await aRunningReply();
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      await user.type(box(), 'Something else{Enter}');
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      expect(log().getAllByText('Stopped.')).toHaveLength(2);

      stopAnswered();
      await act(async () => {});

      // Never sent, so it was no answer that was stopped: it leaves the chat and its words are back in the box.
      expect(log().getAllByText('Stopped.')).toHaveLength(1);
      expect(box()).toHaveValue('Something else');

      expect(sent().filter((request) => request.path.endsWith('/messages'))).toHaveLength(1);
    });

    it('says so where Stop never got there, and shows what the Worker holds', async () => {
      const stream = aStream();
      let reads = 0;
      answers = ({ method, path }) => {
        if (path.endsWith('/stop')) throw new TypeError('Failed to fetch');
        if (method === 'POST') return stream.response;
        if (path.endsWith('/stream')) return aStream().response;
        reads += 1;
        return json(reads === 1 ? nothingYet : holding(reply({ status: 'running', settledAt: null, parts: says('Two Items') })));
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'What is overdue?{Enter}');

      await user.click(await screen.findByRole('button', { name: 'Stop' }));

      expect(await screen.findByText(/Stop did not reach Cockpit/)).toBeVisible();
    });
  });

  describe('Continue goes on from an interrupted reply', () => {
    const cutOff = reply({ id: 'r1', status: 'interrupted', parts: says('Half an answer') });

    it('is the button under Interrupted, with Try again gone, and sends where you are for a reply of its own', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(cutOff)));
      const user = openTheChat();
      expect(await log().findByText(/Interrupted/)).toBeVisible();
      expect(log().queryByRole('button', { name: 'Try again' })).toBeNull();

      await user.click(log().getByRole('button', { name: 'Continue' }));

      expect(sent()).toHaveLength(1);
      expect(sent()[0]!.path).toBe('/v1/assistant/replies/r1/continue');
      expect(sent()[0]!.body).toMatchObject({ where: { workspace: 'Home', dashboard: 'Day to day', today: '2026-12-17' } });
      // A reply of its own, with no message of yours above it, under the old one, whose words stay.
      expect(log().getByText('Half an answer')).toBeVisible();
      expect(log().getAllByRole('article')).toHaveLength(2);
      await stream.sends({ type: 'reply', reply: reply({ id: 'r1.continued', position: 2, asked: '', status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'words', part: '1-0', text: ' and the rest.' });
      expect(log().getByText('and the rest.')).toBeVisible();
      expect(log().getAllByText('What is overdue?')).toHaveLength(1);
    });

    it('is only under the last reply, and is gone while another is being written', async () => {
      answers = () => json(holding(cutOff, reply({ id: 'r2', position: 2, asked: 'Then this', parts: says('Done.') })));
      openTheChat();
      await log().findByText('Then this');
      expect(log().getByText(/Interrupted/)).toBeVisible();
      expect(log().queryByRole('button', { name: 'Continue' })).toBeNull();
    });

    it('has Try again under the reply that went on from it where Claude could not be reached, which goes on from the same words', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(cutOff, reply({ id: 'r1.continued', position: 2, asked: '', status: 'failed', reason: 'unreachable' }))));
      const user = openTheChat();
      expect(await log().findByText(/Claude can't be reached/)).toBeVisible();

      await user.click(log().getByRole('button', { name: 'Try again' }));

      expect(sent().map((request) => request.path)).toEqual(['/v1/assistant/replies/r1.continued/continue']);
      await stream.sends({ type: 'reply', reply: reply({ id: 'r1.continued2', position: 3, asked: '', status: 'running', settledAt: null }), remembersFrom: null });
      expect(log().getAllByRole('article')).toHaveLength(3);
    });

    it('has no Try again under a failed continuation that another reply has followed', async () => {
      answers = () => json(holding(cutOff, reply({ id: 'r1.continued', position: 2, asked: '', status: 'failed', reason: 'unreachable' }), reply({ id: 'r3', position: 3, asked: 'Then this' })));
      openTheChat();

      await log().findByText('Then this');
      expect(log().queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('pressed and then Stop, ends the reply without waiting on a request that is not made yet', async () => {
      const stream = aStream();
      answers = ({ method, path }) => (path.endsWith('/stop') ? json({ result: 'stopped' }) : method === 'POST' ? stream.response : json(holding(cutOff)));
      const user = openTheChat();
      await user.click(await log().findByRole('button', { name: 'Continue' }));
      await user.click(screen.getByRole('button', { name: 'Stop' }));

      await stream.sends({ type: 'reply', reply: reply({ id: 'r1.continued', position: 2, asked: '', status: 'running', settledAt: null }), remembersFrom: null });
      expect(log().getByText('Stopped.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
      const order = sent().map((request) => request.path);
      expect(order.indexOf('/v1/assistant/replies/r1/continue')).toBeLessThan(order.indexOf('/v1/assistant/replies/r1.continued/stop'));
    });

    it('where the day’s money is spent, says so, begins no reply, and leaves Continue where it is', async () => {
      answers = ({ method }) => (method === 'POST' ? json({ error: 'the assistant is done for today', spent: true }, 429) : json(holding(cutOff)));
      const user = openTheChat();
      await user.click(await log().findByRole('button', { name: 'Continue' }));

      expect(await screen.findByText(/The assistant is done for today. It answers again from/)).toBeVisible();
      expect(log().getAllByRole('article')).toHaveLength(1);
      expect(log().getByRole('button', { name: 'Continue' })).toBeInTheDocument();
    });

    it('where another tab went on first, shows that reply being written', async () => {
      let read = 0;
      answers = ({ method, path }) => {
        if (method === 'POST') return json({ error: 'only the last reply, while it is interrupted or a failed continuation, can be gone on from', cannot: true }, 409);
        if (path.endsWith('/stream')) return aStream().response;
        read += 1;
        return json(read === 1 ? holding(cutOff) : holding(cutOff, reply({ id: 'r1.continued', position: 2, asked: '', status: 'running', settledAt: null })));
      };
      const user = openTheChat();
      await user.click(await log().findByRole('button', { name: 'Continue' }));

      expect(await vi.waitFor(() => log().getAllByRole('article'))).toHaveLength(2);
      expect(log().queryByRole('button', { name: 'Continue' })).toBeNull();
    });
  });

  describe('a tab that comes back into focus shows what happened meanwhile', () => {
    const comesBack = () => act(async () => void window.dispatchEvent(new Event('focus')));

    it('follows a reply another tab began, and shows its words', async () => {
      const stream = aStream();
      let there = holding(reply({ id: 'r1', parts: says('Old answer') }));
      answers = ({ path }) => (path.endsWith('/stream') ? stream.response : json(there));
      openTheChat();
      await log().findByText('Old answer');

      there = holding(
        reply({ id: 'r1', parts: says('Old answer') }),
        reply({ id: 'r2', position: 2, asked: 'Asked elsewhere', status: 'running', settledAt: null, parts: says('So far') }),
      );
      await comesBack();

      expect(await log().findByText('Asked elsewhere')).toBeVisible();
      expect(log().getByText('So far')).toBeVisible();
      await vi.waitFor(() => expect(asked.some((request) => request.path === '/v1/assistant/replies/r2/stream')).toBe(true));
      await stream.sends({ type: 'reply', reply: reply({ id: 'r2', position: 2, asked: 'Asked elsewhere', status: 'running', settledAt: null, parts: says('So far') }), remembersFrom: null });
      await stream.sends({ type: 'words', part: 'w1', text: ' and more' });
      expect(log().getByText('So far and more')).toBeVisible();
    });

    it('leaves alone a reply that this tab streamed, which the Worker numbers differently when it is read back', async () => {
      const stream = aStream();
      let there: AssistantConversation = nothingYet;
      answers = ({ method }) => (method === 'POST' ? stream.response : json(there));
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.type(box(), 'What is overdue?{Enter}');
      const { replyId } = sent()[0]!.body;
      await stream.sends({ type: 'reply', reply: reply({ id: replyId, status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'words', part: '1-0', text: 'Two Items' });
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });
      const words = log().getByText('Two Items');
      there = holding(reply({ id: replyId, asked: 'What is overdue?', parts: [{ kind: 'words', id: '0-0', text: 'Two Items' }] }));
      const reads = asked.filter((request) => request.path.includes('/conversation')).length;

      await comesBack();

      await vi.waitFor(() => expect(asked.filter((request) => request.path.includes('/conversation')).length).toBeGreaterThan(reads));
      expect(log().getByText('Two Items')).toBe(words);
    });

    it('does not bring back a conversation that this tab is deleting', async () => {
      let letDelete = () => {};
      answers = ({ method }) =>
        method === 'DELETE' ? new Promise<Response>((resolve) => (letDelete = () => resolve(json({ result: 'deleted' })))) : json(holding(reply({ id: 'r1', parts: says('Old answer') })));
      const user = openTheChat();
      await log().findByText('Old answer');
      await user.click(screen.getByRole('button', { name: 'New conversation' }));
      expect(log().queryByText('Old answer')).toBeNull();

      await comesBack();

      expect(log().queryByText('Old answer')).toBeNull();
      letDelete();
    });

    it('does not drop a message that was sent and answered while its read was on the way', async () => {
      const stream = aStream();
      let letRead = () => {};
      let slow = false;
      answers = ({ method }) => {
        if (method === 'POST') return stream.response;
        return slow ? new Promise<Response>((resolve) => (letRead = () => resolve(json(nothingYet)))) : json(nothingYet);
      };
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      slow = true;
      window.dispatchEvent(new Event('focus'));
      await user.type(box(), 'What is overdue?{Enter}');
      const { replyId } = sent()[0]!.body;
      await stream.sends({ type: 'reply', reply: reply({ id: replyId, status: 'running', settledAt: null }), remembersFrom: null });
      await stream.sends({ type: 'words', part: '1-0', text: 'Two Items' });
      await stream.sends({ type: 'settled', status: 'done', reason: null, settledAt: A_TIME });

      letRead();
      await act(async () => {});

      expect(log().getByText('Two Items')).toBeVisible();
    });

    it('empties where another tab deleted the conversation', async () => {
      let there: AssistantConversation = holding(reply({ id: 'r1', parts: says('Old answer') }));
      answers = () => json(there);
      openTheChat();
      await log().findByText('Old answer');

      there = nothingYet;
      await comesBack();

      expect(await screen.findByText(/What can I do for you/)).toBeVisible();
      expect(log().queryByText('Old answer')).toBeNull();
    });

    it('shows how a reply ended meanwhile, and leaves what is on screen alone where nothing changed', async () => {
      let there: AssistantConversation = holding(reply({ id: 'r1', status: 'interrupted', parts: says('Half') }));
      answers = () => json(there);
      openTheChat();
      await log().findByText(/Interrupted/);

      await comesBack();
      expect(log().getByText(/Interrupted/)).toBeVisible();

      there = holding(reply({ id: 'r1', status: 'interrupted', parts: says('Half') }), reply({ id: 'r1.continued', position: 2, asked: '', parts: says('The rest') }));
      await comesBack();
      expect(await log().findByText('The rest')).toBeVisible();
    });

    it('does nothing while this tab is following a reply, or offline', async () => {
      const stream = aStream();
      answers = ({ path }) => (path.endsWith('/stream') ? stream.response : json(holding(reply({ status: 'running', settledAt: null }))));
      openTheChat();
      await log().findByText('Answering…');
      const reads = asked.filter((request) => request.path.includes('/conversation')).length;

      await comesBack();

      expect(asked.filter((request) => request.path.includes('/conversation'))).toHaveLength(reads);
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

    it('keeps what you are reading where it is, also while words arrive below', async () => {
      const stream = aStream();
      let bring = () => {};
      answers = ({ path }) => {
        if (path.endsWith('/stream')) return stream.response;
        if (path.endsWith('?before=2')) return new Promise<Response>((resolve) => (bring = () => resolve(json(holding(reply({ asked: 'First' }))))));
        return json({ ...holding(reply({ id: 'r2', position: 2, asked: 'Second', status: 'running', settledAt: null })), earlier: true });
      };
      openTheChat();
      await log().findByText('Second');
      const area = screen.getByRole('log');
      let height = 1_000;
      Object.defineProperty(area, 'scrollHeight', { get: () => height });
      await stream.sends({ type: 'words', part: 'w1', text: 'Two ' });
      area.scrollTop = 0;
      area.dispatchEvent(new Event('scroll'));

      height = 1_020;
      await stream.sends({ type: 'words', part: 'w1', text: 'Items.' });
      expect(area.scrollTop).toBe(0);
      height = 1_520;
      await act(async () => bring());

      await log().findByText('First');
      expect(area.scrollTop).toBe(500);
    });
  });

  describe('files can be added and taken off before sending (issue 2411)', () => {
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const aPicture = (name: string) => new File([new Uint8Array([...PNG, 0, 0, 0, 13])], name, { type: 'image/png' });
    const aPdf = (name: string) => new File(['%PDF-1.4\n'], name, { type: 'application/pdf' });
    const chips = () => within(screen.getByRole('group', { name: 'Files to send' }));
    const form = () => screen.getByRole('form', { name: 'Message' });

    // jsdom has neither, so each is put on for these and taken off after.
    beforeEach(() => {
      URL.createObjectURL = vi.fn(() => 'blob:here');
      URL.revokeObjectURL = vi.fn();
    });
    afterEach(() => {
      Reflect.deleteProperty(URL, 'createObjectURL');
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    });

    it('pasted, dropped and picked, one taken off, the rest go with the words', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(nothingYet));
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);

      fireEvent.paste(box(), { clipboardData: { files: [aPicture('screenshot.png')], getData: () => '' } });
      expect(await screen.findByText('screenshot.png')).toBeVisible();
      fireEvent.drop(form(), { dataTransfer: { files: [aPdf('list.pdf')], types: ['Files'] } });
      expect(await screen.findByText('list.pdf')).toBeVisible();
      await user.upload(screen.getByLabelText('Pictures or PDFs to send'), aPicture('whiteboard.png'));
      expect(await screen.findByText('whiteboard.png')).toBeVisible();
      await user.click(chips().getByRole('button', { name: 'Remove list.pdf' }));

      await user.type(box(), 'Make Items of these{Enter}');

      expect(sent()[0]!.body).toMatchObject({ text: 'Make Items of these' });
      expect(sent()[0]!.files.map((file) => file.name)).toEqual(['screenshot.png', 'whiteboard.png']);
      expect(screen.queryByRole('group', { name: 'Files to send' })).toBeNull();
      expect(within(log().getByRole('list', { name: 'Files sent' })).getAllByRole('listitem')).toHaveLength(2);
    });

    it('a file that is not a picture or a PDF is refused naming it, whatever it is called', async () => {
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);

      await user.upload(screen.getByLabelText('Pictures or PDFs to send'), new File(['Call Anna'], 'list.png', { type: 'image/png' }));

      expect(await screen.findByText('“list.png” is not a picture or a PDF, so it can\'t be sent.')).toBeVisible();
      expect(screen.queryByRole('group', { name: 'Files to send' })).toBeNull();
    });

    it('refused by Cockpit, the words and the files stay in the box with the reason', async () => {
      answers = ({ method }) =>
        method === 'POST' ? json({ error: '“huge.png” is 9,000 × 100 pixels. Claude takes a picture of at most 8,000 pixels a side.', refused: true }, 413) : json(nothingYet);
      const user = openTheChat();
      await screen.findByText(/What can I do for you/);
      await user.upload(screen.getByLabelText('Pictures or PDFs to send'), aPicture('huge.png'));
      await screen.findByText('huge.png');

      await user.type(box(), 'Read this{Enter}');

      expect(await screen.findByText(/Claude takes a picture of at most 8,000 pixels a side\. Your message is still in the box\./)).toBeVisible();
      expect(box()).toHaveValue('Read this');
      expect(chips().getByText('huge.png')).toBeVisible();
      expect(log().queryByText('Read this')).toBeNull();
    });

    it('a paste with words is left to the box, though a spreadsheet sends a picture of its cells with them', async () => {
      openTheChat();
      await screen.findByText(/What can I do for you/);

      fireEvent.paste(box(), { clipboardData: { files: [aPicture('cells.png')], getData: (type: string) => (type === 'text/plain' ? 'Pay rent\tFriday' : '') } });

      expect(screen.queryByRole('group', { name: 'Files to send' })).toBeNull();
    });

    it('refused by Cockpit, a card the message would have answered still waits', async () => {
      const card: AssistantReply['parts'][number] = {
        kind: 'card',
        id: 'r1',
        answer: 'waiting',
        changes: [{ id: 'c0', what: 'delete', itemId: 'i0', workspaceId: 'w1', title: 'Pay rent', fields: [], state: 'asked', why: null }],
      };
      answers = ({ method }) => (method === 'POST' ? json({ error: '“huge.png” is too large.', refused: true }, 413) : json(holding(reply({ status: 'waiting', parts: [card] }))));
      const user = openTheChat();
      await log().findByText('Delete this Item?');
      await user.upload(screen.getByLabelText('Pictures or PDFs to send'), aPicture('huge.png'));
      await screen.findByText('huge.png');

      await user.type(box(), 'Read this{Enter}');

      expect(await screen.findByText(/Your message is still in the box\./)).toBeVisible();
      expect(log().getByRole('button', { name: /^Delete/ })).toBeVisible();
    });

    it('Try again on a failed message read back sends its files again, fetched from Cockpit', async () => {
      const failed = reply({ id: 'r1', asked: '', status: 'failed', reason: 'unreachable', files: [{ name: 'board.png', type: 'image/png', size: 12 }] });
      answers = ({ method, path }) => {
        if (path === '/v1/assistant/replies/r1/files/0') return new Response(aPicture('board.png'), { headers: { 'content-type': 'image/png' } });
        return method === 'POST' ? aStream().response : json(holding(failed));
      };
      const user = openTheChat();

      await user.click(await log().findByRole('button', { name: 'Try again' }));

      // Not to be pressed twice while the files come back.
      expect(log().queryByRole('button', { name: 'Try again' })).toBeNull();
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.files.map((file) => [file.name, file.type])).toEqual([['board.png', 'image/png']]);
    });

    it('a message read back shows its picture from Cockpit and its PDF by name', async () => {
      answers = () => json(holding(reply({ id: 'r1', files: [{ name: 'board.png', type: 'image/png', size: 10 }, { name: 'list.pdf', type: 'application/pdf', size: 10 }] })));
      openTheChat();

      const files = within(await log().findByRole('list', { name: 'Files sent' }));
      expect(files.getByRole('link', { name: 'Open board.png' }).querySelector('img')).toHaveAttribute('src', '/v1/assistant/replies/r1/files/0');
      expect(files.getByRole('link', { name: 'Open list.pdf' })).toHaveTextContent('list.pdf');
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
      { situation: 'a picture by reference inside a quote', text: '> See ![a cat][1]\n>\n> [1]: https://evil.example/?q=secret' },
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

    it('a link goes where Claude’s own words say, not where a text it quotes does', async () => {
      await drawn('See [the plan][1]\n\n[1]: https://good.example\n\n> [1]: https://evil.example');

      expect(log().getByRole('link')).toHaveAttribute('href', 'https://good.example');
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

  /** The line that names a change, whose words are split over several elements. */
  const lineAbout = (title: string) => log().findByText((_, element) => element?.tagName === 'P' && (element.textContent ?? '').includes(title));

  describe('the chat says what each change was, in Cockpit’s words', () => {
    const aChange = (over: Partial<Extract<AssistantReply['parts'][number], { kind: 'change' }>>): AssistantReply['parts'][number] => ({
      kind: 'change',
      id: 'c1',
      what: 'change',
      itemId: 'i1',
      workspaceId: 'w1',
      title: 'Pay rent',
      fields: [],
      state: 'done',
      why: null,
      ...over,
    });

    it('a due date, status, priority, title, Panel and description, each old and new', async () => {
      const fields = [
        { field: 'title', from: 'Pay rent', to: 'Pay the rent' },
        { field: 'dueDate', from: '2026-12-17', to: '2026-12-18' },
        { field: 'status', from: 'To do', to: 'Done' },
        { field: 'priority', from: null, to: 'high' },
        { field: 'panels', from: 'Inbox', to: 'Home ▸ Bills' },
        { field: 'description', from: null, to: 'Before the 20th' },
      ];
      answers = () => json(holding(reply({ parts: [aChange({ fields })] })));
      openTheChat();

      const line = (await lineAbout('Pay rent')).closest('div')!;
      expect(line).toHaveTextContent('Changed Pay rent');
      expect([...line.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
        'Title: Pay rent → Pay the rent',
        `Due date: ${weekdayDayLabel('2026-12-17')} → ${weekdayDayLabel('2026-12-18')}`,
        'Status: To do → Done',
        'Priority: none → High',
        'Panel: Inbox → Home ▸ Bills',
        'Description: none → Before the 20th',
      ]);
    });

    it('a change Cockpit refused says why, and is not listed as made', async () => {
      answers = () => json(holding(reply({ parts: [aChange({ state: 'refused', why: 'priority must be low, normal or high.' })] })));
      openTheChat();

      const line = (await lineAbout('Pay rent')).closest('div')!;
      expect(line).toHaveTextContent("Couldn't change Pay rent");
      expect(line).toHaveTextContent('priority must be low, normal or high.');
      expect(line.querySelectorAll('li')).toHaveLength(0);
    });

    it('a change refused partway lists what it changed before, and a failed reply holding it offers no Try again', async () => {
      const partway = aChange({ state: 'refused', why: 'Not changed: stage.', fields: [{ field: 'title', from: 'Pay rent', to: 'Pay the rent' }] });
      answers = () => json(holding(reply({ status: 'failed', reason: 'unreachable', parts: [partway] })));
      openTheChat();

      const line = (await lineAbout('Pay rent')).closest('div')!;
      expect([...line.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['Title: Pay rent → Pay the rent']);
      expect(log().getByText(/Claude can't be reached/)).toBeVisible();
      // Asked again, the same change could be made twice.
      expect(log().queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('a category, a colour and a wait, each old and new', async () => {
      const fields = [
        { field: 'category', from: null, to: 'Home' },
        { field: 'colour', from: null, to: 'red' },
        { field: 'waiting', from: null, to: '3 days' },
      ];
      answers = () => json(holding(reply({ parts: [aChange({ fields })] })));
      openTheChat();

      const line = (await lineAbout('Pay rent')).closest('div')!;
      expect([...line.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['Category: none → Home', 'Colour: none → Red', 'Waiting for a reply: no → 3 days']);
    });

    it('cut off between making it and saving how it went, it may have been made', async () => {
      answers = () => json(holding(reply({ status: 'interrupted', parts: [aChange({ state: 'unknown', what: 'delete' })] })));
      openTheChat();

      expect(await lineAbout('Pay rent')).toHaveTextContent('May have deleted Pay rent: it may have been made');
    });
  });

  describe('a card asks first, naming each Item, and only your press answers it', () => {
    const card = (answer: 'waiting' | 'yes' | 'no', state: 'asked' | 'done' | 'declined' = 'asked'): AssistantReply['parts'][number] => ({
      kind: 'card',
      id: 'r1',
      answer,
      changes: ['Pay rent', 'Call Ada'].map((title, at) => ({ id: `c${at}`, what: 'delete' as const, itemId: `i${at}`, workspaceId: 'w1', title, fields: [], state, why: null })),
    });

    it('says what it will do with Cockpit’s words, and Yes sends the card’s answer and draws the changes as they are made', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(reply({ status: 'waiting', parts: [card('waiting')] }))));
      const user = openTheChat();

      expect(await log().findByText('Delete these 2 Items?')).toBeVisible();
      expect(log().getByText('Pay rent')).toBeVisible();
      expect(log().getByText('Call Ada')).toBeVisible();
      await user.click(log().getByRole('button', { name: 'Delete 2 Items' }));

      expect(sent()).toEqual([expect.objectContaining({ path: '/v1/assistant/replies/r1/answer', body: { yes: true } })]);
      expect(log().queryByRole('button', { name: 'Delete 2 Items' })).toBeNull();
      await stream.sends({ type: 'reply', reply: reply({ status: 'running', settledAt: null, parts: [card('yes', 'done')] }), remembersFrom: null });
      expect(log().getAllByText(/Deleted/)).toHaveLength(2);
      expect(log().getByText('You said yes')).toBeVisible();
    });

    it('Stop pressed right after Yes waits for the Worker to take the Yes, so it stops the changes being made', async () => {
      let taken = () => {};
      const yesTaken = new Promise<void>((resolve) => (taken = resolve));
      answers = ({ method, path }) => {
        if (path.endsWith('/stop')) return json({ result: 'stopped' });
        if (method === 'POST') return yesTaken.then(() => aStream().response);
        return json(holding(reply({ status: 'waiting', parts: [card('waiting')] })));
      };
      const user = openTheChat();

      await user.click(await log().findByRole('button', { name: 'Delete 2 Items' }));
      await user.click(screen.getByRole('button', { name: 'Stop' }));

      expect(sent().map((request) => request.path)).toEqual(['/v1/assistant/replies/r1/answer']);
      await act(async () => taken());
      expect(sent().map((request) => request.path)).toEqual(['/v1/assistant/replies/r1/answer', '/v1/assistant/replies/r1/stop']);
    });

    it('Cancel answers No, and the card shows nothing was made', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(reply({ status: 'waiting', parts: [card('waiting')] }))));
      const user = openTheChat();

      await user.click(await log().findByRole('button', { name: 'Cancel' }));
      await stream.sends({ type: 'reply', reply: reply({ parts: [card('no', 'declined')] }), remembersFrom: null });

      expect(sent()[0]).toMatchObject({ path: '/v1/assistant/replies/r1/answer', body: { yes: false } });
      expect(log().getAllByText(/Not deleted/)).toHaveLength(2);
      expect(log().getByText('You cancelled this')).toBeVisible();
    });

    it('a new message instead declines it', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(reply({ status: 'waiting', parts: [card('waiting')] }))));
      const user = openTheChat();
      await log().findByText('Delete these 2 Items?');

      await user.type(box(), 'Leave them{Enter}');

      expect(sent()[0]!.path).toBe('/v1/assistant/messages');
      expect(log().getByText('You cancelled this')).toBeVisible();
      expect(log().queryByRole('button', { name: 'Delete 2 Items' })).toBeNull();
    });
  });

  describe('a card of changes to the layout lists each in plain words, and scrolls inside the card (issue 2412)', () => {
    type Layout = Extract<AssistantReply['parts'][number], { kind: 'card' }>['changes'][number];
    const list = (id: string, title: string, lines: string[], state: Layout['state'] = 'asked', why: string | null = null): Layout => ({ id, what: 'layout', itemId: null, workspaceId: null, title, fields: [], lines, state, why });
    const card = (answer: 'waiting' | 'yes' | 'no', changes: Layout[]): AssistantReply['parts'][number] => ({ kind: 'card', id: 'r1', answer, changes });
    const SET_UP = (state: Layout['state'] = 'asked') => [
      list('c1', 'Dashboards', ['Add the Dashboard “Plan” to the Workspace “Rent”'], state),
      list('c2', 'Panels', ['Add the Panel “Ideas” to the Dashboard “Plan”, at the end', 'Add the Panel “Quotes” to the Dashboard “Plan”, at the end', 'Add the Panel “Decide” to the Dashboard “Plan”, at the end', 'Set the Panel “Ideas”: shown as a board by step'], state),
    ];

    it('a new Dashboard with three Panels and a setting changed: every change on the card, counted, and Yes makes them', async () => {
      const stream = aStream();
      answers = ({ method }) => (method === 'POST' ? stream.response : json(holding(reply({ status: 'waiting', parts: [card('waiting', SET_UP())] }))));
      const user = openTheChat();

      expect(await log().findByText('Make these 5 changes?')).toBeVisible();
      for (const line of SET_UP().flatMap((one) => one.lines!)) expect(log().getByText(line)).toBeVisible();
      expect(log().getByText('Dashboards')).toBeVisible();
      expect(log().getByText('Panels')).toBeVisible();
      await user.click(log().getByRole('button', { name: 'Yes, make all 5' }));

      expect(sent()).toEqual([expect.objectContaining({ path: '/v1/assistant/replies/r1/answer', body: { yes: true } })]);
      await stream.sends({ type: 'reply', reply: reply({ status: 'running', settledAt: null, parts: [card('yes', SET_UP('done'))] }), remembersFrom: null });
      expect(log().getAllByText(/Changed/)).toHaveLength(2);
      expect(log().getByText('You said yes')).toBeVisible();
    });

    it('more changes than fit scroll inside the card, with the question and Yes always in view', async () => {
      const many = list('c1', 'Panels', Array.from({ length: 60 }, (_, at) => `Add the Panel “Panel ${at + 1}” to the Dashboard “Plan”, at the end`));
      answers = () => json(holding(reply({ status: 'waiting', parts: [card('waiting', [many])] })));
      openTheChat();

      const changes = await log().findByRole('list', { name: 'The changes' });

      expect(await log().findByText('Make these 60 changes?')).toBeVisible();
      expect(within(changes).getAllByRole('listitem').length).toBeGreaterThanOrEqual(60);
      // The list is what scrolls, and can be reached by keyboard; the question and the buttons are outside it.
      expect(changes.className).toMatch(/overflow-y-auto/);
      expect(changes).toHaveAttribute('tabindex', '0');
      expect(changes.parentElement!.className).toMatch(/max-h-/);
      expect(changes).not.toContainElement(log().getByRole('button', { name: 'Yes, make all 60' }));
      expect(changes).not.toContainElement(log().getByText('Make these 60 changes?'));
    });

    it('a look at how Cockpit is set up is said so, not as a look through Items', async () => {
      answers = () => json(holding(reply({ status: 'done', parts: [{ kind: 'lookup', id: 'l1', tool: 'read_structure', state: 'done' }] })));
      openTheChat();

      expect(await log().findByText('Looked at how Cockpit is set up')).toBeVisible();
      expect(log().queryByText(/Items/)).toBeNull();
    });

    it('a list refused after the card was shown says why, and what was not made', async () => {
      const refused = [
        list('c1', 'Dashboards', ['Add the Dashboard “Plan” to the Workspace “Rent”'], 'refused', 'Something changed after the card was shown, so none of this was made. No Workspace is called “Rent”.'),
        list('c2', 'Panels', ['Add the Panel “Ideas” to the Dashboard “Plan”, at the end'], 'refused', 'An earlier list on this card was not made, and this one was written to follow it, so it was left as it is.'),
      ];
      answers = () => json(holding(reply({ status: 'done', parts: [card('yes', refused)] })));
      openTheChat();

      expect(await log().findByText(/No Workspace is called “Rent”/)).toBeVisible();
      expect(log().getByText(/earlier list on this card was not made/)).toBeVisible();
      expect(log().getAllByText(/Couldn't change/)).toHaveLength(2);
    });
  });
});
