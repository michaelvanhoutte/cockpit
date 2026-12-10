import { describe, expect, it } from 'vitest';
import { BOX_PADDING_BOTTOM, BOX_PADDING_TOP, BOX_PADDING_X, CARD_HEIGHT, CARD_WIDTH, CARD_WIDTHS, PLACED_GAP_X, PLACED_GAP_Y, nextCardPlace } from '@cockpit/shared';
import { BOARD_EXTENT } from '@cockpit/shared/board';
import type { WhiteboardRead } from '../../../src/domain/whiteboard-read.js';
import { acceptedInAllOrNone, CHANGES_THE_ALARM, PERSON_OPENS_OR_CLOSES } from '../../../src/accounts/change-kinds.js';
import {
  MOST_CHANGES,
  NEW_BOX_HEIGHT,
  NEW_BOX_WIDTH,
  editWhiteboardTool,
  planEdit,
  readEdit,
  type Change,
} from '../../../src/mcp/edit-whiteboard.js';

/**
 * L1: how a connected app's list of changes is read, and turned into the commands
 * the whiteboard already sends, with the names a call gives its new rows and the
 * points stacking works out ("Whiteboard Panels over MCP", issue 2299). That the
 * store applies the list all or none is
 * tests/integration/http/mcp-edit-whiteboard.test.ts.
 */

