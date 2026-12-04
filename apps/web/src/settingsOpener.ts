import { createContext, useContext } from 'react';

/**
 * How the Inbox reaches one connection's history in Settings › Connections
 * ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue
 * 1835): named by the Workspace it belongs to and its id. Absent outside the
 * shell, and the name is then drawn as plain text.
 */
export type OpenConnectionHistory = (workspaceId: string, sourceAccountId: string) => void;

export const ConnectionHistoryOpener = createContext<OpenConnectionHistory | null>(null);

export function useOpenConnectionHistory(): OpenConnectionHistory | null {
  return useContext(ConnectionHistoryOpener);
}
