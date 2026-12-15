import type { QueueSettings } from './queue.js';

/** The Worker's configuration as the tests run it, read once for a run by `vitest.config.ts`. */
export interface WorkerSettings {
  readonly bindings: Readonly<Record<string, string>>;
  readonly queue: QueueSettings;
}

declare module 'vitest' {
  export interface ProvidedContext {
    worker: WorkerSettings;
  }
}
