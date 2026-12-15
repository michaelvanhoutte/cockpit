import { defineConfig } from 'vitest/config';
import { sessionRunReporter } from '../../../scripts/lib/vitest-session-reporter.mjs';
import { setAsidePlugin } from '../../../scripts/lib/vitest-set-aside.mjs';

/**
 * The tiers that run on every change. `tests/contract/` is deliberately not
 * among them - it reaches Microsoft Graph itself, so it has a config of its own
 * (vitest.contract.config.ts) and a schedule rather than a push.
 */
export default defineConfig({
  plugins: [setAsidePlugin()],
  test: {
    reporters: ['default', sessionRunReporter],
    include: ['tests/unit/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // `index.ts` is the connector itself, not a barrel (see Teams' config).
      exclude: ['src/**/*.d.ts'],
      reporter: ['json'],
    },
  },
});
