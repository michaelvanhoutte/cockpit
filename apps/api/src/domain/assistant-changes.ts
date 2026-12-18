import { cutTo } from '@cockpit/shared';
import type { AssistantChange } from '@cockpit/shared/assistant';

/**
 * What the assistant's changes come to ("Assistant: it can talk about your
 * Items but not change them: let it add, change and delete them, asking first
 * before a delete or more than five", issue 2409): which ask first on a card,
 * and what the chat says each did. Decisions over values already read, so they
 * are proved with nothing real (tests/unit/domain/assistant-changes.test.ts).
 */

/** A change Claude asked for, as far as asking first is concerned. */
export type AskedChange =
  | { kind: 'add' }
  | { kind: 'change'; itemId: string; removesFiles: boolean }
  | { kind: 'delete'; itemId: string }
  | { kind: 'restore'; itemId: string }
  /** A list of changes to Workspaces, Dashboards, Panels or a whiteboard ("Assistant: setting up a Workspace takes a form per Dashboard and Panel"), `early` where a list before it in the same answer meant it was checked only at Yes. */
  | { kind: 'layout'; early: boolean };

/** How many Items one reply may add or change before it asks. */
export const ITEMS_BEFORE_ASKING = 5;

/**
 * Whether changes Claude asked for together wait on a card, `touched` being the
 * Items this reply has added or changed already. **A delete, a file removed and any change to
 * the layout always ask**, and so does every Item past the fifth: an Item changed again is
 * counted once, and each one added counts. Asked for together, they wait
 * together, so six at once make none before Yes; asked one at a time, the
 * first five are made before the card appears.
 */
export function asksFirst(changes: readonly AskedChange[], touched: ReadonlySet<string>): boolean {
  if (changes.some((change) => change.kind === 'delete' || change.kind === 'layout' || (change.kind === 'change' && change.removesFiles))) return true;
  const items = new Set(touched);
  let added = 0;
  for (const change of changes) {
    if (change.kind === 'add') added += 1;
    else if (change.kind !== 'layout') items.add(change.itemId);
  }
  return items.size + added > ITEMS_BEFORE_ASKING;
}

/** What the chat shows of an Item, read from Cockpit before and after a change. */
export interface ItemFacts {
  workspaceId: string;
  title: string;
  dueDate: string | null;
  /** As every screen names it: To do, a stage, Done or an ending. */
  status: string;
  priority: string | null;
  /** "Dashboard ▸ Panel" for each Panel it is on. */
  places: string[];
  nextAction: string | null;
  description: string | null;
  category: string | null;
  colour: string | null;
  /** Whether it waits for a reply, a flag beside its status. */
  waiting: boolean;
  files: string[];
  dismissed: boolean;
}

/** How much of a description the chat shows. */
export const DESCRIPTION_SHOWN = 80;

type Field = AssistantChange['fields'][number];

const described = (text: string | null): string | null => {
  const trimmed = (text ?? '').trim();
  return trimmed === '' ? null : cutTo(trimmed.replace(/\s+/g, ' '), DESCRIPTION_SHOWN);
};
const listed = (names: readonly string[], none: string | null): string | null => (names.length === 0 ? none : names.join(', '));

/** Each field as the chat shows it, in the order it lists them. */
function shownOf(facts: ItemFacts): Record<string, string | null> {
  return {
    title: facts.title,
    dueDate: facts.dueDate,
    status: facts.status,
    priority: facts.priority,
    panels: listed(facts.places, 'Inbox'),
    nextAction: described(facts.nextAction),
    description: described(facts.description),
    category: facts.category,
    colour: facts.colour,
    waiting: facts.waiting ? WAITING : null,
    files: listed(facts.files, null),
  };
}

/** What the chat shows for an Item that waits for a reply. */
const WAITING = 'yes';

/** The fields a made change moved, each with its value before and after. */
export function fieldsChanged(before: ItemFacts, after: ItemFacts): Field[] {
  const was = shownOf(before);
  const now = shownOf(after);
  return Object.keys(now).flatMap((field) => (was[field] === now[field] ? [] : [{ field, from: was[field] ?? null, to: now[field] ?? null }]));
}

/** How much of an old description Claude is told: it is sent again with every later message, and one can be 60,000 characters. */
export const OLD_TEXT_TOLD = 3_000;

