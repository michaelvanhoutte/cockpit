import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardLine, HeldEnd, Whiteboards } from '@cockpit/shared/board';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStoreAsItIs, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';
import { ORIGIN } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: a free line's ends held to their
 * dots ("Whiteboard lines: a free line drawn to a card's dot is left behind when
 * the card moves…", issue 2066). The held ends are columns of the line's own row
 * in the account's store, written by drawing, by a grip and after a drag, and read
 * back with the Workspace, so each holds only against a real one. Where an end is
 * drawn and what the tab sends are F1 (apps/web/tests/unit/whiteboard/heldEnds.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const NOW = '2026-11-30T10:00:00.000Z';
let tick = 0;
const later = () => new Date(Date.parse(NOW) + ++tick * 1000).toISOString();

function post(command: string, body: Record<string, unknown>) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
const send = (command: string, body: Record<string, unknown>) => post(command, { commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID, ...body });

async function ok(command: string, body: Record<string, unknown>): Promise<{ applied: boolean }> {
  const res = await send(command, body);
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as { applied: boolean };
}

async function linesRead(workspaceId = WORKSPACE_ID): Promise<BoardLine[]> {
  const res = await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return ((await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards }).whiteboards.lines;
}
const lineRead = async (lineId: string) => (await linesRead()).find((line) => line.id === lineId);

async function aFiledItem(message: string, workspaceId = WORKSPACE_ID, dashboardId = DASHBOARD_ID): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { workspaceId, dashboardId, panelId, name: `${message} panel`, kind: 'items' });
  const itemId = nextId();
  await ok('capture_item', { workspaceId, itemId, message });
  await ok('move_item_to_panel', { workspaceId, itemId, panelId, order: [itemId] });
  return itemId;
}

async function aWhiteboard(dashboardId = DASHBOARD_ID, workspaceId = WORKSPACE_ID): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { workspaceId, dashboardId, panelId, name: `Plan ${panelId.slice(-4)}`, kind: 'whiteboard' });
  return panelId;
}

/** A whiteboard holding the cards Ferry and Storm, Storm holding the Item Scene, and a box Places. */
async function aBoard() {
  const board = await aWhiteboard();
  const [ferry, storm, places] = [nextId(), nextId(), nextId()];
  const [ferryItem, stormItem] = [await aFiledItem('Ferry scene'), await aFiledItem('Storm scene')];
  const scene = nextId();
  await ok('capture_item', { itemId: scene, message: 'Lightning' });
  await ok('add_children', { parentId: stormItem, childIds: [scene] });
  await ok('place_card', { cardId: ferry, panelId: board, itemId: ferryItem, boxId: null, x: 0, y: 0 });
  await ok('place_card', { cardId: storm, panelId: board, itemId: stormItem, boxId: null, x: 600, y: 0 });
  await ok('draw_box', { boxId: places, panelId: board, parentBoxId: null, label: 'Places', colour: null, x: 0, y: 300, w: 400, h: 200 });
  return { board, ferry, storm, places, scene };
}

const held = (on: string, side: HeldEnd['side'], inside: string | null = null): HeldEnd => ({ on, inside, side });
const aLine = (panelId: string, ends: Record<string, unknown> = {}) => ({ lineId: nextId(), panelId, x1: 200, y1: 50, x2: 600, y2: 50, label: 'Act two', ...ends });

