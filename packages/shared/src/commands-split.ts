import { z } from 'zod';
import { commandEnvelopeSchema } from './commands.js';
import { DESCRIPTION_MAX_LENGTH, itemTitleSchema } from './domain/item.js';
import { SPLIT_ITEMS_AT_ONCE } from './domain/split.js';

/**
 * The commands Split sends ("Brainstorming: a note holding several ideas can't
 * be taken apart", issue 1828), registered beside `commandSchemas` but kept in
 * an entry point of their own (`@cockpit/shared/split-commands`), outside the
 * package's index, for the reason `commands-combine.ts` gives.
 */

/**
 * split_item — **Split**: the Item named holds the new Items made from it, each
 * one the blocks of a part the dialog drew (`splitBlocksOf`), **in the order
 * the dialog showed them**. Where a new Item goes depends on `placement`
 * (below): beside the original by default, or inside it (`item_children`) and
 * filed on no Panel. Its paragraphs leave the original's description, its
 * Additions and files move to it, and the original keeps everything no part
 * took. A part with no block makes an Item holding its title. The titles are
 * final as sent: no clean-up is queued over them.
 *
 * `originalBlockIds` is the original's own part, in the order shown: the
 * original keeps those paragraphs in that order, and every paragraph must be in
 * a part or in it. Absent from an older tab, the original keeps what no part took,
 * in the note's order.
 *
 * `placement` says where the new Items are made. `inside`, and absent from an older tab, puts each inside the original and
 * files it on no Panel. `beside` makes each where the original is: inside every Item that holds it and on every Panel it is
 * filed on, at the top in the order shown, and in the Inbox where it is in the Inbox.
 *
 * `tidy` asks Claude to tidy the description of every Item of the Split once it is made, the original's included: keeping the
 * meaning, adding nothing, leaving the titles. Absent from an older tab, nothing is tidied.
 *
 * `was` is the description the dialog was drawn from: a Split of words that
 * changed since is refused, as the blocks it names would be other words.
 * Sent twice, it applies once.
 */
export const splitItemSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    was: z.string().max(DESCRIPTION_MAX_LENGTH),
    children: z
      .array(
        z.object({
          itemId: z.uuid(),
          title: itemTitleSchema.min(1),
          blockIds: z.array(z.string().min(1).max(60)).max(1_000),
          /** Sent by a tab from before the title was final as shown, and ignored: no clean-up is queued over a Split's titles. */
          titleTyped: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(SPLIT_ITEMS_AT_ONCE),
    originalBlockIds: z.array(z.string().min(1).max(60)).max(1_000).optional(),
    placement: z.enum(['inside', 'beside']).optional(),
    tidy: z.boolean().optional(),
  })
  .refine((cmd) => new Set(cmd.children.map((child) => child.itemId)).size === cmd.children.length && !cmd.children.some((child) => child.itemId === cmd.itemId), {
    message: 'each new item once, and not the original',
    path: ['children'],
  })
  .refine(
    (cmd) => {
      const named = [...cmd.children.flatMap((child) => child.blockIds), ...(cmd.originalBlockIds ?? [])];
      return new Set(named).size === named.length;
    },
    {
      message: 'each block in one part only',
      path: ['children'],
    },
  );
export type SplitItemCommand = z.infer<typeof splitItemSchema>;

/**
 * unsplit_item — Undo of a Split: the new Items named are dismissed, and what
 * they were made from comes back, in one change. `children` is what the Split
 * moved into each. Undo follows the text, not the place: it applies only while
 * every new Item is undismissed and still holds what Split gave it, wherever it
 * was moved since, inside or beside, so nothing else is touched; `description` is the original's as it was, put
 * back only where the original still reads as the Split left it (`kept`). A tab
 * from before the parent story was removed still sends `keepsStory`, which is
 * dropped unread. Sent twice, it applies once.
 */
export const unsplitItemSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  description: z.string().max(DESCRIPTION_MAX_LENGTH).nullable(),
  kept: z.string().max(DESCRIPTION_MAX_LENGTH).nullable(),
  children: z
    .array(
      z.object({
        itemId: z.uuid(),
        additionIds: z.array(z.uuid()).max(1_000),
        attachmentIds: z.array(z.uuid()).max(1_000),
      }),
    )
    .min(1)
    .max(SPLIT_ITEMS_AT_ONCE),
});
export type UnsplitItemCommand = z.infer<typeof unsplitItemSchema>;

/**
 * tidy_description — Claude's tidy of one Item's description after a Split ("Split: the new Items keep their fragments exactly
 * as cut…", issue 2120), sent by the enrichment job and by nothing else. It writes only while the description is still `was`, what
 * it was when the tidy was queued, so a word typed since, or an Undo, is never written over. `attemptId` is the row of what
 * Cockpit changed that the tidy was queued as, which this settles in the same change as the words. The title is never touched.
 */
export const tidyDescriptionSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  was: z.string().max(DESCRIPTION_MAX_LENGTH).nullable(),
  description: z.string().trim().min(1).max(DESCRIPTION_MAX_LENGTH),
  attemptId: z.uuid(),
  /** What the row of what Cockpit changed says it did, where it is not a tidy: the rewrite *Rewrite* asks for (issue 2160) sends it. */
  said: z.string().max(300).optional(),
});
export type TidyDescriptionCommand = z.infer<typeof tidyDescriptionSchema>;

/**
 * ask_for_a_rewrite: **Rewrite** on the Item's form ("Item form: a description can't be rewritten once words were added
 * at its end…", issue 2160). Answers at once: it opens the row of what Cockpit changed that `attemptId` names, holding the
 * description as it stands, and the route queues the job that has Claude write it again and stores the result only while
 * the description is still that one. Nothing is opened, and `notRewritten` says why, where the description may not be
 * rewritten (`whyNotRewritten`); nothing is opened either where a rewrite of this Item is already under way, so two asks
 * a few seconds apart cost one call. `attemptId` is the tab's own, so it can tell which row is its ask when it reads
 * the history.
 */
export const askForARewriteSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  attemptId: z.uuid(),
});
export type AskForARewriteCommand = z.infer<typeof askForARewriteSchema>;

/**
 * settle_a_rewrite: a rewrite *Rewrite* asked for that leaves the description as it was ("Item form: a description can't be
 * rewritten once words were added at its end…", issue 2160), sent by the enrichment job and by nothing else. It settles the row of
 * what Cockpit changed that `attemptId` names, never one that already says the words were rewritten, and is logged like any
 * change so the stream announces it: a tab waiting on *Rewriting…* reads the row once, and no tab has to ask again and again.
 */
export const settleARewriteSchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  attemptId: z.uuid(),
  status: z.enum(['left-as-is', 'failed']),
  message: z.string().max(1000),
});
export type SettleARewriteCommand = z.infer<typeof settleARewriteSchema>;

export const splitCommandSchemas = {
  split_item: splitItemSchema,
  unsplit_item: unsplitItemSchema,
  tidy_description: tidyDescriptionSchema,
  ask_for_a_rewrite: askForARewriteSchema,
  settle_a_rewrite: settleARewriteSchema,
} as const;
