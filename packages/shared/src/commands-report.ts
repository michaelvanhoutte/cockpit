import { z } from 'zod';
import { NEEDS_YOU_WITHOUT_A_QUESTION, commandEnvelopeSchema, reportSaysWhatItNeeds } from './commands.js';
import { CLAUDE_FOLDER_LIMIT, claudeFolderRefusal } from './domain/claude-folder.js';
import {
  CLAUDE_DROP_OUTCOMES,
  CLAUDE_REPORT_STAGES,
  REPORT_NOTE_LIMIT,
  claudeResultLink,
  claudeSessionLink,
} from './domain/claude-send.js';

/**
 * The command the `report_run` MCP tool sends ("Send to Claude: a finished or
 * dropped task never reaches the Item", issue 2142), registered beside
 * `commandSchemas` but kept in an entry point of its own
 * (`@cockpit/shared/report-commands`), outside the package's index, for the
 * reason `commands-combine.ts` gives.
 */

/**
 * report_claude_run — Cowork or Claude Code saying how a Run it was sent
 * stands ("Follow on the row what Claude reports back", issue 1160). Sent by
 * the MCP tool alone, never posted as JSON: the Run's own Workspace is found
 * from the Run, so `workspaceId` here is not read. It changes the Run (its
 * stage, the two links, the note and the conversation) and the Item's status as
 * below, and a link that is not safe to open is refused
 * (`claudeSessionLink`, `claudeResultLink`).
 *
 * **A report names its Run by `runId`, by `conversationId`, or both** ("Send to
 * Claude: a finished or dropped task never reaches the Item", issue 2142): the
 * first report, *On it*, names both and the Run keeps the conversation id; every
 * later one names the conversation alone, which a long session still holds when
 * the run id has been summarised away. **The Item follows the Run in the same
 * write**: *On it* starts a To do Item, *Done* finishes it, and *Dropped* puts
 * it back to To do, or, with `outcome` `not_doing`, closes it as the kind of
 * Done `ending` names (by name), or plain Done where its Panels have none or the Item is inside another.
 * *Done* and *Dropped* end the Run.
 *
 * **`folder`, on *On it*, is where the session works** ("Send to Claude: every
 * send asks for a folder path: open a start in the repository its last session
 * reported", issue 2146): an absolute path of at most 1,000 characters with no
 * control, invisible or direction-changing character, no `.` or `..` segment and
 * not a network share (`claudeFolderRefusal`), cut back from a Claude Code worktree
 * to its repository (`repositoryOf`) and kept on the start the Run's send used, in
 * the same write as the Run. A later stage's folder is not read.
 */
export const reportClaudeRunSchema = commandEnvelopeSchema
  .extend({
    runId: z.uuid().optional(),
    conversationId: z.uuid().optional(),
    stage: z.enum(CLAUDE_REPORT_STAGES),
    outcome: z.enum(CLAUDE_DROP_OUTCOMES).optional(),
    ending: z.string().trim().min(1).max(200).optional(),
    folder: z.string().max(CLAUDE_FOLDER_LIMIT).optional(),
    sessionUrl: z
      .string()
      .refine((value) => claudeSessionLink(value) !== null)
      .optional(),
    resultUrl: z
      .string()
      .refine((value) => claudeResultLink(value) !== null)
      .optional(),
    note: z.string().max(REPORT_NOTE_LIMIT).optional(),
  })
  .refine((cmd) => cmd.runId !== undefined || cmd.conversationId !== undefined, {
    message: 'a report names its run, its conversation, or both',
    path: ['conversationId'],
  })
  .refine((cmd) => cmd.stage !== 'on_it' || cmd.folder === undefined || cmd.folder.trim() === '' || claudeFolderRefusal(cmd.folder) === null, {
    message: 'a folder is the absolute path of where the session works',
    path: ['folder'],
  })
  .refine(reportSaysWhatItNeeds, { message: NEEDS_YOU_WITHOUT_A_QUESTION, path: ['note'] });
export type ReportClaudeRunCommand = z.infer<typeof reportClaudeRunSchema>;

export const reportCommandSchemas = {
  report_claude_run: reportClaudeRunSchema,
} as const;
