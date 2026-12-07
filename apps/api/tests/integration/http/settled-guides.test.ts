import { beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { ACCOUNT_WIDE, CORE_GUIDE, type WorkspaceSnapshot } from '@cockpit/shared';
import { createAccountDb } from '../../../src/accounts/client.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { settledGuidesQuery } from '../../../src/accounts/repo.js';
import {
  ACCOUNT_NAME,
  OTHER_USER_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inStoreAsItIs,
  seedRegister,
  signInAs,
  startFromEmpty,
  storeNamed,
} from '../seed.js';

/**
 * Integration level, through the real Worker: which guides an account has
 * settled is rows in its own store, read into every Workspace's snapshot and
 * written by one change whose rule (the first settle stands) is the table's
 * own conflict rule ("Getting started: nothing remembers which tours an account
 * has finished…", issue 2190). Who counts as new when the rows first appear is
 * tests/integration/accounts/getting-started.test.ts's.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const AT = '2026-12-06T10:00:00.000Z';
const LATER = '2026-12-06T10:05:00.000Z';

function settle(body: Record<string, unknown>, { userId, cookie }: { userId?: string; cookie?: string } = {}) {
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: ACCOUNT_WIDE, ...body }),
  };
  return cookie
    ? SELF.fetch('http://cockpit.test/v1/commands/settle_guide', init)
    : asUser('http://cockpit.test/v1/commands/settle_guide', init, userId);
}

async function guidesOn(workspaceId: string = WORKSPACE_ID, userId?: string): Promise<WorkspaceSnapshot['guides']> {
  const response = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`, undefined, userId);
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as WorkspaceSnapshot).guides;
}

/** What the account's store holds of guides, and how many settles it has logged, brought up to date first. */
async function storedFor(accountName: string) {
  const opened = await storeNamed(accountName).workspaces(accountName);
  if (opened.status !== 'ok') throw new Error(JSON.stringify(opened));
  return inStoreAsItIs(accountName, (sql) => ({
    rows: sql.exec('SELECT tenant_id, name, how, settled_at FROM account_guides ORDER BY name').toArray(),
    logged: sql.exec<{ n: number }>("SELECT count(*) AS n FROM commands WHERE name = 'settle_guide'").one().n,
  }));
}

/** A guest's session cookie, from pressing *Continue as guest*. */
async function asANewGuest(): Promise<string> {
  const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
  return back.headers
    .getSetCookie()
    .map((one) => one.split(';')[0]!)
    .find((one) => one.startsWith('cockpit_session='))!;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await signInAs();
  await signInAs(OTHER_USER_ID);
  seq = 0;
});

