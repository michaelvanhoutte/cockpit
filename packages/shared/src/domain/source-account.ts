import { z } from 'zod';

/** The fewest and most calendar days a connection may count a due date out (issue 1409). */
export const DUE_IN_DAYS_MIN = 1;
export const DUE_IN_DAYS_MAX = 365;

/** A whole number of days within the range a connection may count a due date out. */
export const dueInDaysSchema = z.number().int().min(DUE_IN_DAYS_MIN).max(DUE_IN_DAYS_MAX);

/**
 * Your Cockpit alias on a mailbox ("Outlook capture: a mail you Cc to your
 * Cockpit alias arrives To do…", issue 1760): an address of yours, so mail from
 * it or to it alone counts as yours. Stored as typed, trimmed; compared without
 * regard to case.
 */
export const ownAliasSchema = z.email().max(254);

/**
 * A source account a Workspace has connected - a Microsoft Teams sign-in
 * ("Connect a Microsoft Teams source account", issue 485), a Gmail sign-in,
 * and whatever else is connected later.
 *
 * **The credential is never part of this shape.** It is sealed in the
 * Workspace's own store and read by nothing that answers a browser, so the
 * wire carries only what a row has to say: which source it is, whose account
 * at that source, when it was connected, and when it last worked.
 *
 * **It names no source**: `connectorId` is whatever the connector is called,
 * and its name on screen comes with the Workspace (`sourceNames` on the
 * snapshot).
 */
export const sourceAccountSchema = z.object({
  id: z.string(),
  connectorId: z.string(),
  /**
   * Who the source says this account is - a name where it gave one, the
   * address it signs in with otherwise. Read off the identity the source
   * returned rather than typed here, so two accounts of one source can be
   * told apart in the list.
   */
  displayName: z.string(),
  connectedAt: z.iso.datetime(),
  /**
   * The last time this connection was proven to still work - connecting or
   * reconnecting it counts, and so does pressing Test again (issue 569).
   * `null` for a connector nothing ever tests after connecting: what "last
   * worked" means is specific to a connector that can be tested at all.
   */
  lastTestedAt: z.iso.datetime().nullable(),
  /**
   * Why this connection last failed, in words, until it works again - null
   * while nothing says it is failing. Defaulted so an answer from before this field reads as not
   * failing rather than as broken.
   */
  failingBecause: z.string().nullable().default(null),
  /**
   * The one choice the connection made, where its connector declares one
   * (issue 942): the connector's own value, opaque to everything else ("Take
   * source names out of the shared contract", issue 927). A bare string beside
   * `followsLabel` rather than one object, so a client built before either
   * still parses it.
   */
  follows: z.string().optional(),
  /** What the row says it follows, in the connector's own words; absent from a release before it, which then reads as `follows` itself. */
  followsLabel: z.string().optional(),
  /** What a listing under that choice counts, in the connector's words (*flagged*), said by a check's history line beside how many it listed (issue 1196); absent where the connector gave none. */
  followsListed: z.string().optional(),
  /**
   * Whether the connection files what it brings in on the Panel named after
   * its label or category (issue 1146). Defaulted, so an answer from before
   * this field reads as off.
   */
  filesByName: z.boolean().default(false),
  /**
   * How many calendar days after the day it arrives each Item the connection
   * brings in is due, or `null` for none (issue 1409). Defaulted, so an answer
   * from before this field reads as none.
   */
  dueInDays: dueInDaysSchema.nullable().default(null),
  /**
   * What the source granted the connection, as the codes its connector's sign-in
   * names for each permission (issue 1754); null for a connection made
   * before this or one whose connector asks in no tiers, which reads as granting
   * nothing. Defaulted, so an answer from before this field reads as null.
   */
  granted: z.string().array().nullable().default(null),
  /**
   * Your Cockpit alias on the mailbox, or null for none (issue 1760).
   * Defaulted, so an answer from before this field reads as none.
   */
  ownAlias: z.string().nullable().default(null),
  /**
   * Whether the connection keeps a history its row's *History…* opens - a
   * connection Cockpit pulls from (issue 1140) or one its source pushes to
   * (issue 1144). Absent reads as none.
   */
  keepsHistory: z.boolean().optional(),
  /**
   * Whether Cockpit pulls from the source, which is what *Check now* asks of
   * it - a pushed connection has a history and nothing to check (issue 1144).
   * Absent reads as not pulled.
   */
  pulled: z.boolean().optional(),
});
export type SourceAccount = z.infer<typeof sourceAccountSchema>;

export const sourceAccountListSchema = z.object({
  sourceAccounts: sourceAccountSchema.array(),
});
export type SourceAccountList = z.infer<typeof sourceAccountListSchema>;

