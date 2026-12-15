import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isFollowedThroughItsSource, itemLabel } from '@cockpit/shared';
import type { EmailEntry, Emails } from '@cockpit/shared/sent-emails';
import { fetchEmails } from '../api/sentEmails';
import { useSnapshot } from '../api/useSnapshot';
import { agoLabel } from '../conversationLine';

/**
 * The list *Follow an email…* shows ("Mail follow-up: an existing Item can't
 * follow an email", issue 2073): the newest ten conversations of the Workspace's
 * mailboxes, received and sent, newest first, read from the sources when this
 * opens. It only picks; the window around it (`FollowEmailWindow`) makes the Item
 * follow the pick.
 *
 * **Nothing is refused for what another Item holds**: a conversation another open
 * Item follows is marked "Followed by “T”: picking it moves it here", read from the
 * copy the tab holds, and picking it moves it. The one exception is an Item the
 * source's own mark keeps following (a starred Gmail thread): the next check would
 * follow it there again, so it says so and is not offered.
 *
 * **A mailbox choice** sits at the top where the Workspace has more than one mailbox ("Mail follow-up: Follow an email… mixes every
 * mailbox into one list of ten", issue 2074): *All*, each time it opens, or one mailbox, which is then the only one asked.
 *
 * **Capture's *Follow an email…* is this list too** (issue 2075), taking the place of the note while it is open.
 *
 * **A chunk of its own**, fetched when the window is first opened.
 */
export function FollowEmail({
  workspaceId,
  exceptItem,
  onBack,
  onPick,
}: {
  workspaceId: string;
  /** The Item the window is open for, which is not marked as following its own email; none in Capture, where the Item is not made yet (issue 2075). */
  exceptItem?: string;
  onBack: () => void;
  onPick: (email: EmailEntry, movedFrom: string | null) => void;
}) {
  // All each time it opens: the choice is this window's own state, never kept.
  const [mailbox, setMailbox] = useState<string | null>(null);
  // Read afresh every time it opens or the choice changes: an email is news the moment it arrives.
  const emails = useQuery({
    queryKey: ['emails', workspaceId, mailbox],
    queryFn: () => fetchEmails(workspaceId, mailbox ?? undefined),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  // The choice stays drawn while a narrowed read is waited on, so it is kept from the answer that last named the mailboxes.
  const [mailboxes, setMailboxes] = useState<Emails['mailboxes']>([]);
  useEffect(() => {
    if (emails.data) setMailboxes(emails.data.mailboxes);
  }, [emails.data]);
  const snapshot = useSnapshot(workspaceId, { enabled: false }).data;

  /** The open Item, other than this one, that follows the email, and whether the source's own mark keeps it following. */
  const heldBy = (email: EmailEntry): { title: string; byItsMark: boolean } | null => {
    for (const row of snapshot?.conversations ?? []) {
      if (row.source !== email.connectorId || row.conversationId !== email.conversationId || row.itemId === exceptItem) continue;
      // A finished Item's row does not count; an open Item that follows it too is found past it.
      const item = snapshot?.items.find((one) => one.id === row.itemId && one.completedAt === null && one.deletedAt === null);
      if (item) return { title: itemLabel(item), byItsMark: isFollowedThroughItsSource(item, row) };
    }
    return null;
  };

  const now = Date.now();
  return (
    <section aria-label="Follow an email" data-follow-email="" className="mt-3 flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* In the window on a phone this is the top bar's left (styles.css, `data-sheet-actions`); elsewhere it adds no box. */}
        <div data-sheet-actions="" className="contents">
          <button
            type="button"
            onClick={onBack}
            className="min-h-9 shrink-0 rounded-md border border-shade/10 bg-field px-3 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint hover:text-ink sm:min-h-0 sm:px-2.5 sm:py-1 sm:text-[13px]"
          >
            Cancel
          </button>
        </div>
        <h2 className="text-sm font-semibold text-ink">Follow an email</h2>
        {(mailboxes.length > 1 || mailbox !== null) && (
          <select
            aria-label="Mailbox"
            value={mailbox ?? ''}
            onChange={(event) => setMailbox(event.target.value === '' ? null : event.target.value)}
            className="ml-auto min-h-9 max-w-full truncate rounded-md border border-shade/10 bg-surface px-2 py-1 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40 sm:min-h-0"
          >
            <option value="">All</option>
            {mailboxes.map((one) => (
              <option key={one.sourceAccountId} value={one.sourceAccountId}>
                {one.mailbox}
              </option>
            ))}
          </select>
        )}
      </div>

      {emails.isPending && (
        <p role="status" className="text-sm text-ink-soft">
          Reading your emails…
        </p>
      )}
      {emails.isError && (
        <p role="alert" className="text-sm text-over-ink">
          Your emails could not be read. Try again in a moment.
        </p>
      )}
      {emails.data?.failing.map((one) => (
        <p key={`${one.mailbox}-${one.why}`} role="alert" className="text-sm text-over-ink">
          {one.mailbox} could not be read: {one.why}
        </p>
      ))}
      {emails.data && emails.data.emails.length === 0 && emails.data.failing.length === 0 && (
        <p className="text-sm text-ink-soft">{mailbox === null ? 'No emails in the connected mailboxes yet.' : 'No emails in this mailbox yet.'}</p>
      )}

      {emails.data && emails.data.emails.length > 0 && (
        <ul className="flex flex-col divide-y divide-shade/8 overflow-y-auto rounded-md border border-shade/10 bg-field">
          {emails.data.emails.map((email) => {
            const held = heldBy(email);
            return (
              <li key={keyOf(email)}>
                <button
                  type="button"
                  data-email=""
                  disabled={held?.byItsMark === true}
                  onClick={() => onPick(email, held?.title ?? null)}
                  className="flex min-h-14 w-full flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-accent-tint disabled:opacity-60 disabled:hover:bg-transparent sm:px-4"
                >
                  <span className="w-full truncate text-[15px] font-medium text-ink">{email.subject}</span>
                  <span className="w-full truncate text-sm text-ink-faint">
                    {email.byYou ? `You wrote to ${email.to ?? 'nobody named'}` : `${email.to ?? 'Someone'} wrote`} · {agoLabel(email.sentAt, now)} · {email.mailbox}
                  </span>
                  {held && (
                    <span className="w-full truncate text-xs text-ink-soft">
                      {held.byItsMark
                        ? `Followed by “${held.title}” through its mark at the source: remove the mark there to follow it here`
                        : `Followed by “${held.title}”: picking it moves it here`}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const keyOf = (email: EmailEntry) => `${email.sourceAccountId}\u0000${email.conversationId}`;
