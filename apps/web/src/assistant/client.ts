import {
  assistantActSchema,
  assistantConversationSchema,
  assistantPartSchema,
  assistantReplySchema,
  assistantSettledSchema,
  type AssistantConversation,
  type AssistantEvent,
  type AssistantKeptItem,
  type AssistantMessage,
  type AssistantReply,
  type AssistantWhere,
} from '@cockpit/shared/assistant';
import { refusal } from '../api/client';

/**
 * How the chat talks to the Worker (`apps/api/src/http/assistant.ts`). Its own
 * rather than part of `api/client.ts`, so it is fetched with the chat, and
 * because a reply is a stream of events rather than one answer.
 */

/** Another reply is running, so the message was not taken. */
export const BUSY = 'busy';

const ADDRESS = '/v1/assistant';

export async function readConversation(before?: number): Promise<AssistantConversation> {
  const res = await fetch(`${ADDRESS}/conversation${before === undefined ? '' : `?before=${before}`}`);
  if (!res.ok) throw refusal('the conversation', res.status);
  const body = (await res.json()) as { replies: unknown[] };
  return assistantConversationSchema.parse({ ...body, replies: body.replies.map(withKnownParts) });
}

/** Deletes the conversation, or `nothing` where that is gone already; the one there now, if any, was begun since. */
export async function deleteConversation(conversation: string): Promise<'deleted' | 'nothing'> {
  const res = await fetch(`${ADDRESS}/conversation?conversation=${encodeURIComponent(conversation)}`, { method: 'DELETE' });
  if (!res.ok) throw refusal('a new conversation', res.status);
  return ((await res.json()) as { result: 'deleted' | 'nothing' }).result;
}

/** The Worker would not take the files of a message, and says why in words for the person. */
export interface FilesRefused {
  refused: string;
}

/** Sends a message, as a form where it has files (issue 2411), so the files go in the same request as the words. */
export async function sendMessage(message: AssistantMessage, files: readonly File[], signal: AbortSignal): Promise<AsyncIterable<AssistantEvent> | typeof BUSY | FilesRefused> {
  const form = new FormData();
  form.set('message', JSON.stringify(message));
  for (const file of files) form.append('file', file, file.name);
  const res = await fetch(
    `${ADDRESS}/messages`,
    files.length > 0
      ? { method: 'POST', body: form, signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message), signal },
  );
  if (res.status === 409) return BUSY;
  if (files.length > 0 && [400, 411, 413, 415].includes(res.status)) {
    const said = (await res.json().catch(() => ({}))) as { error?: string; refused?: true };
    if (said.refused && said.error) return { refused: said.error };
  }
  if (!res.ok || !res.body) throw refusal('the assistant', res.status);
  return eventsIn(res.body);
}

/** Ends the reply, keeping its words. Answers once the Worker has, which nothing on screen waits for. */
export async function stopReply(replyId: string): Promise<void> {
  const res = await fetch(`${ADDRESS}/replies/${encodeURIComponent(replyId)}/stop`, { method: 'POST' });
  if (!res.ok) throw refusal('stopping the assistant', res.status);
}

/** What *Continue* came to: the new reply's stream, or why there is none. */
export type Continued = { events: AsyncIterable<AssistantEvent> } | 'busy' | 'spent' | 'cannot';

/** Goes on from the interrupted reply `from`, in a new reply whose id the Worker works out from it, so two tabs pressing it begin one. */
export async function continueReply(from: string, where: AssistantWhere, signal: AbortSignal): Promise<Continued> {
  const res = await fetch(`${ADDRESS}/replies/${encodeURIComponent(from)}/continue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ where }),
    signal,
  });
  if (res.status === 429) return 'spent';
  if (res.status === 409) return ((await res.json()) as { busy?: true }).busy ? 'busy' : 'cannot';
  if (!res.ok || !res.body) throw refusal('the assistant', res.status);
  return { events: eventsIn(res.body) };
}

/**
 * Yes or No on the card the reply waits at: Yes, the stream of its changes
 * being made; No, or a card answered already, the reply as it stands. `null`
 * where there is no such card, `busy` where another reply is running. On a list
 * of new Items, Yes is Add with `items`, the Items kept as they were left;
 * `invalid` says why the Worker added nothing.
 */
export async function answerCard(replyId: string, yes: boolean, signal: AbortSignal, items?: readonly AssistantKeptItem[]): Promise<AsyncIterable<AssistantEvent> | typeof BUSY | null | { invalid: string }> {
  const res = await fetch(`${ADDRESS}/replies/${encodeURIComponent(replyId)}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(items ? { yes, items } : { yes }),
    signal,
  });
  if (res.status === 404) return null;
  if (res.status === 409) return BUSY;
  if (res.status === 422) return { invalid: ((await res.json()) as { error: string }).error };
  if (!res.ok || !res.body) throw refusal('the assistant', res.status);
  return eventsIn(res.body);
}

/** The rest of a reply that is being written, beginning with all there is so far; `null` where it is no longer being written. */
export async function followReply(replyId: string, signal: AbortSignal): Promise<AsyncIterable<AssistantEvent> | null> {
  const res = await fetch(`${ADDRESS}/replies/${encodeURIComponent(replyId)}/stream`, { signal });
  if (res.status === 404) return null;
  if (!res.ok || !res.body) throw refusal('the assistant', res.status);
  return eventsIn(res.body);
}

async function* eventsIn(body: ReadableStream<Uint8Array>): AsyncGenerator<AssistantEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let held = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      held += decoder.decode(value, { stream: true });
      const events = held.split('\n\n');
      held = events.pop()!;
      for (const event of events) {
        const known = knownEvent(JSON.parse(event.slice('data: '.length)) as AssistantEvent);
        if (known) yield known;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** The event as this version can draw it: what a newer Worker sends that it does not know is left out. */
function knownEvent(event: AssistantEvent): AssistantEvent | null {
  if (event.type === 'reply') return { ...event, reply: assistantReplySchema.parse(withKnownParts(event.reply)) };
  if (event.type === 'part') return assistantPartSchema.safeParse(event.part).success ? event : null;
  if (event.type === 'settled') return { ...event, ...assistantSettledSchema.parse(event) };
  if (event.type === 'act') return assistantActSchema.safeParse(event.act).success ? event : null;
  return event;
}

function withKnownParts(reply: unknown): unknown {
  const { parts, ...rest } = reply as AssistantReply;
  return { ...rest, parts: parts.filter((part) => assistantPartSchema.safeParse(part).success) };
}
