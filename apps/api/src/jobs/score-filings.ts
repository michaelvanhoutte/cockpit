import type { FiledHow, FilingSuggestion } from '@cockpit/shared';
import type { Env } from '../env.js';
import { openAccount } from '../accounts/index.js';
import type { NoteToReplay } from '../accounts/repo.js';
import { aiFor } from '../ai/index.js';
import { EMBEDDING_MODEL } from '../embeddings/index.js';
import { environmentOf, noClaudeKeyBecause } from '../gateway/environment.js';
import { workOutFilings } from './filing-step.js';

/**
 * Replaying the filing suggestion on notes that were filed, to score it
 * ("Inbox filing suggestions: there is no way to tell how often the suggestion
 * is right", issue 2107). The operator's route is the adapter; `pnpm
 * filings:score` is its only caller and does the scoring.
 *
 * **It writes nothing to the account.** Every read here is a read, the model's
 * answer is handed back rather than stored, and the guest's daily allowance is
 * not touched (`admitCall` writes one). It spends the engineer's own key, once
 * a note, which is why the route that reaches it answers on a local Worker
 * only.
 */

/** The most notes one request replays: the route's bound, named here for the command to share. */
export const NOTES_PER_REQUEST = 10;

/** The most notes one run may ask for. */
export const MOST_NOTES_PER_RUN = 500;

/** This Worker is staging or production, where nothing here may run. */
export class NotALocalWorkerError extends Error {
  constructor() {
    super('scoring runs only on a local Worker: it spends model calls on demand');
    this.name = 'NotALocalWorkerError';
  }
}

/** This environment has no Claude key it may spend. */
export class CannotSuggestError extends Error {
  constructor(why: string) {
    super(`nothing can be suggested here: ${why}`);
    this.name = 'CannotSuggestError';
  }
}

/** One way to file a note as the replay was answered, with its target named. */
export interface SuggestionScored {
  kind: FilingSuggestion['kind'];
  targetId: string;
  targetName: string;
  reason: string;
  sureness: FilingSuggestion['sureness'];
}

/** What one note's replay answers. */
export type NoteReplayed =
  | {
      itemId: string;
      status: 'scored';
      workspaceId: string;
      workspace: string;
      note: string;
      decidedAt: string;
      /** How the first filing was made, or null where it was not said. */
      how: FiledHow | null;
      suggestions: SuggestionScored[];
      /** What Claude answered before the job's rules made it the list above. */
      claudeSaid: SuggestionScored[];
      /** The lookup's ranking, each Panel with its share of the vote. */
      lookup: { targetId: string; targetName: string; share: number }[];
      sitsNow: {
        panels: { id: string; name: string }[];
        inside: { id: string; title: string }[];
        mergedInto: { id: string; title: string } | null;
      };
    }
  | { itemId: string; status: 'not-scored'; why: string };

function onlyOnALocalWorker(env: Env): void {
  if (environmentOf(env) !== 'local') throw new NotALocalWorkerError();
}

/** The last `count` first filings of the account, newest first. */
export async function notesToScore(env: Env, accountName: string, count: number) {
  onlyOnALocalWorker(env);
  const account = await openAccount(env, accountName);
  return account.firstFilings(count);
}

/**
 * Replays the suggestion for each note, as of the moment it was first filed,
 * through the live job's own step (`workOutFilings`), and says where each sits
 * now. **A call that fails, or answers outside the schema, marks that note "not
 * scored"** and never a miss, so a flaky key does not read as a worse
 * suggestion: the live job would retry it, and show Claude's answer once one
 * comes.
 */
export async function replayNotes(env: Env, accountName: string, itemIds: readonly string[]): Promise<NoteReplayed[]> {
  onlyOnALocalWorker(env);
  const ai = aiFor(env);
  if (!ai) throw new CannotSuggestError(noClaudeKeyBecause(env));
  const account = await openAccount(env, accountName);

  const replayed: NoteReplayed[] = [];
  for (const itemId of itemIds) {
    const note = await account.noteToReplay(itemId);
    if (!note) {
      replayed.push({ itemId, status: 'not-scored', why: 'the note, its filing or its Workspace is no longer in the account' });
      continue;
    }
    const context = await account.filingContext(note.id, note.workspaceId, EMBEDDING_MODEL, note.decidedAt);
    const names = new Map<string, string>([
      ...context.panels.map((panel): [string, string] => [panel.id, panel.name]),
      ...context.items.map((item): [string, string] => [item.id, item.title]),
    ]);
    const named = (list: readonly FilingSuggestion[]): SuggestionScored[] =>
      list.map((one) => {
        const targetId = one.kind === 'panel' ? one.panelId : one.itemId;
        return { kind: one.kind, targetId, targetName: names.get(targetId) ?? targetId, reason: one.reason, sureness: one.sureness };
      });
    const lookup = context.lookup.map((vote) => ({ targetId: vote.panelId, targetName: names.get(vote.panelId) ?? vote.panelId, share: vote.share }));
    // Nothing to file it on or under: the live job stores an empty list without a call, and so does the replay.
    if (context.panels.length === 0 && context.items.length === 0) {
      replayed.push(replayedAs(note, [], [], lookup));
      continue;
    }
    const worked = await workOutFilings(context, () => ai.suggestFilings(note, context, { accountName, itemId: note.id, triggeredBy: 'filing-scored' }));
    replayed.push(worked.answered ? replayedAs(note, named(worked.suggestions), named(worked.claudeSaid), lookup) : { itemId, status: 'not-scored', why: worked.why });
  }
  return replayed;
}

function replayedAs(note: NoteToReplay, suggestions: SuggestionScored[], claudeSaid: SuggestionScored[], lookup: Extract<NoteReplayed, { status: 'scored' }>['lookup']): NoteReplayed {
  return {
    itemId: note.id,
    status: 'scored',
    workspaceId: note.workspaceId,
    workspace: note.workspaceName,
    note: note.capturedMessage,
    decidedAt: note.decidedAt,
    how: note.how,
    suggestions,
    claudeSaid,
    lookup,
    sitsNow: note.sitsNow,
  };
}
