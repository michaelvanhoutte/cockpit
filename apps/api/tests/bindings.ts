/**
 * The values every API test runs with, on Node and on Cloudflare's simulation
 * alike (`vitest.config.ts` and `vitest.simulation.config.ts`). They are laid over
 * the `vars` `wrangler.jsonc` declares for production.
 *
 * `BACKUP_TOKEN` is a secret in a real environment, so it is in neither
 * wrangler.jsonc nor the repository - which leaves the tests needing one,
 * and it is set here rather than in a fixture so that every case reaching
 * an operator route has to carry it deliberately. An environment with no
 * secret set is the one state this cannot express, and it is asked at
 * tests/unit/auth/operator.test.ts instead.
 *
 * The rest is what a deployed environment holds as configuration for
 * signing in. The issuer is one no test can reach on purpose: it is faked
 * at the network boundary (tests/integration/issuer.ts), and naming a
 * `.test` address here is what makes a real request out of the suite fail
 * loudly rather than quietly reach Google.
 */
export const TEST_BINDINGS = {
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
   * On the simulation `.dev.vars` is read along with the rest of the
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
  DIGEST_STAND_IN: '',
  CLEAN_UP_STAND_IN: '',
  DRAFT_STAND_IN: '',
  ASSISTANT_STAND_IN: '',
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
};
