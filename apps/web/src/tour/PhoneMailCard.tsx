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
  refused,
  onConnecting,
  onCarryOn,
}: {
  workspaceId: string;
  /** The shared guest connects nothing: the server refuses it, so Settings says to sign in instead. */
  guest: boolean;
  /** The trip out came back without connecting. */
  notConnected: boolean;
  /** Which connector refused it and its code for why, where it gave one: said in the connector's own sentence, as Settings says it. */
  refused: { connectorId: string; code: string } | null;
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
  // A list that was never read: nothing can be connected from here now, and Not now is the way on. A later read that fails
  // over a list already held changes nothing.
  const unread = (registry.isError && !registry.data) || (accounts.isError && !accounts.data);
  // Only the connectors this environment has: one it lacks would have a button that goes nowhere.
  const offered = MAIL.filter((id) => !heldIds.has(id) && (!registry.data || registry.data.connectors.some((one) => one.id === id)));
  // The code comes from the address, so only a sentence the connector itself lists under it is said.
  const refusals = refused ? (registry.data?.connectors.find((one) => one.id === refused.connectorId)?.refusals ?? {}) : {};
  const whyRefused = refused && Object.hasOwn(refusals, refused.code) ? refusals[refused.code] : undefined;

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
          {whyRefused ?? 'That did not connect. Nothing was stored. Try again, or skip it for now.'}
        </p>
      )}
      {names.length > 0 && (
        <p role="status" className="mb-3 text-sm text-ink-soft">
          {names.join(' and ')} {names.length === 1 ? 'is' : 'are'} already connected.
        </p>
      )}
      {unread && (
        <p role="alert" className="mb-3 text-sm text-over-ink">
          Mail cannot be connected right now. Skip it for now and connect it later from Settings.
        </p>
      )}
      {!unread &&
        offered.map((id) => (
          <button
            key={id}
            type="button"
            // Until the connections are read too: one already connected is said, not offered again.
            disabled={!registry.data || !accounts.data}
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
