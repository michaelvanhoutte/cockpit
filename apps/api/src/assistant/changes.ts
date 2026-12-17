import { UNTITLED, cutTo } from '@cockpit/shared';
import type { AssistantChange } from '@cockpit/shared/assistant';
import type { Account } from '../accounts/index.js';
import type { AssistantTool } from '../ai/prompts/assistant.v3.js';
import { fieldsAdded, fieldsAsked, fieldsChanged, type AskedChange, type ItemFacts } from '../domain/assistant-changes.js';
import { CREATE_ITEM } from '../mcp/create-item.js';
import { DELETE_ITEM, NO_SUCH_ITEM, RESTORE_ITEM, readItemId } from '../mcp/delete-item.js';
import type { ToolCaller, cockpitTools } from '../mcp/server.js';
import { UPDATE_ITEM, readUpdate } from '../mcp/update-item.js';

/**
 * What the assistant changes ("Assistant: it can talk about your Items but not
 * change them: let it add, change and delete them, asking first before a delete
 * or more than five", issue 2409): **the tools `/mcp` has, called inside the
 * Worker** (`cockpitTools`), so a change is the one command the app and a
 * connected app send for it, and a finished Gmail Item loses its label as from
 * its row. Around each call, the Item is read from Cockpit before and after, so
 * the chat says what changed in Cockpit's words and never Claude's.
 */

/** The tools that change Items. Every other tool the assistant has only reads, shows or takes you somewhere. */
export const CHANGE_TOOLS: readonly string[] = [CREATE_ITEM, UPDATE_ITEM, DELETE_ITEM, RESTORE_ITEM];

export const isChange = (name: string): boolean => CHANGE_TOOLS.includes(name);

/** What each tool's change is, as the chat names it. */
export const CHANGE_WHAT: Record<string, AssistantChange['what']> = { [CREATE_ITEM]: 'add', [UPDATE_ITEM]: 'change', [DELETE_ITEM]: 'delete', [RESTORE_ITEM]: 'restore' };

/** Who the assistant's calls are from: counted apart from any connected app, and never listed among them. An Item it adds names it as its sender. */
export const THE_ASSISTANT: ToolCaller = {
  clientId: 'cockpit-assistant',
  clientName: 'Cockpit assistant',
  grantId: 'cockpit-assistant',
  trigger: 'assistant-chat',
  listed: false,
};

export type CockpitTools = ReturnType<typeof cockpitTools>;

