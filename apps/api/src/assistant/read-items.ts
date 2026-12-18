import { UNTITLED, type Day } from '@cockpit/shared';
import type { AssistantTool } from '../ai/prompts/assistant.v6.js';
import { DASHBOARD_ITEMS_PAGE, ITEMS_BY_ID_LIMIT, type DashboardItem, type DashboardItemsAnswer } from '../domain/dashboard-items.js';
import { readCursor, type ChangeCursor } from '../domain/item-search.js';
import { isADay } from '../mcp/find-items.js';

/**
 * The lookup the assistant reads the screen's Items with: one Dashboard's, or
 * some by id ("Assistant: Claude's own app can't see where you are in Cockpit:
 * ask from a chat beside the Dashboard and get an answer about your Items",
 * issue 2406). What it says it does, how its arguments are read and how its
 * answer is told back. The account reads the Items
 * (`accounts/store.ts`, `dashboardItems` and `itemsInFull`).
 */

export const READ_ITEMS = 'read_items';

export const readItemsTool: AssistantTool = {
  name: READ_ITEMS,
  description: [
    "Read Items of the user's Cockpit. Read-only: it changes nothing. Give dashboard or ids, not both.",
    `With dashboard: the open Items that Dashboard shows, with titles and fields and no descriptions, the most recently changed first, at most ${DASHBOARD_ITEMS_PAGE} a page. The reply says how many there are in all, and gives a cursor when more follow. Items in the Inbox are on no Dashboard: use find_items for those.`,
    `With ids: up to ${ITEMS_BY_ID_LIMIT} Items whole, descriptions included, finished ones too.`,
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      dashboard: { type: 'string', description: 'The name of a Dashboard, or "Workspace ▸ Dashboard" where two Workspaces have one of that name.' },
      today: { type: 'string', description: "With dashboard: the user's date today, YYYY-MM-DD, as their message gives it." },
      cursor: { type: 'string', description: 'With dashboard: the cursor the last page ended with, for the next one.' },
      ids: { type: 'array', items: { type: 'string' }, description: `Up to ${ITEMS_BY_ID_LIMIT} ids of Items.` },
    },
    required: [],
    additionalProperties: false,
  },
};

export type ReadItemsAsk =
  | { ok: false; refusal: string }
  | { ok: true; ids: string[] }
  | { ok: true; dashboard: string; today: Day | null; after: ChangeCursor | null };

/** Reads a call's arguments, refusing in words the model can act on and never ignoring one it got wrong. */
export function readReadItems(args: unknown): ReadItemsAsk {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const refused = (refusal: string): ReadItemsAsk => ({ ok: false, refusal });
  const { ids, dashboard, today, cursor } = given;
  const strange = Object.keys(given).filter((name) => !Object.hasOwn(readItemsTool.inputSchema.properties as object, name));
  if (strange.length > 0) return refused(`${READ_ITEMS} takes no ${strange.join(', ')}. Give dashboard, with today and cursor, or ids.`);
  if (ids != null && !Array.isArray(ids)) return refused('ids must be a list of the ids of Items.');
  const named = typeof dashboard === 'string' && dashboard.trim() !== '';
  if (Array.isArray(ids) && ids.length > 0) {
    if (named) return refused('Give dashboard or ids, not both.');
    if (ids.length > ITEMS_BY_ID_LIMIT) return refused(`Ask for at most ${ITEMS_BY_ID_LIMIT} ids at once.`);
    if (!ids.every((id): id is string => typeof id === 'string')) return refused('ids must be the ids of Items, as text.');
    return { ok: true, ids };
  }
  if (!named) return refused('Give the name of a Dashboard, or the ids of Items.');
  if (today != null && (typeof today !== 'string' || !isADay(today))) return refused('today must be a date written like 2026-10-19.');
  const after = typeof cursor === 'string' && cursor !== '' ? readCursor(cursor.trim()) : null;
  if (cursor != null && cursor !== '' && !after) return refused('cursor is not one Cockpit gave. Leave it out for the first page.');
  return { ok: true, dashboard: dashboard as string, today: (today as Day | undefined) ?? null, after };
}

/** One page of a Dashboard as the model reads it: one line an Item, naming only the fields that are set. */
export function describeDashboard(answer: Extract<DashboardItemsAnswer, { found: true }>): string {
  const where = `"${answer.workspace} ▸ ${answer.dashboard}"`;
  if (answer.total === 0) return `The Dashboard ${where} is empty: it shows no open Items.`;
  if (answer.items.length === 0) return `No more Items on the Dashboard ${where}.`;
  const count = `${answer.total} open ${answer.total === 1 ? 'Item' : 'Items'}`;
  return [
    `The Dashboard ${where} shows ${count}. ${answer.items.length === answer.total ? 'All of them' : `${answer.items.length} on this page`}, the most recently changed first. A field that is not named is not set.`,
    '',
    ...answer.items.map(lineOf),
    '',
    answer.next ? `More follow. Call ${READ_ITEMS} again with the same dashboard and today, and cursor "${answer.next}".` : 'No more follow.',
  ].join('\n');
}

const onOneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function lineOf(item: DashboardItem): string {
  const fields: [string, string | null | undefined][] = [
    ['id', item.id],
    ['Panels', item.panels.join(', ')],
    ['Status', item.statusName],
    ['Waiting for a reply since', item.waitingSince?.slice(0, 10)],
    ['Priority', item.priority],
    ['Due', item.dueDate],
    ['Next action', item.nextAction],
    ['Category', item.category],
    ['Colour', item.colour],
    ['Sender', item.sender],
    ['Last changed', item.changedAt.slice(0, 10)],
    ['Has a description', item.described ? 'yes' : null],
  ];
  const set = fields.flatMap(([name, value]) => (value?.trim() ? [`${name}: ${onOneLine(value)}`] : []));
  return `- ${onOneLine(item.title) || UNTITLED} | ${set.join(' | ')}`;
}
