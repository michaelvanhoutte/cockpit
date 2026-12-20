import {
  CATEGORY_LENGTH,
  MOST_FOLLOW_UP_DAYS,
  NEXT_ACTION_LENGTH,
  TITLE_LENGTH,
  CAPTURED_WORDS_LIMIT,
  capturedWordsSchema,
  panelPlace,
  cutTo,
  prioritySchema,
  statusSteps,
  afterStep,
  uuidv7,
  waitSteps,
  type Priority,
  type ReadableWorkspace,
  type StatusStep,
  type Workspace,
} from '@cockpit/shared';
import { SWATCHES, type Swatch } from '@cockpit/shared/board';
import type { CommandToRun } from '../accounts/answer.js';
import { namedTheSame } from '../domain/names.js';
import { ADD_FILES_SCHEMA, readAddFiles, type FileToAdd } from './files.js';
import { describePanels, findPanel, panelNamesAllowed } from './panels.js';
import { MOST_PANELS_NAMED, WAIT_INSTEAD, commandOfStep, readFieldArgs, readPanelNames, type UpdateFields } from './update-item.js';

/**
 * The tool an app connected to Cockpit captures with ("Connect Claude to
 * Cockpit, and capture an item from it", issue 599): what it is called, what
 * it says it does, and how its arguments are read against the account they
 * will be captured into.
 *
 * Pure, and proved at L1 (tests/unit/mcp/create-item.test.ts). Whether it is
 * reachable, whose account it reads and what it writes is the Worker's
 * (`mcp/server.ts`), proved at L2.
 */

export const CREATE_ITEM = 'create_item';

/**
 * The server's whole instruction to the model, a line per tool that needs one:
 * the model decides when to call, and this is the one hint it needs.
 * `find_items` is said both for a question about what is in Cockpit and for
 * the check before capturing something already there ("Find items in Cockpit
 * by text and condition, over MCP", issue 1242). `delete_item` is named for
 * what the person says, delete or remove, and `restore_item` for undoing it
 * ("MCP changes and deletes: add delete_item and restore_item", issue 1810),
 * and `update_item` for changing one ("MCP changes and deletes: add update_item",
 * issue 1811).
 */
export const SERVER_INSTRUCTIONS = [
  'Use create_item when the user asks to capture, note or remember something in Cockpit, with the title, priority, due date, status, Panel or files they name.',
  'Use find_items when the user asks what is in Cockpit, and before capturing something that may already be there.',
  'Use update_item when the user asks to change an item in Cockpit: its title, next action, description, priority, due date, status, stage, wait for a reply, Panels or files.',
  'Use delete_item when the user asks to delete or remove something in Cockpit, and restore_item to undo it.',
  'Use read_whiteboard when the user asks what a whiteboard in Cockpit holds, create_whiteboard to add a whiteboard to a Dashboard, and edit_whiteboard to arrange one: its boxes, cards, links between items and free lines, in one list that applies whole or not at all.',
  'Use read_structure when the user asks how their Cockpit is arranged: the Workspaces and their Dashboards, or what one Workspace or Dashboard holds, its Panels and their settings.',
  'Use edit_workspaces when the user asks to make, rename, recolour or reorder Workspaces, in one list that applies whole or not at all; read them with read_structure first.',
  'Use edit_dashboards when the user asks to add, rename, reorder, delete or restore Dashboards, or to add, rename, move or delete the Sections on one, in one list that applies whole or not at all; read them with read_structure first.',
  'Use edit_panels when the user asks to add a Panel (of items or a Filter panel) or to rename, move, colour, sort, place, delete or restore one, such as a Panel next to another, or to set one up (its view and columns, grouping (none, by category or by date), Suggest in the Inbox, where new note sections go, the card size of a whiteboard, its stages, or the conditions and Group by of a Filter panel), in one list that applies whole or not at all; read the Dashboard with read_structure first.',
  'When a prompt from Cockpit names a run id, call report_run as your first step with that run id and your conversation id, and again as the task stands: needs_you, ready, done or dropped; later calls need only the conversation id.',
].join(' ');


