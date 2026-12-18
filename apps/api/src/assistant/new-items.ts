import {
  DESCRIPTION_MAX_LENGTH,
  NEXT_ACTION_LENGTH,
  TITLE_LENGTH,
  asNextAction,
  cutTo,
  panelPlace,
  panelTakesFilings,
  panelsInBoardOrder,
  textsFromCapture,
  type ReadableWorkspace,
} from '@cockpit/shared';
import { ASSISTANT_LIST_LIMIT, type AssistantProposal } from '@cockpit/shared/assistant';
import { z } from 'zod';
import type { ChangeAsked } from '../accounts/assistant.js';
import type { AssistantTool } from '../ai/prompts/assistant.v5.js';
import { listItemId } from '../domain/assistant.js';
import { namedTheSame } from '../domain/names.js';
import { findPanel, describePanels, panelNamesAllowed } from '../mcp/panels.js';

/**
 * New Items proposed from pasted text ("Assistant: turning a page of pasted
 * notes into Items means adding them one by one: propose a list you edit before
 * any is added", issue 2410): the tool Claude drafts the list with, how its
 * draft is read against this account, and the arguments the Items kept are added
 * with.
 *
 * **Claude only proposes.** Cockpit saves the list as a card, and what the person
 * keeps and edits is added by the Worker itself, through `create_item`, the one
 * way an app's capture is made. Claude is then told what was added.
 */

export const REVIEW_NEW_ITEMS = 'review_new_items';

const FIELDS = ['title', 'description', 'next_action', 'priority', 'due_date', 'workspace', 'panel'] as const;

/** The tool, naming this account's Workspaces and the Panels that take Items as they are now, as `create_item` does. */
export function reviewNewItemsTool(catalogue: readonly ReadableWorkspace[]): AssistantTool {
  const workspaces = catalogue.map((one) => one.workspace.name);
  const panels = panelNamesAllowed(catalogue);
  return {
    name: REVIEW_NEW_ITEMS,
    description: [
      'Propose new Items for the user to review before any is added. Call it when the user pastes notes, a mail or other text that holds things to do, asks for text to be turned into Items, or asks you to break an Item into steps, with your draft: one Item for each thing to do.',
      'Cockpit shows the list. The user edits a title, a Panel or a date, unticks what they do not want and presses Add, and Cockpit adds what they kept itself, exactly as they left it. Do not call create_item for these Items, and do not wait or ask for confirmation first. The answer to this call says what was added.',
      'Draft only what the text says: give a due date, priority or next action only where the text gives it, and never invent one. Write titles and descriptions in the language of the text.',
      `Workspaces: ${workspaces.length ? workspaces.map((name) => `"${name}"`).join(', ') : 'none yet'}. Leave workspace out for the open one. Panels that take items: ${describePanels(catalogue)}. Give a Panel only where the text plainly says where an Item belongs; it is then in the Inbox.`,
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: ASSISTANT_LIST_LIMIT,
          description: 'The proposed Items, in the order the text gives them.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', minLength: 1, maxLength: TITLE_LENGTH, description: `The title, one line of at most ${TITLE_LENGTH} characters.` },
              description: { type: 'string', description: 'More about it, only where the text says more.' },
              next_action: { type: 'string', maxLength: NEXT_ACTION_LENGTH, description: `What to do next, one line of at most ${NEXT_ACTION_LENGTH} characters, only where the text says it.` },
              priority: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Only where the text gives one.' },
              due_date: { type: 'string', description: 'YYYY-MM-DD, only where the text gives a date.' },
              workspace: { type: 'string', ...(workspaces.length ? { enum: workspaces } : {}), description: 'The Workspace by name; the open one if left out.' },
              panel: { type: 'string', ...(panels.length ? { enum: panels } : {}), description: 'The Panel by name, only where it plainly belongs on one.' },
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
  };
}

/** What Claude's draft comes to: the Items to hold on a card, or what to tell Claude. */
export type ProposalRead = { ok: true; items: ChangeAsked[] } | { ok: false; refusal: string };

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const date = z.iso.date();

/**
 * Reads Claude's draft against the account as it is now. **A draft with one
 * thing wrong is refused whole**, naming the Item and the Workspaces or Panels
 * there are, which is what lets Claude put it right on its next try. A Workspace
 * is the one named, else the open one, else none: the Item then waits in every
 * Inbox until one is chosen, as a capture with none does.
 */