describe('Onboarding', () => {
  describe('a Workspace carries exactly the guides its account has settled, on every Workspace of the account', () => {
    const situations = [
      { situation: 'nothing settled', arrange: async () => {}, read: () => guidesOn(), expected: [] },
      {
        situation: 'the core tour settled as finished',
        arrange: async () => expect((await settle({ name: CORE_GUIDE, how: 'finished' })).status).toBe(200),
        read: () => guidesOn(),
        expected: [{ name: CORE_GUIDE, how: 'finished', settledAt: AT }],
      },
      {
        situation: 'settled, then read from another Workspace of the same account',
        arrange: async () => {
          await alsoWorkspaces();
          expect((await settle({ name: CORE_GUIDE, how: 'finished' })).status).toBe(200);
        },
        read: () => guidesOn('ws-personal'),
        expected: [{ name: CORE_GUIDE, how: 'finished', settledAt: AT }],
      },
      {
        situation: 'another account settled the core tour',
        arrange: async () => expect((await settle({ name: CORE_GUIDE, how: 'finished' }, { userId: OTHER_USER_ID })).status).toBe(200),
        read: () => guidesOn(),
        expected: [],
      },
    ];

    it.each(situations)('$situation', async ({ arrange, read, expected }) => {
      await arrange();

      expect(await read()).toEqual(expected);
    });
  });

  describe('a guide is settled once, and the first settle stands', () => {
    it('keeps one row when the same guide is settled twice, and accepts both', async () => {
      const answers = [await settle({ name: CORE_GUIDE, how: 'finished' }), await settle({ name: CORE_GUIDE, how: 'finished', issuedAt: LATER })];

      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect((await storedFor(ACCOUNT_NAME)).rows).toEqual([{ tenant_id: ACCOUNT_NAME, name: CORE_GUIDE, how: 'finished', settled_at: AT }]);
    });

    it('keeps skipped when one tab skips and another then finishes', async () => {
      const answers = [await settle({ name: CORE_GUIDE, how: 'skipped' }), await settle({ name: CORE_GUIDE, how: 'finished', issuedAt: LATER })];

      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      // The second answers that it changed nothing, so the tab that finished can tell its settle lost.
      expect(await Promise.all(answers.map(async (answer) => ((await answer.json()) as { applied: boolean }).applied))).toEqual([true, false]);
      expect(await guidesOn()).toEqual([{ name: CORE_GUIDE, how: 'skipped', settledAt: AT }]);
    });

    it.each(['whiteboard', 'endings', 'connect-mail', 'first-filed'])('accepts the one-time hint %s as seen, and the next read lists it', async (name) => {
      const answer = await settle({ name, how: 'seen' });

      expect(answer.status).toBe(200);
      expect(await guidesOn()).toEqual([{ name, how: 'seen', settledAt: AT }]);
    });

    const refusals = [
      { situation: 'an unknown way of settling it', body: { name: CORE_GUIDE, how: 'abandoned' } },
      { situation: 'one marked as an existing account’s, which only Cockpit marks', body: { name: CORE_GUIDE, how: 'existing' } },
      { situation: 'an empty name', body: { name: '', how: 'finished' } },
      { situation: 'a name no guide has', body: { name: 'a-guide-nobody-wrote', how: 'finished' } },
    ];

    it.each(refusals)('refuses $situation, and writes nothing', async ({ body }) => {
      const answer = await settle(body);

      expect(answer.status).toBe(400);
      expect(await storedFor(ACCOUNT_NAME)).toEqual({ rows: [], logged: 0 });
    });
  });

  describe('the shared guest account never keeps a guide', () => {
    it('refuses a guest’s settle, writes nothing, and the next guest is offered every guide', async () => {
      const answer = await settle({ name: CORE_GUIDE, how: 'finished' }, { cookie: await asANewGuest() });

      expect(answer.status).toBe(400);
      expect(await storedFor(GUEST_ACCOUNT_NAME)).toEqual({ rows: [], logged: 0 });
      const next = await asANewGuest();
      const listed = await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie: next } });
      const [first] = ((await listed.json()) as { workspaces: { id: string }[] }).workspaces;
      const read = await SELF.fetch(`http://cockpit.test/v1/workspaces/${first!.id}/snapshot`, { headers: { cookie: next } });
      expect(read.status).toBe(200);
      expect(((await read.json()) as WorkspaceSnapshot).guides).toEqual([]);
    });
  });

  describe('reading an account’s guides goes straight to that account’s rows', () => {
    // The primary key of a table with rowids is kept as its own index, `sqlite_autoindex_account_guides_1`.
    it('reads them through the primary key, never the whole table', async () => {
      await settle({ name: CORE_GUIDE, how: 'finished' });
      await storedFor(ACCOUNT_NAME);
      // A second row, of a hint no release has yet, so the plan is asked of more than one; only the store can hold it.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec("INSERT INTO account_guides (tenant_id, name, settled_at, how) VALUES (?, 'whiteboard', ?, 'seen')", ACCOUNT_NAME, AT),
      );

      const plan = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = settledGuidesQuery(createAccountDb(state.storage), ACCOUNT_NAME).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail)
          .join('\n');
      });

      expect(plan).toMatch(/SEARCH account_guides USING (COVERING )?INDEX sqlite_autoindex_account_guides_1 \(tenant_id=\?\)/);
      expect(plan).not.toMatch(/USE TEMP B-TREE/);
    });
  });
});
