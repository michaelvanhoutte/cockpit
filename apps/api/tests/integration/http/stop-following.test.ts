import { beforeEach, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { itemStatus, type CommandName, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { OTHER_USER_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker and store: *Stop following* removes
 * the Item's follow and ends its wait in one change, and what every device then
 * reads in the Workspace ("Mail follow-up: an Item can't stop following an
 * email", issue 2071). The follow and the wait are stored rows, so this holds
 * only against the real store. How the row menu and the form offer it, and draw
 * it at once, is the web package's.
 */

const CAPTURED = '2082-10-12T10:00:00.000Z';
const WAITED = '2082-10-22T10:00:00.000Z';
const STOPPED = '2082-10-23T09:00:00.000Z';

let seq = 0;
const nextId = (): string => `018f0000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

function post(name: CommandName, payload: Record<string, unknown>, userId?: string) {
  return asUser(
    `http://cockpit.test/v1/commands/${name}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId: nextId(), workspaceId: WORKSPACE_ID, ...payload }),
    },
    userId,
  );
}

async function anItem(): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { issuedAt: CAPTURED, itemId, message: 'Reply from Jan about the audit trail' })).status).toBe(200);
  return itemId;
}

/** The Item following an email, as a pulled check or a sent email leaves it: one row in the account's store. */
const follows = (itemId: string, extra: { draft?: boolean } = {}) =>
  inTheStore((sql) =>
    sql.exec(
      `INSERT INTO item_conversations (tenant_id, item_id, connector_id, external_account_key, conversation_id, link, last_by, last_from, last_at,
         last_excerpt, message_count, started_at, with_whom, draft_id, draft_link)
       SELECT tenant_id, id, 'gmail', 'anna@example.com', ?, 'https://mail.google.com/mail/#all/t-1', 'you', NULL, ?, 'Hello Jan', 1, ?, 'Jan', ?, ? FROM items WHERE id = ?`,
      `thread-${itemId}`,
      CAPTURED,
      CAPTURED,
      extra.draft ? 'draft-1' : null,
      extra.draft ? 'https://mail.google.com/mail/#drafts/draft-1' : null,
      itemId,
    ),
  );

const waitFor = (itemId: string, days: number) => post('wait_for_reply', { issuedAt: WAITED, itemId, days, timeZone: 'UTC' });
const stop = (itemId: string, extra: Record<string, unknown> = {}) => post('stop_following', { issuedAt: STOPPED, itemId, ...extra });

