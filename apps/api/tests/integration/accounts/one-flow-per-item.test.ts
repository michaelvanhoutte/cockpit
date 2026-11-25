import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { accountChanges } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import {
  ACCOUNT_NAME,
  OTHER_ACCOUNT_NAME,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  inTheStore,
  inTheStoreAsItIs,
  seedRegister,
  startFromEmpty,
  storeNamed,
} from '../seed.js';

/**
 * `0130-one-flow-per-item` ("One flow per Item: existing children hold stages
 * and Items sit on two stage lists: fix every account once", issue 1996).
 * Integration level, because the rule only holds against the real store
 * bringing itself up to date: since "One flow per Item: a child keeps a stage…"
 * (issue 1991) and "…an Item can sit on two boards…" (issue 1992) no request can
 * write a child with a stage or an Item on two lists, so each case arranges what it can
 * through the app, writes the rest into the store as an older release left it,
 * and takes the change off the account's record of what it has applied, which
 * is the account as the release meets it. Which stage an Item may keep is the
 * shared rule's (packages/shared/tests/unit/domain/one-flow.test.ts).
 */

const CHANGE = '0130-one-flow-per-item';
/** Before every change the cases send, and after: for a filing an older release wrote first, or last. */
const EARLIER = '2026-11-01T00:00:00.000Z';
const LATER = '2026-11-30T00:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 10, 21, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>): Promise<void> {
  const res = await asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
}

const DASHBOARD = `${WORKSPACE_ID}-dashboard-1`;

interface APanel {
  panelId: string;
  listId: string;
  stageIds: string[];
}

/** A Panel of items, with stages of its own where names are given. */
async function aPanel(name: string, stages: string[] | null): Promise<APanel> {
  const panelId = nextId();
  const listId = nextId();
  const own = (stages ?? []).map((stage) => ({ id: nextId(), name: stage }));
  await send('add_panel', { dashboardId: DASHBOARD, panelId, name, kind: 'items' });
  if (stages) await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages: own } });
  return { panelId, listId, stageIds: own.map((stage) => stage.id) };
}

/** An Item filed on these Panels, In progress at a stage where one is given. */
async function anItem(title: string, panelIds: string[], stageId?: string): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message: title, panelIds });
  if (stageId) await send('set_started', { itemId, started: true, stageId });
  return itemId;
}

/** What an older release could write and this one refuses: a filing, a parent, a stage, a Filter's list. */
const older = {
  file: (sql: SqlStorage, itemId: string, panelId: string, at: string) =>
    sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, 0, ?)', ACCOUNT_NAME, panelId, itemId, at),
  putInside: (sql: SqlStorage, childId: string, parentId: string) =>
    sql.exec('INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at) VALUES (?, ?, ?, 0, ?)', ACCOUNT_NAME, parentId, childId, EARLIER),
  stage: (sql: SqlStorage, itemId: string, stageId: string) => sql.exec('UPDATE items SET stage_id = ? WHERE id = ?', stageId, itemId),
  list: (sql: SqlStorage, panelId: string, listId: string) => sql.exec('UPDATE panels SET stage_list_id = ? WHERE id = ?', listId, panelId),
};