describe('Whiteboard', () => {
  describe('a free line drawn with an end on a dot is kept held to that dot, and every read gives it back', () => {
    it.each([
      { situation: 'start on a card’s right dot', ends: (b: Board) => ({ start: held(b.ferry, 'right') }), start: (b: Board) => held(b.ferry, 'right'), end: () => null },
      { situation: 'end on a box’s left dot', ends: (b: Board) => ({ end: held(b.places, 'left') }), start: () => null, end: (b: Board) => held(b.places, 'left') },
      { situation: 'end on an Item’s dot inside an unfolded card', ends: (b: Board) => ({ end: held(b.storm, 'top', b.scene) }), start: () => null, end: (b: Board) => held(b.storm, 'top', b.scene) },
      { situation: 'both ends in open space', ends: () => ({ start: null, end: null }), start: () => null, end: () => null },
      { situation: 'a tab of the release before, which sends no held ends', ends: () => ({}), start: () => null, end: () => null },
    ])('$situation', async ({ ends, start, end }) => {
      const b = await aBoard();
      const line = aLine(b.board, ends(b));
      await ok('draw_line', line);
      expect(await lineRead(line.lineId)).toEqual({ id: line.lineId, panelId: b.board, x1: 200, y1: 50, x2: 600, y2: 50, label: 'Act two', start: start(b), end: end(b) });
    });
  });

  describe('an end that names something not on the line’s board, or no side, is refused and nothing is written', () => {
    it.each([
      {
        situation: 'held to a card on another board',
        arrange: async (b: Board) => {
          const other = await aWhiteboard();
          const card = nextId();
          await ok('place_card', { cardId: card, panelId: other, itemId: await aFiledItem('Elsewhere'), boxId: null, x: 0, y: 0 });
          return { start: held(card, 'right') };
        },
        status: 404,
      },
      {
        situation: 'held to a box of another Workspace',
        arrange: async () => {
          const workspaceId = nextId();
          await ok('create_workspace', { workspaceId, panelId: nextId(), name: 'Home' });
          const res = await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`);
          const dashboardId = ((await res.json()) as WorkspaceSnapshot).dashboards[0]!.id;
          const theirs = await aWhiteboard(dashboardId, workspaceId);
          const box = nextId();
          await ok('draw_box', { workspaceId, boxId: box, panelId: theirs, parentBoxId: null, label: 'Theirs', colour: null, x: 0, y: 0, w: 100, h: 100 });
          return { end: held(box, 'left') };
        },
        status: 404,
      },
      { situation: 'held to the side "middle"', arrange: async (b: Board) => ({ start: { on: b.ferry, inside: null, side: 'middle' } }), status: 400 },
      { situation: 'held to an Item inside a box', arrange: async (b: Board) => ({ start: held(b.places, 'top', b.scene) }), status: 404 },
    ])('$situation', async ({ arrange, status }) => {
      const b = await aBoard();
      const line = aLine(b.board, await arrange(b));
      expect((await send('draw_line', line)).status).toBe(status);
      expect(await lineRead(line.lineId)).toBeUndefined();
    });

    it('refuses moving an end of a line removed meanwhile, saying so', async () => {
      const b = await aBoard();
      const line = aLine(b.board);
      await ok('draw_line', line);
      await ok('delete_line', { lineId: line.lineId });
      const res = await send('move_line_end', { lineId: line.lineId, end: 'end', x: 700, y: 50, held: null });
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('This line was removed.');
    });
  });

  describe('a grip moves one end of a free line in place, and its Undo puts it back', () => {
    it('holds the end to another dot, keeping the line’s id and label, and Undo brings back its point and dot', async () => {
      const b = await aBoard();
      const line = aLine(b.board, { start: held(b.ferry, 'right'), end: held(b.storm, 'left') });
      await ok('draw_line', line);
      await ok('move_line_end', { lineId: line.lineId, end: 'end', x: 200, y: 300, held: held(b.places, 'top') });
      expect(await lineRead(line.lineId)).toEqual({ id: line.lineId, panelId: b.board, label: 'Act two', x1: 200, y1: 50, x2: 200, y2: 300, start: held(b.ferry, 'right'), end: held(b.places, 'top') });
      await ok('move_line_end', { lineId: line.lineId, end: 'end', x: 600, y: 50, held: held(b.storm, 'left') });
      expect(await lineRead(line.lineId)).toMatchObject({ x2: 600, y2: 50, end: held(b.storm, 'left'), label: 'Act two' });
    });

    it('lets the end go loose where it was let go', async () => {
      const b = await aBoard();
      const line = aLine(b.board, { start: held(b.ferry, 'right'), end: held(b.storm, 'left') });
      await ok('draw_line', line);
      await ok('move_line_end', { lineId: line.lineId, end: 'start', x: 120, y: 760, held: null });
      expect(await lineRead(line.lineId)).toMatchObject({ x1: 120, y1: 760, start: null, end: held(b.storm, 'left') });
    });
  });

  describe('after a drag, the sides each held end showed are kept for everyone', () => {
    it('writes every named line’s side and point, a hundred in one change, and leaves alone a removed line and a loose end', async () => {
      const b = await aBoard();
      const lines = Array.from({ length: 100 }, () => aLine(b.board, { start: held(b.ferry, 'right'), end: held(b.storm, 'left') }));
      for (const line of lines) await ok('draw_line', line);
      const loose = lines[1]!;
      await ok('move_line_end', { lineId: loose.lineId, end: 'end', x: 900, y: 900, held: null });
      await ok('delete_line', { lineId: lines[2]!.lineId });
      const answer = await ok('hold_ends', {
        panelId: b.board,
        lines: lines.map((line) => ({ lineId: line.lineId, start: { side: 'bottom', x: 100, y: 100 }, end: { side: 'top', x: 700, y: 0 } })),
      });
      expect(answer.applied).toBe(true);
      const read = new Map((await linesRead()).map((line) => [line.id, line]));
      expect(read.get(lines[0]!.lineId)).toMatchObject({ x1: 100, y1: 100, x2: 700, y2: 0, start: held(b.ferry, 'bottom'), end: held(b.storm, 'top') });
      expect(read.get(loose.lineId)).toMatchObject({ x1: 100, y1: 100, x2: 900, y2: 900, start: held(b.ferry, 'bottom'), end: null });
      expect(read.has(lines[2]!.lineId)).toBe(false);
      const removed = await inTheStoreAsItIs((sql) => sql.exec<{ start_side: string }>('SELECT start_side FROM board_lines WHERE id = ?', lines[2]!.lineId).one());
      expect(removed.start_side).toBe('right');
      expect([...read.values()].filter((line) => line.start?.side === 'bottom')).toHaveLength(99);
    });

    it('refuses the whole change where a line is on another board', async () => {
      const b = await aBoard();
      const [here, there] = [aLine(b.board, { start: held(b.ferry, 'right') }), aLine(await aWhiteboard())];
      await ok('draw_line', here);
      await ok('draw_line', there);
      const res = await send('hold_ends', { panelId: b.board, lines: [here, there].map((line) => ({ lineId: line.lineId, start: { side: 'top', x: 0, y: 0 } })) });
      expect(res.status).toBe(404);
      expect((await lineRead(here.lineId))?.start).toEqual(held(b.ferry, 'right'));
    });
  });

  describe('the same change sent twice writes it once', () => {
    const envelope = () => ({ commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID });

    it('draws a line sent again with held ends once', async () => {
      const b = await aBoard();
      const drawn = { ...envelope(), ...aLine(b.board, { start: held(b.ferry, 'right'), end: held(b.storm, 'left') }) };
      expect((await post('draw_line', drawn)).status).toBe(200);
      expect((await post('draw_line', drawn)).status).toBe(200);
      expect((await linesRead()).filter((one) => one.id === drawn.lineId)).toEqual([expect.objectContaining({ start: held(b.ferry, 'right'), end: held(b.storm, 'left') })]);
    });

    it('moves an end sent again only the first time, so a later move stands', async () => {
      const b = await aBoard();
      const line = aLine(b.board, { start: held(b.ferry, 'right'), end: held(b.storm, 'left') });
      await ok('draw_line', line);
      const moved = { ...envelope(), lineId: line.lineId, end: 'end', x: 200, y: 300, held: held(b.places, 'top') };
      expect((await post('move_line_end', moved)).status).toBe(200);
      await ok('move_line_end', { lineId: line.lineId, end: 'end', x: 900, y: 900, held: null });
      expect((await post('move_line_end', moved)).status).toBe(200);
      expect(await lineRead(line.lineId)).toMatchObject({ x2: 900, y2: 900, end: null });
    });
  });
});

type Board = Awaited<ReturnType<typeof aBoard>>;