/** The tool as `tools/list` answers it: a JSON Schema the client shows the model. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: false;
  };
}

/**
 * The tool, naming this account's workspaces and the Panels that take items as
 * they are now.
 *
 * **Named twice, in the description and as an `enum`**, because clients use
 * them differently: some show the model only the description, and a schema
 * with an `enum` lets a client that validates refuse a name before asking.
 * An account with no workspaces, or no Panels, gets no `enum` at all rather than
 * an empty one, which a validating client would read as "no value is allowed".
 */
export function createItemTool(catalogue: readonly ReadableWorkspace[]): ToolDefinition {
  const workspaceNames = catalogue.map((one) => one.workspace.name);
  const panelNames = panelNamesAllowed(catalogue);
  const named = (names: string[]) => (names.length ? names.map((n) => `"${n}"`).join(', ') : 'none yet');
  return {
    name: CREATE_ITEM,
    description: [
      "Capture a note into the user's Cockpit, the way they would type it into its capture box.",
      'Cockpit proposes a title and a fuller description from the message itself; give title and it is kept as given, and the message becomes the description. Title the content, not the act of saving it: no "vastleggen" or "save" in it.',
      `Every field the capture box sets can be given: title, next_action, priority (low, normal or high), category (one line of at most ${CATEGORY_LENGTH} characters, which a Panel can sort and group by), colour (one of ${SWATCHES.join(', ')}, a mark of the user's own that shows as a stripe down the item's left edge), due_date (YYYY-MM-DD), status (to_do, in_progress or done), wait (how many days to wait for a reply: waiting is a flag beside the status, not a status), panels and add_files (files to attach, as base64, at most 10 MB together).`,
      `Workspaces: ${named(workspaceNames)}. Leave workspace out when it is unclear, and the item waits in every Inbox for the user to decide; with panels it is filed on them, on top, in the Panels' workspace.`,
      `Panels that take items: ${describePanels(catalogue)}. A Panel is named as above, in any case, within the workspace; where several share a name, write Dashboard ▸ Panel.`,
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          minLength: 1,
          maxLength: MESSAGE_LIMIT,
          description: 'The note, in the user\'s words.',
        },
        workspace: {
          type: 'string',
          ...(workspaceNames.length ? { enum: workspaceNames } : {}),
          description: 'Which workspace it belongs to, by name.',
        },
        title: {
          type: 'string',
          maxLength: TITLE_LENGTH,
          description: `The title, one line of at most ${TITLE_LENGTH} characters. Given, the message becomes the description.`,
        },
        next_action: {
          type: 'string',
          maxLength: NEXT_ACTION_LENGTH,
          description: `What to do next, one line of at most ${NEXT_ACTION_LENGTH} characters.`,
        },
        priority: { type: 'string', enum: [...prioritySchema.options], description: 'low, normal or high.' },
        category: { type: 'string', maxLength: CATEGORY_LENGTH, description: `The category, one line of at most ${CATEGORY_LENGTH} characters.` },
        colour: { type: 'string', enum: [...SWATCHES], description: `One of ${SWATCHES.join(', ')}, drawn as a stripe down the item's left edge.` },
        due_date: { type: 'string', description: 'The due date as YYYY-MM-DD.' },
        status: {
          type: 'string',
          enum: ['to_do', 'in_progress', 'done'],
          description: 'to_do, in_progress or done. To do if left out. Waiting for a reply is no status: give wait.',
        },
        wait: {
          type: 'integer',
          minimum: 1,
          maximum: MOST_FOLLOW_UP_DAYS,
          description: `Wait for a reply: how many days, 1 to ${MOST_FOLLOW_UP_DAYS}. The item is due that many days from today, and has the status given beside it. Not with status done.`,
        },
        panels: {
          type: 'array',
          items: { type: 'string', ...(panelNames.length ? { enum: panelNames } : {}), description: 'A Panel to file the item on, by name.' },
          maxItems: MOST_PANELS_NAMED,
          description: 'Panels to file the item on, by name, instead of the Inbox; it goes on top of each.',
        },
        add_files: ADD_FILES_SCHEMA,
      },
      required: ['message'],
      additionalProperties: false,
    },
  };
}

