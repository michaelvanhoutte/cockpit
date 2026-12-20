import { SourceError } from '@cockpit/connector-sdk';
import type { Env } from '../env.js';
import type { Account } from '../accounts/index.js';
import type { ConnectorFacts } from '../accounts/digest.js';
import { derivedUuid } from '../domain/derived-uuid.js';
import { logged, onDemandHost } from './drafts.js';
import { connectors, getConnector } from './registry.js';

/**
 * The reading digest's look through a mailbox, in the Worker ("Reading digest: there is nowhere to say what to read…", issue
 * 2445): a job opens the connection's credential, has its connector list the emails of a period that carry an unsubscribe
 * header, a page at a time, and hands what it found to the store. Nothing is changed at any source.
 *
 * **Nothing here names a connector.** Which ones read newsletters, and what each is called, is read off the manifests.
 * **Nothing here logs a name or a subject**: a server log says which connection, and how many.
 */

/** What each registered connector is called and whether it reads newsletters, for the store, which is blind to connectors. */
export function digestConnectorFacts(env: Env): ConnectorFacts {
  return Object.fromEntries(
    connectors(env).map(({ manifest }) => [manifest.id, { name: manifest.displayName, reads: manifest.readsNewsletters === true }]),
  );
}

/** Whether the reading digest is offered: only where its switch is set (`DIGEST_STAND_IN`). The guest is refused at the route. */
export function digestIsOffered(env: Env): boolean {
  return env.DIGEST_STAND_IN === 'true';
}

/** One step of a look: the job's own words. */
export interface LookStepJob {
  accountName: string;
  workspaceId: string;
  sourceAccountId: string;
  lookId: string;
  page: string | null;
}

/**
 * Asks one page of one mailbox and stores what it found. Returns the job for the next page, or null where the look is over, was
 * replaced, or failed. A failure the source worded for a person ends the look with those words and is not tried again; any other
 * is thrown, for the queue to try again, and on the last try ends the look the same way.
 */
export async function lookStep(env: Env, account: Account, job: LookStepJob, delivery: { lastAttempt: boolean }): Promise<LookStepJob | null> {
  const asked = await account.digestLookAsk(job.workspaceId, job.sourceAccountId, job.lookId, job.page);
  // Replaced by a newer look, ended, or its connection is gone: nothing more is written.
  if (asked === null) return null;
  const connector = getConnector(env, asked.connectorId);
  if (!connector?.manifest.readsNewsletters || !connector.listNewsletterEmails) {
    await account.recordDigestLookFailure(job.workspaceId, job.sourceAccountId, job.lookId, 'This connection cannot be looked through for newsletters');
    return null;
  }
  const host = onDemandHost(
    env,
    account,
    job.sourceAccountId,
    { sealedCredential: asked.sealedCredential, credentialNonce: asked.credentialNonce },
    asked.state,
    asked.connectorId,
    asked.ownAlias,
  );
  let page;
  try {
    page = await connector.listNewsletterEmails(host, { after: asked.from, before: asked.until, page: job.page });
  } catch (error) {
    if (error instanceof SourceError) {
      await account.recordDigestLookFailure(job.workspaceId, job.sourceAccountId, job.lookId, error.message);
      return null;
    }
    logged(asked.connectorId, 'error', 'newsletters could not be looked through', error instanceof Error ? error.message : String(error));
    if (!delivery.lastAttempt) throw error;
    await account.recordDigestLookFailure(job.workspaceId, job.sourceAccountId, job.lookId, 'Something went wrong while looking. It is tried again later.');
    return null;
  }
  const emails = await Promise.all(
    page.emails.map(async (email) => {
      const address = email.address.trim().toLowerCase();
      const base = `${job.workspaceId}\0${asked.connectorId}\0${asked.externalAccountKey}`;
      return {
        sourceId: await derivedUuid(`digest-source\0${base}\0${address}\0${email.name}`),
        editionId: await derivedUuid(`digest-edition\0${base}\0${email.id}`),
        ref: email.id,
        address,
        name: email.name,
        subject: email.subject,
        at: email.at,
        link: email.link,
      };
    }),
  );
  const { next } = await account.recordDigestLookStep(job.workspaceId, job.sourceAccountId, job.lookId, job.page, {
    looked: page.looked,
    next: page.next,
    emails,
  });
  logged(asked.connectorId, 'info', 'a step of a look for newsletters', { sourceAccountId: job.sourceAccountId, looked: page.looked, found: emails.length });
  return next === null ? null : { ...job, page: next };
}
