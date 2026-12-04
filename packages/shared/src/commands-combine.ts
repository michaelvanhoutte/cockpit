import { z } from 'zod';
import { commandEnvelopeSchema, filedHowSchema, leaveSchema } from './commands.js';
import { CHILDREN_ADDED_AT_ONCE } from './domain/item-children.js';
import { itemDescriptionSchema, itemTitleSchema } from './domain/item.js';
import { panelNameSchema } from './domain/panel.js';

/**
 * The commands Combine sends ("Brainstorming: related loose notes can't be
 * brought together", issue 1826), registered beside `commandSchemas` but kept
 * in an entry point of their own (`@cockpit/shared/combine-commands`), outside
 * the package's index, so the app does not carry their schemas in its initial
 * bundle: the API mounts them, and the app only needs their types.
 */

/**
 * merge_items — several Items replaced by one new Item ("Brainstorming: related
 * loose notes can't be brought together", issue 1826): **Combine ▸ Merge**.
 * `itemId` is the new Item, its title and description as the dialog stitched
 * them (Claude writes them in a later issue), stored as a capture is: its own
 * until you edit it. Every original's captured words become Additions on it,
 * their attachments move to it, it is filed wherever any of them was, and the
 * originals are dismissed as merged into it. An Item from a source is refused.
 * `unmerge_items` reverses all of it.
 *
 * **`into` merges into that Item itself** ("Merge: an Item merged into
 * another…", issue 2090): nothing is made. The others are dismissed as merged
 * into it; their words become Additions on it, their files move to it and their
 * children go inside it, each marked with the Item it came from, and nothing of
 * it is replaced. The choice is recorded against it ("Inbox filing suggestions:
 * Cockpit learns only from Panel filings", issue 2038). This release sends
 * `itemId` as `into` and no title or description; a tab of the release before
 * sends a new `itemId` and both, which are then read by nothing. `rewrite`,
 * sent only by the File… window's tickbox, asks for the rewrite *Rewrite* on the
 * form asks for, of its description as it stands with their words at the end
 * ("Merge into an Item: a ticked rewrite is skipped without a word…", issue
 * 2161): the merge opens the row of what Cockpit changed that `attemptId` names,
 * so the tab can tell how it ended, and answers `notRewritten` instead where the
 * description may not be rewritten. A tab of the release before sends no
 * `attemptId`, and the Worker makes one. Combine names no `into`, and makes a new
 * Item as above.
 */
export const mergeItemsSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    originalIds: z.array(z.uuid()).min(2).max(CHILDREN_ADDED_AT_ONCE),
    title: itemTitleSchema.min(1).optional(),
    description: itemDescriptionSchema.min(1).optional(),
    into: z.uuid().optional(),
    rewrite: z.boolean().optional(),
    attemptId: z.uuid().optional(),
    /** How a merge into an Item was made, where it files a note out of the Inbox; absent is unknown. */
    how: filedHowSchema.optional(),
  })
  .refine((cmd) => eachOnce(cmd.originalIds, cmd.itemId === cmd.into ? undefined : cmd.itemId), {
    message: 'each item once, and not the new one',
    path: ['originalIds'],
  })
  .refine((cmd) => cmd.into === undefined || cmd.originalIds.includes(cmd.into), { message: 'the item merged into is one of the originals', path: ['into'] })
  .refine((cmd) => cmd.into !== undefined || (cmd.title !== undefined && cmd.description !== undefined), {
    message: 'a new Item needs a title and a description',
    path: ['title'],
  })
  .refine((cmd) => cmd.into !== undefined || cmd.rewrite === undefined, { message: 'only a merge into an Item asks for a rewrite', path: ['rewrite'] })
  .refine((cmd) => cmd.attemptId === undefined || cmd.rewrite === true, { message: 'only a merge that asks for a rewrite names its row', path: ['attemptId'] });
export type MergeItemsCommand = z.infer<typeof mergeItemsSchema>;

/**
 * unmerge_items — a Merge undone, in one change ("Brainstorming: related loose notes can't be brought together", issue 1826): the originals
 * named come back where they were, their files and words with them, and the
 * Item they were merged into is dismissed. `originalIds` is what the Merge
 * took, which the store checks against the trail on each row, so one never
 * merged into this Item is left alone. Sent twice, it applies once.
 *
 * A Merge into an Item (`into`, issue 2090) is undone the other way: the
 * originals come back, and the Item keeps everything but the Additions, files
 * and child links marked as theirs, and a description Claude rewrote for the
 * Merge while it is still that rewrite, then their words where they still stand
 * at its end. The Worker tells the two kinds apart
 * itself, by whether `itemId` was made by that Merge; a tab of the release
 * before names the new Item it never made, which reads as the Item merged into.
 */