/** The capture page's own limit, read off the contract rather than written again. */
const MESSAGE_LIMIT = CAPTURED_WORDS_LIMIT;

/** What a call's arguments come to: a capture to make, or what to tell the model. */
export type ReadCapture =
  | {
      ok: true;
      message: string;
      workspaceId: string;
      /** False where no workspace was named and no Panel was, which is the capture page's "Not sure yet". */
      decided: boolean;
      title?: string;
      nextAction?: string;
      priority?: Priority;
      category?: string;
      colour?: Swatch;
      dueDate?: string;
      /** A status other than to do, which the capture is followed by the steps to. */
      status?: NonNullable<UpdateFields['status']>;
      /** How many days to wait for a reply, which the capture is followed by a wait of. */
      wait?: number;
      /** The Panels to file it on, found: each of the one workspace. */
      panels: { id: string; place: string }[];
      /** The files to attach, read and checked, not yet decoded. */
      files: FileToAdd[];
    }
  | { ok: false; refusal: string };

const ARGUMENTS = [
  'message',
  'workspace',
  'title',
  'next_action',
  'priority',
  'category',
  'colour',
  'due_date',
  'status',
  'wait',
  'panels',
  'add_files',
] as const;

/**
 * Reads a call's arguments against the account as it is at the moment of the
 * call - not as it was when the tool was listed, since a workspace can be
 * renamed or deleted in between.
 *
 * - The message is held to the capture page's own rule (the contract's
 *   `capturedWordsSchema`), so it trims and is 1 to 60,000 characters.
 * - The title, next action, priority, due date and status are held to the
 *   Item form's own rules (`readFieldArgs`); one given empty is left out, since
 *   a new item has nothing to clear.
 * - A name is matched the way the account itself compares names (`namedTheSame`), so
 *   "work" finds "Work", and a Panel's as `findPanel` does, in the workspace named.
 * - A name that matches nothing is refused with the names there are, which is
 *   what lets the model put it right on its next try.
 * - **With Panels and no workspace** the item is filed in the workspace of the
 *   Panels, which must all be one, as Capture's *Any workspace* does.
 * - No workspace and no Panel lands undecided, recorded against the first workspace
 *   as the capture page records one against the workspace it was opened from.
 *   With no workspace at all there is nowhere to record it, which the capture
 *   page answers by offering to make one, and this answers in words.
 * - An argument this tool does not have, `type` among them, is refused by name:
 *   ignored in silence, a caller would believe it honoured.
 */
