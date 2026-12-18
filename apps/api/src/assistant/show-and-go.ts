import { DUE_WINDOWS, ITEM_STATUSES, cutTo } from '@cockpit/shared';
import {
  ASSISTANT_BARS_LIMIT,
  ASSISTANT_CARDS_LIMIT,
  type AssistantAct,
  type AssistantWhere,
} from '@cockpit/shared/assistant';
import type { Account } from '../accounts/index.js';
import type { AssistantTool } from '../ai/prompts/assistant.v3.js';
import type { Shown } from '../domain/assistant.js';
import { ITEMS_BY_ID_LIMIT } from '../domain/dashboard-items.js';
import type { FoundItem } from '../domain/item-search.js';
import { foldName } from '../domain/names.js';
import { describeNames, type StructureNames } from '../domain/structure-read.js';

/**
 * What the assistant shows and where it takes you ("Assistant: its answers are
 * only text you then have to look up yourself: show Items as cards and counts
 * as a chart, and take you there", issue 2408): the tools Claude is given, and
 * what each is checked against in this account before anything is sent to the
 * tab. **Nothing here changes an Item.** A tool that shows something gives back
 * what the chat keeps of it (`shows`); one that takes you somewhere gives back
 * what the tab that asked is to do (`act`). Either way Claude is told at once,
 * in words, whether it took, and does not wait for the tab.
 */

export const SHOW_ITEMS = 'show_items';
export const SHOW_CHART = 'show_chart';
export const GO_TO = 'go_to';
export const OPEN_ITEM = 'open_item';
export const SHOW_ON_DASHBOARD = 'show_on_dashboard';
export const FILTER_DASHBOARD = 'filter_dashboard';
export const PICK_ITEMS = 'pick_items';

/** What one of these tools came to, in words for Claude, and what the chat and the tab are given. */
export interface Taken {
  text: string;
  failed: boolean;
  shows?: Shown;
  act?: AssistantAct;
}

const DASHBOARD_NAME = 'By name, or "Workspace ▸ Dashboard" where two Workspaces have one of that name. The open Dashboard when left out.';

