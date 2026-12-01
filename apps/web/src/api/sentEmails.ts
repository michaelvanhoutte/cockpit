import {
  emailsSchema,
  sentEmailsAvailableSchema,
  type Emails,
} from '@cockpit/shared/sent-emails';
import { api, refusal } from './client';

/**
 * The requests behind *Follow an email…* ("Mail follow-up: an existing Item can't follow an email", issue 2073), also Capture's
 * (issue 2075), apart from `client.ts` so they are fetched with the list's own chunk (`components/FollowEmail.tsx`) rather than in the
 * initial bundle.
 */

/** Whether the Workspace has a mailbox to list sent mail from, which is whether Capture offers the entry. Asks no source. */
export async function sentEmailsAvailable(workspaceId: string): Promise<boolean> {
  const res = await api.v1.workspaces[':workspaceId']['sent-emails'].available.$get({ param: { workspaceId } });
  if (!res.ok) throw refusal('reading your mailboxes', res.status);
  return sentEmailsAvailableSchema.parse(await res.json()).available;
}

/**
 * The newest conversations of the Workspace's mailboxes, received or sent, and the mailboxes that could not be read: what
 * *Follow an email…* on an Item lists ("Mail follow-up: an existing Item can't follow an email", issue 2073).
 *
 * With `mailbox` (a connection's id) only that mailbox is asked, and its newest ten listed ("Mail follow-up: Follow an email…
 * mixes every mailbox into one list of ten", issue 2074).
 */
export async function fetchEmails(workspaceId: string, mailbox?: string): Promise<Emails> {
  const res = await api.v1.workspaces[':workspaceId'].emails.$get({ param: { workspaceId }, query: mailbox ? { mailbox } : {} });
  if (!res.ok) throw refusal('reading your emails', res.status);
  return emailsSchema.parse(await res.json());
}
