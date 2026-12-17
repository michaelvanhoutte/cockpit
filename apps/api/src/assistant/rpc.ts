import type { Rpc } from '@cloudflare/workers-types';
import type { AssistantConversation, AssistantMessage } from '@cockpit/shared/assistant';

/**
 * What the Worker asks of an account's reply runner (`reply-runner.ts`). Apart
 * from the class, since a file that imports `cloudflare:workers` may not be
 * reached from `env.ts`, which the web app compiles.
 *
 * A stream is the bytes of server-sent events, one JSON `AssistantEvent` each,
 * the first always the whole reply so far.
 */
export interface ReplyRunnerRpc extends Rpc.DurableObjectBranded {
  /** One page of the conversation, a running reply as far as it is. */
  conversation(accountName: string, before: number | null): Promise<AssistantConversation>;
  /** A message: its reply's stream, or that another reply is running, which takes nothing. The same message again is answered with the same reply. */
  send(accountName: string, message: AssistantMessage): Promise<{ busy: true } | { busy: false; stream: ReadableStream<Uint8Array> }>;
  /** The stream of the reply now running, or null where it is not this one. */
  follow(replyId: string): Promise<{ stream: ReadableStream<Uint8Array> } | null>;
  /** *New conversation*: the conversation of this first reply goes whole, its running reply stopped. Any other id deletes nothing. */
  newConversation(accountName: string, conversation: string): Promise<'deleted' | 'nothing'>;
  /** Stops a running reply and returns once it writes nothing more. Asked before the account's store is emptied. */
  stop(): Promise<void>;
}
