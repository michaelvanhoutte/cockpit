import { useQueryClient } from '@tanstack/react-query';
import { conversationOf, isDraftStarting, isLinkedInConversation, isFollowedThroughItsSource, itemLabel, uuidv7, type Conversation, type Item, type Mailbox } from '@cockpit/shared';
import { useSendCommand, whyNotDone } from '../api/queries';
import { FOLLOW_AN_EMAIL, askToFollowAnEmail } from '../followEmailAsk';
import { emailEntryFor, emailFromItem, lastMailboxIn, useDraftStarting, writeEntryFor } from '../emailDraft';
import type { PhoneLinks, SourceNames } from '../itemSource';
import { useUndo } from '../undo';
import { EmailButton } from './EmailButton';

/**
 * *Write…* or *Reply…*, *Follow an email…* and *Stop following*, on the Item's form, among the fields' own buttons
 * ("Item form: Split… and Email… take a row each under the description, squeezing it — move them onto the fields line beside Wait for reply… and + Attach", issue
 * 1935): **Reply…** where the Item follows a conversation (beside **Write…**, which replaces it), **Write…** where it
 * follows none ("Email… makes a Gmail draft the Item then follows", issue
 * 1708), and **Stop following** where it follows one, the row menu's *Email ▸*
 * choice again ("Mail follow-up: an Item can't stop following an email", issue 2071).
 * Fetched with the form, apart from the initial bundle; nothing where the
 * Item is finished.
 */
export default function ItemFormEmail({
  item,
  itemId,
  workspaceId,
  conversations,
  mailboxes,
  sourceNames,
  phoneLinks,
  className,
  disabled = false,
}: {
  item: Item | undefined;
  itemId: string;
  workspaceId: string;
  conversations: readonly Conversation[] | undefined;
  mailboxes: readonly Mailbox[] | undefined;
  sourceNames: SourceNames;
  phoneLinks?: PhoneLinks;
  className: string;
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const send = useSendCommand();
  const draftingAt = useDraftStarting(itemId);
  const held = conversationOf(conversations, itemId);
  // A click replaces the button with the conversation's *Draft started*, as it did there; while a draft is starting a second press is dropped.
  if (draftingAt) return null;
  const open = item && !item.completedAt;
  const entry = open ? emailEntryFor(held, mailboxes, lastMailboxIn(workspaceId)) : null;
  const writeEntry = open ? writeEntryFor(item, held, mailboxes, lastMailboxIn(workspaceId)) : null;
  const canStopFollowing = open && held !== undefined && !isDraftStarting(held) && !isLinkedInConversation(held) && !isFollowedThroughItsSource(item, held);
  if (!entry && !canStopFollowing) return null;
  // Drawn at once with no undo bar, as *Stop waiting* is; a refusal puts the line back and the bar says why.
  const stopFollowing = () => {
    send({ name: 'stop_following', payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId } }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item!)}” still follows its email. ${whyNotDone(failure)}` }),
    );
  };
  return (
    <>
      {writeEntry && (
        <EmailButton
          entry={writeEntry}
          className={className}
          disabled={disabled}
          sourceNames={sourceNames}
          onEmail={(mailbox) => {
            void emailFromItem(
              queryClient,
              { workspaceId, itemId, mailbox, label: itemLabel(item!), replacing: { conversation: held!, replyMailboxes: entry?.mailboxes ?? [] }, ...(phoneLinks ? { phoneLinks } : {}) },
              offerToUndo,
            );
          }}
        />
      )}
      {entry && (
        <EmailButton
          entry={entry}
          className={className}
          disabled={disabled}
          sourceNames={sourceNames}
          onEmail={(mailbox) => {
            void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item!), followed: held, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
          }}
        />
      )}
      {/* Beside Write…, where the Item follows nothing ("Mail follow-up: an existing Item can't follow an email", issue 2073). */}
      {entry && held === undefined && (
        <button type="button" className={className} disabled={disabled} onClick={() => askToFollowAnEmail({ workspaceId, itemId, label: itemLabel(item!) })}>
          {FOLLOW_AN_EMAIL}
        </button>
      )}
      {canStopFollowing && (
        <button type="button" className={className} disabled={disabled} onClick={stopFollowing}>
          Stop following
        </button>
      )}
    </>
  );
}
