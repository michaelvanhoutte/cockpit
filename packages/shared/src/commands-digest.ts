import { z } from 'zod';
import { commandEnvelopeSchema } from './commands.js';
import { digestCategoriesSchema, digestMostSchema, digestOutsideSchema, digestWantsSchema } from './api/digest.js';
import { dashboardNameSchema } from './domain/item.js';
import { storyRatingSchema } from './domain/digest-story.js';

/**
 * The reading digest's commands ("Reading digest: there is nowhere to say what to read…", issue 2445), registered beside
 * `commandSchemas` but kept in an entry point of their own (`@cockpit/shared/digest-commands`), outside the package's
 * index, for the reason `commands-combine.ts` gives: only the API reads them.
 *
 * **Offered only where the digest's switch is set, and never to the guest**: the server refuses them elsewhere
 * (`apps/api/src/accounts/digest.ts`). Names and subjects never travel in them: a newsletter is named by its id.
 */

/**
 * Where the stories go: a Panel of items that is there (`existing`), a new Panel on a Dashboard that is there (`new`), or a
 * new Panel on a new Dashboard (`new-dashboard`). A new Panel is named *Digest*, or *Digest 2* where that is taken; a new
 * Dashboard's own first Panel is the one used, and renamed.
 */
export const digestPanelSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), panelId: z.uuid() }),
  z.object({ kind: z.literal('new'), panelId: z.uuid(), dashboardId: z.string() }),
  z.object({ kind: z.literal('new-dashboard'), panelId: z.uuid(), dashboardId: z.uuid(), dashboardName: dashboardNameSchema }),
]);
export type DigestPanelChoiceCommand = z.infer<typeof digestPanelSchema>;

/**
 * turn_on_digest - everything the digest is, and where it goes, in one command: it is stored whole or not at all. Refused
 * with no words, no newsletter added, or a Panel that is not a Panel of items in this Workspace. Sent twice it is one digest
 * and one Panel. `timeZone` is the device's, which the morning is counted in.
 */
export const turnOnDigestSchema = commandEnvelopeSchema.extend({
  wants: digestWantsSchema,
  most: digestMostSchema,
  outside: digestOutsideSchema,
  categories: digestCategoriesSchema,
  timeZone: z.string().min(1).max(100),
  panel: digestPanelSchema,
});
export type TurnOnDigestCommand = z.infer<typeof turnOnDigestSchema>;

/**
 * set_digest_settings - only the settings that changed travel, so a second tab's change to another is not written over.
 * `outside` is never kept above `most`: lowering `most` below it lowers both. `panel` is *Make Panel* or another Panel.
 */
export const setDigestSettingsSchema = commandEnvelopeSchema
  .extend({
    wants: digestWantsSchema.optional(),
    most: digestMostSchema.optional(),
    outside: digestOutsideSchema.optional(),
    categories: digestCategoriesSchema.optional(),
    timeZone: z.string().min(1).max(100).optional(),
    panel: digestPanelSchema.optional(),
  })
  .refine(
    (one) => [one.wants, one.most, one.outside, one.categories, one.timeZone, one.panel].some((value) => value !== undefined),
    { message: 'Say what changed' },
  );
export type SetDigestSettingsCommand = z.infer<typeof setDigestSettingsSchema>;

/** turn_off_digest - off, and everything it holds kept. Turning it on again is `turn_on_digest`. */
export const turnOffDigestSchema = commandEnvelopeSchema;
export type TurnOffDigestCommand = z.infer<typeof turnOffDigestSchema>;

/** set_newsletter_read - one newsletter added to what is read, or taken off it. By its id: no name is sent or logged. */
export const setNewsletterReadSchema = commandEnvelopeSchema.extend({
  sourceId: z.uuid(),
  read: z.boolean(),
});
export type SetNewsletterReadCommand = z.infer<typeof setNewsletterReadSchema>;

/**
 * rate_story - a thumb on the story behind an Item ("Reading digest: thumbs up is the only quick way to mark a story read, and it
 * teaches too much", issue 2501): `up`, `down`, or `null` for none. **Up and its Done, down and its dismissal, are one transaction,
 * and so is each Undo**, which is this command with the thumb there was before and `reopens` or `bringsBack` given: either one, false included, says it is an Undo and no press. Pressing the thumb
 * that is on sends `null`. Only a person's own press sends it: no connected app, tool or widget has it. It carries the Item's id and
 * the thumb, never a title. Refused for an Item that is no story of this Workspace's digest.
 */
export const rateStorySchema = commandEnvelopeSchema.extend({
  itemId: z.uuid(),
  rating: storyRatingSchema.nullable(),
  /** The Undo of a down: the dismissal it made is taken back with it. */
  bringsBack: z.boolean().optional(),
  /** The Undo of an up: the Done it made is taken back with it; false where the Item was finished before the up. */
  reopens: z.boolean().optional(),
  /** As on `set_done`: the stage the Item left from, which its Undo puts it back at. */
  stageId: z.uuid().optional(),
  /** As on `set_dismissed` and `set_done`: the run the change being undone ended. */
  reopensRunId: z.uuid().optional(),
});
export type RateStoryCommand = z.infer<typeof rateStorySchema>;

export const digestCommandSchemas = {
  turn_on_digest: turnOnDigestSchema,
  set_digest_settings: setDigestSettingsSchema,
  turn_off_digest: turnOffDigestSchema,
  set_newsletter_read: setNewsletterReadSchema,
  rate_story: rateStorySchema,
} as const;