/** The account put back to before the change, with what an older release wrote. */
async function asTheReleaseFindsIt(more: (sql: SqlStorage) => void): Promise<void> {
  await inTheStore((sql) => {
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

const stageOf = (itemId: string) =>
  inTheStoreAsItIs((sql) => sql.exec<{ stage_id: string | null }>('SELECT stage_id FROM items WHERE id = ?', itemId).one().stage_id);

const panelsOf = (itemId: string) =>
  inTheStoreAsItIs((sql) =>
    sql
      .exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId)
      .toArray()
      .map((row) => row.panel_id),
  );

const listOf = (panelId: string) =>
  inTheStoreAsItIs((sql) => sql.exec<{ stage_list_id: string | null }>('SELECT stage_list_id FROM panels WHERE id = ?', panelId).one().stage_list_id);

/** Every stage, filing and Panel's list the change could touch, as stored. */
const everythingItTouches = (sql: SqlStorage) => ({
  stages: sql.exec('SELECT id, stage_id FROM items ORDER BY id').toArray(),
  filings: sql.exec('SELECT panel_id, item_id FROM panel_items ORDER BY panel_id, item_id').toArray(),
  lists: sql.exec('SELECT id, stage_list_id FROM panels ORDER BY id').toArray(),
});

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

describe('Panels', () => {
  describe('once an account is next opened, every Item in it is in one flow', () => {
    interface Board {
      quiz: APanel;
      psycholoog: APanel;
    }
    it.each<{ situation: string; arrange: (board: Board) => Promise<() => Promise<void>> }>([
      {
        situation: 'a child in Beslist has no stage',
        arrange: async ({ quiz }) => {
          const child = await anItem('Dodelijke planten', [quiz.panelId], quiz.stageIds[1]);
          const parent = await anItem('Categorie: Natuur', []);
          await asTheReleaseFindsIt((sql) => older.putInside(sql, child, parent));
          return async () => {
            expect(await stageOf(child)).toBeNull();
            expect(await panelsOf(child)).toEqual([quiz.panelId]);
          };
        },
      },
      {
        situation: 'a child in Beslist whose parent is dismissed has no stage, since the parent brought back holds it again',
        arrange: async ({ quiz }) => {
          const child = await anItem('Dodelijke planten', [quiz.panelId], quiz.stageIds[1]);
          const parent = await anItem('Categorie: Natuur', []);
          await send('set_dismissed', { itemId: parent, dismissed: true });
          await asTheReleaseFindsIt((sql) => older.putInside(sql, child, parent));
          return async () => {
            expect(await stageOf(child)).toBeNull();
          };
        },
      },
      {
        situation: 'an Item with no stage, filed on Psycholoog first and on Quiz after, stays on Psycholoog once Psycholoog’s order was rewritten',
        arrange: async ({ quiz, psycholoog }) => {
          const item = await anItem('Offsite', [psycholoog.panelId]);
          await asTheReleaseFindsIt((sql) => {
            // Filed on Psycholoog on the 1st, on Quiz on the 10th, and Psycholoog's order rewritten on the 30th.
            sql.exec('UPDATE panel_items SET filed_at = ?, created_at = ? WHERE item_id = ? AND panel_id = ?', EARLIER, LATER, item, psycholoog.panelId);
            sql.exec(
              'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, 0, ?, ?)',
              ACCOUNT_NAME, quiz.panelId, item, '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z',
            );
          });
          return async () => {
            expect(await panelsOf(item)).toEqual([psycholoog.panelId]);
          };
        },
      },
      {
        situation: 'an Item in Beslist on Quiz, filed on Psycholoog first, stays on Quiz only, still in Beslist',
        arrange: async ({ quiz, psycholoog }) => {
          const item = await anItem('Offsite', [quiz.panelId], quiz.stageIds[1]);
          await asTheReleaseFindsIt((sql) => older.file(sql, item, psycholoog.panelId, EARLIER));
          return async () => {
            expect(await panelsOf(item)).toEqual([quiz.panelId]);
            expect(await stageOf(item)).toBe(quiz.stageIds[1]);
          };
        },
      },
      {
        situation: 'an Item with no stage, on Quiz first and Psycholoog after, stays on Quiz only',
        arrange: async ({ quiz, psycholoog }) => {
          const item = await anItem('Offsite', [quiz.panelId]);
          await asTheReleaseFindsIt((sql) => older.file(sql, item, psycholoog.panelId, LATER));
          return async () => {
            expect(await panelsOf(item)).toEqual([quiz.panelId]);
            expect(await stageOf(item)).toBeNull();
          };
        },
      },
      {
        situation: 'an Item on Quiz and on a Panel without stages stays on both',
        arrange: async ({ quiz }) => {
          const plain = await aPanel('Losse taken', null);
          const item = await anItem('Offsite', [quiz.panelId, plain.panelId], quiz.stageIds[0]);
          await asTheReleaseFindsIt(() => {});
          return async () => {
            expect(await panelsOf(item)).toEqual([quiz.panelId, plain.panelId].sort());
            expect(await stageOf(item)).toBe(quiz.stageIds[0]);
          };
        },
      },
      {
        situation: 'an Item on two Panels sharing a list stays on both',
        arrange: async ({ quiz }) => {
          const twin = nextId();
          await send('add_panel', { dashboardId: DASHBOARD, panelId: twin, name: 'Quiz (2)', kind: 'items' });
          await send('set_panel_stages', { panelId: twin, stages: { use: 'same', panelId: quiz.panelId } });
          const item = await anItem('Offsite', [quiz.panelId, twin], quiz.stageIds[0]);
          await asTheReleaseFindsIt(() => {});
          return async () => {
            expect(await panelsOf(item)).toEqual([quiz.panelId, twin].sort());
            expect(await stageOf(item)).toBe(quiz.stageIds[0]);
          };
        },
      },
      {
        situation: 'a Filter panel with stages of its own, and one sharing Quiz’s, have none, and Quiz keeps its list',
        arrange: async ({ quiz, psycholoog }) => {
          const own = nextId();
          const shared = nextId();
          await send('add_panel', { dashboardId: DASHBOARD, panelId: own, name: 'Deze week', kind: 'filter' });
          await send('add_panel', { dashboardId: DASHBOARD, panelId: shared, name: 'Te laat', kind: 'filter' });
          await asTheReleaseFindsIt((sql) => {
            older.list(sql, own, psycholoog.listId);
            older.list(sql, shared, quiz.listId);
          });
          return async () => {
            expect(await listOf(own)).toBeNull();
            expect(await listOf(shared)).toBeNull();
            expect(await listOf(quiz.panelId)).toBe(quiz.listId);
            expect(await listOf(psycholoog.panelId)).toBe(psycholoog.listId);
          };
        },
      },
      {
        situation: 'a filing on a deleted Panel of another list is left alone, and the Item keeps its stage',
        arrange: async ({ quiz }) => {
          const gone = await aPanel('Oud bord', ['Oud']);
          await send('delete_panel', { panelId: gone.panelId });
          const item = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);
          await asTheReleaseFindsIt((sql) => older.file(sql, item, gone.panelId, EARLIER));
          return async () => {
            expect(await panelsOf(item)).toEqual([quiz.panelId, gone.panelId].sort());
            expect(await stageOf(item)).toBe(quiz.stageIds[0]);
          };
        },
      },
      {
        situation: 'an Item in a stage of a list it is on no Panel of has no stage',
        arrange: async ({ quiz, psycholoog }) => {
          const item = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);
          await asTheReleaseFindsIt((sql) => older.stage(sql, item, psycholoog.stageIds[0]!));
          return async () => {
            expect(await stageOf(item)).toBeNull();
            expect(await panelsOf(item)).toEqual([quiz.panelId]);
          };
        },
      },
    ])('$situation', async ({ arrange }) => {
      const quiz = await aPanel('Quiz', ['Uitgewerkt', 'Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake', 'Afgerond']);
      const check = await arrange({ quiz, psycholoog });

      expect(await open()).toMatchObject({ status: 'ok' });

      await check();
    });

    it('logs how many stages, filings and Filter panels it changed, and nothing an Item holds', async () => {
      const quiz = await aPanel('Quiz', ['Uitgewerkt', 'Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake']);
      const child = await anItem('Dodelijke planten', [quiz.panelId], quiz.stageIds[0]);
      const parent = await anItem('Categorie: Natuur', []);
      const twice = await anItem('Offsite', [quiz.panelId], quiz.stageIds[1]);
      const stray = await anItem('Losse vraag', [quiz.panelId]);
      const filter = nextId();
      await send('add_panel', { dashboardId: DASHBOARD, panelId: filter, name: 'Deze week', kind: 'filter' });
      await asTheReleaseFindsIt((sql) => {
        older.putInside(sql, child, parent);
        older.file(sql, twice, psycholoog.panelId, LATER);
        older.stage(sql, stray, psycholoog.stageIds[0]!);
        older.list(sql, filter, quiz.listId);
      });
      const logged = vi.spyOn(console, 'info');

      expect(await open()).toMatchObject({ status: 'ok' });

      const lines = logged.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(CHANGE));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!).data).toEqual({
        change: CHANGE,
        secondListFilingsRemoved: 1,
        childStagesCleared: 1,
        strayStagesCleared: 1,
        filterPanelsUnstaged: 1,
      });
      expect(lines[0]).not.toContain('Offsite');
    });
  });

  describe('bringing an account under the one-flow rule a second time changes nothing', () => {
    it('finds nothing to change when its statements are sent again', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake']);
      const child = await anItem('Dodelijke planten', [quiz.panelId], quiz.stageIds[0]);
      const parent = await anItem('Categorie: Natuur', []);
      const twice = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);
      const filter = nextId();
      await send('add_panel', { dashboardId: DASHBOARD, panelId: filter, name: 'Deze week', kind: 'filter' });
      await asTheReleaseFindsIt((sql) => {
        older.putInside(sql, child, parent);
        older.file(sql, twice, psycholoog.panelId, LATER);
        older.list(sql, filter, quiz.listId);
      });
      expect(await open()).toMatchObject({ status: 'ok' });
      const statements = accountChanges(ACCOUNT_NAME).find((one) => one.name === CHANGE)!.statements;

      const [once, again] = await inTheStoreAsItIs((sql) => {
        const before = everythingItTouches(sql);
        for (const statement of statements) runStep(sql, statement);
        return [before, everythingItTouches(sql)];
      });

      expect(again).toEqual(once);
      expect(once.filings).toContainEqual({ panel_id: quiz.panelId, item_id: twice });
      expect(once.filings).not.toContainEqual({ panel_id: psycholoog.panelId, item_id: twice });
    });
  });

  describe('bringing an account under the one-flow rule is all or nothing', () => {
    it('leaves every stage, filing and Filter panel as it was when one step fails, and opening the account names the change', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake']);
      const child = await anItem('Dodelijke planten', [quiz.panelId], quiz.stageIds[0]);
      const parent = await anItem('Categorie: Natuur', []);
      const twice = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);
      const filter = nextId();
      await send('add_panel', { dashboardId: DASHBOARD, panelId: filter, name: 'Deze week', kind: 'filter' });
      await asTheReleaseFindsIt((sql) => {
        older.putInside(sql, child, parent);
        older.file(sql, twice, psycholoog.panelId, LATER);
        older.list(sql, filter, quiz.listId);
        // The last step fails, after the filings and stages have been written.
        sql.exec(`CREATE TRIGGER made_to_fail BEFORE UPDATE OF stage_list_id ON panels BEGIN SELECT RAISE(ABORT, 'made to fail'); END`);
      });
      const before = await inTheStoreAsItIs(everythingItTouches);

      const opened = await open();

      expect(opened.status).not.toBe('ok');
      expect(JSON.stringify(opened)).toContain(`change ${CHANGE} failed: made to fail`);
      expect(await inTheStoreAsItIs(everythingItTouches)).toEqual(before);
      expect(await stageOf(child)).toBe(quiz.stageIds[0]);
      const recorded = await inTheStoreAsItIs((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', CHANGE).one().n);
      expect(recorded).toBe(0);

      await inTheStoreAsItIs((sql) => sql.exec('DROP TRIGGER made_to_fail'));
      expect(await open()).toMatchObject({ status: 'ok' });
      expect(await stageOf(child)).toBeNull();
    });
  });

  describe('bringing an account under the one-flow rule reaches every Item it holds in one opening', () => {
    it('clears 300 children and takes 150 Items off a second list', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake']);
      const parent = await anItem('Categorie: Natuur', []);
      const children = Array.from({ length: 300 }, (_, nth) => `0b000000-0000-7000-8000-${String(nth).padStart(12, '0')}`);
      const twice = Array.from({ length: 150 }, (_, nth) => `0c000000-0000-7000-8000-${String(nth).padStart(12, '0')}`);
      await asTheReleaseFindsIt((sql) => {
        const item = (id: string, title: string) =>
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, started_at, stage_id)
             VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?, ?)`,
            id, ACCOUNT_NAME, WORKSPACE_ID, title, EARLIER, EARLIER, EARLIER, quiz.stageIds[0]!,
          );
        children.forEach((id, nth) => {
          item(id, `Vraag ${nth}`);
          older.file(sql, id, quiz.panelId, EARLIER);
          older.putInside(sql, id, parent);
        });
        twice.forEach((id, nth) => {
          item(id, `Afspraak ${nth}`);
          older.file(sql, id, quiz.panelId, EARLIER);
          older.file(sql, id, psycholoog.panelId, LATER);
        });
      });

      expect(await open()).toMatchObject({ status: 'ok' });

      const left = await inTheStoreAsItIs((sql) => ({
        childStages: sql.exec<{ n: number }>(`SELECT count(*) AS n FROM items WHERE id LIKE '0b000000-%' AND stage_id IS NOT NULL`).one().n,
        onPsycholoog: sql.exec<{ n: number }>('SELECT count(*) AS n FROM panel_items WHERE panel_id = ?', psycholoog.panelId).one().n,
        onQuiz: sql.exec<{ n: number }>(`SELECT count(*) AS n FROM panel_items WHERE panel_id = ? AND item_id LIKE '0c000000-%'`, quiz.panelId).one().n,
        staged: sql.exec<{ n: number }>(`SELECT count(*) AS n FROM items WHERE id LIKE '0c000000-%' AND stage_id = ?`, quiz.stageIds[0]!).one().n,
      }));
      expect(left).toEqual({ childStages: 0, onPsycholoog: 0, onQuiz: 150, staged: 150 });
    });
  });

  describe('bringing an account under the one-flow rule changes only the account opened', () => {
    it('leaves another account’s child in its stage until that account is opened', async () => {
      // Each account brought up to date, then given a child in a stage as an older release wrote it.
      const childInAStage = async (name: string) => {
        expect(await open(name)).toMatchObject({ status: 'ok' });
        await inStoreAsItIs(name, (sql) => {
          const workspace = sql.exec<{ id: string }>('SELECT id FROM workspaces ORDER BY position LIMIT 1').one().id;
          sql.exec(`INSERT INTO stage_lists (id, tenant_id, workspace_id, stages, created_at, updated_at) VALUES ('list-1', ?, ?, '[{"id":"stage-1","name":"Beslist"}]', ?, ?)`, name, workspace, EARLIER, EARLIER);
          for (const id of ['parent-1', 'child-1']) {
            sql.exec(
              `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
              id, name, workspace, id, EARLIER, EARLIER,
            );
          }
          sql.exec(`UPDATE items SET started_at = ?, stage_id = 'stage-1' WHERE id = 'child-1'`, EARLIER);
          sql.exec(`INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at) VALUES (?, 'parent-1', 'child-1', 0, ?)`, name, EARLIER);
          sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
        });
      };
      await childInAStage(ACCOUNT_NAME);
      await childInAStage(OTHER_ACCOUNT_NAME);
      await abortAllDurableObjects();
      const stageIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec<{ stage_id: string | null }>(`SELECT stage_id FROM items WHERE id = 'child-1'`).one().stage_id);

      expect(await open(ACCOUNT_NAME)).toMatchObject({ status: 'ok' });

      expect(await stageIn(ACCOUNT_NAME)).toBeNull();
      expect(await stageIn(OTHER_ACCOUNT_NAME)).toBe('stage-1');

      expect(await open(OTHER_ACCOUNT_NAME)).toMatchObject({ status: 'ok' });
      expect(await stageIn(OTHER_ACCOUNT_NAME)).toBeNull();
    });
  });
});
