import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { accountChanges } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import {
  EARLIER_INBOX_TASKS,
  EARLIER_STEPS,
  GETTING_STARTED_PANEL_NAME,
  GETTING_STARTED_TASKS,
} from '../../../src/accounts/getting-started-data.js';
import {
  ACCOUNT_NAME,
  GUIDE_TITLES,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  seedRegister,
  startFromEmpty,
} from '../seed.js';

/**
 * Integration level throughout, because what an account arrives with is rows a
 * real store was brought up to date with, and each way of being skipped is a
 * different arm of one guard over those rows. Entered the way a person enters:
 * signed in, the first read is what brings the account up to date.
 *
 * An account somebody has used is arranged by bringing its store up to the
 * point just before the change a case is about and writing what that use left
 * behind - nothing a request could reach, since the first request already
 * brings the account the rest of the way.
 *
 * Two changes are asked about: `0056-getting-started`, which writes the guide
 * into an account nobody has used ("Give a new account a Getting started panel
 * and an Inbox item that explain Cockpit", issue 769), and
 * `0145-guides-settled-for-existing`, which later marks it deleted again where
 * still nobody has used the account, so the tour replaces it, and remembers
 * every other account as one that has its guide ("Getting started: nothing
 * remembers which tours an account has finished…", issue 2190).
 */

const SECRET = 'test-operator-secret';
const AT = '2026-09-20T10:00:00.000Z';
const FIRST_PANEL_ID = '01920000-0000-7000-8000-000000000001';
const SETTLED = '0145-guides-settled-for-existing';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** The account's first Workspace as the app reads it, which is what opening it does first. */
async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

/** Opens the account the way a person does, and answers the Workspaces it offers. */
async function openTheAccount(): Promise<{ id: string }[]> {
  const res = await asUser('http://cockpit.test/v1/workspaces');
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { workspaces: { id: string }[] }).workspaces;
}

/** What of Getting started the account holds, deleted or not: its Panels so named, and its Tasks by title. */
async function guideHeld(): Promise<{ panels: number; tasks: number }> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) => {
    const panels = sql
      .exec<{ n: number }>('SELECT count(*) AS n FROM panels WHERE name = ?', GETTING_STARTED_PANEL_NAME)
      .one().n;
    const titles = sql.exec<{ title: string }>('SELECT title FROM items').toArray();
    return { panels, tasks: titles.filter((row) => GUIDE_TITLES.has(row.title)).length };
  });
}

/**
 * Where the guide stands after the one-time change: the guides the account
 * has settled, whether the Panel is deleted, and how many of the account's
 * Items are deleted and live.
 */
async function guideStands(): Promise<{ guides: unknown[]; panelDeleted: boolean | null; deleted: number; live: number }> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) => {
    const panel = sql
      .exec<{ deleted_at: string | null }>('SELECT deleted_at FROM panels WHERE id <> ?', FIRST_PANEL_ID)
      .toArray();
    const count = (where: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM items WHERE ${where}`).one().n;
    return {
      guides: sql.exec('SELECT name, how FROM account_guides').toArray(),
      panelDeleted: panel.length === 1 ? panel[0]!.deleted_at !== null : null,
      deleted: count('deleted_at IS NOT NULL'),
      live: count('deleted_at IS NULL'),
    };
  });
}

/**
 * The store as it stood before `before` existed - every change before it
 * applied and recorded, exactly as the store records them - with what
 * somebody's use of it left behind written over it.
 */
async function usedBefore(arrange: (sql: SqlStorage) => void, before = '0056-getting-started'): Promise<void> {
  const changes = accountChanges(ACCOUNT_NAME);
  const upTo = changes.findIndex((change) => change.name === before);
  expect(upTo, `no change called ${before}`).toBeGreaterThan(0);
  await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
    sql.exec(
      `CREATE TABLE IF NOT EXISTS account_changes (
         name text PRIMARY KEY NOT NULL,
         applied_at text NOT NULL
       ) STRICT`,
    );
    for (const change of changes.slice(0, upTo)) {
      for (const statement of change.statements) runStep(sql, statement);
      sql.exec('INSERT INTO account_changes (name, applied_at) VALUES (?, ?)', change.name, AT);
    }
    arrange(sql);
  });
}

function asOperator(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(`http://cockpit.test${path}`, {
    ...init,
    headers: { ...((init.headers as Record<string, string>) ?? {}), authorization: `Bearer ${SECRET}` },
  });
}

