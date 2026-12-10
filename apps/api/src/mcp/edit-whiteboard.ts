import { panelNameSchema, nextCardPlace, stackInBox, CARD_HEIGHT, type BoxFrame } from '@cockpit/shared';
import { BOARD_EXTENT, BOX_LABEL_MAX_LENGTH, SWATCHES } from '@cockpit/shared/board';
import type { CommandToRun } from '../accounts/answer.js';
import type { WhiteboardRead } from '../domain/whiteboard-read.js';
import type { ToolDefinition } from './create-item.js';
import { readItemId } from './delete-item.js';
import { PANEL_GIVEN_MAX_LENGTH } from './panels.js';

/**
 * The tool an app connected to Cockpit arranges a whiteboard with ("Whiteboard
 * Panels over MCP", issue 2299): what it is called, what it says it does, how its
 * list of changes is read, and how each change becomes the command the whiteboard
 * already sends for it, with the points that stacking works out from the board the
 * call has just read.
 *
 * **Everything is checked, and every name resolved, before anything is written**:
 * a call that is wrong anywhere changes nothing, and what the store then refuses
 * rolls the whole list back (`applyAllOrNone`). Pure, and proved at L1
 * (tests/unit/mcp/edit-whiteboard.test.ts); what the store does with the commands is
 * proved at L2 (tests/integration/http/mcp-edit-whiteboard.test.ts).
 *
 * Links and free lines are not changes of this list yet (issue 2300): a change
 * kind is one entry of `KINDS` and one case of `planChange`.
 */

export const EDIT_WHITEBOARD = 'edit_whiteboard';

/** The most changes one call holds, which keeps one turn of the account's store small. */
export const MOST_CHANGES = 200;
/** The longest a name given to a new box or card may be. */
export const NAME_LENGTH = 40;
/** What a box drawn with no size is, in board units. */
export const NEW_BOX_WIDTH = 360;
export const NEW_BOX_HEIGHT = 240;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** What each change kind takes, beside `kind`. */
const KINDS = {
  rename_whiteboard: ['name'],
  place_card: ['item', 'as', 'in', 'x', 'y'],
  move_card: ['card', 'in', 'x', 'y'],
  take_card_off: ['card'],
  draw_box: ['label', 'as', 'colour', 'in', 'x', 'y', 'w', 'h'],
  rename_box: ['box', 'label'],
  set_box_colour: ['box', 'colour'],
  resize_box: ['box', 'x', 'y', 'w', 'h'],
  collapse_box: ['box'],
  expand_box: ['box'],
  move_box: ['box', 'in', 'x', 'y'],
  delete_box: ['box'],
} as const;
type Kind = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as Kind[];

