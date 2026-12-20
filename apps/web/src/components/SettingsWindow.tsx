import { lazy, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { digestOfferedQuery } from '../api/digest';
import { useWorkspaces } from '../api/useWorkspaces';
import type { ConnectOutcome, RefusedBecause } from '../connections';
import { kindOfDevice, type DeviceReading } from '../phoneDevice';
import { SettingsModal } from './SettingsModal';

// One chunk each, fetched when its section is first shown: only the modal is
// fetched on opening, and a section still arriving never takes it down.
const ManageConnections = lazy(() => import('./ManageConnections'));
const ManageConnectedApps = lazy(() => import('./ManageConnectedApps'));
const ManageAppearance = lazy(() => import('./ManageAppearance'));
const ManageFollowUps = lazy(() => import('./ManageFollowUps'));
const ManageReadingDigest = lazy(() => import('./ManageReadingDigest'));
const ManageAndroidWidget = lazy(() => import('./ManageAndroidWidget'));

/** The sections of Settings. */
export type SettingsKey = 'connections' | 'mcp' | 'followups' | 'digest' | 'appearance' | 'widget';

/** How a trip out to Microsoft or Google ended, and the workspace it was made from. */
export interface ConnectOutcomeFor {
  workspaceId: string;
  outcome: ConnectOutcome;
  /** Which connector refused the grant and why, where its own account step did. */
  because?: RefusedBecause;
}

/**
 * Settings: the account's connections and the connected apps, each the content of the window it used to have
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
  device,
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
  /** On a phone, which holds Appearance and Connections (a phone can be the only device someone has): the rest of Settings is for a desk, except the Android widget, which the device decides. */
  onAPhone?: boolean | undefined;
  /** What the browser says of the device, which decides who is offered the Android widget; this device's own where absent. */
  device?: DeviceReading | undefined;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  const kind = kindOfDevice(device);
  // Offered only where the server says so (the stand-in switch is set), never to the guest, whom it refuses.
  const { data: digestOffered } = useQuery({ ...digestOfferedQuery, enabled: !guest && !onAPhone });
  const appearance = { key: 'appearance', label: 'Appearance', content: <ManageAppearance /> };
  const connections = {
    key: 'connections',
    label: 'Connections',
    content: <ConnectionsOf startsIn={startsIn} outcome={outcome} guest={guest} connection={connection} onConnectionShown={onConnectionShown} onClose={onClose} />,
  };
  return (
    <SettingsModal
      title="Settings"
      initial={on}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      sections={[
        appearance,
        connections,
        ...(onAPhone || !digestOffered ? [] : [{ key: 'digest', label: 'Reading digest', content: <DigestOf startsIn={startsIn} /> }]),
        ...(onAPhone
          ? []
          : [
              { key: 'mcp', label: 'MCP connections', content: <ManageConnectedApps open onClose={onClose} /> },
              { key: 'followups', label: 'Follow-ups', content: <FollowUpsOf startsIn={startsIn} /> },
            ]),
        // Last, for the device that can install it or be told where to: an iPhone has no such widget.
        ...(kind === 'other-phone' ? [] : [{ key: 'widget', label: 'Android widget', content: <ManageAndroidWidget on={kind} /> }]),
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

/** The Reading digest, for one Workspace at a time, starting on the open one. */
function DigestOf({ startsIn }: { startsIn: string | undefined }) {
  const { data } = useWorkspaces();
  const workspaces = data?.workspaces ?? [];
  const [picked, setPicked] = useState(startsIn);
  const chosen = workspaces.find((ws) => ws.id === picked) ?? workspaces[0];
  if (!chosen) return null;
  return (
    <ManageReadingDigest
      workspaceId={chosen.id}
      picker={
        <select
          aria-label="Reading digest for"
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
