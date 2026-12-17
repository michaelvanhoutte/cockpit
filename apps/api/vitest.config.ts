import { fileURLToPath } from 'node:url';
import { unstable_readConfig as readWranglerConfig } from 'wrangler';
import { defineConfig } from 'vitest/config';
import { setAsidePlugin } from '../../scripts/lib/vitest-set-aside.mjs';
import { TEST_BINDINGS } from './tests/bindings.js';
import { OPENS_EMPTY_ACCOUNTS } from './tests/node/opens-empty-accounts.js';
import type { WorkerSettings } from './tests/node/worker-settings.js';
import { existing, onBothRoutes } from './vitest.shared.js';

/**
 * How the API's tests run while work is going on and before a merge: L1
 * (tests/unit) and L2 (tests/integration) on plain Node, with a stand-in for what
 * Cloudflare provides (tests/node). The same files, except one that starts that
 * simulation itself, run unchanged on Cloudflare's own simulation after a merge,
 * and the ones that lean on Cloudflare before it too (`vitest.simulation.config.ts`).
 */

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url).href);

/**
 * The Worker's own configuration, as production has it. Read from `wrangler.jsonc`
 * alone, so a developer's keys in `.dev.vars` never reach a test.
 */
const worker = readWranglerConfig({ config: here('./wrangler.jsonc') });
const [consumer] = worker.queues.consumers ?? [];
if (!consumer) throw new Error('wrangler.jsonc declares no queue consumer, which the queue on Node is read from');

existing(OPENS_EMPTY_ACCOUNTS);

const settings: WorkerSettings = {
  bindings: { ...(worker.vars as Record<string, string>), ...TEST_BINDINGS },
  queue: { queue: consumer.queue, maxBatchSize: consumer.max_batch_size ?? 10, maxRetries: consumer.max_retries ?? 3 },
};

export default defineConfig({
  resolve: {
    alias: { 'cloudflare:test': here('./tests/node/cloudflare-test.ts'), 'cloudflare:workers': here('./tests/node/cloudflare-workers.ts') },
  },
  test: {
    ...onBothRoutes,
    provide: { worker: settings },
    setupFiles: ['./tests/node/setup.ts', './tests/no-model.ts'],
    // Its own code imports `cloudflare:workers`, which only the aliases above can answer.
    server: { deps: { inline: [/workers-oauth-provider/] } },
  },
  plugins: [setAsidePlugin()],
});
