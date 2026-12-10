import type { CommandName } from '@cockpit/shared';
import { isBoardCommand } from './board.js';
import { isLinkCommand } from './links.js';

/**
 * The changes after which the alarm is armed, moved or cleared: connecting,
 * disconnecting and a Workspace going with its connections ("Check a pulled
 * connector on its cadence through the generic host", issue 891).
 */
export const CHANGES_THE_ALARM: ReadonlySet<CommandName> = new Set<CommandName>([
  'connect_source_account',
  'disconnect_source_account',
  'delete_workspace',
]);

/**
 * The changes a person makes that open or close an Item - the ones a pulled
 * source mirrors (issue 893). `finish_agent_run` among them, since "Agent
 * finished: Done" closes a Gmail Task as marking it done does (issue 944).
 */
export const PERSON_OPENS_OR_CLOSES: ReadonlySet<CommandName> = new Set<CommandName>([
  'set_done',
  'set_dismissed',
  'finish_agent_run',
]);

/**
 * The commands a list that applies all or none may hold ("Whiteboard Panels over
 * MCP", issue 2299): a whiteboard's own commands, its links and free lines, and
 * renaming a Panel. **None of them arms the alarm or reaches a pulled source**,
 * which a rollback could not take back, so a command that does is never accepted
 * here (`change-kinds.test.ts`).
 */
export function acceptedInAllOrNone(name: string): boolean {
  return isBoardCommand(name) || isLinkCommand(name) || name === 'rename_panel';
}
