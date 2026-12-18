import { z } from 'zod';
import { NEXT_ACTION_LENGTH, TITLE_LENGTH, asNextAction, cutTo, itemDescriptionSchema, itemTitleSchema } from '@cockpit/shared';
import type { AssistantChange, AssistantKeptItem, AssistantProposal } from '@cockpit/shared/assistant';

/**
 * The list of proposed Items ("Assistant: turning a page of pasted notes into
 * Items means adding them one by one: propose a list you edit before any is
 * added", issue 2410): what the person may leave on it, and what Claude is told
 * of how it went. Decisions over values already read, so they are proved with
 * nothing real (tests/unit/domain/assistant-list.test.ts).
 */

/** An Item of the list as it is saved: its title, and the rest the person may edit. */
export interface ListedItem {
  id: string;
  title: string;
  proposal: AssistantProposal;
}

/** What Add came to, the person's edits checked against the list as it was saved. */
export type KeptRead =
  | {
      ok: true;
      /** The Items still waiting that were kept, in the list's order, as the person left them. */
      kept: ListedItem[];
      /** The Items still waiting that were left out. */
      left: string[];
    }
  | { ok: false; why: string };

const date = z.iso.date();
const priority = z.enum(['high', 'normal', 'low']);
const oneLine = (text: string) => !/[\t\r\n]/.test(text);

/**
 * Checks what was kept against the Items still waiting on the list.
 *
 * - **Only an Item the list proposed is taken**, by its id, and only its title
 *   and the fields a person may edit. A row the list never held is refused whole,
 *   so nothing is added from one.
 * - **An Item no longer waiting is skipped**: another tab added it, or it was left
 *   out already, so Add again can never add one twice.
 * - **An empty or invalid title refuses the whole Add**, before anything is added.
 * - A waiting Item that was not sent was unticked, and is left out.
 */
export function readKept(waiting: readonly ListedItem[], everyId: ReadonlySet<string>, sent: readonly AssistantKeptItem[]): KeptRead {
  const edits = new Map<string, AssistantKeptItem>();
  for (const one of sent) {
    if (!everyId.has(one.id)) return { ok: false, why: 'That list holds no such Item, so nothing was added.' };
    edits.set(one.id, one);
  }
  const kept: ListedItem[] = [];
  const left: string[] = [];
  for (const item of waiting) {
    const edit = edits.get(item.id);
    if (!edit) {
      left.push(item.id);
      continue;
    }
    const read = readEdit(item, edit);
    if (!read.ok) return read;
    kept.push(read.item);
  }
  return { ok: true, kept, left };
}

function readEdit(item: ListedItem, edit: AssistantKeptItem): { ok: true; item: ListedItem } | { ok: false; why: string } {
  const title = itemTitleSchema.safeParse(edit.title);
  if (edit.title.trim() === '') return { ok: false, why: 'Every Item added needs a title, so nothing was added.' };
  if (!title.success || title.data === '') return { ok: false, why: `The title "${cutTo(edit.title.replace(/\s+/gu, ' ').trim(), 40)}" has to be one line of at most ${TITLE_LENGTH} characters, so nothing was added.` };

  const description = itemDescriptionSchema.safeParse(edit.description ?? '');
  if (!description.success) return { ok: false, why: `The description of "${title.data}" is too long, so nothing was added.` };

  const nextAction = asNextAction(edit.nextAction);
  if (nextAction !== null && (nextAction.length > NEXT_ACTION_LENGTH || !oneLine(nextAction))) {
    return { ok: false, why: `The next action of "${title.data}" has to be one short line, so nothing was added.` };
  }
  if (edit.priority !== null && !priority.safeParse(edit.priority).success) return { ok: false, why: `The priority of "${title.data}" is not one there is, so nothing was added.` };
  if (edit.dueDate !== null && !date.safeParse(edit.dueDate).success) return { ok: false, why: `The due date of "${title.data}" is not a date, so nothing was added.` };

  return {
    ok: true,
    item: {
      id: item.id,
      title: title.data,
      // The workspace is the one proposed: a person changes the Panel within it, never to another workspace's.
      proposal: { ...item.proposal, description: description.data === '' ? null : description.data, nextAction, priority: edit.priority, dueDate: edit.dueDate, panelId: edit.panelId },
    },
  };
}

/** A saved Item of the list: how it stands, and what the list says of it. */
export interface ListRow {
  status: 'waiting' | 'started' | 'done' | 'refused' | 'declined';
  shown: Pick<AssistantChange, 'title' | 'why' | 'fields'>;
}

/** One Item of the list as Claude is told how it went. */
function lineOf({ status, shown }: ListRow): string {
  const place = shown.fields.find((field) => field.field === 'panels')?.to ?? 'the Inbox';
  const said = (words: string) => `- "${shown.title}": ${words}${shown.why ? ` (${shown.why})` : ''}`;
  switch (status) {
    case 'done':
      return said(`added to ${place}`);
    case 'refused':
      return said('not added');
    case 'started':
      return said('cut off, so it may have been added; look before adding it again');
    case 'declined':
      return said('not added: the user left it out');
    case 'waiting':
      return said('not added yet');
  }
}

/**
 * What Claude is told of a list, with `opening` first and then how it went for
 * each Item. **Said in Cockpit's words from what was added**, since the user may
 * have edited what Claude proposed.
 */
export function listResult(rows: readonly ListRow[], opening: string): string {
  return [opening, ...rows.map(lineOf)].join('\n');
}

/** The first words of what Claude is told once Add was pressed and every Item kept was tried. */
export function addedOpening(rows: readonly ListRow[]): string {
  return `The user pressed Add on the list: ${rows.filter((row) => row.status === 'done').length} of ${rows.length} Items were added, as the user left them.`;
}
