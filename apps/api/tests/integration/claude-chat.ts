import { expect, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { replyAfter, type AssistantConversation, type AssistantEvent, type AssistantReply } from '@cockpit/shared/assistant';
import { ACCOUNT_NAME, asUser, storeNamed } from './seed.js';

/**
 * Claude as the assistant's chat reaches it, faked at the network boundary: the
 * streamed answer in the events the Messages API sends, and the tab's side of
 * the stream the Worker answers with.
 */

/** One answer of Claude's, a piece of words at a time. */
export interface Answer {
  says?: readonly string[];
  /** One call, or several asked together in one answer (ids `toolu_<n>_<i>`). */
  looksUp?: { name: string; input: unknown } | readonly { name: string; input: unknown }[];
  stop?: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal';
  tokens?: { in: number; out: number };
  /** Breaks the connection after the words, as a dropped one does. */
  breaks?: boolean;
  /** Fails in the stream before any words, as an overloaded Claude does after it answered 200. */
  overloaded?: boolean;
  /** Waits for this after its first words, or before anything at all where there are none. */
  until?: Promise<unknown>;
  /** Refuses a request that holds a picture or a PDF, as Claude does one it cannot read. */
  refusesFiles?: boolean;
}

export interface SentToClaude {
  system: { text: string }[];
  tools: { name: string }[];
  messages: {
    role: string;
    content: { type: string; text?: string; content?: string; tool_use_id?: string; is_error?: boolean; source?: { type: string; media_type: string; data: string } }[];
  }[];
}

/** Every request the assistant made of Claude since `claudeAnswers`, in order. */
export const askedOfClaude: SentToClaude[] = [];

/** Claude answers with each of these in turn, and with the last of them from then on. `unreachable` fails the connection. */
export function claudeAnswers(...answers: readonly (Answer | 'unreachable')[]): void {
  askedOfClaude.length = 0;
  env.ANTHROPIC_API_KEY = 'a-test-key';
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'api.anthropic.com') throw new Error(`the suite tried to reach ${url.origin}`);
    const sent = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body)) as SentToClaude;
    const answer = answers[Math.min(askedOfClaude.length, answers.length - 1)]!;
    askedOfClaude.push(sent);
    if (answer === 'unreachable') throw new TypeError('the connection was refused');
    if (answer.refusesFiles && sent.messages.some((message) => message.content.some((block) => block.type === 'image' || block.type === 'document'))) {
      const refusal = { type: 'error', error: { type: 'invalid_request_error', message: 'The PDF specified is not valid.' } };
      return new Response(JSON.stringify(refusal), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return new Response(streamed(answer, init?.signal ?? null), { headers: { 'content-type': 'text/event-stream' } });
  });
}

