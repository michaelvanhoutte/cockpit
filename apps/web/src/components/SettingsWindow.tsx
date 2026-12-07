import { lazy, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useWorkspaces } from '../api/useWorkspaces';
import type { ConnectOutcome, RefusedBecause } from '../connections';
import { useEmailToCockpitHeld } from './ManageEmailToCockpit';
import { SettingsModal } from './SettingsModal';

// One chunk each, fetched when its section is first shown: only the modal is
// fetched on opening, and a section still arriving never takes it down.
const ManageConnections = lazy(() => import('./ManageConnections'));
const ManageEmailToCockpit = lazy(() => import('./ManageEmailToCockpit'));
const ManageConnectedApps = lazy(() => import('./ManageConnectedApps'));
const ManageAppearance = lazy(() => import('./ManageAppearance'));
const ManageFollowUps = lazy(() => import('./ManageFollowUps'));

/** The sections of Settings. */
export type SettingsKey = 'connections' | 'email' | 'mcp' | 'followups' | 'appearance';

/** How a trip out to Microsoft or Google ended, and the workspace it was made from. */
export interface ConnectOutcomeFor {
  workspaceId: string;
  outcome: ConnectOutcome;
  /** Which connector refused the grant and why, where its own account step did. */
  because?: RefusedBecause;
}

/**
 * Settings: the account's connections, its Email to Cockpit address and the connected apps, each the content of the window it used to have
 * ("Open Settings from the profile menu, with connections, agent settings and
 * MCP as its sections", issue 693). *Agent settings* went with the routines
 * ("Retire the agents' dock and routines, keeping what each agent knew", issue
 * 1165), leaving the connected apps as the only setup Claude needs - named for
 * what they are rather than the protocol once an app could be allowed only to
 * read your Panels (issue 1445).
 */
export default function SettingsWindow({
  on,
  startsIn,
  outcome,
  guest,
  connection,
  onConnectionShown,
  onAPhone,
  onClose,
  returnFocusTo,
}: {
  /** The section it opens on. */
  on: SettingsKey;
  /** The open workspace, which the picker of Connections starts on. */
  startsIn: string | undefined;
  /** How the last connect attempt went, where Settings has been reopened by one. */
  outcome?: ConnectOutcomeFor | undefined;
  /** The shared guest, who is offered no connection to make (issue 772). */
  guest?: boolean | undefined;
  /** The connection whose history Connections opens on, with the Workspace it belongs to ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835). */
  connection?: { workspaceId: string; sourceAccountId: string } | undefined;
  /** Told once that connection's history is drawn, which uses the request up. */
  onConnectionShown?: (() => void) | undefined;
  /** On a phone, which holds Appearance, Connections and Email to Cockpit (a phone can be the only device someone has): the rest of Settings is for a desk. */
  onAPhone?: boolean | undefined;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  const appearance = { key: 'appearance', label: 'Appearance', content: <ManageAppearance /> };
  const connections = {
    key: 'connections',
    label: 'Connections',
    content: <ConnectionsOf startsIn={startsIn} outcome={outcome} guest={guest} connection={connection} onConnectionShown={onConnectionShown} onClose={onClose} />,
  };
  // Email to Cockpit is listed only where the environment receives mail, which
  // the open Workspace's held copy says (the first Workspace's where none is
  // open, as for Follow-ups).
  const { data: workspaces } = useWorkspaces();
  const mailWorkspace = startsIn ?? workspaces?.workspaces[0]?.id;
  const receivesMail = useEmailToCockpitHeld(mailWorkspace, startsIn !== undefined) !== null;
  const email = {
    key: 'email',
    label: 'Email to Cockpit',
    content: <ManageEmailToCockpit workspaceId={mailWorkspace} pageHoldsIt={startsIn !== undefined} guest={guest === true} />,
  };
  const withMail = receivesMail ? [email] : [];
  return (
    <SettingsModal
      title="Settings"
      initial={on}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      sections={onAPhone ? [appearance, connections, ...withMail] : [
        appearance,
        connections,
        ...withMail,
        { key: 'mcp', label: 'Connected apps', content: <ManageConnectedApps open onClose={onClose} /> },
        { key: 'followups', label: 'Follow-ups', content: <FollowUpsOf startsIn={startsIn} /> },
      ]}
    />
  );
}

/**
 * Follow-ups, read off the open Workspace's copy, or the first Workspace's
 * where Settings is opened with none open (the capture page): the number is
 * the account's, and every Workspace's copy carries it.
 */
function FollowUpsOf({ startsIn }: { startsIn: string | undefined }) {
  const { data } = useWorkspaces();
  return <ManageFollowUps workspaceId={startsIn ?? data?.workspaces[0]?.id} pageHoldsIt={startsIn !== undefined} />;
}

/**
 * The connections, for one workspace at a time: a connection belongs to the
 * workspace that made it, so the section asks which,
 * starting on the one that is open. The picker is there even for an account with one workspace, so
 * it always says whose connections these are.
 */
function ConnectionsOf({
  startsIn,
  outcome,
  guest,
  connection,
  onConnectionShown,
  onClose,
}: {
  guest?: boolean | undefined;
  startsIn: string | undefined;
  outcome?: ConnectOutcomeFor | undefined;
  connection?: { workspaceId: string; sourceAccountId: string } | undefined;
  onConnectionShown?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { data } = useWorkspaces();
  const workspaces = data?.workspaces ?? [];
  const [picked, setPicked] = useState(outcome?.workspaceId ?? connection?.workspaceId ?? startsIn);
  const chosen = workspaces.find((ws) => ws.id === picked) ?? workspaces[0];
  if (!chosen) return null;
  return (
    <ManageConnections
      // Remounted per workspace, so one's half-answered question is not still
      // open over the next.
      key={chosen.id}
      guest={guest}
      historyOfId={connection?.workspaceId === chosen.id ? connection.sourceAccountId : undefined}
      onHistoryShown={onConnectionShown}
      workspaceId={chosen.id}
      workspaceName={chosen.name}
      outcome={outcome?.workspaceId === chosen.id ? outcome.outcome : undefined}
      because={outcome?.workspaceId === chosen.id ? outcome.because : undefined}
      open
      onClose={onClose}
      picker={
        <select
          aria-label="Workspace"
          value={chosen.id}
          onChange={(event) => setPicked(event.target.value)}
          className="rounded-md border border-shade/20 bg-field px-2 py-0.5 text-sm font-semibold text-ink-strong"
        >
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </select>
      }
    />
  );
}
