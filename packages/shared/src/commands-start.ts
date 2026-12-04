import { z } from 'zod';
import { commandEnvelopeSchema } from './commands.js';
import { claudeDestinationSchema } from './domain/claude-send.js';
import { CLAUDE_ASK_LABEL_LIMIT, CLAUDE_START_LIMIT } from './domain/claude-start.js';

/**
 * The commands that answer the offer to keep a start ("Send to Claude: a way of
 * starting used on every send has to be typed every time…", issue 2144),
 * registered beside `commandSchemas` but kept in an entry point of their own
 * (`@cockpit/shared/start-commands`), outside the package's index, for the reason
 * `commands-combine.ts` gives: only the API reads them.
 */

/**
 * save_claude_start - **Yes** on the offer: the line typed on two sends that asked
 * the same is kept as a start, named by the ask's label and opening in
 * `destination`. `runIds` are the sends the offer was about (the earlier first),
 * and both are marked answered, so the pair is never offered again.
 *
 * **Sent twice, or by two tabs, it is one start**: once every send it names is
 * answered, nothing is kept. A line that begins with `/` is refused, and one that
 * is empty or too long (`startRefusal`, checked again where it is kept). Never
 * written by Cockpit: the line is the person's own.
 *
 * **With no `runIds` and a `startId` that names a live start, it is *Change it***
 * ("Send to Claude: a saved start has to be switched on by hand on every Item…",
 * issue 2145): the start keeps its name and destination and takes the line as its
 * own. Sent twice it is one change; where no live start has that id it is refused.
 * With `runIds` and a `startId` that is already a start, it changes nothing: the
 * offer it answers was answered once.
 */
export const saveClaudeStartSchema = commandEnvelopeSchema.extend({
  startId: z.uuid(),
  label: z.string().trim().min(1).max(CLAUDE_ASK_LABEL_LIMIT),
  line: z.string().max(CLAUDE_START_LIMIT * 2),
  destination: claudeDestinationSchema,
  runIds: z.array(z.uuid()).max(2),
});
export type SaveClaudeStartCommand = z.infer<typeof saveClaudeStartSchema>;

/**
 * decline_claude_start - **No** on the offer: the sends it was about are marked
 * answered, so that pair is not offered again. A later send that asks the same is
 * a new pair with the sends after it.
 */
export const declineClaudeStartSchema = commandEnvelopeSchema.extend({
  runIds: z.array(z.uuid()).min(1).max(2),
});
export type DeclineClaudeStartCommand = z.infer<typeof declineClaudeStartSchema>;

export const startCommandSchemas = {
  save_claude_start: saveClaudeStartSchema,
  decline_claude_start: declineClaudeStartSchema,
} as const;
