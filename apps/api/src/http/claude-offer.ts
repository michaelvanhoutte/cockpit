import { startRefusal, type ClaudeOffer } from '@cockpit/shared';
import { NotFoundInAccountError, type Account } from '../accounts/index.js';
import type { Env } from '../env.js';
import { aiFor } from '../ai/index.js';
import { standInLabel } from '../ai/ask-label-stand-in.js';
import { LABEL_REQUEST_READ } from '../ai/prompts/label-an-ask.v1.js';
import type { AskLabelled } from '../ai/ask-label.js';
import { admitCall } from '../jobs/guest-model-calls.js';

/**
 * What a send offers after Claude has opened ("Send to Claude: a way of starting
 * used on every send has to be typed every time…", issue 2144, a child of issue
 * 2109): to keep the line typed above the Item's words as a start, once an earlier
 * send asked the same and nobody has answered an offer over it. **The send is read
 * from the store, never taken from the request**: the line, the Item and the label
 * are what the account recorded when it sent.
 *
 * **No offer, and no call, where there is nothing to offer from**: a send that had a
 * start on, or typed no line, or whose line begins with `/` (which no start may), or
 * that was already answered. The send is named by what it asked, once, and its label
 * is kept: asked again, the same send is the same answer and spends no call.
 *
 * Every failure of the label, whether no key, the guest's day of calls spent, a call
 * that fails or runs past its cut-off, or an answer that is no label, ends in no
 * offer. None is an error: the send stands.
 */
export async function claudeOfferFor(
  env: Env,
  account: Account,
  accountName: string,
  workspaceId: string,
  runId: string,
): Promise<ClaudeOffer> {
  const run = await account.askedOfRun(runId);
  if (!run) throw new NotFoundInAccountError(`run ${runId} not found`);
  const item = await account.item(run.itemId);
  // Another Workspace's Item is not one this Workspace can name, as on the plan.
  if (!item || (item.workspaceDecided && item.workspaceId !== workspaceId)) throw new NotFoundInAccountError(`run ${runId} not found`);

  const line = run.typedLine?.trim() ?? '';
  if (run.startId !== null || run.offerAnswer !== null || line === '' || startRefusal(line) !== null) return { offer: null };

  const label = run.askLabel ?? (await labelOf(env, account, accountName, run.itemId, line, [item.title, item.description?.trim() ?? ''].filter(Boolean).join('\n\n')));
  if (label === null) return { offer: null };
  // Named once and kept (a send already named keeps its label), and the earlier send of the same ask read in the same step.
  const earlier = await account.recordAskLabel(run.id, label);
  if (!earlier) return { offer: null };
  // A start of this name already opens where the send did: it is on offer in the window, and a second one beside it would be a toggle twice.
  const { starts } = await account.claudeStartsFor(run.itemId);
  if (starts.some((start) => start.destination === run.destination && start.label.toLowerCase() === label.toLowerCase())) return { offer: null };
  return { offer: { label, line, runIds: [earlier.id, run.id] } };
}

async function labelOf(
  env: Env,
  account: Account,
  accountName: string,
  itemId: string,
  line: string,
  request: string,
): Promise<string | null> {
  const labels = await account.knownAskLabels();
  const ask = { line, request: request.slice(0, LABEL_REQUEST_READ), labels };
  let read: AskLabelled;
  // The local stacks' stand-in asks nobody and costs nothing, so nobody's key and none of the guest's day is spent on it.
  if (env.LABEL_STAND_IN === 'true') read = standInLabel(ask);
  else {
    const ai = aiFor(env);
    // The guest's call is one of its day's, asked for before it is made; spent, it is as no key (`jobs/guest-model-calls.ts`).
    const admission = ai ? await admitCall(env, accountName, account) : null;
    if (!ai || !admission?.admitted) return null;
    try {
      read = await admission.run(() => ai.labelAnAsk(ask, { accountName, itemId, triggeredBy: 'send-window-sent' }));
    } catch (error) {
      console.log(JSON.stringify({ level: 'warn', message: 'Claude could not label an ask', data: error instanceof Error ? error.message : String(error) }));
      return null;
    }
  }
  if ('discarded' in read) {
    console.log(JSON.stringify({ level: 'warn', message: 'Claude labelled nothing', data: read.discarded }));
    return null;
  }
  return read.label;
}
