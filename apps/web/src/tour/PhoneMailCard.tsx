import { useQuery } from '@tanstack/react-query';
import { useSourceAccounts } from '../api/sourceAccounts';
import { connectPath, fetchRegisteredConnectors, firstConnectAnswer, leaveFor } from '../connectTrip';
import { MAIL_FOLLOWS, mailboxName } from './whatThePhoneTourAsks';
import { startTourTrip } from './theStart';

/**
 * The mail step's form on a phone ("Getting started on a phone", issue 2193): connect Gmail, connect Outlook, or
 * Not now, and nothing else, so the first run never sends the person into Settings. Each Connect starts the trip
 * Settings' Connections starts (`connectTrip.ts`) with the one answer the card's own words give: Gmail follows
 * the star, Outlook the flag. The trip comes back to the first run, not to Settings (`takeTourTrip`, `Layout.tsx`).
 * A connection the account already has is said, and Next carries on with it.
 */
const MAIL = Object.keys(MAIL_FOLLOWS);

const button = 'w-full rounded-xl py-3 font-semibold shadow-md';

export function PhoneMailCard({
  workspaceId,
  guest,
  notConnected,
  onConnecting,
  onCarryOn,
}: {
  workspaceId: string;
  /** The shared guest connects nothing: the server refuses it, so Settings says to sign in instead. */
  guest: boolean;
  /** The trip out came back without connecting. */
  notConnected: boolean;
  /** Told as a trip starts, so a failure said before is not said again over a new try. */
  onConnecting: () => void;
  /** Moves on: with the connection the account already had where it had one (and what it follows), else with none. */
  onCarryOn: (connectorId: string | null, follows: string | null) => void;
}) {
  const registry = useQuery({ queryKey: ['registeredConnectors'], queryFn: fetchRegisteredConnectors, enabled: !guest });
  const accounts = useSourceAccounts(workspaceId, !guest, registry.data?.connectors);
  const held = (accounts.data?.sourceAccounts ?? []).filter((account) => MAIL.includes(account.connectorId));
  const heldIds = new Set(held.map((account) => account.connectorId));
  const names = [...heldIds].map(mailboxName);

  const connect = (connectorId: string) => {
    const connector = registry.data?.connectors.find((one) => one.id === connectorId);
    const choice = MAIL_FOLLOWS[connectorId];
    if (!connector || !choice) return;
    onConnecting();
    // Kept before leaving, so the way back is told from a connect Settings starts.
    startTourTrip(sessionStorage, { connectorId, choice, at: Date.now() });
    leaveFor(connectPath(workspaceId, connectorId, firstConnectAnswer(connector, choice)));
  };

  if (guest)
    return (
      <>
        <p className="mb-3 text-sm text-ink-soft">Sign in with Google to connect your own.</p>
        <button type="button" className={`${button} bg-accent text-white`} onClick={() => onCarryOn(null, null)}>
          Not now
        </button>
      </>
    );

  return (
    <>
      {notConnected && (
        <p role="alert" className="mb-3 text-sm text-over-ink">
          That did not connect. Nothing was stored. Try again, or skip it for now.
        </p>
      )}
      {names.length > 0 && (
        <p role="status" className="mb-3 text-sm text-ink-soft">
          {names.join(' and ')} {names.length === 1 ? 'is' : 'are'} already connected.
        </p>
      )}
      {MAIL.filter((id) => !heldIds.has(id)).map((id) => (
        <button
          key={id}
          type="button"
          disabled={!registry.data}
          className={`${button} mb-2 bg-accent text-white disabled:opacity-50`}
          onClick={() => connect(id)}
        >
          Connect {mailboxName(id)}
        </button>
      ))}
      {held.length > 0 ? (
        <button type="button" className={`${button} mb-0 bg-accent text-white`} onClick={() => onCarryOn(held[0]!.connectorId, held[0]!.follows ?? null)}>
          Next →
        </button>
      ) : (
        <button type="button" className="w-full py-2 text-sm text-ink-soft" onClick={() => onCarryOn(null, null)}>
          Not now
        </button>
      )}
    </>
  );
}
