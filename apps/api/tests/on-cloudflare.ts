/**
 * The API tests that run on Cloudflare's own simulation before a merge, as well
 * as on Node: at least one for each thing the stand-in on Node (tests/node)
 * imitates. After a merge every test runs there, except one that starts the
 * simulation itself (`vitest.simulation.config.ts`).
 *
 * **Under one minute on one runner, together.** A file belongs here when it leans
 * on Cloudflare in a way none here does yet, not because it matters.
 */
export const ON_CLOUDFLARE: Readonly<Record<string, readonly string[]>> = {
  'everything the stand-in does': ['tests/integration/accounts/stand-in.test.ts'],
  'opening and changing an account': ['tests/integration/accounts/store.test.ts'],
  'the timer and the queue': ['tests/integration/connectors/connection-check-now.test.ts'],
  files: ['tests/integration/http/attachment-links.test.ts'],
  'the key store': ['tests/integration/http/mcp-title-kept.test.ts'],
  'an object that works on after its caller left, and its streams': ['tests/integration/http/assistant-followed.test.ts'],
  'the register and the visitor’s country': ['tests/integration/http/sign-in-history.test.ts'],
};
