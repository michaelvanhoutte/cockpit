import { beforeAll, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';

/**
 * Integration level, and its own file: what it arranges is a register in the
 * state a deployed one is in - holding an Email to Cockpit address from before
 * the feature was removed - and applying an update can only happen once. Only
 * the real migration against real D1 shows what such a register becomes;
 * every other file starts from an empty one with every migration applied
 * ("Email to Cockpit removal: two address tables stay in the register and
 * every account store after the feature is gone", issue 2266).
 */
const AT = '2026-11-01T00:00:00.000Z';

/**
 * Everything before the migration that drops the table, and then that one and
 * anything after it - split by where a migration sorts, for the reason
 * google-account-migration.test.ts gives.
 */
const FIRST_WITHOUT_EMAIL_ADDRESSES = '0019';

/** The register's table and index named for an address, of those it has. */
async function whatNamesAnAddress(): Promise<{ type: string; name: string }[]> {
  const { results } = await env.DB.prepare(
    "SELECT type, name FROM sqlite_master WHERE name IN ('email_addresses', 'email_addresses_account') ORDER BY name",
  ).all<{ type: string; name: string }>();
  return results;
}

let beforeTheUpdate: { type: string; name: string }[];
let afterTheUpdate: { type: string; name: string }[];
let statementsRunAgain: number;
let secondRun: unknown;

beforeAll(async () => {
  await applyD1Migrations(
    env.DB,
    inject('migrations').filter((m) => m.name < FIRST_WITHOUT_EMAIL_ADDRESSES),
  );
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants (id, name, created_at) VALUES ('tenant-ada', 'Ada', ?)").bind(AT),
    env.DB.prepare(
      "INSERT INTO email_addresses (local_part, account_id, held_at) VALUES ('k7f3q9xwk7f3q9xwk7f3', 'tenant-ada', ?)",
    ).bind(AT),
  ]);
  beforeTheUpdate = await whatNamesAnAddress();

  await applyD1Migrations(
    env.DB,
    inject('migrations').filter((m) => m.name >= FIRST_WITHOUT_EMAIL_ADDRESSES),
  );
  afterTheUpdate = await whatNamesAnAddress();

  // The deploy that failed after this file had already been applied, retried:
  // its statements run again, not through `applyD1Migrations`, which keeps its
  // own record of what it has applied and would do nothing at all.
  const again = inject('migrations')
    .filter((m) => m.name.startsWith(FIRST_WITHOUT_EMAIL_ADDRESSES))
    .flatMap((m) => m.queries)
    .map((query) => env.DB.prepare(query));
  statementsRunAgain = again.length;
  secondRun = await env.DB.batch(again).then(
    () => null,
    (error: unknown) => error,
  );
});

describe('Accounts', () => {
  describe('the register forgets every Email to Cockpit address, and a second run is harmless', () => {
    it('a register holding an address has neither the table nor its index after the update', () => {
      expect(beforeTheUpdate).toEqual([
        { type: 'table', name: 'email_addresses' },
        { type: 'index', name: 'email_addresses_account' },
      ]);
      expect(afterTheUpdate).toEqual([]);
    });

    it('the update run a second time finishes', () => {
      expect(statementsRunAgain).toBe(2);
      expect(secondRun).toBeNull();
    });
  });
});