export function editWhiteboardTool(): ToolDefinition {
  return {
    name: EDIT_WHITEBOARD,
    description: [
      'Arrange a whiteboard in the user\'s Cockpit with a list of changes, all applied or none: a change that is refused anywhere writes nothing, and the reply says which one and why.',
      `At most ${MOST_CHANGES} changes per call, in order. Read the whiteboard with read_whiteboard first: boxes and cards are named by the ids it gives.`,
      'Every change has a kind and the fields it takes:',
      'rename_whiteboard (name); place_card (item: the id or the link find_items gives, of an item that already exists; in: the box; x, y); move_card (card, in, x, y); take_card_off (card);',
      `draw_box (label of at most ${BOX_LABEL_MAX_LENGTH} characters; colour: ${SWATCHES.join(', ')} or none; in; x, y; w, h); rename_box (box, label); set_box_colour (box, colour); resize_box (box, and any of x, y, w, h); collapse_box and expand_box (box); move_box (box, in, x, y); delete_box (box).`,
      'x and y go together: a point on the board, or in the box named by in, from its top left corner. A card or box put in a box with no point goes under that box\'s last card, and the box and the boxes around it grow to fit. With no box and no point it lands right of everything on the board. Every card is drawn at the whiteboard\'s card size, which read_whiteboard gives.',
      `as gives a new box or card a name of letters, digits, - and _ (at most ${NAME_LENGTH}) that later changes in this call use as box, card or in, before or instead of an id; the reply gives each one's id. A name is used only after the change that gives it, and once.`,
      'The app\'s rules apply as when the user makes the change: a card files its item, taking off an item\'s only card puts it in the Inbox, and deleting a box takes off every card in it. Placing a card for an item already on the board keeps its card.',
      'It creates no item (create_item does) and draws no links or lines. A call that applied is not retried: drawing boxes again draws them twice.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        whiteboard: {
          type: 'string',
          maxLength: PANEL_GIVEN_MAX_LENGTH,
          description: 'The whiteboard, by name, or Dashboard ▸ name, or Workspace ▸ Dashboard ▸ name, as read_whiteboard takes it.',
        },
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: MOST_CHANGES,
          description: `The changes, in order, at most ${MOST_CHANGES}.`,
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: KIND_NAMES },
              name: { type: 'string', description: 'rename_whiteboard: the new name.' },
              item: { type: 'string', description: 'place_card: the item, by id or link.' },
              card: { type: 'string', description: 'The card, by id or name.' },
              box: { type: 'string', description: 'The box acted on, by id or name.' },
              in: { type: ['string', 'null'], description: 'The box it goes in, by id or name; leave out or null for open space.' },
              label: { type: 'string', maxLength: BOX_LABEL_MAX_LENGTH, description: 'A box\'s name.' },
              colour: { type: ['string', 'null'], enum: [...SWATCHES, 'none', null], description: 'A box\'s colour.' },
              as: { type: 'string', maxLength: NAME_LENGTH, description: 'A name for the new box or card, used by later changes.' },
              x: { type: 'number', minimum: -BOARD_EXTENT, maximum: BOARD_EXTENT },
              y: { type: 'number', minimum: -BOARD_EXTENT, maximum: BOARD_EXTENT },
              w: { type: 'number', exclusiveMinimum: 0, maximum: BOARD_EXTENT },
              h: { type: 'number', exclusiveMinimum: 0, maximum: BOARD_EXTENT },
            },
            required: ['kind'],
            additionalProperties: false,
          },
        },
      },
      required: ['whiteboard', 'changes'],
      additionalProperties: false,
    },
  };
}

// --- reading the arguments --------------------------------------------------