/** The tools that change Items, described as `/mcp` lists them. */
export async function changeTools(tools: CockpitTools): Promise<AssistantTool[]> {
  return (await tools.list()).filter((tool) => isChange(tool.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

/**
 * The arguments a call gives that its tool does not take. **Claude cannot
 * answer a card**: a change that says it was approved or confirmed is refused
 * whole, whichever tool it names, so the user's Yes is the only one there is.
 */
export function argumentsNotTaken(tool: AssistantTool | undefined, input: unknown): string[] {
  const taken = Object.keys((tool?.inputSchema.properties ?? {}) as Record<string, unknown>);
  return Object.keys(input && typeof input === 'object' ? input : {}).filter((name) => !taken.includes(name));
}

export const notTaken = (names: readonly string[]): string =>
  `This tool takes no ${names.join(', ')}. Only the user answers a card, by pressing Yes or No, so nothing was changed.`;

/** What the chat says of a change, apart from how it stands. */
export type ChangeShown = Omit<AssistantChange, 'id' | 'state'>;

/** A change asked for, read before anything is made: what asking first counts, what the chat shows, and the Item as it was. */
export type ChangeRead = { ok: false; refusal: string } | { ok: true; asked: AskedChange; shown: ChangeShown; before: ItemFacts | null };

/** An Item as the chat shows it, open or dismissed, or null where this account has none of that id. */
export async function factsOf(account: Account, itemId: string): Promise<ItemFacts | null> {
  const [found] = await account.itemsInFull([itemId]);
  if (found) {
    return {
      workspaceId: found.workspaceId,
      title: found.title.trim() || UNTITLED,
      dueDate: found.dueDate,
      status: found.statusName,
      priority: found.priority,
      places: found.places,
      nextAction: found.nextAction,
      description: found.description,
      files: found.attachments.map((file) => file.filename),
      dismissed: false,
    };
  }
  const item = await account.item(itemId);
  if (!item) return null;
  return {
    workspaceId: item.workspaceId,
    title: item.title.trim() || UNTITLED,
    dueDate: item.dueDate,
    status: 'Dismissed',
    priority: item.priority,
    places: [],
    nextAction: item.nextAction,
    description: item.description,
    files: [],
    dismissed: true,
  };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** What an Item to be added will be called: the title asked for, or the first line of its message, as capture makes it. */
function titleAsked(input: Record<string, unknown>): string {
  return cutTo(text(input.title) ?? text(input.message)?.split('\n')[0] ?? UNTITLED, 120);
}

/**
 * Reads a change Claude asked for, against the Item as it is now. **One that
 * cannot be read, or names no Item of this account, is refused here** with the
 * tool's own words, so nothing about it is saved or asked.
 */
export async function readChange(account: Account, tool: AssistantTool | undefined, name: string, input: unknown): Promise<ChangeRead> {
  const extra = argumentsNotTaken(tool, input);
  if (extra.length > 0) return { ok: false, refusal: notTaken(extra) };
  if (name === CREATE_ITEM) {
    const given = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const panels = Array.isArray(given.panels) ? given.panels.filter((one): one is string => typeof one === 'string') : [];
    const fields = [
      ...(text(given.due_date) ? [{ field: 'dueDate', from: null, to: text(given.due_date) }] : []),
      ...(text(given.priority) ? [{ field: 'priority', from: null, to: text(given.priority) }] : []),
      ...(panels.length > 0 ? [{ field: 'panels', from: null, to: panels.join(', ') }] : []),
      ...(text(given.next_action) ? [{ field: 'nextAction', from: null, to: text(given.next_action) }] : []),
    ];
    return { ok: true, asked: { kind: 'add' }, shown: { what: 'add', itemId: null, workspaceId: null, title: titleAsked(given), fields, why: null }, before: null };
  }
  const update = name === UPDATE_ITEM ? readUpdate(input) : null;
  const read = update ?? readItemId(input);
  if (!read.ok) return read;
  const before = await factsOf(account, read.itemId);
  if (!before) return { ok: false, refusal: NO_SUCH_ITEM };
  const about = { itemId: read.itemId, workspaceId: before.workspaceId, title: before.title, why: null };
  if (update?.ok) {
    return {
      ok: true,
      asked: { kind: 'change', itemId: update.itemId, removesFiles: (update.fields.files?.remove.length ?? 0) > 0 },
      shown: { what: 'change', ...about, fields: fieldsAsked(before, update.fields) },
      before,
    };
  }
  const kind = name === DELETE_ITEM ? 'delete' : 'restore';
  return { ok: true, asked: { kind, itemId: read.itemId }, shown: { what: kind, ...about, fields: [] }, before };
}

/** Why a change on a card was not made, where its Item was deleted after the card was shown. */
export const DELETED_SINCE = 'It was deleted after the card was shown, so it was left as it is.';

/** What a change came to: saved as made or refused, and what Claude is told. */
export interface ChangeMade {
  status: 'done' | 'refused';
  shown: ChangeShown;
  /** The tool's own answer, for Claude. */
  told: string;
}

/**
 * Makes one change through its tool and reads the Item after, so the chat lists
 * each field's old and new value. A refusal says why, and is not listed as made.
 */
export async function makeChange(tools: CockpitTools, account: Account, name: string, input: unknown, read: Extract<ChangeRead, { ok: true }>): Promise<ChangeMade> {
  const said = await tools.call(name, input);
  const itemId = read.shown.itemId ?? said.itemId ?? null;
  const after = itemId === null ? null : await factsOf(account, itemId);
  if ('refusal' in said) {
    // A change to an Item dismissed since it was asked for, as on a card answered later, is told in Cockpit's words.
    const why = after?.dismissed && read.asked.kind === 'change' ? DELETED_SINCE : said.refusal;
    return { status: 'refused', shown: { ...read.shown, ...(after ? { itemId, workspaceId: after.workspaceId } : {}), why }, told: said.refusal };
  }
  if (!after) return { status: 'done', shown: read.shown, told: said.reply };
  const fields = read.asked.kind === 'add' ? fieldsAdded(after) : read.asked.kind === 'change' && read.before ? fieldsChanged(read.before, after) : [];
  return {
    status: 'done',
    shown: { ...read.shown, itemId, workspaceId: after.workspaceId, title: read.asked.kind === 'change' ? read.shown.title : after.title, fields },
    told: said.reply,
  };
}
