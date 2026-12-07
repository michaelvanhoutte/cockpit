import { describe, expect, it } from 'vitest';
import type { SignInReply } from '@cockpit/connector-sdk';
import { MAILBOX_SETTINGS_READ, MAIL_READ_WRITE, OUTLOOK_REFUSALS, createOutlookConnector } from '../../src/index.js';
import { CONSUMER_TENANT } from '../../src/sign-in.js';
import { GraphWorld } from './outlook-world.js';

/**
 * L1: how a Workspace connects an Outlook mailbox ("Build Outlook as a
 * connector package on the SDK, unregistered", issue 1046). Whether the
 * identity token is believed at all is the host's, before `accountFrom` is
 * asked; what the grant is worth once it is, is this connector's alone.
 */

const connector = new GraphWorld().connector();

const GRANTED = `openid profile email ${MAIL_READ_WRITE}`;
const GRANT = { refresh_token: 'r', scope: GRANTED };
const WORK = { tid: 'contoso-tenant', oid: 'anna-object', name: 'Anna Peeters', preferred_username: 'anna@contoso.example' };

function accountFor(claims: Record<string, unknown> | null, tokenResponse: Record<string, unknown>) {
  const reply: SignInReply = { claims, tokenResponse };
  return connector.accountFrom!(reply);
}

describe('Connector management', () => {
  describe('connecting Outlook asks Microsoft for mail permission that lasts', () => {
    it('describes a sign-in at Microsoft’s multi-tenant issuer with offline access and the mail permission, through the existing Microsoft client', () => {
      const { auth } = connector.manifest;

      expect(auth).toMatchObject({
        kind: 'oauth2',
        endpoints: { issuer: 'https://login.microsoftonline.com/common/v2.0' },
        clientSettings: { id: 'MS_CLIENT_ID', secret: 'MS_CLIENT_SECRET' },
      });
      expect(auth.kind === 'oauth2' && auth.scopes).toEqual(expect.arrayContaining(['offline_access', MAIL_READ_WRITE, MAILBOX_SETTINGS_READ]));
    });

    it('signs in at the issuer it was told to, where one overrides Microsoft', () => {
      const local = createOutlookConnector({ clientId: 'c', clientSecret: 's', callsPerRun: 1, issuer: 'http://localhost:9000' });

      expect(local.manifest.auth).toMatchObject({ endpoints: { issuer: 'http://localhost:9000' } });
    });

    it('declares every refusal with the sentence the Connections window shows for it', () => {
      expect(connector.manifest.auth).toMatchObject({ refusals: OUTLOOK_REFUSALS });
      for (const sentence of Object.values(OUTLOOK_REFUSALS)) expect(sentence).toMatch(/nothing was stored/);
    });

    it('offers the follow-up flag to start, and the category Cockpit as the other choice, with the line saying importance does not count', () => {
      expect(connector.manifest.choice).toMatchObject({
        question: 'Bring in messages',
        options: [
          { value: 'flag', label: 'Flagged for follow-up', listed: 'flagged' },
          { value: 'category', label: 'Category Cockpit', listed: 'with category Cockpit' },
        ],
        note: "Importance and other categories don't bring mail in.",
      });
      expect(connector.manifest).toMatchObject({ pulled: true });
    });
  });

  describe('an Outlook grant is accepted only for a work or school account that gave a refresh token and the mail permission', () => {
    it.each([
      {
        situation: 'a work account with a refresh token and the mail permission',
        claims: WORK,
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: { key: 'contoso-tenant:anna-object', displayName: 'anna@contoso.example' },
      },
      {
        situation: 'a work account that gives no name',
        claims: { ...WORK, name: undefined },
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: { key: 'contoso-tenant:anna-object', displayName: 'anna@contoso.example' },
      },
      {
        situation: 'a grant of the mail permission without the category list one, which only costs the Panel names',
        claims: WORK,
        tokens: { refresh_token: 'r', scope: `openid profile email ${MAIL_READ_WRITE}` },
        becomes: { key: 'contoso-tenant:anna-object', displayName: 'anna@contoso.example' },
      },
      {
        situation: 'the permission named by its resource',
        claims: WORK,
        tokens: { refresh_token: 'r', scope: `openid https://graph.microsoft.com/${MAIL_READ_WRITE}` },
        becomes: { key: 'contoso-tenant:anna-object', displayName: 'anna@contoso.example' },
      },
      {
        situation: 'a personal Microsoft account, by its tenant',
        claims: { ...WORK, tid: CONSUMER_TENANT.toUpperCase() },
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: { refused: 'personal-account' },
      },
      {
        situation: 'a grant without the mail permission',
        claims: WORK,
        tokens: { refresh_token: 'r', scope: 'openid profile email User.Read' },
        becomes: { refused: 'permission-missing' },
      },
      {
        situation: 'a grant with no refresh token',
        claims: WORK,
        tokens: { scope: GRANTED },
        becomes: { refused: 'no-refresh-token' },
      },
      {
        situation: 'a reply with no identity token',
        claims: null,
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: null,
      },
      {
        situation: 'a reply naming no tenant',
        claims: { oid: 'anna-object', name: 'Anna' },
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: null,
      },
      {
        situation: 'a reply naming no person',
        claims: { tid: 'contoso-tenant' },
        tokens: { refresh_token: 'r', scope: GRANTED },
        becomes: null,
      },
    ])('$situation', ({ claims, tokens, becomes }) => {
      expect(accountFor(claims, tokens)).toEqual(becomes);
    });
  });

  describe('an Outlook connection is listed under the address it signed in with, and under the person’s name only where there is none', () => {
    it.each([
      {
        situation: 'a name and a sign-in address',
        claims: WORK,
        called: 'anna@contoso.example',
      },
      {
        situation: 'a name and an email, with no sign-in address',
        claims: { tid: WORK.tid, oid: WORK.oid, name: 'Anna Peeters', email: 'anna@home.example' },
        called: 'anna@home.example',
      },
      {
        situation: 'a sign-in address and a different email',
        claims: { ...WORK, email: 'anna.peeters@home.example' },
        called: 'anna@contoso.example',
      },
      {
        situation: 'a name and no address',
        claims: { tid: WORK.tid, oid: WORK.oid, name: 'Anna Peeters' },
        called: 'Anna Peeters',
      },
      {
        situation: 'nothing readable beyond the directory and the person',
        claims: { tid: WORK.tid, oid: WORK.oid },
        called: 'Microsoft account contoso-tenant:anna-object',
      },
      {
        situation: 'an address of spaces only, which is read as no address',
        claims: { ...WORK, preferred_username: '   ' },
        called: 'Anna Peeters',
      },
    ])('$situation, listed as $called', ({ claims, called }) => {
      expect(accountFor(claims, GRANT)).toMatchObject({ displayName: called });
    });
  });

  describe('disconnecting Outlook never signs the person out of Microsoft', () => {
    it('offers no revoke, since the only call that ends Microsoft’s tokens ends every application’s', () => {
      expect(connector.revoke).toBeUndefined();
    });
  });
});