/** One change as read: its kind and the fields it was given, each checked for its type and limit. */
export interface Change {
  kind: Kind;
  name?: string;
  item?: string;
  card?: string;
  box?: string;
  in?: string;
  label?: string;
  colour?: (typeof SWATCHES)[number] | null;
  as?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export type ReadEdit = { ok: true; whiteboard: string; changes: Change[] } | { ok: false; refusal: string };

const refuse = (refusal: string): { ok: false; refusal: string } => ({ ok: false, refusal });
const present = (value: unknown) => value !== undefined && value !== null && value !== '';

/** `edit_whiteboard`'s arguments: the board named and the changes, each read against its kind's fields and limits. */
export function readEdit(args: unknown): ReadEdit {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const odd = Object.keys(given).filter((name) => name !== 'whiteboard' && name !== 'changes');
  if (odd.length) return refuse(`${odd.join(', ')} ${odd.length > 1 ? 'are not arguments' : 'is not an argument'} of ${EDIT_WHITEBOARD}; the arguments are whiteboard and changes.`);
  if (typeof given.whiteboard !== 'string' || given.whiteboard.trim() === '' || given.whiteboard.length > PANEL_GIVEN_MAX_LENGTH) {
    return refuse(`whiteboard must be the name of a whiteboard, of at most ${PANEL_GIVEN_MAX_LENGTH} characters.`);
  }
  if (!Array.isArray(given.changes) || given.changes.length === 0) return refuse('changes must be a list of at least one change.');
  if (given.changes.length > MOST_CHANGES) {
    return refuse(`A call holds at most ${MOST_CHANGES} changes and this one has ${given.changes.length}. Split it into calls; each applies whole.`);
  }
  const changes: Change[] = [];
  for (const [at, one] of given.changes.entries()) {
    const read = readChange(one, at + 1);
    if (typeof read === 'string') return refuse(read);
    changes.push(read);
  }
  return { ok: true, whiteboard: given.whiteboard, changes };
}

function readChange(one: unknown, n: number): Change | string {
  const of = (what: string) => `Change ${n}: ${what}`;
  if (!one || typeof one !== 'object' || Array.isArray(one)) return of('a change is an object with a kind.');
  const given = one as Record<string, unknown>;
  const kind = given.kind;
  if (typeof kind !== 'string' || !KIND_NAMES.includes(kind as Kind)) {
    return of(`kind must be one of ${KIND_NAMES.join(', ')}.`);
  }
  const takes = KINDS[kind as Kind] as readonly string[];
  const odd = Object.keys(given).filter((name) => name !== 'kind' && !takes.includes(name));
  if (odd.length) return of(`${kind} does not take ${odd.join(', ')}; it takes ${takes.join(', ')}.`);

  const change: Change = { kind: kind as Kind };
  const text = (field: 'item' | 'card' | 'box'): string | null => {
    const value = given[field];
    if (typeof value !== 'string' || value.trim() === '' || value.length > 2048) return `${field} must be given, as an id or a name.`;
    change[field] = value.trim();
    return null;
  };
  for (const field of ['item', 'card', 'box'] as const) {
    if (takes.includes(field)) {
      const wrong = text(field);
      if (wrong) return of(`${kind}: ${wrong}`);
    }
  }
  if (takes.includes('name')) {
    const name = panelNameSchema.safeParse(given.name);
    if (!name.success) return of('name must be a name of at most 200 characters on a single line.');
    change.name = name.data;
  }
  if (takes.includes('label')) {
    if (typeof given.label !== 'string' || given.label.length > BOX_LABEL_MAX_LENGTH) {
      return of(`label must be text of at most ${BOX_LABEL_MAX_LENGTH} characters.`);
    }
    change.label = given.label.trim();
  }
  if (takes.includes('in') && present(given.in)) {
    if (typeof given.in !== 'string') return of('in must be the id or name of a box.');
    change.in = given.in.trim();
  }
  if (takes.includes('colour')) {
    const colour = given.colour;
    if (kind === 'set_box_colour' && colour === undefined) return of(`colour must be one of ${SWATCHES.join(', ')} or none.`);
    if (present(colour) && colour !== 'none') {
      if (typeof colour !== 'string' || !(SWATCHES as readonly string[]).includes(colour)) {
        return of(`colour must be one of ${SWATCHES.join(', ')} or none.`);
      }
      change.colour = colour as (typeof SWATCHES)[number];
    } else if (colour !== undefined) {
      change.colour = null;
    }
  }
  if (takes.includes('as') && present(given.as)) {
    if (typeof given.as !== 'string' || given.as.length > NAME_LENGTH || !NAME.test(given.as) || UUID.test(given.as)) {
      return of(`as must be a name of at most ${NAME_LENGTH} letters, digits, - and _, starting with a letter, and not an id.`);
    }
    change.as = given.as;
  }
  for (const field of ['x', 'y'] as const) {
    if (takes.includes(field) && present(given[field])) {
      const value = given[field];
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > BOARD_EXTENT) {
        return of(`${field} must be a number within ${BOARD_EXTENT} of the origin, which is outside the board otherwise.`);
      }
      change[field] = value;
    }
  }
  for (const field of ['w', 'h'] as const) {
    if (takes.includes(field) && present(given[field])) {
      const value = given[field];
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > BOARD_EXTENT) {
        return of(`${field} must be a size above 0 and at most ${BOARD_EXTENT}.`);
      }
      change[field] = value;
    }
  }
  if ((change.x === undefined) !== (change.y === undefined) && kind !== 'resize_box') return of('x and y go together: give both or neither.');
  if (kind === 'resize_box' && change.x === undefined && change.y === undefined && change.w === undefined && change.h === undefined) {
    return of('resize_box needs at least one of x, y, w and h.');
  }
  if (kind === 'rename_box' && change.label === '') return of('rename_box needs a label.');
  return change;
}

