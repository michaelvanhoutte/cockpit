import { randomBytes } from 'node:crypto';
import type { MessageBatch, MessageSendRequest, Queue, QueueRetryOptions, QueueSendOptions } from '@cloudflare/workers-types';
import { loadApp } from './app.js';
import { executionContext, keepRunning } from './execution-context.js';
import { afterMs, realNow } from './real-time.js';
import { onlyOptions, unsupported } from './unsupported.js';

/** How the Worker reads the queue, as `wrangler.jsonc` declares it for production. */
export interface QueueSettings {
  readonly queue: string;
  readonly maxBatchSize: number;
  readonly maxRetries: number;
}

/** A message as it waits: its body in the JSON it travels as. */
interface Waiting {
  readonly id: string;
  readonly sent: number;
  readonly body: string;
  attempts: number;
}

const LARGEST_MESSAGE_BYTES = 128_000;
const LONGEST_DELAY_S = 86_400;
const TURNED_AWAY = 'Unknown Internal Error (15000)';
const NO_BACKLOG = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };

/**
 * How long messages gather before a batch goes out. Cloudflare waits
 * `max_batch_timeout`, a second here, which a test would only be waiting out, so
 * they go as soon as whatever was sent together has been.
 */
const GATHERING_MS = 1;

/** The queue: it hands each message to the Worker's own consumer, again where that asks for it, until its tries run out. */
export class WorkQueue {
  readonly #settings: QueueSettings;
  readonly #env: object;
  readonly #waiting: Waiting[] = [];
  #gathering = false;

  constructor(settings: QueueSettings, env: object) {
    this.#settings = settings;
    this.#env = env;
  }

  readonly binding = {
    send: async (body: unknown, options?: QueueSendOptions) => {
      onlyOptions('Queue.send', options, ['delaySeconds']);
      this.#take([{ ...options, body }]);
      return NO_BACKLOG;
    },
    sendBatch: async (messages: Iterable<MessageSendRequest>, options?: { delaySeconds?: number }) => {
      onlyOptions('Queue.sendBatch', options, ['delaySeconds']);
      const all = [...messages];
      if (all.length === 0) throw new TypeError('sendBatch() requires at least one message');
      this.#take(all.map((message) => ({ ...options, ...message })));
      return NO_BACKLOG;
    },
    metrics: unsupported('Queue.metrics'),
  } as unknown as Queue;

  /** Takes every message, or none where one of them cannot be sent. */
  #take(messages: readonly MessageSendRequest[]): void {
    const taken = messages.map(({ body, delaySeconds = 0, contentType = 'json' }) => {
      if (body === undefined) throw new TypeError('Message body cannot be undefined');
      if (contentType !== 'json') unsupported(`a queue message as ${contentType}`)();
      const text = JSON.stringify(body) as string | undefined;
      if (text === undefined || Buffer.byteLength(text) > LARGEST_MESSAGE_BYTES) throw new Error(TURNED_AWAY);
      const message: Waiting = { id: randomBytes(16).toString('hex'), sent: realNow(), body: text, attempts: 1 };
      return { message, wait: delayMs(delaySeconds) };
    });
    for (const { message, wait } of taken) this.#put(message, wait);
  }

  #put(message: Waiting, wait: number): void {
    if (wait > 0) {
      afterMs(wait, () => this.#put(message, 0));
      return;
    }
    this.#waiting.push(message);
    if (this.#waiting.length >= this.#settings.maxBatchSize) {
      this.#handOver();
    } else if (!this.#gathering) {
      this.#gathering = true;
      afterMs(GATHERING_MS, () => {
        this.#gathering = false;
        this.#handOver();
      });
    }
  }

  #handOver(): void {
    const batch = this.#waiting.splice(0, this.#settings.maxBatchSize);
    if (batch.length > 0) keepRunning(this.#deliver(batch));
  }

  async #deliver(batch: Waiting[]): Promise<void> {
    const { worker } = await loadApp();
    /** What the consumer said of each message: how long to wait before trying it again, or that it is done with. */
    const said = new Map<Waiting, number | 'done'>();
    const ack = (message: Waiting) => {
      if (!said.has(message)) said.set(message, 'done');
    };
    const retry = (message: Waiting, options?: QueueRetryOptions) => {
      if (!said.has(message)) said.set(message, delayMs(options?.delaySeconds ?? 0));
    };
    const handed = {
      queue: this.#settings.queue,
      ...NO_BACKLOG,
      messages: batch.map((message) => ({
        id: message.id,
        timestamp: new Date(message.sent),
        body: JSON.parse(message.body) as unknown,
        attempts: message.attempts,
        ack: () => ack(message),
        retry: (options?: QueueRetryOptions) => retry(message, options),
      })),
      ackAll: () => batch.forEach((message) => ack(message)),
      retryAll: (options?: QueueRetryOptions) => batch.forEach((message) => retry(message, options)),
    };

    try {
      await worker.queue(handed as unknown as MessageBatch, this.#env as never, executionContext());
    } catch (error) {
      // One message's failure is the batch's: each that was not settled is tried again.
      console.error('the queue consumer failed:', error);
      batch.forEach((message) => retry(message));
    }
    for (const [message, wait] of said) {
      if (wait !== 'done') this.#again(message, wait);
    }
  }

  #again(message: Waiting, wait: number): void {
    if (message.attempts > this.#settings.maxRetries) {
      console.error(`a message of ${this.#settings.queue} was dropped after ${message.attempts} tries`);
      return;
    }
    message.attempts += 1;
    this.#put(message, wait);
  }
}

function delayMs(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > LONGEST_DELAY_S) throw new Error(TURNED_AWAY);
  return seconds * 1000;
}
