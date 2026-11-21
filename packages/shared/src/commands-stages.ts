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
 * (`panelStagesSchema`). Refused on a Panel of text. A later save replaces the
 * list whole, the later write winning, as a Panel's sort does.
 */
export const setPanelStagesSchema = commandEnvelopeSchema.extend({
  panelId: z.uuid(),
  stages: panelStagesSchema,
});
export type SetPanelStagesCommand = z.infer<typeof setPanelStagesSchema>;

export const stageCommandSchemas = {
  set_panel_stages: setPanelStagesSchema,
} as const;
