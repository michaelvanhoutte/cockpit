import { z } from 'zod';
import { DRAFT_POINTS_LIMIT } from '../domain/conversation.js';

/**
 * The draft request behind *Email…* and *Reply…* ("Email… makes a Gmail draft
 * the Item then follows", issue 1708). Its own entry point
 * (`@cockpit/shared/draft`), outside the package's index, so the app fetches it
 * with the click's chunk rather than in its initial bundle.
 */

/**
 * *Email…* or *Reply…* asking for a draft. `clickId` is the click's own id, so
 * the same click resent after a timeout answers the draft already made rather
 * than making a second. Stamped on the store's clock, not the device's.
 */
export const draftAskedSchema = z.object({
  clickId: z.uuid(),
  sourceAccountId: z.string().min(1),
  /**
   * Claude writes the draft's body, from the Item and `points` ("Mail
   * follow-up: Reply… in Gmail makes an empty draft: have Claude write it from
   * the Item, your points and the conversation", issue 1730). Absent: the empty
   * draft Email… and Reply… make otherwise.
   */
  withClaude: z.boolean().optional(),
  /** What the person typed for Claude to say, optional; read only with `withClaude`. */
  points: z.string().max(DRAFT_POINTS_LIMIT).optional(),
  /**
   * *Write a new email* on an Item that follows one ("Mail follow-up: Write… isn't offered on an Item that already
   * follows an email", issue 2072): the new email takes the followed one's place once it is sent.
   */
  replaceFollowed: z.boolean().optional(),
  /**
   * Capture's *Write…* on an empty note ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075): the
   * Item was made for this email, so the sent subject titles it.
   */
  madeForIt: z.boolean().optional(),
});
export type DraftAsked = z.infer<typeof draftAskedSchema>;

/**
 * *Email in a new child…* asking for a draft in a child made with it (issue
 * 1925). **It names the click as `newChildClickId` and sends no `clickId`**, so
 * a Worker from before it, whose `draftAskedSchema` needs `clickId`, refuses
 * the request: an SPA cached across a rollback can never make the draft on
 * the parent instead. Everything else is as `draftAskedSchema`.
 */
export const draftInNewChildAskedSchema = z.object({
  newChildClickId: z.uuid(),
  sourceAccountId: z.string().min(1),
  withClaude: z.boolean().optional(),
  points: z.string().max(DRAFT_POINTS_LIMIT).optional(),
});
export type DraftInNewChildAsked = z.infer<typeof draftInNewChildAskedSchema>;

/** What the draft route accepts: a draft on the Item, or in a new child of it. */
export const draftRequestSchema = z.union([draftAskedSchema, draftInNewChildAskedSchema]);
export type DraftRequest = z.infer<typeof draftRequestSchema>;

/** Where the draft made opens at its source, for the tab opened at the click. */
export const draftMadeSchema = z.object({ link: z.string() });
export type DraftMadeAnswer = z.infer<typeof draftMadeSchema>;

/**
 * Why the source would not make the draft, and whether the Item was put back
 * as it was before the click: not where nothing had changed yet, the source
 * not answering whether the draft started before is still there ("Conversation
 * follow-up: Open, previews, drafts and Check now misbehave on real Gmail and
 * Outlook mailboxes", issue 1720). Absent from a release before it, which
 * always put it back.
 */
export const draftNotMadeSchema = z.object({ error: z.string(), putBack: z.boolean().optional() });
export type DraftNotMadeAnswer = z.infer<typeof draftNotMadeSchema>;