/**
 * A connector the registry holds and a person can sign in to, as the
 * Connections window draws its card ("List the registry's connectors in the
 * Connections window", issue 894): the manifest's own name and text, nothing
 * the connector keeps to itself.
 */
export const registeredConnectorSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  cardText: z.string(),
  /** Whether connecting asks the person something before it leaves for the source: true where `choice` or `names` is present, or the connector is pulled. */
  asksFirst: z.boolean(),
  /**
   * Whether Cockpit pulls from this connector, which is what offers a due date
   * a set number of days after each Item arrives (issue 1409). Absent reads as
   * not pulled.
   */
  pulled: z.boolean().optional(),
  /**
   * Whether connecting and *Change…* ask for your Cockpit alias on the mailbox
   * (issue 1760). Absent reads as not asked.
   */
  asksOwnAlias: z.boolean().optional(),
  /**
   * The one choice the connection makes, asked before the sign-in and
   * changeable later ("Ask a connection's one choice on connecting, and change
   * it later", issue 942): the connector's own question and options, a value
   * each stored as given. Absent for a connector that asks nothing.
   */
  choice: z
    .object({
      question: z.string(),
      options: z.object({ value: z.string(), label: z.string() }).array().min(1),
      /** The line under the options, where the connector gives one (issue 1758). */
      note: z.string().optional(),
      /**
       * Present where the two options are a mark and the names that sort mail
       * (issue 2211): the words the Connect window draws its two cards in and
       * the connection card names the mode in. Absent from a release before
       * it, which draws the options as buttons.
       */
      modes: z
        .object({
          mark: z.object({
            value: z.string(),
            word: z.string(),
            marked: z.string(),
            drawn: z.enum(['star', 'flag']),
            title: z.string(),
            fits: z.string(),
          }),
          name: z.object({
            value: z.string(),
            word: z.string(),
            drawn: z.enum(['chip', 'tag']),
            title: z.string(),
            fits: z.string(),
          }),
        })
        .optional(),
    })
    .optional(),
  /**
   * What the source calls the names a person gives an Item there (*label*,
   * *category*), and how it speaks of an Item carrying one (*a message with
   * the category*), for a connector that reports them (issue 1146): what makes
   * *Change…* offer filing by name, in those words. Absent for one that does not.
   */
  names: z
    .object({
      noun: z.string(),
      example: z.string(),
      /** One line the connection card says under its chips, for a source whose names are set in the source itself (issue 2211). */
      help: z.string().optional(),
    })
    .optional(),
  /**
   * What the window says when this connector refuses a grant, by the code the
   * redirect back names: the connector's own sentences, listed here because
   * an address cannot be trusted to carry words. Absent from a release before
   * it, which reads as none.
   */
  refusals: z.record(z.string(), z.string()).default({}),
  /**
   * Present for a connector connected by confirming a code texted to a phone
   * rather than by signing in at a source (issue 1335): its card asks for a
   * number instead of leaving, and `textTo` is the number a connected phone
   * texts, which its rows say.
   */
  textedCode: z.object({ textTo: z.string() }).optional(),
  /**
   * What the connector's sign-in may be granted, in the order its card says
   * them (issue 1754): each permission's code, what the card says where it was
   * granted, and what it says where another was granted and this one was not
   * (the organisation withheld it), either of which may be nothing. Absent from a release before it, which
   * reads as none.
   */
  permissions: z.object({ code: z.string(), granted: z.string().optional(), withheld: z.string().optional() }).array().default([]),
});
export type RegisteredConnector = z.infer<typeof registeredConnectorSchema>;

export const registeredConnectorListSchema = z.object({
  connectors: registeredConnectorSchema.array(),
});
export type RegisteredConnectorList = z.infer<typeof registeredConnectorListSchema>;

/**
 * What the person typed to connect a phone ("Connect a phone in Settings by
 * confirming a code texted to it", issue 1335): a number as people write one,
 * which the connector reads. Unbounded by the schema on purpose - what is not a
 * number it accepts is refused in the connector's own words, which the form
 * shows, rather than as a validation failure.
 */
export const sendPhoneCodeSchema = z.object({ number: z.string().max(64) });
export type SendPhoneCode = z.infer<typeof sendPhoneCodeSchema>;

/** The number a code was texted to, as the connector read it - what the form then asks the code of. */
export const phoneCodeSentSchema = z.object({ number: z.string() });
export type PhoneCodeSent = z.infer<typeof phoneCodeSentSchema>;

/** The code typed back, with the number it was texted to. */
export const confirmPhoneCodeSchema = z.object({ number: z.string().max(64), code: z.string().max(32) });
export type ConfirmPhoneCode = z.infer<typeof confirmPhoneCodeSchema>;

/** The phone that is now connected, in the form its connection holds it. */
export const phoneConnectedSchema = z.object({ number: z.string() });
export type PhoneConnected = z.infer<typeof phoneConnectedSchema>;
