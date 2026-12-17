import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { setAsidePlugin } from '../../scripts/lib/vitest-set-aside.mjs';
import { TEST_BINDINGS } from './tests/bindings.js';
import { ON_CLOUDFLARE } from './tests/on-cloudflare.js';
import { existing, onBothRoutes } from './vitest.shared.js';

/**
 * The API's tests on Cloudflare's own simulation, with its D1, Durable Object,
 * R2, KV and queue behind them (`pnpm --filter @cockpit/api test:simulation`).
 * Every one but the one left out below runs here after a merge; `--mode before-merge` narrows the run to
 * the ones `tests/on-cloudflare.ts` names. Everyday runs are on Node
 * (`vitest.config.ts`).
 */
export default defineConfig(({ mode }) => ({
  test: {
    ...onBothRoutes,
    /** Starts the simulation itself, which cannot be done from inside it. */
    exclude: [...onBothRoutes.exclude, ...existing(['tests/integration/accounts/reply-runner-added.test.ts'])],
    ...(mode === 'before-merge' ? { include: existing(Object.values(ON_CLOUDFLARE).flat()) } : {}),
    /**
     * Takes the Workers AI binding off `env`, which `wrangler.jsonc` declares and
     * nothing simulates: left on, every file would open an authenticated session
     * against Cloudflare before it ran, and a capture would spend real calls.
     */
    setupFiles: ['./tests/no-model.ts'],
    // Only collected when run with `--coverage` (tools/test-explorer's
    // "branches nothing takes" column, tools/test-explorer/README.md, "Coverage") —
    // CI's run after a merge collects it, and nothing else pays for it.
    //
    // provider is 'istanbul', not 'v8', unlike the other two packages: the
    // Workers runtime this pool tests inside has no `node:inspector` Session
    // API, so V8's native coverage cannot attach at all (confirmed locally —
    // it throws `ERR_METHOD_NOT_IMPLEMENTED` — and is Cloudflare's own
    // documented position: https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/#code-coverage).
    // Istanbul instruments the source at transform time instead, which works
    // inside the worker. Both providers emit the same istanbul-shaped
    // coverage-final.json, so tools/test-explorer/src/analyze/coverage.js
    // merges all three packages' output uniformly regardless of provider.
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', '**/index.ts'],
      reporter: ['json'],
    },
  },
  plugins: [
    setAsidePlugin(),
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // No binding here talks to Cloudflare, and none may: the Workers AI
      // binding this config declares is remote-only, so leaving this on makes
      // the suite open an authenticated session before it runs - on a
      // contributor's machine and on a CI runner alike - and bills whatever it
      // then calls. Off, the binding is still declared and simply never
      // reached; `setupFiles` above is what takes it off `env` so that nothing
      // tries.
      remoteBindings: false,
      // The Workers Vitest plugin's own module evaluator needs Node builtins inside
      // the worker runtime; this is test-only and does not affect the
      // deployed Worker's compatibility flags in wrangler.jsonc.
      miniflare: {
        compatibilityFlags: ['nodejs_compat'],
        bindings: TEST_BINDINGS,
      },
    }),
  ],
}));
