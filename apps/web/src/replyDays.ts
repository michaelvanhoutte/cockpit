import type { QueryClient } from '@tanstack/react-query';
import { REPLY_DAYS } from '@cockpit/shared';
import { snapshotQuery } from './api/queries';

/**
 * How many days after today *Stop waiting* makes an Item due, chosen in
 * Settings › Follow-ups ("Waiting for reply: ending a wait… leaves the wrong
 * due date", issue 1952): off the Workspace's held copy at the moment of the
 * click and never read for, as the wait's own number is (`WaitForReply.tsx`),
 * so no row watches it. 1 where the tab holds no copy.
 */
export function replyDaysHeld(client: QueryClient | undefined, workspaceId: string): number {
  return client?.getQueryData(snapshotQuery(workspaceId).queryKey)?.replyDays ?? REPLY_DAYS;
}