export const showAndGoTools: AssistantTool[] = [
  {
    name: SHOW_ITEMS,
    description: `Shows Items to the user as cards they can open and tick off. Use it whenever your answer is a set of Items, with at most ${ASSISTANT_CARDS_LIMIT} ids. Ids that are not Items of this Cockpit, or that are dismissed, are left out and named in the answer.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short heading for the cards, such as "Overdue".' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the Items, in the order to show them.' },
      },
      required: ['item_ids'],
      additionalProperties: false,
    },
  },
  {
    name: SHOW_CHART,
    description: `Shows a bar chart of counts or amounts, one bar a label, at most ${ASSISTANT_BARS_LIMIT} bars. Use it for counts, breakdowns and comparisons.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        unit: { type: 'string', description: 'What the values count, such as "Items" or "hours". Left out for plain counts.' },
        data: {
          type: 'array',
          items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'number' } }, required: ['label', 'value'], additionalProperties: false },
        },
      },
      required: ['title', 'data'],
      additionalProperties: false,
    },
  },
  {
    name: GO_TO,
    description: "Takes the user to a Workspace, or to one of its Dashboards, its Inbox or its All items page. It checks that the place exists. It moves the user's screen, so use it only when they asked to go somewhere or to see something there.",
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'By name. The open one when left out.' },
        dashboard: { type: 'string', description: 'By name, or "Inbox" or "All items". The Workspace itself when left out.' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: OPEN_ITEM,
    description: "Opens an Item's form on the user's screen, or closes the open one when no id is given.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: [], additionalProperties: false },
  },
  {
    name: SHOW_ON_DASHBOARD,
    description: 'Goes to the Dashboard an Item is on and brings its row into view, picked.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  },
  {
    name: FILTER_DASHBOARD,
    description: "Sets a Dashboard's filter, replacing the one there; with nothing but the Dashboard given, clears it.",
    inputSchema: {
      type: 'object',
      properties: {
        dashboard: { type: 'string', description: DASHBOARD_NAME },
        text: { type: 'string' },
        statuses: { type: 'array', items: { type: 'string', enum: [...ITEM_STATUSES] } },
        priorities: { type: 'array', items: { type: 'string', enum: ['high', 'normal', 'low', 'none'] } },
        due: { type: 'string', enum: [...DUE_WINDOWS], description: 'Due in that window, overdue Items included.' },
        waiting: { type: 'boolean', description: 'Only Items waiting for a reply.' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: PICK_ITEMS,
    description: 'Picks rows on a Dashboard, as Ctrl+click does, so the user can act on them with the selection bar. Only Items filed on its Panels can be picked.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        dashboard: { type: 'string', description: DASHBOARD_NAME },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
];

const NAMES = new Set(showAndGoTools.map((tool) => tool.name));

/** Whether a tool is one of these, so what it came to is a `Taken`. */
export const isShowOrGo = (name: string): boolean => NAMES.has(name);

const refused = (text: string): Taken => ({ text, failed: true });
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

/** The arguments of a call as an object, or null where it is not one. */
const objectOf = (args: unknown): Record<string, unknown> | null => (args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null);

/** The names a call takes that its tool does not, which are refused rather than ignored. */
function strangeIn(name: string, given: Record<string, unknown>): string | null {
  const known = Object.keys((showAndGoTools.find((tool) => tool.name === name)!.inputSchema.properties as object) ?? {});
  const strange = Object.keys(given).filter((one) => !known.includes(one));
  return strange.length > 0 ? `${name} takes no ${strange.join(', ')}. It takes ${known.join(', ')}.` : null;
}

/** The ids in a list, as the ids Items have: each written however the model wrote it, found in it, and each once. */
function idsIn(list: unknown): string[] | null {
  if (!Array.isArray(list) || !list.every((one) => typeof one === 'string')) return null;
  return [...new Set(list.flatMap((one: string) => UUID.exec(one)?.[0].toLowerCase() ?? []))];
}

/** The Items of these ids that this account holds and has not dismissed, as many as it may be asked for at once. */
async function itemsNamed(account: Account, ids: readonly string[]): Promise<FoundItem[]> {
  const found: FoundItem[] = [];
  for (let at = 0; at < ids.length; at += ITEMS_BY_ID_LIMIT) found.push(...(await account.itemsInFull(ids.slice(at, at + ITEMS_BY_ID_LIMIT))));
  return found;
}

const quoted = (name: string) => JSON.stringify(name);

/** The ids asked for that were not found, as a sentence to follow what was done, or nothing. */
const notFound = (asked: readonly string[], found: readonly { id: string }[]): string => {
  const missing = asked.filter((id) => !found.some((one) => one.id.toLowerCase() === id));
  return missing.length > 0 ? ` Left out, since they are not Items of this Cockpit or were dismissed: ${missing.join(', ')}.` : '';
};

/** The Workspace named, or the open one: its id and its Dashboards, or why there is none. */
function workspaceOf(names: readonly StructureNames[], named: unknown, where: AssistantWhere | null): StructureNames | string {
  const wanted = typeof named === 'string' && named.trim() !== '' ? named : where?.workspace;
  if (!wanted) return `No Workspace is open. Name one. ${describeNames(names)}`;
  const found = names.find((one) => one.id === wanted) ?? names.find((one) => foldName(one.name) === foldName(wanted));
  return found ?? `There is no Workspace called ${quoted(wanted)}. ${describeNames(names)}`;
}

/** The Dashboard named in the form `Workspace ▸ Dashboard` or by name, or the open one. */
function dashboardOf(names: readonly StructureNames[], named: unknown, where: AssistantWhere | null): { workspace: StructureNames; dashboard: { id: string; name: string } } | string {
  if (typeof named === 'string' && named.trim() !== '') {
    const [first, second] = named.split('▸').map((part) => part.trim());
    const inWorkspace = second === undefined ? names : names.filter((one) => foldName(one.name) === foldName(first!));
    const wanted = second ?? first!;
    const matches = inWorkspace.flatMap((workspace) =>
      workspace.dashboards.filter((one) => one.id === wanted || foldName(one.name) === foldName(wanted)).map((dashboard) => ({ workspace, dashboard })),
    );
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      // One of them in the open Workspace is the one meant.
      const here = matches.filter((one) => foldName(one.workspace.name) === foldName(where?.workspace ?? ''));
      if (here.length === 1) return here[0]!;
      return `${quoted(named)} names several Dashboards: ${matches.map((one) => `${quoted(`${one.workspace.name} ▸ ${one.dashboard.name}`)}`).join('; ')}. Name one as Workspace ▸ Dashboard.`;
    }
    return `There is no Dashboard called ${quoted(named)}. ${describeNames(names)}`;
  }
  if (!where?.workspace || !where.dashboard) return `No Dashboard is open. Name one. ${describeNames(names)}`;
  const workspace = names.find((one) => foldName(one.name) === foldName(where.workspace!));
  const dashboard = workspace?.dashboards.find((one) => foldName(one.name) === foldName(where.dashboard!));
  return workspace && dashboard ? { workspace, dashboard } : `The open Dashboard is not one of this account's. Name one. ${describeNames(names)}`;
}

async function namesOf(account: Account): Promise<readonly StructureNames[]> {
  const read = await account.structure(null);
  return read.shown === 'names' ? read.workspaces : [];
}

/**
 * One of these tools called. A call that cannot be read, or names something this
 * account does not hold, is answered in words the model can act on, and nothing
 * is sent to the tab.
 */
export async function takeOrShow(account: Account, where: AssistantWhere | null, name: string, args: unknown): Promise<Taken> {
  const given = objectOf(args);
  if (!given) return refused(`${name} needs its arguments as an object.`);
  const strange = strangeIn(name, given);
  if (strange) return refused(strange);
  switch (name) {
    case SHOW_ITEMS:
      return showItems(account, given);
    case SHOW_CHART:
      return showChart(given);
    case GO_TO:
      return goTo(account, where, given);
    case OPEN_ITEM:
      return openItem(account, given);
    case SHOW_ON_DASHBOARD:
      return showOnDashboard(account, given);
    case FILTER_DASHBOARD:
      return filterDashboard(account, where, given);
    default:
      return pickItems(account, where, given);
  }
}

async function showItems(account: Account, given: Record<string, unknown>): Promise<Taken> {
  const ids = idsIn(given.item_ids);
  if (ids === null) return refused('item_ids must be a list of the ids of Items.');
  if (ids.length === 0) return refused('Give the ids of at least one Item.');
  if (ids.length > ASSISTANT_CARDS_LIMIT) return refused(`Show at most ${ASSISTANT_CARDS_LIMIT} Items at once. Show the most useful, and say how many more there are.`);
  if (given.title != null && typeof given.title !== 'string') return refused('title must be words.');
  const found = await itemsNamed(account, ids);
  const kept = ids.filter((id) => found.some((one) => one.id.toLowerCase() === id));
  if (kept.length === 0) return refused(`None of those ids is an Item of this Cockpit that is not dismissed.${notFound(ids, found)}`);
  const title = typeof given.title === 'string' && given.title.trim() !== '' ? cutTo(given.title.trim(), 120) : null;
  return {
    text: `Shown to the user as ${kept.length} ${kept.length === 1 ? 'card' : 'cards'}, which they can open and tick off. Do not repeat them as a list.${notFound(ids, found)}`,
    failed: false,
    shows: { kind: 'items', title, ids: kept.map((id) => found.find((one) => one.id.toLowerCase() === id)!.id) },
  };
}

function showChart(given: Record<string, unknown>): Taken {
  const { title, unit, data } = given;
  if (typeof title !== 'string' || title.trim() === '') return refused('title must be words.');
  if (unit != null && typeof unit !== 'string') return refused('unit must be words.');
  if (!Array.isArray(data) || data.length === 0) return refused('data must be a list of bars, each with a label and a value.');
  if (data.length > ASSISTANT_BARS_LIMIT) return refused(`Chart at most ${ASSISTANT_BARS_LIMIT} bars. Chart the largest, and say what was left out.`);
  const bars: { label: string; value: number }[] = [];
  for (const bar of data) {
    const row = objectOf(bar);
    if (!row || typeof row.label !== 'string' || row.label.trim() === '' || typeof row.value !== 'number' || !Number.isFinite(row.value)) {
      return refused('Each bar needs a label in words and a value that is a number.');
    }
    bars.push({ label: cutTo(row.label.trim(), 120), value: row.value });
  }
  return {
    text: `Shown to the user as a bar chart of ${bars.length} ${bars.length === 1 ? 'bar' : 'bars'}. Do not repeat the numbers as a list.`,
    failed: false,
    shows: { kind: 'chart', title: cutTo(title.trim(), 120), unit: typeof unit === 'string' && unit.trim() !== '' ? cutTo(unit.trim(), 24) : null, data: bars },
  };
}

async function goTo(account: Account, where: AssistantWhere | null, given: Record<string, unknown>): Promise<Taken> {
  const { dashboard } = given;
  if (dashboard != null && typeof dashboard !== 'string') return refused('dashboard must be words.');
  const names = await namesOf(account);
  const workspace = workspaceOf(names, given.workspace, where);
  if (typeof workspace === 'string') return refused(workspace);
  const to = (page: 'workspace' | 'inbox' | 'items' | 'dashboard', dashboardId: string | null, said: string): Taken => ({
    text: `${said} The user's screen moves as this answer reaches it; do not wait for that.`,
    failed: false,
    act: { kind: 'go_to', workspaceId: workspace.id, page, dashboardId },
  });
  if (dashboard == null || dashboard.trim() === '') return to('workspace', null, `Taking the user to the Workspace ${quoted(workspace.name)}.`);
  if (foldName(dashboard) === 'inbox') return to('inbox', null, `Taking the user to the Inbox of ${quoted(workspace.name)}.`);
  if (foldName(dashboard) === foldName('All items')) return to('items', null, `Taking the user to All items of ${quoted(workspace.name)}.`);
  const found = workspace.dashboards.find((one) => one.id === dashboard || foldName(one.name) === foldName(dashboard));
  if (!found) return refused(`${quoted(workspace.name)} has no Dashboard called ${quoted(dashboard)}. ${describeNames([workspace])}`);
  return to('dashboard', found.id, `Taking the user to the Dashboard ${quoted(found.name)} in ${quoted(workspace.name)}.`);
}

/** The one Item an id names, or why there is none. */
async function oneItem(account: Account, id: unknown): Promise<FoundItem | string> {
  const ids = typeof id === 'string' ? idsIn([id]) : null;
  if (!ids || ids.length !== 1) return 'id must be the id of an Item.';
  const [found] = await itemsNamed(account, ids);
  return found ?? `${ids[0]} is not an Item of this Cockpit, or it was dismissed.`;
}

async function openItem(account: Account, given: Record<string, unknown>): Promise<Taken> {
  if (given.id == null || given.id === '') {
    return { text: "Closing the open Item. The user's screen changes as this answer reaches it; do not wait for that.", failed: false, act: { kind: 'open_item', itemId: null, workspaceId: null } };
  }
  const item = await oneItem(account, given.id);
  if (typeof item === 'string') return refused(item);
  return {
    text: `Opening that Item for the user. Their screen changes as this answer reaches it; do not wait for that.`,
    failed: false,
    act: { kind: 'open_item', itemId: item.id, workspaceId: item.workspaceDecided ? item.workspaceId : null },
  };
}

async function showOnDashboard(account: Account, given: Record<string, unknown>): Promise<Taken> {
  const item = await oneItem(account, given.id);
  if (typeof item === 'string') return refused(item);
  if (item.status === 'done') return refused('That Item is finished, so no Dashboard shows it.');
  if (item.places.length === 0) return refused('That Item is on no Panel: it is in an Inbox or inside another Item.');
  return {
    text: `Showing the user that Item on ${item.places.length === 1 ? item.places[0]!.replace(' ▸ ', ', Panel ') : `one of its ${item.places.length} Panels (${item.places.join('; ')})`}. Their screen moves as this answer reaches it; do not wait for that.`,
    failed: false,
    act: { kind: 'show_on_dashboard', itemId: item.id, workspaceId: item.workspaceId },
  };
}

async function filterDashboard(account: Account, where: AssistantWhere | null, given: Record<string, unknown>): Promise<Taken> {
  const { dashboard, text, statuses, priorities, due, waiting } = given;
  if (dashboard != null && typeof dashboard !== 'string') return refused('dashboard must be words.');
  if (text != null && typeof text !== 'string') return refused('text must be words.');
  const list = (value: unknown, allowed: readonly string[], what: string): string[] | string => {
    if (value == null) return [];
    if (!Array.isArray(value) || !value.every((one) => typeof one === 'string' && allowed.includes(one))) return `${what} must be a list of ${allowed.join(', ')}.`;
    return [...new Set(value as string[])];
  };
  const kinds = list(statuses, ITEM_STATUSES, 'statuses');
  const priorityKinds = list(priorities, ['high', 'normal', 'low', 'none'], 'priorities');
  if (typeof kinds === 'string') return refused(kinds);
  if (typeof priorityKinds === 'string') return refused(priorityKinds);
  if (due != null && !(typeof due === 'string' && (DUE_WINDOWS as readonly string[]).includes(due))) return refused(`due must be one of ${DUE_WINDOWS.join(', ')}.`);
  if (waiting != null && typeof waiting !== 'boolean') return refused('waiting must be true or false.');
  const place = dashboardOf(await namesOf(account), dashboard, where);
  if (typeof place === 'string') return refused(place);
  const filter = {
    text: text?.trim() ?? '',
    statuses: kinds,
    priorities: priorityKinds,
    due: typeof due === 'string' ? { window: due, orOverdue: due !== 'none' } : null,
    waiting: waiting === true,
  };
  const clears = filter.text === '' && kinds.length === 0 && priorityKinds.length === 0 && filter.due === null && !filter.waiting;
  return {
    text: `${clears ? 'Clearing' : 'Setting'} the filter of the Dashboard ${quoted(place.dashboard.name)}, which replaces the one there. Their screen changes as this answer reaches it; do not wait for that.`,
    failed: false,
    act: { kind: 'filter_dashboard', dashboardId: place.dashboard.id, workspaceId: place.workspace.id, filter },
  };
}

async function pickItems(account: Account, where: AssistantWhere | null, given: Record<string, unknown>): Promise<Taken> {
  const ids = idsIn(given.ids);
  if (ids === null) return refused('ids must be a list of the ids of Items.');
  if (given.dashboard != null && typeof given.dashboard !== 'string') return refused('dashboard must be words.');
  const place = dashboardOf(await namesOf(account), given.dashboard, where);
  if (typeof place === 'string') return refused(place);
  const found = await itemsNamed(account, ids);
  // "Dashboard ▸ Panel" for each Panel an Item is filed on.
  const onIt = found.filter((item) => item.status !== 'done' && item.workspaceId === place.workspace.id && item.places.some((one) => one.startsWith(`${place.dashboard.name} ▸ `)));
  if (onIt.length === 0) return refused(`None of those is on a Panel of ${quoted(place.dashboard.name)}, so none can be picked there.${notFound(ids, found)}`);
  const left = ids.length - onIt.length;
  return {
    text: `Picking ${onIt.length} of ${ids.length} rows on the Dashboard ${quoted(place.dashboard.name)}. Their screen changes as this answer reaches it; do not wait for that.${left > 0 ? ` The other ${left} are not filed on its Panels, or are finished, or are not Items here.` : ''}`,
    failed: false,
    act: { kind: 'pick_items', dashboardId: place.dashboard.id, workspaceId: place.workspace.id, itemIds: onIt.map((item) => item.id) },
  };
}
