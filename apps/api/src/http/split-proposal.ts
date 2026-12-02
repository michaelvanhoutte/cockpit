import { splitBlocksOf, type SplitProposal } from '@cockpit/shared';
import { NotFoundInAccountError, type Account } from '../accounts/index.js';
import type { Env } from '../env.js';
import { aiFor } from '../ai/index.js';
import { admitCall } from '../jobs/guest-model-calls.js';

/**
 * The parts Claude proposes for Split ("Brainstorming: a note holding several
 * ideas can't be taken apart", issue 1828), asked for while the dialog is open
 * on blocks it has already drawn, as whole consecutive runs of them ("Split:
 * the window shows every paragraph twice…", issue 2118). **The Item is read here, from the store, never
 * taken from the request**: what is sent to Claude is what the account holds,
 * and the blocks are the ones the dialog drew (`splitBlocksOf`).
 *
 * `cards` is null, the note left uncut in the dialog, where the guest
 * asks (the guest's day of calls is spent), where there is no key, where the
 * Item has no block to propose from, or where the call fails, runs past its
 * cut-off or answers nothing usable. None of these is an error: Split still
 * works, by hand.
 */
export async function proposeASplit(env: Env, account: Account, accountName: string, workspaceId: string, itemId: string): Promise<SplitProposal> {
  const sources = await account.splitSources(itemId);
  // Another Workspace's Item is not one this Workspace can name, as on a Panel.
  if (!sources || (sources.workspaceDecided && sources.workspaceId !== workspaceId)) throw new NotFoundInAccountError(`item ${itemId} not found`);
  const blocks = splitBlocksOf(sources, sources.additions, sources.attachments);
  const ai = blocks.length < 2 ? null : aiFor(env);
  // The guest's call is one of its day's, asked for before it is made; spent, it is as no key (the guest's model calls, `jobs/guest-model-calls.ts`).
  const admission = ai ? await admitCall(env, accountName, account) : null;
  if (!ai || !admission?.admitted) return { cards: null };
  try {
    const proposed = await admission.run(() => ai.proposeASplit({ title: sources.title, blocks }, { accountName, itemId, triggeredBy: 'split-in-app' }));
    if ('discarded' in proposed) {
      console.log(JSON.stringify({ level: 'warn', message: 'Claude proposed no split', data: proposed.discarded }));
      return { cards: null };
    }
    return { cards: proposed.cards };
  } catch (error) {
    console.log(JSON.stringify({ level: 'warn', message: 'Claude could not propose a split', data: error instanceof Error ? error.message : String(error) }));
    return { cards: null };
  }
}
