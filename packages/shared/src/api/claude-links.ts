import { z } from 'zod';
import { claudeStartSchema, startPickSchema } from '../domain/claude-start.js';

/**
 * Asking for the address a Claude session opens each of an Item's files at,
 * without signing in ("Send an item to Cowork or Claude Code with its prompt
 * reviewed first", issue 1159): the review window puts them in the prompt
 * before anything is sent. Each address works for an hour, as an Agent's do.
 */
export const attachmentLinksRequestSchema = z.object({
  attachmentIds: z.array(z.uuid()).max(50),
});
export type AttachmentLinksRequest = z.infer<typeof attachmentLinksRequestSchema>;

export const attachmentLinksSchema = z.object({
  /** By attachment id. Absent where Cockpit cannot make a link at all, so the prompt names the file instead. */
  links: z.record(z.string(), z.url()),
});
export type AttachmentLinks = z.infer<typeof attachmentLinksSchema>;

/**
 * What the send window opens on ("Send to Claude: the prompt adds instructions
 * nobody asked for…", issue 2143): the Item restated, and the address of each of
 * its files, in one request. `restated` is null wherever Claude could not be
 * asked, and the window then uses the Item's own words.
 *
 * **It also answers the account's starts and the Item's latest send** ("Send to
 * Claude: a way of starting used on every send has to be typed every time…", issue
 * 2144): every live start with how many sends used it, for both destinations (the
 * window shows the chosen one's), and `lastSend`, null where the Item was never
 * sent, otherwise the start its latest send used (null for none), which is the one
 * the window opens with on again.
 *
 * **And Cockpit's pick** ("Send to Claude: a saved start has to be switched on by hand
 * on every Item…", issue 2145): the start the same call that restated the Item chose,
 * with why, null for none. Only a start that opens in Code is ever picked, since the
 * window opens on Code, and never for an Item that has been sent before.
 */
export const sendPlanSchema = z.object({
  restated: z.string().nullable(),
  links: attachmentLinksSchema.shape.links,
  starts: z.array(claudeStartSchema),
  lastSend: z.object({ startId: z.uuid().nullable() }).nullable(),
  pick: startPickSchema.nullable(),
});
export type SendPlan = z.infer<typeof sendPlanSchema>;

/**
 * What a send may offer after the link opened ("Send to Claude: a way of starting
 * used on every send has to be typed every time…", issue 2144): to keep the line
 * typed above the Item's words as a start, because an earlier send asked the same.
 * `line` is the latest wording, `label` the ask's one word, and `runIds` the two
 * sends (the earlier first) that Yes or No answers. Null where there is nothing to
 * offer, whatever the reason: the first send of an ask, a send with a start on or
 * no typed line, a pair already answered, a label that could not be had.
 */
export const claudeOfferSchema = z.object({
  offer: z
    .object({
      label: z.string(),
      line: z.string(),
      runIds: z.tuple([z.uuid(), z.uuid()]),
    })
    .nullable(),
});
export type ClaudeOffer = z.infer<typeof claudeOfferSchema>;
