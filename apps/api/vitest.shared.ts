import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { configDefaults, type ViteUserConfig } from 'vitest/config';
import { sessionRunReporter } from '../../scripts/lib/vitest-session-reporter.mjs';

/**
 * What an API test run is, wherever it runs: on Node (`vitest.config.ts`) or on
 * Cloudflare's simulation (`vitest.simulation.config.ts`).
 */
export const onBothRoutes = {
  reporters: ['default', sessionRunReporter],
  globalSetup: ['./tests/integration/global-setup.ts'],
  /**
   * The contract tier is deliberately not part of any run these configs drive:
   * it spends real money against the real Claude API, so it has a config of its
   * own (vitest.contract.config.ts) and is excluded here rather than being left
   * to a naming convention nobody enforces.
   *
   * Added to the defaults rather than replacing them: `exclude` is not merged
   * for you, so writing a list of one's own quietly drops what every other
   * Vitest project in the repository leaves out.
   */
  exclude: [...configDefaults.exclude, 'tests/contract/**'],
  /**
   * **Not a tolerance on anything a case asserts - a guard against a hang,
   * set to what the work here legitimately takes** while every other package's
   * suite runs beside it, which is several times what it takes alone. A case
   * that genuinely hangs still fails, twenty seconds later.
   */
  testTimeout: 20_000,
  /**
   * **Logs go straight to the process's own output, never through Vitest**, or a
   * run can pass and then never end. Captured, every `console.*` is an RPC
   * back to the main process, and a file waits for all of its RPCs before it
   * finishes. A log from work outside the test's own request - a queue batch
   * the consumer runs, a job's retry - that lands after the file's last
   * message is never answered, so the file, and CI's Test job, waits forever
   * with every test passed (cloudflare/workers-sdk issue 15920, "Closing rpc
   * while resolve was pending"). The cost is that a log is not grouped under
   * the case that wrote it.
   */
  disableConsoleIntercept: true,
} satisfies ViteUserConfig['test'];

/**
 * `files`, each a test file under `apps/api`, refused where one is missing:
 * Vitest says nothing about a name that matches no file, so a renamed test would
 * leave its list unnoticed.
 */
export function existing(files: readonly string[]): string[] {
  const missing = files.filter((file) => !existsSync(fileURLToPath(new URL(file, import.meta.url).href)));
  if (missing.length > 0) throw new Error(`Named in a list of test files and not there: ${missing.join(', ')}. Change the list where the file was renamed.`);
  return [...files];
}
