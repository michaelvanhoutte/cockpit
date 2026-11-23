import type { QueryClient } from '@tanstack/react-query';
import { REPLY_DAYS } from '@cockpit/shared';
import { changes } from './api/changes';
import { snapshotQuery } from './api/queries';

/**
 * How many days after today *Stop waiting* makes an Item due, chosen in
 * Settings › Follow-ups ("Waiting for reply: ending a wait… leaves the wrong
 * due date", issue 1952): off the Workspace's held copy at the moment of the
 * click, with this tab's changes drawn over it so a number just chosen counts
 * before it is read back, and never read for, as the wait's own number is
 * (`WaitForReply.tsx`), so no row watches it. 1 where the tab holds no copy.
 */
export function replyDaysHeld(client: QueryClient | undefined, workspaceId: string): number {
  const held = client?.getQueryData(snapshotQuery(workspaceId).queryKey);
  return (held ? changes.drawnOver(held).replyDays : undefined) ?? REPLY_DAYS;
}