// --- planning ----------------------------------------------------------------

/** One command and the change of the list it comes of (1-based, as the app is told). */
export interface Step {
  change: number;
  command: CommandToRun;
}

/** What one change did, for the reply, by its place in the list. */
export interface Outcome {
  change: number;
  said: string;
}

export interface Plan {
  steps: Step[];
  /** Each name an app gave a new box or card, with the id it was made with. */
  names: { name: string; id: string; what: 'box' | 'card' }[];
  /** What each change comes to, in order, said as it would be once applied. */
  outcomes: Outcome[];
  /** The Items whose cards the list takes off, which the store says are in the Inbox after. */
  watch: string[];
}

export type Planned = { ok: true; plan: Plan } | { ok: false; refusal: string };

interface ModelBox {
  id: string;
  parentBoxId: string | null;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface ModelCard {
  id: string;
  itemId: string;
  boxId: string | null;
  x: number;
  y: number;
}

/**
 * Turns a call's changes into the commands that make them, against the board as
 * the call has just read it, in order, tracking what the changes before have
 * placed, so a stack of cards put in one box lands one under the last. **Refuses
 * the whole call, naming the change, for a box or card that is not on the board, a
 * name used before it is given or given twice, and an Item that is not an id or a
 * link.** What only the store can know (an Item dismissed a moment ago, one of
 * another Workspace) it refuses as it applies.
 */
export function planEdit(
  changes: readonly Change[],
  board: WhiteboardRead,
  context: { newId: () => string; at: string; untitled: string },
): Planned {
  const boxes = new Map<string, ModelBox>(board.boxes.map((box) => [box.id, { id: box.id, parentBoxId: box.parentBoxId, label: box.label, x: box.x, y: box.y, w: box.w, h: box.h }]));
  const cards = new Map<string, ModelCard>(board.cards.map((card) => [card.id, { id: card.id, itemId: card.itemId, boxId: card.boxId, x: card.x, y: card.y }]));
  const titleOf = new Map(board.cards.map((card) => [card.itemId, card.title.trim() || context.untitled]));

  // Every name the call gives, before the first change runs, so a name used early and a name given twice are told apart from one nobody gave.
  const givenAt = new Map<string, number>();
  for (const [at, change] of changes.entries()) {
    if (change.as === undefined) continue;
    if (givenAt.has(change.as)) return { ok: false, refusal: refusal(at + 1, change, `the name ${change.as} is already given by change ${givenAt.get(change.as)}.`) };
    givenAt.set(change.as, at + 1);
  }
  const named = new Map<string, { id: string; what: 'box' | 'card' }>();

  const steps: Step[] = [];
  const outcomes: Outcome[] = [];
  const names: Plan['names'] = [];
  const watch: string[] = [];
  const envelope = () => ({ commandId: context.newId(), issuedAt: context.at, workspaceId: board.workspaceId });
  const push = (change: number, command: CommandToRun) => steps.push({ change, command });
  const rows = () => ({ cards: [...cards.values()], boxes: [...boxes.values()], lines: board.lines });
  /** Every card is drawn the board's width ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302), so a box grows to hold that. */
  const cardFrame = { w: board.cardWidth, h: CARD_HEIGHT };

  const resolve = (value: string, what: 'box' | 'card', n: number, change: Change): { id: string } | string => {
    const fail = (why: string) => refusal(n, change, why);
    if (NAME.test(value) && !UUID.test(value)) {
      const made = named.get(value);
      if (made) return made.what === what ? { id: made.id } : fail(`${value} names a ${made.what}, and a ${what} is wanted.`);
      const later = givenAt.get(value);
      if (later !== undefined) return fail(`${value} is used before change ${later}, which gives it.`);
    }
    if (what === 'box' ? boxes.has(value) : cards.has(value)) return { id: value };
    const other = what === 'box' ? cards.has(value) : boxes.has(value);
    return fail(other ? `${value} is a ${what === 'box' ? 'card' : 'box'}, and a ${what} is wanted.` : `no ${what} ${value} is on this whiteboard (as it is after the changes before this one). Names come from as, ids from read_whiteboard.`);
  };

  const grow = (n: number, frames: readonly BoxFrame[]) => {
    for (const frame of frames) {
      boxes.set(frame.id, { ...boxes.get(frame.id)!, x: frame.x, y: frame.y, w: frame.w, h: frame.h });
      push(n, { name: 'resize_box', payload: { ...envelope(), boxId: frame.id, x: frame.x, y: frame.y, w: frame.w, h: frame.h } });
    }
  };

  /** Where a card or box of this size goes: the point it was given, else under the last in its box, else right of everything. */
  const placeAt = (n: number, change: Change, parent: string | null, size: { w: number; h: number }): { x: number; y: number; grown: BoxFrame[] } => {
    if (change.x !== undefined && change.y !== undefined) return { x: change.x, y: change.y, grown: [] };
    if (parent !== null) return stackInBox(rows(), parent, size) ?? { ...nextCardPlace(rows(), board.cardWidth), grown: [] };
    return { ...nextCardPlace(rows(), board.cardWidth), grown: [] };
  };

  for (const [at, change] of changes.entries()) {
    const n = at + 1;
    const stopped = (why: string) => ({ ok: false as const, refusal: refusal(n, change, why) });
    const parentOf = (): { id: string | null } | string => {
      if (change.in === undefined) return { id: null };
      const found = resolve(change.in, 'box', n, change);
      return typeof found === 'string' ? found : { id: found.id };
    };
    const give = (id: string, what: 'box' | 'card') => {
      if (change.as === undefined) return;
      named.set(change.as, { id, what });
      names.push({ name: change.as, id, what });
    };

    switch (change.kind) {
      case 'rename_whiteboard':
        push(n, { name: 'rename_panel', payload: { ...envelope(), panelId: board.panelId, name: change.name! } });
        outcomes.push({ change: n, said: `renamed the whiteboard to ${JSON.stringify(change.name)}` });
        break;
      case 'place_card': {
        const item = readItemId({ id: change.item });
        if (!item.ok) return stopped('item must be the id or the link find_items gives.');
        const parent = parentOf();
        if (typeof parent === 'string') return { ok: false, refusal: parent };
        const there = [...cards.values()].find((card) => card.itemId === item.itemId);
        if (there) {
          give(there.id, 'card');
          outcomes.push({ change: n, said: `left ${JSON.stringify(titleOf.get(item.itemId) ?? item.itemId)} where it is: its card ${there.id} was already on the whiteboard` });
          break;
        }
        const at2 = placeAt(n, change, parent.id, cardFrame);
        const cardId = context.newId();
        push(n, { name: 'place_card', payload: { ...envelope(), cardId, panelId: board.panelId, itemId: item.itemId, boxId: parent.id, x: at2.x, y: at2.y } });
        grow(n, at2.grown);
        cards.set(cardId, { id: cardId, itemId: item.itemId, boxId: parent.id, x: at2.x, y: at2.y });
        give(cardId, 'card');
        outcomes.push({ change: n, said: `placed a card for item ${item.itemId} (card ${cardId})` });
        break;
      }
      case 'move_card': {
        const card = resolve(change.card!, 'card', n, change);
        if (typeof card === 'string') return { ok: false, refusal: card };
        const parent = parentOf();
        if (typeof parent === 'string') return { ok: false, refusal: parent };
        const held = cards.get(card.id)!;
        cards.delete(card.id);
        const at2 = placeAt(n, change, parent.id, cardFrame);
        push(n, { name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: parent.id, x: at2.x, y: at2.y } });
        grow(n, at2.grown);
        cards.set(card.id, { ...held, boxId: parent.id, x: at2.x, y: at2.y });
        outcomes.push({ change: n, said: `moved card ${card.id}` });
        break;
      }
      case 'take_card_off': {
        const card = resolve(change.card!, 'card', n, change);
        if (typeof card === 'string') return { ok: false, refusal: card };
        const held = cards.get(card.id)!;
        watch.push(held.itemId);
        cards.delete(card.id);
        push(n, { name: 'take_card_off', payload: { ...envelope(), cardId: card.id } });
        outcomes.push({ change: n, said: `took card ${card.id} off` });
        break;
      }
      case 'draw_box': {
        const parent = parentOf();
        if (typeof parent === 'string') return { ok: false, refusal: parent };
        const size = { w: change.w ?? NEW_BOX_WIDTH, h: change.h ?? NEW_BOX_HEIGHT };
        const at2 = placeAt(n, change, parent.id, size);
        const boxId = context.newId();
        push(n, { name: 'draw_box', payload: { ...envelope(), boxId, panelId: board.panelId, parentBoxId: parent.id, label: change.label!, colour: change.colour ?? null, x: at2.x, y: at2.y, ...size } });
        grow(n, at2.grown);
        boxes.set(boxId, { id: boxId, parentBoxId: parent.id, label: change.label!, x: at2.x, y: at2.y, ...size });
        give(boxId, 'box');
        outcomes.push({ change: n, said: `drew box ${JSON.stringify(change.label)} (box ${boxId})` });
        break;
      }
      case 'rename_box':
      case 'set_box_colour':
      case 'collapse_box':
      case 'expand_box': {
        const box = resolve(change.box!, 'box', n, change);
        if (typeof box === 'string') return { ok: false, refusal: box };
        if (change.kind === 'rename_box') {
          push(n, { name: 'rename_box', payload: { ...envelope(), boxId: box.id, label: change.label! } });
          boxes.set(box.id, { ...boxes.get(box.id)!, label: change.label! });
        } else if (change.kind === 'set_box_colour') {
          push(n, { name: 'set_box_colour', payload: { ...envelope(), boxId: box.id, colour: change.colour ?? null } });
        } else {
          push(n, { name: 'set_box_collapsed', payload: { ...envelope(), boxId: box.id, collapsed: change.kind === 'collapse_box' } });
        }
        outcomes.push({ change: n, said: `${change.kind.replaceAll('_', ' ')} on box ${box.id}` });
        break;
      }
      case 'resize_box': {
        const box = resolve(change.box!, 'box', n, change);
        if (typeof box === 'string') return { ok: false, refusal: box };
        const held = boxes.get(box.id)!;
        const frame = { x: change.x ?? held.x, y: change.y ?? held.y, w: change.w ?? held.w, h: change.h ?? held.h };
        push(n, { name: 'resize_box', payload: { ...envelope(), boxId: box.id, ...frame } });
        boxes.set(box.id, { ...held, ...frame });
        outcomes.push({ change: n, said: `resized box ${box.id}` });
        break;
      }
      case 'move_box': {
        const box = resolve(change.box!, 'box', n, change);
        if (typeof box === 'string') return { ok: false, refusal: box };
        const parent = parentOf();
        if (typeof parent === 'string') return { ok: false, refusal: parent };
        const held = boxes.get(box.id)!;
        boxes.delete(box.id);
        const at2 = placeAt(n, change, parent.id, { w: held.w, h: held.h });
        push(n, { name: 'move_box', payload: { ...envelope(), boxId: box.id, parentBoxId: parent.id, x: at2.x, y: at2.y } });
        boxes.set(box.id, { ...held, parentBoxId: parent.id, x: at2.x, y: at2.y });
        grow(n, at2.grown);
        outcomes.push({ change: n, said: `moved box ${box.id}` });
        break;
      }
      case 'delete_box': {
        const box = resolve(change.box!, 'box', n, change);
        if (typeof box === 'string') return { ok: false, refusal: box };
        // The box, every box inside it to any depth and every card in any of them.
        const gone = new Set([box.id]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const one of boxes.values()) {
            if (one.parentBoxId !== null && gone.has(one.parentBoxId) && !gone.has(one.id)) {
              gone.add(one.id);
              grew = true;
            }
          }
        }
        for (const card of [...cards.values()]) {
          if (card.boxId !== null && gone.has(card.boxId)) {
            watch.push(card.itemId);
            cards.delete(card.id);
          }
        }
        for (const id of gone) boxes.delete(id);
        push(n, { name: 'delete_box', payload: { ...envelope(), boxId: box.id } });
        outcomes.push({ change: n, said: `deleted box ${box.id} with what it held` });
        break;
      }
    }
  }
  // Points the planner worked out (stacking, growing) are not read by a schema on the way to the store, so the board's extent is held here.
  for (const step of steps) {
    const frame = step.command.payload as Record<string, unknown>;
    const off = (['x', 'y', 'w', 'h'] as const).find((field) => typeof frame[field] === 'number' && Math.abs(frame[field] as number) > BOARD_EXTENT);
    if (off) {
      const change = changes[step.change - 1]!;
      return { ok: false, refusal: refusal(step.change, change, `its ${step.command.name} command would put ${off} at ${frame[off]}${typeof frame.boxId === 'string' ? ` on box ${frame.boxId}` : ''}, outside the board's ${BOARD_EXTENT} extent, where a box grows to hold what is put in it.`) };
    }
  }
  return { ok: true, plan: { steps, names, outcomes, watch } };
}

