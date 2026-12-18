import {
  MOST_FOLLOW_UP_DAYS,
  REPLY_DAYS,
  NEXT_ACTION_LENGTH,
  UNTITLED,
  CATEGORY_LENGTH,
  categoryKey,
  itemCategorySchema,
  secondListRefusal,
  TITLE_LENGTH,
  afterStep,
  asNextAction,
  daysOnFrom,
  itemDescriptionSchema,
  itemStatus,
  itemTitleSchema,
  prioritySchema,
  setDueDateSchema,
  statusSteps,
  stopWaitingSteps,
  uuidv7,
  waitSteps,
  type Item,
  type ItemStatus,
  type StageGroup,
  type Priority,
  panelPlace,
  type ReadableWorkspace,
  type StatusState,
  type StatusStep,
} from '@cockpit/shared';
import { SWATCHES, swatchSchema, type Swatch } from '@cockpit/shared/board';
import type { ChangeToRun, ChangesApplied, CommandToRun } from '../accounts/answer.js';
import { captureDay } from '../domain/capture-day.js';
import { foldName } from '../domain/names.js';
import type { ToolDefinition } from './create-item.js';
import { readItemId } from './delete-item.js';
import { ADD_FILES_SCHEMA, oneLine, MOST_FILES_REMOVED, describeAdded, readAddFiles, readRemoveFiles, recordFile, type FileStored, type FileToAdd } from './files.js';
import { describePanels, findPanel, namesLeftOut, PANEL_GIVEN_MAX_LENGTH, panelNamesAllowed, type PanelChoice } from './panels.js';

/**
 * The tool an app connected to Cockpit changes an Item with ("MCP changes and
 * deletes: add update_item for the texts, priority, due date and status", issue
 * 1811): what it is called, what it says it does, how its arguments are read
 * against the form's own limits, which commands they come to for the Item as it
 * stands, and what the model is told afterwards.
 *
 * **It changes only the fields given**, each through the command the Item's
 * form sends for it (`set_title`, `set_next_action`, `set_description`,
 * `set_priority`, `set_due_date`, and the status steps the form composes,
 * `packages/shared`), so setting a text takes the texts over from Cockpit as
 * editing it does. **Every argument is read before anything is written**: a
 * call with one bad field changes nothing.
 *
 * Pure, and proved at L1 (tests/unit/mcp/update-item.test.ts). Whose Item it
 * touches, and what it writes, is the Worker's (`mcp/server.ts`), proved at L2.
 */

export const UPDATE_ITEM = 'update_item';

/** The fields a call may change, in the order they are written. */
export const UPDATE_FIELDS = ['title', 'nextAction', 'description', 'priority', 'category', 'colour', 'status', 'stage', 'wait', 'dueDate', 'panels', 'files'] as const;
export type UpdateField = (typeof UPDATE_FIELDS)[number];

/** What each field is called to the model: its argument's name, in words. */
const FIELD_NAMES: Record<UpdateField, string> = {
  title: 'title',
  nextAction: 'next action',
  description: 'description',
  priority: 'priority',
  category: 'category',
  colour: 'colour',
  status: 'status',
  stage: 'stage',
  wait: 'wait for a reply',
  dueDate: 'due date',
  panels: 'Panels',
  files: 'files',
};

/** The arguments the tool takes, as the model writes them. */
const ARGUMENTS = [
  'id',
  'title',
  'next_action',
  'description',
  'priority',
  'category',
  'colour',
  'due_date',
  'status',
  'stage',
  'wait',
  'stop_waiting',
  'add_panels',
  'remove_panels',
  'move_to_panel',
  'add_files',
  'remove_files',
] as const;

/** What `move_to_panel` says to take an item off every Panel. */
export const INBOX = 'Inbox';

/** The most Panels one call names. */
export const MOST_PANELS_NAMED = 50;

const STATUS_VALUES = ['to_do', 'in_progress', 'done'] as const;

