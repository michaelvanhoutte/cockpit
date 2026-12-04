import { SourceError, type RecentEmail, type SentEmail } from '@cockpit/connector-sdk';
import { addressesToCarry } from '@cockpit/shared';
import { SENT_EMAILS_SHOWN, type EmailEntry, type Emails, type FollowSentAsked, type SentEmailEntry, type SentEmails } from '@cockpit/shared/sent-emails';
import type { Env } from '../env.js';
import { NotFoundInAccountError, type Account } from '../accounts/index.js';
import { derivedUuid } from '../domain/derived-uuid.js';
import { logged, onDemandHost, startsConversations } from './drafts.js';
import { getConnector } from './registry.js';

/**
 * *Follow a sent email…* in the Worker ("Follow a sent email… in Capture",
 * issue 1710): the second place a person's request waits on an outside source,
 * after *Email…* (`drafts.ts`). The Worker opens each mail connection's
 * credential, has its connector list the newest sent mail, and answers the
 * newest ten of all of them. Nothing is changed at any source.
 *
 * **Not measured.** The spike that was to time the listing against a test
 * mailbox (issue 1704) was skipped, so the 2 s the design budgets for it is
 * unproven; built to the design as it stands.
 */

/** The Workspace's connections whose sent mail can be listed. */
function connectionsListingSent(env: Env, account: Account, workspaceId: string) {
  return account
    .sourceAccounts(workspaceId)
    .then((all) => all.filter((one) => startsConversations(getConnector(env, one.connectorId), one.follows ?? null, 'listRecentSent')));
}

/**
 * Whether the Workspace has a connection to list sent mail from, which is whether
 * Capture offers *Follow a sent email…*. Asks no source: it reads the connections.
 */
export async function sentMailCanBeListed(env: Env, account: Account, workspaceId: string): Promise<boolean> {
  return (await connectionsListingSent(env, account, workspaceId)).length > 0;
}

/**
 * The newest ten emails sent from the Workspace's mail connections, newest
 * first. A connection that cannot be read is named with why, and the others are
 * listed all the same.
 */
export async function listSentEmails(env: Env, account: Account, workspaceId: string): Promise<SentEmails> {
  const connections = await connectionsListingSent(env, account, workspaceId);
  const read = await Promise.allSettled(
    connections.map(async (one) => {
      const connector = getConnector(env, one.connectorId)!;
      const asked = await account.listingAsk(workspaceId, one.id);
      const host = onDemandHost(
        env,
        account,
        one.id,
        { sealedCredential: asked.sealedCredential, credentialNonce: asked.credentialNonce },
        asked.state,
        one.connectorId,
        asked.ownAlias,
      );
      const sent: SentEmail[] = await connector.listRecentSent!(host, SENT_EMAILS_SHOWN);
      return sent.map(({ addresses: _kept, ...email }): SentEmailEntry => ({
        sourceAccountId: one.id,
        connectorId: one.connectorId,
        mailbox: one.displayName,
        ...email,
      }));
    }),
  );
  const emails: SentEmailEntry[] = [];
  const failing: SentEmails['failing'] = [];
  read.forEach((result, at) => {
    const connection = connections[at]!;
    if (result.status === 'fulfilled') {
      emails.push(...result.value);
      return;
    }
    const error = result.reason;
    if (error instanceof SourceError) failing.push({ mailbox: connection.displayName, why: error.message });
    else {
      logged(connection.connectorId, 'error', 'sent mail could not be listed', error instanceof Error ? error.message : String(error));
      failing.push({ mailbox: connection.displayName, why: 'something went wrong' });
    }
  });
  emails.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  return { emails: emails.slice(0, SENT_EMAILS_SHOWN), failing };
}

/**
 * *Follow an email…* on an Item ("Mail follow-up: an existing Item can't follow an email", issue 2073): the newest ten
 * conversations of the Workspace's mailboxes, received or sent, newest first, each saying whether you wrote its newest message. As
 * the sent list is asked, one wait on each mailbox at once; a connector that lists sent mail only (Outlook) gives its sent
 * mail, each as yours. A mailbox that cannot be read is named with why, and the others are listed all the same.
 *
 * **One mailbox** where `mailbox` names a connection ("Mail follow-up: Follow an email… mixes every mailbox into one list of
 * ten", issue 2074): only that connection is asked, so a busy mailbox cannot crowd it out and a failing one is not named. A
 * connection that is not a mailbox of this Workspace is refused. The answer names every mailbox of the Workspace, asked or not.
 */
