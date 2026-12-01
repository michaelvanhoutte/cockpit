import { beforeEach, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { itemStatus, type CommandName, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker and store: *Follow an email…* on an
 * Item ("Mail follow-up: an existing Item can't follow an email", issue 2073).
 * The follow, the wait and what other Items lose are stored rows changed in one
 * transaction, so this holds only against the real store. How the list is
 * drawn, and the pick drawn at once, is the web package's.
 */

const CAPTURED = '2082-10-12T10:00:00.000Z';
const WAITED = '2082-10-22T10:00:00.000Z';
const PICKED = '2082-10-23T09:00:00.000Z';
const WROTE = '2082-10-23T08:00:00.000Z';

const MAILBOX = '0e000000-0000-4000-8000-000000000a01';
const ELSEWHERE = '0e000000-0000-4000-8000-000000000a02';

let seq = 0;
const nextId = (): string => `018f0000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

function post(name: CommandName, payload: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), workspaceId: WORKSPACE_ID, ...payload }),
  });
}

async function anItem(message = 'Reply from Jan about the audit trail'): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { issuedAt: CAPTURED, itemId, message })).status).toBe(200);
  return itemId;
}

/** A mailbox of this Workspace, and one of another. */
const connections = () =>
  inTheStore((sql) => {
    for (const [id, workspaceId] of [
      [MAILBOX, WORKSPACE_ID],
      [ELSEWHERE, 'ws-atlas'],
    ] as const) {
      sql.exec(
        `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name,
           encrypted_credential, credential_nonce, connected_at, updated_at)
         VALUES (?, ?, ?, 'gmail', 'anna@example.com', 'Anna', 'sealed', 'nonce', ?, ?)`,
        id,
        ACCOUNT_NAME,
        workspaceId,
        CAPTURED,
        CAPTURED,
      );
    }
  });

/** An Item following a conversation, as a pick or a sent email leaves it: one row in the account's store. */
const follows = (itemId: string, conversationId: string, extra: { draft?: boolean; stopped?: boolean; before?: string } = {}) =>
  inTheStore((sql) =>
    sql.exec(
      `INSERT INTO item_conversations (tenant_id, item_id, connector_id, external_account_key, conversation_id, link, last_by, last_from, last_at,
         last_excerpt, message_count, started_at, with_whom, draft_id, draft_link, stopped_at, status_before_draft)
       SELECT tenant_id, id, 'gmail', 'anna@example.com', ?, 'https://mail.google.com/mail/#all/t-1', 'you', NULL, ?, 'Hello Jan', 1, ?, 'Jan', ?, ?, ?, ? FROM items WHERE id = ?`,
      conversationId,
      CAPTURED,
      CAPTURED,
      extra.draft ? 'draft-1' : null,
      extra.draft ? 'https://mail.google.com/mail/#drafts/draft-1' : null,
      extra.stopped ? CAPTURED : null,
      extra.before ?? null,
      itemId,
    ),
  );

/** The Item brought in by a starred conversation, which the source's mark keeps following. */
const marked = (itemId: string) =>
  inTheStore((sql) =>
    sql.exec(
      `INSERT INTO pulled_links (tenant_id, workspace_id, connector_id, external_account_key, source_id, item_id, linked_at)
       SELECT tenant_id, workspace_id, 'gmail', 'anna@example.com', 'thread-1', id, ? FROM items WHERE id = ?`,
      CAPTURED,
      itemId,
    ),
  );

const pick = (itemId: string, extra: Record<string, unknown> = {}) =>
  post('follow_email', {
    issuedAt: PICKED,
    itemId,
    sourceAccountId: MAILBOX,
    conversationId: 't-lawn',
    link: 'https://mail.google.com/mail/#all/t-lawn',
    byYou: true,
    person: 'Bart',
    at: WROTE,
    excerpt: 'Can you start in March?',
    ...extra,
  });

const waitFor = (itemId: string, days: number) => post('wait_for_reply', { issuedAt: WAITED, itemId, days, timeZone: 'UTC' });

async function snapshot(): Promise<WorkspaceSnapshot> {
  return (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as WorkspaceSnapshot;
}
const theItem = async (itemId: string): Promise<Item | undefined> => (await snapshot()).items.find((item) => item.id === itemId);
const followedBy = async (itemId: string) => ((await snapshot()).conversations ?? []).filter((conversation) => conversation.itemId === itemId);
const storedFollows = (itemId: string) => inTheStore((sql) => sql.exec('SELECT conversation_id FROM item_conversations WHERE item_id = ?', itemId).toArray().length);
const logged = () => inTheStore((sql) => sql.exec("SELECT command_id FROM commands WHERE name = 'follow_email'").toArray().length);

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await alsoWorkspaces();
  await connections();
});

describe('Triage', () => {
  describe('A pick makes the Item follow the conversation, Waiting for a sent one and To do for a received one', () => {
    it('follows an email you wrote and waits for the reply', async () => {
      const itemId = await anItem();

      const answer = await pick(itemId);

      expect(await answer.json()).toMatchObject({ ok: true, applied: true });
      const after = await theItem(itemId);
      expect(after!.waitingSince).not.toBeNull();
      expect(itemStatus(after!)).toBe('to_do');
      expect(await followedBy(itemId)).toEqual([
        expect.objectContaining({ conversationId: 't-lawn', source: 'gmail', lastBy: 'you', withWhom: 'Bart', lastAt: WROTE }),
      ]);
    });

    it('follows an email received, To do and not waiting, who wrote it kept as the person', async () => {
      const itemId = await anItem();

      expect((await pick(itemId, { byYou: false, person: 'Sofie Maes' })).status).toBe(200);

      const after = await theItem(itemId);
      expect(after).toMatchObject({ waitingSince: null });
      expect(itemStatus(after!)).toBe('to_do');
      expect(await followedBy(itemId)).toEqual([expect.objectContaining({ lastBy: 'them', lastFrom: 'Sofie Maes', withWhom: 'Sofie Maes' })]);
    });

    it('follows an email received on an Item In progress, which becomes To do and stops waiting', async () => {
      const itemId = await anItem();
      await post('set_started', { issuedAt: '2082-10-21T09:00:00.000Z', itemId, started: true });
      await waitFor(itemId, 3);

      await pick(itemId, { byYou: false, person: 'Sofie Maes' });

      const after = await theItem(itemId);
      expect(after!.waitingSince).toBeNull();
      expect(after!.startedAt).toBeNull();
      expect(itemStatus(after!)).toBe('to_do');
    });

    it('keeps In progress on an email you wrote, which waits beside it', async () => {
      const itemId = await anItem();
      await post('set_started', { issuedAt: '2082-10-21T09:00:00.000Z', itemId, started: true });

      await pick(itemId);

      const after = await theItem(itemId);
      expect(after!.waitingSince).not.toBeNull();
      expect(itemStatus(after!)).toBe('in_progress');
    });

    it('replaces what the Item followed before, which a stale tab may not have known', async () => {
      const itemId = await anItem();
      await follows(itemId, 't-old');

      await pick(itemId);

      expect((await followedBy(itemId)).map((one) => one.conversationId)).toEqual(['t-lawn']);
    });
  });

  describe('The last pick wins: the email leaves every other Item, whose wait ends', () => {
    it('takes it from an open Item waiting on it, due in 3 days, keeping its status and due date', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await post('set_started', { issuedAt: '2082-10-21T09:00:00.000Z', itemId: other, started: true });
      await follows(other, 't-lawn');
      await waitFor(other, 3);
      const before = await theItem(other);
      expect(before).toMatchObject({ waitingSince: WAITED, dueDate: '2082-10-25' });

      await pick(itemId);

      expect(await theItem(other)).toMatchObject({ waitingSince: null, dueDate: '2082-10-25', startedAt: before!.startedAt });
      expect(await followedBy(other)).toEqual([]);
      expect((await followedBy(itemId)).length).toBe(1);
    });

    it('takes it from a finished Item too, which reopened still follows nothing', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await follows(other, 't-lawn');
      await post('set_done', { issuedAt: '2082-10-22T12:00:00.000Z', itemId: other, done: true });

      await pick(itemId);
      await post('set_done', { issuedAt: '2082-10-24T12:00:00.000Z', itemId: other, done: false });

      expect(await storedFollows(other)).toBe(0);
      expect(await followedBy(other)).toEqual([]);
    });

    it('takes a follow a replacing draft had paused, and the draft deleted unsent no longer puts it or its wait back', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await follows(other, 't-lawn', { stopped: true });
      await follows(other, 't-new', {
        draft: true,
        before: JSON.stringify({
          startedAt: null,
          waitingSince: WAITED,
          opened: true,
          replaces: { connectorId: 'gmail', externalAccountKey: 'anna@example.com', conversationId: 't-lawn', stoppedAt: null, lastAt: CAPTURED },
          waitEnded: true,
        }),
      });

      await pick(itemId);

      const left = await inTheStore((sql) => sql.exec('SELECT conversation_id, status_before_draft FROM item_conversations WHERE item_id = ?', other).toArray());
      expect(left).toHaveLength(1);
      expect(left[0]!.conversation_id).toBe('t-new');
      expect(JSON.parse(left[0]!.status_before_draft as string)).toMatchObject({ waitingSince: null, waitEnded: false });
      expect(JSON.parse(left[0]!.status_before_draft as string)).not.toHaveProperty('replaces');
    });

    it('refuses the pick while another Item is writing a draft on that conversation, which keeps its follow and status', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await follows(other, 't-lawn', { draft: true, before: JSON.stringify({ startedAt: null, waitingSince: null, opened: true }) });

      const answer = await pick(itemId);

      expect(answer.status).toBe(400);
      expect(await storedFollows(other)).toBe(1);
      expect(await storedFollows(itemId)).toBe(0);
      expect(await logged()).toBe(0);
    });

    it('leaves an open Item the source’s own mark keeps following, and refuses the pick', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await follows(other, 't-lawn');
      await marked(other);
      await waitFor(other, 3);

      const answer = await pick(itemId);

      expect(answer.status).toBe(400);
      expect(((await answer.json()) as { error: string }).error).toMatch(/Remove the star, flag or category there to follow it here/);
      expect(await storedFollows(other)).toBe(1);
      expect(await storedFollows(itemId)).toBe(0);
      expect(await theItem(other)).toMatchObject({ waitingSince: WAITED });
      expect(await logged()).toBe(0);
    });

    it('takes it from a finished Item the mark once brought in', async () => {
      const itemId = await anItem();
      const other = await anItem('Ask Bart to start mowing in March');
      await follows(other, 't-lawn');
      await marked(other);
      await post('set_done', { issuedAt: '2082-10-22T12:00:00.000Z', itemId: other, done: true });

      expect((await pick(itemId)).status).toBe(200);

      expect(await storedFollows(other)).toBe(0);
    });

    it('changes nothing when the Item already follows it, and says so in the log', async () => {
      const itemId = await anItem();
      await pick(itemId);
      const before = await theItem(itemId);

      const again = await (await pick(itemId)).json();

      expect(again).toMatchObject({ ok: true, applied: false });
      expect(await theItem(itemId)).toEqual(before);
      expect(await storedFollows(itemId)).toBe(1);
      expect(await logged()).toBe(2);
    });

    it('keeps the length and start of a conversation the Item already follows when a newer message of it is picked', async () => {
      const itemId = await anItem();
      await follows(itemId, 't-lawn');
      await inTheStore((sql) => sql.exec('UPDATE item_conversations SET message_count = 5 WHERE item_id = ?', itemId));

      await pick(itemId, { issuedAt: '2082-10-23T10:00:00.000Z', at: '2082-10-23T09:30:00.000Z', excerpt: 'Newer' });

      const [row] = await inTheStore((sql) => sql.exec('SELECT message_count, started_at, last_excerpt FROM item_conversations WHERE item_id = ?', itemId).toArray());
      expect(row).toMatchObject({ message_count: 5, started_at: CAPTURED, last_excerpt: 'Newer' });
    });

    it('goes to the later Item when two Items pick one email, one after the other', async () => {
      const first = await anItem();
      const second = await anItem('Ask Bart to start mowing in March');

      await pick(first);
      await pick(second, { issuedAt: '2082-10-23T09:05:00.000Z' });

      expect(await followedBy(first)).toEqual([]);
      expect((await followedBy(second)).length).toBe(1);
    });
  });

  describe('A pick never takes the Item’s own follow from a draft or a mark', () => {
    it('is refused while a draft is being written on the Item, which keeps what it follows', async () => {
      const itemId = await anItem();
      await follows(itemId, 't-old', { draft: true });

      const answer = await pick(itemId);

      expect(answer.status).toBe(400);
      expect(await storedFollows(itemId)).toBe(1);
    });

    it('is refused on an Item whose own mark follows another email', async () => {
      const itemId = await anItem();
      await follows(itemId, 't-old');
      await marked(itemId);

      const answer = await pick(itemId);

      expect(answer.status).toBe(400);
      expect(await storedFollows(itemId)).toBe(1);
    });
  });

  describe('A pick reaches only this Workspace’s mailboxes and is applied once', () => {
    it('refuses a mailbox of another Workspace and writes nothing', async () => {
      const itemId = await anItem();

      const answer = await pick(itemId, { sourceAccountId: ELSEWHERE });

      expect(answer.status).toBe(404);
      expect(await storedFollows(itemId)).toBe(0);
    });

    it('refuses a mailbox that does not exist', async () => {
      const itemId = await anItem();

      expect((await pick(itemId, { sourceAccountId: '0e000000-0000-4000-8000-00000000ffff' })).status).toBe(404);
    });

    it('is one follow and one announcement when the same pick is sent twice under different ids', async () => {
      const itemId = await anItem();

      const first = (await (await pick(itemId)).json()) as { applied: boolean };
      const second = (await (await pick(itemId)).json()) as { applied: boolean };

      expect([first.applied, second.applied]).toEqual([true, false]);
      expect(await storedFollows(itemId)).toBe(1);
    });

    it('is logged once when the very same command arrives twice', async () => {
      const itemId = await anItem();
      const commandId = nextId();

      const first = (await (await pick(itemId, { commandId })).json()) as { applied: boolean };
      const again = (await (await pick(itemId, { commandId })).json()) as { applied: boolean };

      expect([first.applied, again.applied]).toEqual([true, false]);
      expect(await logged()).toBe(1);
    });

    it.each([
      { field: 'a link that is not https', change: { link: 'http://mail.example.com/x' } },
      { field: 'no conversation', change: { conversationId: '' } },
      { field: 'no time', change: { at: 'yesterday' } },
      { field: 'an excerpt that is too long', change: { excerpt: 'x'.repeat(281) } },
    ])('refuses $field before anything is written', async ({ change }) => {
      const itemId = await anItem();

      const answer = await pick(itemId, change);

      expect(answer.status).toBe(400);
      expect(await storedFollows(itemId)).toBe(0);
      expect(await logged()).toBe(0);
    });
  });

  describe('A pick is refused on an Item that is gone', () => {
    it('refuses an Item dismissed meanwhile, which follows nothing', async () => {
      const itemId = await anItem();
      await post('set_dismissed', { issuedAt: '2082-10-22T12:00:00.000Z', itemId, dismissed: true });

      const answer = await pick(itemId);

      expect(answer.status).toBe(404);
      expect(await storedFollows(itemId)).toBe(0);
    });

    it('refuses an Item that does not exist', async () => {
      expect((await pick('018f0000-0000-7000-8000-00000000ffff')).status).toBe(404);
    });
  });
});
