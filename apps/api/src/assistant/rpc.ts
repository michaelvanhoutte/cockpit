import type { Rpc } from '@cloudflare/workers-types';
import type { AssistantConversation, AssistantKeptItem, AssistantWhere } from '@cockpit/shared/assistant';
import type { MessageSent } from '../accounts/assistant.js';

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
  send(accountName: string, message: MessageSent): Promise<{ busy: true } | { busy: false; stream: ReadableStream<Uint8Array> }>;
  /** Whether a reply of this id is running or saved: a message sent again, whose files are kept already. */
  knows(accountName: string, replyId: string): Promise<boolean>;
  /**
   * *Continue*: a new reply that goes on from the interrupted reply `from`. Its
   * stream; or that another reply is running (`busy`), that `from` is not the
   * last reply, while it is interrupted or a failed continuation (`cannot`), or that the day's money is spent (`spent`).
   * Pressed again, in this tab or another, it answers the reply the first began.
   */
  continueReply(accountName: string, from: string, where: AssistantWhere): Promise<{ refused: 'busy' | 'cannot' | 'spent'; stream?: undefined } | { refused?: undefined; stream: ReadableStream<Uint8Array> }>;
  /**
   * Yes or No on the card the reply `replyId` waits at. Yes: the stream of the
   * reply making the card's changes. No, or a card answered already: the reply
   * as it stands. A second Yes while its changes are made follows them. `none`
   * where this account has no such reply; `busy` where another runs. On a list
   * of proposed Items, Yes is Add, with the Items kept as they were left
   * (issue 2410): `invalid`, with why, where what was kept is not what the list
   * proposed, and nothing was added.
   */
  answerCard(
    accountName: string,
    replyId: string,
    yes: boolean,
    items?: readonly AssistantKeptItem[],
  ): Promise<{ refused: 'none' | 'busy'; why?: undefined; stream?: undefined } | { refused: 'invalid'; why: string; stream?: undefined } | { refused?: undefined; why?: undefined; stream: ReadableStream<Uint8Array> }>;
  /** Ends the reply `replyId` if it is the one running, keeping its words, and returns once it writes nothing more. Any other id, or none running, changes nothing. */
  stopReply(replyId: string): Promise<'stopped' | 'nothing'>;
  /** The stream of the reply now running, or null where it is not this one. */
  follow(replyId: string): Promise<{ stream: ReadableStream<Uint8Array> } | null>;
  /** *New conversation*: the conversation of this first reply goes whole, its running reply stopped. Any other id deletes nothing. */
  newConversation(accountName: string, conversation: string): Promise<'deleted' | 'nothing'>;
  /** Stops a running reply and returns once it writes nothing more. Asked before the account's store is emptied. */
  stop(): Promise<void>;
}
