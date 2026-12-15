import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import path from 'node:path';
import { sessionRunReporter } from '../../scripts/lib/vitest-session-reporter.mjs';
import { setAsidePlugin } from '../../scripts/lib/vitest-set-aside.mjs';

/** L1 (tests/unit) and L2 (tests/integration) share this config, as Cockpit's API does. */
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    test: {
      reporters: ['default', sessionRunReporter],
      testTimeout: 20_000,
      disableConsoleIntercept: true,
      setupFiles: ['./tests/integration/apply-migrations.ts'],
      provide: { migrations },
      coverage: { provider: 'istanbul' as const, include: ['src/**/*.ts'], reporter: ['json'] },
    },
    plugins: [
      setAsidePlugin(),
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          compatibilityFlags: ['nodejs_compat'],
          // A read token on disk (.dev.vars) must not arm the import against production in a test: pinned empty, and the address a fake's.
          bindings: { HARNESS_WRITE_KEY: 'test-write-key', PAGE_CACHE_SECONDS: '0', USAGE_READ_TOKEN: '', COCKPIT_URL: 'https://cockpit.test' },
        },
      }),
    ],
  };
});
