import { beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardLine, Whiteboards } from '@cockpit/shared/board';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, inTheStoreAsItIs, seedRegister, startFromEmpty } from '../seed.js';

/**
 * `0135-board-line-held-ends` ("Whiteboard lines: a free line drawn to a card's
 * dot is left behind when the card moves…", issue 2066). Integration level,
 * because migrations and restores only run against a real store: each case draws
 * its lines through the app, then takes the six columns and the change's record
 * away, which is the account as this release meets it.
 */

const CHANGE = '0135-board-line-held-ends';
const HELD_COLUMNS = ['start_on', 'start_inside', 'start_side', 'end_on', 'end_inside', 'end_side'];
const AT = '2026-11-30T10:00:00.000Z';
const SECRET = 'test-operator-secret';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function ok(command: string, body: Record<string, unknown>): Promise<void> {
  const res = await asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
}

async function linesRead(): Promise<BoardLine[]> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards }).whiteboards.lines;
}

function columnsOf(sql: SqlStorage): string[] {
  return sql
    .exec<{ name: string }>(`SELECT name FROM pragma_table_info('board_lines')`)
    .toArray()
    .map((column) => column.name);
}

/** A whiteboard with a card, and two lines drawn loose, as the release before draws every line. */
async function linesFromBefore(): Promise<{ board: string; card: string; lines: string[] }> {
  const board = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' });
  const scenes = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId: scenes, name: 'Scenes', kind: 'items' });
  const itemId = nextId();
  await ok('capture_item', { itemId, message: 'Storm scene' });
  await ok('move_item_to_panel', { itemId, panelId: scenes, order: [itemId] });
  const card = nextId();
  await ok('place_card', { cardId: card, panelId: board, itemId, boxId: null, x: 0, y: 0 });
  const lines = [nextId(), nextId()];
  await ok('draw_line', { lineId: lines[0], panelId: board, x1: 0, y1: 0, x2: 50, y2: 60, label: 'leads' });
  await ok('draw_line', { lineId: lines[1], panelId: board, x1: 10, y1: 20, x2: 300, y2: 40, label: '' });
  return { board, card, lines };
}

/** The six columns taken away and the change unrecorded, with no copy of the store in memory believing itself up to date. */
async function asTheReleaseFindsIt(): Promise<void> {
  await inTheStore((sql) => {
    for (const column of HELD_COLUMNS) sql.exec(`ALTER TABLE board_lines DROP COLUMN ${column}`);
    sql.exec('DELETE FROM account_changes WHERE name = ?', CHANGE);
  });
  await abortAllDurableObjects();
}

function asOperator(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(`http://cockpit.test${path}`, { ...init, headers: { ...((init.headers as Record<string, string>) ?? {}), authorization: `Bearer ${SECRET}` } });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Whiteboard', () => {
  describe('an account from before held ends gains them and loses no line', () => {
    it('reads every line from before back loose, as it was, and holds the ends of one drawn after', async () => {
      const { board, card, lines } = await linesFromBefore();
      const before = await linesRead();
      await asTheReleaseFindsIt();
      expect(await inTheStoreAsItIs((sql) => columnsOf(sql).filter((column) => HELD_COLUMNS.includes(column)))).toEqual([]);

      const after = await linesRead();

      expect(await inTheStoreAsItIs((sql) => columnsOf(sql).filter((column) => HELD_COLUMNS.includes(column)))).toEqual(HELD_COLUMNS);
      expect(after).toEqual(before);
      expect(after.map((line) => [line.id, line.start, line.end])).toEqual(lines.map((id) => [id, null, null]));
      const held = nextId();
      await ok('draw_line', { lineId: held, panelId: board, x1: 0, y1: 0, x2: 90, y2: 0, label: '', start: { on: card, inside: null, side: 'right' } });
      expect((await linesRead()).find((line) => line.id === held)?.start).toEqual({ on: card, inside: null, side: 'right' });
    });

    it('refuses a side that is none of the four in the store itself', async () => {
      await linesFromBefore();
      await linesRead();
      const refused = await inTheStoreAsItIs((sql) => {
        try {
          sql.exec("UPDATE board_lines SET start_side = 'middle'");
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      });
      expect(refused).toMatch(/CHECK constraint failed/);
    });
  });

  describe('a backup restored brings held ends back as they were', () => {
    it('restores a line’s held ends over a later move', async () => {
      const { board, card } = await linesFromBefore();
      const lineId = nextId();
      const start = { on: card, inside: null, side: 'bottom' };
      await ok('draw_line', { lineId, panelId: board, x1: 100, y1: 100, x2: 400, y2: 300, label: '', start });
      const taken = await (await asOperator(`/v1/operator/backup/accounts/${ACCOUNT_NAME}`)).json();
      await ok('move_line_end', { lineId, end: 'start', x: 700, y: 700, held: null });
      expect((await linesRead()).find((line) => line.id === lineId)?.start).toBeNull();

      const res = await asOperator(`/v1/operator/restore/accounts/${ACCOUNT_NAME}?force=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(taken) });
      expect(res.status, await res.clone().text()).toBe(200);

      expect((await linesRead()).find((line) => line.id === lineId)).toMatchObject({ x1: 100, y1: 100, start, end: null });
    });
  });
});
