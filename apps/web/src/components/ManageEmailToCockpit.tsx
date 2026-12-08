import { useQuery } from '@tanstack/react-query';
import { snapshotQuery } from '../api/queries';
import { EmailToCockpit } from './EmailToCockpit';

/**
 * The account's Email to Cockpit address held by a Workspace's copy, which every
 * Workspace's carries, and `null` where the environment receives no mail. Never
 * stale where the open Workspace's page holds the copy, or where it only decides
 * whether the section is listed, so opening Settings never re-reads the whole
 * snapshot (which also counts as a guest opening Dashboards); the section itself
 * reads it again where the page holds none and the copy is out of date.
 */
export function useEmailToCockpitHeld(workspaceId: string | undefined, neverStale: boolean) {
  const { data } = useQuery({
    ...snapshotQuery(workspaceId ?? ''),
    enabled: workspaceId !== undefined,
    ...(neverStale ? { staleTime: Infinity } : {}),
    select: (snapshot) => snapshot.emailToCockpit ?? null,
  });
  return data ?? null;
}

/**
 * Settings › Email to Cockpit: the account's address for mail ("Settings ›
 * Connections: opened to connect mail, it leads with Email to Cockpit…", issue 2231), drawn by
 * `EmailToCockpit` under a line saying what it is. Listed by
 * `SettingsWindow` only where the environment receives mail.
 */
export default function ManageEmailToCockpit({
  workspaceId,
  pageHoldsIt,
  guest,
}: {
  workspaceId: string | undefined;
  /** The open Workspace's page reads that Workspace itself, so the section never re-reads a copy the page holds. */
  pageHoldsIt: boolean;
  guest: boolean;
}) {
  const held = useEmailToCockpitHeld(workspaceId, pageHoldsIt);
  return (
    <section>
      <h3 className="text-base font-semibold">Email to Cockpit</h3>
      <p className="mt-1 text-sm text-ink-soft">An address of your own: mail it to add a note, or Cc it to wait for a reply.</p>
      {held && <EmailToCockpit held={held} guest={guest} />}
    </section>
  );
}