export function readCapture(args: unknown, catalogue: readonly ReadableWorkspace[]): ReadCapture {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const workspaces = catalogue.map((one) => one.workspace);

  const message = capturedWordsSchema.safeParse(given.message);
  if (!message.success) {
    return {
      ok: false,
      refusal: `message must be between 1 and ${MESSAGE_LIMIT.toLocaleString('en')} characters of text.`,
    };
  }

  const names = (rows: readonly { name: string }[]) => rows.map((row) => `"${row.name}"`).join(', ');

  const strange = Object.keys(given).filter((name) => !(ARGUMENTS as readonly string[]).includes(name));
  if (strange.length) {
    return {
      ok: false,
      refusal: `${strange.join(', ')} ${strange.length === 1 ? 'is not an argument' : 'are not arguments'} of create_item; leave ${strange.length === 1 ? 'it' : 'them'} out.${strange.includes('days') ? ` To wait for a reply give ${WAIT_INSTEAD}.` : ''}`,
    };
  }

  let workspace: Workspace | undefined;
  if (given.workspace !== undefined && given.workspace !== null && given.workspace !== '') {
    if (typeof given.workspace === 'string') workspace = namedTheSame(workspaces, given.workspace);
    if (!workspace) {
      return {
        ok: false,
        refusal: workspaces.length
          ? `No workspace is called ${JSON.stringify(given.workspace)}. The workspaces are ${names(workspaces)}; or leave workspace out.`
          : 'There are no workspaces yet; leave workspace out.',
      };
    }
  }

  const form = readFieldArgs(given);
  if (!form.ok) return form;
  const { title, nextAction, priority, category, colour, dueDate, status, wait } = form.fields;

  const files = readAddFiles(given.add_files);
  if (!files.ok) return files;

  const asked = readPanelNames(given.panels, 'panels');
  if (!asked.ok) return asked;
  const panels: { id: string; place: string; workspace: Workspace }[] = [];
  for (const name of asked.names) {
    const found = findPanel(catalogue, workspace?.id ?? null, name);
    if (!found.ok) return found;
    if (!panels.some((panel) => panel.id === found.panel.id)) {
      panels.push({
        id: found.panel.id,
        place: panelPlace(found.panel.dashboard, found.panel.name),
        workspace: workspaces.find((one) => one.id === found.panel.workspaceId)!,
      });
    }
  }
  const panelsIn = [...new Set(panels.map((panel) => panel.workspace))];
  if (panelsIn.length > 1) {
    return {
      ok: false,
      refusal: `Those Panels are in different workspaces (${names(panelsIn)}), and an item belongs to one; name Panels of one workspace.`,
    };
  }
  workspace ??= panelsIn[0];

  const into = workspace ?? workspaces[0];
  if (!into) {
    return {
      ok: false,
      refusal: 'This Cockpit has no workspace yet, so there is nowhere to capture into. Make one in Cockpit first.',
    };
  }

  return {
    ok: true,
    message: message.data,
    workspaceId: into.id,
    decided: workspace !== undefined,
    ...(title ? { title } : {}),
    ...(nextAction ? { nextAction } : {}),
    ...(priority ? { priority } : {}),
    ...(category ? { category } : {}),
    ...(colour ? { colour } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(status && status.to !== 'to_do' ? { status } : {}),
    ...(wait !== undefined ? { wait } : {}),
    panels: panels.map(({ id, place }) => ({ id, place })),
    files: files.files,
  };
}

/**
 * The commands that follow a capture to leave the new item with the status asked
 * for, as the row's own steps do (`packages/shared`), and the due date set
 * after a wait so that the one given beside it is the one that stays. Run in the
 * store call the capture is in, one after the other.
 */
export function stepsAfterCapture(
  read: Extract<ReadCapture, { ok: true }>,
  itemId: string,
  issuedAt: string,
  timeZone: string,
): CommandToRun[] {
  if (!read.status && read.wait === undefined && !read.category && !read.colour) return [];
  const fresh = { status: 'to_do' as const, started: false, waiting: false };
  const first = read.status ? statusSteps(fresh, read.status.to) : [];
  const steps: StatusStep[] = [...first, ...(read.wait === undefined ? [] : waitSteps(first.reduce(afterStep, fresh), read.wait))];
  const e = () => ({ commandId: uuidv7(), issuedAt, workspaceId: read.workspaceId, itemId });
  const commands = steps.map<CommandToRun>((step) => commandOfStep(step, e(), timeZone));
  if (read.wait !== undefined && read.dueDate) {
    commands.push({ name: 'set_due_date', payload: { ...e(), dueDate: read.dueDate } });
  }
  if (read.category) commands.push({ name: 'set_item_category', payload: { ...e(), category: read.category } });
  if (read.colour) commands.push({ name: 'set_item_colour', payload: { ...e(), colour: read.colour } });
  return commands;
}

/**
 * What a capture says it was sent by: the app's registered name, trimmed and
 * cut to what a sender may be - without cutting a character in half, which a
 * name of emoji at the limit would otherwise end in - or `null` for an app
 * that registered no name worth showing.
 */
export function senderFrom(clientName: string): string | null {
  const sender = cutTo(clientName.trim(), TITLE_LENGTH).trim();
  return sender || null;
}
