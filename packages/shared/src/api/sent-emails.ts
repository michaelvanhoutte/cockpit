import { z } from 'zod';
import { conversationAddressesSchema } from '../domain/conversation.js';

/**
 * The requests behind *Follow a sent email…* in Capture ("Follow a sent email…
 * in Capture", issue 1710). Its own entry point (`@cockpit/shared/sent-emails`),
 * outside the package's index, so the app fetches it with the list's chunk
 * rather than in its initial bundle.
 */

/** How many sent emails the list shows, newest first, across the Workspace's mailboxes. */
export const SENT_EMAILS_SHOWN = 10;

/** One sent email, as the list shows it and the pick sends it back. */
export const sentEmailSchema = z.object({
  /** The connection (mailbox) it was sent from. */
  sourceAccountId: z.string().min(1),
  connectorId: z.string().min(1),
  /** That connection's name, as Settings shows it. */
  mailbox: z.string(),
  conversationId: z.string().min(1).max(500),
  subject: z.string().max(200),
  to: z.string().max(200).nullable(),
  sentAt: z.iso.datetime(),
  /** Where the source shows the conversation: always an https address. */
  link: z.string().max(2_000).regex(/^https:\/\//),
  excerpt: z.string().max(280),
});
export type SentEmailEntry = z.infer<typeof sentEmailSchema>;

/** The list: the newest sent emails, and the mailboxes that could not be read, each with why. */
export const sentEmailsSchema = z.object({
  emails: z.array(sentEmailSchema).max(SENT_EMAILS_SHOWN),
  failing: z.array(z.object({ mailbox: z.string(), why: z.string() })),
});
export type SentEmails = z.infer<typeof sentEmailsSchema>;

/** Whether the Workspace has a connection to list sent mail from: whether Capture offers *Follow a sent email…*. */
export const sentEmailsAvailableSchema = z.object({ available: z.boolean() });
export type SentEmailsAvailable = z.infer<typeof sentEmailsAvailableSchema>;

/**
 * **No longer asked by this app** ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075: Capture's pick is a field of
 * the note, sent with the capture), but still answered, so a tab loaded before it keeps working until it reloads.
 *
 * A sent email picked: what the list showed, and where it is filed as Capture's
 * *Where* and *File on* have it (an Item in the Inbox, of every Workspace until
 * somebody says which, unless `decided`).
 */
export const followSentAskedSchema = sentEmailSchema.omit({ connectorId: true, mailbox: true }).extend({
  /** The Item's title, so never empty. */
  subject: z.string().trim().min(1).max(200),
  decided: z.boolean(),
  panelIds: z.array(z.uuid()).max(50).optional(),
});
export type FollowSentAsked = z.infer<typeof followSentAskedSchema>;

/** The Item that follows the conversation: made now, or the open one that already did. */
export const followSentAnswerSchema = z.object({ itemId: z.uuid(), made: z.boolean() });
export type FollowSentAnswer = z.infer<typeof followSentAnswerSchema>;

/**
 * One conversation as *Follow an email…* lists it on an Item ("Mail follow-up: an existing Item can't follow an email", issue
 * 2073): its newest message, received or sent. `to` is the other person: whom you wrote to where `byYou`, whom it came from
 * where not. A request of its own beside the sent list above, which an app from before it still asks for.
 */
export const emailEntrySchema = sentEmailSchema.extend({
  byYou: z.boolean(),
  /**
   * The addresses of everyone on its newest message but you ("Inbox filing suggestions: an Outlook email, and one picked in
   * Follow an email…, bring no addresses…", issue 2169): the window hands them back with the pick, and the window shows none of
   * them. Absent from a Worker from before it, and where the message names nobody else.
   */
  addresses: conversationAddressesSchema.optional(),
});
export type EmailEntry = z.infer<typeof emailEntrySchema>;

/**
 * The list: the newest conversations of the mailboxes asked, and the mailboxes that could not be read, each with why.
 * `mailboxes` is every mailbox of the Workspace that lists mail, whichever was asked, so the choice at the list's top
 * ("Mail follow-up: Follow an email… mixes every mailbox into one list of ten", issue 2074) is drawn from the answer that
 * narrowed it as well; a Worker from before it does not send it.
 */
export const emailsSchema = z.object({
  emails: z.array(emailEntrySchema).max(SENT_EMAILS_SHOWN),
  failing: z.array(z.object({ mailbox: z.string(), why: z.string() })),
  mailboxes: z.array(z.object({ sourceAccountId: z.string().min(1), mailbox: z.string() })).default([]),
});
export type Emails = z.infer<typeof emailsSchema>;