/**
 * What Claude is told of a description or next action a change replaced or
 * cleared: the old text, whole up to `OLD_TEXT_TOLD`, since the chat keeps only
 * its start. Saved with the change's result, so it can put the text back when asked.
 */
export function textsReplaced(before: ItemFacts, after: ItemFacts): string {
  const names = { description: 'description', nextAction: 'next action' } as const;
  return (['description', 'nextAction'] as const)
    .flatMap((field) => {
      const was = before[field]?.trim() ?? '';
      if (was === '' || was === (after[field]?.trim() ?? '')) return [];
      if (was.length <= OLD_TEXT_TOLD) return [`The ${names[field]} it had before, whole, to put back if asked:\n${was}`];
      return [`The ${names[field]} it had before, its first ${OLD_TEXT_TOLD.toLocaleString('en')} characters of ${was.length.toLocaleString('en')}, to put back if asked; the rest is not kept:\n${cutTo(was, OLD_TEXT_TOLD)}`];
    })
    .join('\n\n');
}

/** The fields an Item is added with, as the chat lists them: the title is said apart. */
export function fieldsAdded(after: ItemFacts): Field[] {
  const now = shownOf(after);
  return Object.entries(now).flatMap(([field, to]) => (field === 'title' || to === null || (field === 'status' && to === 'To do') || (field === 'panels' && to === 'Inbox') ? [] : [{ field, from: null, to }]));
}

/** What an `update_item` call asks of each field, in the arguments' own words, not yet checked against the Item. */
export interface AskedFields {
  title?: string;
  nextAction?: string;
  description?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  status?: { to: 'to_do' | 'in_progress' | 'done' };
  stage?: string;
  category?: string | null;
  colour?: string | null;
  wait?: number;
  stopWaiting?: true;
  panels?: { add: string[]; remove: string[]; moveTo?: string };
  files?: { remove: string[]; add: readonly { name: string }[] };
}

/** Whether a place, "Dashboard ▸ Panel", is the Panel named, as a name alone or with its Dashboard. */
const isPlace = (place: string, name: string): boolean => {
  const [one, other] = [place.toLowerCase(), name.trim().toLowerCase()];
  return one === other || one.endsWith(` ▸ ${other}`);
};

const STATUS_WORDS = { to_do: 'To do', in_progress: 'In progress', done: 'Done' } as const;

/**
 * What a change on a card will do to each field, from the Item as it is and
 * what was asked: the card is shown before anything is made, so `to` is what
 * was asked rather than what Cockpit made of it.
 */
export function fieldsAsked(before: ItemFacts, asked: AskedFields): Field[] {
  const was = shownOf(before);
  const to: Record<string, string | null> = {};
  if (asked.title !== undefined) to.title = asked.title.trim();
  if (asked.dueDate !== undefined) to.dueDate = asked.dueDate;
  if (asked.stage !== undefined) to.status = asked.stage;
  else if (asked.status) to.status = STATUS_WORDS[asked.status.to];
  if (asked.priority !== undefined) to.priority = asked.priority;
  if (asked.panels) {
    const { add, remove, moveTo } = asked.panels;
    const kept = before.places.filter((place) => !remove.some((name) => isPlace(place, name)));
    to.panels = moveTo !== undefined ? moveTo : listed([...kept, ...add], 'Inbox');
  }
  if (asked.nextAction !== undefined) to.nextAction = described(asked.nextAction);
  if (asked.description !== undefined) to.description = described(asked.description);
  if (asked.category !== undefined) to.category = asked.category;
  if (asked.colour !== undefined) to.colour = asked.colour;
  // The due date a wait gives is worked out as it is made, so the card says the wait.
  if (asked.wait !== undefined) to.waiting = `${asked.wait} ${asked.wait === 1 ? 'day' : 'days'}`;
  if (asked.stopWaiting) to.waiting = null;
  if (asked.files && (asked.files.remove.length > 0 || asked.files.add.length > 0)) {
    const gone = new Set(asked.files.remove.map((name) => name.toLowerCase()));
    to.files = listed([...before.files.filter((name) => !gone.has(name.toLowerCase())), ...asked.files.add.map((file) => file.name)], null);
  }
  return Object.keys(was).flatMap((field) => (field in to && to[field] !== was[field] ? [{ field, from: was[field] ?? null, to: to[field] ?? null }] : []));
}
