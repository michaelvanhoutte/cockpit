import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestHarness, unstable_readConfig as readWranglerConfig } from 'wrangler';
import { TEST_BINDINGS } from '../../bindings.js';

/**
 * A release that adds a Durable Object, over an account the release before it
 * filled ("Assistant: going back to an earlier release would fail across its new
 * Durable Object…", issue 2405). Cloudflare's simulation is started as the first
 * migration alone describes the Worker, then again over the same storage with
 * every one.
 *
 * It starts the simulation itself, so it runs on Node only
 * (`vitest.simulation.config.ts` leaves it out). What it cannot show is how
 * Cloudflare records which migrations it has applied: the simulation keeps no
 * such record.
 */

const api = fileURLToPath(new URL('../../../', import.meta.url).href);
const { name, main, compatibility_date, d1_databases, r2_buckets, kv_namespaces, queues, durable_objects, migrations } = readWranglerConfig({ config: `${api}wrangler.jsonc` });
const bindings = durable_objects.bindings as { name: string; class_name: string }[];

/** The Worker with the Durable Objects these `applied` migrations create, and no others. */
const releasedWith = (applied: { tag: string; new_sqlite_classes?: string[] }[]) => {
  const created = applied.flatMap((migration) => migration.new_sqlite_classes ?? []);
  return {
    workers: [
      {
        config: {
          ...{ name, main, compatibility_date, d1_databases, r2_buckets, kv_namespaces, queues },
          durable_objects: { bindings: bindings.filter((binding) => created.includes(binding.class_name)) },
          migrations: applied,
        },
        /** Here rather than in `config`, where a developer's `.dev.vars` would win and a capture would reach the real Claude. */
        vars: TEST_BINDINGS,
      },
    ],
  };
};

const cockpit = createTestHarness({ root: api, ...releasedWith(migrations.slice(0, 1)) });

let cookie = '';
const ask = (path: string, init: { method?: string; body?: string } = {}) =>
  cockpit.fetch(`https://cockpit.test${path}`, { ...init, redirect: 'manual', headers: { cookie, 'content-type': 'application/json' } });

const CAPTURED = ['Call the plumber', 'Send the offer'].map((message, at) => ({ itemId: `018f0000-0000-7000-8000-00000000010${at}`, message }));

/** The Items captured here as the Workspace reads them; the guest's mail and Teams message arrive in their own time and are left out. */
async function itemsIn(workspaceId: string) {
  const { items } = (await (await ask(`/v1/workspaces/${workspaceId}/snapshot`)).json()) as { items: { id: string }[] };
  return items.filter(({ id }) => CAPTURED.some(({ itemId }) => itemId === id));
}

async function readBack(workspaceId: string) {
  const bound = Object.keys(await cockpit.getWorker().getEnv());
  return { objects: bindings.map((each) => each.name).filter((each) => bound.includes(each)), items: await itemsIn(workspaceId) };
}

let before: Awaited<ReturnType<typeof readBack>>;
let after: Awaited<ReturnType<typeof readBack>>;
let runners: string[];

// The starts and the reads are here rather than in the case: each start takes seconds.
beforeAll(async () => {
  await cockpit.listen();
  await cockpit.getWorker().applyD1Migrations('DB');
  cookie = (await ask('/v1/sign-in/guest')).headers.getSetCookie()[0]!.split(';')[0]!;
  const { workspaces } = (await (await ask('/v1/workspaces')).json()) as { workspaces: { id: string }[] };
  const workspaceId = workspaces[0]!.id;
  for (const [at, item] of CAPTURED.entries()) {
    const body = JSON.stringify({ commandId: `018f0000-0000-7000-8000-00000000020${at}`, issuedAt: '2026-12-17T10:00:00.000Z', workspaceId, ...item });
    expect((await ask('/v1/commands/capture_item', { method: 'POST', body })).status).toBe(200);
  }
  before = await readBack(workspaceId);

  await cockpit.update(releasedWith(migrations));
  after = await readBack(workspaceId);
  runners = await cockpit.getWorker().listDurableObjectIds('REPLY_RUNNER');
}, 90_000);

afterAll(() => cockpit.close(), 30_000);

describe('Accounts', () => {
  describe('an account reads the same after a release that adds a new part to Cockpit', () => {
    it('holds the same Items, and the new part holds nothing', () => {
      expect(before.objects).toEqual(['ACCOUNT']);
      expect(before.items).toHaveLength(CAPTURED.length);

      expect(after).toEqual({ objects: ['ACCOUNT', 'REPLY_RUNNER'], items: before.items });
      expect(runners).toEqual([]);
    });
  });
});
