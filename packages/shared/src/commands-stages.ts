import { z } from 'zod';
import { commandEnvelopeSchema } from './commands.js';
import { panelStagesSchema } from './domain/stages.js';

/**
 * The command *Stages* in Panel settings sends ("Board view: a Panel has no
 * stages of its own", issue 1894), registered beside `commandSchemas` but kept
 * in an entry point of its own (`@cockpit/shared/stages-commands`), outside the
 * package's index, for the reason `commands-combine.ts` gives.
 */

/**
 * set_panel_stages — a Panel of items' or a Filter's stages: none, a list of
 * its own sent whole, or the same list as another Panel of the Workspace
 * (`panelStagesSchema`). A later save replaces the
 * list whole, the later write winning, as a Panel's sort does.
 */
export const setPanelStagesSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  stages: panelStagesSchema,
  /**
   * The filings the save takes off ("One flow per Item: an Item can sit on two
   * boards with different stages", issue 1992): an Item filed on this Panel and
   * on another of a different list, where the save gives this Panel a list the
   * other does not follow. Each names the other Panel, which the Item leaves.
   * A save that would leave an Item on two lists without naming it is refused.
   */
  takesOff: z.array(z.object({ itemId: z.uuid(), panelId: z.uuid() })).max(1000).optional(),
});
export type SetPanelStagesCommand = z.infer<typeof setPanelStagesSchema>;

export const stageCommandSchemas = {
  set_panel_stages: setPanelStagesSchema,
} as const;
