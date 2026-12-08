import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { NAME_MAX_LENGTH } from '@cockpit/shared';
import { accountChanges } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  seedRegister,
  startFromEmpty,
  storeNamed,
} from '../seed.js';

/**
 * `0134-combined-titles-renamed` ("Faithful text: Items merged before the fix
 * still read…", issue 2043). Integration level, because the rule only holds
 * against the real store bringing itself up to date over the real log of
 * changes. Each case makes its Items through the app, sending the "Combined: …"
 * title the dialog wrote before "Faithful text" (issue 2042) as a tab of that
 * release would, takes the change off the account's record of what it has
 * applied, and opens the account, as the first request after the deploy does.
 */

const CHANGE = '0134-combined-titles-renamed';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 10, 21, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>, userId: string = USER_ID): Promise<void> {
  const res = await asUser(
    `http://cockpit.test/v1/commands/${command}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, ...body }),
    },
    userId,
  );
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
}

async function aNote(message: string, userId: string = USER_ID, panelIds: string[] = []): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message, panelIds }, userId);
  return itemId;
}

/** A Merge of new notes, titled as the dialog titled it before "Faithful text". */
async function aMerge(title: string, parts = 2, userId: string = USER_ID): Promise<string> {
  const originalIds: string[] = [];
  for (let nth = 0; nth < parts; nth += 1) originalIds.push(await aNote(`Part ${nth + 1}`, userId));
  const itemId = nextId();
  await send('merge_items', { itemId, originalIds, title, description: 'Part 1\n\nPart 2' }, userId);
  await titledAsTheReleaseBefore(itemId, title, userId === USER_ID ? ACCOUNT_NAME : OTHER_ACCOUNT_NAME);
  return itemId;
}

/** Combine under a new parent, titled as the dialog titled it before "Faithful text". */
async function aNewParent(title: string): Promise<string> {
  const childIds = [await aNote('Book the ferry'), await aNote('Pack the tent')];
  const parentId = nextId();
  await send('combine_under_new_parent', { parentId, title, description: null, childIds, panelId: null, dashboardId: null });
  await titledAsTheReleaseBefore(parentId, title);
  return parentId;
}

/**
 * The title the release before stored as sent. This release gives a "Combined: X +N" sent by such a tab its own title
 * instead (`titleFromAnyTab`), so the Item is put back as the release before left it.
 */
async function titledAsTheReleaseBefore(itemId: string, title: string, name: string = ACCOUNT_NAME): Promise<void> {
  await inStoreAsItIs(name, (sql) => sql.exec('UPDATE items SET title = ? WHERE id = ?', title, itemId));
}

/** The account put back to before the change, with whatever else `more` does to its store. */
async function asTheReleaseFindsIt(name: string = ACCOUNT_NAME, more: (sql: SqlStorage) => void = () => {}): Promise<void> {
  await inStoreAsItIs(name, (sql) => {
    more(sql);
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  // The store remembers it is up to date until it is opened afresh.
  await abortAllDurableObjects();
}

/** Opening the account, as its first request after the deploy does. */
async function open(name: string = ACCOUNT_NAME): Promise<{ status: string; what?: string }> {
  return (await storeNamed(name).workspaces(name)) as { status: string; what?: string };
}

const titleOf = (itemId: string, name: string = ACCOUNT_NAME) =>
  inStoreAsItIs(name, (sql) => sql.exec<{ title: string }>('SELECT title FROM items WHERE id = ?', itemId).one().title);

/** Everything stored about an Item but its title: the row, its Panels and its Additions. */
const everythingButTheTitle = (itemId: string) =>
  inStoreAsItIs(ACCOUNT_NAME, (sql) => {
    const { title: _title, ...row } = sql.exec('SELECT * FROM items WHERE id = ?', itemId).one();
    return {
      row,
      panels: sql.exec('SELECT * FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId).toArray(),
      additions: sql.exec('SELECT * FROM item_additions WHERE item_id = ? ORDER BY id', itemId).toArray(),
    };
  });

const recorded = (name: string = ACCOUNT_NAME) =>
  inStoreAsItIs(name, (sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', CHANGE).one().n);

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Triage', () => {
  describe('once an account is next opened, an Item a Merge or Combine titled "Combined: …" reads the title that followed it', () => {
    const long = `${'x'.repeat(NAME_MAX_LENGTH - 'Combined: '.length - 1)}…`;
    it.each<{ situation: string; make: () => Promise<string>; expected: string }>([
      {
        situation: 'a Merge of two',
        make: () => aMerge('Combined: Book the car in for its service +1'),
        expected: 'Book the car in for its service',
      },
      {
        situation: 'a Merge of three',
        make: () => aMerge('Combined: Storm scene +2', 3),
        expected: 'Storm scene',
      },
      {
        situation: 'a new parent from Combine, titled with no count',
        make: () => aNewParent('Combined: Trip'),
        expected: 'Trip',
      },
      {
        situation: 'a new parent from Combine, with its count',
        make: () => aNewParent('Combined: Trip +1'),
        expected: 'Trip',
      },
      {
        situation: 'a Merge whose first Item was titled with a "+1" of its own',
        make: () => aMerge('Combined: Room +1 +1'),
        expected: 'Room +1',
      },
      {
        situation: 'a title cut with "…", which keeps its words and the "…"',
        make: () => aMerge(`Combined: ${long}`),
        expected: long,
      },
      {
        situation: 'a dismissed Item',
        make: async () => {
          const itemId = await aMerge('Combined: Call the plumber +1');
          await send('set_dismissed', { itemId, dismissed: true });
          return itemId;
        },
        expected: 'Call the plumber',
      },
      {
        situation: 'a finished Item',
        make: async () => {
          const itemId = await aMerge('Combined: Call the plumber +1');
          await send('set_done', { itemId, done: true });
          return itemId;
        },
        expected: 'Call the plumber',
      },
      {
        situation: 'an Item merged again since, into another',
        make: async () => {
          const itemId = await aMerge('Combined: Call the plumber +1');
          await send('merge_items', { itemId: nextId(), originalIds: [itemId, await aNote('Ask about the boiler')], title: 'Plumbing', description: 'D' });
          return itemId;
        },
        expected: 'Call the plumber',
      },
      {
        situation: 'a Merge whose first Item a Merge had titled "Combined: …", taken back to that Item’s own words',
        make: async () => {
          const inner = await aMerge('Combined: Fix the boiler +1');
          const itemId = nextId();
          const title = 'Combined: Combined: Fix the boiler +1 +1';
          await send('merge_items', { itemId, originalIds: [inner, await aNote('Call the plumber')], title, description: 'D' });
          await titledAsTheReleaseBefore(itemId, title);
          return itemId;
        },
        expected: 'Fix the boiler',
      },
      {
        situation: 'a Merge whose first Item a Merge had titled "Combined: …" and you have retitled since, keeping the inner prefix',
        make: async () => {
          const inner = await aMerge('Combined: Fix the boiler +1');
          const itemId = nextId();
          const title = 'Combined: Combined: Fix the boiler +1 +1';
          await send('merge_items', { itemId, originalIds: [inner, await aNote('Call the plumber')], title, description: 'D' });
          await titledAsTheReleaseBefore(itemId, title);
          await send('set_title', { itemId: inner, title: 'Boiler' });
          return itemId;
        },
        expected: 'Combined: Fix the boiler +1',
      },
    ])('$situation', async ({ make, expected }) => {
      const itemId = await make();
      await asTheReleaseFindsIt();

      expect(await open()).toMatchObject({ status: 'ok' });

      expect(await titleOf(itemId)).toBe(expected);
    });
  });

  describe('renaming a "Combined: …" title touches nothing else, and only a title its Merge or Combine wrote', () => {
    it('keeps the renamed Item’s description, Panels, Additions and when it was last changed, and records no title correction', async () => {
      const panelId = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: 'Car', kind: 'items' });
      const originalIds = [await aNote('Book the car in for its service', USER_ID, [panelId]), await aNote('Ask about the tyres')];
      const itemId = nextId();
      await send('merge_items', { itemId, originalIds, title: 'Combined: Book the car in for its service +1', description: 'Service and tyres' });
      await titledAsTheReleaseBefore(itemId, 'Combined: Book the car in for its service +1');
      const before = await everythingButTheTitle(itemId);
      const corrections = () => inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT * FROM text_corrections').toArray());
      const correctionsBefore = await corrections();
      await asTheReleaseFindsIt();

      expect(await open()).toMatchObject({ status: 'ok' });

      expect(await titleOf(itemId)).toBe('Book the car in for its service');
      expect(await everythingButTheTitle(itemId)).toEqual(before);
      expect(before.panels).toHaveLength(1);
      expect(before.additions.length).toBeGreaterThan(0);
      expect(await corrections()).toEqual(correctionsBefore);
    });

    it.each<{ situation: string; make: () => Promise<{ itemId: string; title: string }>; whileTheReleaseFindsIt?: (sql: SqlStorage, itemId: string) => void }>([
      {
        situation: 'a title you edited after the Merge',
        make: async () => {
          const itemId = await aMerge('Combined: Car service +1');
          await send('set_title', { itemId, title: 'Combined: Car service +1, before Friday' });
          return { itemId, title: 'Combined: Car service +1, before Friday' };
        },
      },
      {
        situation: 'a title you typed starting "Combined:"',
        make: async () => ({ itemId: await aNote('Combined: notes from the call'), title: 'Combined: notes from the call' }),
      },
      {
        situation: 'an Item whose Merge Cockpit has no record of',
        make: async () => ({ itemId: await aMerge('Combined: Car service +1'), title: 'Combined: Car service +1' }),
        whileTheReleaseFindsIt: (sql, itemId) => sql.exec(`DELETE FROM commands WHERE name = 'merge_items' AND json_extract(payload, '$.itemId') = ?`, itemId),
      },
    ])('leaves $situation as it is, and counts it', async ({ make, whileTheReleaseFindsIt }) => {
      const { itemId, title } = await make();
      const renamed = await aMerge('Combined: Trip +1');
      await asTheReleaseFindsIt(ACCOUNT_NAME, (sql) => whileTheReleaseFindsIt?.(sql, itemId));
      const logged = vi.spyOn(console, 'info');

      expect(await open()).toMatchObject({ status: 'ok' });

      expect(await titleOf(itemId)).toBe(title);
      expect(await titleOf(renamed)).toBe('Trip');
      const lines = logged.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(CHANGE));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!).data).toEqual({ change: CHANGE, renamed: 1, leftAsTheyAre: 1 });
      // The counts alone: nothing an Item holds.
      expect(lines[0]).not.toContain('Trip');
      expect(lines[0]).not.toContain('Car service');
    });
  });

  describe('renaming "Combined: …" titles is safe to run again and to interrupt', () => {
    it('changes nothing when it is sent a second time', async () => {
      const merged = await aMerge('Combined: Book the car in for its service +1');
      const parent = await aNewParent('Combined: Trip +1');
      await asTheReleaseFindsIt();
      expect(await open()).toMatchObject({ status: 'ok' });
      const statements = accountChanges(ACCOUNT_NAME).find((one) => one.name === CHANGE)!.statements;
      const titles = (sql: SqlStorage) => sql.exec('SELECT id, title FROM items ORDER BY id').toArray();

      const [once, again] = await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        const before = titles(sql);
        for (const statement of statements) runStep(sql, statement);
        return [before, titles(sql)];
      });

      expect(again).toEqual(once);
      expect(once).toContainEqual({ id: merged, title: 'Book the car in for its service' });
      expect(once).toContainEqual({ id: parent, title: 'Trip' });
    });

    it('changes no title in an account where it fails, names the change, and renames them once it can', async () => {
      const merged = await aMerge('Combined: Book the car in for its service +1');
      const parent = await aNewParent('Combined: Trip +1');
      await asTheReleaseFindsIt(ACCOUNT_NAME, (sql) =>
        sql.exec(`CREATE TRIGGER made_to_fail AFTER UPDATE OF title ON items WHEN NEW.id = '${parent}' BEGIN SELECT RAISE(ABORT, 'made to fail'); END`),
      );

      const opened = await open();

      expect(opened.status).not.toBe('ok');
      expect(JSON.stringify(opened)).toContain(`change ${CHANGE} failed: made to fail`);
      expect(await titleOf(merged)).toBe('Combined: Book the car in for its service +1');
      expect(await titleOf(parent)).toBe('Combined: Trip +1');
      expect(await recorded()).toBe(0);

      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('DROP TRIGGER made_to_fail'));
      expect(await open()).toMatchObject({ status: 'ok' });
      expect(await titleOf(merged)).toBe('Book the car in for its service');
      expect(await titleOf(parent)).toBe('Trip');
    });

    it('renames another account’s titles when one account’s rename fails', async () => {
      const mine = await aMerge('Combined: Book the car in for its service +1');
      const theirs = await aMerge('Combined: Storm scene +1', 2, OTHER_USER_ID);
      await asTheReleaseFindsIt(ACCOUNT_NAME);
      await asTheReleaseFindsIt(OTHER_ACCOUNT_NAME, (sql) =>
        sql.exec(`CREATE TRIGGER made_to_fail BEFORE UPDATE OF title ON items BEGIN SELECT RAISE(ABORT, 'made to fail'); END`),
      );

      expect((await open(OTHER_ACCOUNT_NAME)).status).not.toBe('ok');
      expect(await open(ACCOUNT_NAME)).toMatchObject({ status: 'ok' });

      expect(await titleOf(mine)).toBe('Book the car in for its service');
      expect(await titleOf(theirs, OTHER_ACCOUNT_NAME)).toBe('Combined: Storm scene +1');
      expect(await recorded(OTHER_ACCOUNT_NAME)).toBe(0);
    });
  });

  describe('renaming "Combined: …" titles reads the Merges and Combines made only where an Item is titled so, and renames every one the first time the account is opened', () => {
    /** How many rows the change's counts and statement read and write, run as the store runs them. */
    const whatTheChangeTouches = () =>
      inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        const change = accountChanges(ACCOUNT_NAME).find((one) => one.name === CHANGE)!;
        const statements = [...Object.values(change.reports!.counts), ...change.statements].map((step) => {
          if (!('sql' in step)) throw new Error('the change rebuilds no table and drops no column');
          return step;
        });
        let read = 0;
        let written = 0;
        for (const statement of statements) {
          const cursor = sql.exec(statement.sql, ...(statement.params ?? []));
          cursor.toArray();
          read += cursor.rowsRead;
          written += cursor.rowsWritten;
        }
        return { read, written };
      });

    /** `count` more changes in the log, none of them a Merge or a Combine. */
    const moreInTheLog = (count: number) =>
      inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (let nth = 0; nth < count; nth += 1) {
          sql.exec(
            `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at) VALUES (?, ?, ?, 'set_title', ?, ?, ?)`,
            `log-${nth}`, ACCOUNT_NAME, WORKSPACE_ID, JSON.stringify({ title: `Note ${nth}` }), '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
          );
        }
      });

    it('reads no more in an account with no "Combined: …" title however many changes it has had, and writes nothing', async () => {
      await aNote('Book the car in for its service');
      await aNote('Pack the tent');
      await open();
      const short = await whatTheChangeTouches();

      await moreInTheLog(300);
      const long = await whatTheChangeTouches();

      expect(long).toEqual(short);
      expect(long.written).toBe(0);
    });

    it('renames 500 merged Items the first time the account is opened', async () => {
      const ids = Array.from({ length: 500 }, (_, nth) => `0b000000-0000-7000-8000-${String(nth).padStart(12, '0')}`);
      // Opened first, so the tables the rows go into are there.
      await open();
      await asTheReleaseFindsIt(ACCOUNT_NAME, (sql) => {
        ids.forEach((id, nth) => {
          const title = `Combined: Note ${nth} +1`;
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
             VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
            id, ACCOUNT_NAME, WORKSPACE_ID, title,
          );
          sql.exec(
            `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at) VALUES (?, ?, ?, 'merge_items', ?, ?, ?)`,
            `merge-${nth}`, ACCOUNT_NAME, WORKSPACE_ID, JSON.stringify({ itemId: id, originalIds: ['a', 'b'], title, description: 'D' }),
            '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
          );
        });
      });

      expect(await open()).toMatchObject({ status: 'ok' });

      const left = await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM items WHERE title LIKE 'Combined:%'`).one().n);
      expect(left).toBe(0);
      expect(await titleOf(ids[499]!)).toBe('Note 499');
    });
  });
});