function streamed(answer: Answer, signal: AbortSignal | null): ReadableStream<Uint8Array> {
  const { says = [], looksUp, tokens = { in: 10, out: 10 }, breaks, overloaded, until } = answer;
  const bytes = new TextEncoder();
  const nth = askedOfClaude.length;
  const write = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
    const tell = (type: string, rest: object) => controller.enqueue(bytes.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`));
    if (says.length === 0 && until) await until;
    tell('message_start', {
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: tokens.in, output_tokens: 1 },
      },
    });
    if (overloaded) {
      tell('error', { error: { type: 'overloaded_error', message: 'Overloaded' } });
      return controller.close();
    }
    let index = 0;
    if (says.length > 0) {
      tell('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const [at, text] of says.entries()) {
        tell('content_block_delta', { index, delta: { type: 'text_delta', text } });
        if (at === 0 && until) await until;
      }
      if (breaks) {
        // A turn later, since a stream that errors drops what nobody has read yet.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return controller.error(new TypeError('the connection was lost'));
      }
      tell('content_block_stop', { index });
      index += 1;
    }
    const calls = looksUp === undefined ? [] : 'name' in looksUp ? [looksUp] : looksUp;
    for (const [at, call] of calls.entries()) {
      const id = 'name' in looksUp! ? `toolu_${nth}` : `toolu_${nth}_${at}`;
      tell('content_block_start', { index, content_block: { type: 'tool_use', id, name: call.name, input: {} } });
      tell('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } });
      tell('content_block_stop', { index });
      index += 1;
    }
    const stopReason = answer.stop ?? (calls.length > 0 ? 'tool_use' : 'end_turn');
    tell('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: tokens.out } });
    tell('message_stop', {});
    controller.close();
  };
  return new ReadableStream({
    start(controller) {
      signal?.addEventListener('abort', () => {
        try {
          controller.error(new DOMException('aborted', 'AbortError'));
        } catch {
          // Already over.
        }
      });
      // Not awaited, so the words written before a wait are read before it ends. A write after an abort fails, and nobody listens.
      void write(controller).catch(() => {});
    },
  });
}

/** Something a case holds Claude's answer back with until it lets go. */
export function aWait(): { until: Promise<void>; letGo: () => void } {
  let letGo = () => {};
  const until = new Promise<void>((resolve) => (letGo = resolve));
  return { until, letGo };
}

const CHAT = 'http://cockpit.test/v1/assistant';

const NOWHERE = { workspace: null, dashboard: null, openItemId: null, pickedItemIds: [], today: '2026-12-17', timeZone: 'Europe/Brussels' };

let messages = 0;
export const aReplyId = () => `018f0000-0000-7000-8000-a${String((messages += 1)).padStart(11, '0')}`;

export function sendMessage(text: string, more: { replyId?: string; where?: object; as?: string } = {}): Promise<Response> {
  return asUser(
    `${CHAT}/messages`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ replyId: more.replyId ?? aReplyId(), text, where: { ...NOWHERE, ...more.where } }),
    },
    more.as,
  );
}

/** A file as the chat sends it: its name, the type the browser says, and its bytes. */
export interface FileToSend {
  name: string;
  type?: string;
  bytes: Uint8Array;
}

/** A message sent with files, as a form, the way the chat sends one. */
export function sendWithFiles(text: string, files: readonly FileToSend[], more: { replyId?: string; as?: string } = {}): Promise<Response> {
  const form = new FormData();
  form.set('message', JSON.stringify({ replyId: more.replyId ?? aReplyId(), text, where: NOWHERE }));
  for (const { name, type, bytes } of files) form.append('file', new File([bytes as Uint8Array<ArrayBuffer>], name, { type: type ?? 'application/octet-stream' }));
  return asUser(`${CHAT}/messages`, { method: 'POST', body: form }, more.as);
}

/** The `n`th file of the message `replyId` answers, as the chat shows it. */
export const fileOf = (replyId: string, n: number, as?: string): Promise<Response> => asUser(`${CHAT}/replies/${replyId}/files/${n}`, {}, as);

/** The Stop button, pressed for a reply. */
export const stopReply = async (replyId: string): Promise<string> =>
  ((await (await asUser(`${CHAT}/replies/${replyId}/stop`, { method: 'POST' })).json()) as { result: string }).result;

/** The Continue button, pressed under the interrupted reply `from`. */
export const continueFrom = (from: string, where: object = {}): Promise<Response> =>
  asUser(`${CHAT}/replies/${from}/continue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ where: { ...NOWHERE, ...where } }),
  });

/** Yes or No pressed on the card the reply `replyId` waits at. */
export const answerCard = (replyId: string, yes: boolean, as?: string): Promise<Response> =>
  asUser(`${CHAT}/replies/${replyId}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yes }) }, as);

/** Add pressed on the list the reply `replyId` waits at, with the Items kept as they were left. */
export const answerList = (replyId: string, items: readonly object[], as?: string): Promise<Response> =>
  asUser(`${CHAT}/replies/${replyId}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yes: true, items }) }, as);

/** A tab that joins a reply being written. */
export const follow = (replyId: string): Promise<Response> => asUser(`${CHAT}/replies/${replyId}/stream`);

const eventIn = (said: string) => JSON.parse(said.slice('data: '.length)) as AssistantEvent;
const after = (reply: AssistantReply, event: AssistantEvent) => replyAfter(reply, event);

