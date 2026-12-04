import { beforeEach, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { CommandName } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker and store: an email picked in *Follow an email…*, on an Item and in Capture, keeps
 * the addresses of the people on it on the Item ("Inbox filing suggestions: an Outlook email, and one picked in Follow an
 * email…, bring no addresses…", issue 2169). Keeping them is the store's own write, by the rule a followed conversation's
 * addresses already have (item-addresses.test.ts); this proves the two server paths a pick takes reach it. What the window hands
 * the change is the web package's (FollowEmailWindow.test.tsx), and what an Outlook listing reads is the connector's.
 */

const CAPTURED = '2082-10-12T10:00:00.000Z';
const WROTE = '2082-10-23T08:00:00.000Z';
const PICKED = '2082-10-23T09:00:00.000Z';

const MAILBOX = '0e000000-0000-4000-8000-000000000a01';

let seq = 0;
const nextId = (): string => `018f0000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

function post(name: CommandName, payload: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), workspaceId: WORKSPACE_ID, ...payload }),
  });
}

/** The email as a pick carries it: one you wrote to Bart, with the people on it unless said. */
const email = (extra: Record<string, unknown> = {}) => ({
  sourceAccountId: MAILBOX,
  conversationId: 't-lawn',
  link: 'https://mail.google.com/mail/#all/t-lawn',
  byYou: true,
  person: 'Bart',
  at: WROTE,
  excerpt: 'Can you start in March?',
  addresses: ['bart@cubigo.com', 'els@cubigo.com'],
  ...extra,
});

/** Without the people on it, as a tab from before this release sends it. */
const emailFromAnOlderTab = () => {
  const { addresses: _none, ...older } = email();
  return older;
};

async function anItem(): Promise<string> {
  const itemId = nextId();
  expect((await post('capture_item', { issuedAt: CAPTURED, itemId, message: 'Reply from Jan about the audit trail' })).status).toBe(200);
  return itemId;
}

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

/** What the store holds for an Item's addresses: null where none is known. */
const addressesOf = (itemId: string) =>
  inTheStore((sql) => {
    const held = sql.exec<{ addresses: string | null }>('SELECT addresses FROM items WHERE id = ? AND tenant_id = ?', itemId, ACCOUNT_NAME).one().addresses;
    return held === null ? null : (JSON.parse(held) as string[]);
  });

const itemsFollowing = () => inTheStore((sql) => sql.exec('SELECT item_id FROM item_conversations').toArray().length);

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await connection();
});

describe('Triage', () => {
  describe('an email picked in Follow an email… leaves the people on it on the Item', () => {
    it('keeps them on an Item that picks the email', async () => {
      const itemId = await anItem();

      const answer = await post('follow_email', { issuedAt: PICKED, itemId, ...email() });

      expect(answer.status).toBe(200);
      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'els@cubigo.com']);
    });

    it('keeps them on the Item a capture makes in the same change', async () => {
      const itemId = nextId();

      const answer = await post('capture_item', { issuedAt: PICKED, itemId, message: 'Ask Bart to start mowing in March', follows: email() });

      expect(answer.status).toBe(200);
      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'els@cubigo.com']);
    });

    it('holds one Item and each address once where the same pick is sent twice', async () => {
      const itemId = await anItem();

      await post('follow_email', { issuedAt: PICKED, itemId, ...email() });
      await post('follow_email', { issuedAt: PICKED, itemId, ...email({ addresses: ['els@cubigo.com', 'bart@cubigo.com'] }) });

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'els@cubigo.com']);
      expect(await itemsFollowing()).toBe(1);
    });

    it('follows the email with none known where a tab from before this release sends none', async () => {
      const itemId = await anItem();

      const answer = await post('follow_email', { issuedAt: PICKED, itemId, ...emailFromAnOlderTab() });

      expect(answer.status).toBe(200);
      expect(await addressesOf(itemId)).toBeNull();
      expect(await itemsFollowing()).toBe(1);
    });

    it('follows the email in a capture from before this release with none known', async () => {
      const itemId = nextId();

      const answer = await post('capture_item', { issuedAt: PICKED, itemId, message: 'Ask Bart to start mowing in March', follows: emailFromAnOlderTab() });

      expect(answer.status).toBe(200);
      expect(await addressesOf(itemId)).toBeNull();
    });

    it('keeps the addresses an Item already holds and gains the new ones', async () => {
      const itemId = await anItem();
      await post('follow_email', { issuedAt: PICKED, itemId, ...email({ addresses: ['bart@cubigo.com'] }) });

      const answer = await post('follow_email', {
        issuedAt: PICKED,
        itemId,
        ...email({ conversationId: 't-roof', addresses: ['roof@builder.example', 'bart@cubigo.com'] }),
      });

      expect(answer.status).toBe(200);
      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'roof@builder.example']);
    });
  });
});
