import type { FilingSuggestion } from '@cockpit/shared';
import type { FilingContext } from '../accounts/repo.js';
import type { FilingsRead } from '../ai/index.js';
import { guessFromLookup, settleFilings } from '../domain/filing-suggestions.js';

/**
 * The filing suggestion's step, run by the live job and by the scoring
 * command's replay alike so the replay scores what the Inbox shows ("Inbox
 * filing suggestions: the suggestion ignores where similar notes sit and what
 * Panels hold", issue 2128): Claude's answer with the job's rules applied
 * (`settleFilings`), or, where the call failed or answered outside the schema,
 * why, with the lookup's own ranking as Guesses (`guessFromLookup`), empty
 * where the note has no reading.
 */
export type FilingsWorkedOut =
  | { answered: true; suggestions: FilingSuggestion[]; claudeSaid: FilingSuggestion[] }
  | { answered: false; why: string; error: unknown; guess: FilingSuggestion[] };

export async function workOutFilings(context: Pick<FilingContext, 'lookup' | 'panels'>, ask: () => Promise<FilingsRead>): Promise<FilingsWorkedOut> {
  let read: FilingsRead;
  try {
    read = await ask();
  } catch (error) {
    return { answered: false, why: `the call failed: ${error instanceof Error ? error.message : String(error)}`, error, guess: guessFromLookup(context.lookup) };
  }
  if ('discarded' in read) {
    const why = `the answer was not usable: ${read.discarded}`;
    return { answered: false, why, error: new Error(why), guess: guessFromLookup(context.lookup) };
  }
  return { answered: true, suggestions: settleFilings(read.suggestions, context.lookup, context.panels), claudeSaid: read.suggestions };
}
