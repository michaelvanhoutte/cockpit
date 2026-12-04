import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import type { CommandPayload } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, inStoreAsItIs, inTheStore, storeNamed } from '../seed.js';
import { aModelThatReads, captureANote, nextId, postChange } from './note-cleanup.support.js';

/**
 * Integration level, because keeping an email's addresses is the store's own
 * write ("Inbox filing suggestions: a Gmail email's addresses are dropped when
 * it is brought in…", issue 2168): each change is handed to the store as a
 * pulled check hands it, `follow_conversation` then `record_conversation_turn`.
 * That a real check reports them is conversations-on-the-host.test.ts's; that a
 * change carrying more than 50 is refused is the schema's
 * (packages/shared/tests/unit/commands.test.ts), since the store does not check
 * a change it sends itself.
 */

aModelThatReads();

const CONNECTION = { connectorId: 'gmail', externalAccountKey: 'google-anna', conversationId: 't-1' };

/** What the store holds for an Item's addresses: null where none is known. */
async function addressesOf(itemId: string): Promise<string[] | null> {
  const row = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql.exec<{ addresses: string | null }>('SELECT addresses FROM items WHERE id = ? AND tenant_id = ?', itemId, ACCOUNT_NAME).one(),
  );
  return row.addresses === null ? null : (JSON.parse(row.addresses) as string[]);
}

/** A typed note that comes to follow a conversation, as a check has an Item follow one. */
async function aNoteFollowing(addresses: string[] | undefined, at = '2026-12-01T09:00:00.000Z'): Promise<string> {
  env.ANTHROPIC_API_KEY = '';
  const itemId = await captureANote();
  const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'follow_conversation', {
    commandId: nextId(),
    issuedAt: at,
    workspaceId: WORKSPACE_ID,
    itemId,
    ...CONNECTION,
    link: 'https://mail.google.com/mail/#all/t-1',
    latest: { by: 'them', from: 'Bart Peeters', at, excerpt: 'About the contract' },
    messageCount: 1,
    startedAt: at,
    withWhom: 'Bart Peeters',
    connectionDays: null,
    ...(addresses ? { addresses } : {}),
  } satisfies CommandPayload<'follow_conversation'>);
  expect(answer).toMatchObject({ status: 'ok' });
  return itemId;
}

/** A later message of the conversation, as a check reports it. */
async function aTurn(itemId: string, at: string, addresses: string[], commandId = nextId()) {
  return storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'record_conversation_turn', {
    commandId,
    issuedAt: at,
    workspaceId: WORKSPACE_ID,
    itemId,
    ...CONNECTION,
    by: 'them',
    from: 'Lien',
    at,
    excerpt: 'Adding Lien',
    connectionDays: null,
    addresses,
  } satisfies CommandPayload<'record_conversation_turn'>);
}

const many = (from: number, count: number) => Array.from({ length: count }, (_, at) => `person${from + at}@cubigo.com`);

describe('Triage', () => {
  describe('an email Item keeps the addresses reported for it, and only gains them', () => {
    it('holds the addresses its conversation was followed with', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com', 'anna@gmail.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'anna@gmail.com']);
    });

    it('holds the earlier ones and the new one once a later message adds a person', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com']);

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['lien@cubigo.com', 'bart@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'lien@cubigo.com']);
    });

    it('holds each address once when the same message is reported twice', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com']);

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['lien@cubigo.com']);
      // Reported again under another id, as a release reading the history again would: no newer than the latest.
      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['lien@cubigo.com', 'jan@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'lien@cubigo.com', 'jan@cubigo.com']);
    });

    it('keeps the first 50 of more reported over time', async () => {
      const itemId = await aNoteFollowing(many(0, 30));

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', many(30, 30));

      expect(await addressesOf(itemId)).toEqual(many(0, 50));
    });

    it('keeps them once the Item stops following its email', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com']);

      const stopped = await postChange('stop_following', { commandId: nextId(), issuedAt: '2026-12-02T10:00:00.000Z', workspaceId: WORKSPACE_ID, itemId });
      expect(stopped.status, await stopped.clone().text()).toBe(200);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com']);
    });

    it('knows none for a note you typed, or one following an email with no address reported', async () => {
      env.ANTHROPIC_API_KEY = '';
      const typed = await captureANote();
      const followedBare = await aNoteFollowing(undefined);

      expect(await addressesOf(typed)).toBeNull();
      expect(await addressesOf(followedBare)).toBeNull();
    });

    it('adds a person from a message in the email a replacing draft has paused', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com']);
      const paused = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'start_draft', {
        commandId: nextId(),
        issuedAt: '2026-12-01T10:00:00.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        connectorId: CONNECTION.connectorId,
        externalAccountKey: CONNECTION.externalAccountKey,
        replyIn: null,
        replaceFollowed: true,
      } satisfies CommandPayload<'start_draft'>);
      expect(paused).toMatchObject({ status: 'ok' });
      const stopped = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec<{ stopped_at: string | null }>("SELECT stopped_at FROM item_conversations WHERE item_id = ? AND conversation_id = 't-1'", itemId).one(),
      );
      expect(stopped.stopped_at).not.toBeNull();

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['lien@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'lien@cubigo.com']);
    });

    it('adds nothing to a finished Item from a message it no longer follows', async () => {
      const itemId = await aNoteFollowing(['bart@cubigo.com']);
      const done = await postChange('set_done', { commandId: nextId(), issuedAt: '2026-12-01T10:00:00.000Z', workspaceId: WORKSPACE_ID, itemId, done: true });
      expect(done.status).toBe(200);

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['lien@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com']);
    });
  });
  describe('an Item never gains the addresses of your connections', () => {
    const connected = (id: string, workspaceId: string, connectorId: string, displayName: string, ownAlias: string | null) =>
      inTheStore((sql) =>
        sql.exec(
          `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name, own_alias,
             encrypted_credential, credential_nonce, connected_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'sealed', 'nonce', '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')`,
          id,
          ACCOUNT_NAME,
          workspaceId,
          connectorId,
          `key-${id}`,
          displayName,
          ownAlias,
        ),
      );

    it('leaves out the sign-in address of another connection, whatever its connector or case', async () => {
      await connected('outlook-1', WORKSPACE_ID, 'outlook', 'Anna@Work.example', null);

      const itemId = await aNoteFollowing(['anna@work.example', 'bart@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com']);
    });

    it('leaves out the Cockpit alias of another connection, and one of another Workspace', async () => {
      await alsoWorkspaces();
      await connected('outlook-1', 'ws-atlas', 'outlook', 'Anna Peeters', 'cockpit-alias@work.example');

      const itemId = await aNoteFollowing(['cockpit-alias@work.example', 'bart@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com']);
    });

    it('ignores a connection name that is no address, so nobody is left out for it', async () => {
      await connected('teams-1', WORKSPACE_ID, 'teams', 'Anna Peeters', null);
      await connected('outlook-1', WORKSPACE_ID, 'outlook', 'Microsoft account anna', null);

      const itemId = await aNoteFollowing(['bart@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com']);
    });

    it('leaves them out of a later message too', async () => {
      await connected('outlook-1', WORKSPACE_ID, 'outlook', 'anna@work.example', null);
      const itemId = await aNoteFollowing(['bart@cubigo.com']);

      await aTurn(itemId, '2026-12-02T09:00:00.000Z', ['anna@work.example', 'lien@cubigo.com']);

      expect(await addressesOf(itemId)).toEqual(['bart@cubigo.com', 'lien@cubigo.com']);
    });
  });
});
