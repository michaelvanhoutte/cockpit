import { and, eq, isNull } from 'drizzle-orm';
import { uuidv7 } from '@cockpit/shared';
import { CLAUDE_CODE } from '../domain/named-sources.js';
import type { AccountDb } from './client.js';
import { runCommand } from './command-service.js';
import { agents, connectorAccounts } from './schema.js';

/**
 * Retiring an account's Agents ("Retire the agents' dock and routines, keeping
 * what each agent knew", issue 1165): each Agent not yet retired is marked so, and
 * once every Agent of the account is retired, each Claude Code routine connection
 * is disconnected the way Disconnect does it (`disconnect_source_account`), which
 * forgets its credential.
 *
 * **An Agent no longer becomes a remembered sentence** ("Send to Claude: the
 * prompt adds instructions nobody asked for…", issue 2143): Cockpit remembers no
 * sentences, so the mark says `not-kept`. `remembered_sentences` is neither read
 * nor written; what an earlier release converted stays there.
 *
 * **Run by the store after every change has applied, until it has nothing
 * left to do** (`AccountStoreBase`, store.ts), rather than as a change of its
 * own: a change runs once and fails the account's opening when it throws, where
 * this has to be tried again after one that failed. Once done, it finds no Agent
 * and no routine connection, which is two reads.
 *
 * Its failure modes, held by apps/api/tests/integration/accounts/aged-store.test.ts:
 *
 * - **Halfway, and a second run:** each Agent is marked in a transaction of its
 *   own, and only an unmarked Agent is read again - so a re-run marks what is
 *   left, and an Agent already marked is never marked twice.
 * - **A routine connection is disconnected only after its account's Agents
 *   are all retired.** One whose marking throws is left unmarked and logged,
 *   the connection stays connected, and both are tried again next time.
 */

/** What one pass did, for the store to know whether to try again. */
export interface Retired {
  /** Whether every Agent is retired and every routine connection gone - nothing left for a later pass. */
  done: boolean;
}

export function retireAgents(
  db: AccountDb,
  tenantId: string,
  at: () => string,
  mirroring: readonly string[],
): Retired {
  const waiting = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), isNull(agents.retiredAt)))
    .orderBy(agents.position, agents.createdAt)
    .all();

  let everyAgentRetired = true;
  for (const agent of waiting) {
    try {
      retireOne(db, tenantId, agent, at());
    } catch (error) {
      everyAgentRetired = false;
      log('error', 'an Agent could not be retired, and will be tried again', {
        agentId: agent.id,
        cause: whyItFailed(error),
      });
    }
  }
  if (!everyAgentRetired) return { done: false };

  const routines = db
    .select({ id: connectorAccounts.id, workspaceId: connectorAccounts.workspaceId })
    .from(connectorAccounts)
    .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.connectorId, CLAUDE_CODE)))
    .all();
  for (const routine of routines) {
    runCommand(
      db,
      tenantId,
      'disconnect_source_account',
      { commandId: uuidv7(), issuedAt: at(), workspaceId: routine.workspaceId, sourceAccountId: routine.id },
      { mirroring },
    );
    log('info', 'a Claude Code routine connection was disconnected, its Agents retired', { sourceAccountId: routine.id });
  }
  return { done: true };
}

function retireOne(
  db: AccountDb,
  tenantId: string,
  agent: { id: string },
  at: string,
): void {
  db.update(agents)
    .set({ retiredAt: at, retiredAs: 'not-kept' })
    .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agent.id)))
    .run();
}

/**
 * Why a retirement step failed, without the person's words: a failed query's
 * message carries its SQL and parameters - an Agent's template -
 * so only the error's name and the database's own reason are kept.
 */
export function whyItFailed(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const reason = error.cause instanceof Error ? error.cause.message : error.message;
  return `${error.name}: ${reason.split(/\n|Failed query:/)[0]!.trim() || 'no reason given'}`;
}

function log(level: 'info' | 'warn' | 'error', message: string, data: Record<string, string>): void {
  const line = JSON.stringify({ level, message, data });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
}
