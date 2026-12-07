import type { Connector } from '@cockpit/connector-sdk';
import { NO_SUBJECT } from './messages.js';
import { findOutlookDraft, makeOutlookDraft, readOutlookConversationForReply, rewriteOutlookDraft } from './drafts.js';
import { listOutlookSent } from './sent.js';
import type { OutlookConnectorConfig } from './graph.js';
import { outlookAccountFrom, outlookSignIn } from './sign-in.js';
import { mirrorOpenStates } from './mirroring.js';
import { syncMailbox } from './sync.js';

/**
 * The Outlook connector: messages flagged for follow-up, or carrying the
 * category Cockpit, arrive as Tasks in a Microsoft 365 mailbox's Workspace
 * ("Build Outlook as a connector package on the SDK, unregistered", issue
 * 1046), and closing or reopening a Task in Cockpit takes the flag or category
 * off its message or puts it back ("Take the flag or category off in Outlook
 * when its task is done in Cockpit", issue 1047). Registered where the
 * Microsoft client is set ("Connect Outlook from Settings, wherever the Microsoft
 * client is set", issue 1048).
 *
 * Everything this package knows about Outlook and Microsoft Graph is in its README.
 */

/** Who this connector is, needing no configuration. */
export const OUTLOOK_IDENTITY = { id: 'outlook', displayName: 'Outlook', titleIsSubject: { whenNone: NO_SUBJECT } } as const;

export function createOutlookConnector(config: OutlookConnectorConfig): Connector {
  return {
    manifest: {
      ...OUTLOOK_IDENTITY,
      cardText:
        'Sign in with your Microsoft 365 work or school account. Messages you flag, or categorise Cockpit, arrive as items, and the flag or category follows the item. Your organisation may have to approve Cockpit first.',
      supportsPush: false,
      pulled: true,
      mirrorsOpenState: true,
      // The flag is offered to start. Unlike a Gmail label, a mailbox needs no
      // category called Cockpit in its list: Outlook accepts the name on a
      // message either way.
      choice: {
        question: 'Bring in messages',
        options: [
          { value: 'flag', label: 'Flagged for follow-up', listed: 'flagged' },
          { value: 'category', label: 'Category Cockpit', listed: 'with category Cockpit' },
        ],
        note: "Importance and other categories don't bring mail in.",
        // The two cards Connect draws (issue 2211): the flag first, and the category that names a Panel.
        modes: {
          mark: {
            value: 'flag',
            word: 'flag',
            marked: 'flagged',
            drawn: 'flag',
            title: 'Mail you flag',
            fits: 'If you use categories to sort your mail',
          },
          name: {
            value: 'category',
            word: 'category',
            drawn: 'tag',
            title: "Mail you categorise with a panel's name",
            fits: 'If you use categories as to-do lists',
          },
        },
      },
      // A message's categories, the followed Cockpit one left out, are its
      // Item's names (issue 1146).
      names: { noun: 'category', example: 'a message with the category', byDashboard: true, filesAlways: true },
      // Email… makes a draft whose conversation a check then reads turns for,
      // which only a connection following the flag does (issue 1709).
      startsConversations: { underChoices: ['flag'] },
      // Your Cockpit alias: mail from it is yours, and a conversation with
      // nobody but you and it on it is a note (issue 1760).
      asksOwnAlias: true,
      auth: outlookSignIn(config.issuer),
    },

    accountFrom: outlookAccountFrom,

    sync: (host) => syncMailbox(host, config),

    mirrorOpenState: (host, wanted) => mirrorOpenStates(host, config, wanted),

    makeDraft: (host, wanted) => makeOutlookDraft(host, config, wanted),

    findDraft: (host, draft, look) => findOutlookDraft(host, config, draft, look),

    listRecentSent: (host, limit) => listOutlookSent(host, config, limit),

    readConversationForReply: (host, conversationId, limits) => readOutlookConversationForReply(host, config, conversationId, limits),

    rewriteDraft: (host, draft, rewrite) => rewriteOutlookDraft(host, config, draft, rewrite),

    // No `revoke`: Microsoft offers no revoke of one application's grant, and
    // the only call that ends a person's tokens signs them out everywhere.
  };
}

export { MAILBOX_SETTINGS_READ, MAIL_READ_WRITE, OUTLOOK_REFUSALS } from './sign-in.js';
export type { OutlookConnectorConfig } from './graph.js';
