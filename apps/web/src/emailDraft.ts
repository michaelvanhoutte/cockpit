import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { aTab, askForPoints } from './draftAsk';
import { askToReplace } from './components/ReplaceAsk';
import { DRAFT_STARTING_PREFIX, isDraftStarting, isFollowedThroughItsSource, isLinkedInConversation, type Conversation, type DeclaredPhoneLinks, type Item, type Mailbox } from '@cockpit/shared';

/**
 * *Email…* and *Reply…* ("Email… makes a Gmail draft the Item then follows",
 * issue 1708): which mailboxes an Item's entry offers, and the click itself -
 * a tab opened at once, so no pop-up blocker refuses it, pointed at the draft
 * once the server has had the mailbox make it. The Item reads In progress and
 * *Draft started* from the click, before any answer.
 */

/** What an Item's entry says and which mailboxes it offers, last used first; null where none is offered. */
export interface EmailEntry {
  label: 'Write…' | 'Reply…';
  mailboxes: Mailbox[];
}

/**
 * The entry an Item offers: none without a mailbox, on an Item following a
 * LinkedIn conversation (answered in LinkedIn), or one following a conversation
 * no mailbox's connector reads. *Reply…* where it follows one a mailbox reads,
 * offering only that connector's; *Write…* otherwise. Several are offered last
 * used first, which the menu asks between; one is used as it is.
 */
export function emailEntryFor(
  conversation: Conversation | undefined,
  mailboxes: readonly Mailbox[] | undefined,
  lastUsed: string | null,
): EmailEntry | null {
  const followed = conversation && !isDraftStarting(conversation) ? conversation : undefined;
  if (followed && isLinkedInConversation(followed)) return null;
  const offered = (mailboxes ?? []).filter((one) => !followed || one.connectorId === followed.source);
  if (offered.length === 0) return null;
  const last = offered.find((one) => one.sourceAccountId === lastUsed);
  return {
    label: followed ? 'Reply…' : 'Write…',
    mailboxes: last ? [last, ...offered.filter((one) => one !== last)] : offered,
  };
}

/**
 * *Write…* on an Item that already follows an email ("Mail follow-up: Write… isn't offered on an Item that already follows an
 * email", issue 2072): offered beside *Reply…*, with every mailbox, last used first, where *Reply…* is offered. None where the
 * Item follows nothing (its entry is `emailEntryFor`'s), nor where the source's own mark keeps following the email, which
 * the next check would follow again.
 */
export function writeEntryFor(
  item: Pick<Item, 'source'>,
  conversation: Conversation | undefined,
  mailboxes: readonly Mailbox[] | undefined,
  lastUsed: string | null,
): EmailEntry | null {
  // An unsent draft is finished or deleted before a new email replaces it, which the server holds to.
  if (!conversation || isDraftStarting(conversation) || conversation.draftStarted || emailEntryFor(conversation, mailboxes, lastUsed) === null) return null;
  if (isFollowedThroughItsSource(item, conversation)) return null;
  const all = mailboxes ?? [];
  const last = all.find((one) => one.sourceAccountId === lastUsed);
  return { label: 'Write…', mailboxes: last ? [last, ...all.filter((one) => one !== last)] : [...all] };
}

/** What the warning calls the followed email: "your email with Marc", or "an email" where nobody is named. */
export function followedEmailOf(conversation: Conversation): string | null {
  return conversation.withWhom;
}

/**
 * The conversation a row draws from the click on *Email…* until the Workspace
 * read carries the draft: the one it follows with the draft started, or a new
 * one at the connector the draft is made at, opening nothing yet.
 */
export function draftBeingStarted(itemId: string, connectorId: string, followed: Conversation | undefined): Conversation {
  const at = new Date().toISOString();
  return {
    ...(followed ?? {
      itemId,
      source: connectorId,
      conversationId: DRAFT_STARTING_PREFIX,
      link: '',
      lastBy: 'you',
      lastFrom: null,
      lastAt: at,
      lastExcerpt: '',
      messageCount: 1,
      startedAt: at,
      withWhom: null,
    }),
    draftStarted: true,
  };
}

/**
 * Whether *Email…* or *Reply…* first asks what Claude should say ("Mail
 * follow-up: Reply… in Gmail makes an empty draft…", issue 1730): the mailbox
 * says Claude can write its drafts (a key to spend, not the guest, a connector
 * that can read a conversation), and no draft of yours is live in the
 * conversation, which Reply… opens as it always has. Claude's own live draft
 * asks again, so it can be written again ("Mail follow-up: a Claude draft looks
 * like any other and cannot be redone…", issue 1732).
 */
export function asksWhatClaudeShouldSay(mailbox: Mailbox, followed: Conversation | undefined): boolean {
  return mailbox.claudeDrafts === true && (followed?.draftStarted !== true || followed.claudeDrafted === true);
}

