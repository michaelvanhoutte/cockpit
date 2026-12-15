import type { ExecutionContext } from '@cloudflare/workers-types';
import { unsupported } from './unsupported.js';

/** Work the app left running behind its answers. */
const running = new Set<Promise<unknown>>();

/**
 * Keeps `work` in view until it ends. One that fails is written to the console,
 * as Cloudflare logs it, since no caller is left to tell.
 */
export function keepRunning(work: Promise<unknown>): void {
  const watched: Promise<unknown> = Promise.resolve(work)
    .catch((error: unknown) => console.error('work left running behind an answer failed:', error))
    .finally(() => running.delete(watched));
  running.add(watched);
}

/** How long work left behind has to end once a test file is done: Cloudflare's own limit. */
export const LONGEST_MS = 30_000;

/** Waits for what is still running behind an answer, and for what that leaves running in turn. */
export async function whatIsStillRunning(): Promise<void> {
  const started = performance.now();
  while (running.size > 0 && performance.now() - started < LONGEST_MS) {
    await Promise.race([Promise.all(running), new Promise((resolve) => setTimeout(resolve, LONGEST_MS).unref())]);
  }
}

export function executionContext(): ExecutionContext {
  const context = {
    waitUntil: keepRunning,
    passThroughOnException: unsupported('ExecutionContext.passThroughOnException'),
    abort: unsupported('ExecutionContext.abort'),
    props: {},
  };
  return context as unknown as ExecutionContext;
}
