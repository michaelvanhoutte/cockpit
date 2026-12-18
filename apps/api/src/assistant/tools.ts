import { cutTo } from '@cockpit/shared';
import type { AssistantAct, AssistantWhere } from '@cockpit/shared/assistant';
import type { Account } from '../accounts/index.js';
import type { AssistantTool } from '../ai/prompts/assistant.v4.js';
import { FIND_ITEMS, describeFound, findItemsTool } from '../mcp/find-items.js';
import { searchItems } from '../mcp/search-items.js';
import { LOOKUP_CHARACTERS, type Shown } from '../domain/assistant.js';
import { reviewNewItemsTool } from './new-items.js';
import { READ_ITEMS, describeDashboard, readItemsTool, readReadItems } from './read-items.js';
import { isShowOrGo, showAndGoTools, takeOrShow } from './show-and-go.js';

/**
 * What the assistant may look up while it answers (issue 2406): the search
 * connected apps have, and the lookup of a Dashboard's Items or of some by id
 * (`read-items.ts`). Both only read. Beside them, what it may show and where it
 * may take you (`show-and-go.ts`, issue 2408), which change no Item either; and
 * the tools that do change Items (`changes.ts`, issue 2409), which are made apart.
 *
 * **A file's link never goes to Claude here**, only its name: the link opens the
 * file to anyone holding it.
 */
export async function assistantTools(account: Account, changes: readonly AssistantTool[]): Promise<AssistantTool[]> {
  return [readItemsTool, findItemsTool(await account.workspaces()), ...showAndGoTools, ...changes, reviewNewItemsTool(await account.panelCatalogue())];
}

/** What a description is cut to on a page of found Items too long to give whole, so every Item of it and its cursor still fit. */
const DESCRIPTION_ON_A_LONG_PAGE = 3_000;

const shortened = (description: string | null): string | null =>
  description === null || description.length <= DESCRIPTION_ON_A_LONG_PAGE
    ? description
    : `${cutTo(description, DESCRIPTION_ON_A_LONG_PAGE)} (Cut short. ${READ_ITEMS} with its id gives all of it; the id is in its link.)`;

export interface LookedUp {
  text: string;
  failed: boolean;
  /** Cards or a chart for the chat to keep. */
  shows?: Shown;
  /** What the tab that asked is to do. */
  act?: AssistantAct;
}

/** One lookup made. A call that cannot be read, or finds no such place, is answered in words the model can act on. */
export async function lookUp(account: Account, appOrigin: string, name: string, args: unknown, now: Date, where: AssistantWhere | null = null): Promise<LookedUp> {
  const refused = (text: string): LookedUp => ({ text, failed: true });
  if (isShowOrGo(name)) return takeOrShow(account, where, name, args);
  if (name === FIND_ITEMS) {
    const search = await searchItems(account, args, now);
    if ('refusal' in search) return refused(search.refusal);
    const { found, workspaces } = search;
    const whole = describeFound(found, workspaces, appOrigin, {});
    if (whole.length <= LOOKUP_CHARACTERS) return { text: whole, failed: false };
    const items = found.items.map((item) => ({ ...item, description: shortened(item.description) }));
    return { text: describeFound({ ...found, items }, workspaces, appOrigin, {}), failed: false };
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