export const unmergeItemsSchema = commandEnvelopeSchema
  .extend({
    itemId: z.uuid(),
    originalIds: z.array(z.uuid()).min(1).max(CHILDREN_ADDED_AT_ONCE),
  })
  .refine((cmd) => eachOnce(cmd.originalIds), { message: 'each item once', path: ['originalIds'] });
export type UnmergeItemsCommand = z.infer<typeof unmergeItemsSchema>;

/**
 * Combine made from an opened whiteboard ("Brainstorming: cards on the
 * whiteboard can't be nested, combined or moved between boxes", issue 1830):
 * the whiteboard Panel and the id the new parent's card is made with. Where the
 * first Item has a card on that board, the new parent gets a card at its spot,
 * in its box, and the cards of the Items it now holds come off that board,
 * since the parent's card unfolds to them; where the first has none, or the
 * parent lands in the Inbox, which no board holds, nothing is placed. A tab of
 * the release before names the Dashboard instead of the Panel, and nothing is
 * placed for it ("Whiteboard Panels: the whiteboard is a pane every Dashboard
 * carries…", issue 1917).
 */
const onBoardSchema = z.object({ panelId: z.uuid().optional(), dashboardId: z.string().optional(), cardId: z.uuid() });

/**
 * combine_under_new_parent — **Combine ▸ Combine under a new parent** (issue
 * 1826): a new Item holds them, each leaving the Panels and parents `leaves`
 * names (issue 1876), and the new Item is placed where the first Item is ("Brainstorming: a Panel is an Item nobody can
 * open", issue 1846). With `panelId` it is filed on that Panel, the one the
 * first Item was on, as a row there; without, it goes inside the Item the
 * first Item is inside, which the store finds itself, or else it is filed
 * nowhere and stays in the Inbox holding them. `description` is what the
 * person typed under *Anything to add?*, or null; Claude writes
 * neither a title nor a description for it. A tab from before
 * the parent story was removed may still send other words there, kept as sent.
 * `parentId` is the new Item. `dashboardId` is sent as null and read by nothing: a tab of the
 * release before sends the Dashboard it had open, which made a new Panel then
 * and makes nothing different now, and a Worker of that release, met during a
 * rollout, still requires the field.
 */
export const combineUnderNewParentSchema = commandEnvelopeSchema
  .extend({
    parentId: z.uuid(),
    title: panelNameSchema,
    description: itemDescriptionSchema.nullable(),
    childIds: z.array(z.uuid()).min(2).max(CHILDREN_ADDED_AT_ONCE),
    panelId: z.uuid().nullable(),
    dashboardId: z.string().nullable(),
    onBoard: onBoardSchema.optional(),
    /**
     * What each Item leaves where it moves, as `put_inside` names it ("Panels: Items put inside a parent stay where
     * they were", issue 1876): the Panels or parents it comes out of. A tab of the release before sends none, which
     * leaves nothing.
     */
    leaves: z.array(leaveSchema).max(CHILDREN_ADDED_AT_ONCE * 4).optional(),
  })
  .refine((cmd) => eachOnce(cmd.childIds, cmd.parentId), { message: 'each item once, and not the new parent', path: ['childIds'] })
  .refine((cmd) => (cmd.leaves ?? []).every((leave) => cmd.childIds.includes(leave.itemId)), {
    message: 'only an Item put inside leaves anything',
    path: ['leaves'],
  })
  .refine((cmd) => cmd.panelId === null || cmd.dashboardId === null, {
    message: 'a Panel or a Dashboard, not both',
    path: ['panelId'],
  });
export type CombineUnderNewParentCommand = z.infer<typeof combineUnderNewParentSchema>;

/** Whether no id is listed twice, and none is `besides`: what Combine's lists of Items hold to. */
const eachOnce = (ids: readonly string[], besides?: string) => new Set(ids).size === ids.length && !ids.includes(besides ?? '');

export const combineCommandSchemas = {
  merge_items: mergeItemsSchema,
  unmerge_items: unmergeItemsSchema,
  combine_under_new_parent: combineUnderNewParentSchema,
} as const;
