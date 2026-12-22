import { useQueryClient } from '@tanstack/react-query';
import { conversationOf, itemLabel, type Conversation, type Item, type Mailbox } from '@cockpit/shared';
import { conversationSourceName } from '../conversationLine';
import { draftBeingStarted, emailEntryFor, emailFromItem, lastMailboxIn, useDraftReplacing, useDraftStarting, writeEntryFor } from '../emailDraft';
import type { PhoneLinks, SourceNames } from '../itemSource';
import { phoneLinksOnThisDevice } from '../phoneDevice';
import { useUndo } from '../undo';
import { ConversationSection } from './ConversationSection';
import { EmailButton } from './EmailButton';

/**
 * The Item form's conversation part: the conversation the Item follows ("Show
 * the conversation an Item follows in its form", issue 1706), *Draft started*
 * from a click on *Write…* or *Reply…* on. At a desk and while editing on a
 * phone those buttons are on the fields line (`ItemFormEmail`, issue 1935);
 * only a phone page whose chips could not load keeps **Reply…** by the conversation, or
 * **Write…** where the Item follows none ("Email… makes a Gmail draft the Item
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
  linked,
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
  /** The addresses the source line draws (`itemLinks`): the box links none of them again. */
  linked: readonly string[];
  /** *Write…* or *Reply…* by the conversation: only a phone page whose chips could not load, which has no fields line to hold it. */
  withButton: boolean;
  /** A save is in flight. */
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const draftingAt = useDraftStarting(itemId);
  const held = conversationOf(conversations, itemId);
  /** The conversation the section draws: *Draft started* from a click on *Write…* or *Reply…* on. */
  const replacingNow = useDraftReplacing(itemId);
  const shown = draftingAt && (replacingNow || !held?.draftStarted) ? draftBeingStarted(itemId, draftingAt, replacingNow ? undefined : held) : held;
  /** *Write…* or *Reply…*, where a mailbox of the Workspace can make the draft. */
  const entry = withButton && item && !item.completedAt ? emailEntryFor(held, mailboxes, lastMailboxIn(workspaceId)) : null;
  /** *Write…* beside *Reply…* where the Item follows an email, warned first (issue 2072). */
  const writeEntry = withButton && item && !item.completedAt ? writeEntryFor(item, held, mailboxes, lastMailboxIn(workspaceId)) : null;
  const writeNewWith = (mailbox: Mailbox) => {
    if (item && held) {
      void emailFromItem(
        queryClient,
        { workspaceId, itemId, mailbox, label: itemLabel(item), replacing: { conversation: held, replyMailboxes: entry?.mailboxes ?? [] }, ...(phoneLinks ? { phoneLinks } : {}) },
        offerToUndo,
      );
    }
  };
  const emailWith = (mailbox: Mailbox) => {
    if (item) void emailFromItem(queryClient, { workspaceId, itemId, mailbox, label: itemLabel(item), followed: held, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
  };
  if (shown) {
    return (
      <ConversationSection
        conversation={shown}
        sourceName={conversationSourceName(shown, sourceNames)}
        now={Date.now()}
        phoneLinks={phoneLinksOnThisDevice(phoneLinks)}
        linked={linked}
        // Reply… in a followed conversation, or Write… again on one a click
        // left starting, which only a new draft mends.
        reply={
          entry &&
          held && (
            <>
              {writeEntry && <EmailButton entry={writeEntry} onEmail={writeNewWith} sourceNames={sourceNames} disabled={disabled} />}
              <EmailButton entry={entry} onEmail={emailWith} sourceNames={sourceNames} disabled={disabled} />
            </>
          )
        }
      />
    );
  }
  // An Item following nothing offers Write… where the section would be.
  return entry ? (
    <div className="flex items-center justify-end gap-3">
      <EmailButton entry={entry} onEmail={emailWith} sourceNames={sourceNames} disabled={disabled} />
    </div>
  ) : null;
}