export function readProposal(toolUseId: string, input: unknown, catalogue: readonly ReadableWorkspace[], open: string | null): ProposalRead {
  const given = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const extra = Object.keys(given).filter((name) => name !== 'items');
  if (extra.length > 0) return { ok: false, refusal: `${extra.join(', ')} ${extra.length === 1 ? 'is not an argument' : 'are not arguments'} of this tool; give items only.` };
  const drafts = given.items;
  if (!Array.isArray(drafts) || drafts.length === 0) return { ok: false, refusal: 'items has to list at least one Item to propose.' };
  if (drafts.length > ASSISTANT_LIST_LIMIT) return { ok: false, refusal: `A list holds at most ${ASSISTANT_LIST_LIMIT} Items. Propose the first ${ASSISTANT_LIST_LIMIT} and tell the user there are more.` };

  const workspaces = catalogue.map((one) => one.workspace);
  const items: ChangeAsked[] = [];
  for (const [at, draft] of drafts.entries()) {
    const refuse = (why: string): ProposalRead => ({ ok: false, refusal: `Item ${at + 1}: ${why} Nothing was proposed.` });
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return refuse('it has to be an object with at least a title.');
    const one = draft as Record<string, unknown>;
    const strange = Object.keys(one).filter((name) => !(FIELDS as readonly string[]).includes(name));
    if (strange.length > 0) return refuse(`${strange.join(', ')} ${strange.length === 1 ? 'is not a field' : 'are not fields'} of an Item here.`);

    const title = cutTo(oneLine(text(one.title) ?? ''), TITLE_LENGTH);
    if (title === '') return refuse('it needs a title.');
    const priority = one.priority === undefined || one.priority === null || one.priority === '' ? null : typeof one.priority === 'string' ? one.priority.trim().toLowerCase() : '';
    if (priority !== null && priority !== 'low' && priority !== 'normal' && priority !== 'high') return refuse('priority has to be low, normal or high.');
    const dueDate = text(one.due_date);
    if (dueDate !== null && !date.safeParse(dueDate).success) return refuse('due_date has to be a calendar date written YYYY-MM-DD.');

    let workspace = text(one.workspace) === null ? namedTheSame(workspaces, open ?? '') : namedTheSame(workspaces, text(one.workspace)!);
    if (text(one.workspace) !== null && !workspace) {
      return refuse(`No workspace is called ${JSON.stringify(text(one.workspace))}. The workspaces are ${workspaces.map((one) => `"${one.name}"`).join(', ')}; or leave workspace out.`);
    }
    let panelId: string | null = null;
    if (text(one.panel) !== null) {
      const found = findPanel(catalogue, workspace?.id ?? null, text(one.panel)!);
      if (!found.ok) return refuse(found.refusal);
      panelId = found.panel.id;
      workspace ??= workspaces.find((one) => one.id === found.panel.workspaceId);
    }

    const proposal: AssistantProposal = {
      description: text(one.description) === null ? null : cutTo(text(one.description)!, DESCRIPTION_MAX_LENGTH),
      nextAction: asNextAction(cutTo(oneLine(text(one.next_action) ?? ''), NEXT_ACTION_LENGTH)),
      priority,
      dueDate,
      workspaceId: workspace?.id ?? null,
      panelId,
    };
    items.push({
      toolUseId: listItemId(toolUseId, at + 1),
      status: 'waiting',
      card: true,
      shown: { what: 'add', itemId: null, workspaceId: null, title, fields: [], why: null, proposal },
      tool: REVIEW_NEW_ITEMS,
      input: one,
    });
  }
  return { ok: true, items };
}

/** What an Item is added with: the arguments of `create_item`, and what to say of what was left as it was not asked. */
export type AddedWith = { ok: true; args: Record<string, unknown>; note: string | null } | { ok: false; refusal: string };

/** Its Panel was deleted, or is no longer one that takes Items, since the list was shown. */
export const PANEL_GONE = 'Its Panel was deleted, so it went to the Inbox.';
export const PANEL_NO_LONGER_TAKES_ITEMS = 'Its Panel no longer takes Items, so it went to the Inbox.';
export const WORKSPACE_GONE = 'Its Workspace was deleted, so it was not added.';

/**
 * The arguments `create_item` adds a kept Item with, from the Item as the
 * person left it: its title is given, so it is kept as given, as an app's
 * capture keeps it. **A Panel is found by its id in the account as it is now**:
 * one deleted since goes to the Inbox, and the list says so.
 */
export function addedWith(title: string, proposal: AssistantProposal, catalogue: readonly ReadableWorkspace[]): AddedWith {
  const scope = proposal.workspaceId === null ? catalogue : catalogue.filter((one) => one.workspace.id === proposal.workspaceId);
  if (proposal.workspaceId !== null && scope.length === 0) return { ok: false, refusal: WORKSPACE_GONE };

  let note: string | null = null;
  let panel: { workspace: string; place: string } | null = null;
  if (proposal.panelId !== null) {
    for (const one of scope) {
      const found = panelsInBoardOrder(one).find((candidate) => candidate.id === proposal.panelId);
      if (!found) continue;
      if (!panelTakesFilings(found)) note = PANEL_NO_LONGER_TAKES_ITEMS;
      else panel = { workspace: one.workspace.name, place: panelPlace(one.dashboards.find((dashboard) => dashboard.id === found.dashboardId)?.name ?? '', found.name) };
    }
    if (!panel && note === null) note = PANEL_GONE;
  }

  const workspace = panel?.workspace ?? scope.find((one) => one.workspace.id === proposal.workspaceId)?.workspace.name;
  return {
    ok: true,
    note,
    args: {
      message: proposal.description ?? title,
      // With no description, the title alone is the message where capture would name the Item by it unchanged, so it has no
      // description of its own. Otherwise (Markdown or runs of spaces in it) it is given, and kept as given, with itself as description.
      ...(proposal.description === null && textsFromCapture(title).title === title ? {} : { title }),
      ...(workspace ? { workspace } : {}),
      ...(panel ? { panels: [panel.place] } : {}),
      ...(proposal.nextAction ? { next_action: proposal.nextAction } : {}),
      ...(proposal.priority ? { priority: proposal.priority } : {}),
      ...(proposal.dueDate ? { due_date: proposal.dueDate } : {}),
    },
  };
}
