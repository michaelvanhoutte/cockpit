import { z } from 'zod';
import { isSingleLine } from './item.js';

/**
 * A Panel's stages: the named steps inside In progress that its board draws as
 * columns between To do and Done ("Board view: a Panel has no stages of its
 * own", issue 1894). They belong to a Workspace's stage list, one row each,
 * which a Panel points at; Panels set *Same as* another point at the same
 * list, so an edit from any of them is an edit for all.
 *
 * **A stage's id is permanent**: renaming it keeps it, and deleting it marks it
 * deleted in its list rather than taking it out, so an Item in it can still be
 * named. Ids are made on the device, as a new Item's are.
 */

export const STAGE_NAME_MAX_LENGTH = 40;
/** How many stages a list may hold live at once: more columns than any board has room for. */
export const STAGES_AT_MOST = 20;

export const stageNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(STAGE_NAME_MAX_LENGTH)
  .refine(isSingleLine, { message: 'a stage name is a single line, without tabs or line breaks' });

/** One stage as a list holds it: deleted ones stay, marked, in the place they had. */
export const stageSchema = z.object({
  id: z.string(),
  name: z.string(),
  deleted: z.boolean().default(false),
});
export type Stage = z.infer<typeof stageSchema>;

/**
 * A Workspace's stage list, its stages in board order and its endings (kinds of
 * Done, "Endings: a Panel's stages have no endings to choose from", issue
 * 1955) in the order they were given. An ending is a stage in shape and keeps
 * its id as one does. `endings` is absent only from a copy of the Workspace
 * saved before endings existed; read it through `liveEndings`.
 */
export const stageListSchema = z.object({
  id: z.string(),
  stages: z.array(stageSchema),
  endings: z.array(stageSchema).optional(),
});
export type StageList = z.infer<typeof stageListSchema>;

/** A stage as *Its own stages* sends it: a live one, in the order the list now has. */
export const stageSentSchema = z.object({ id: z.uuid(), name: stageNameSchema });
export type StageSent = z.infer<typeof stageSentSchema>;

/**
 * The endings *Its own stages* sends: live ones, in order, up to the same
 * number and under the same rules as the stages, but possibly none.
 */
export const endingsSentSchema = z
  .array(stageSentSchema)
  .max(STAGES_AT_MOST)
  .refine((endings) => new Set(endings.map((ending) => ending.id)).size === endings.length, {
    message: 'an ending can only be in one place in the list',
  })
  .refine((endings) => clashingStageName(endings) === null, { message: 'two endings have the same name' });

/**
 * What *Stages* in Panel settings says for one Panel: none (one In progress
 * column), a list of its own sent whole, or the same list as another Panel of
 * the Workspace.
 *
 * **`own` names the list it writes.** A Panel editing the list it already has
 * names that list, so a list shared with other Panels changes for all of them;
 * a Panel switching to its own from a shared one names a new id with new stage
 * ids, so the others keep theirs. A stage the list held that `own` leaves out
 * stays in it, marked deleted.
 */
export const panelStagesSchema = z.discriminatedUnion('use', [
  z.object({ use: z.literal('none') }),
  z.object({
    use: z.literal('own'),
    listId: z.uuid(),
    stages: z
      .array(stageSentSchema)
      .min(1)
      .max(STAGES_AT_MOST)
      .refine((stages) => new Set(stages.map((stage) => stage.id)).size === stages.length, {
        message: 'a stage can only be in one place in the list',
      })
      .refine((stages) => clashingStageName(stages) === null, { message: 'two stages have the same name' }),
    /** Left out, the list's endings stay as they are, so a tab that knows none cannot mark them deleted. */
    endings: endingsSentSchema.optional(),
  }),
  z.object({ use: z.literal('same'), panelId: z.uuid() }),
]);
export type PanelStages = z.infer<typeof panelStagesSchema>;

/** The first name two of these stages share, whatever its capitals, or null where each is its own. */
export function clashingStageName(stages: readonly { name: string }[]): string | null {
  const seen = new Set<string>();
  for (const stage of stages) {
    const folded = stage.name.trim().toLowerCase();
    if (seen.has(folded)) return stage.name.trim();
    seen.add(folded);
  }
  return null;
}

/** The stages a list holds live, in order. */
export function liveStages(list: StageList): Stage[] {
  return list.stages.filter((stage) => !stage.deleted);
}

/** The endings a list holds live, in order. */
export function liveEndings(list: StageList): Stage[] {
  return (list.endings ?? []).filter((ending) => !ending.deleted);
}
