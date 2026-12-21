import { expect } from 'vitest';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, inTheStore, keepingPanelOne, storeNamed } from '../seed.js';
import { addsEvery, connectGmail, daysAgo, deliversEverything, looksThroughTheMailbox, mailboxHolds, post, queuedJobs, type Mail } from './digest-world.js';

/**
 * Stories the digest made, aged and read back, for the cases about what becomes of a story left where the digest put it ("Reading
 * digest: unread stories pile up and disturb filing suggestions…", issue 2448). A morning is made once, at the real clock's now, and
 * a story is then made older by writing the day it was made: the store counts from that.
 */

export const WANTS = 'practical experience with coding agents';
const DAY = 86_400_000;

/** A newsletter email whose one story, with a name nothing recorded knows, is the subject. */
export const newsletter = (id: string, from: string, days = 1, subject = `Issue ${id}`): Mail => ({ id, from, at: daysAgo(days), subject, newsletter: true });

/** One newsletter, from its own sender, for each name: each makes one story titled by it. */
export const storiesNamed = (...titles: string[]): Mail[] => titles.map((title, at) => newsletter(`n${at + 1}`, `Sender ${at + 1} <s${at + 1}@a.example>`, 2, title));

/** A digest turned on with Panel 1, and its first morning made, one Item for each story. */
export async function digestHolds(mails: readonly Mail[], { timeZone = 'UTC', most = 30 }: { timeZone?: string; most?: number } = {}): Promise<{ panelId: string }> {
  const panelId = await keepingPanelOne();
  await connectGmail('anna@example.com');
  mailboxHolds(mails);
  await addsEvery(await looksThroughTheMailbox());
  expect((await post('turn_on_digest', { wants: WANTS, most, outside: 0, categories: [], timeZone, panel: { kind: 'existing', panelId } })).status).toBe(200);
  await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
  expect(queuedJobs().length).toBeGreaterThan(0);
  await deliversEverything();
  // The capture leaves each Item written a moment after it was made, ahead of the real clock for a second or two: written long ago here, so a
  // press a case makes now is not older than the Item.
  await inTheStore((sql) => {
    sql.exec('UPDATE items SET updated_at = created_at WHERE id IN (SELECT item_id FROM digest_stories WHERE item_id IS NOT NULL)');
    sql.exec('UPDATE digest_stories SET left_at = (SELECT updated_at FROM items WHERE items.id = digest_stories.item_id) WHERE item_id IS NOT NULL');
  });
  return { panelId };
}

/** The Items the digest made, by title, with what the store holds of each and its story. */
export const held = () =>
  inTheStore((sql) =>
    [
      ...sql.exec<{ id: string; title: string; deleted_at: string | null; completed_at: string | null; created_at: string; updated_at: string; rating: string | null; left_at: string | null }>(
        `SELECT i.id, i.title, i.deleted_at, i.completed_at, i.created_at, i.updated_at, s.rating, s.left_at
           FROM items i JOIN digest_stories s ON s.item_id = i.id ORDER BY i.title`,
      ),
    ].map((row) => ({ id: row.id, title: row.title, dismissed: row.deleted_at !== null, finished: row.completed_at !== null, createdAt: row.created_at, updatedAt: row.updated_at, rating: row.rating, leftAt: row.left_at })),
  );

export const itemNamed = async (title: string) => {
  const found = (await held()).find((one) => one.title === title);
  if (!found) throw new Error(`no story is titled ${title}`);
  return found;
};

/** The titles of the stories that are dismissed now. */
export const dismissedTitles = async (): Promise<string[]> => (await held()).filter((one) => one.dismissed).map((one) => one.title);

/**
 * When a story made `days` calendar days ago, on the UTC calendar, was made: at noon, so that it is the same whatever the hour the case
 * runs at.
 */
export function noonDaysAgo(days: number): string {
  const now = new Date(); // clock-ok: the store counts the days from the real clock
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - days * DAY + 12 * 3_600_000).toISOString();
}

/** Makes a story's Item as old as `madeAt`, the Item otherwise as the digest left it. */
export const madeAt = (itemId: string, at: string) => inTheStore((sql) => sql.exec('UPDATE items SET created_at = ? WHERE id = ?', at, itemId));

/** The digest started by hand, which is also how the timer starts it. */
export const startsByHand = () => storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');
