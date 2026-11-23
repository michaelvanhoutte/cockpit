import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { GUEST_DEMO_SEED, accountChanges, guestDemoStatements } from '../../../src/accounts/changes.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import { accountTables } from '../../../src/accounts/backup.js';
import { dropAccountTables, tablesParentsFirst } from '../../../src/accounts/restore.js';
import { inStoreAsItIs, seedRegister, startFromEmpty } from '../seed.js';
import { CAPABILITIES, CAPABILITIES_DAY } from '../../guest-capabilities.js';

/**
 * Integration level: whether a restore of an older guest backup survives what
 * the demo seed writes is a question of a real store at an older shape.
 *
 * **The restore's own replay is driven here step by step**, the way
 * `restoreFrom` (store.ts) drives it: the store dropped, then every change the
 * backup records applied through `runStep` with `replaying` on. That is because
 * the seed a store builds is the shipped demonstration, which holds no
 * whiteboard and no board Panel, and a module cannot be swapped inside the
 * store's own isolate. What is swapped is the seed's statements, for the ones
 * the dataset holding every capability (tests/guest-capabilities.ts) makes.
 * The restore end to end, over the shipped demo, is restore.test.ts's.
 */

/** What a backup from before whiteboards belonged to Panels records: every change before that one, and the seed, which is always last. */
const recordedBefore = (stop: string) => {
  const changes = accountChanges(GUEST_ACCOUNT_NAME);
  const cut = changes.findIndex((change) => change.name === stop);
  expect(cut, `${stop} is not in the list`).toBeGreaterThan(0);
  const before = new Set(changes.slice(0, cut).map((change) => change.name));
  return (name: string) => before.has(name) || name === GUEST_DEMO_SEED;
};

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

/** Replays a guest backup's change list, whose seed writes the capabilities dataset, over an emptied store. */
async function replay(recorded: (name: string) => boolean, replaying: boolean): Promise<number> {
  const statements = guestDemoStatements(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, CAPABILITIES);
  const changes = accountChanges(GUEST_ACCOUNT_NAME)
    .map((change) => (change.name === GUEST_DEMO_SEED ? { ...change, statements } : change))
    .filter((change) => recorded(change.name));
  return inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) => {
    dropAccountTables(sql, tablesParentsFirst(sql, accountTables(sql)));
    for (const change of changes) for (const step of change.statements) runStep(sql, step, { replaying });
    return sql.exec<{ n: number }>('SELECT count(*) AS n FROM workspaces').one().n;
  });
}

describe('Accounts', () => {
  describe('a guest backup from before whiteboards belonged to Panels still restores, whatever the demo seed holds', () => {
    it('skips what the seed writes into newer tables and columns, and still writes what an older shape reads', async () => {
      const workspaces = await replay(recordedBefore('0123-whiteboards-belong-to-panels'), true);

      // The Workspaces, Panels and Items went in; the boxes and stage lists, which that shape cannot hold, were skipped.
      expect(workspaces).toBeGreaterThan(1);
    });

    it('would have failed the whole restore had the seed not flagged them', async () => {
      await expect(replay(recordedBefore('0123-whiteboards-belong-to-panels'), false)).rejects.toThrow();
    });
  });
});
