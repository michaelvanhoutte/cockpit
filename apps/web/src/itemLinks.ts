import {
  isDraftStarting,
  isLinkedInConversation,
  isWebAddress,
  phoneAddress,
  type Conversation,
  type DeclaredPhoneLinks,
  type DigestStory,
  type Item,
  type Mailbox,
  type StoryMail,
} from '@cockpit/shared';
import { conversationOpensAt, openEntryFor } from './conversationLine';
import { capturingApp, sourceNamed, type MessageLinks, type PhoneLinks, type SourceNames } from './itemSource';

/**
 * Every link an Item's form draws to where it came from ("Item form: links once, one row of fields, no gap above the text", issue
 * 2478): a line for each source, each address once. Worked out here alone, so the source line and the *Conversation* box, which
 * drops its *Open ↗* for an address drawn here, cannot disagree.
 */
export interface SourceLink {
  words: string;
  href: string;
}

export interface SourceLine {
  /** Where it came from, as the line names it; null for an Item of your own, which has its link alone. */
  name: string | null;
  links: SourceLink[];
}

/** Where an email of a story opens: as its connector declares on a phone, else the address stored with it; null without a web address. */
function storyMailOpensAt(mail: StoryMail, phone: DeclaredPhoneLinks | undefined): string | null {
  if (!isWebAddress(mail.link)) return null;
  // A post of a place is a page on the web, which no connector opens another way.
  if (mail.place) return mail.link;
  return (phone && phoneAddress(phone, mail.connectorId, mail.link, mail.sourceRef)) ?? mail.link;
}

/** A story's lines: each newsletter or site it came in, the article's button on the first only. */
function storyLines(story: DigestStory, phone: DeclaredPhoneLinks | undefined): SourceLine[] {
  const article = isWebAddress(story.link) ? story.link : null;
  const drawn = new Set<string>();
  const once = (words: string, href: string | null): SourceLink[] => {
    if (href === null || drawn.has(href)) return [];
    drawn.add(href);
    return [{ words, href }];
  };
  const first = once('Read article', article);
  const lines = story.mails.map((mail, at) => ({
    name: mail.place && mail.votes != null ? `${mail.name}, ${mail.votes.toLocaleString('en')} votes` : mail.name,
    links: [
      ...(at === 0 ? first : []),
      ...once(mail.place ? (mail.votes != null ? 'Open discussion' : 'Open post') : 'Open email', storyMailOpensAt(mail, phone)),
    ],
  }));
  return lines.length > 0 || first.length === 0 ? lines : [{ name: null, links: first }];
}

/**
 * Whether a source's Items are emails, told without naming a connector: only mail is followed as a conversation, and only mail has
 * a mailbox *Write…* can use.
 */
function isMail(source: string, mailboxes: readonly Mailbox[] | undefined, conversations: readonly Conversation[] | undefined): boolean {
  return !!mailboxes?.some((one) => one.connectorId === source) || !!conversations?.some((one) => one.source === source);
}

export function itemLinks({
  item,
  story,
  conversation,
  conversations,
  mailboxes,
  sourceNames,
  messageLinks,
  phone,
}: {
  item: Item;
  story: DigestStory | undefined;
  /** The conversation the Item follows, as the Workspace read holds it: a draft being made has not changed it yet. */
  conversation: Conversation | undefined;
  conversations: readonly Conversation[] | undefined;
  mailboxes: readonly Mailbox[] | undefined;
  sourceNames: SourceNames;
  messageLinks: MessageLinks | undefined;
  /** Given only where the device is a phone. */
  phone: PhoneLinks | undefined;
}): SourceLine[] {
  if (story) return storyLines(story, phone);
  const atSource = openEntryFor(item, conversation, sourceNames, messageLinks, phone);
  const app = capturingApp(item);
  const mail = item.source !== 'internal' && !app && isMail(item.source, mailboxes, conversations);
  const named = `${app ?? sourceNamed(sourceNames, item.source)}${item.sender && !app ? ` - ${item.sender}` : ''}`;
  const name = item.source === 'internal' ? null : mail ? named : `From ${named}`;

  let link: SourceLink | null = atSource ? { words: `Open in ${atSource.name}`, href: atSource.link } : null;
  // A LinkedIn conversation is answered at LinkedIn, so it is no email to open.
  if (mail && !(conversation && isLinkedInConversation(conversation) && atSource?.name === 'LinkedIn')) {
    // The newest email, or your unsent draft, of the conversation at the Item's own source; else the email it came from.
    const followed = conversation && conversation.source === item.source && !isDraftStarting(conversation) ? conversation : undefined;
    const newest = followed ? conversationOpensAt(followed, phone) : null;
    link = newest
      ? { words: followed!.draftStarted ? 'Open draft' : 'Open email', href: newest }
      : atSource && { words: 'Open email', href: atSource.link };
  }
  if (name === null && link === null) return [];
  return [{ name, links: link ? [link] : [] }];
}
