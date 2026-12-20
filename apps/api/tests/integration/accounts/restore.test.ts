import { beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env } from 'cloudflare:test';
import { themeOf } from '@cockpit/shared';
import type { Workspace } from '@cockpit/shared';
import { accountChanges } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import {
  ACCOUNT_NAME,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  accountOf,
  asUser,
  inStoreAsItIs,
  keepingPanelOne,
  seedRegister,
  startFromEmpty,
  taskTypeIn,
} from '../seed.js';

/**
 * Integration level throughout, for the reason the whole feature has: what a
 * restore does is put rows into a real store, and nothing below the HTTP entry
 * point can prove that what came back is what went in.
 *
 * The two things asked elsewhere are the two that are decisions rather than
 * writes: which register rows collide (`tests/unit/accounts/register-restore.test.ts`,
 * where four uniqueness rules branch and no register is needed to say so), and
 * what the command refuses before it starts (`scripts/lib/restore.test.mjs`).
 */

const SECRET = 'test-operator-secret';
const AT = '2026-09-01T10:00:00.000Z';

/**
 * The change that rebuilds `panels`, which a backup older than any change before
 * it never records either: a file made to look older leaves it out with them.
 */
const PANELS_REBUILT = '0122-panels-without-kind-rules';
/** The change after it, which no backup from before it can have run either. */
const WHITEBOARDS_ON_PANELS = '0123-whiteboards-belong-to-panels';
/** The drop of the columns that change left unused, which no backup from before that change can have run either. */
const WHITEBOARD_COLUMNS_DROPPED = '0129-whiteboard-dashboard-columns-dropped';

/** A Panel row as a backup from before that change holds it: a Filter, and a whiteboard (the shipped guest demo holds one), stored as `items`. */
function kindAsBefore<T extends Record<string, unknown>>(row: T): T {
  return row.kind === 'filter' || row.kind === 'whiteboard' ? { ...row, kind: 'items' } : row;
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

interface AccountFile {
  account: string;
  changesApplied: string[];
  tables: Record<string, Record<string, unknown>[]>;
}

function asOperator(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(`http://cockpit.test${path}`, {
    ...init,
    headers: {
      ...((init.headers as Record<string, string>) ?? {}),
      authorization: `Bearer ${SECRET}`,
    },
  });
}

async function backUp(accountName: string): Promise<AccountFile> {
  const res = await asOperator(`/v1/operator/backup/accounts/${accountName}`);
  expect(res.status).toBe(200);
  return (await res.json()) as AccountFile;
}

function restore(
  accountName: string,
  backup: unknown,
  { force = false } = {},
): Promise<Response> {
  return asOperator(
    `/v1/operator/restore/accounts/${accountName}${force ? '?force=true' : ''}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(backup) },
  );
}

/** Opens an account the way a person does, which is what creates its store. */
async function useAccount(userId: string): Promise<{ id: string }[]> {
  const res = await asUser('http://cockpit.test/v1/workspaces', {}, userId);
  expect(res.status).toBe(200);
  return ((await res.json()) as { workspaces: { id: string }[] }).workspaces;
}

async function captureInto(userId: string, message: string): Promise<void> {
  const workspaces = await useAccount(userId);
  const res = await asUser(
    'http://cockpit.test/v1/commands/capture_item',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        commandId: nextId(),
        issuedAt: AT,
        itemId: nextId(),
        workspaceId: workspaces[0]!.id,
        message,
        // Every capture names what kind of thing it is ("Say what kind of thing
        // it is when capturing it", pull request 212), and a type of the
        // account being captured into.
      }),
    },
    userId,
  );
  expect(res.status).toBe(200);
}

/** Puts a store back to never-having-been-opened. */
async function emptyTheStore(name: string): Promise<void> {
  await inStoreAsItIs(name, (sql) => {
    const tables = sql
      .exec<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table'
           AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_%' ESCAPE '\\'`,
      )
      .toArray()
      .map((row) => row.name);
    // Children before parents, the same order a restore drops in.
    for (const table of ['board_link_ends', 'item_links', 'line_kinds', 'board_lines', 'board_cards', 'board_boxes', 'panel_placements', 'layout_rows', 'panel_items', 'item_children', 'associations', 'commands', 'rewrite_history', 'items', 'layouts', 'screen_sizes', 'panels', 'dashboards', 'item_types', 'workspaces', 'account_changes']) {
      if (tables.includes(table)) sql.exec(`DROP TABLE IF EXISTS "${table}"`);
    }
    for (const table of tables) sql.exec(`DROP TABLE IF EXISTS "${table}"`);
  });
}