/** The reply a stream ends with, as a tab that reads all of it has it. */
export async function replyIn(answered: Response): Promise<AssistantReply> {
  if (answered.status !== 200) throw new Error(`the message was answered ${answered.status}: ${await answered.text()}`);
  const events = (await answered.text()).split('\n\n').filter(Boolean).map(eventIn);
  return events.reduce(after, null as unknown as AssistantReply);
}

/** Asks and waits for the whole answer. */
export const answerTo = async (text: string, more: Parameters<typeof sendMessage>[1] = {}) => replyIn(await sendMessage(text, more));

export const wordsOf = (reply: AssistantReply) => reply.parts.map((part) => (part.kind === 'words' ? part.text : part.kind === 'lookup' ? `(${part.tool} ${part.state})` : `(${part.kind})`)).join('');

export async function conversation(before?: number, as?: string): Promise<AssistantConversation> {
  const answered = await asUser(`${CHAT}/conversation${before === undefined ? '' : `?before=${before}`}`, {}, as);
  if (answered.status !== 200) throw new Error(`the conversation was answered ${answered.status}`);
  return answered.json();
}

export async function newConversation(id: string): Promise<string> {
  const answered = await asUser(`${CHAT}/conversation?conversation=${id}`, { method: 'DELETE' });
  return ((await answered.json()) as { result: string }).result;
}

/**
 * Holds one call of the account's store, from inside it, until the case lets go,
 * so Stop can be pressed while a lookup, a change or the day's money check is
 * under way. Says when that call is reached. A case that holds it calls
 * `putBackTheStore` after.
 *
 * The store and the case pass plain flags, each side polling on its own timer:
 * on Cloudflare's simulation a promise one object settles resumes its waiter as
 * that object, and the case then reads its own response as the store, which fails.
 */
const putBack: (() => void)[] = [];
const whenTrue = async (flag: () => boolean): Promise<void> => {
  while (!flag()) await new Promise((resolve) => setTimeout(resolve, 1));
};
export async function holdingTheStore(method: 'itemsInFull' | 'assistantMoneyLeft' | 'assistantConversationDeleted' | 'panelCatalogue', onCall: number, until: Promise<unknown>): Promise<{ reached: Promise<void> }> {
  const seen: { reached: boolean; let: boolean; abandoned: boolean; failed?: unknown } = { reached: false, let: false, abandoned: false };
  void until.then(
    () => (seen.let = true),
    (error: unknown) => Object.assign(seen, { let: true, failed: error ?? new Error('the hold failed') }),
  );
  await runInDurableObject(storeNamed(ACCOUNT_NAME), (instance) => {
    // On the class, since a call across objects finds only what the class has.
    const store = Object.getPrototypeOf(instance) as Record<string, (this: unknown, ...asked: unknown[]) => unknown>;
    const real = store[method]!;
    let calls = 0;
    store[method] = async function (...asked) {
      calls += 1;
      if (calls === onCall) {
        seen.reached = true;
        await whenTrue(() => seen.let || seen.abandoned);
        if (!seen.let) await new Promise<never>(() => {});
        if (seen.failed !== undefined) throw seen.failed;
      }
      return real.apply(this, asked);
    };
    putBack.push(() => {
      store[method] = real;
      // Ends both polls, so no timer outlives its case. A call never let go stays held, idle, as a deploy leaves it.
      seen.abandoned = !seen.let;
      seen.reached = true;
    });
  });
  return { reached: whenTrue(() => seen.reached) };
}

export const putBackTheStore = (): void => putBack.splice(0).forEach((undo) => undo());

/** Presses Stop, and says when the reply has been told to end, so a case can hold something up until then. */
export function stopped(replyId: string): { pressed: Promise<void>; result: Promise<string> } {
  const ended = vi.spyOn(AbortController.prototype, 'abort');
  const result = stopReply(replyId);
  return { pressed: vi.waitFor(() => expect(ended).toHaveBeenCalled()), result };
}

/** The account's reply runner. */
export const runner = (accountName: string = ACCOUNT_NAME) => env.REPLY_RUNNER!.get(env.REPLY_RUNNER!.idFromName(accountName));
