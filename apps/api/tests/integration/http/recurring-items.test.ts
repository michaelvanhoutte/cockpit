import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { ACCOUNT_WIDE, RECURRING_REFUSALS } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * Integration level, through the real Worker and the account's real alarm:
 * what is left of the Recurring items window once it is gone ("Recurring items:
 * ones made in the Recurring items window do not follow the new chip…", issue
 * 2236). A tab opened before it went still sends its commands and asks for its
 * read; the store answers each without writing, and its alarm makes no Item.
 * The old rows are gone ("Recurring items: the old recurring tables and the
 * Item's link to them are stored but no longer read…", issue 2237); the
 * carry-over and the drop are `aged-store.test.ts`, the schedule on the Item
 * `item-repeats.test.ts`.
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
 * A finished Item of a recurring item of the old kind, whose next the alarm of
 * the release before would have made on its day; answers the id that recurring
 * item had, which the store no longer holds.
 */
async function anOldRecurringItem(): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { itemId, message: 'Weekly review' })).status).toBe(200);
  expect((await post('set_done', { itemId, done: true })).status).toBe(200);
  return nextId();
}

/** Every Item and logged command, as the store holds them. */
const stored = () =>
  inTheStore((sql) => ({
    items: sql.exec('SELECT id, completed_at FROM items ORDER BY id').toArray(),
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

  describe('the account’s alarm no longer makes recurring items of the old kind', () => {
    it('armed by the release before for one’s day, the alarm makes no Item', async () => {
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
  });
});
