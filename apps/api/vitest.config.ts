import { configDefaults, defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { sessionRunReporter } from '../../scripts/lib/vitest-session-reporter.mjs';

/**
 * L1 (tests/unit) and L2 (tests/integration) share this config: the workers
 * pool runs plain unit tests fine, and only the integration tier touches the
 * real bindings declared here - D1 for the register, and the Durable Object
 * namespace an account's own store lives in (.claude/skills/testing/SKILL.md,
 * "What each level may use").
 */
export default defineConfig({
  test: {
    reporters: ['default', sessionRunReporter],
    globalSetup: ['./tests/integration/global-setup.ts'],
    /**
     * The contract tier is deliberately not part of any run this config drives.
     * `pnpm test` is `vitest run` over everything under `tests/`, and the
     * contract tests spend real money against the real Claude API - so they get
     * a config of their own (vitest.contract.config.ts) and are excluded here
     * rather than being left to a naming convention nobody enforces.
     *
     * Added to the defaults rather than replacing them: `exclude` is not merged
     * for you, so writing a list of one's own quietly drops what every other
     * Vitest project in the repository leaves out.
     */
    exclude: [...configDefaults.exclude, 'tests/contract/**'],
    /**
     * **Nothing in this suite may reach a model, and this is the half of that
     * the bindings need.** `wrangler.jsonc` declares the Workers AI binding,
     * which has no local simulator - so without this every file in the suite
     * would open an authenticated session against Cloudflare before it ran, and
     * a capture would spend real calls against the real service. `env.AI` is
     * taken off `env` here, which is what makes `canReadMeaning` answer false
     * and `enqueueReadingItsMeaning` queue nothing; the cases that want a
     * reading put one back and fake it (tests/integration/http/duplicate-notes.test.ts),
     * exactly as the cases that want a model set `ANTHROPIC_API_KEY` below.
     */
    setupFiles: ['./tests/no-model.ts'],
    /**
     * **Not a tolerance on anything a case asserts - a guard against a hang,
     * set to what the work here legitimately takes.** An integration case makes
     * several real HTTP requests through a real Durable Object and empties six
     * stores plus three D1 tables before each one, and `pnpm test` runs this
     * suite alongside every other package's at once. Measured: cases that take
     * 200-800ms on an idle machine reach six seconds under that, so Vitest's
     * 5s default fired on contention rather than on anything under test - three
     * panel-layout cases and a bulk screen-size delete, none of them related to
     * each other or to the change that finally tipped them.
     *
     * A case that genuinely hangs still fails, twenty seconds later.
     */
    testTimeout: 20_000,
    /**
     * **Logs go straight to workerd's output, never through Vitest**, or a
     * run can pass and then never end. Captured, every `console.*` is an RPC
     * back to the main process, and a file waits for all of its RPCs before it
     * finishes. A log from work outside the test's own request - a queue batch
     * the real consumer runs, a job's retry - that lands after the file's last
     * message is never answered, so the file, and CI's Test job, waits forever
     * with every test passed (cloudflare/workers-sdk issue 15920, "Closing rpc
     * while resolve was pending"). The cost is that a log is not grouped under
     * the case that wrote it.
     */
    disableConsoleIntercept: true,
    // Only collected when run with `--coverage` (tools/test-explorer's
    // "branches nothing takes" column, docs/test-explorer-spec.md §6.3) —
    // `pnpm test` stays fast, coverage is opt-in.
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
      //
      // `BACKUP_TOKEN` is a secret in a real environment, so it is in neither
      // wrangler.jsonc nor the repository - which leaves the tests needing one,
      // and it is set here rather than in a fixture so that every case reaching
      // an operator route has to carry it deliberately. An environment with no
      // secret set is the one state this cannot express, and it is asked at
      // tests/unit/auth/operator.test.ts instead.
      //
      // The rest is what a deployed environment holds as configuration for
      // signing in. The issuer is one no test can reach on purpose: it is faked
      // at the network boundary (tests/integration/issuer.ts), and naming a
      // `.test` address here is what makes a real request out of the suite fail
      // loudly rather than quietly reach Google.
      miniflare: {
        compatibilityFlags: ['nodejs_compat'],
        bindings: {
          BACKUP_TOKEN: 'test-operator-secret',
          /**
           * Production's three recording tokens (`gateway/receive.ts`), set
           * here for the reason `BACKUP_TOKEN` is, and distinct from it and
           * from each other so a case can tell which one opened the route.
           * The suite runs as production (`wrangler.jsonc`'s own
           * `ENVIRONMENT`); a case about another environment sets it on `env`
           * for itself.
           */
          USAGE_TOKEN_STAGING: 'test-staging-usage-token',
          USAGE_TOKEN_CI: 'test-ci-usage-token',
          USAGE_TOKEN_LOCAL: 'test-local-usage-token',
          /** What the Harness Monitor reads under (`gateway/feed.ts`), distinct from the four above. */
          USAGE_READ_TOKEN: 'test-usage-read-token',
          /**
           * Empty for the reason `ANTHROPIC_API_KEY` is: a developer's own
           * recording token in `.dev.vars` would let a case spend a key on
           * the strength of one it never set. The address too, so nothing a
           * case runs can reach a real production.
           */
          USAGE_RECORDING_TOKEN: '',
          USAGE_RECORDING_URL: '',
          /**
           * **Empty, and that is a safety property rather than a default.**
           * `.dev.vars` is read into this pool along with the rest of the
           * Worker's configuration, so a developer's real Anthropic key would
           * otherwise reach every case that captures anything - and the queue
           * consumer this repository declares would spend it, from the test
           * suite, against the real API. Empty means `aiFor` answers with
           * nothing and the job stops before it opens an account, which is what
           * keeps every other case deterministic. The cases that need a service
           * set one on `env` for themselves and fake the network under it.
           */
          ANTHROPIC_API_KEY: '',
          /**
           * Empty for the same reason, and it is the other half of what
           * `tests/no-model.ts` does: that file takes the `AI` binding off
           * `env`, which a setup file has to because the runtime puts it there,
           * while this is a value and a developer who has set it in `.dev.vars`
           * to drive `pnpm dev` would otherwise have every capture in the suite
           * queue a reading ("Flag a captured note that says what another one
           * already said", issue 407).
           */
          EMBEDDINGS_STAND_IN: '',
          /** Empty for the same reason: a case that wants a transcriber sets the stand-in on `env` itself. */
          TRANSCRIPTION_STAND_IN: '',
          RESTATE_STAND_IN: '',
          LABEL_STAND_IN: '',
          CLEAN_UP_STAND_IN: '',
          DRAFT_STAND_IN: '',
          REWRITE_STAND_IN: '',
          /**
           * No debounce window, so a refresh queued by a filing or a
           * correction is delivered as soon as the real queue would deliver
           * anything. The cases about the window hold their own messages
           * rather than waiting one out (tests/integration/http/refresh-debounce.test.ts).
           */
          REPROPOSE_DEBOUNCE_SECONDS: '0',
          OIDC_ISSUER: 'https://issuer.test',
          /**
           * Set, as production sets it: an environment that offers guest
           * sign-in is the one most cases here should be standing in. The
           * environment that does *not* offer it is staging, and the case that
           * asks what happens there takes this off `env` for itself
           * (tests/integration/http/sign-in.test.ts).
           */
          GUEST_SIGN_IN: 'true',
          /**
           * Where this Cockpit receives Email to Cockpit mail ("Get an Email
           * to Cockpit address, and receive mail at it", issue 1466), set as an
           * environment that receives mail sets it. The case about one that
           * receives none takes it off `env` for itself.
           */
          EMAIL_DOMAIN: 'mail.cockpit.test',
          GOOGLE_CLIENT_ID: 'cockpit-test',
          GOOGLE_CLIENT_SECRET: 'a-secret-that-proves-nothing-here',
          /**
           * `https`, as a deployment's is: the OAuth library refuses to name
           * a plain-`http` address as what a token is for, except on a
           * loopback host ("Connect Claude to Cockpit, and capture an item
           * from it", issue 599). Cases reach the Worker at either scheme;
           * this is only where a sign-in or an app is sent back to.
           */
          APP_ORIGIN: 'https://cockpit.test',
          /**
           * What a deployment holds for connecting a source account
           * ("Connect a Microsoft Teams source account", issue 485), set here
           * so the flow runs as it runs anywhere else - against the same
           * faked issuer signing in uses, since `OIDC_ISSUER` above stands in
           * for both (`src/auth/issuer.ts`). The client id is the same
           * `cockpit-test` because the issuer mints one audience.
           *
           * The key is 32 bytes of base64 and nothing about it is secret: it
           * seals credentials that only exist inside a test run. The case
           * about an environment that cannot connect anything takes these off
           * `env` for itself, the same way the guest-sign-in case does.
           */
          MS_CLIENT_ID: 'cockpit-test',
          MS_CLIENT_SECRET: 'a-secret-that-proves-nothing-here',
          /**
           * The Azure Bot this Cockpit's saved messages would be signed for
           * ("Save a Teams message to Cockpit", issue 486). Set here so the
           * ingress address exists at all; the case about an environment with
           * no bot behind it takes it off `env` for itself.
           */
          MS_BOT_APP_ID: '11111111-2222-3333-4444-555555555555',
          /**
           * Gmail's own Google client ("Connect a Gmail account to a
           * workspace, and disconnect it", issue 724), against the same
           * faked issuer and so the same one audience as the pair above.
           */
          GMAIL_CLIENT_ID: 'cockpit-test',
          GMAIL_CLIENT_SECRET: 'a-secret-that-proves-nothing-here',
          CONNECTOR_CREDENTIAL_KEY: 'Y29ja3BpdC10ZXN0LWNvbm5lY3Rvci1rZXktMDAwMDA=',
        },
      },
    }),
  ],
});
