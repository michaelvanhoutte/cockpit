import type { AssistantFailure } from '@cockpit/shared/assistant';
import type { SaidPart } from '../domain/assistant.js';
import type { Tokens } from '../gateway/attempts.js';
import type { AssistantTool, SpokenMessage } from './prompts/assistant.v5.js';

/**
 * One call to Claude for the assistant, whose words arrive as they are written
 * ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a
 * chat beside the Dashboard and get an answer about your Items", issue 2406).
 * Behind an interface of its own, since only the reply runner asks it.
 */
export interface AssistantAi {
  answer(ask: AssistantAsk): Promise<AssistantAnswer>;
  /**
   * About what reading the call `ask` would make costs, in dollars, before it is
   * made: what the day's dollar is checked against. Its tokens are counted high,
   * but priced at the plain input rate, though writing them to the cache costs a
   * quarter more, so a call can still take the day a little over.
   */
  inputDollars(ask: Pick<AssistantAsk, 'said' | 'tools' | 'last'>): number;
}

export interface AssistantAsk {
  accountName: string;
  /** The remembered conversation, and what this reply has said and looked up so far. */
  said: readonly SpokenMessage[];
  tools: readonly AssistantTool[];
  /** The last call this reply may make: it answers, and looks nothing more up. */
  last: boolean;
  /** Hears words as they arrive, each with which stretch of the answer they belong to. */
  heard: (block: number, text: string) => void;
  /** Told what the call cost, in dollars, whether it ended well or broke off. */
  cost: (dollars: number) => Promise<void>;
  signal: AbortSignal;
}

export interface AssistantAnswer {
  /** Its words and the lookups it asks for, as they are saved. */
  content: SaidPart[];
  /** What it sent, word for word, for the next call of this reply. */
  asSent: readonly unknown[];
  /** Why it stopped: it is done, it waits for lookups, it reached the most words it may write, or it would not answer. */
  ended: 'done' | 'lookups' | 'too-long' | 'declined';
}

/** A call that did not end, and why, as the chat says it. */
export class AssistantBrokeOff extends Error {
  constructor(
    readonly reason: Extract<AssistantFailure, 'unreachable' | 'error'>,
    options?: ErrorOptions,
  ) {
    super(`Claude ${reason === 'unreachable' ? 'could not be reached' : 'refused the request'}`, options);
  }
}

/**
 * A stream that broke off after it began, or that Cockpit ended, with what it had
 * used. **An estimate**: Anthropic counts an answer only once it has ended, and
 * its thinking is never shown.
 */
export class BrokenOffMidway extends Error {
  constructor(
    cause: unknown,
    readonly used: Tokens,
    /** Whether the call is not to be made again: some of its words are on the screen, or it was given its time. */
    readonly final: boolean,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}