/** Where this browser keeps the mailbox it last made a draft in, per Workspace. */
export const LAST_USED_KEY = 'cockpit.lastMailbox';

/** The mailbox this browser last made a draft in, for one Workspace: a per-viewer convenience, so lost storage only loses the order. */
export function lastMailboxIn(workspaceId: string): string | null {
  try {
    const held = JSON.parse(localStorage.getItem(LAST_USED_KEY) ?? '{}') as Record<string, unknown>;
    return typeof held[workspaceId] === 'string' ? held[workspaceId] : null;
  } catch {
    return null;
  }
}

/** The Items a click on *Email…* is making a draft for, with the connector it is made at, until the Workspace read says so itself. */
const starting = new Map<string, string>();
/** Those of them that replace the email the Item followed. */
const replacingNow = new Set<string>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listen of listeners) listen();
}

/** Whether the draft being made for this Item replaces the email it followed, so that one is not drawn meanwhile (issue 2072). */
export function useDraftReplacing(itemId: string): boolean {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => replacingNow.has(itemId),
  );
}

/** The connector a draft is being made at for this Item right now, or null: drawn In progress and *Draft started* meanwhile. */
export function useDraftStarting(itemId: string): string | null {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => starting.get(itemId) ?? null,
  );
}

/**
 * The click: a blank tab opened now, while the click still allows it, the
 * draft asked for, and the tab pointed at it. Refused, the tab closes and the
 * line the row or form says is offered with Undo. The Workspace is read again
 * either way, so the row draws what the server holds.
 *
 * **Where Claude can write the draft the click first asks what it should say**
 * (`asksWhatClaudeShouldSay`): the tab then opens with the press that answers,
 * and a Cancel opens nothing and asks nothing of the server.
 */
export async function emailFromItem(
  queryClient: QueryClient | undefined,
  ask: {
    workspaceId: string;
    itemId: string;
    mailbox: Mailbox;
    label: string;
    followed?: Conversation | undefined;
    /**
     * *Write…* on an Item that follows this email: warned first (`ReplaceAsk`), then the new email takes its place once sent, or
     * *Reply…* in it instead. `replyMailboxes` are the ones *Reply…* offers, since a Reply goes through the followed email's own.
     */
    replacing?: { conversation: Conversation; replyMailboxes: readonly Mailbox[] } | undefined;
    /** How each source's website wants an address on a phone: where the device is one, the draft opens there (issue 1837). */
    phoneLinks?: DeclaredPhoneLinks;
    /**
     * Capture's *Write…* (issue 2075): the tab its press opened, while the press still allowed it, which is pointed at the draft or
     * closed, and asks nothing of Claude; and whether the Item was made for this email, so its subject titles it once sent.
     */
    tab?: Window | null;
    madeForIt?: boolean;
  },
  offer: (undo: { what: string }) => void,
): Promise<void> {
  const { itemId } = ask;
  // A second press while the first is still making its draft makes no second draft.
  if (starting.has(itemId)) return;
  // The warning first: a new email takes the followed one's place. *Reply instead* answers that one; Cancel asks nothing of the server.
  let fresh = false;
  if (ask.replacing) {
    const choice = await askToReplace(ask.label, followedEmailOf(ask.replacing.conversation));
    if (!choice || starting.has(itemId)) return;
    if (choice === 'reply') {
      const { conversation, replyMailboxes } = ask.replacing;
      const own = replyMailboxes.find((one) => one.sourceAccountId === ask.mailbox.sourceAccountId) ?? replyMailboxes[0] ?? ask.mailbox;
      ask = { ...ask, mailbox: own, followed: conversation };
    } else fresh = true;
    ask = { ...ask, replacing: undefined };
  }
  const { mailbox } = ask;
  let tab: Window | null;
  let claude: { points: string } | undefined;
  if (ask.tab !== undefined) {
    tab = ask.tab;
  } else if (asksWhatClaudeShouldSay(mailbox, ask.followed)) {
    const choice = await askForPoints(ask.label);
    if (!choice) return;
    tab = choice.tab;
    if (choice.mode === 'claude') claude = { points: choice.points };
  } else {
    tab = aTab();
  }
  starting.set(itemId, mailbox.connectorId);
  if (fresh) replacingNow.add(itemId);
  changed();
  let line: string | null;
  try {
    const { makeTheDraft } = await import('./emailDraftClick');
    line = await makeTheDraft(queryClient, { ...ask, replacing: fresh }, tab, claude);
  } catch {
    // The chunk could not be fetched (offline, or a deploy since): nothing was asked of the server.
    tab?.close();
    line = `“${ask.label}”: Couldn't make the draft. Try again.`;
  } finally {
    starting.delete(itemId);
    replacingNow.delete(itemId);
    changed();
  }
  if (line) offer({ what: line });
}