function messagesIn(file: AccountFile): unknown[] {
  return (file.tables.items ?? []).map((row) => row.captured_message);
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Backup', () => {
  describe('restoring makes an account exactly what the backup holds', () => {
    it('puts back everything that was taken, into a store with nothing in it', async () => {
      await captureInto(USER_ID, 'worth keeping');
      const taken = await backUp(ACCOUNT_NAME);
      await emptyTheStore(ACCOUNT_NAME);

      const res = await restore(ACCOUNT_NAME, taken);
      expect(res.status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.tables).toEqual(taken.tables);
      expect(now.changesApplied.sort()).toEqual(taken.changesApplied.sort());
    });

    it('leaves nothing of what was there, when asked to replace it', async () => {
      await captureInto(USER_ID, 'the one in the backup');
      const taken = await backUp(ACCOUNT_NAME);
      await captureInto(USER_ID, 'captured after the backup');

      expect((await restore(ACCOUNT_NAME, taken, { force: true })).status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(messagesIn(now)).toContain('the one in the backup');
      expect(messagesIn(now)).not.toContain('captured after the backup');
    });

    it('puts back the change log with everything else', async () => {
      await captureInto(USER_ID, 'something');
      const taken = await backUp(ACCOUNT_NAME);
      await emptyTheStore(ACCOUNT_NAME);
      await restore(ACCOUNT_NAME, taken);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.tables.commands!.length).toBe(taken.tables.commands!.length);
      expect(now.tables.commands!.length).toBeGreaterThan(0);
    });

    /**
     * Found by running the command, not by a test. An account in the register
     * that nobody has opened backs up as nothing at all, and bringing it up to
     * date on the way back in would create its tables *and* seed a new
     * account's starting workspace and standard types - so restoring
     * nothing produced eight rows. Left alone, the first request creates it
     * exactly as it does for any untouched account, which is what it was.
     */
    it('puts back an account nobody had opened as one nobody has opened', async () => {
      const taken = await backUp(OTHER_ACCOUNT_NAME);
      expect(taken.tables).toEqual({});
      expect(taken.changesApplied).toEqual([]);

      expect((await restore(OTHER_ACCOUNT_NAME, taken)).status).toBe(200);

      const now = await backUp(OTHER_ACCOUNT_NAME);
      expect(now.tables).toEqual({});
      expect(now.changesApplied).toEqual([]);
    });

    it('opens such an account normally afterwards', async () => {
      const taken = await backUp(OTHER_ACCOUNT_NAME);
      await restore(OTHER_ACCOUNT_NAME, taken);

      // The first request creates it, exactly as it would have before.
      expect((await useAccount(OTHER_USER_ID)).length).toBeGreaterThan(0);
    });

    /**
     * A row of a dozen columns fits six to a statement, so an account with
     * ordinary use in it already crosses the boundary several times over. The
     * count is asserted rather than assumed because the failure is silent: a
     * write that stops at the batch size leaves a store that looks restored.
     */
    /**
     * The number goes into the command's output as a claim about what
     * happened, so it is counted by whatever did the writing rather than from
     * the file - a backup routinely names tables it has no rows for.
     */
    it('reports what it wrote, not what the file named', async () => {
      await captureInto(USER_ID, 'mine');
      const taken = await backUp(ACCOUNT_NAME);
      const withRows = Object.values(taken.tables).filter((rows) => rows.length > 0);
      expect(Object.keys(taken.tables).length).toBeGreaterThan(withRows.length);
      await emptyTheStore(ACCOUNT_NAME);

      const res = await restore(ACCOUNT_NAME, taken);
      expect(res.status).toBe(200);

      expect(await res.json()).toEqual({
        tablesWritten: withRows.length,
        rowsWritten: withRows.reduce((all, rows) => all + rows.length, 0),
      });
    });

    it('puts back more rows than one statement can carry', async () => {
      for (let n = 0; n < 12; n += 1) await captureInto(USER_ID, `item ${n}`);
      const taken = await backUp(ACCOUNT_NAME);
      expect(taken.tables.items!.length).toBeGreaterThan(10);
      await emptyTheStore(ACCOUNT_NAME);

      expect((await restore(ACCOUNT_NAME, taken)).status).toBe(200);
      expect((await backUp(ACCOUNT_NAME)).tables.items!.length).toBe(taken.tables.items!.length);
    });
  });

  describe('restoring is refused where it would mix two states', () => {
    it('refuses an account that already holds data, and changes nothing', async () => {
      await captureInto(USER_ID, 'already here');
      const taken = await backUp(ACCOUNT_NAME);

      const res = await restore(ACCOUNT_NAME, taken);

      expect(res.status).toBe(409);
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('already here');
    });

    it('refuses a backup naming a change this version does not have', async () => {
      await captureInto(USER_ID, 'already here');
      const taken = await backUp(ACCOUNT_NAME);
      const fromTheFuture = { ...taken, changesApplied: [...taken.changesApplied, '9999-not-yet'] };

      const res = await restore(ACCOUNT_NAME, fromTheFuture, { force: true });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('9999-not-yet');
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('already here');
    });

    /**
     * The lock turned on the way in. A backup is a file, so what arrives here
     * has been on somebody's disk: without this, one account's file poured into
     * another's store writes rows carrying a name that store's own queries never
     * match, leaving an account that reads as empty while holding somebody
     * else's data.
     */
    /**
     * The hole the rows' own `tenant_id` could not close, because it can only
     * disagree with rows that exist. A backup of an account nobody has opened
     * has none - so somebody else's empty backup went into a busy account,
     * dropped every table it held, and answered 200 having found no violation.
     * A file says whose it is, and that is now what is checked, before anything
     * is dropped.
     */
    it('refuses another account’s empty backup, and changes nothing', async () => {
      await captureInto(USER_ID, 'mine');
      const hers = await backUp(OTHER_ACCOUNT_NAME);
      expect(hers.tables).toEqual({});

      const res = await restore(ACCOUNT_NAME, hers, { force: true });

      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: string };
      expect(error).toContain(OTHER_ACCOUNT_NAME);
      expect(error).toContain(ACCOUNT_NAME);
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('mine');
    });

    it('refuses a backup that does not say whose it is', async () => {
      await captureInto(USER_ID, 'mine');
      const { account: _, ...anonymous } = await backUp(ACCOUNT_NAME);

      const res = await restore(ACCOUNT_NAME, anonymous, { force: true });

      expect(res.status).toBe(400);
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('mine');
    });

    it('refuses a backup belonging to another account, and changes nothing', async () => {
      await captureInto(USER_ID, 'mine');
      await captureInto(OTHER_USER_ID, 'hers');
      const hers = await backUp(OTHER_ACCOUNT_NAME);

      const res = await restore(ACCOUNT_NAME, hers, { force: true });

      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: string };
      expect(error).toContain(OTHER_ACCOUNT_NAME);
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('mine');
    });
  });

  describe('restoring refuses anything that is not a backup, and says what is wrong with it', () => {
    /**
     * The routes validate like every other one, which the first draft of these
     * two did not: a cast rather than a schema meant every malformed body
     * answered `500 internal error`, saying nothing about a file somebody could
     * fix. Worse than the message - the only reason a malformed body was not
     * *destructive* was that the guards which throw on one happen to run before
     * the transaction opens, which is an accident of ordering rather than a
     * property.
     */
    it.each([
      { situation: 'nothing in it', body: '{}' },
      { situation: 'null', body: 'null' },
      { situation: 'a bare string', body: '"a string"' },
      { situation: 'not JSON at all', body: 'not json' },
      { situation: 'a change list that is not a list', body: '{"changesApplied":"one","tables":{}}' },
      { situation: 'tables that are not tables', body: '{"changesApplied":[],"tables":null}' },
      {
        situation: 'a table holding something other than rows',
        body: '{"changesApplied":[],"tables":{"items":[1,2]}}',
      },
    ])('refuses $situation, and does not answer as though it broke', async ({ body }) => {
      const res = await asOperator(`/v1/operator/restore/accounts/${ACCOUNT_NAME}?force=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('not a backup');
    });

    /**
     * A 400 rather than the 409 a disagreement gets: a row nothing could write
     * is a broken file, so saying "the register does not fit" of it would send
     * somebody to look at the register. One example here; which rows are
     * unusable is asked at tests/unit/accounts/register-restore.test.ts.
     */
    it('refuses a register row nothing could write, without blaming the register', async () => {
      const res = await asOperator('/v1/operator/restore/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenants: [{}], users: [] }),
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('carries no columns');
    });

    /**
     * The columns a row needs come from the register itself rather than a list
     * somebody has to keep, so a sparse-but-not-empty row is refused instead of
     * failing its INSERT on a NOT NULL constraint - which was a 500 at the one
     * moment a restore can no longer be undone, the accounts having already
     * been replaced by the time the register is written.
     */
    it.each([
      { situation: 'an account with only an id', body: { tenants: [{ id: 'tenant-x' }], users: [] } },
      {
        situation: 'a user with no name or role',
        body: { tenants: [], users: [{ id: 'u', account_id: ACCOUNT_NAME }] },
      },
    ])('refuses $situation rather than letting the insert fail', async ({ body }) => {
      const res = await asOperator('/v1/operator/restore/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/has no /);
    });

    it('refuses a register that is not one', async () => {
      const res = await asOperator('/v1/operator/restore/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"tenants":null,"users":[]}',
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('not a register');
    });

    /**
     * The register cannot be consulted here - an account is restored before its
     * register row exists - so the name's shape is what stands between a typo
     * and a store created under it that nothing will ever address again.
     */
    it.each([
      { situation: 'a separator', name: 'a%2Fb' },
      { situation: 'a space', name: 'a%20b' },
      // Refused before the schema sees it: the router collapses a walk upwards
      // out of the path, so it matches no route at all. Kept in the table
      // because what matters is that no store is made under it, not which of
      // the two refusals gets there first.
      { situation: 'a walk upwards', name: '..' },
    ])('makes no store for a name with $situation in it', async ({ name }) => {
      const res = await asOperator(`/v1/operator/restore/accounts/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"changesApplied":[],"tables":{}}',
      });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });

    /**
     * The worst failure this command has: a restore that reports success and
     * silently did not restore something. Replaying the change list is what
     * creates the tables, so a backup whose rows outlive their schema - a
     * `changesApplied` trimmed by hand, a file merged from two others - has rows
     * with nowhere to go. Walking the schema and reading the file through it
     * dropped them without a word, and answered with a count taken from the
     * file that said they had been written.
     */
    it('refuses a backup holding rows for a table its changes do not create', async () => {
      await captureInto(USER_ID, 'mine');
      const taken = await backUp(ACCOUNT_NAME);
      const orphaned = {
        account: ACCOUNT_NAME,
        changesApplied: [],
        tables: { items: taken.tables.items! },
      };

      const res = await restore(ACCOUNT_NAME, orphaned, { force: true });

      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: string };
      expect(error).toContain('nowhere to go');
      expect(error).toContain('items');
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('mine');
    });

    /**
     * A backup is a file on somebody's disk and may have been edited by hand -
     * that is what the format is for - so rows disagreeing about their columns
     * is a real state. Taking the first row's list and reading the rest through
     * it writes NULL for a column a later row lacks and drops one it gained,
     * both landing as a restore that reports success having lost data.
     *
     * One example here, not the branches. Which shapes of row disagree - a
     * column gained, one missing, none at all - is a decision about plain data
     * and is asked at tests/unit/accounts/restore.test.ts, where the ways they
     * can differ cost nothing to arrange. What is left for this tier is the
     * half that cannot be asked there: a throw inside the transaction becoming
     * a 400, with the account left as it was.
     */
    it('refuses a table whose rows do not all carry the same columns', async () => {
      await captureInto(USER_ID, 'mine');
      const taken = await backUp(ACCOUNT_NAME);
      const [first] = taken.tables.workspaces!;
      const ragged = {
        ...taken,
        tables: { ...taken.tables, workspaces: [first!, { ...first!, extra: 'unexpected' }] },
      };

      const res = await restore(ACCOUNT_NAME, ragged, { force: true });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('same columns');
      expect(messagesIn(await backUp(ACCOUNT_NAME))).toContain('mine');
    });
  });

  /**
   * The columns the last two changes add, by table - none, unless one of them
   * altered a table the backup carries rows for.
   *
   * **Written out rather than derived, and it is the fixture's second half.** A
   * backup records the shape its rows were in, so the changes it names and the
   * columns on its rows have to agree: a backup naming changes that have not
   * added a column, whose rows carry that column anyway, is a state no backup
   * can be in - and the restore rightly refuses to insert it. Without this, the
   * case below went red on the day a change added a column, as a 400 that named
   * nothing, and read as a broken restore rather than a stale fixture.
   *
   * Keep it in step when a change is added to the end of `accountChanges`.
   */
  const COLUMNS_THE_LAST_TWO_CHANGES_ADD: Record<string, string[]> = {
    // `0152-deletes-keep-what-they-cleared` adds one column to Panels and two to Items, and `0154-panel-grouped-by` one to Panels; the guest's demonstration adds rows only, and only to the guest.
    panels: ['deleted_place', 'grouped_by'],
    items: ['stage_before_delete', 'stage_cleared_by'],
  };

  /** The tables the last two changes create: a backup from before them carries no rows for one, as it could not have had the table. */
  const TABLES_THE_LAST_TWO_CHANGES_ADD: string[] = [];

  /** The columns, with the value every row held, that the last two changes drop: put back so the rows match the changes the backup names. */
  const COLUMNS_THE_LAST_TWO_CHANGES_DROP: Record<string, Record<string, unknown>> = {
    // `0152-deletes-keep-what-they-cleared` drops none; the guest's demonstration adds rows only.
  };

  /** That backup as it would really have been taken, both halves agreeing. */
  function takenBeforeTheLastTwoChanges(taken: AccountFile, everything: string[]): AccountFile {
    return {
      ...taken,
      changesApplied: everything.slice(0, -2),
      tables: Object.fromEntries(
        Object.entries(taken.tables)
          .filter(([table]) => !TABLES_THE_LAST_TWO_CHANGES_ADD.includes(table))
          .map(([table, rows]): [string, Record<string, unknown>[]] => {
          const added = COLUMNS_THE_LAST_TWO_CHANGES_ADD[table] ?? [];
          return [
            table,
            rows.map((row) => {
              const older: Record<string, unknown> = {};
              for (const [column, value] of Object.entries(row)) {
                if (!added.includes(column)) older[column] = value;
              }
              return { ...older, ...COLUMNS_THE_LAST_TWO_CHANGES_DROP[table] };
            }),
          ];
        }),
      ),
    };
  }

  describe('an account behind the current version is brought up to date once it is restored', () => {
    /**
     * The half the whole design rests on. A backup records the shape its rows
     * were in, a restore replays exactly that shape, and the account then takes
     * the ordinary path every account takes after a deploy. The machinery is
     * the same one the deploy gate practises on
     * (tests/integration/accounts/aged-store.test.ts).
     */
    it('reaches the current shape with the backup’s rows still in it', async () => {
      await captureInto(USER_ID, 'written under an older shape');
      const taken = await backUp(ACCOUNT_NAME);
      const everything = accountChanges(ACCOUNT_NAME).map((change) => change.name);
      const older = takenBeforeTheLastTwoChanges(taken, everything);
      await emptyTheStore(ACCOUNT_NAME);

      expect((await restore(ACCOUNT_NAME, older)).status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied.sort()).toEqual([...everything].sort());
      expect(messagesIn(now)).toContain('written under an older shape');
    });

    /**
     * The backup is the only way back past "Convert every Dashboard to its
     * widest Layout and retire Screen sizes" (issue 713), so one taken before
     * it has to come back whole and then convert like any other account.
     * Taken from a store aged to just before that change, since no request
     * can make a Screen size any more.
     */
    it('puts back a backup from before a dashboard kept one layout, then keeps its widest', async () => {
      const changes = accountChanges(ACCOUNT_NAME);
      const before = changes.findIndex((change) => change.name === '0053-one-layout-per-dashboard');
      expect(before).toBeGreaterThan(-1);
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        sql.exec(
          'CREATE TABLE IF NOT EXISTS account_changes (name text PRIMARY KEY NOT NULL, applied_at text NOT NULL) STRICT',
        );
        for (const change of changes.slice(0, before)) {
          for (const statement of change.statements) runStep(sql, statement);
          sql.exec('INSERT INTO account_changes (name, applied_at) VALUES (?, ?)', change.name, AT);
        }
        sql.exec(
          `INSERT INTO screen_sizes (id, tenant_id, name, folded_name, width, created_at)
           VALUES ('sz-laptop', ?, 'Laptop', 'laptop', 1646, ?), ('sz-wide', ?, 'Wide', 'wide', 2560, ?)`,
          ACCOUNT_NAME,
          AT,
          ACCOUNT_NAME,
          AT,
        );
        sql.exec(
          `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
           VALUES ('ly-laptop', ?, 'ws-1-dashboard-1', 'sz-laptop', ?),
                  ('ly-wide', ?, 'ws-1-dashboard-1', 'sz-wide', ?)`,
          ACCOUNT_NAME,
          AT,
          ACCOUNT_NAME,
          AT,
        );
        sql.exec(
          `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height)
           VALUES (?, 'ly-laptop', 0, 200), (?, 'ly-wide', 0, 320)`,
          ACCOUNT_NAME,
          ACCOUNT_NAME,
        );
        sql.exec(
          `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
           SELECT ?, 'ly-laptop', id, 0, 0, 12 FROM panels
           UNION ALL
           SELECT ?, 'ly-wide', id, 0, 0, 6 FROM panels`,
          ACCOUNT_NAME,
          ACCOUNT_NAME,
        );
      });
      const taken = await backUp(ACCOUNT_NAME);
      expect(taken.tables.screen_sizes).toHaveLength(2);
      expect(taken.tables.layouts).toHaveLength(2);
      await emptyTheStore(ACCOUNT_NAME);

      expect((await restore(ACCOUNT_NAME, taken)).status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0053-one-layout-per-dashboard');
      expect(now.tables.screen_sizes).toBeUndefined();
      expect(now.tables.layouts).toEqual([
        { id: 'ly-wide', tenant_id: ACCOUNT_NAME, dashboard_id: 'ws-1-dashboard-1', created_at: AT },
      ]);
      expect(now.tables.layout_rows).toEqual([
        // Untitled, as every row from before Sections reads ("Add, rename and
        // delete a titled Section on a Dashboard", issue 896).
        { tenant_id: ACCOUNT_NAME, layout_id: 'ly-wide', row_index: 0, height: 320, title: null },
      ]);
      expect(now.tables.panel_placements!.map((cell) => [cell.layout_id, cell.span])).toEqual([['ly-wide', 6]]);
    });

    /**
     * A backup taken before a Panel could be split into columns ("Split a wide
     * Panel's rows into columns, at a minimum width set in its settings", issue
     * 1207): its rows have no `columns` and it does not list the change, so the
     * restore replays what it records and the account then adds the column.
     */
    it('puts back a backup from before columns, every panel reading one list', async () => {
      await captureInto(USER_ID, 'written before columns');
      const taken = await backUp(ACCOUNT_NAME);
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter(
          (name) => !['0089-panel-columns', PANELS_REBUILT, WHITEBOARDS_ON_PANELS, WHITEBOARD_COLUMNS_DROPPED].includes(name),
        ),
        tables: {
          ...taken.tables,
          panels: taken.tables.panels!.map(({ columns: _columns, ...row }) => kindAsBefore(row)),
        },
      };
      expect(older.tables.panels!.length).toBeGreaterThan(0);
      await emptyTheStore(ACCOUNT_NAME);

      expect((await restore(ACCOUNT_NAME, older)).status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0089-panel-columns');
      expect(now.tables.panels!.map((row) => row.columns)).toEqual(now.tables.panels!.map(() => null));
    });

    /**
     * The guest's backup from before `panels` was rebuilt: the replay runs the
     * guest's demonstration over the older table, whose rule refuses kind
     * `filter`, and the account then rebuilds it with its Filters as Filters.
     */
    it('puts back the guest’s backup from before Panels were rebuilt, its Filters stored as Filters once up to date', async () => {
      // "Continue as guest" makes the account, and its first read writes the demonstration.
      const signedIn = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = signedIn.headers.getSetCookie().map((one) => one.split(';')[0]!).find((one) => one.startsWith('cockpit_session='))!;
      expect((await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } })).status).toBe(200);
      const taken = await backUp(GUEST_ACCOUNT_NAME);
      expect(taken.tables.panels!.some((row) => row.kind === 'filter')).toBe(true);
      const older: AccountFile = {
        ...taken,
        // `0126-panel-new-sections-at` and the whiteboard columns' drop came after the rebuild, so a backup from before it has neither record, nor the column the first adds.
        changesApplied: taken.changesApplied.filter(
          (name) => ![PANELS_REBUILT, WHITEBOARDS_ON_PANELS, '0126-panel-new-sections-at', '0131-panel-show-categories', '0132-item-filing-suggestions', '0133-filing-decisions', '0138-filing-decisions-how', '0139-item-colour', '0151-panel-card-size', '0152-deletes-keep-what-they-cleared', '0154-panel-grouped-by', WHITEBOARD_COLUMNS_DROPPED].includes(name),
        ),
        // The demo's whiteboard rows are keyed by Panel, which is the shape this backup predates: it held none.
        tables: {
          ...Object.fromEntries(Object.entries(taken.tables).filter(([table]) => table !== 'filing_decisions')),
          board_boxes: [],
          board_cards: [],
          panels: taken.tables.panels!.map(({ new_sections_at: _at, show_categories: _on, card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => kindAsBefore(row)),
          items: taken.tables.items!.map(({ filing_suggestions: _suggestions, colour: _colour, stage_before_delete: _stage, stage_cleared_by: _by, ...row }) => row),
        },
      };

      // Over the account as it stands, which the restore drops whole first.
      const res = await restore(GUEST_ACCOUNT_NAME, older, { force: true });
      expect(res.status, await res.clone().text()).toBe(200);

      const now = await backUp(GUEST_ACCOUNT_NAME);
      expect(now.changesApplied).toContain(PANELS_REBUILT);
      // Filters come back as Filters; the whiteboard this backup was cut down from was never one in the older shape, so it stays a Panel of items.
      expect(now.tables.panels!.map((row) => [row.id, row.kind])).toEqual(
        taken.tables.panels!.map((row) => [row.id, row.kind === 'whiteboard' ? 'items' : row.kind]),
      );
    });

    /**
     * The guest's backup from before an Item could have a thumbnail picked
     * ("Item form: there is no way to mark which image stands for an Item",
     * issue 1863): the replay runs the shipped demonstration over a shape with no
     * `thumbnail_attachment_id`, and the seed's `UPDATE` of it cannot be
     * prepared. The restore comes back whole only because the seed's statements
     * are flagged and the replay skips what fails (`replayTolerant`, `runStep`).
     *
     * The older shape is not written down here: it is what the changes before
     * that one build in a scratch store, read back column by column, and the
     * backup taken now is cut down to it.
     */
    it('puts back the guest’s backup from before a thumbnail could be picked, though the seed writes one', async () => {
      const signedIn = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = signedIn.headers.getSetCookie().map((one) => one.split(';')[0]!).find((one) => one.startsWith('cockpit_session'))!;
      expect((await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } })).status).toBe(200);
      const taken = await backUp(GUEST_ACCOUNT_NAME);
      expect(taken.tables.items!.some((row) => row.thumbnail_attachment_id)).toBe(true);

      const changes = accountChanges(GUEST_ACCOUNT_NAME);
      const cut = changes.findIndex((change) => change.name === '0113-item-thumbnail');
      const recorded = [...changes.slice(0, cut).map((change) => change.name), changes.at(-1)!.name];
      const shape = await inStoreAsItIs('tenant-scratch-older-shape', (sql) => {
        for (const change of changes.slice(0, cut)) for (const step of change.statements) runStep(sql, step);
        const names = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(names.map((name) => [name, sql.exec<{ name: string }>(`PRAGMA table_info("${name}")`).toArray().map((column) => column.name)]));
      });
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => recorded.includes(name)),
        tables: Object.fromEntries(
          Object.entries(taken.tables)
            .filter(([table]) => table in shape)
            .map(([table, rows]) => [
              table,
              rows.map((row) => kindAsBefore(Object.fromEntries(Object.entries(row).filter(([column]) => shape[table]!.includes(column))))),
            ]),
        ),
      };

      const res = await restore(GUEST_ACCOUNT_NAME, older, { force: true });

      const said = await res.text();
      expect(res.status, said).toBe(200);
      expect(JSON.parse(said)).not.toHaveProperty('notUpToDate');
      const now = await backUp(GUEST_ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0113-item-thumbnail');
      expect(now.tables.items!.length).toBe(taken.tables.items!.length);
    });

    /**
     * A backup taken while Gmail's old tables still held rows ("Drop Gmail's
     * old core tables and the follows column", issue 967): taken now and then
     * made to say it predates the drop, the way a real older file does.
     */
    it('puts back a backup still holding Gmail’s old storage, then takes that storage away and keeps the rest', async () => {
      await captureInto(USER_ID, 'captured beside Gmail');
      const taken = await backUp(ACCOUNT_NAME);
      const item = taken.tables.items!.find((row) => row.captured_message === 'captured beside Gmail')!;
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => name !== '0067-drop-gmail-tables'),
        tables: {
          ...taken.tables,
          gmail_conversations: [
            {
              tenant_id: ACCOUNT_NAME,
              workspace_id: item.workspace_id,
              mailbox_key: 'google-somebody',
              thread_id: 'thread-1',
              item_id: item.id,
              label_wanted: null,
              linked_at: AT,
              listed_in: null,
              mark: 'star',
            },
          ],
          gmail_checks: [
            { source_account_id: 'cn-gmail', tenant_id: ACCOUNT_NAME, history_id: '4815', page_token: null, started_at: AT, listed_at: AT },
          ],
        },
      };
      await emptyTheStore(ACCOUNT_NAME);

      expect((await restore(ACCOUNT_NAME, older)).status).toBe(200);

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0067-drop-gmail-tables');
      expect(now.tables.gmail_conversations).toBeUndefined();
      expect(now.tables.gmail_checks).toBeUndefined();
      expect(messagesIn(now)).toContain('captured beside Gmail');
    });

    /**
     * A backup taken while a Workspace still stored its band, top bar and page
     * grey ("Drop a Workspace's band, top bar and page grey columns from every
     * account's store", issue 1214): taken now and made to predate the drop,
     * each Workspace holding a stale set rather than its palette's.
     */
    it('puts back a backup from before the band, top bar and page grey were dropped, then drops them and reads each Workspace in its theme', async () => {
      await useAccount(USER_ID);
      const taken = await backUp(ACCOUNT_NAME);
      // The columns' defaults, which no Workspace of this account holds.
      const STALE = { bar: '#dbd7ee', ground: '#e3e1f2', header: '#d2cdea' };
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => name !== '0090-drop-workspace-colours'),
        tables: {
          ...taken.tables,
          workspaces: taken.tables.workspaces!.map((row) => ({ ...row, ...STALE })),
        },
      };
      await emptyTheStore(ACCOUNT_NAME);

      // The rows' three colours can only have gone in because the replay put
      // the columns back: a column the replayed shape lacks refuses the restore.
      expect((await restore(ACCOUNT_NAME, older)).status).toBe(200);

      // The restore brings the account up to date as it finishes, so the drop
      // has run again, and every Workspace is otherwise exactly as it was.
      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0090-drop-workspace-colours');
      expect(now.tables.workspaces).toEqual(taken.tables.workspaces);
      for (const row of now.tables.workspaces!) {
        expect(Object.keys(row).filter((column) => column in STALE)).toEqual([]);
      }

      const res = await asUser('http://cockpit.test/v1/workspaces', {}, USER_ID);
      expect(res.status).toBe(200);
      const { workspaces: listed } = (await res.json()) as { workspaces: Workspace[] };
      expect(listed.length).toBe(taken.tables.workspaces!.length);
      for (const workspace of listed) {
        const theme = themeOf(workspace.color);
        expect(workspace, workspace.name).toMatchObject({ bar: theme.bar, ground: theme.ground, header: theme.header });
      }
    });
    /**
     * A backup taken while Panels still had Items ("Brainstorming: Panels still carry a hidden Item each", issue
     * 1833): taken now and made to predate their deletion, one Panel holding its dismissed Item with a tombstoned
     * row under it for the Item filed on it, as release C left them.
     */
    it('puts back a backup from before the Panels’ Items were deleted, then deletes them and keeps every filing', async () => {
      await captureInto(USER_ID, 'filed beside a Panel’s Item');
      const taken = await backUp(ACCOUNT_NAME);
      const captured = taken.tables.items!.find((row) => row.captured_message === 'filed beside a Panel’s Item')!;
      const panel = taken.tables.panels![0]!;
      const filing = { tenant_id: ACCOUNT_NAME, panel_id: panel.id, item_id: captured.id, position: 0, created_at: AT, filed_at: AT };
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => name !== '0118-panels-items-deleted' && name !== PANELS_REBUILT),
        tables: {
          ...taken.tables,
          panels: taken.tables.panels!.map((row) => kindAsBefore({ ...row, item_id: row.id === panel.id ? panel.id : null })),
          items: [...taken.tables.items!, { ...captured, id: panel.id, title: panel.name, captured_message: null, deleted_at: AT }],
          panel_items: [...(taken.tables.panel_items ?? []), filing],
          item_children: [
            ...(taken.tables.item_children ?? []),
            { tenant_id: ACCOUNT_NAME, parent_id: panel.id, child_id: captured.id, position: 0, x: null, y: null, w: null, h: null, collapsed: 0, created_at: AT, deleted_at: AT },
          ],
        },
      };
      await emptyTheStore(ACCOUNT_NAME);

      const restored = await restore(ACCOUNT_NAME, older);
      expect({ status: restored.status, body: await restored.text() }).toMatchObject({ status: 200 });

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0118-panels-items-deleted');
      expect(now.tables.items!.map((row) => row.id)).not.toContain(panel.id);
      expect(now.tables.item_children ?? []).toEqual(taken.tables.item_children ?? []);
      expect(now.tables.panels).toEqual(taken.tables.panels);
      expect(now.tables.panel_items).toContainEqual(filing);
      expect(messagesIn(now)).toContain('filed beside a Panel’s Item');
    });

    /**
     * A backup taken while an account still had a Panel of text ("Dashboards:
     * Panels of text go unused", issue 1932): taken now and made to predate
     * their deletion, one live Panel made a Panel of text.
     */
    it('puts back a backup holding a Panel of text from before they were deleted, then deletes it again', async () => {
      await useAccount(USER_ID);
      await keepingPanelOne();
      const taken = await backUp(ACCOUNT_NAME);
      const panel = taken.tables.panels!.find((row) => row.deleted_at === null)!;
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => name !== '0124-text-panels-deleted'),
        tables: {
          ...taken.tables,
          panels: taken.tables.panels!.map((row) => (row.id === panel.id ? { ...row, kind: 'text', body: 'Weekly agenda' } : row)),
        },
      };
      await emptyTheStore(ACCOUNT_NAME);

      const restored = await restore(ACCOUNT_NAME, older);
      expect({ status: restored.status, body: await restored.text() }).toMatchObject({ status: 200 });

      const workspaceId = taken.tables.dashboards!.find((row) => row.id === panel.dashboard_id)!.workspace_id;
      const read = await asUser(`http://cockpit.test/v1/workspaces/${String(workspaceId)}/snapshot`);
      expect(read.status).toBe(200);
      expect(((await read.json()) as { panels: { id: string }[] }).panels.map((one) => one.id)).not.toContain(panel.id);
      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toContain('0124-text-panels-deleted');
      expect(now.tables.panels!.find((row) => row.id === panel.id)).toMatchObject({ kind: 'text', body: 'Weekly agenda', deleted_at: expect.any(String) });
    });

    /**
     * A backup taken while an account still had a running recurring item of
     * the old kind with an open Item ("Recurring items: ones made in the
     * Recurring items window do not follow the new chip…", issue 2236): taken
     * now and made to predate the carry-over and the drop of the old tables
     * ("Recurring items: the old recurring tables and the Item's link to them
     * are stored but no longer read…", issue 2237), one open Item linked to it.
     */
    it('puts back a backup holding a recurring item of the old kind, carries it onto its open Item, then drops the old rows', async () => {
      await useAccount(USER_ID);
      await captureInto(USER_ID, 'Pay the rent');
      const taken = await backUp(ACCOUNT_NAME);
      const open = taken.tables.items!.find((row) => row.title === 'Pay the rent')!;
      const seriesId = '018f0000-0000-7000-8000-00000000f148';
      const old = {
        id: seriesId,
        tenant_id: open.tenant_id,
        frequency: 'monthly',
        next_on: '2027-01-31',
        due_after_days: null,
        time_zone: 'Europe/Brussels',
        stopped_at: null,
        created_at: AT,
        updated_at: AT,
        anchor_on: '2027-01-31',
        last_on: null,
        workspace_id: open.workspace_id,
        title: 'Pay the rent',
        description: null,
        priority: null,
      };
      const older: AccountFile = {
        ...taken,
        changesApplied: taken.changesApplied.filter((name) => !['0148-recurring-items-onto-their-items', '0150-old-recurring-items-dropped'].includes(name)),
        tables: {
          ...taken.tables,
          series: [old],
          // Every Item then carried the link, null on all but the one made from it.
          items: taken.tables.items!.map((row) => ({ ...row, series_id: row.id === open.id ? seriesId : null })),
        },
      };
      await emptyTheStore(ACCOUNT_NAME);

      const restored = await restore(ACCOUNT_NAME, older);
      expect({ status: restored.status, body: await restored.text() }).toMatchObject({ status: 200 });

      const now = await backUp(ACCOUNT_NAME);
      expect(now.changesApplied).toEqual(expect.arrayContaining(['0148-recurring-items-onto-their-items', '0150-old-recurring-items-dropped']));
      const item = now.tables.items!.find((row) => row.id === open.id);
      expect(item).toMatchObject({
        repeat_frequency: 'monthly',
        repeat_anchor_on: open.due_date ?? '2027-01-31',
        repeat_time_zone: 'Europe/Brussels',
      });
      expect(item).not.toHaveProperty('series_id');
      expect(now.tables).not.toHaveProperty('series');
      expect(now.tables).not.toHaveProperty('series_panels');
    });
  });

  describe('a restored user can sign in', () => {
    it('creates the register rows a restored account needs', async () => {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(OTHER_USER_ID).run();
      await env.DB.prepare('DELETE FROM tenants WHERE id = ?').bind(OTHER_ACCOUNT_NAME).run();

      const res = await asOperator('/v1/operator/restore/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenants: [{ id: OTHER_ACCOUNT_NAME, name: 'Ada', created_at: AT }],
          users: [
            {
              id: OTHER_USER_ID,
              name: 'Ada',
              account_id: OTHER_ACCOUNT_NAME,
              role: 'user',
              email: 'ada@example.com',
              google_subject: null,
              created_at: AT,
            },
          ],
        }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ accountsCreated: 1, usersCreated: 1 });
      // The point of the whole thing: they can sign in and reach their account.
      expect((await useAccount(OTHER_USER_ID)).length).toBeGreaterThan(0);
    });

    /**
     * One collision, not all three. The route answers every disagreement the
     * same way - a 409 carrying the message the plan made - so a second case
     * here would re-prove `planRegisterRestore`, which
     * tests/unit/accounts/register-restore.test.ts already asks exhaustively.
     * What this proves is the wiring: a collision reaches a 409 and the
     * register is not written to on the way.
     */
    it('refuses a user already here owning a different account, and writes nothing', async () => {
      const user = {
        id: USER_ID,
        name: 'Michael',
        account_id: 'somewhere-else',
        role: 'admin',
        email: 'new@example.com',
        google_subject: null,
        created_at: AT,
      };
      const before = await env.DB.prepare('SELECT * FROM users ORDER BY id').all();

      const res = await asOperator('/v1/operator/restore/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenants: [], users: [user] }),
      });

      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain('owning');
      expect((await env.DB.prepare('SELECT * FROM users ORDER BY id').all()).results).toEqual(
        before.results,
      );
    });
  });

  describe('restoring is refused to anyone without the operator’s secret', () => {
    it.each([
      { situation: 'an account', path: `/v1/operator/restore/accounts/${ACCOUNT_NAME}` },
      { situation: 'the register', path: '/v1/operator/restore/register' },
    ])('putting back $situation needs the secret', async ({ path }) => {
      const res = await SELF.fetch(`http://cockpit.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });

      expect(res.status).toBe(401);
    });

    // The same hole the backup routes were opened by once: the router decodes a
    // path before matching, so a gate reading the raw one sees a different
    // string. Asked again here because these routes *write*.
    it('is refused when the path arrives escaped', async () => {
      const res = await asUser(
        `http://cockpit.test/v1/%6Fperator/restore/accounts/${ACCOUNT_NAME}`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
        USER_ID,
      );

      expect(res.status).toBe(401);
    });
  });
});
