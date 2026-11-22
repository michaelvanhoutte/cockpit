import { useQueryClient } from '@tanstack/react-query';
import { conversationOf, itemLabel, workspaceIsDecided, type Conversation, type Item, type Mailbox } from '@cockpit/shared';
import { conversationSourceName } from '../conversationLine';
import { EMAIL_IN_A_NEW_CHILD, draftBeingStarted, emailEntryFor, emailFromItem, lastMailboxIn, useDraftStarting } from '../emailDraft';
import type { PhoneLinks, SourceNames } from '../itemSource';
import { phoneLinksOnThisDevice } from '../phoneDevice';
import { useUndo } from '../undo';
import { ConversationSection } from './ConversationSection';
import { EmailButton } from './EmailButton';

/**
 * The Item form's conversation part: the conversation the Item follows ("Show
 * the conversation an Item follows in its form", issue 1706), *Draft started*
 * from a click on *Email…* or *Reply…* on. At a desk and while editing on a
 * phone those buttons are on the fields line (`ItemFormEmail`, issue 1935);
 * only a read-only phone page, or one whose chips could not load, keeps **Reply…** by the conversation, or
 * **Email…** where the Item follows none ("Email… makes a Gmail draft the Item
 * then follows", issue 1708). Fetched the first time a form is opened, apart
 * from the initial bundle; nothing where the Item follows no conversation and
 * the page has no button to draw.
 */
export function ItemFormConversation({
  item,
  itemId,
  workspaceId,
  conversations,
  mailboxes,
  sourceNames,
  phoneLinks,
  withButton,
  disabled = false,
}: {
  item: Item | undefined;
  itemId: string;
  workspaceId: string;
  conversations: readonly Conversation[] | undefined;
  mailboxes: readonly Mailbox[] | undefined;
  sourceNames: SourceNames;
  phoneLinks?: PhoneLinks;
  /** *Email…* or *Reply…* by the conversation: only a read-only phone page, or one whose chips could not load, which have no fields line to hold it. */
  withButton: boolean;
  /** A save is in flight. */
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const draftingAt = useDraftStarting(itemId);
  const held = conversationOf(conversations, itemId);
  /** The conversation the section draws: *Draft started* from a click on *Email…* or *Reply…* on. */
  const shown = draftingAt && !held?.draftStarted ? draftBeingStarted(itemId, draftingAt, held) : held;
  /** *Email…* or *Reply…*, where a mailbox of the Workspace can make the draft. */
  const entry = withButton && item && !item.completedAt ? emailEntryFor(held, mailboxes, lastMailboxIn(workspaceId)) : null;
  const emailWith = (mailbox: Mailbox) => {
    if (item) void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item), followed: held, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
  };
  /** *Email in a new child…* beside it, with the same mailboxes (issue 1925): a new conversation in a child, whatever the Item follows. */
  const emailInANewChildWith = (mailbox: Mailbox) => {
    if (item) void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item), inNewChild: true, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
  };
  // Only an Item of a Workspace can have a child made in it: the server refuses one the Inbox has not placed in any.
  const inANewChild = entry && item && workspaceIsDecided(item) && <EmailButton entry={{ ...entry, label: EMAIL_IN_A_NEW_CHILD }} onEmail={emailInANewChildWith} sourceNames={sourceNames} disabled={disabled} />;
  if (shown) {
    return (
      <ConversationSection
        conversation={shown}
        sourceName={conversationSourceName(shown, sourceNames)}
        now={Date.now()}
        phoneLinks={phoneLinksOnThisDevice(phoneLinks)}
        // Reply… in a followed conversation, or Email… again on one a click
        // left starting, which only a new draft mends.
        reply={
          entry &&
          held && (
            <span className="flex items-center gap-3">
              <EmailButton entry={entry} onEmail={emailWith} sourceNames={sourceNames} disabled={disabled} />
              {inANewChild}
            </span>
          )
        }
      />
    );
  }
  // An Item following nothing offers Email… where the section would be.
  return entry ? (
    <div className="flex items-center justify-end gap-3">
      <EmailButton entry={entry} onEmail={emailWith} sourceNames={sourceNames} disabled={disabled} />
      {inANewChild}
    </div>
  ) : null;
}