const PANEL = '018f0000-0000-7000-8000-00000000aaaa';
const WORKSPACE = 'ws-1';
const uuid = (n: number) => `018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const ITEM_A = uuid(901);
const ITEM_B = uuid(902);
const ITEM_C = uuid(903);

const emptyBoard = (extra: Partial<WhiteboardRead> = {}): WhiteboardRead => ({
  panelId: PANEL,
  name: 'Plan',
  workspaceId: WORKSPACE,
  cardWidth: CARD_WIDTH,
  boxes: [],
  cards: [],
  links: [],
  lines: [],
  lineKinds: [],
  ...extra,
});
const box = (id: string, x: number, y: number, w: number, h: number, parentBoxId: string | null = null) => ({
  id,
  panelId: PANEL,
  parentBoxId,
  label: id,
  colour: null,
  x,
  y,
  w,
  h,
  collapsed: false,
});
const card = (id: string, itemId: string, x: number, y: number, boxId: string | null = null) => ({ id, panelId: PANEL, itemId, boxId, x, y, title: `Item ${itemId.slice(-3)}`, status: 'to_do' });

let next = 0;
const context = () => ({ newId: () => uuid(++next), at: '2026-12-10T10:00:00.000Z', untitled: 'Untitled' });

function reading(changes: unknown[]): Change[] {
  const read = readEdit({ whiteboard: 'Plan', changes });
  if (!read.ok) throw new Error(read.refusal);
  return read.changes;
}
function plan(changes: unknown[], board: WhiteboardRead = emptyBoard()) {
  const planned = planEdit(reading(changes), board, context());
  if (!planned.ok) throw new Error(planned.refusal);
  return planned.plan;
}
const refusalOf = (changes: unknown[], board: WhiteboardRead = emptyBoard()) => {
  const read = readEdit({ whiteboard: 'Plan', changes });
  if (!read.ok) return read.refusal;
  const planned = planEdit(read.changes, board, context());
  return planned.ok ? null : planned.refusal;
};
const commandsOf = (changes: unknown[], board?: WhiteboardRead) => plan(changes, board).steps.map((step) => step.command);

describe('MCP connections', () => {
  describe('a call is refused before anything runs when what it says is invalid', () => {
    const one = { kind: 'rename_whiteboard', name: 'Roadmap' };

    it('refuses 201 changes, saying 200 at most, and takes 200', () => {
      expect(readEdit({ whiteboard: 'Plan', changes: Array.from({ length: MOST_CHANGES + 1 }, () => one) })).toEqual({
        ok: false,
        refusal: expect.stringContaining('at most 200 changes'),
      });
      expect(readEdit({ whiteboard: 'Plan', changes: Array.from({ length: MOST_CHANGES }, () => one) }).ok).toBe(true);
    });

    it('refuses an empty list', () => {
      expect(readEdit({ whiteboard: 'Plan', changes: [] })).toMatchObject({ ok: false, refusal: expect.stringContaining('at least one change') });
    });

    it.each([
      { situation: 'an unknown change kind', change: { kind: 'burn_box' }, says: 'Change 2: kind must be one of' },
      { situation: 'a field the kind does not take', change: { kind: 'take_card_off', card: 'c', x: 1 }, says: 'Change 2: take_card_off does not take x' },
      { situation: 'a position outside the board', change: { kind: 'draw_box', label: 'B', x: 2_000_000, y: 0 }, says: 'Change 2: x must be a number within' },
      { situation: 'a point with only an x', change: { kind: 'draw_box', label: 'B', x: 5 }, says: 'Change 2: x and y go together' },
      { situation: 'an over-long box name', change: { kind: 'draw_box', label: 'x'.repeat(201) }, says: 'Change 2: label must be text of at most 200 characters' },
      { situation: 'a size of 0', change: { kind: 'draw_box', label: 'B', w: 0 }, says: 'Change 2: w must be a size above 0' },
      { situation: 'a colour that is no swatch', change: { kind: 'set_box_colour', box: 'b', colour: 'mauve' }, says: 'Change 2: colour must be one of' },
      { situation: 'a name that is an id', change: { kind: 'draw_box', label: 'B', as: uuid(5) }, says: 'Change 2: as must be a name' },
      { situation: 'a resize naming nothing to change', change: { kind: 'resize_box', box: 'b' }, says: 'Change 2: resize_box needs at least one' },
    ])('refuses $situation, naming the change', ({ change, says }) => {
      const read = readEdit({ whiteboard: 'Plan', changes: [one, change] });
      expect(read).toEqual({ ok: false, refusal: expect.stringContaining(says) });
    });

    it('says the arguments of the tool in its schema, with 200 as the list\'s most', () => {
      const schema = editWhiteboardTool().inputSchema as unknown as { properties: { changes: { maxItems: number } }; required: string[] };
      expect(schema.properties.changes.maxItems).toBe(MOST_CHANGES);
      expect(schema.required).toEqual(['whiteboard', 'changes']);
    });
  });

  describe('a name given to a new box or card can be used by later changes in the same call', () => {
    it('resolves a name given by a box drawn to the cards placed in it, and maps it to the id the box was made with', () => {
      const planned = plan([
        { kind: 'draw_box', label: 'Prepare', as: 'prep' },
        { kind: 'place_card', item: ITEM_A, in: 'prep' },
        { kind: 'place_card', item: ITEM_B, in: 'prep' },
      ]);
      const [draw, first, second] = planned.steps.map((step) => step.command);
      expect(draw!.name).toBe('draw_box');
      expect(planned.names).toEqual([{ name: 'prep', id: (draw!.payload as { boxId: string }).boxId, what: 'box' }]);
      expect((first!.payload as { boxId: string }).boxId).toBe(planned.names[0]!.id);
      expect((second!.payload as { boxId: string }).boxId).toBe(planned.names[0]!.id);
    });

    it('resolves a name given to a card by a later move of it', () => {
      const planned = plan([
        { kind: 'place_card', item: ITEM_A, as: 'first' },
        { kind: 'move_card', card: 'first', x: 10, y: 20 },
      ]);
      expect(planned.steps[1]!.command.payload).toMatchObject({ cardId: planned.names[0]!.id, x: 10, y: 20, boxId: null });
    });

    it('resolves an id from the board read beside a name', () => {
      const board = emptyBoard({ boxes: [box('b-old', 0, 0, 400, 300)] });
      const planned = plan(
        [
          { kind: 'draw_box', label: 'New', as: 'fresh', in: 'b-old' },
          { kind: 'rename_box', box: 'fresh', label: 'Renamed' },
          { kind: 'rename_box', box: 'b-old', label: 'Also' },
        ],
        board,
      );
      expect(planned.steps.map((step) => step.command.name)).toEqual(['draw_box', 'rename_box', 'rename_box']);
      expect((planned.steps[1]!.command.payload as { boxId: string }).boxId).toBe(planned.names[0]!.id);
      expect((planned.steps[2]!.command.payload as { boxId: string }).boxId).toBe('b-old');
    });

    it('refuses a name used before the change that makes it', () => {
      expect(
        refusalOf([
          { kind: 'rename_box', box: 'prep', label: 'X' },
          { kind: 'draw_box', label: 'Prepare', as: 'prep' },
        ]),
      ).toBe('Change 1 (rename_box) was refused: prep is used before change 2, which gives it. Nothing was changed.');
    });

    it('refuses the same name given twice', () => {
      expect(
        refusalOf([
          { kind: 'draw_box', label: 'One', as: 'prep' },
          { kind: 'draw_box', label: 'Two', as: 'prep' },
        ]),
      ).toBe('Change 2 (draw_box) was refused: the name prep is already given by change 1. Nothing was changed.');
    });

    it('refuses a name or id that is not on the board, and a card where a box is wanted', () => {
      expect(refusalOf([{ kind: 'delete_box', box: uuid(77) }])).toContain(`no box ${uuid(77)} is on this whiteboard`);
      const board = emptyBoard({ cards: [card('c1', ITEM_A, 0, 0)] });
      expect(refusalOf([{ kind: 'delete_box', box: 'c1' }], board)).toContain('c1 is a card, and a box is wanted');
    });

    it('refuses a box deleted earlier in the same call, which is no longer on the board', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 300)] });
      expect(
        refusalOf(
          [
            { kind: 'delete_box', box: 'b1' },
            { kind: 'rename_box', box: 'b1', label: 'Late' },
          ],
          board,
        ),
      ).toContain('Change 2 (rename_box) was refused: no box b1');
    });
  });

  describe('each change is the command the whiteboard sends for it', () => {
    const board = emptyBoard({ boxes: [box('b1', 10, 10, 400, 300)], cards: [card('c1', ITEM_A, 50, 60, 'b1')] });

    it.each([
      { change: { kind: 'rename_whiteboard', name: 'Roadmap' }, command: 'rename_panel', payload: { panelId: PANEL, name: 'Roadmap' } },
      { change: { kind: 'move_card', card: 'c1', x: 5, y: 6 }, command: 'move_card', payload: { cardId: 'c1', boxId: null, x: 5, y: 6 } },
      { change: { kind: 'take_card_off', card: 'c1' }, command: 'take_card_off', payload: { cardId: 'c1' } },
      { change: { kind: 'rename_box', box: 'b1', label: 'Done' }, command: 'rename_box', payload: { boxId: 'b1', label: 'Done' } },
      { change: { kind: 'set_box_colour', box: 'b1', colour: 'teal' }, command: 'set_box_colour', payload: { boxId: 'b1', colour: 'teal' } },
      { change: { kind: 'set_box_colour', box: 'b1', colour: 'none' }, command: 'set_box_colour', payload: { boxId: 'b1', colour: null } },
      { change: { kind: 'resize_box', box: 'b1', w: 500 }, command: 'resize_box', payload: { boxId: 'b1', x: 10, y: 10, w: 500, h: 300 } },
      { change: { kind: 'collapse_box', box: 'b1' }, command: 'set_box_collapsed', payload: { boxId: 'b1', collapsed: true } },
      { change: { kind: 'expand_box', box: 'b1' }, command: 'set_box_collapsed', payload: { boxId: 'b1', collapsed: false } },
      { change: { kind: 'move_box', box: 'b1', x: 7, y: 8 }, command: 'move_box', payload: { boxId: 'b1', parentBoxId: null, x: 7, y: 8 } },
      { change: { kind: 'delete_box', box: 'b1' }, command: 'delete_box', payload: { boxId: 'b1' } },
    ])('$change.kind is $command', ({ change, command, payload }) => {
      const [only, ...rest] = plan([change], board).steps.map((step) => step.command);
      expect(rest).toEqual([]);
      expect(only!.name).toBe(command);
      expect(only!.payload).toMatchObject({ workspaceId: WORKSPACE, ...payload });
    });

    it('draws a box with the size and colour given, or the default size and none', () => {
      const [given, bare] = commandsOf([
        { kind: 'draw_box', label: 'A', colour: 'rose', x: 1, y: 2, w: 100, h: 90 },
        { kind: 'draw_box', label: 'B', x: 1, y: 2 },
      ]);
      expect(given!.payload).toMatchObject({ label: 'A', colour: 'rose', x: 1, y: 2, w: 100, h: 90, panelId: PANEL, parentBoxId: null });
      expect(bare!.payload).toMatchObject({ colour: null, w: NEW_BOX_WIDTH, h: NEW_BOX_HEIGHT });
    });

    it('places a card for an item named by its link as find_items gives it', () => {
      const [placed] = commandsOf([{ kind: 'place_card', item: `https://cockpit.test/w/ws-1?item=${ITEM_B.toUpperCase()}`, x: 3, y: 4 }]);
      expect(placed!.payload).toMatchObject({ itemId: ITEM_B, panelId: PANEL, boxId: null, x: 3, y: 4 });
      expect(refusalOf([{ kind: 'place_card', item: 'not an item' }])).toContain('item must be the id or the link find_items gives');
    });

    it('keeps the card of an item the board already holds, and lets the name refer to it', () => {
      const planned = plan(
        [
          { kind: 'place_card', item: ITEM_A, as: 'had' },
          { kind: 'move_card', card: 'had', x: 1, y: 1 },
        ],
        board,
      );
      expect(planned.steps.map((step) => step.command.name)).toEqual(['move_card']);
      expect(planned.steps[0]!.command.payload).toMatchObject({ cardId: 'c1' });
      expect(planned.outcomes[0]!.said).toMatch(/card c1 was already on the whiteboard/);
    });

    it('places a card again for an item whose card an earlier change took off', () => {
      const names = commandsOf(
        [
          { kind: 'take_card_off', card: 'c1' },
          { kind: 'place_card', item: ITEM_A, x: 0, y: 0 },
        ],
        board,
      ).map((command) => command.name);
      expect(names).toEqual(['take_card_off', 'place_card']);
    });

    it('watches the items of the cards taken off, and of the cards a box deleted takes with it, to say which are back in the Inbox', () => {
      const nested = emptyBoard({
        boxes: [box('b1', 0, 0, 400, 300), box('b2', 20, 20, 100, 100, 'b1')],
        cards: [card('c1', ITEM_A, 0, 0, 'b1'), card('c2', ITEM_B, 0, 0, 'b2'), card('c3', ITEM_C, 900, 0)],
      });
      expect(plan([{ kind: 'delete_box', box: 'b1' }], nested).watch.sort()).toEqual([ITEM_A, ITEM_B].sort());
      expect(plan([{ kind: 'take_card_off', card: 'c3' }], nested).watch).toEqual([ITEM_C]);
    });
  });

  describe('a card or box put in a box with no point goes under that box\'s last card, and the box grows to fit', () => {
    it('puts 5 cards in a box drawn in the same call one under the last, growing the box as they need', () => {
      const planned = plan([
        { kind: 'draw_box', label: 'Prepare', as: 'prep', x: 0, y: 0, w: 300, h: 100 },
        ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'place_card', item: uuid(950 + n), in: 'prep' })),
      ]);
      const commands = planned.steps.map((step) => step.command);
      const cards = commands.filter((command) => command.name === 'place_card').map((command) => command.payload as { x: number; y: number });
      expect(cards.map((one) => one.y)).toEqual([0, 1, 2, 3, 4].map((i) => BOX_PADDING_TOP + i * (CARD_HEIGHT + PLACED_GAP_Y)));
      expect(new Set(cards.map((one) => one.x))).toEqual(new Set([BOX_PADDING_X]));
      const resizes = commands.filter((command) => command.name === 'resize_box').map((command) => command.payload as { h: number });
      // Tall enough after the last card and never shrunk.
      expect(Math.max(...resizes.map((one) => one.h))).toBe(BOX_PADDING_TOP + 4 * (CARD_HEIGHT + PLACED_GAP_Y) + CARD_HEIGHT + BOX_PADDING_BOTTOM);
      expect(resizes.map((one) => one.h)).toEqual([...resizes.map((one) => one.h)].sort((a, b) => a - b));
    });

    it('sends no resize where the box is tall enough', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 900)] });
      const names = commandsOf([{ kind: 'place_card', item: ITEM_A, in: 'b1' }], board).map((command) => command.name);
      expect(names).toEqual(['place_card']);
    });

    it('stacks under the last card of a box that has cards, from the board read', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 900)], cards: [card('c1', ITEM_A, 16, 200, 'b1')] });
      const [placed] = commandsOf([{ kind: 'place_card', item: ITEM_B, in: 'b1' }], board);
      expect(placed!.payload).toMatchObject({ x: 16, y: 200 + CARD_HEIGHT + PLACED_GAP_Y });
    });

    it('does not count the card being moved as content of the box it moves within', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 900)], cards: [card('c1', ITEM_A, 16, 40, 'b1')] });
      const [moved] = commandsOf([{ kind: 'move_card', card: 'c1', in: 'b1' }], board);
      expect(moved!.payload).toMatchObject({ x: BOX_PADDING_X, y: BOX_PADDING_TOP });
    });

    it('grows the box around a grown box, and puts a box in a box under the last as a card is', () => {
      const board = emptyBoard({ boxes: [box('outer', 0, 0, 500, 160), box('inner', 20, 30, 300, 100, 'outer')] });
      const grown = commandsOf([{ kind: 'place_card', item: ITEM_A, in: 'inner' }], board);
      expect(grown.map((command) => [command.name, (command.payload as { boxId: string }).boxId])).toEqual([
        ['place_card', 'inner'],
        ['resize_box', 'inner'],
        ['resize_box', 'outer'],
      ]);
      const [drawn] = commandsOf([{ kind: 'draw_box', label: 'Sub', in: 'outer' }], emptyBoard({ boxes: [box('outer', 0, 0, 900, 900), box('inner', 20, 30, 300, 100, 'outer')] }));
      expect(drawn!.payload).toMatchObject({ parentBoxId: 'outer', x: 20, y: 30 + 100 + PLACED_GAP_Y });
    });

    it('lands a card with no box and no point right of everything, as a filed card does, and the next one under it', () => {
      const board = emptyBoard({ cards: [card('c1', ITEM_A, 100, 50)] });
      const [first, second] = commandsOf(
        [
          { kind: 'place_card', item: ITEM_B },
          { kind: 'place_card', item: ITEM_C },
        ],
        board,
      );
      const spot = nextCardPlace({ cards: board.cards, boxes: [], lines: [] });
      expect(first!.payload).toMatchObject(spot);
      expect(second!.payload).toMatchObject({ x: spot.x, y: spot.y + CARD_HEIGHT + PLACED_GAP_Y });
      expect(spot.x).toBe(100 + CARD_WIDTH + 40);
    });

    it('on a Wide board grows a box to hold a wide card placed or moved into it, and lands one with no box right of the wide cards ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      const wide = { cardWidth: CARD_WIDTHS.wide };
      const inBox = commandsOf([{ kind: 'place_card', item: ITEM_A, in: 'b1' }], emptyBoard({ ...wide, boxes: [box('b1', 0, 0, 300, 900)] }));
      expect(inBox.find((command) => command.name === 'resize_box')!.payload).toMatchObject({ w: BOX_PADDING_X + CARD_WIDTHS.wide + BOX_PADDING_X });
      const moved = commandsOf([{ kind: 'move_card', card: 'c1', in: 'b1' }], emptyBoard({ ...wide, boxes: [box('b1', 0, 0, 300, 900)], cards: [card('c1', ITEM_A, 500, 500)] }));
      expect(moved.find((command) => command.name === 'resize_box')!.payload).toMatchObject({ w: BOX_PADDING_X + CARD_WIDTHS.wide + BOX_PADDING_X });

      const [right] = commandsOf([{ kind: 'place_card', item: ITEM_B }], emptyBoard({ ...wide, cards: [card('c1', ITEM_A, 100, 50)] }));
      expect(right!.payload).toMatchObject({ x: 100 + CARD_WIDTHS.wide + PLACED_GAP_X, y: 50 });
    });

    it('refuses a stack that would grow a box past the board, naming the change', () => {
      const held = card('c1', ITEM_B, 20, BOARD_EXTENT - 120);
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, BOARD_EXTENT)], cards: [{ ...held, boxId: 'b1' }] });
      const refused = refusalOf([{ kind: 'place_card', item: ITEM_A, in: 'b1' }], board);
      expect(refused).toMatch(/Change 1 \(place_card\) was refused.*outside the board/);
    });

    it('puts a card with a point exactly there, in the box if one is named', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 300)] });
      const [placed] = commandsOf([{ kind: 'place_card', item: ITEM_A, in: 'b1', x: 33, y: 44 }], board);
      expect(placed!.payload).toMatchObject({ boxId: 'b1', x: 33, y: 44 });
    });
  });

  describe('a list that applies all or none holds only whiteboard changes, never one that arms the alarm or reaches a pulled source', () => {
    it('accepts none of the commands that arm the alarm or open and close an Item', () => {
      for (const name of [...CHANGES_THE_ALARM, ...PERSON_OPENS_OR_CLOSES]) {
        expect(acceptedInAllOrNone(name), name).toBe(false);
      }
    });

    it('accepts whiteboard commands and renaming a Panel, and nothing else a person sends', () => {
      for (const name of ['place_card', 'draw_box', 'delete_box', 'link_items', 'draw_line', 'rename_panel']) expect(acceptedInAllOrNone(name), name).toBe(true);
      for (const name of ['capture_item', 'set_title', 'delete_panel', 'add_panel', 'set_dismissed', 'connect_source_account']) expect(acceptedInAllOrNone(name), name).toBe(false);
    });

    it('is the kind of every command a plan of every change kind comes to', () => {
      const board = emptyBoard({ boxes: [box('b1', 0, 0, 400, 300)], cards: [card('c1', ITEM_A, 0, 0)] });
      const every = [
        { kind: 'rename_whiteboard', name: 'R' },
        { kind: 'place_card', item: ITEM_B, in: 'b1' },
        { kind: 'move_card', card: 'c1', in: 'b1' },
        { kind: 'take_card_off', card: 'c1' },
        { kind: 'draw_box', label: 'N', in: 'b1' },
        { kind: 'rename_box', box: 'b1', label: 'Q' },
        { kind: 'set_box_colour', box: 'b1', colour: 'sky' },
        { kind: 'resize_box', box: 'b1', w: 999 },
        { kind: 'collapse_box', box: 'b1' },
        { kind: 'expand_box', box: 'b1' },
        { kind: 'move_box', box: 'b1', x: 1, y: 1 },
        { kind: 'delete_box', box: 'b1' },
      ];
      const names = new Set(plan(every, board).steps.map((step) => step.command.name));
      expect(names.size).toBeGreaterThanOrEqual(10);
      for (const name of names) expect(acceptedInAllOrNone(name), name).toBe(true);
    });
  });
  describe('links and free lines are planned into the commands the whiteboard sends for them (issue 2300)', () => {
    const kinds = [
      { id: 'ws-1:leads-to', name: 'Leads to', style: 'solid', colour: 'slate', arrow: true, role: 'leads_to' },
      { id: 'ws-1:related', name: 'Related', style: 'solid', colour: 'grey', arrow: false, role: 'related' },
      { id: 'k-blocks', name: 'Blocks', style: 'dashed', colour: 'rose', arrow: true, role: null },
    ] as WhiteboardRead['lineKinds'];
    const board = emptyBoard({
      boxes: [box('b1', 100, 100, 400, 300)],
      cards: [card('c1', ITEM_A, 0, 0), card('c2', ITEM_B, 300, 0)],
      lineKinds: kinds,
    });

    it('links two cards by id with a kind named in any case, taking the kind\'s id, and the label as a second command', () => {
      const [link, label] = commandsOf([{ kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'LEADS TO', label: 'then' }], board);
      expect(link).toMatchObject({ name: 'link_items', payload: { panelId: PANEL, fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:leads-to' } });
      expect(label).toMatchObject({ name: 'set_link_label', payload: { linkId: (link!.payload as { linkId: string }).linkId, label: 'then' } });
    });

    it('takes the Item by its id or link, or a card placed earlier in the call by its name, and maps a link\'s name to its id', () => {
      const planned = plan(
        [
          { kind: 'place_card', item: ITEM_C, as: 'third' },
          { kind: 'link_items', from: ITEM_A, to: `https://cockpit.example/w/${WORKSPACE}?item=${ITEM_B}`, line_kind: 'Related', as: 'ab' },
          { kind: 'link_items', from: 'c1', to: 'third', line_kind: 'Blocks' },
          { kind: 'set_link_label', link: 'ab', label: 'same' },
        ],
        board,
      );
      const links = planned.steps.filter((step) => step.command.name === 'link_items').map((step) => step.command.payload as { linkId: string; fromItemId: string; toItemId: string; kindId: string });
      expect(links[0]).toMatchObject({ fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:related' });
      expect(links[1]).toMatchObject({ fromItemId: ITEM_A, toItemId: ITEM_C, kindId: 'k-blocks' });
      expect(planned.names.find((one) => one.name === 'ab')).toEqual({ name: 'ab', id: links[0]!.linkId, what: 'link' });
      expect(planned.steps.at(-1)!.command.payload).toMatchObject({ linkId: links[0]!.linkId, label: 'same' });
    });

    it('refuses an unknown kind, listing the kinds, before anything runs', () => {
      const said = refusalOf([{ kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'Precedes' }], board);
      expect(said).toContain('Change 1 (link_items) was refused: no line kind is called "Precedes". The kinds are "Leads to", "Related", "Blocks".');
    });

    it('refuses an Item with no card on this board, a name not yet given, and an Item linked to itself', () => {
      expect(refusalOf([{ kind: 'link_items', from: 'c1', to: ITEM_C, line_kind: 'Related' }], board)).toContain(`item ${ITEM_C} has no card on this whiteboard`);
      expect(
        refusalOf(
          [
            { kind: 'link_items', from: 'c1', to: 'later', line_kind: 'Related' },
            { kind: 'place_card', item: ITEM_C, as: 'later' },
          ],
          board,
        ),
      ).toContain('later is used before change 2');
      expect(refusalOf([{ kind: 'link_items', from: 'c1', to: ITEM_A, line_kind: 'Related' }], board)).toContain('an item can\'t be linked to itself');
    });

    it('refuses two items already linked that way, either way round for a kind with no arrow, and only that way for one with', () => {
      const linked = emptyBoard({ ...board, links: [{ id: 'l1', fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:related', label: null }, { id: 'l2', fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:leads-to', label: null }] });
      expect(refusalOf([{ kind: 'link_items', from: 'c2', to: 'c1', line_kind: 'Related' }], linked)).toContain('already linked that way, by link l1');
      expect(refusalOf([{ kind: 'link_items', from: 'c2', to: 'c1', line_kind: 'Leads to' }], linked)).toBeNull();
      expect(refusalOf([{ kind: 'set_link_kind', link: 'l2', line_kind: 'Related' }], linked)).toContain('already linked that way, by link l1');
    });

    it('changes a link\'s kind and label, and removes it, by id, and refuses a link a board does not show', () => {
      const linked = emptyBoard({ ...board, links: [{ id: 'l1', fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:related', label: null }] });
      expect(commandsOf([{ kind: 'set_link_kind', link: 'l1', line_kind: 'blocks' }, { kind: 'set_link_label', link: 'l1', label: '' }, { kind: 'unlink_items', link: 'l1' }], linked).map((command) => [command.name, command.payload])).toEqual([
        ['set_link_kind', expect.objectContaining({ linkId: 'l1', kindId: 'k-blocks' })],
        ['set_link_label', expect.objectContaining({ linkId: 'l1', label: '' })],
        ['unlink_items', expect.objectContaining({ linkId: 'l1' })],
      ]);
      expect(refusalOf([{ kind: 'unlink_items', link: uuid(55) }], linked)).toContain(`no link ${uuid(55)} is on this whiteboard`);
      expect(refusalOf([{ kind: 'unlink_items', link: 'l1' }, { kind: 'set_link_label', link: 'l1', label: 'x' }], linked)).toContain('Change 2 (set_link_label) was refused: no link l1');
    });

    it('draws a line between two points, with a label, and one held to a box and a card side, at the dots', () => {
      const [loose, held] = commandsOf(
        [
          { kind: 'draw_line', start: { x: 1, y: 2 }, end: { x: 30, y: 40 }, label: 'plain' },
          { kind: 'draw_line', start: { on: 'b1', side: 'right' }, end: { on: 'c2', side: 'left' } },
        ],
        board,
      );
      expect(loose!.payload).toMatchObject({ panelId: PANEL, x1: 1, y1: 2, x2: 30, y2: 40, label: 'plain', start: null, end: null });
      expect(held!.payload).toMatchObject({
        x1: 500,
        y1: 250,
        x2: 300,
        y2: CARD_HEIGHT / 2,
        label: '',
        start: { on: 'b1', inside: null, side: 'right' },
        end: { on: 'c2', inside: null, side: 'left' },
      });
    });

    it('holds an end to a box or card made earlier in the call by its name, to a card inside a box at the card\'s own dot, and not to a name given later', () => {
      const planned = plan(
        [
          { kind: 'draw_box', label: 'Prepare', as: 'prep', x: 100, y: 200, w: 300, h: 200 },
          { kind: 'place_card', item: ITEM_C, in: 'prep', x: 10, y: 20, as: 'inside' },
          { kind: 'draw_line', start: { on: 'prep', side: 'top' }, end: { on: 'inside', side: 'right' }, as: 'ln' },
          { kind: 'set_line_label', line: 'ln', label: 'holds' },
        ],
        board,
      );
      const drawn = planned.steps.find((step) => step.command.name === 'draw_line')!.command.payload as Record<string, unknown> & { lineId: string };
      expect(drawn).toMatchObject({ x1: 250, y1: 200, x2: 100 + 10 + CARD_WIDTH, y2: 200 + 20 + CARD_HEIGHT / 2 });
      expect(planned.names.find((one) => one.name === 'ln')).toMatchObject({ id: drawn.lineId, what: 'line' });
      expect(planned.steps.at(-1)!.command).toMatchObject({ name: 'set_line_label', payload: { lineId: drawn.lineId, label: 'holds' } });
      expect(refusalOf([{ kind: 'draw_line', start: { on: 'late', side: 'top' }, end: { x: 0, y: 0 } }, { kind: 'draw_box', label: 'L', as: 'late' }], board)).toContain('late is used before change 2');
    });

    it('on a Wide board holds an end to a card\'s right and top dots by the wide card\'s edge and middle ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      const [held] = commandsOf([{ kind: 'draw_line', start: { on: 'c2', side: 'right' }, end: { on: 'c2', side: 'top' } }], emptyBoard({ ...board, cardWidth: CARD_WIDTHS.wide }));
      const c2 = board.cards.find((one) => one.id === 'c2')!;
      expect(held!.payload).toMatchObject({ x1: c2.x + CARD_WIDTHS.wide, y1: c2.y + CARD_HEIGHT / 2, x2: c2.x + CARD_WIDTHS.wide / 2, y2: c2.y });
    });

    it('refuses an end held to a card or box that is not on this board, or a link where a card is wanted', () => {
      expect(refusalOf([{ kind: 'draw_line', start: { on: uuid(66), side: 'top' }, end: { x: 0, y: 0 } }], board)).toContain(`no card or box ${uuid(66)} is on this whiteboard`);
      const named = refusalOf([{ kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'Related', as: 'lk' }, { kind: 'draw_line', start: { on: 'lk', side: 'top' }, end: { x: 0, y: 0 } }], board);
      expect(named).toContain('lk names a link, and a card or box is wanted');
    });

    it('relabels and removes a free line from the board, and refuses one removed earlier in the call', () => {
      const lined = emptyBoard({ ...board, lines: [{ id: 'ln1', panelId: PANEL, x1: 0, y1: 0, x2: 1, y2: 1, label: '' }] });
      expect(commandsOf([{ kind: 'set_line_label', line: 'ln1', label: 'x' }, { kind: 'delete_line', line: 'ln1' }], lined).map((command) => command.name)).toEqual(['set_line_label', 'delete_line']);
      expect(refusalOf([{ kind: 'delete_line', line: 'ln1' }, { kind: 'set_line_label', line: 'ln1', label: 'x' }], lined)).toContain('Change 2 (set_line_label) was refused: no line ln1');
    });

    it('refuses a name whose link, card or box an earlier change removed, saying so, rather than failing', () => {
      expect(refusalOf([{ kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'Related', as: 'l1' }, { kind: 'unlink_items', link: 'l1' }, { kind: 'set_link_kind', link: 'l1', line_kind: 'Blocks' }], board)).toContain('Change 3 (set_link_kind) was refused: l1 names a link that an earlier change removed');
      expect(refusalOf([{ kind: 'place_card', item: ITEM_A, as: 'ca' }, { kind: 'take_card_off', card: 'ca' }, { kind: 'link_items', from: 'ca', to: 'c2', line_kind: 'Related' }], emptyBoard({ ...board, cards: board.cards.filter((card) => card.id === 'c2') }))).toContain('from: ca names a card that an earlier change removed');
      expect(refusalOf([{ kind: 'draw_box', label: 'B', as: 'bx' }, { kind: 'delete_box', box: 'bx' }, { kind: 'draw_line', start: { on: 'bx', side: 'top' }, end: { x: 0, y: 0 } }], board)).toContain('bx names a box that an earlier change removed');
    });

    it('refuses a card, a line or a box used after the change that removed it, including a card a deleted box held', () => {
      const lined = emptyBoard({ ...board, lines: [{ id: 'ln1', panelId: PANEL, x1: 0, y1: 0, x2: 1, y2: 1, label: '' }] });
      expect(refusalOf([{ kind: 'draw_box', label: 'B', as: 'bx' }, { kind: 'place_card', item: ITEM_A, in: 'bx', as: 'ca' }, { kind: 'delete_box', box: 'bx' }, { kind: 'move_card', card: 'ca', x: 1, y: 1 }], emptyBoard({ ...board, cards: [] }))).toContain('ca names a card that an earlier change removed');
      expect(refusalOf([{ kind: 'draw_line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, as: 'ln' }, { kind: 'delete_line', line: 'ln' }, { kind: 'set_line_label', line: 'ln', label: 'x' }], lined)).toContain('ln names a line that an earlier change removed');
    });

    it.each([
      { situation: 'an over-long link label', change: { kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'Related', label: 'x'.repeat(201) }, says: 'Change 2: label must be text of at most 200 characters' },
      { situation: 'an over-long line label', change: { kind: 'draw_line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, label: 'x'.repeat(201) }, says: 'Change 2: label must be text of at most 200 characters' },
      { situation: 'a side that is not top, right, bottom or left', change: { kind: 'draw_line', start: { on: 'b1', side: 'middle' }, end: { x: 1, y: 1 } }, says: 'Change 2: draw_line: start side must be one of top, right, bottom, left' },
      { situation: 'an end that is both a point and held', change: { kind: 'draw_line', start: { on: 'b1', side: 'top', x: 1, y: 1 }, end: { x: 1, y: 1 } }, says: 'Change 2: draw_line: start is a point or held' },
      { situation: 'an end with no x', change: { kind: 'draw_line', start: { y: 1 }, end: { x: 1, y: 1 } }, says: 'Change 2: draw_line: start must be a point' },
      { situation: 'a line with no end', change: { kind: 'draw_line', start: { x: 1, y: 1 } }, says: 'Change 2: draw_line: end must be a point' },
      { situation: 'a link with no kind', change: { kind: 'link_items', from: 'c1', to: 'c2' }, says: 'Change 2: link_items: line_kind must be given' },
      { situation: 'a field the kind does not take', change: { kind: 'delete_line', line: 'l', label: 'x' }, says: 'Change 2: delete_line does not take label' },
    ])('refuses $situation, naming the change', ({ change, says }) => {
      expect(readEdit({ whiteboard: 'Plan', changes: [{ kind: 'rename_whiteboard', name: 'R' }, change] })).toEqual({ ok: false, refusal: expect.stringContaining(says) });
    });

    it('is a command the list that applies all or none accepts, for every link and line change', () => {
      const linked = emptyBoard({ ...board, links: [{ id: 'l1', fromItemId: ITEM_A, toItemId: ITEM_B, kindId: 'ws-1:related', label: null }], lines: [{ id: 'ln1', panelId: PANEL, x1: 0, y1: 0, x2: 1, y2: 1, label: '' }] });
      const names = new Set(
        commandsOf(
          [
            { kind: 'link_items', from: 'c1', to: 'c2', line_kind: 'Leads to', label: 'x' },
            { kind: 'set_link_kind', link: 'l1', line_kind: 'Blocks' },
            { kind: 'set_link_label', link: 'l1', label: 'y' },
            { kind: 'unlink_items', link: 'l1' },
            { kind: 'draw_line', start: { x: 0, y: 0 }, end: { on: 'c1', side: 'top' } },
            { kind: 'set_line_label', line: 'ln1', label: 'z' },
            { kind: 'delete_line', line: 'ln1' },
          ],
          linked,
        ).map((command) => command.name),
      );
      expect([...names].sort()).toEqual(['delete_line', 'draw_line', 'link_items', 'set_line_label', 'set_link_kind', 'set_link_label', 'unlink_items']);
      for (const name of names) expect(acceptedInAllOrNone(name), name).toBe(true);
    });
  });
});
