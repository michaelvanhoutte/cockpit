import { inject } from 'vitest';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { Accounts } from './accounts.js';
import { files } from './files.js';
import { keyStore } from './key-store.js';
import { WorkQueue } from './queue.js';
import { register } from './register.js';
import { fetchFromWorker } from './requests.js';
import { unsupported } from './unsupported.js';

/**
 * Stands in for `cloudflare:test` on Node (`vitest.config.ts`), so a test file
 * runs unchanged there and on Cloudflare's simulation. Everything is in memory
 * and belongs to one test file.
 *
 * **What it does, it does as the simulation does, and what it does not do, it
 * refuses by name** (`unsupported.ts`), since an answer of nothing would let a
 * test pass for the wrong reason. `tests/integration/accounts/stand-in.test.ts`
 * runs on both and holds the two together.
 */
const { bindings, queue: queueSettings } = inject('worker');

const settings: Record<string, unknown> = { ...bindings };
const accounts = new Accounts(settings);
const runners = new Accounts(settings, 'ReplyRunner');

/** The very object the app is handed, so a setting a test changes on it is changed for the app. */
export const env = Object.assign(settings, {
  DB: register(),
  ACCOUNT: accounts.namespace,
  REPLY_RUNNER: runners.namespace,
  ATTACHMENTS: files(),
  OAUTH_KV: keyStore(),
  ENRICHMENT: new WorkQueue(queueSettings, settings).binding,
});

export const SELF = { fetch: (url: RequestInfo | URL, init?: RequestInit) => fetchFromWorker(settings, url, init) };

export { applyD1Migrations } from './register.js';

export async function runInDurableObject<T>(stub: object, work: (instance: unknown, state: DurableObjectState) => T | Promise<T>): Promise<T> {
  const account = await objectBehind(stub);
  return account.event((instance) => work(instance, account.state));
}

export async function runDurableObjectAlarm(stub: object): Promise<boolean> {
  const account = await objectBehind(stub);
  return account.runAlarm();
}

const objectBehind = (stub: object) => (runners.holds(stub) ? runners : accounts).behind(stub);

/** Lets every object go and keeps what it stored, as a deploy does. */
export async function abortAllDurableObjects(): Promise<void> {
  accounts.letAllGo();
  runners.letAllGo();
}

export const evictDurableObject = unsupported('evictDurableObject');
export const listDurableObjectIds = unsupported('listDurableObjectIds');
export const createExecutionContext = unsupported('createExecutionContext');
export const waitOnExecutionContext = unsupported('waitOnExecutionContext');
export const createScheduledController = unsupported('createScheduledController');
export const createMessageBatch = unsupported('createMessageBatch');
export const getQueueResult = unsupported('getQueueResult');