export async function listEmails(env: Env, account: Account, workspaceId: string, mailbox?: string): Promise<Emails> {
  const all = await connectionsListingSent(env, account, workspaceId);
  const connections = mailbox === undefined ? all : all.filter((one) => one.id === mailbox);
  if (mailbox !== undefined && connections.length === 0) throw new NotFoundInAccountError(`no mailbox ${mailbox} of this workspace lists mail`);
  const read = await Promise.allSettled(
    connections.map(async (one) => {
      const connector = getConnector(env, one.connectorId)!;
      const asked = await account.listingAsk(workspaceId, one.id);
      const host = onDemandHost(
        env,
        account,
        one.id,
        { sealedCredential: asked.sealedCredential, credentialNonce: asked.credentialNonce },
        asked.state,
        one.connectorId,
        asked.ownAlias,
      );
      const listed: RecentEmail[] = connector.listRecentEmails
        ? await connector.listRecentEmails(host, SENT_EMAILS_SHOWN)
        : (await connector.listRecentSent!(host, SENT_EMAILS_SHOWN)).map((email: SentEmail) => ({ ...email, byYou: true }));
      return listed.map((email): EmailEntry => {
        // Those of an address's shape, at most 50, as a conversation change keeps them (issue 2169); the pick hands them back.
        const { addresses: reported, ...rest } = email;
        const addresses = addressesToCarry(reported);
        return { sourceAccountId: one.id, connectorId: one.connectorId, mailbox: one.displayName, ...rest, ...(addresses.length > 0 ? { addresses } : {}) };
      });
    }),
  );
  const emails: EmailEntry[] = [];
  const failing: Emails['failing'] = [];
  read.forEach((result, at) => {
    const connection = connections[at]!;
    if (result.status === 'fulfilled') {
      emails.push(...result.value);
      return;
    }
    const error = result.reason;
    if (error instanceof SourceError) failing.push({ mailbox: connection.displayName, why: error.message });
    else {
      logged(connection.connectorId, 'error', 'mail could not be listed', error instanceof Error ? error.message : String(error));
      failing.push({ mailbox: connection.displayName, why: 'something went wrong' });
    }
  });
  emails.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  return {
    emails: emails.slice(0, SENT_EMAILS_SHOWN),
    failing,
    mailboxes: all.map((one) => ({ sourceAccountId: one.id, mailbox: one.displayName })),
  };
}

/**
 * Picks a sent email: the Item that follows its conversation, Waiting for
 * reply. Its id and the ids of the two changes are derived from the connection
 * and the conversation, so the same pick sent twice is one Item.
 */
export async function followSentEmail(
  env: Env,
  account: Account,
  accountName: string,
  workspaceId: string,
  ask: FollowSentAsked,
): Promise<{ itemId: string; made: boolean }> {
  const held = (await account.sourceAccounts(workspaceId)).find((one) => one.id === ask.sourceAccountId);
  if (!held || !startsConversations(getConnector(env, held.connectorId), held.follows ?? null, 'listRecentSent')) {
    throw new NotFoundInAccountError(`no connection ${ask.sourceAccountId} of this workspace lists sent mail`);
  }
  const named = JSON.stringify([accountName, ask.sourceAccountId, ask.conversationId]);
  return account.followSentEmail({
    workspaceId,
    sourceAccountId: ask.sourceAccountId,
    itemId: await derivedUuid(`sent-item:${named}`),
    captureId: await derivedUuid(`sent-captured:${named}`),
    followId: await derivedUuid(`sent-followed:${named}`),
    conversationId: ask.conversationId,
    subject: ask.subject,
    to: ask.to,
    sentAt: ask.sentAt,
    link: ask.link,
    excerpt: ask.excerpt,
    decided: ask.decided,
    panelIds: ask.panelIds ?? [],
  });
}