/** What each status is called in the app, which is what the model is told it is now. */
const STATUS_LABELS: Record<ItemStatus, string> = {
  to_do: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

/** The description's own limit, read off the contract rather than written again. */
const DESCRIPTION_LIMIT = itemDescriptionSchema.maxLength ?? 60_000;

/**
 * The tool, naming every Workspace's Panels that take items as they are now:
 * twice, in the description and as an `enum` on each Panel argument, for the
 * reason `createItemTool` does - and with no `enum` where there is no Panel or
 * more than a list names (`namesLeftOut`).
 */
export function updateItemTool(catalogue: readonly ReadableWorkspace[] = []): ToolDefinition {
  const names = panelNamesAllowed(catalogue);
  const panelNames = (about: string) => ({
    type: 'string',
    ...(names.length ? { enum: names } : {}),
    description: about,
  });
  return {
    name: UPDATE_ITEM,
    description: [
      "Change an item in the user's Cockpit, as they would on its form: only the fields you give change.",
      'Name the item by the id or the link find_items gives.',
      `Fields: title, next_action, description, priority (low, normal or high), category (a word or short phrase a Panel can sort and group by, one line of at most ${CATEGORY_LENGTH} characters, find_items shows it), colour (one of ${SWATCHES.join(', ')}, a mark of the user's own that shows as a stripe down the item's left edge and means whatever they decide; find_items shows it), due_date (YYYY-MM-DD) and, apart from each other, status (to_do, in_progress or done), stage, and the wait for a reply (wait, stop_waiting).`,
      'Waiting for a reply is not a status but a flag beside it: an item can be To do, In progress or Done and waiting too, and changing its status or stage keeps the wait. find_items says each item\'s status, its stage and whether it is waiting.',
      'stage is the name of a step inside In progress, one of the stages the item\'s own Panels offer, which find_items shows on the items that have one: it makes the item In progress at that stage, keeping when it first started. A name that is not one of its stages is refused with the ones it has, and a name that two of its Panels\' different stage lists both use is refused naming those Panels. status in_progress alone keeps the stage the item has, to_do takes it out of every stage, and stage cannot go with to_do or done.',
      'wait is how many days to wait for a reply (Wait for reply…, or Wait again… on one already waiting): the item is due that many days from today and its status is left as it is, except that a finished item is reopened first. stop_waiting ends the wait and makes the item due the number of days from today the user chose in Settings › Follow-ups (1 unless changed), keeping its status and stage.',
      'Give a field empty or null to clear it, except status, stage, wait and stop_waiting, where null is the same as leaving it out.',
      'A title, next action or description you set becomes the user\'s own text, and Cockpit stops proposing one.',
      'Setting a pulled Gmail or Outlook item to done or to do puts its label or star back or takes it off at the source.',
      'Panels: add_panels files it on more Panels, remove_panels takes it off some (add_panels beside remove_panels swaps them in one step, even across stage lists), and move_to_panel takes it off every Panel and puts it on one, or "Inbox" takes it off every Panel, off every whiteboard and out of every item holding it; each puts it on top. Do not combine move_to_panel with the other two.',
      `Panels that take items: ${describePanels(catalogue)}. A Panel is named as above, in any case, within the item's workspace; where several share a name, write Dashboard ▸ Panel. An item no workspace has been chosen for may go on a Panel of any workspace, which then becomes its workspace.`,
      'Files: add_files attaches files, each with its contents as base64 (at most 10 MB together per call), and remove_files takes files off by the names find_items shows; a name two files share is refused, and the user removes one in the app.',
      'A dismissed item must be restored with restore_item first.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          minLength: 1,
          description: 'The id of the item, or the link that opens it, as find_items gives them.',
        },
        title: {
          type: ['string', 'null'],
          maxLength: TITLE_LENGTH,
          description: `The title, one line of at most ${TITLE_LENGTH} characters. Empty clears it.`,
        },
        next_action: {
          type: ['string', 'null'],
          maxLength: NEXT_ACTION_LENGTH,
          description: `What to do next, one line of at most ${NEXT_ACTION_LENGTH} characters. Empty clears it.`,
        },
        description: {
          type: ['string', 'null'],
          maxLength: DESCRIPTION_LIMIT,
          description: `The fuller description, at most ${DESCRIPTION_LIMIT.toLocaleString('en')} characters. Empty clears it.`,
        },
        priority: {
          type: ['string', 'null'],
          enum: [...prioritySchema.options, null],
          description: 'low, normal or high. Null clears it.',
        },
        category: {
          type: ['string', 'null'],
          maxLength: CATEGORY_LENGTH,
          description: `The category, one line of at most ${CATEGORY_LENGTH} characters. Empty or null clears it.`,
        },
        colour: {
          type: ['string', 'null'],
          enum: [...SWATCHES, null],
          description: `One of ${SWATCHES.join(', ')}, drawn as a stripe down the item's left edge. Empty or null clears it.`,
        },
        due_date: {
          type: ['string', 'null'],
          description: 'The due date as YYYY-MM-DD. Null clears it.',
        },
        status: {
          type: 'string',
          enum: [...STATUS_VALUES],
          description: 'to_do, in_progress or done. A stage or a wait is kept; to_do takes the stage off.',
        },
        stage: {
          type: ['string', 'null'],
          description: 'The name of one of the stages the item\'s Panels offer, as find_items shows it: the item becomes In progress at that stage. Not with to_do or done.',
        },
        wait: {
          type: ['integer', 'null'],
          minimum: 1,
          maximum: MOST_FOLLOW_UP_DAYS,
          description: `Wait for a reply: how many days, 1 to ${MOST_FOLLOW_UP_DAYS}. The item is due that many days from today, and keeps its status and stage.`,
        },
        stop_waiting: {
          type: ['boolean', 'null'],
          description: 'True ends the wait for a reply: the item is due the reply delay the user chose from today, and keeps its status and stage. Not with wait.',
        },
        add_panels: {
          type: ['array', 'null'],
          items: panelNames('A Panel to file the item on as well, on top.'),
          maxItems: MOST_PANELS_NAMED,
          description: 'Panels to file the item on as well, by name; it goes on top of each.',
        },
        remove_panels: {
          type: ['array', 'null'],
          items: panelNames('A Panel to take the item off.'),
          maxItems: MOST_PANELS_NAMED,
          description: 'Panels to take the item off, by name. With none left, and inside no open item and with no card on a whiteboard, it is in the Inbox.',
        },
        move_to_panel: {
          type: ['string', 'null'],
          // Null is no move, as for `priority`; a Panel called Inbox is not listed twice, since "Inbox" always means the Inbox.
          ...(namesLeftOut(catalogue) ? {} : { enum: [...new Set([...names.filter((name) => foldName(name) !== foldName(INBOX)), INBOX]), null] }),
          description: 'One Panel to move the item to, by name, off every Panel it is on and on top of this one; "Inbox" takes it off them all, off every whiteboard and out of every item holding it.',
        },
        add_files: ADD_FILES_SCHEMA,
        remove_files: {
          type: ['array', 'null'],
          items: { type: 'string', description: 'The name of a file on the item, as find_items shows it.' },
          maxItems: MOST_FILES_REMOVED,
          description: 'Files to take off the item, by name. A name the item has no file of is refused with the files it has.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  };
}

/** The fields a call asks to change. A text, the priority and the due date given empty or null are `''` or `null`: cleared. */
export interface UpdateFields {
  title?: string;
  nextAction?: string;
  description?: string | null;
  priority?: Priority | null;
  /** The category, trimmed, or `null` to clear it. */
  category?: string | null;
  /** The colour, one of the eight swatch names, or `null` to clear it. */
  colour?: Swatch | null;
  dueDate?: string | null;
  status?: { to: 'to_do' | 'in_progress' | 'done' };
  /** The name of a stage of the Item's own Panels, not yet found among them: which needs the Panels, and the Worker reads them. */
  stage?: string;
  /** How many days to wait for a reply. */
  wait?: number;
  /** End the wait, and change nothing else. */
  stopWaiting?: true;
  panels?: PanelsAsked;
  files?: FilesAsked;
}

/** The files a call adds, read, and the names of the files it removes, not yet found on the Item. */
export interface FilesAsked {
  add: FileToAdd[];
  remove: string[];
}

/** What a call's arguments come to: the Item to name and what to change on it, or what to tell the model. */
export type ReadUpdate = { ok: true; itemId: string; fields: UpdateFields } | { ok: false; refusal: string };

const CAN_CHANGE =
  'Give at least one field to change: title, next_action, description, priority, category, colour, due_date, status, stage, wait, stop_waiting, add_panels, remove_panels, move_to_panel, add_files or remove_files.';

/** What an app that still sends the argument `days`, or status waiting, is told: waiting is not a status any more ("Dashboards: a Panel can't show which step each Item is at", issue 1891). */
export const WAIT_INSTEAD = 'wait, the number of days to wait for a reply';

/** Whether an argument was left out: absent, or null where the field may be cleared by null. */
const given = (value: unknown) => value !== undefined;

/**
 * Reads a call's arguments against the form's own limits (the contract's own
 * schemas, so a limit is never written twice), refusing the first one that is
 * wrong and naming it and its limit. Nothing is written for a call refused here.
 *
 * - An argument this tool does not have, `type` or `workspace` among them, is
 *   refused by name: ignored in silence, a caller would believe it honoured.
 * - A text, the priority or the due date given null or empty is a clear.
 * - `status` is not cleared by null: an Item always has one, and it is To do,
 *   In progress or Done: **waiting is no status**, and a call that says so is
 *   told to give `wait`.
 * - `stage` is a name, found among the Item's stages by the Worker, and goes
 *   with In progress only; `wait` and `stop_waiting` contradict each other and
 *   are refused together; a wait on a Done item is refused, since a finished
 *   Item is not waiting.
 */
export function readUpdate(args: unknown): ReadUpdate {
  const arg = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;

  const unknown = Object.keys(arg).filter((name) => !(ARGUMENTS as readonly string[]).includes(name));
  if (unknown.length) {
    return {
      ok: false,
      refusal: `${unknown.join(', ')} ${unknown.length === 1 ? 'is not an argument' : 'are not arguments'} of update_item; leave ${unknown.length === 1 ? 'it' : 'them'} out.${unknown.includes('days') ? ` To wait for a reply give ${WAIT_INSTEAD}.` : ''}`,
    };
  }

  const id = readItemId(arg);
  if (!id.ok) return id;

  const read = readFieldArgs(arg);
  if (!read.ok) return read;
  const fields = read.fields;

  if (given(arg.stage) && arg.stage !== null) {
    if (typeof arg.stage !== 'string' || arg.stage.trim() === '' || arg.stage.length > 200) {
      return { ok: false, refusal: 'stage must be the name of one of the item\'s stages, as find_items shows it.' };
    }
    if (fields.status && fields.status.to !== 'in_progress') {
      return {
        ok: false,
        refusal: `stage puts the item In progress at that stage, so it contradicts status ${STATUS_LABELS[fields.status.to]}; leave status out or give in_progress.`,
      };
    }
    fields.stage = arg.stage.trim();
  }

  if (given(arg.stop_waiting) && arg.stop_waiting !== null) {
    if (typeof arg.stop_waiting !== 'boolean') return { ok: false, refusal: 'stop_waiting must be true or false.' };
    if (arg.stop_waiting) {
      if (fields.wait !== undefined) return { ok: false, refusal: 'wait and stop_waiting contradict each other; give one.' };
      fields.stopWaiting = true;
    }
  }

  const panels = readPanelArgs(arg);
  if (!panels.ok) return panels;
  if (panels.asked) fields.panels = panels.asked;

  const add = readAddFiles(arg.add_files);
  if (!add.ok) return add;
  const remove = readRemoveFiles(arg.remove_files);
  if (!remove.ok) return remove;
  if (add.files.length || remove.names.length) fields.files = { add: add.files, remove: remove.names };

  if (!Object.keys(fields).length) return { ok: false, refusal: CAN_CHANGE };
  return { ok: true, itemId: id.itemId, fields };
}

/**
 * The fields of a form that a call may set, read against the form's own limits
 * (the contract's own schemas, so a limit is never written twice): shared by
 * `update_item` and by `create_item`, which reads the same arguments (issue 1812).
 * Each one given null or empty is a clear; the first that is wrong is refused,
 * naming it and its limit.
 */
export function readFieldArgs(
  arg: Record<string, unknown>,
): { ok: true; fields: UpdateFields } | { ok: false; refusal: string } {
  const fields: UpdateFields = {};

  if (given(arg.title)) {
    const title = asText(arg.title, 'title', `one line of at most ${TITLE_LENGTH} characters, without tabs or line breaks`);
    if (!title.ok) return title;
    const checked = itemTitleSchema.safeParse(title.text);
    if (!checked.success) {
      return { ok: false, refusal: `title must be one line of at most ${TITLE_LENGTH} characters, without tabs or line breaks.` };
    }
    fields.title = checked.data;
  }

  if (given(arg.next_action)) {
    const text = asText(arg.next_action, 'next_action', `one line of at most ${NEXT_ACTION_LENGTH} characters`);
    if (!text.ok) return text;
    if (text.text.trim().length > NEXT_ACTION_LENGTH || /[\t\r\n]/.test(text.text.trim())) {
      return { ok: false, refusal: `next_action must be one line of at most ${NEXT_ACTION_LENGTH} characters, without tabs or line breaks.` };
    }
    fields.nextAction = asNextAction(text.text) ?? '';
  }

  if (given(arg.description)) {
    const text = asText(arg.description, 'description', `at most ${DESCRIPTION_LIMIT.toLocaleString('en')} characters`);
    if (!text.ok) return text;
    const checked = itemDescriptionSchema.safeParse(text.text);
    if (!checked.success) {
      return { ok: false, refusal: `description must be at most ${DESCRIPTION_LIMIT.toLocaleString('en')} characters.` };
    }
    fields.description = checked.data || null;
  }

  if (given(arg.priority)) {
    if (arg.priority === null || (typeof arg.priority === 'string' && arg.priority.trim() === '')) {
      fields.priority = null;
    } else {
      const priority = prioritySchema.safeParse(typeof arg.priority === 'string' ? arg.priority.trim().toLowerCase() : arg.priority);
      if (!priority.success) {
        return { ok: false, refusal: 'priority must be low, normal or high, or null to clear it.' };
      }
      fields.priority = priority.data;
    }
  }

  if (given(arg.category)) {
    if (arg.category === null || (typeof arg.category === 'string' && arg.category.trim() === '')) {
      fields.category = null;
    } else {
      const category = itemCategorySchema.safeParse(arg.category);
      if (!category.success) {
        return {
          ok: false,
          refusal: `category must be one line of at most ${CATEGORY_LENGTH} characters, without tabs or line breaks, or null to clear it.`,
        };
      }
      fields.category = category.data;
    }
  }

  if (given(arg.colour)) {
    if (arg.colour === null || (typeof arg.colour === 'string' && arg.colour.trim() === '')) {
      fields.colour = null;
    } else {
      const colour = swatchSchema.safeParse(typeof arg.colour === 'string' ? arg.colour.trim().toLowerCase() : arg.colour);
      if (!colour.success) {
        return { ok: false, refusal: `colour must be one of ${SWATCHES.join(', ')}, or null to clear it.` };
      }
      fields.colour = colour.data;
    }
  }

  if (given(arg.due_date)) {
    if (arg.due_date === null || (typeof arg.due_date === 'string' && arg.due_date.trim() === '')) {
      fields.dueDate = null;
    } else {
      const date = setDueDateSchema.shape.dueDate.safeParse(typeof arg.due_date === 'string' ? arg.due_date.trim() : arg.due_date);
      if (!date.success || date.data === null) {
        return { ok: false, refusal: 'due_date must be a calendar date written YYYY-MM-DD, or null to clear it.' };
      }
      fields.dueDate = date.data;
    }
  }

  if (given(arg.status)) {
    const status = typeof arg.status === 'string' ? arg.status.trim().toLowerCase() : arg.status;
    if (typeof status === 'string' && /^waiting( for (a )?repl(y|ies))?$/.test(status.replace(/[\s_-]+/g, ' '))) {
      return {
        ok: false,
        refusal: `status cannot be waiting: waiting for a reply is not a status but a flag beside it. Give ${WAIT_INSTEAD} (and leave status out to keep it as it is), or stop_waiting to end a wait.`,
      };
    }
    if (!(STATUS_VALUES as readonly unknown[]).includes(status)) {
      return { ok: false, refusal: 'status must be to_do, in_progress or done.' };
    }
    fields.status = { to: status as 'to_do' | 'in_progress' | 'done' };
  }

  if (given(arg.wait) && arg.wait !== null) {
    const days = arg.wait;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MOST_FOLLOW_UP_DAYS) {
      return { ok: false, refusal: `wait must be a whole number of days from 1 to ${MOST_FOLLOW_UP_DAYS}.` };
    }
    if (fields.status?.to === 'done') {
      return { ok: false, refusal: 'wait cannot go with status done: a finished item is not waiting for a reply.' };
    }
    fields.wait = days;
  }
  return { ok: true, fields };
}

/** What the Panel arguments ask, by the names given: nothing resolved yet, which needs the Item's Workspace. */
export interface PanelsAsked {
  add: string[];
  remove: string[];
  /** A Panel's name, or `Inbox` to take it off every Panel and out of every Item holding it; absent to leave where it is. */
  moveTo?: string;
}

/** A list of Panel names: absent, null or empty is none, and anything but non-empty text is refused. */
export function readPanelNames(
  value: unknown,
  name: string,
): { ok: true; names: string[] } | { ok: false; refusal: string } {
  if (value === undefined || value === null) return { ok: true, names: [] };
  const wrong = { ok: false as const, refusal: `${name} must be a list of Panel names, at most ${MOST_PANELS_NAMED} of them.` };
  if (!Array.isArray(value) || value.length > MOST_PANELS_NAMED) return wrong;
  const names: string[] = [];
  for (const one of value) {
    if (typeof one !== 'string' || one.trim() === '') return wrong;
    names.push(one.trim());
  }
  return { ok: true, names };
}

function readPanelArgs(
  arg: Record<string, unknown>,
): { ok: true; asked?: PanelsAsked } | { ok: false; refusal: string } {
  const add = readPanelNames(arg.add_panels, 'add_panels');
  if (!add.ok) return add;
  const remove = readPanelNames(arg.remove_panels, 'remove_panels');
  if (!remove.ok) return remove;
  let moveTo: string | undefined;
  if (arg.move_to_panel !== undefined && arg.move_to_panel !== null && arg.move_to_panel !== '') {
    if (typeof arg.move_to_panel !== 'string' || arg.move_to_panel.trim() === '' || arg.move_to_panel.length > PANEL_GIVEN_MAX_LENGTH) {
      return { ok: false, refusal: 'move_to_panel must be the name of one Panel, or "Inbox".' };
    }
    moveTo = arg.move_to_panel.trim();
  }
  if (moveTo !== undefined && (add.names.length || remove.names.length)) {
    return { ok: false, refusal: 'move_to_panel cannot be combined with add_panels or remove_panels; give one or the other.' };
  }
  if (!add.names.length && !remove.names.length && moveTo === undefined) return { ok: true };
  return { ok: true, asked: { add: add.names, remove: remove.names, ...(moveTo !== undefined ? { moveTo } : {}) } };
}

/** A text argument: text, or null, which is the same as empty. */
function asText(
  value: unknown,
  name: string,
  limit: string,
): { ok: true; text: string } | { ok: false; refusal: string } {
  if (value === null) return { ok: true, text: '' };
  if (typeof value !== 'string') return { ok: false, refusal: `${name} must be text, ${limit}, or null to clear it.` };
  return { ok: true, text: value };
}

/** The Panels a call names, found: the Item's own Workspace's, or any Workspace's for one no Workspace has been chosen for. */
export interface PanelsResolved {
  add: PanelChoice[];
  remove: PanelChoice[];
  /** One Panel, or `inbox` to take it off every one and out of every Item holding it; absent to leave it be. */
  moveTo?: PanelChoice | 'inbox';
}

/**
 * Finds each Panel a call names (`findPanel`) in the Workspace the Item has, or
 * in every one where none has been chosen for it, and refuses the first it
 * cannot with what would do. **An Item belongs to one Workspace**, so the Panels
 * it is to be filed on must all be of one, and a Panel to take it off is one of
 * its own: an Item no Workspace has been chosen for is on none.
 */
export function resolveUpdatePanels(
  item: Item,
  catalogue: readonly ReadableWorkspace[],
  asked: PanelsAsked,
): { ok: true; panels: PanelsResolved } | { ok: false; refusal: string } {
  const scope = item.workspaceDecided ? item.workspaceId : null;
  const found = (names: readonly string[]) => {
    const panels: PanelChoice[] = [];
    for (const name of names) {
      const one = findPanel(catalogue, scope, name);
      if (!one.ok) return one;
      if (!panels.some((panel) => panel.id === one.panel.id)) panels.push(one.panel);
    }
    return { ok: true as const, panels };
  };

  if (asked.remove.length && scope === null) {
    return { ok: false, refusal: 'That item is on no Panel yet, and no workspace has been chosen for it, so remove_panels has nothing to take it off.' };
  }
  const add = found(asked.add);
  if (!add.ok) return add;
  const remove = found(asked.remove);
  if (!remove.ok) return remove;
  const both = add.panels.find((panel) => remove.panels.some((one) => one.id === panel.id));
  if (both) {
    return { ok: false, refusal: `${JSON.stringify(both.name)} is in both add_panels and remove_panels; name it in one.` };
  }

  let moveTo: PanelChoice | 'inbox' | undefined;
  if (asked.moveTo !== undefined) {
    if (foldName(asked.moveTo) === foldName(INBOX)) moveTo = 'inbox';
    else {
      const one = findPanel(catalogue, scope, asked.moveTo);
      if (!one.ok) return one;
      moveTo = one.panel;
    }
  }

  const landing = [...add.panels, ...(moveTo && moveTo !== 'inbox' ? [moveTo] : [])];
  // Panels of two stage lists are refused whole, before any is filed ("One flow per Item", issue 1992); the store checks the
  // Panels the Item is on already, as each filing is written.
  const stageList = (choice: PanelChoice) => {
    const panel = catalogue.flatMap((one) => one.panels).find((one) => one.id === choice.id);
    return { id: choice.id, name: choice.name, kind: panel?.kind ?? ('items' as const), stageListId: panel?.stageListId ?? null };
  };
  const crossing = secondListRefusal(item.title.trim() || UNTITLED, [], landing.map(stageList));
  if (crossing) return { ok: false, refusal: crossing };
  const workspaces = [...new Set(landing.map((panel) => panel.workspace))];
  if (workspaces.length > 1) {
    return {
      ok: false,
      refusal: `Those Panels are in different workspaces (${workspaces.map((name) => JSON.stringify(name)).join(', ')}), and an item belongs to one; name Panels of one workspace.`,
    };
  }
  return { ok: true, panels: { add: add.panels, remove: remove.panels, ...(moveTo !== undefined ? { moveTo } : {}) } };
}

/**
 * The time zone a wait counts its days on: that of the account's latest capture
 * that carried one the runtime can read, and UTC where none did - the source an
 * MCP capture's own due date is read on (`recentCapturedTimeZones`, issue
 * 1077). `zones` come most recent first.
 */
export function waitTimeZone(zones: readonly string[], at: Date): string {
  return zones.find((zone) => captureDay(at.toISOString(), zone) !== null) ?? 'UTC';
}

/** One command of the call, and the field it belongs to: a status is up to three. */
export interface PlannedStep {
  field: UpdateField;
  change: ChangeToRun;
}

/** What a call comes to against the Item as it stands: the commands to run, and the fields that already are so. */
export interface UpdatePlan {
  steps: PlannedStep[];
  /** Fields the Item already holds as asked, so nothing is written for them. */
  alreadySo: UpdateField[];
  /** The due date a wait gives, where one is asked for. */
  waitDue: string | null;
  /** The due date ending a wait gives, where that is asked for. */
  stopDue: string | null;
  /** The stage's own name, as the Item's Panels spell it, where the call sets one. */
  stageName: string | null;
  /** What was done about the Panels, in words, where the call asked about them. */
  panelsSaid: string | null;
  /** What was done about the files, in words, where the call asked about them. */
  filesSaid: string | null;
}

/** The files a call comes to once found and stored: those to take off the Item, and those already in R2 to record on it. */
export interface FilesResolved {
  remove: { id: string; filename: string }[];
  add: FileStored[];
}

/** Where an Item stands, for the status steps. */
function standing(item: Item): StatusState {
  return { status: itemStatus(item), started: item.startedAt !== null, waiting: item.waitingSince !== null, stage: item.stageId };
}

/** A status step as the command the row sends for it, which is what the form, the board and a connected app all send. */
export function commandOfStep(step: StatusStep, envelope: { commandId: string; issuedAt: string; workspaceId: string; itemId: string }, timeZone: string): CommandToRun {
  return step.name === 'set_done'
    ? { name: 'set_done', payload: { ...envelope, done: step.done, ...(step.stage !== undefined && { stageId: step.stage }) } }
    : step.name === 'set_started'
      ? { name: 'set_started', payload: { ...envelope, started: step.started, ...(step.stage !== undefined && { stageId: step.stage }) } }
      : step.name === 'stop_waiting'
        ? { name: 'stop_waiting', payload: step.replyDays === undefined ? envelope : { ...envelope, replyDays: step.replyDays, timeZone } }
        : { name: 'wait_for_reply', payload: { ...envelope, days: step.days, timeZone } };
}

/** A stage found by its name among the ones an Item's Panels offer. */
export type StageFound = { ok: true; stage: { id: string; name: string } } | { ok: false; refusal: string };

const stageNames = (groups: readonly StageGroup[]) =>
  groups.length === 1 && groups[0]!.panel === null
    ? groups[0]!.stages.map((stage) => JSON.stringify(stage.name)).join(', ')
    : groups.map((group) => `${JSON.stringify(group.panel)}: ${group.stages.map((stage) => JSON.stringify(stage.name)).join(', ')}`).join('; ');

/**
 * Finds the stage a call names among the stage choices the Item's own Panels
 * offer (`stageChoicesOf`, which the row's Status reads), by name and never by
 * id - a model knows the names it was shown - ignoring case. Refused, nothing
 * written, where:
 *
 * - the Item's Panels have no stages, or none by that name, which says the
 *   choices there are;
 * - **two different stage lists on its Panels both use the name**, which says
 *   which Panels, since choosing one for the app would put the Item in a column
 *   the person may not have meant ("Board view: connected apps see waiting as a
 *   status and can't set a stage", issue 1898).
 */
export function findStage(name: string, groups: readonly StageGroup[]): StageFound {
  if (groups.length === 0) {
    return {
      ok: false,
      refusal: 'That item is on no Panel that has stages, so there is no stage to put it at; its status is to_do, in_progress or done.',
    };
  }
  const folded = foldName(name);
  const matches = groups.flatMap((group) => group.stages.filter((stage) => foldName(stage.name) === folded).map((stage) => ({ group, stage })));
  if (matches.length === 0) {
    return { ok: false, refusal: `No stage of that item is called ${JSON.stringify(name)}. Its stages are ${stageNames(groups)}.` };
  }
  if (matches.length > 1) {
    const panels = matches.map(({ group }) => JSON.stringify(group.panel ?? 'its Panel'));
    return {
      ok: false,
      refusal: `${JSON.stringify(name)} is a stage of more than one list on that item's Panels (${panels.join(' and ')}), so it is unclear which you mean. Set it in Cockpit, or take the item off one of those Panels first.`,
    };
  }
  const { stage } = matches[0]!;
  return { ok: true, stage: { id: stage.id, name: stage.name } };
}

/**
 * The commands a call comes to for the Item as it stands, in the order they are
 * written: the texts, the priority, the status, then the due date - the status
 * before it so that a due date given beside a wait is the one that stays, as a
 * date picked after choosing a wait does on the form.
 *
 * **A field the Item already holds is written no more** and is named in
 * `alreadySo`, so the same call sent twice changes nothing new. The form reads
 * a title or description the same way, trimmed. A wait is the exception that
 * is compared on its result: waiting again moves nothing where the Item
 * already waits and is already due the day it would be - a finished Item's
 * kept wait is out of sight, so waiting again reopens it.
 */
export function planUpdate(
  item: Item,
  fields: UpdateFields,
  now: Date,
  timeZone: string,
  panels: PanelsResolved | null = null,
  files: FilesResolved | null = null,
  stage: { id: string; name: string } | null = null,
  replyDays: number = REPLY_DAYS,
): UpdatePlan {
  const issuedAt = now.toISOString();
  const envelope = () => ({ commandId: uuidv7(), issuedAt, workspaceId: item.workspaceId });
  const steps: PlannedStep[] = [];
  const alreadySo: UpdateField[] = [];
  const write = (field: UpdateField, change: ChangeToRun) => steps.push({ field, change });
  const same = (field: UpdateField) => alreadySo.push(field);

  if (fields.title !== undefined) {
    if (item.title.trim() === fields.title) same('title');
    else write('title', { name: 'set_title', payload: { ...envelope(), itemId: item.id, title: fields.title } });
  }
  if (fields.nextAction !== undefined) {
    if (asNextAction(item.nextAction) === asNextAction(fields.nextAction)) same('nextAction');
    else write('nextAction', { name: 'set_next_action', payload: { ...envelope(), itemId: item.id, nextAction: fields.nextAction } });
  }
  if (fields.description !== undefined) {
    if ((item.description?.trim() || null) === fields.description) same('description');
    else write('description', { name: 'set_description', payload: { ...envelope(), itemId: item.id, description: fields.description } });
  }
  if (fields.priority !== undefined) {
    if (item.priority === fields.priority) same('priority');
    else write('priority', { name: 'set_priority', payload: { ...envelope(), itemId: item.id, priority: fields.priority } });
  }

  if (fields.category !== undefined) {
    if (item.category?.trim() && fields.category !== null ? categoryKey(item.category) === categoryKey(fields.category) : (item.category?.trim() || null) === fields.category) same('category');
    else write('category', { name: 'set_item_category', payload: { ...envelope(), itemId: item.id, category: fields.category } });
  }

  if (fields.colour !== undefined) {
    if (item.colour === fields.colour) same('colour');
    else write('colour', { name: 'set_item_colour', payload: { ...envelope(), itemId: item.id, colour: fields.colour } });
  }

  // The row's own steps, one after the other, each from where the one before left the Item: a wait ended, the status or
  // stage, then a wait begun - so a wait never lands on a status it did not mean.
  let waitDue: string | null = null;
  const from = standing(item);
  let state = from;
  const run = (field: UpdateField, commands: StatusStep[]) => {
    if (!commands.length) return same(field);
    for (const step of commands) {
      write(field, commandOfStep(step, { ...envelope(), itemId: item.id }, timeZone));
      state = afterStep(state, step);
    }
  };
  // The wait is stopped from an open Item, since a finished Item's is out of sight and stopping it writes nothing: before
  // the status where that finishes it, after it where that reopens a finished one, so the wait is not back in sight.
  const reopens = from.status === 'done' && (stage !== null || (fields.status !== undefined && fields.status.to !== 'done'));
  // Ending a wait makes the Item due the account's reply delay from today (issue 1952).
  const replyDue = daysOnFrom(captureDay(issuedAt, timeZone)?.date ?? issuedAt.slice(0, 10), replyDays);
  if (fields.stopWaiting && !reopens) run('wait', stopWaitingSteps(state, replyDays));
  if (stage) run('stage', statusSteps(state, 'in_progress', stage.id));
  else if (fields.status !== undefined) run('status', statusSteps(state, fields.status.to));
  if (fields.stopWaiting && reopens) run('wait', stopWaitingSteps(state, replyDays));
  // Only where a wait is actually ended does its date replace the Item's.
  const stopDue = steps.some((step) => step.change.name === 'stop_waiting') ? replyDue : null;
  if (fields.wait !== undefined) {
    const today = captureDay(issuedAt, timeZone)?.date ?? issuedAt.slice(0, 10);
    waitDue = daysOnFrom(today, fields.wait);
    run('wait', from.waiting && from.status !== 'done' && item.dueDate === waitDue ? [] : waitSteps(state, fields.wait));
  }

  if (fields.dueDate !== undefined) {
    // Beside a wait, or the end of one, the date given is compared with the date that leaves, not the Item's own.
    const dueAfter = waitDue ?? stopDue ?? item.dueDate;
    if (fields.dueDate === dueAfter) same('dueDate');
    else write('dueDate', { name: 'set_due_date', payload: { ...envelope(), itemId: item.id, dueDate: fields.dueDate } });
  }

  // Filed last, so a status given beside them is the one the Item is filed with.
  let panelsSaid: string | null = null;
  if (panels) {
    const place = (panel: PanelChoice) => panelPlace(panel.dashboard, panel.name);
    const said: string[] = [];
    const own = (panel: PanelChoice) => ({ commandId: uuidv7(), issuedAt, workspaceId: panel.workspaceId, itemId: item.id });
    if (panels.remove.length) said.push(`taken off ${list(panels.remove.map(place))}`);
    if (panels.moveTo === 'inbox') {
      // An Item no Workspace has been chosen for is on no Panel already.
      if (item.workspaceDecided) {
        write('panels', { name: 'move_item_to_panel', payload: { ...envelope(), itemId: item.id, panelId: null, order: [] } });
        said.push('moved to the Inbox');
      } else same('panels');
    } else if (panels.moveTo) {
      write('panels', { name: 'move_item_to_panel', onTop: true, payload: { ...own(panels.moveTo), panelId: panels.moveTo.id } });
      said.push(`moved on top of ${place(panels.moveTo)}, off every other Panel it was on`);
    }
    // A swap (add beside remove) is one move for the first Panel added, naming the Panels it leaves, so the store sees the
    // Item leave one list as it joins another ("One flow per Item", issue 1992); a separate add would be refused first.
    const swap = !panels.moveTo && panels.add.length > 0 && panels.remove.length > 0;
    panels.add.forEach((panel, index) => {
      if (swap && index === 0) {
        const fromPanelIds = panels.remove.map((one) => one.id);
        write('panels', { name: 'move_item_to_panel', onTop: true, payload: { ...own(panel), panelId: panel.id, fromPanelIds } });
      } else write('panels', { name: 'add_item_to_panel', onTop: true, payload: { ...own(panel), panelId: panel.id } });
    });
    if (panels.add.length) said.push(`filed on top of ${list(panels.add.map(place))}`);
    // Taken off last, once it is on every Panel it lands on: a step leaving it on none would put it in the Inbox
    // (unless a card on a whiteboard files it, issue 2281).
    if (!swap) {
      for (const panel of panels.remove) {
        write('panels', { name: 'remove_item_from_panel', payload: { ...own(panel), panelId: panel.id } });
      }
    }
    panelsSaid = said.length ? said.join('; ') : null;
  }

  // Last: files taken off, then files recorded, which are already in R2 under the Item's key.
  let filesSaid: string | null = null;
  if (files && (files.remove.length || files.add.length)) {
    const said: string[] = [];
    for (const file of files.remove) {
      write('files', {
        name: 'remove_attachment',
        payload: { ...envelope(), itemId: item.id, attachmentId: file.id },
      });
    }
    if (files.remove.length) said.push(`removed ${list(files.remove.map((file) => JSON.stringify(oneLine(file.filename))))}`);
    for (const file of files.add) write('files', recordFile(file, item.id, item.workspaceId, issuedAt));
    if (files.add.length) said.push(`added ${describeAdded(files.add)}`);
    filesSaid = said.join('; ');
  }

  return { steps, alreadySo, waitDue, stopDue, stageName: stage?.name ?? null, panelsSaid, filesSaid };
}

/** What the model is told a field now is. */
function said(field: UpdateField, fields: UpdateFields, plan: UpdatePlan): string {
  switch (field) {
    case 'title':
      return `title to ${JSON.stringify(fields.title ?? '')}`;
    case 'priority':
      return `priority ${fields.priority ?? 'none'}`;
    case 'category':
      return `category ${fields.category ?? 'none'}`;
    case 'colour':
      return `colour ${fields.colour ?? 'none'}`;
    case 'dueDate':
      return `due date ${fields.dueDate ?? 'none'}`;
    case 'status':
      return `status ${STATUS_LABELS[fields.status?.to ?? 'to_do']}`;
    case 'stage':
      return `stage ${plan.stageName ?? fields.stage}, In progress`;
    case 'wait':
      if (fields.stopWaiting) return fields.dueDate === undefined && plan.stopDue ? `wait for a reply ended, due ${plan.stopDue}` : 'wait for a reply ended';
      return fields.dueDate === undefined ? `waiting for a reply, due ${plan.waitDue}` : 'waiting for a reply';
    case 'files':
      return plan.filesSaid ? `files: ${plan.filesSaid}` : FIELD_NAMES.files;
    case 'panels':
      return plan.panelsSaid ? `Panels: ${plan.panelsSaid}` : FIELD_NAMES.panels;
    default:
      return FIELD_NAMES[field];
  }
}

const list = (parts: string[]) =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** Said where a command stopped the call, by what the store gave as the reason. */
function whyItStopped(stopped: NonNullable<ChangesApplied['stopped']>): string {
  if (stopped.because === 'refused') return stopped.what;
  if (stopped.because === 'missing') return 'the item was finished or dismissed while this ran';
  return stopped.what;
}

/**
 * What the model is told after the store call: which fields changed, which
 * were already so, and - where a command was refused partway - which applied
 * before it and which did not, since what applied stays applied.
 */
export function describeUpdate(
  title: string,
  fields: UpdateFields,
  plan: UpdatePlan,
  applied: ChangesApplied | null,
  link: string,
): { reply: string } | { refusal: string } {
  const so = plan.alreadySo.length ? ` Already so: ${list(plan.alreadySo.map((f) => FIELD_NAMES[f]))}.` : '';
  if (plan.steps.length === 0) {
    return { reply: `Nothing to change on "${title}".${so}` };
  }

  const stoppedAt = applied?.stopped?.at ?? plan.steps.length;
  const fieldsInOrder = UPDATE_FIELDS.filter((field) => plan.steps.some((step) => step.field === field));
  const indexesOf = (field: UpdateField) => plan.steps.flatMap((step, i) => (step.field === field ? [i] : []));
  const changed = fieldsInOrder.filter((field) => indexesOf(field).every((i) => i < stoppedAt));
  // Renamed, it is named by what it was called, so the old title is not read as the rename having failed.
  const on = changed.includes('title') ? `on the item that was called "${title}"` : `on "${title}"`;

  if (!applied?.stopped) {
    return { reply: `Changed ${list(changed.map((f) => said(f, fields, plan)))} ${on}.${so} Open it: ${link}` };
  }

  const stopped = applied.stopped;
  const stoppedField = plan.steps[stopped.at]!.field;
  const notChanged = fieldsInOrder
    .filter((field) => !changed.includes(field))
    .map((field) => {
      if (field === stoppedField) {
        const partly = indexesOf(field).some((i) => i < stoppedAt);
        return `${FIELD_NAMES[field]} (refused${partly ? ' after part of it applied' : ''}: ${whyItStopped(stopped)})`;
      }
      return `${FIELD_NAMES[field]} (not attempted)`;
    });
  const did = changed.length ? `Changed ${list(changed.map((f) => said(f, fields, plan)))} ${on}.` : `Nothing was changed on "${title}".`;
  return { refusal: `${did} Not changed: ${notChanged.join('; ')}.${so}` };
}
