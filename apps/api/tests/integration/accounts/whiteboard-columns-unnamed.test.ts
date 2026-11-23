import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { boardBoxes, boardCards, boardLines, dashboards } from '../../../src/accounts/schema.js';
import { inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * "Whiteboard Panels: five columns stay behind once boards belong to Panels"
 * (issue 1919), the release before the drop: `dashboard_id` on the three board
 * tables and `layout_view` and `split_share` on `dashboards` stay in the store,
 * so the release before can still be rolled back to, and no table declaration
 * in this one names them. Drizzle writes and reads every column a table
 * declares, so a declared one would break once the drop that follows ships.
 * Integration level, because only the real store shows the columns it keeps.
 */

const LEFT_BEHIND = {
  board_cards: ['dashboard_id'],
  board_boxes: ['dashboard_id'],
  board_lines: ['dashboard_id'],
  dashboards: ['layout_view', 'split_share'],
} as const;

function columnsOf(sql: SqlStorage, table: string): string[] {
  return sql
    .exec<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
    .toArray()
    .map((column) => column.name);
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Whiteboard', () => {
  describe('once boards belong to Panels, the store keeps a board’s Dashboard and a Dashboard’s view and divider for the release before, and nothing names them', () => {
    it('keeps the five in the store, and no table declaration names them', async () => {
      const held = await inTheStore((sql) => Object.fromEntries(Object.keys(LEFT_BEHIND).map((table) => [table, columnsOf(sql, table)])));
      const declared = Object.fromEntries(
        [boardCards, boardBoxes, boardLines, dashboards].map((table) => [getTableName(table), Object.values(getTableColumns(table)).map((column) => column.name)]),
      );

      for (const [table, columns] of Object.entries(LEFT_BEHIND)) {
        expect(held[table], table).toEqual(expect.arrayContaining([...columns]));
        expect(declared[table]!.filter((column) => (columns as readonly string[]).includes(column)), table).toEqual([]);
      }
    });
  });
});
