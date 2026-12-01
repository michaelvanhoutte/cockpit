import { beforeEach, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { itemStatus, type CommandName, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker and store: a capture that carries the email picked in Capture's *Follow an email…*
 * ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075). The Item, its filing and its follow are rows
 * written in the capture's one transaction, so this holds only against the real store. That the capture waits in the outbox and
 * what the form shows is the web package's; the rule a follow applies is the one `follow_email` gives
 * (follow-email.test.ts), which both commands run.
 */

const CAPTURED = '2082-10-12T10:00:00.000Z';
const WROTE = '2082-10-23T08:00:00.000Z';
const PRESSED = '2082-10-23T09:00:00.000Z';

const MAILBOX = '0e000000-0000-4000-8000-000000000a01';

let seq = 0;
const nextId = (): string => `018f0000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

function post(name: CommandName, payload: Record<string, unknown>, commandId = nextId()) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId, workspaceId: WORKSPACE_ID, ...payload }),
  });
}

/** The email as the capture carries it: one you wrote to Bart. */
const email = (extra: Record<string, unknown> = {}) => ({
  sourceAccountId: MAILBOX,
  conversationId: 't-lawn',
  link: 'https://mail.google.com/mail/#all/t-lawn',
  byYou: true,
  person: 'Bart',
  at: WROTE,
  excerpt: 'Can you start in March?',
  ...extra,
});

const capture = (follows: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}, commandId = nextId()) => {
  const itemId = typeof extra.itemId === 'string' ? extra.itemId : nextId();
  return post('capture_item', { issuedAt: PRESSED, message: 'Ask Bart to start mowing in March', ...extra, itemId, ...(follows ? { follows } : {}) }, commandId).then(
    (answer) => ({ answer, itemId }),
  );
};

/** A mailbox of this Workspace. */
const connection = () =>
  inTheStore((sql) =>
    sql.exec(
      `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name,
         encrypted_credential, credential_nonce, connected_at, updated_at)
       VALUES (?, ?, ?, 'gmail', 'anna@example.com', 'Anna', 'sealed', 'nonce', ?, ?)`,
      MAILBOX,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      CAPTURED,
      CAPTURED,
    ),
  );

async function snapshot(): Promise<WorkspaceSnapshot> {
  return (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as WorkspaceSnapshot;
}
const theItem = async (itemId: string): Promise<Item | undefined> => (await snapshot()).items.find((item) => item.id === itemId);
const followedBy = async (itemId: string) => ((await snapshot()).conversations ?? []).filter((conversation) => conversation.itemId === itemId);
const everyItem = () => inTheStore((sql) => sql.exec('SELECT id FROM items').toArray().length);
/** The Items the register seeds, which the cases add to. */
let seeded = 0;
const storedFollows = () => inTheStore((sql) => sql.exec('SELECT item_id FROM item_conversations').toArray().length);

/** An open Item that follows the conversation already, Waiting for the reply. */
async function anotherItemFollowing(): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { issuedAt: CAPTURED, itemId, message: 'Mowing, tracked on its own' })).status).toBe(200);
  expect(
    (await post('follow_email', { issuedAt: CAPTURED, itemId, ...email({ at: CAPTURED }) })).status,
  ).toBe(200);
  return itemId;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await alsoWorkspaces();
  await connection();
  seeded = await everyItem();
});

describe('Triage', () => {
  describe('A capture with a picked email makes one Item following it, with what the note set', () => {
    it('makes one Item titled by the note, with its priority and due date, following the email you wrote and waiting for the reply', async () => {
      const { answer, itemId } = await capture(email(), { priority: 'low', dueDate: '2082-11-02' });

      expect(await answer.json()).toMatchObject({ ok: true, applied: true });
      const after = await theItem(itemId);
      expect(after).toMatchObject({ title: 'Ask Bart to start mowing in March', priority: 'low' });
      // The date the person chose stays: the turn does not replace it with the follow-up delay's.
      expect(after!.dueDate).toBe('2082-11-02');
      expect(after!.waitingSince).not.toBeNull();
      expect(await followedBy(itemId)).toEqual([
        expect.objectContaining({ conversationId: 't-lawn', source: 'gmail', lastBy: 'you', withWhom: 'Bart', lastAt: WROTE }),
      ]);
      expect(await everyItem()).toBe(seeded + 1);
    });

    it('with no due date set takes the follow-up date a pick on an Item gives', async () => {
      const { itemId } = await capture(email());

      expect((await theItem(itemId))!.dueDate).not.toBeNull();
    });

    it('makes one Item titled by the subject for an empty note, following the email received, To do and not waiting', async () => {
      const { answer, itemId } = await capture(email({ byYou: false, person: 'Sofie Maes' }), { message: 'Offer for the office lease' });

      expect(answer.status).toBe(200);
      const after = await theItem(itemId);
      expect(after!.title).toBe('Offer for the office lease');
      expect(after!.waitingSince).toBeNull();
      expect(itemStatus(after!)).toBe('to_do');
      expect(await followedBy(itemId)).toEqual([expect.objectContaining({ lastBy: 'them', lastFrom: 'Sofie Maes', withWhom: 'Sofie Maes' })]);
      expect(await everyItem()).toBe(seeded + 1);
    });

    it('takes the email from an open Item that follows it, which stops waiting', async () => {
      const other = await anotherItemFollowing();
      expect((await theItem(other))!.waitingSince).not.toBeNull();

      const { answer, itemId } = await capture(email());

      expect(answer.status).toBe(200);
      expect(await followedBy(itemId)).toHaveLength(1);
      expect(await followedBy(other)).toEqual([]);
      expect((await theItem(other))!.waitingSince).toBeNull();
      expect(await storedFollows()).toBe(1);
    });

    it('refuses the whole capture where another Item is writing a draft on that email: nothing is made', async () => {
      const other = await anotherItemFollowing();
      await inTheStore((sql) => sql.exec("UPDATE item_conversations SET draft_id = 'draft-1', status_before_draft = '{}' WHERE item_id = ?", other));
      const before = await everyItem();

      const { answer } = await capture(email());

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      expect(await everyItem()).toBe(before);
      expect(await storedFollows()).toBe(1);
    });

    it('refuses a mailbox that is not one of the Workspace, and makes nothing', async () => {
      const { answer } = await capture(email({ sourceAccountId: '0e000000-0000-4000-8000-0000000000ff' }));

      expect(answer.status).toBe(404);
      expect(await everyItem()).toBe(seeded);
    });

    it('is one Item and one follow where the same capture is sent twice', async () => {
      const commandId = nextId();
      const itemId = nextId();

      const first = await capture(email(), { itemId }, commandId);
      const second = await capture(email(), { itemId }, commandId);

      expect(await first.answer.json()).toMatchObject({ applied: true });
      expect(await second.answer.json()).toMatchObject({ applied: false });
      expect(await everyItem()).toBe(seeded + 1);
      expect(await storedFollows()).toBe(1);
    });

    it('is one follow where the Item is already made and the capture is sent again under another command id', async () => {
      const itemId = nextId();

      await capture(email(), { itemId });
      const again = await capture(email(), { itemId });

      expect(again.answer.status).toBe(200);
      expect(await everyItem()).toBe(seeded + 1);
      expect(await storedFollows()).toBe(1);
    });
  });

  describe('Undo of the capture frees the email', () => {
    it('leaves the dismissed Item as the one that held it, which the next pick takes it from', async () => {
      const { itemId } = await capture(email());
      expect((await post('set_dismissed', { issuedAt: PRESSED, itemId, dismissed: true })).status).toBe(200);

      const next = await capture(email(), { message: 'Ask Bart again' });

      expect(next.answer.status).toBe(200);
      expect(await followedBy(next.itemId)).toHaveLength(1);
      expect(await storedFollows()).toBe(1);
    });
  });
});
