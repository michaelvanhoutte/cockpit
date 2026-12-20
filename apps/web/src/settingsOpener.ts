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
 * How a Panel's header reaches Settings › Reading digest for the Workspace it is in ("Reading digest: a story does not show its
 * article or newsletters and teaches nothing…", issue 2447). Absent outside the shell, and on a phone, which has no such page.
 */
export const ReadingDigestOpener = createContext<(() => void) | null>(null);

/** The way to Settings › Reading digest, absent for the guest, who has no digest, on a phone and outside the shell. */
export function useOpenReadingDigest(): (() => void) | null {
  const { data: me } = useQuery(meQuery);
  const open = useContext(ReadingDigestOpener);
  const atADesk = useRoomForTheInbox();
  return me?.user.id === GUEST_USER_ID || !atADesk ? null : open;
}
