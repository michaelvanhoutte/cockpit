import { startsOffered, type SendPlan } from '@cockpit/shared';
import { NotFoundInAccountError, type Account } from '../accounts/index.js';
import type { Env } from '../env.js';
import { aiFor } from '../ai/index.js';
import { standInRestatement } from '../ai/restate-stand-in.js';
import { PICK_STARTS_OFFERED, RESTATE_DESCRIPTION_READ, type StartToPick } from '../ai/prompts/restate-an-item.v2.js';
import type { StartPicked } from '../ai/restated-item.js';
import { attachmentLinkAddress, attachmentLinkKey } from '../auth/attachment-link.js';
import { admitCall } from '../jobs/guest-model-calls.js';

/**
 * The address each of these files opens at for a Claude session that cannot sign
 * in ("Send an item to Cowork or Claude Code with its prompt reviewed first",
 * issue 1159). **Only a file of this account on an Item that is not deleted gets
 * one**, and none where links cannot be made at all.
 */
export async function attachmentLinksFor(
  env: Env,
  account: Pick<Account, 'attachmentForDownload'>,
  accountName: string,
  attachmentIds: readonly string[],
): Promise<Record<string, string>> {
  const key = await attachmentLinkKey(env.CONNECTOR_CREDENTIAL_KEY);
  if (!key) return {};
  const now = new Date();
  const links: Record<string, string> = {};
  for (const attachmentId of attachmentIds) {
    if (!(await account.attachmentForDownload(attachmentId))) continue;
    links[attachmentId] = await attachmentLinkAddress(key, { accountName, attachmentId }, now, env.APP_ORIGIN);
  }
  return links;
}

/**
 * What *Send to Claude…* opens on ("Send to Claude: the prompt adds instructions
 * nobody asked for…", issue 2143): the Item restated and the address of each of
 * its files, in the one request the window waits on. **The Item is read here,
 * from the store, never taken from the request**: what is sent to Claude is what
 * the account holds.
 *
 * `restated` is null, and the window uses the Item's own words, wherever Claude
 * could not be asked: no key, the guest's day of calls spent, a description too
 * long to be read whole, a call that fails or runs past its cut-off, or an answer
 * that is not a restatement. None of these is an error: sending still works.
 *
 * **It answers the account's starts and the Item's latest send beside the words** ("Send to Claude: a way of starting used on every send has to
 * be typed every time…", issue 2144): two reads of the store, bounded by the account's starts and by one row of the Item's sends.
 *
 * **And Cockpit's pick** ("Send to Claude: a saved start has to be switched on by hand on every Item…", issue 2145): the same call that restates
 * the Item is offered the starts that open in Code, each with its eight latest Items, and names one or none. **What the model names is untrusted**:
 * it can only be a number in the list offered, so the answer is one of this account's live starts for Code, or none. An Item that was sent
 * before gets no pick and the call is not asked for one, and with no start saved nothing about the pick is sent.
 */
export async function sendPlanFor(
  env: Env,
  account: Account,
  accountName: string,
  workspaceId: string,
  itemId: string,
  attachmentIds: readonly string[],
): Promise<SendPlan> {
  const item = await account.item(itemId);
  // Another Workspace's Item is not one this Workspace can name, as on a Panel.
  if (!item || (item.workspaceDecided && item.workspaceId !== workspaceId)) throw new NotFoundInAccountError(`item ${itemId} not found`);
  const links = await attachmentLinksFor(env, account, accountName, attachmentIds);
  const { starts, lastSend } = await account.claudeStartsFor(itemId);
  // **Cockpit picks only for an Item that was never sent**: what its latest send used, none included, outranks any pick, so the call
  // is not even asked to make one. Only a start that opens in Code is offered, since the window opens on Code (issue 2145).
  const candidates = lastSend === null ? startsOffered(starts, 'code').slice(0, PICK_STARTS_OFFERED) : [];
  const held = candidates.length > 0 ? await account.startExamplesFor(itemId, candidates.map((start) => start.id)) : { panels: [], examples: {} };
  const offered = candidates.map((start) => ({ label: start.label, line: start.line, examples: held.examples[start.id] ?? [] }));
  const read = await restatedWords(env, account, accountName, { ...item, panels: held.panels }, offered);
  const picked = read.pick ? candidates[read.pick.start - 1] : undefined;
  return { restated: read.restated, links, starts, lastSend, pick: picked ? { startId: picked.id, why: read.pick!.why } : null };
}

async function restatedWords(
  env: Env,
  account: Account,
  accountName: string,
  item: { id: string; title: string; description: string | null; panels: string[] },
  starts: readonly StartToPick[],
): Promise<{ restated: string | null; pick: StartPicked | null }> {
  const none = { restated: null, pick: null };
  // A rewrite from a cut would drop the words it could not see.
  if ((item.description ?? '').length > RESTATE_DESCRIPTION_READ) return none;
  // The local stacks' stand-in asks nobody and costs nothing, so nobody's key and none of the guest's day is spent on it.
  if (env.RESTATE_STAND_IN === 'true') {
    const read = standInRestatement({ title: item.title, description: item.description, panels: item.panels }, starts);
    return 'restated' in read ? { restated: read.restated, pick: read.pick ?? null } : none;
  }
  const ai = aiFor(env);
  // The guest's call is one of its day's, asked for before it is made; spent, it is as no key (the guest's model calls, `jobs/guest-model-calls.ts`).
  const admission = ai ? await admitCall(env, accountName, account) : null;
  if (!ai || !admission?.admitted) return none;
  try {
    const read = await admission.run(() =>
      ai.restateAnItem({ title: item.title, description: item.description, panels: item.panels }, { accountName, itemId: item.id, triggeredBy: 'send-window-opened' }, starts),
    );
    if ('discarded' in read) {
      console.log(JSON.stringify({ level: 'warn', message: 'Claude restated nothing', data: read.discarded }));
      return none;
    }
    return { restated: read.restated, pick: read.pick ?? null };
  } catch (error) {
    console.log(JSON.stringify({ level: 'warn', message: 'Claude could not restate an item', data: error instanceof Error ? error.message : String(error) }));
    return none;
  }
}
