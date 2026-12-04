import { z } from 'zod';
import { commandEnvelopeSchema } from './commands.js';
import { CHILDREN_ADDED_AT_ONCE } from './domain/item-children.js';
import { DESCRIPTION_MAX_LENGTH } from './domain/item.js';

/**
 * The commands a parent's story once sent, and the one a Merge's description
 * still uses, registered beside `commandSchemas` but kept in an entry point of
 * their own (`@cockpit/shared/story-commands`), outside the package's index,
 * for the reason `commands-combine.ts` gives: the API mounts the schemas, the
 * app only needs their types.
 *
 * The parent story was removed ("Parent story: Claude rewrites a parent's description from its children…", issue 2084): a
 * parent's description is only what was written, or what Claude cleaned up when
 * it was captured. **The four commands below are retired**: a tab on an older
 * release still sends them, and each is accepted and changes nothing, so the tab
 * needs a reload and not an error. They are kept for as long as such a tab can
 * be open.
 */

/** set_keeps_story - retired: *Keep its story up to date* no longer exists. Accepted, nothing applied. */
export const setKeepsStorySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  keepsStory: z.boolean(),
});
export type SetKeepsStoryCommand = z.infer<typeof setKeepsStorySchema>;

/** rewrite_story - retired: *Rewrite from its children* no longer exists. Accepted, nothing applied or queued. */
export const rewriteStorySchema = commandEnvelopeSchema.extend({ itemId: z.uuid() });
export type RewriteStoryCommand = z.infer<typeof rewriteStorySchema>;

/** use_story - retired: there is no Review to answer. Accepted, nothing applied. */
export const useStorySchema = commandEnvelopeSchema.extend({ itemId: z.uuid(), story: z.string().max(DESCRIPTION_MAX_LENGTH) });
export type UseStoryCommand = z.infer<typeof useStorySchema>;

/** keep_my_story - retired: there is no Review to answer. Accepted, nothing applied. */
export const keepMyStorySchema = commandEnvelopeSchema.extend({ itemId: z.uuid(), story: z.string().max(DESCRIPTION_MAX_LENGTH) });
export type KeepMyStoryCommand = z.infer<typeof keepMyStorySchema>;

/**
 * propose_story - Claude's description for what a Merge made ("Faithful text",
 * issue 2042), sent by the enrichment job. Replaces the description while it is
 * still Claude's, and is dropped once it is yours: no Review is held.
 *
 * `asked` is a rewrite the tickbox of *Merge into an Item* asked for ("Merge: an Item merged into another…", issue
 * 2090): it replaces the description, yours or not, only while it is still `replacing`, the one it had when the Merge
 * was made, and while one of `mergedIds` is still merged into it. Logged with the change, it is what Undo of that Merge
 * puts back while the description is still this rewrite. Sent only by a job queued before such a Merge asked for
 * *Rewrite*'s own job instead ("Merge into an Item: a ticked rewrite is skipped without a word…", issue 2161).
 */
export const proposeStorySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  story: z.string().trim().min(1).max(DESCRIPTION_MAX_LENGTH),
  asked: z
    .object({
      replacing: z.string().max(DESCRIPTION_MAX_LENGTH).nullable(),
      mergedIds: z.array(z.uuid()).min(1).max(CHILDREN_ADDED_AT_ONCE),
    })
    .optional(),
});
export type ProposeStoryCommand = z.infer<typeof proposeStorySchema>;

/**
 * remember_sentence, edit_remembered_sentence, delete_remembered_sentence - retired
 * ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2143):
 * Cockpit no longer remembers sentences, so none is kept, reworded or forgotten. A
 * tab on an older release still sends them, and each is accepted and changes
 * nothing, so the tab needs a reload and not an error. `remembered_sentences` is
 * left in place, unread and unwritten. Registered here, beside the other retired
 * commands, so the app does not carry them.
 */
export const retiredSentenceSchema = commandEnvelopeSchema;
export type RetiredSentenceCommand = z.infer<typeof retiredSentenceSchema>;

export const storyCommandSchemas = {
  remember_sentence: retiredSentenceSchema,
  edit_remembered_sentence: retiredSentenceSchema,
  delete_remembered_sentence: retiredSentenceSchema,
  set_keeps_story: setKeepsStorySchema,
  rewrite_story: rewriteStorySchema,
  use_story: useStorySchema,
  keep_my_story: keepMyStorySchema,
  propose_story: proposeStorySchema,
} as const;
