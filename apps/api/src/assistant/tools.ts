import type { Account } from '../accounts/index.js';
import type { AssistantTool } from '../ai/prompts/assistant.v1.js';
import { FIND_ITEMS, describeFound, findItemsTool } from '../mcp/find-items.js';
import { searchItems } from '../mcp/search-items.js';
import { READ_ITEMS, describeDashboard, readItemsTool, readReadItems } from './read-items.js';

/**
 * What the assistant may look up while it answers (issue 2406): the search
 * connected apps have, and the lookup of a Dashboard's Items or of some by id
 * (`read-items.ts`). Both only read.
 *
 * **A file's link never goes to Claude here**, only its name: the link opens the
 * file to anyone holding it.
 */
export async function assistantTools(account: Account): Promise<AssistantTool[]> {
  return [readItemsTool, findItemsTool(await account.workspaces())];
}

export interface LookedUp {
  text: string;
  failed: boolean;
}

/** One lookup made. A call that cannot be read, or finds no such place, is answered in words the model can act on. */
export async function lookUp(account: Account, appOrigin: string, name: string, args: unknown, now: Date): Promise<LookedUp> {
  const refused = (text: string): LookedUp => ({ text, failed: true });
  if (name === FIND_ITEMS) {
    const search = await searchItems(account, args, now);
    return 'refusal' in search ? refused(search.refusal) : { text: describeFound(search.found, search.workspaces, appOrigin, {}), failed: false };
  }
  if (name !== READ_ITEMS) return refused(`There is no tool called ${name}.`);
  const ask = readReadItems(args);
  if (!ask.ok) return refused(ask.refusal);
  if ('ids' in ask) {
    const items = await account.itemsInFull(ask.ids);
    const missing = ask.ids.filter((id) => !items.some((item) => item.id === id));
    const notFound = missing.length > 0 ? `Not found, or dismissed: ${missing.join(', ')}.` : '';
    if (items.length === 0) return refused(notFound);
    const told = describeFound({ items: items.toSorted((one, other) => other.changedAt.localeCompare(one.changedAt)), next: null }, await account.workspaces(), appOrigin, {});
    return { text: [told, notFound].filter(Boolean).join('\n\n'), failed: false };
  }
  const today = ask.today ?? now.toISOString().slice(0, 10);
  const answer = await account.dashboardItems({ dashboard: ask.dashboard, today, after: ask.after });
  return answer.found ? { text: describeDashboard(answer), failed: false } : refused(answer.refusal);
}
