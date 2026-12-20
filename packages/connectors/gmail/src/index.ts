import type { Connector } from '@cockpit/connector-sdk';
import { NO_SUBJECT } from './messages.js';
import { refreshTokenToRevoke } from './credential.js';
import { findGmailDraft, makeGmailDraft, readGmailConversationForReply, rewriteGmailDraft } from './drafts.js';
import { listGmailNewsletters, markGmailNewslettersRead, readGmailNewsletter } from './newsletters.js';
import { listGmailEmails, listGmailSent } from './sent.js';
import { endpointsOf, type GmailConnectorConfig } from './mailbox.js';
import { gmailAccountFrom, gmailSignIn } from './sign-in.js';
import { mirrorOpenStates, syncMailbox } from './sync.js';

/**
 * The Gmail connector: conversations labelled Cockpit, or starred, arrive as
 * Tasks; a label or star taken off closes the Task, and closing or reopening a
 * Task in Cockpit takes the label or star off or puts it back
 * ("Build Gmail as a connector package on the SDK, unregistered", issue 943).
 *
 * Registered by the application wherever its Google client is configured
 * ("Switch Gmail onto the generic host, and take it out of the core", issue
 * 944). It reads only the generic credential shape the generic sign-in seals,
 * so no credential the core stored is read and every connection made before
 * reconnects.
 *
 * Everything this package knows about Gmail is in its README.
 */

/**
 * Who this connector is, needing no configuration: what an Item it made is
 * called on screen in every environment, whether or not this one can sign in
 * to Gmail.
 */
export const GMAIL_IDENTITY = {
  id: 'gmail',
  displayName: 'Gmail',
  titleIsSubject: { whenNone: NO_SUBJECT },
  // Gmail's phone website opens an email only from its own address, which names
  // the conversation: the computer address in the stored link opens its inbox
  // there ("Open a Gmail Item at its email on a phone", issue 1837). All Mail,
  // so archived mail opens too.
  phoneLink: {
    host: 'mail.google.com',
    path: '/mail/mu/mp/',
    mailboxParam: 'authuser',
    conversationFragment: 'cv/All Mail/',
    draftsFragment: 'tl/Drafts',
    notAConversationPrefix: 'message:',
  },
} as const;

export function createGmailConnector(config: GmailConnectorConfig): Connector {
  return {
    manifest: {
      ...GMAIL_IDENTITY,
      cardText:
        'Sign in with Google. Conversations you label Cockpit, or star, arrive as items, and the label or star follows the item.',
      supportsPush: false,
      pulled: true,
      mirrorsOpenState: true,
      // The label is Cockpit's own and so is the default; a star counts only
      // from the moment of connecting, since Gmail never says when it was set.
      choice: {
        question: 'Bring in conversations',
        options: [
          { value: 'label', label: 'Labelled Cockpit', listed: 'labelled Cockpit' },
          { value: 'star', label: 'Starred (flagged in Outlook)', listed: 'starred' },
        ],
        // The two cards Connect draws (issue 2211): the star first, and the label that names a Panel.
        modes: {
          mark: {
            value: 'star',
            word: 'star',
            marked: 'starred',
            drawn: 'star',
            title: 'Mail you star',
            fits: 'If you use labels to sort your mail',
          },
          name: {
            value: 'label',
            word: 'label',
            drawn: 'chip',
            title: "Mail you label with a panel's name",
            fits: 'If you use labels as to-do lists',
          },
        },
      },
      // A conversation's labels, but Gmail's own and the one followed, are its
      // Item's names (issue 1148). A label may name a Panel by its Dashboard
      // too, `Cubico-Tasks` or nested `Cubico/Tasks`.
      names: {
        noun: 'label',
        example: 'a conversation labelled',
        byDashboard: true,
        filesAlways: true,
        help: "Label it in Gmail itself; Outlook can't label Gmail mail.",
      },
      // Email… makes a draft whose conversation a check then reads turns for,
      // which only a connection following the star does (issue 1708).
      startsConversations: { underChoices: ['star'] },
      // The reading digest finds newsletters by their unsubscribe header (issue 2445).
      readsNewsletters: true,
      auth: gmailSignIn(config.issuer),
    },

    accountFrom: gmailAccountFrom,

    sync: (host) => syncMailbox(host, config),

    mirrorOpenState: (host, wanted) => mirrorOpenStates(host, config, wanted),

    makeDraft: (host, wanted) => makeGmailDraft(host, config, wanted),

    findDraft: (host, draft, read) => findGmailDraft(host, config, draft, read),

    listRecentSent: (host, limit) => listGmailSent(host, config, limit),

    listRecentEmails: (host, limit) => listGmailEmails(host, config, limit),

    listNewsletterEmails: (host, question) => listGmailNewsletters(host, config, question),

    readNewsletterEmail: (host, id) => readGmailNewsletter(host, config, id),

    markNewslettersRead: (host, ids) => markGmailNewslettersRead(host, config, ids),

    readConversationForReply: (host, conversationId, limits) => readGmailConversationForReply(host, config, conversationId, limits),

    rewriteDraft: (host, draft, rewrite) => rewriteGmailDraft(host, config, draft, rewrite),

    /**
     * Cancels the grant at Google: a token that can change mail should not
     * outlive the connection. Google revokes the whole grant, not one token -
     * which is why the host calls this only when no other Workspace holds the
     * same mailbox. A failure is the host's to log; it never fails the disconnect.
     */
    async revoke(credentials) {
      const refreshToken = refreshTokenToRevoke(credentials);
      if (!refreshToken) throw new Error('the stored sign-in could not be read to revoke');
      const { revocationEndpoint } = await endpointsOf(config);
      if (!revocationEndpoint) throw new Error('the issuer names nowhere to revoke a sign-in');
      const response = await (config.fetch ?? fetch)(revocationEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }),
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Google answered ${response.status} to a revoke`);
    },
  };
}

/** How long Google is given to answer a revoke: the disconnect is already done, so waiting longer buys nothing. */
const REVOKE_TIMEOUT_MS = 5_000;

export { GMAIL_MODIFY, GMAIL_REFUSALS } from './sign-in.js';
export { CALLS_PER_RUN } from './mailbox.js';
export type { GmailConnectorConfig } from './mailbox.js';