function refusal(n: number, change: Change, why: string): string {
  return `Change ${n} (${change.kind}) was refused: ${why} Nothing was changed.`;
}

// --- telling what happened ---------------------------------------------------

/** The store's refusal, told with the change it came of. */
export function describeRefused(plan: Plan, stopped: { at: number; what: string }, changes: readonly Change[]): string {
  const step = plan.steps[stopped.at];
  const n = step?.change ?? 1;
  return refusal(n, changes[n - 1] ?? { kind: 'rename_whiteboard' }, `${stopped.what.replace(/[.\s]+$/, '')}.`);
}

/** What a call that applied did: each change, the id of each new row by its name, and the Items the changes put back in the Inbox. */
export function describeEdited(
  plan: Plan,
  where: string,
  results: readonly { applied: boolean }[],
  inInbox: readonly string[],
  titleOf: (itemId: string) => string,
): string {
  // A card placed for an Item that was on the board by now stays where it is: its command applied nothing.
  const notApplied = plan.steps
    .map((step, i) => ({ step, applied: results[i]?.applied ?? true }))
    .filter((one) => !one.applied && one.step.command.name === 'place_card');
  const lines = [
    `Applied ${plan.outcomes.length} ${plan.outcomes.length === 1 ? 'change' : 'changes'} to the whiteboard ${where}, all together:`,
    ...plan.outcomes.map((outcome) => `${outcome.change}. ${outcome.said}`),
  ];
  for (const one of notApplied) {
    const payload = one.step.command.payload as { itemId: string };
    lines.push(`Change ${one.step.change} placed no card: item ${payload.itemId} was put on the whiteboard a moment ago, and keeps its card.`);
  }
  if (plan.names.length) lines.push(`Names: ${plan.names.map((one) => `${one.name} = ${one.what} ${one.id}`).join(', ')}.`);
  if (inInbox.length) lines.push(`Back in the Inbox, as no whiteboard or Panel holds them now: ${inInbox.map((id) => `${JSON.stringify(titleOf(id))} (item ${id})`).join(', ')}.`);
  return lines.join('\n');
}
