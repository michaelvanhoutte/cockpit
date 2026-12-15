import { Suspense, lazy } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { uuidv7 } from '@cockpit/shared';
import type { EmailEntry } from '@cockpit/shared/sent-emails';
import { useSendCommand, whyNotDone } from '../api/queries';
import { stopAskingToFollowAnEmail, useFollowingFor, type FollowingFor } from '../followEmailAsk';
import { useUndo } from '../undo';

const FollowEmail = lazy(() => import('./FollowEmail').then((one) => ({ default: one.FollowEmail })));

/**
 * *Email ▸ Follow an email…* on an Item ("Mail follow-up: an existing Item can't
 * follow an email", issue 2073): the list in a window naming the Item. A pick is
 * an ordinary change through the tab's queue, drawn at once, which the window
 * does not wait for: the Item follows that conversation, **taking it from any other
 * Item that did**. Nothing is refused for that. Undo after a pick stops following
 * on this Item only; the Item the email came from does not get it back.
 */
export function FollowEmailWindow() {
  const following = useFollowingFor();
  return following ? <Window key={`${following.workspaceId}\u0000${following.itemId}`} following={following} /> : null;
}

function Window({ following }: { following: FollowingFor }) {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const { workspaceId, itemId, label } = following;

  const pick = (email: EmailEntry, movedFrom: string | null) => {
    const answer = send({
      name: 'follow_email',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        itemId,
        sourceAccountId: email.sourceAccountId,
        conversationId: email.conversationId,
        link: email.link,
        byYou: email.byYou,
        person: email.to,
        at: email.sentAt,
        excerpt: email.excerpt,
        // The others on the email, handed on for the Item's filing suggestion; nothing in the window shows them (issue 2169).
        ...(email.addresses && email.addresses.length > 0 ? { addresses: email.addresses } : {}),
      },
    });
    stopAskingToFollowAnEmail();
    offerToUndo({
      what: `“${label}” follows “${email.subject}”${movedFrom ? `, moved from “${movedFrom}”` : ''}`,
      unlessRefused: answer,
      // This Item only: the Item the email came from has its wait to build again, which cannot be done reliably.
      undo: () =>
        send(
          { name: 'stop_following', payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId } },
          answer,
        ),
    });
    // A refusal puts the row back as it was, and the bar says why.
    answer.catch((failure: unknown) => offerToUndo({ what: `“${label}” does not follow “${email.subject}”. ${whyNotDone(failure)}` }));
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && stopAskingToFollowAnEmail()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          data-sheet=""
          aria-describedby={undefined}
          className="fixed z-floating left-1/2 top-[calc(1rem_+_var(--edge-top))] flex max-h-[calc(100dvh-2rem)] w-[min(35rem,calc(100vw-2rem))] -translate-x-1/2 flex-col rounded-lg border border-shade/10 bg-surface p-5 shadow-lg md:top-1/2 md:-translate-y-1/2"
        >
          <p className="truncate text-sm text-ink-soft">{label}</p>
          <Dialog.Title className="sr-only">Follow an email</Dialog.Title>
          <Suspense
            fallback={
              <p role="status" className="mt-3 text-sm text-ink-soft">
                Reading your emails…
              </p>
            }
          >
            <FollowEmail workspaceId={workspaceId} exceptItem={itemId} onBack={stopAskingToFollowAnEmail} onPick={pick} />
          </Suspense>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
