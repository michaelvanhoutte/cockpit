import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CONNECT_MAIL_GUIDE, CORE_GUIDE, GUEST_USER_ID } from '@cockpit/shared';
import { meQuery } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { useOpenConnectionHistory } from '../settingsOpener';
import { useHint } from '../tour/useHint';

/**
 * Someone who said *Not now* to connecting mail in the tour, or skipped it, is offered it once more where the Inbox says
 * it has nothing ("Getting started: someone who said Not now to connecting mail is never offered it again…", issue 2205):
 * one line and *Connect mail*, which opens Settings › Connections, closed by *Not now*. Either settles the `connect-mail`
 * guide at once. The Inbox draws it under *Nothing to deal with*; it is shown only at a desk (a phone connects mail in its tour), where the
 * held Workspace read lists no connection, the core guide is settled and not `existing` (`hintIsDue`), there is no
 * `connect-mail` row, and not to the guest, who connects nothing.
 */
export default function ConnectMailOffer({ workspaceId }: { workspaceId: string }) {
  const { data: me } = useQuery(meQuery);
  const { data } = useSnapshot(workspaceId);
  const hint = useHint(CONNECT_MAIL_GUIDE, workspaceId);
  const openConnections = useOpenConnectionHistory();
  const [open, setOpen] = useState(true);
  const atADesk = useRoomForTheInbox();
  // Nothing to pull or draft in: a copy that does not say lists none either way, so it is not read as nothing connected.
  const nothingConnected = data?.checkable?.length === 0 && data.mailboxes?.length === 0;
  // Offered once the tour is settled, so one still running is not talked over: skipped or finished, with *Not now* or without.
  const tourSettled = data?.guides?.some((guide) => guide.name === CORE_GUIDE) === true;
  if (!hint.shown || !atADesk || !nothingConnected || !tourSettled || !open || !openConnections || me?.user.id === GUEST_USER_ID) return null;
  return (
    <span role="note" aria-label="Connect mail" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-soft">
      <span>Mail you connect lands here.</span>
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          hint.settle();
          openConnections(workspaceId);
        }}
        className="rounded-md bg-accent px-3 py-1.5 font-medium text-on-accent hover:bg-accent-hover"
      >
        Connect mail
      </button>
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          hint.settle();
        }}
        className="rounded-md px-2 py-1.5 text-ink-soft hover:text-ink"
      >
        Not now
      </button>
    </span>
  );
}
