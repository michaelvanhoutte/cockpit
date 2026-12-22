import { DIGEST_SUGGESTED_SECONDS, type SuggestedDigestPlaces } from '@cockpit/shared/digest';
import type { Env } from '../env.js';
import { RefusedByAccountError, type Account } from '../accounts/index.js';
import { digestAiFor } from '../ai/index.js';
import { SUGGEST_PLACES_LIMITS } from '../ai/prompts/suggest-places.v1.js';
import { checkProposals, placesOf } from '../places/index.js';
import { logged } from './drafts.js';

/**
 * *Suggest places* ("Reading digest: you can add only sites you already know…", issue 2453, decision 4): one question to Claude with the
 * person's words and the places already on their list, then every place it names checked as an address a person typed. **Nothing is
 * stored**: the answer is for the page that asked, and closing the page forgets it. Claude has no tools and is not asked again.
 *
 * **Claude is asked only where it may be**, each with its reason for a person: never for the guest, never without words, never where this
 * environment has no key for it, and never for the 11th press in an hour. A press counts once Claude is asked, whether or not it answers.
 * **Nothing here logs an address, a name or a word of the person's.**
 */

export interface SuggestAsk {
  accountName: string;
  workspaceId: string;
  /** The words as they stand on the page, which may not be saved yet. */
  words: string;
  guest: boolean;
}

const NOT_ASKED = (why: string) => ({ asked: false as const, why });
/** Said where Claude failed, was too slow or answered with something unusable; the way on is the address box. */
export const COULD_NOT_BE_ASKED = 'Claude could not be asked. Paste an address, or try again.';

/**
 * The waits of a press, in seconds: the defaults (`SUGGEST_PLACES_LIMITS`, `DIGEST_SUGGESTED_SECONDS`) unless the environment names shorter (a longer one is ignored). Only the
 * backend suite sets them, so the cases that wait a cut-off out take a fraction of a second: the timers cannot be faked under the runtime the Worker runs in.
 */
export const waitOf = (configured: string | undefined, fallback: number): number =>
  configured !== undefined && /^\d+(\.\d+)?$/.test(configured) && Number(configured) > 0 ? Math.min(Number(configured), fallback) : fallback;

export async function suggestPlaces(env: Env, account: Account, ask: SuggestAsk): Promise<SuggestedDigestPlaces> {
  if (ask.guest) return NOT_ASKED('Places are not suggested for the guest.');
  const words = ask.words.trim();
  if (words === '') return NOT_ASKED('Say what you want to read first.');
  const ai = digestAiFor(env);
  if (!ai) return NOT_ASKED('Claude cannot be asked here: this environment has no key for it.');
  let listed: { name: string; address: string }[];
  try {
    listed = await account.trySuggestingDigestPlaces(ask.workspaceId);
  } catch (error) {
    if (error instanceof RefusedByAccountError) return NOT_ASKED(error.message);
    throw error;
  }
  let proposed;
  try {
    proposed = await ai.suggestPlaces({ wants: words, listed }, { accountName: ask.accountName, itemId: null, triggeredBy: 'reading-digest' }, waitOf(env.SUGGEST_CLAUDE_SECONDS, SUGGEST_PLACES_LIMITS.cutoffMs / 1000) * 1000);
  } catch (error) {
    logged('digest', 'error', 'places could not be suggested', { cause: error instanceof Error ? error.message : String(error) });
    return NOT_ASKED(COULD_NOT_BE_ASKED);
  }
  if ('discarded' in proposed) {
    logged('digest', 'warn', 'the places Claude suggested could not be used', { why: proposed.discarded });
    return NOT_ASKED(COULD_NOT_BE_ASKED);
  }
  const places = placesOf(env);
  const shown = await checkProposals(proposed.places, listed.map((one) => one.address), (typed) => places.find(typed, waitOf(env.SUGGEST_SITE_SECONDS, DIGEST_SUGGESTED_SECONDS)), Date.now());
  return { asked: true, places: shown };
}
