import { defineConfig } from 'vitest/config';
import { sessionRunReporter } from '../../scripts/lib/vitest-session-reporter.mjs';
import { setAsidePlugin } from '../../scripts/lib/vitest-set-aside.mjs';

export default defineConfig({
  plugins: [setAsidePlugin()],
  test: {
    reporters: ['default', sessionRunReporter],
    // Only collected when run with `--coverage` (tools/test-explorer's
    // "branches nothing takes" column, tools/test-explorer/README.md, "Coverage") —
    // `pnpm test` stays fast, coverage is opt-in.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', '**/index.ts'],
      reporter: ['json'],
    },
  },
});
