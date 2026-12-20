import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GUEST_USER_ID } from '@cockpit/shared';
import { meQuery } from './api/queries';
import { useRoomForTheInbox } from './roomForTheInbox';

/**
 * How the Inbox reaches one connection's history in Settings › Connections
 * ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue
 * 1835): named by the Workspace it belongs to and its id. Without the id it opens Connections plain, as the empty
 * Inbox's offer to connect mail does ("Getting started: someone who said Not now to connecting mail is never offered it
 * again…", issue 2205). Absent outside the
 * shell, and the name is then drawn as plain text.
 */
export type OpenConnectionHistory = (workspaceId: string, sourceAccountId?: string) => void;

export const ConnectionHistoryOpener = createContext<OpenConnectionHistory | null>(null);

export function useOpenConnectionHistory(): OpenConnectionHistory | null {
  return useContext(ConnectionHistoryOpener);
}

/** The way to Settings › Connections, absent for the guest, who connects nothing, and outside the shell. */
export function useConnect(): ((workspaceId: string) => void) | null {
  const { data: me } = useQuery(meQuery);
  const open = useOpenConnectionHistory();
  return me?.user.id === GUEST_USER_ID ? null : open;
}

/**
 * How the Panel the Workspace's digest files its stories on reaches Settings › Reading digest ("Reading digest: a story does not show
 * its article or newsletters and teaches nothing…", issue 2447): that Panel's id and the way in, which the shell provides. Absent
 * outside the shell, for the guest, who has no digest, and where the Workspace has none.
 */
export interface ReadingDigestLink {
  panelId: string;
  open: () => void;
}

export const ReadingDigestOpener = createContext<ReadingDigestLink | null>(null);

/** The way to Settings › Reading digest for one Panel: only the digest's own Panel has one, and not on a phone, which has no such page. */
export function useOpenReadingDigest(panelId: string): (() => void) | null {
  const link = useContext(ReadingDigestOpener);
  const atADesk = useRoomForTheInbox();
  return link !== null && link.panelId === panelId && atADesk ? link.open : null;
}
