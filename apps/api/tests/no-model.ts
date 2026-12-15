import { env } from 'cloudflare:test';
import type { EnrichmentJob } from '../src/jobs/enrichment.js';

/**
 * No model, in any tier this config drives.
 *
 * `ANTHROPIC_API_KEY` and `EMBEDDINGS_STAND_IN` are pinned empty where the
 * bindings are declared (tests/bindings.ts) because both are values; the Workers
 * AI binding is an object the runtime puts there, so taking it away has to
 * happen inside the worker - which is what a setup file is. Without it every
 * capture in the suite queues a reading and the consumer spends a real call
 * against the real service.
 *
 * A case that wants a reading puts one back on `env` and answers it itself, the
 * same way a case that wants a Claude answer sets the key and fakes the network
 * under it.
 */
Reflect.deleteProperty(env as unknown as Record<string, unknown>, 'AI');

/**
 * **A guest arrival is dropped for every file**: each guest sign-in queues a
 * mail and a Teams message that land twenty and thirty seconds later as Items in
 * the guest account, which under a loaded run is inside a later case comparing
 * what that account holds (`guest-reset.test.ts`). The case about arrivals holds
 * the whole queue itself (`guest-arrivals.test.ts`). Every other job goes
 * through to the real queue.
 */
const queue = env.ENRICHMENT;
env.ENRICHMENT = {
  send: async (body: EnrichmentJob, options?: QueueSendOptions) => {
    if (body.kind === 'guest-arrival') return;
    await queue.send(body, options);
  },
  sendBatch: async (messages: Iterable<MessageSendRequest<EnrichmentJob>>, options?: QueueSendBatchOptions) => {
    await queue.sendBatch(messages, options);
  },
} as unknown as typeof env.ENRICHMENT;