async function snapshot(): Promise<WorkspaceSnapshot> {
  return (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as WorkspaceSnapshot;
}
const theItem = async (itemId: string): Promise<Item | undefined> => (await snapshot()).items.find((item) => item.id === itemId);
const followedBy = async (itemId: string) => ((await snapshot()).conversations ?? []).filter((conversation) => conversation.itemId === itemId);
const storedFollows = (itemId: string) => inTheStore((sql) => sql.exec('SELECT conversation_id FROM item_conversations WHERE item_id = ?', itemId).toArray().length);
const logged = () => inTheStore((sql) => sql.exec("SELECT command_id FROM commands WHERE name = 'stop_following'").toArray().length);

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Triage', () => {
  describe('Stop following leaves the Item following nothing, its wait ended, its status and due date kept', () => {
    it('on an Item waiting on the email, due in 3 days', async () => {
      const itemId = await anItem();
      await post('set_started', { issuedAt: '2082-10-21T09:00:00.000Z', itemId, started: true });
      await follows(itemId);
      await waitFor(itemId, 3);
      const before = await theItem(itemId);
      expect(before).toMatchObject({ waitingSince: WAITED, dueDate: '2082-10-25' });

      const answer = await stop(itemId);

      expect(await answer.json()).toMatchObject({ ok: true, applied: true });
      const after = await theItem(itemId);
      expect(after).toMatchObject({ waitingSince: null, dueDate: '2082-10-25', startedAt: before!.startedAt });
      expect(itemStatus(after!)).toBe('in_progress');
      expect(await followedBy(itemId)).toEqual([]);
      expect(await storedFollows(itemId)).toBe(0);
    });

    it('on an Item that is not waiting, changing nothing else', async () => {
      const itemId = await anItem();
      await follows(itemId);
      const before = await theItem(itemId);

      expect((await stop(itemId)).status).toBe(200);

      expect(await theItem(itemId)).toEqual(before);
      expect(await followedBy(itemId)).toEqual([]);
    });

    it('with a draft started and unsent, which stays in the mailbox: only the Item’s row of it goes', async () => {
      const itemId = await anItem();
      await follows(itemId, { draft: true });

      expect((await stop(itemId)).status).toBe(200);

      expect(await storedFollows(itemId)).toBe(0);
    });

    it('leaves another Item’s email alone', async () => {
      const itemId = await anItem();
      const other = await anItem();
      await follows(itemId);
      await follows(other);

      await stop(itemId);

      expect((await followedBy(other)).length).toBe(1);
    });
  });

  describe('Stop following is refused on an Item the source’s mark keeps following', () => {
    it('refuses an Item a Gmail connection brought in and follows through its link, and keeps its follow and wait', async () => {
      const itemId = await anItem();
      await follows(itemId);
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO pulled_links (tenant_id, workspace_id, connector_id, external_account_key, source_id, item_id, linked_at)
           SELECT tenant_id, workspace_id, 'gmail', 'anna@example.com', 'thread-1', id, ? FROM items WHERE id = ?`,
          CAPTURED,
          itemId,
        ),
      );
      await waitFor(itemId, 3);

      const answer = await stop(itemId);

      expect(answer.status).toBe(400);
      expect(((await answer.json()) as { error: string }).error).toMatch(/Remove the star, flag or category/);
      expect(await storedFollows(itemId)).toBe(1);
      expect(await logged()).toBe(0);
    });
  });

  describe('Stop following is refused on a finished Item and changes nothing when sent twice', () => {
    it('refuses an Item that is done, and keeps its follow and wait', async () => {
      const itemId = await anItem();
      await follows(itemId);
      await waitFor(itemId, 3);
      await post('set_done', { issuedAt: '2082-10-22T12:00:00.000Z', itemId, done: true });

      const answer = await stop(itemId);

      expect(answer.status).toBe(404);
      expect(await storedFollows(itemId)).toBe(1);
    });

    it('is one change when sent twice: the second finds nothing to do', async () => {
      const itemId = await anItem();
      await follows(itemId);
      await waitFor(itemId, 3);

      const first = await (await stop(itemId)).json();
      const again = await (await stop(itemId)).json();

      expect(first).toMatchObject({ applied: true });
      expect(again).toMatchObject({ applied: false });
    });

    it('is logged once when the very same command arrives twice', async () => {
      const itemId = await anItem();
      await follows(itemId);
      const commandId = nextId();
      const before = await logged();

      const first = (await (await stop(itemId, { commandId })).json()) as { applied: boolean };
      const again = (await (await stop(itemId, { commandId })).json()) as { applied: boolean };

      expect([first.applied, again.applied]).toEqual([true, false]);
      expect((await logged()) - before).toBe(1);
    });

    it.each([
      { situation: 'another account’s Item', asWho: OTHER_USER_ID, missing: undefined },
      { situation: 'an Item that does not exist', asWho: undefined, missing: '018f0000-0000-7000-8000-00000000ffff' },
    ])('refuses $situation and writes nothing', async ({ asWho, missing }) => {
      const itemId = await anItem();
      await follows(itemId);

      const answer = await post('stop_following', { issuedAt: STOPPED, itemId: missing ?? itemId }, asWho);

      expect(answer.status).toBe(404);
      expect(await storedFollows(itemId)).toBe(1);
    });
  });
});
