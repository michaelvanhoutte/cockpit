import { useQueryClient } from '@tanstack/react-query';
import { conversationOf, itemLabel, workspaceIsDecided, type Conversation, type Item, type Mailbox } from '@cockpit/shared';
import { EMAIL_IN_A_NEW_CHILD, emailEntryFor, emailFromItem, lastMailboxIn, useDraftStarting } from '../emailDraft';
import type { PhoneLinks, SourceNames } from '../itemSource';
import { useUndo } from '../undo';
import { EmailButton } from './EmailButton';

/**
 * *Email…* or *Reply…*, and *Email in a new child…* after it, on the Item's form, among the fields' own buttons
 * ("Item form: Split… and Email… take a row each under the description, squeezing it — move them onto the fields line beside Wait for reply… and + Attach", issue
 * 1935): **Reply…** where the Item follows a conversation, **Email…** where it
 * follows none ("Email… makes a Gmail draft the Item then follows", issue
 * 1708). Fetched with the form, apart from the initial bundle; nothing where the
 * Item is finished or no mailbox of the Workspace can make a draft.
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
  const draftingAt = useDraftStarting(itemId);
  const held = conversationOf(conversations, itemId);
  // A click replaces the button with the conversation's *Draft started*, as it did there; while a draft is starting a second press is dropped.
  if (draftingAt) return null;
  const entry = item && !item.completedAt ? emailEntryFor(held, mailboxes, lastMailboxIn(workspaceId)) : null;
  if (!entry) return null;
  return (
    <>
      <EmailButton
        entry={entry}
        className={className}
        disabled={disabled}
        sourceNames={sourceNames}
        onEmail={(mailbox) => {
          void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item!), followed: held, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
        }}
      />
      {/* Beside it, with the same mailboxes (issue 1925): a new conversation in a child, whatever the Item follows; only an Item of a Workspace can have a child made in it. */}
      {workspaceIsDecided(item!) && (
        <EmailButton
          entry={{ ...entry, label: EMAIL_IN_A_NEW_CHILD }}
          className={className}
          disabled={disabled}
          sourceNames={sourceNames}
          onEmail={(mailbox) => {
            void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item!), inNewChild: true, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
          }}
        />
      )}
    </>
  );
}
