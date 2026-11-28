import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { fixedLineKindId, type Whiteboards } from '@cockpit/shared/board';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';
import { ORIGIN } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: "Whiteboard: Delete does nothing
 * on several selected cards, boxes and lines…" (issue 2058). What a removal of
 * a whole selection takes off, what stays, and what its Undo brings back are
 * rows in the account's own store read back through the Workspace's snapshot,
 * and all of it goes or none only shows in the store's transaction. The pure
 * decision is L1 (apps/api/tests/unit/domain/board-removal.test.ts); the key and
 * the screen are F1 and F3.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
});

let seq = 0;
const nextId = (): string => {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
};
const NOW = '2026-11-22T10:00:00.000Z';
let tick = 0;
const later = () => new Date(Date.parse(NOW) + ++tick * 1000).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId = WORKSPACE_ID) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: later(), workspaceId, ...body }),
  });
}
async function ok(command: string, body: Record<string, unknown>, workspaceId = WORKSPACE_ID): Promise<{ applied: boolean }> {
  const res = await send(command, body, workspaceId);
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as { applied: boolean };
}

type Read = WorkspaceSnapshot & { whiteboards: Whiteboards };
async function snapshot(workspaceId = WORKSPACE_ID): Promise<Read> {
  const res = await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as Read;
}

async function aFiledItem(message: string, workspaceId = WORKSPACE_ID, dashboardId = DASHBOARD_ID): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId, panelId, name: `${message} panel`, kind: 'items' }, workspaceId);
  const itemId = nextId();
  await ok('capture_item', { itemId, message }, workspaceId);
  await ok('move_item_to_panel', { itemId, panelId, order: [itemId] }, workspaceId);
  return itemId;
}
async function aWhiteboard(dashboardId = DASHBOARD_ID, workspaceId = WORKSPACE_ID, name = 'Plan'): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId, panelId, name, kind: 'whiteboard' }, workspaceId);
  return panelId;
}
async function aCard(itemId: string, panelId: string, boxId: string | null = null, workspaceId = WORKSPACE_ID): Promise<string> {
  const cardId = nextId();
  await ok('place_card', { cardId, panelId, itemId, boxId, x: 5, y: 6 }, workspaceId);
  return cardId;
}
async function aBox(panelId: string, parentBoxId: string | null = null): Promise<string> {
  const boxId = nextId();
  await ok('draw_box', { boxId, panelId, parentBoxId, label: 'Act', colour: null, x: 10, y: 20, w: 400, h: 300 });
  return boxId;
}
async function aLine(panelId: string): Promise<string> {
  const lineId = nextId();
  await ok('draw_line', { lineId, panelId, x1: 0, y1: 0, x2: 50, y2: 50, label: '' });
  return lineId;
}
async function aLink(fromItemId: string, toItemId: string, workspaceId = WORKSPACE_ID): Promise<string> {
  const linkId = nextId();
  await ok('link_items', { linkId, fromItemId, toItemId, kindId: fixedLineKindId(workspaceId, 'leads_to') }, workspaceId);
  return linkId;
}
async function aWorkspace(name: string): Promise<{ workspaceId: string; dashboardId: string }> {
  const workspaceId = nextId();
  await ok('create_workspace', { workspaceId, panelId: nextId(), name });
  return { workspaceId, dashboardId: (await snapshot(workspaceId)).dashboards[0]!.id };
}

/** The stamp the last removal sent carried, which its Undo names as `removedAt`. */
let removedAt = '';
const remove = (panelId: string, ids: { cardIds?: string[]; boxIds?: string[]; linkIds?: string[]; lineIds?: string[] }) => {
  removedAt = later();
  return send('remove_from_board', { panelId, cardIds: [], boxIds: [], linkIds: [], lineIds: [], ...ids, issuedAt: removedAt });
};
const restore = (panelId: string, ids: { cardIds?: string[]; boxIds?: string[]; linkIds?: string[]; lineIds?: string[] }) =>
  send('restore_to_board', { panelId, cardIds: [], boxIds: [], linkIds: [], lineIds: [], removedAt, ...ids });

