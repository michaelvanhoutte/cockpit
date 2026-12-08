import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { ACCOUNT_WIDE, RECURRING_REFUSALS } from '@cockpit/shared';
import { handleScheduled } from '../../../src/jobs/index.js';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * Integration level, through the real Worker and the account's real alarm:
 * what is left of the Recurring items window once it is gone ("Recurring items:
 * ones made in the Recurring items window do not follow the new chip…", issue
 * 2236). A tab opened before it went still sends its commands and asks for its
 * read; the store answers each without writing, and its alarm no longer makes
 * Items from the old rows, which stay as they are. The carry-over itself is
 * `aged-store.test.ts`; the schedule on the Item is `item-repeats.test.ts`.
 */

/** A Monday, the day the old recurring item names. */
const ITS_DAY = '2026-12-21';
const ISSUED = '2026-12-14T10:00:00.000Z';
const WEEKLY = { frequency: 'weekly', nextOn: ITS_DAY, dueAfterDays: null, timeZone: 'UTC' } as const;

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

function post(name: string, payload: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: ISSUED, workspaceId: WORKSPACE_ID, ...payload }),
  });
}

/**
 * A running recurring item of the old kind whose one Item was finished, so the
 * alarm of the release before would have made the next on its day. Written as
 * its rows, since no command makes one any more; answers its id.
 */
async function anOldRecurringItem(): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { itemId, message: 'Weekly review' })).status).toBe(200);
  expect((await post('set_done', { itemId, done: true })).status).toBe(200);
  const seriesId = nextId();
  await inTheStore((sql) => {
    sql.exec(
      `INSERT INTO series (id, tenant_id, frequency, next_on, due_after_days, time_zone, stopped_at, created_at, updated_at,
                           anchor_on, last_on, workspace_id, title, description, priority)
       SELECT ?, tenant_id, ?, ?, NULL, ?, NULL, ?, ?, ?, NULL, workspace_id, 'Weekly review', NULL, NULL FROM items WHERE id = ?`,
      seriesId,
      WEEKLY.frequency,
      WEEKLY.nextOn,
      WEEKLY.timeZone,
      ISSUED,
      ISSUED,
      WEEKLY.nextOn,
      itemId,
    );
    sql.exec('UPDATE items SET series_id = ? WHERE id = ?', seriesId, itemId);
  });
  return seriesId;
}

/** Every row the old window and its alarm wrote to, and every Item and logged command, as the store holds them. */
const stored = () =>
  inTheStore((sql) => ({
    series: sql.exec('SELECT * FROM series ORDER BY id').toArray(),
    seriesPanels: sql.exec('SELECT * FROM series_panels ORDER BY series_id, panel_id').toArray(),
    items: sql.exec('SELECT id, series_id, completed_at FROM items ORDER BY id').toArray(),
    commands: sql.exec('SELECT count(*) AS n FROM commands').one(),
  }));

const nextAlarm = () => runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => state.storage.getAlarm());

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Workspace management', () => {
  describe('a tab opened before the Recurring items window went is answered, and nothing is written', () => {
    it.each([
      {
        command: 'create_recurring_item',
        body: () => ({ seriesId: nextId(), title: 'Weekly review', description: '', priority: null, panelIds: [], repeat: { ...WEEKLY, nextOn: '2026-12-28' } }),
      },
      {
        command: 'write_recurring_item',
        body: (seriesId: string) => ({ seriesId, title: 'Weekly review, changed', description: '', priority: null, panelIds: [], repeat: { ...WEEKLY, nextOn: '2026-12-28' } }),
      },
      { command: 'delete_recurring_item', body: (seriesId: string) => ({ seriesId }) },
    ])('$command is refused with the sentence that says where it went', async ({ command, body }) => {
      const seriesId = await anOldRecurringItem();
      const before = await stored();

      const refused = await post(command, body(seriesId));

      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toBe(RECURRING_REFUSALS.setOnTheItem);
      expect(await stored()).toEqual(before);
    });

    it('bring_back_occurrence, which only the alarm of the release before sent, is refused by the store and writes nothing', async () => {
      const seriesId = await anOldRecurringItem();
      const before = await stored();

      const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'bring_back_occurrence', {
        commandId: nextId(),
        issuedAt: ISSUED,
        workspaceId: ACCOUNT_WIDE,
        seriesId,
        day: ITS_DAY,
        itemId: nextId(),
      });

      expect(answer).toEqual({ status: 'refused', what: RECURRING_REFUSALS.setOnTheItem });
      expect(await stored()).toEqual(before);
    });

    it('the Recurring items read is not found', async () => {
      await anOldRecurringItem();

      const response = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/recurring-items`);

      expect(response.status).toBe(404);
    });
  });

  describe('the account’s alarm no longer looks at recurring items of the old kind', () => {
    it('on the day one names, the alarm makes no Item and leaves its row as it was', async () => {
      await anOldRecurringItem();
      const before = await stored();
      // Armed as the release before armed it, with the account it is for beside it, so the alarm runs rather than returning at once.
      await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        state.storage.kv.put('gmail-check-account', ACCOUNT_NAME);
        return state.storage.setAlarm(Date.parse(`${ITS_DAY}T09:00:00.000Z`));
      });

      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(`${ITS_DAY}T09:00:00.000Z`) });
      try {
        await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
      } finally {
        vi.useRealTimers();
      }

      expect(await stored()).toEqual(before);
      expect(await nextAlarm()).toBeNull();
    });

    it('an account holding one and no connected mail arms no alarm, asked directly or by the nightly run', async () => {
      await anOldRecurringItem();
      await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => state.storage.deleteAlarm());

      expect(await storeNamed(ACCOUNT_NAME).keepTheAlarmArmed(ACCOUNT_NAME)).toEqual({ status: 'ok', value: 'nothing to arm' });
      await handleScheduled({} as never, env);

      expect(await nextAlarm()).toBeNull();
    });
  });
});