/** The guide's Task at `position` on its Panel, as the store holds it. */
const STEP_AT = (position: number) =>
  `SELECT item_id FROM panel_items WHERE position = ${position}
     AND panel_id = (SELECT id FROM panels WHERE name = '${GETTING_STARTED_PANEL_NAME}')`;
/** The guide's Task in the Inbox. */
const INBOX_TASK_ID = 'SELECT id FROM items WHERE id NOT IN (SELECT item_id FROM panel_items)';

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Onboarding', () => {
  describe('an account made today arrives with no written guide, and nothing settled', () => {
    it('shows only Panel 1 and an empty Inbox, and has settled no guide', async () => {
      const snap = await snapshot();

      expect(snap.panels.map((one) => one.name)).toEqual(['Panel 1']);
      expect(snap.items).toEqual([]);
      expect(snap.guides).toEqual([]);
    });
  });

  /**
   * Each row is one way an account can stand when the one-time change meets it,
   * written alone so that it is the only thing between the account and the
   * tour - and the first row, the same store with nothing written over it, is
   * what says the arrangement itself stops nothing.
   */
  describe('the tour goes to accounts nobody has used, and every other account keeps its written guide', () => {
    const deletedAsByHand = { guides: [], panelDeleted: true, deleted: GETTING_STARTED_TASKS.length + 1, live: 0 };
    const kept = { guides: [{ name: 'core', how: 'existing' }], panelDeleted: false, deleted: 0, live: GETTING_STARTED_TASKS.length + 1 };
    const situations: { situation: string; arrange: (sql: SqlStorage) => void; expected: Awaited<ReturnType<typeof guideStands>> }[] = [
      { situation: 'one exactly as it was made, its written guide as seeded', arrange: () => {}, expected: deletedAsByHand },
      {
        situation: 'one made under an earlier release, holding that release’s words',
        arrange: (sql) => {
          // The first release's words, every one of which a later release changed.
          for (const step of [EARLIER_STEPS[0]!, EARLIER_STEPS[1]!]) {
            sql.exec(`UPDATE items SET title = ?, description = ? WHERE id = (${STEP_AT(step.position)})`, step.title, step.description);
          }
          const [inbox] = EARLIER_INBOX_TASKS;
          sql.exec(`UPDATE items SET title = ?, description = ? WHERE id = (${INBOX_TASK_ID})`, inbox!.title, inbox!.description);
        },
        expected: deletedAsByHand,
      },
      {
        situation: 'one where any action was ever recorded',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at)
             VALUES (?, ?, ?, 'rename_panel', ?, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            JSON.stringify({ panelId: FIRST_PANEL_ID, name: 'Panel 1' }),
            AT,
            AT,
          ),
        expected: kept,
      },
      {
        situation: 'its guide renamed',
        arrange: (sql) => sql.exec("UPDATE panels SET name = 'Start here', folded_name = 'start here' WHERE name = ?", GETTING_STARTED_PANEL_NAME),
        expected: kept,
      },
      {
        situation: 'a step ticked off',
        arrange: (sql) => sql.exec(`UPDATE items SET completed_at = ? WHERE id = (${STEP_AT(0)})`, AT),
        expected: kept,
      },
      {
        situation: 'its Inbox Task filed on Panel 1',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) SELECT ?, ?, id, 0, ? FROM items WHERE id = (${INBOX_TASK_ID})`,
            ACCOUNT_NAME,
            FIRST_PANEL_ID,
            AT,
          ),
        expected: kept,
      },
      {
        situation: 'its guide deleted',
        arrange: (sql) => sql.exec('UPDATE panels SET deleted_at = ? WHERE name = ?', AT, GETTING_STARTED_PANEL_NAME),
        expected: { ...kept, panelDeleted: true },
      },
      {
        situation: 'a step whose words differ from any the guide was written with',
        arrange: (sql) => sql.exec(`UPDATE items SET description = description || ' ' WHERE id = (${STEP_AT(3)})`),
        expected: kept,
      },
      {
        situation: 'a step out of its place on the guide',
        arrange: (sql) => {
          sql.exec(`UPDATE panel_items SET position = 99 WHERE item_id = (${STEP_AT(0)})`);
          sql.exec(`UPDATE panel_items SET position = 0 WHERE item_id = (${STEP_AT(1)})`);
          sql.exec('UPDATE panel_items SET position = 1 WHERE position = 99');
        },
        expected: kept,
      },
      {
        situation: 'an Item of its own beside the guide',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, created_at, updated_at)
             VALUES (?, ?, ?, 'internal', 'Ring the plumber', 'to_process', ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            AT,
            AT,
          ),
        expected: { ...kept, live: GETTING_STARTED_TASKS.length + 2 },
      },
    ];

    it.each(situations)('$situation', async ({ arrange, expected }) => {
      await usedBefore(arrange, SETTLED);
      const logged = vi.spyOn(console, 'info');

      await openTheAccount();

      expect(await guideStands()).toEqual(expected);
      // A deploy's log counts the accounts whose guide was marked deleted, and only those.
      const lines = logged.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(SETTLED));
      expect(lines.map((line) => JSON.parse(line).data)).toEqual(
        expected === deletedAsByHand ? [{ change: SETTLED, guideMarkedDeleted: 1 }] : [],
      );
    });

    it('keeps the written guide of one used before Getting started existed, which never had one', async () => {
      await usedBefore((sql) => sql.exec("UPDATE panels SET name = 'Reading list', folded_name = 'reading list'"));

      await openTheAccount();

      expect(await guideHeld()).toEqual({ panels: 0, tasks: 0 });
      expect((await guideStands()).guides).toEqual([{ name: 'core', how: 'existing' }]);
    });

    it('leaves the shared guest account its demonstration, and settles nothing for it', async () => {
      const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = back.headers
        .getSetCookie()
        .map((one) => one.split(';')[0]!)
        .find((one) => one.startsWith('cockpit_session='))!;
      const res = await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } });
      expect(res.status).toBe(200);

      const held = await inStoreAsItIs('tenant-guest', (sql) => ({
        guides: sql.exec('SELECT * FROM account_guides').toArray(),
        applied: sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', SETTLED).one().n,
        panels: sql.exec<{ name: string }>('SELECT name FROM panels').toArray().map((one) => one.name),
        titles: sql.exec<{ title: string }>('SELECT title FROM items').toArray().map((one) => one.title),
      }));
      expect(held.guides).toEqual([]);
      expect(held.applied).toBe(1);
      // The starter's Panel 1 is still a row, under a Workspace the demonstration takes away, and no guide is beside it.
      expect(held.panels).toContain('Panel 1');
      expect(held.panels).not.toContain(GETTING_STARTED_PANEL_NAME);
      expect(held.titles.length).toBeGreaterThan(0);
      expect(held.titles.filter((title) => GUIDE_TITLES.has(title))).toEqual([]);
    });
  });

  describe('who counts as new is decided once', () => {
    it('does not decide again when the account is opened again', async () => {
      await usedBefore(() => {}, SETTLED);
      await openTheAccount();
      const first = await guideStands();
      // Forgotten in memory, so the next request asks the store again what it has been brought up to date with.
      await abortAllDurableObjects();

      await openTheAccount();

      expect(await guideStands()).toEqual(first);
      const applied = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', SETTLED).one().n,
      );
      expect(applied).toBe(1);
    });

    it('leaves the account as it was when a statement fails part way, and decides whole on the next open', async () => {
      // The Panel is marked last, after the Tasks: refusing it is a failure inside the change, not before it.
      await usedBefore(
        (sql) => sql.exec("CREATE TRIGGER refuse_panels BEFORE UPDATE ON panels BEGIN SELECT RAISE(ABORT, 'refused'); END"),
        SETTLED,
      );
      const before = await guideStands();

      const failed = await asUser('http://cockpit.test/v1/workspaces');

      expect(failed.status).toBe(500);
      expect(await guideStands()).toEqual(before);
      expect(before).toEqual({ guides: [], panelDeleted: false, deleted: 0, live: GETTING_STARTED_TASKS.length + 1 });
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('DROP TRIGGER refuse_panels'));
      await abortAllDurableObjects();

      await openTheAccount();

      expect(await guideStands()).toEqual({ guides: [], panelDeleted: true, deleted: GETTING_STARTED_TASKS.length + 1, live: 0 });
    });
  });

  /**
   * `0056-getting-started`'s own guard, which still decides which accounts were
   * given a guide to keep or lose. Counted deleted or not: what the later
   * change does with it is the rule above.
   */
  describe('an account is given Getting started only while nobody has used it', () => {
    const situations: { situation: string; before?: string; arrange: (sql: SqlStorage) => void; given: boolean }[] = [
      { situation: 'one opened before Getting started existed, and never used', arrange: () => {}, given: true },
      {
        situation: 'its workspace renamed',
        arrange: (sql) => sql.exec("UPDATE workspaces SET name = 'Work', folded_name = 'work'"),
        given: false,
      },
      {
        situation: 'its dashboard renamed',
        arrange: (sql) => sql.exec("UPDATE dashboards SET name = 'Today', folded_name = 'today'"),
        given: false,
      },
      {
        situation: 'its panel renamed',
        arrange: (sql) => sql.exec("UPDATE panels SET name = 'Reading list', folded_name = 'reading list'"),
        given: false,
      },
      {
        situation: 'an item captured and since dismissed',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, 'internal', 'Ring the plumber', 'to_process', ?, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            AT,
            AT,
            AT,
          ),
        given: false,
      },
      {
        situation: 'an action recorded but no item, such as a panel renamed back to Panel 1',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at)
             VALUES (?, ?, ?, 'rename_panel', ?, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            JSON.stringify({ panelId: FIRST_PANEL_ID, name: 'Panel 1' }),
            AT,
            AT,
          ),
        given: false,
      },
      {
        // Without the Dashboard it would arrive with, so that the second
        // Workspace alone is what stands in the way.
        situation: 'a second workspace made',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, position, created_at)
             VALUES ('ws-2', ?, 'Personal', 'personal', '#c06a45', 1, ?)`,
            ACCOUNT_NAME,
            AT,
          ),
        given: false,
      },
      {
        situation: 'a second dashboard added',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
             VALUES ('ws-1-dashboard-2', ?, ?, 'Dashboard 2', 'dashboard 2', ?)`,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            AT,
          ),
        given: false,
      },
      {
        situation: 'a second panel added',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at)
             VALUES (?, ?, 'ws-1-dashboard-1', 'Reading list', 'reading list', ?)`,
            nextId(),
            ACCOUNT_NAME,
            AT,
          ),
        given: false,
      },
      {
        situation: 'every workspace deleted',
        arrange: (sql) => sql.exec('UPDATE workspaces SET deleted_at = ?', AT),
        given: false,
      },
      {
        // Given Work, Atlas Copco and Personal by the change that came before
        // the first workspace, so that one never ran its own.
        situation: 'the three old starting workspaces',
        before: '0015-first-workspace',
        arrange: (sql) =>
          sql.exec(
            `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, created_at)
             VALUES ('ws-work', ?, 'Work', 'work', '#6f62b5', ?),
                    ('ws-atlas', ?, 'Atlas Copco', 'atlas copco', '#3a72c8', ?),
                    ('ws-personal', ?, 'Personal', 'personal', '#c06a45', ?)`,
            ACCOUNT_NAME,
            AT,
            ACCOUNT_NAME,
            AT,
            ACCOUNT_NAME,
            AT,
          ),
        given: false,
      },
    ];

    it.each(situations)('$situation', async ({ arrange, before, given }) => {
      await usedBefore(arrange, before);

      await openTheAccount();

      expect(await guideHeld()).toEqual(
        given ? { panels: 1, tasks: GUIDE_TITLES.size } : { panels: 0, tasks: 0 },
      );
    });

    it('leaves an account with every workspace deleted offered the screen that makes one', async () => {
      await usedBefore((sql) => sql.exec('UPDATE workspaces SET deleted_at = ?', AT));

      expect(await openTheAccount()).toEqual([]);
    });
  });

  describe('Getting started arrives once', () => {
    it('is still one when the account is opened again', async () => {
      await openTheAccount();
      // Forgotten in memory, so the next request asks the store again what it
      // has been brought up to date with.
      await abortAllDurableObjects();

      await openTheAccount();

      expect(await guideHeld()).toEqual({ panels: 1, tasks: GUIDE_TITLES.size });
    });

    it('is still one, and still deleted, when an untouched account is restored from its backup', async () => {
      await openTheAccount();
      const taken = await asOperator(`/v1/operator/backup/accounts/${ACCOUNT_NAME}`);
      expect(taken.status).toBe(200);

      const restored = await asOperator(`/v1/operator/restore/accounts/${ACCOUNT_NAME}?force=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: await taken.text(),
      });
      expect(restored.status, await restored.clone().text()).toBe(200);
      await openTheAccount();

      expect(await guideHeld()).toEqual({ panels: 1, tasks: GUIDE_TITLES.size });
      expect(await guideStands()).toEqual({ guides: [], panelDeleted: true, deleted: GUIDE_TITLES.size, live: 0 });
    });
  });
});