/** How many rows of each board table are off, which a refused change must leave at none. */
const removedRows = () =>
  inTheStore((sql) => ({
    cards: sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_cards WHERE deleted_at IS NOT NULL').one().n,
    boxes: sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_boxes WHERE deleted_at IS NOT NULL').one().n,
    lines: sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_lines WHERE deleted_at IS NOT NULL').one().n,
    links: sql.exec<{ n: number }>('SELECT count(*) AS n FROM item_links WHERE deleted_at IS NOT NULL').one().n,
  }));

let BOARD = '';
beforeEach(async () => {
  BOARD = await aWhiteboard();
});

describe('Whiteboard', () => {
  describe('removing a selection takes each thing off as its own removal does', () => {
    it('takes a selected card off the board and leaves its Item filed where it was', async () => {
      const itemId = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId, BOARD);
      expect((await (await remove(BOARD, { cardIds: [cardId] })).json()) as { applied: boolean }).toMatchObject({ ok: true, applied: true });
      const read = await snapshot();
      expect(read.whiteboards.cards).toEqual([]);
      expect(read.items.map((item) => item.id)).toContain(itemId);
      expect(read.filings.some((filing) => filing.itemId === itemId)).toBe(true);
    });

    it('takes a selected box with the boxes and cards inside it, to any depth', async () => {
      const [outer, kept] = [await aBox(BOARD), await aFiledItem('Stays')];
      const inner = await aBox(BOARD, outer);
      const [deep, shallow] = [await aFiledItem('Deep'), await aFiledItem('Shallow')];
      await aCard(deep, BOARD, inner);
      await aCard(shallow, BOARD, outer);
      const stays = await aCard(kept, BOARD);
      await remove(BOARD, { boxIds: [outer] });
      const read = await snapshot();
      expect(read.whiteboards.boxes).toEqual([]);
      expect(read.whiteboards.cards.map((card) => card.id)).toEqual([stays]);
    });

    it('takes a selected arrow off every board showing both its Items, and a selected free line', async () => {
      const [storm, ferry] = [await aFiledItem('Storm'), await aFiledItem('Ferry')];
      const other = await aWhiteboard(DASHBOARD_ID, WORKSPACE_ID, 'Plot');
      for (const panel of [BOARD, other]) for (const itemId of [storm, ferry]) await aCard(itemId, panel);
      const [linkId, lineId] = [await aLink(storm, ferry), await aLine(BOARD)];
      expect((await snapshot()).whiteboards.links).toHaveLength(1);
      await remove(BOARD, { linkIds: [linkId], lineIds: [lineId] });
      const read = await snapshot();
      expect(read.whiteboards.links).toEqual([]);
      expect(read.whiteboards.lines).toEqual([]);
      // Both boards still hold their cards: an arrow belongs to the Items, and Items are not on trial here.
      expect(read.whiteboards.cards).toHaveLength(4);
    });

    it('takes cards, a box, an arrow and a line together, in one change', async () => {
      const [a, b, c] = [await aFiledItem('A'), await aFiledItem('B'), await aFiledItem('C')];
      const box = await aBox(BOARD);
      const [cardA, cardB] = [await aCard(a, BOARD), await aCard(b, BOARD)];
      await aCard(c, BOARD, box);
      const [linkId, lineId] = [await aLink(a, b), await aLine(BOARD)];
      await remove(BOARD, { cardIds: [cardA, cardB], boxIds: [box], linkIds: [linkId], lineIds: [lineId] });
      const read = await snapshot();
      expect(read.whiteboards).toMatchObject({ cards: [], boxes: [], links: [], lines: [] });
      expect(await removedRows()).toEqual({ cards: 3, boxes: 1, lines: 1, links: 1 });
    });

    it('puts one stamp on all of it', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const [cardA, box] = [await aCard(a, BOARD), await aBox(BOARD)];
      await aCard(b, BOARD, box);
      const lineId = await aLine(BOARD);
      await remove(BOARD, { cardIds: [cardA], boxIds: [box], lineIds: [lineId] });
      const stamps = await inTheStore((sql) =>
        [
          ...sql.exec<{ s: string }>('SELECT deleted_at AS s FROM board_cards').toArray(),
          ...sql.exec<{ s: string }>('SELECT deleted_at AS s FROM board_boxes').toArray(),
          ...sql.exec<{ s: string }>('SELECT deleted_at AS s FROM board_lines').toArray(),
        ].map((row) => row.s),
      );
      expect(stamps).toHaveLength(4);
      expect(new Set(stamps).size).toBe(1);
    });
  });

  describe('all of it goes or none of it does', () => {
    it('refuses the whole change when its whiteboard Panel was deleted meanwhile, and the rest stay', async () => {
      const itemId = await aFiledItem('Storm');
      const cardId = await aCard(itemId, BOARD);
      const lineId = await aLine(BOARD);
      await ok('delete_panel', { panelId: BOARD });
      const res = await remove(BOARD, { cardIds: [cardId], lineIds: [lineId] });
      expect(res.status).toBe(404);
      expect(await removedRows()).toEqual({ cards: 0, boxes: 0, lines: 0, links: 0 });
    });

    it('refuses the whole change for a card of another whiteboard Panel, and the rest stay', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const elsewhere = await aWhiteboard(DASHBOARD_ID, WORKSPACE_ID, 'Plot');
      const [mine, theirs] = [await aCard(a, BOARD), await aCard(b, elsewhere)];
      const res = await remove(BOARD, { cardIds: [mine, theirs] });
      expect(res.status).toBe(404);
      expect((await snapshot()).whiteboards.cards.map((card) => card.id).sort()).toEqual([mine, theirs].sort());
      expect(await removedRows()).toEqual({ cards: 0, boxes: 0, lines: 0, links: 0 });
    });

    it('refuses the whole change for a card of another Workspace’s whiteboard, and the rest stay', async () => {
      const home = await aWorkspace('Home');
      const homeBoard = await aWhiteboard(home.dashboardId, home.workspaceId);
      const homeItem = await aFiledItem('Paint the shed', home.workspaceId, home.dashboardId);
      const theirs = await aCard(homeItem, homeBoard, null, home.workspaceId);
      const lineId = await aLine(BOARD);
      const res = await remove(BOARD, { cardIds: [theirs], lineIds: [lineId] });
      expect(res.status).toBe(404);
      expect(await removedRows()).toEqual({ cards: 0, boxes: 0, lines: 0, links: 0 });
    });

    it('refuses the whole change for a link between another Workspace’s Items', async () => {
      const home = await aWorkspace('Home');
      const [one, two] = [await aFiledItem('One', home.workspaceId, home.dashboardId), await aFiledItem('Two', home.workspaceId, home.dashboardId)];
      const theirs = await aLink(one, two, home.workspaceId);
      const lineId = await aLine(BOARD);
      const res = await remove(BOARD, { linkIds: [theirs], lineIds: [lineId] });
      expect(res.status).toBe(404);
      expect(await removedRows()).toEqual({ cards: 0, boxes: 0, lines: 0, links: 0 });
    });

    it('counts something already removed elsewhere as done, and removes the rest', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const [first, second] = [await aCard(a, BOARD), await aCard(b, BOARD)];
      await ok('take_card_off', { cardId: first });
      const res = await remove(BOARD, { cardIds: [first, second] });
      expect(res.status).toBe(200);
      expect((await snapshot()).whiteboards.cards).toEqual([]);
    });

    it('removes once for the same change sent twice, and answers ok both times', async () => {
      const itemId = await aFiledItem('A');
      const [cardId, lineId] = [await aCard(itemId, BOARD), await aLine(BOARD)];
      const body = { commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID, panelId: BOARD, cardIds: [cardId], boxIds: [], linkIds: [], lineIds: [lineId] };
      const once = () =>
        asUser(`${ORIGIN}/v1/commands/remove_from_board`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const [first, second] = [await once(), await once()];
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(await first.json()).toMatchObject({ ok: true, applied: true });
      expect(await second.json()).toMatchObject({ ok: true });
      expect(await removedRows()).toEqual({ cards: 1, boxes: 0, lines: 1, links: 0 });
    });
  });

  describe('Undo brings back what each kind’s own Undo would', () => {
    it('brings everything removed back where it was, a card in a box inside the box', async () => {
      const [a, b, c] = [await aFiledItem('A'), await aFiledItem('B'), await aFiledItem('C')];
      const outer = await aBox(BOARD);
      const inner = await aBox(BOARD, outer);
      const [loose, inside, deep] = [await aCard(a, BOARD), await aCard(b, BOARD, outer), await aCard(c, BOARD, inner)];
      const [linkId, lineId] = [await aLink(a, b), await aLine(BOARD)];
      const before = await snapshot();
      const ids = { cardIds: [loose, inside, deep], boxIds: [outer, inner], linkIds: [linkId], lineIds: [lineId] };
      await remove(BOARD, ids);
      expect((await snapshot()).whiteboards).toMatchObject({ cards: [], boxes: [], links: [], lines: [] });
      const res = await restore(BOARD, ids);
      expect(res.status).toBe(200);
      const after = (await snapshot()).whiteboards;
      expect(after.boxes).toEqual(before.whiteboards.boxes);
      expect(after.cards).toEqual(before.whiteboards.cards);
      expect(after.links).toEqual(before.whiteboards.links);
      expect(after.lines).toEqual(before.whiteboards.lines);
      // Inside the boxes they were in, not on open space.
      expect(after.cards.find((card) => card.id === inside)!.boxId).toBe(outer);
      expect(after.cards.find((card) => card.id === deep)!.boxId).toBe(inner);
      expect(after.boxes.find((box) => box.id === inner)!.parentBoxId).toBe(outer);
    });

    it('brings back a nested box inside its parent when both were selected', async () => {
      const outer = await aBox(BOARD);
      const inner = await aBox(BOARD, outer);
      // The inner box named first, which a restore in the order given would put on open space.
      await remove(BOARD, { boxIds: [inner, outer] });
      await restore(BOARD, { boxIds: [inner, outer] });
      expect((await snapshot()).whiteboards.boxes.find((box) => box.id === inner)).toMatchObject({ parentBoxId: outer, x: 10, y: 20 });
    });

    it('leaves a card off whose Item was dismissed meanwhile, and brings back the rest', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const [dismissed, kept] = [await aCard(a, BOARD), await aCard(b, BOARD)];
      const ids = { cardIds: [dismissed, kept] };
      await remove(BOARD, ids);
      await ok('set_dismissed', { itemId: a, dismissed: true });
      await restore(BOARD, ids);
      expect((await snapshot()).whiteboards.cards.map((card) => card.id)).toEqual([kept]);
    });

    it('leaves an arrow off whose Item was dismissed meanwhile, and brings back the line', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const [linkId, lineId] = [await aLink(a, b), await aLine(BOARD)];
      await remove(BOARD, { linkIds: [linkId], lineIds: [lineId] });
      await ok('set_dismissed', { itemId: b, dismissed: true });
      await restore(BOARD, { linkIds: [linkId], lineIds: [lineId] });
      const read = await snapshot();
      expect(read.whiteboards.lines.map((line) => line.id)).toEqual([lineId]);
      expect(await removedRows()).toMatchObject({ links: 1, lines: 0 });
    });

    it('leaves a card off whose Item was placed again on that board meanwhile', async () => {
      const a = await aFiledItem('A');
      const first = await aCard(a, BOARD);
      await remove(BOARD, { cardIds: [first] });
      const again = await aCard(a, BOARD);
      await restore(BOARD, { cardIds: [first] });
      expect((await snapshot()).whiteboards.cards.map((card) => card.id)).toEqual([again]);
    });

    it('leaves off what someone else took off before the Delete, whichever kind, and brings back what the Delete took', async () => {
      const [a, b, c] = [await aFiledItem('A'), await aFiledItem('B'), await aFiledItem('C')];
      const [elsewhereCard, ours] = [await aCard(a, BOARD), await aCard(b, BOARD)];
      const [elsewhereBox, ourBox] = [await aBox(BOARD), await aBox(BOARD)];
      const [elsewhereLine, ourLine] = [await aLine(BOARD), await aLine(BOARD)];
      const elsewhereLink = await aLink(a, b);
      const ourLink = await aLink(b, c);
      await ok('take_card_off', { cardId: elsewhereCard });
      await ok('delete_box', { boxId: elsewhereBox });
      await ok('delete_line', { lineId: elsewhereLine });
      await ok('unlink_items', { linkId: elsewhereLink });
      const ids = { cardIds: [elsewhereCard, ours], boxIds: [elsewhereBox, ourBox], linkIds: [elsewhereLink, ourLink], lineIds: [elsewhereLine, ourLine] };
      await remove(BOARD, ids);
      await restore(BOARD, ids);
      const read = (await snapshot()).whiteboards;
      expect(read.cards.map((card) => card.id)).toEqual([ours]);
      expect(read.boxes.map((box) => box.id)).toEqual([ourBox]);
      expect(read.lines.map((line) => line.id)).toEqual([ourLine]);
      expect(read.links.map((link) => link.id)).toEqual([ourLink]);
    });

    it('refuses an Undo naming a card that is not on that board, bringing back nothing', async () => {
      const [a, b] = [await aFiledItem('A'), await aFiledItem('B')];
      const elsewhere = await aWhiteboard(DASHBOARD_ID, WORKSPACE_ID, 'Plot');
      const [mine, theirs] = [await aCard(a, BOARD), await aCard(b, elsewhere)];
      await remove(BOARD, { cardIds: [mine] });
      expect((await restore(BOARD, { cardIds: [mine, theirs] })).status).toBe(404);
      expect((await snapshot()).whiteboards.cards.map((card) => card.id)).toEqual([theirs]);
    });
  });

  describe('a change of more than 500 things is refused', () => {
    it('refuses a command naming 501 ids as invalid, and writes nothing', async () => {
      const ids = Array.from({ length: 501 }, () => nextId());
      const lineId = await aLine(BOARD);
      expect((await remove(BOARD, { lineIds: ids })).status).toBe(400);
      expect((await restore(BOARD, { lineIds: ids })).status).toBe(400);
      expect((await remove(BOARD, {})).status).toBe(400);
      expect((await snapshot()).whiteboards.lines.map((line) => line.id)).toEqual([lineId]);
    });

    it('removes exactly 500 things, and Undo brings the 500 back', async () => {
      const ids = Array.from({ length: 500 }, () => nextId());
      await inTheStore((sql) => {
        for (const id of ids) {
          sql.exec(
            'INSERT INTO board_lines (id, tenant_id, panel_id, x1, y1, x2, y2, label, created_at) VALUES (?, ?, ?, 0, 0, 10, 10, \'\', ?)',
            id,
            ACCOUNT_NAME,
            BOARD,
            NOW,
          );
        }
      });
      expect((await snapshot()).whiteboards.lines).toHaveLength(500);
      expect((await remove(BOARD, { lineIds: ids })).status).toBe(200);
      expect((await snapshot()).whiteboards.lines).toEqual([]);
      expect((await restore(BOARD, { lineIds: ids })).status).toBe(200);
      expect((await snapshot()).whiteboards.lines).toHaveLength(500);
    });
  });
});
