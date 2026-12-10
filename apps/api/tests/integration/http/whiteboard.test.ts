import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { CARD_HEIGHT, CARD_WIDTH, CARD_WIDTHS, PLACED_GAP_X, PLACED_GAP_Y, filingsThatFile, itemsInTheInbox, type WorkspaceSnapshot } from '@cockpit/shared';
import { SWATCHES, type Whiteboards } from '@cockpit/shared/board';
import { createAccountDb } from '../../../src/accounts/client.js';
import { sql as sqlOf } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { boxesOfTheBoards, cardsOfTheBoards } from '../../../src/accounts/board.js';
import { withNoLiveParent } from '../../../src/accounts/repo.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed, withoutTheGuide } from '../seed.js';
import { ORIGIN } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: "Brainstorming: give every
 * Dashboard a whiteboard of its own" (issue 1829), a whiteboard being a Panel
 * of its own kind since "Whiteboard Panels: the whiteboard is a pane every
 * Dashboard carries…" (issue 1917). A board is rows in the
 * account's own store, the Inbox rule it keeps is the store's SQL, and what the
 * Workspace's read carries is a query over both, so each holds only against a
 * real one. The swatches' contrast is proved at L1
 * (apps/web/tests/unit/appearanceTokens.test.ts).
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

const NOW = '2026-11-20T10:00:00.000Z';
let tick = 0;
/** A later moment for each change, so no two stamps are the same. */
const later = () => new Date(Date.parse(NOW) + ++tick * 1000).toISOString();

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID, ...body }),
  });
}

async function ok(command: string, body: Record<string, unknown>): Promise<{ applied: boolean }> {
  const res = await send(command, body);
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as { applied: boolean };
}

async function anItem(message: string): Promise<string> {
  const itemId = nextId();
  await ok('capture_item', { itemId, message });
  return itemId;
}

async function aPanel(name: string, dashboardId = DASHBOARD_ID): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId, panelId, name, kind: 'items' });
  return panelId;
}

/** A whiteboard Panel, *Plan* on the first Dashboard unless named otherwise. */
async function aWhiteboard(name = 'Plan', dashboardId = DASHBOARD_ID): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId, panelId, name, kind: 'whiteboard' });
  return panelId;
}

/** *Plan*, the whiteboard Panel every test here places and draws on unless it names another. */
let BOARD = '';
beforeEach(async () => {
  BOARD = await aWhiteboard();
});

async function aDashboard(name: string): Promise<string> {
  const dashboardId = nextId();
  await ok('add_dashboard', { dashboardId, panelId: nextId(), name });
  return dashboardId;
}

/** An Item filed on a Panel of its own, alone there. */
async function aFiledItem(message: string, panelId?: string): Promise<{ itemId: string; panelId: string }> {
  const panel = panelId ?? (await aPanel(`${message} panel`));
  const itemId = await anItem(message);
  const held = (await snapshot()).filings.filter((filing) => filing.panelId === panel).map((filing) => filing.itemId);
  await ok('move_item_to_panel', { itemId, panelId: panel, order: [itemId, ...held] });
  return { itemId, panelId: panel };
}

async function place(itemId: string, panelId = BOARD, boxId: string | null = null, at = { x: 10, y: 20 }) {
  const cardId = nextId();
  const res = await send('place_card', { cardId, panelId, itemId, boxId, ...at });
  return { cardId, res };
}

async function aCard(itemId: string, panelId = BOARD, boxId: string | null = null): Promise<string> {
  const { cardId, res } = await place(itemId, panelId, boxId);
  expect(res.status, await res.clone().text()).toBe(200);
  return cardId;
}

async function aBox(label: string, parentBoxId: string | null = null, panelId = BOARD): Promise<string> {
  const boxId = nextId();
  await ok('draw_box', { boxId, panelId, parentBoxId, label, colour: null, x: 0, y: 0, w: 400, h: 300 });
  return boxId;
}

async function snapshot(): Promise<WorkspaceSnapshot & { whiteboards: Whiteboards }> {
  const res = await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards };
}

const cardsOn = async (panelId = BOARD) => (await snapshot()).whiteboards.cards.filter((card) => card.panelId === panelId);
const cardsOf = async (itemId: string) => (await snapshot()).whiteboards.cards.filter((card) => card.itemId === itemId);

async function inTheInbox(itemId: string): Promise<boolean> {
  const read = await snapshot();
  return itemsInTheInbox(read.items, filingsThatFile(read.filings, read.panels, read.whiteboards.cards), read.children ?? []).some((item) => item.id === itemId);
}

/** The Inbox the store reads for itself, which a filing re-proposes the rest of. */
async function inTheStoresInbox(itemId: string): Promise<boolean> {
  const answer = await storeNamed(ACCOUNT_NAME).unfiledItemsInWorkspace(ACCOUNT_NAME, WORKSPACE_ID);
  if (answer.status !== 'ok') throw new Error(JSON.stringify(answer));
  return answer.value.some((item) => item.id === itemId);
}

async function rowsIn(table: 'board_cards' | 'board_boxes' | 'board_lines' | 'items'): Promise<number> {
  return inTheStore((sql) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n);
}

describe('Whiteboard', () => {
  describe('a card is one Item placed on one whiteboard Panel, at most once', () => {
    it('places a Panel’s row as one card, leaving where it is filed as it was', async () => {
      const { itemId, panelId } = await aFiledItem('Storm scene');
      const filedBefore = (await snapshot()).filings;
      const cardId = await aCard(itemId);

      const read = await snapshot();
      expect(read.whiteboards.cards).toEqual([{ id: cardId, panelId: BOARD, itemId, boxId: null, x: 10, y: 20 }]);
      expect(read.filings).toEqual(filedBefore);
      expect(read.filings.some((filing) => filing.panelId === panelId && filing.itemId === itemId)).toBe(true);
    });

    it('places a child of a parent, filed nowhere itself', async () => {
      const { itemId: parentId } = await aFiledItem('Chapter 3');
      const childId = await anItem('Storm scene');
      await ok('add_children', { parentId, childIds: [childId] });
      await aCard(childId);
      expect((await cardsOf(childId)).length).toBe(1);
    });

    it.each([
      { situation: 'moved on open space', box: false },
      { situation: 'moved into a box', box: true },
    ])('stores where a card is $situation', async ({ box }) => {
      const { itemId } = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId);
      const boxId = box ? await aBox('People') : null;
      await ok('move_card', { cardId, boxId, x: 55.5, y: -12 });
      expect(await cardsOf(itemId)).toEqual([{ id: cardId, panelId: BOARD, itemId, boxId, x: 55.5, y: -12 }]);
    });

    it('keeps one card when the same Item is placed on one board twice', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const first = await aCard(itemId);
      const { res } = await place(itemId);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { applied: boolean }).applied).toBe(false);
      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([first]);
    });

    it('gives the same Item one card on each of two whiteboard Panels of one Dashboard', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const other = await aWhiteboard('Ideas');
      await aCard(itemId);
      await aCard(itemId, other);
      expect((await cardsOf(itemId)).map((card) => card.panelId).sort()).toEqual([BOARD, other].sort());
    });

    it('gives the same Item one card on each of two Dashboards', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const other = await aWhiteboard('Plan', await aDashboard('Plot'));
      await aCard(itemId);
      await aCard(itemId, other);
      expect((await cardsOf(itemId)).map((card) => card.panelId).sort()).toEqual([BOARD, other].sort());
    });

    it('reads a card’s Item finished 40 days ago, which the read otherwise leaves out', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const leftAlone = (await aFiledItem('Old note')).itemId;
      await aCard(itemId);
      const fortyDaysAgo = new Date(Date.parse(NOW) - 40 * 24 * 60 * 60 * 1000).toISOString();
      await inTheStore((sql) => sql.exec('UPDATE items SET completed_at = ? WHERE id IN (?, ?)', fortyDaysAgo, itemId, leftAlone));

      const read = await snapshot();
      expect(read.items.find((item) => item.id === itemId)?.completedAt).toBe(fortyDaysAgo);
      expect(read.items.some((item) => item.id === leftAlone)).toBe(false);
      expect(read.finishedItemsLeftOut).toBe(1);
      expect(read.whiteboards.cards.map((card) => card.itemId)).toEqual([itemId]);
    });

    it('puts no card on any board for an Item filed on a Panel', async () => {
      await aFiledItem('Storm scene');
      expect((await snapshot()).whiteboards.cards).toEqual([]);
    });
  });

  describe('a box is drawn on the board alone: it can be empty, nest, collapse, and be deleted and brought back', () => {
    it('draws a named box on open space, kept while empty', async () => {
      const boxId = await aBox('People');
      expect((await snapshot()).whiteboards.boxes).toEqual([
        { id: boxId, panelId: BOARD, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 400, h: 300, collapsed: false },
      ]);
    });

    it('draws a box inside another', async () => {
      const outer = await aBox('Act one');
      const inner = await aBox('People', outer);
      expect((await snapshot()).whiteboards.boxes.find((box) => box.id === inner)?.parentBoxId).toBe(outer);
    });

    it.each([
      { situation: 'collapsed', command: 'set_box_collapsed', body: { collapsed: true }, expected: { collapsed: true } },
      { situation: 'renamed', command: 'rename_box', body: { label: 'Places' }, expected: { label: 'Places' } },
      { situation: 'resized', command: 'resize_box', body: { x: -5, y: 6, w: 120, h: 80 }, expected: { x: -5, y: 6, w: 120, h: 80 } },
      { situation: 'moved', command: 'move_box', body: { parentBoxId: null, x: 300, y: 40 }, expected: { x: 300, y: 40 } },
    ])('stores a box $situation', async ({ command, body, expected }) => {
      const boxId = await aBox('People');
      await ok(command, { boxId, ...body });
      expect((await snapshot()).whiteboards.boxes[0]).toMatchObject(expected);
    });

    it.each([
      { situation: 'into itself', into: (outer: string, _inner: string) => outer },
      { situation: 'into a box it holds', into: (_outer: string, inner: string) => inner },
    ])('refuses a box moved $situation', async ({ into }) => {
      const outer = await aBox('Act one');
      const inner = await aBox('People', outer);
      const res = await send('move_box', { boxId: outer, parentBoxId: into(outer, inner), x: 0, y: 0 });
      expect(res.status).toBe(400);
      expect((await snapshot()).whiteboards.boxes.find((box) => box.id === outer)?.parentBoxId).toBeNull();
    });

    it('takes a deleted box, the box inside it and its card off the board, the Item untouched, and Undo brings all of it back', async () => {
      const { itemId, panelId } = await aFiledItem('Storm scene');
      const outer = await aBox('Act one');
      const inner = await aBox('People', outer);
      const cardId = await aCard(itemId, BOARD, inner);
      const before = await snapshot();

      await ok('delete_box', { boxId: outer });
      const deleted = await snapshot();
      expect(deleted.whiteboards.boxes).toEqual([]);
      expect(deleted.whiteboards.cards).toEqual([]);
      expect(deleted.items.find((item) => item.id === itemId)).toEqual(before.items.find((item) => item.id === itemId));
      expect(deleted.filings.some((filing) => filing.itemId === itemId && filing.panelId === panelId)).toBe(true);

      await ok('restore_box', { boxId: outer });
      const back = await snapshot();
      expect(back.whiteboards.boxes.map((box) => box.id).sort()).toEqual([outer, inner].sort());
      expect(back.whiteboards.cards).toEqual([{ id: cardId, panelId: BOARD, itemId, boxId: inner, x: 10, y: 20 }]);
    });
  });

  describe('a card or box keeps its place on the board when the box it was in is gone', () => {
    it.each([
      { situation: 'a card put back', box: false },
      { situation: 'a box brought back', box: true },
    ])('$situation lands where it was drawn', async ({ box }) => {
      const outer = nextId();
      await ok('draw_box', { boxId: outer, panelId: BOARD, parentBoxId: null, label: 'Act one', colour: null, x: 5000, y: 3000, w: 900, h: 900 });
      const inner = nextId();
      await ok('draw_box', { boxId: inner, panelId: BOARD, parentBoxId: outer, label: 'People', colour: null, x: 100, y: 50, w: 400, h: 300 });
      if (box) {
        await ok('delete_box', { boxId: inner });
        await ok('delete_box', { boxId: outer });
        await ok('restore_box', { boxId: inner });
        expect((await snapshot()).whiteboards.boxes).toEqual([expect.objectContaining({ id: inner, parentBoxId: null, x: 5100, y: 3050 })]);
      } else {
        const { itemId } = await aFiledItem('Storm scene');
        const cardId = await aCard(itemId, BOARD, inner);
        await ok('take_card_off', { cardId });
        await ok('delete_box', { boxId: outer });
        await ok('put_cards_back', { cardIds: [cardId] });
        expect(await cardsOf(itemId)).toEqual([{ id: cardId, panelId: BOARD, itemId, boxId: null, x: 5110, y: 3070 }]);
      }
    });
  });

  describe('the Workspace’s read finds a board’s boxes and cards, and an Item’s cards, through their indexes', () => {
    it.each([
      { situation: 'a board’s boxes', query: boxesOfTheBoards, index: /board_boxes USING INDEX board_boxes_tenant_panel/ },
      { situation: 'a board’s cards', query: cardsOfTheBoards, index: /board_cards USING INDEX board_cards_tenant_panel/ },
      { situation: 'the whiteboard Panels the boards hang off', query: cardsOfTheBoards, index: /panels USING INDEX panels_tenant_dashboard/ },
      {
        situation: 'the cards of one Item, for the Inbox rule',
        query: (_db: ReturnType<typeof createAccountDb>, tenantId: string) => ({
          toSQL: () => new SQLiteSyncDialect().sqlToQuery(sqlOf`SELECT (${withNoLiveParent(tenantId, 'it-1')})`),
        }),
        index: /SEARCH c USING INDEX board_cards_tenant_item \(tenant_id=\? AND item_id=\?\)/,
      },
    ])('reads $situation', async ({ query, index }) => {
      await inTheStore(() => undefined);
      const plan = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = query(createAccountDb(state.storage), ACCOUNT_NAME, WORKSPACE_ID).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail);
      });
      expect(plan).toContainEqual(expect.stringMatching(index));
    });
  });

  describe('a board starts empty, and is never an Item', () => {
    it('gives a new whiteboard Panel no boxes and no cards, and a Dashboard no layout', async () => {
      const panelId = await aWhiteboard('Sketch');
      const { whiteboards, panels } = await snapshot();
      expect(panels.find((panel) => panel.id === panelId)?.kind).toBe('whiteboard');
      expect(whiteboards.boxes.filter((box) => box.panelId === panelId)).toEqual([]);
      expect(whiteboards.cards.filter((card) => card.panelId === panelId)).toEqual([]);
      expect(whiteboards.layouts).toEqual([]);
    });

    it('makes no Item to open, draw on or place on a board', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const items = await rowsIn('items');
      await aBox('People');
      await aCard(itemId);
      await snapshot();
      expect(await rowsIn('items')).toBe(items);
    });

    it('refuses a Panel placed as a card', async () => {
      const panelId = await aPanel('Characters');
      const { res } = await place(panelId);
      expect(res.status).toBe(404);
      expect(await rowsIn('board_cards')).toBe(0);
    });
  });

  describe('changes from the previous release that name a Dashboard’s whiteboard are refused', () => {
    const UPDATED = 'Cockpit was updated: whiteboards are Panels now. Reload to carry on.';

    it.each([
      {
        command: 'place_card',
        body: async () => ({ cardId: nextId(), dashboardId: DASHBOARD_ID, itemId: (await aFiledItem('Storm scene')).itemId, boxId: null, x: 0, y: 0 }),
      },
      {
        command: 'draw_box',
        body: async () => ({ boxId: nextId(), dashboardId: DASHBOARD_ID, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 10, h: 10 }),
      },
      { command: 'draw_line', body: async () => ({ lineId: nextId(), dashboardId: DASHBOARD_ID, x1: 0, y1: 0, x2: 50, y2: 50, label: '' }) },
      { command: 'set_dashboard_view', body: async () => ({ dashboardId: DASHBOARD_ID, view: 'side' }) },
      { command: 'set_dashboard_split', body: async () => ({ dashboardId: DASHBOARD_ID, splitShare: 0.55 }) },
    ])('refuses $command naming only a Dashboard, saying Cockpit was updated, and writes nothing', async ({ command, body }) => {
      const sent = await body();
      const commands = await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands').one().n);

      const res = await send(command, sent);

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(UPDATED);
      expect([await rowsIn('board_cards'), await rowsIn('board_boxes'), await rowsIn('board_lines')]).toEqual([0, 0, 0]);
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands').one().n)).toBe(commands);
    });
  });

  describe('a board belongs to its whiteboard Panel', () => {
    it('keeps a card, box and line placed on Plan on Plan, and off a second whiteboard Panel of the same Dashboard', async () => {
      const other = await aWhiteboard('Ideas');
      const { itemId } = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId);
      const boxId = await aBox('People');
      const lineId = nextId();
      await ok('draw_line', { lineId, panelId: BOARD, x1: 0, y1: 0, x2: 40, y2: 40, label: '' });

      const { whiteboards } = await snapshot();
      expect(whiteboards.cards.map((card) => [card.id, card.panelId])).toEqual([[cardId, BOARD]]);
      expect(whiteboards.boxes.map((box) => [box.id, box.panelId])).toEqual([[boxId, BOARD]]);
      expect(whiteboards.lines.map((line) => [line.id, line.panelId])).toEqual([[lineId, BOARD]]);
      expect([...whiteboards.cards, ...whiteboards.boxes, ...whiteboards.lines].some((row) => row.panelId === other)).toBe(false);
    });

    it('keeps one card for the same place_card sent twice', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const placing = { cardId: nextId(), panelId: BOARD, itemId, boxId: null, x: 0, y: 0 };
      await ok('place_card', placing);
      expect((await ok('place_card', placing)).applied).toBe(false);
      expect(await rowsIn('board_cards')).toBe(1);
    });

    it('takes its cards, boxes and lines with it to another Dashboard, rewriting none of them', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId);
      const boxId = await aBox('People');
      await ok('draw_line', { lineId: nextId(), panelId: BOARD, x1: 0, y1: 0, x2: 40, y2: 40, label: '' });
      const rows = async () =>
        inTheStore((sql) =>
          ['board_cards', 'board_boxes', 'board_lines'].map((table) => sql.exec(`SELECT * FROM ${table} ORDER BY id`).toArray()),
        );
      const before = await rows();
      const before_read = (await snapshot()).whiteboards;
      const plot = await aDashboard('Plot');

      await ok('move_panel_to_dashboard', { panelId: BOARD, dashboardId: plot });

      const read = await snapshot();
      expect(read.panels.find((panel) => panel.id === BOARD)?.dashboardId).toBe(plot);
      expect(read.whiteboards.cards.map((card) => card.id)).toEqual([cardId]);
      expect(read.whiteboards.boxes.map((box) => box.id)).toEqual([boxId]);
      expect({ ...read.whiteboards, links: [], lineKinds: [] }).toEqual({ ...before_read, links: [], lineKinds: [] });
      expect(await rows()).toEqual(before);
    });

    // No command brings a deleted Panel of any kind back yet; the tombstone cleared stands in for one, and proves the delete left every row as it was.
    it('hides its board when Plan is deleted, and the Panel brought back brings all of it back', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(itemId);
      await aBox('People');
      await ok('draw_line', { lineId: nextId(), panelId: BOARD, x1: 0, y1: 0, x2: 40, y2: 40, label: '' });
      const before = (await snapshot()).whiteboards;

      await ok('delete_panel', { panelId: BOARD });
      const gone = (await snapshot()).whiteboards;
      expect([gone.cards, gone.boxes, gone.lines]).toEqual([[], [], []]);

      await inTheStore((sql) => sql.exec('UPDATE panels SET deleted_at = NULL WHERE id = ?', BOARD));
      expect((await snapshot()).whiteboards).toEqual(before);
    });

    it('takes an Item’s cards off both whiteboard Panels of one Dashboard with Move to… Inbox, and Undo puts both back', async () => {
      const { itemId, panelId } = await aFiledItem('Storm scene');
      const cardIds = [await aCard(itemId), await aCard(itemId, await aWhiteboard('Ideas'))];
      const before = (await snapshot()).whiteboards.cards;

      await ok('move_item_to_panel', { itemId, panelId: null, order: [] });
      expect(await cardsOf(itemId)).toEqual([]);

      await ok('move_item_to_panel', { itemId, panelId, order: [itemId] });
      await ok('put_cards_back', { cardIds });
      expect((await snapshot()).whiteboards.cards).toEqual(before);
    });

    it.each([
      { situation: 'a Panel of items', board: async () => aPanel('Characters'), status: 400 },
      {
        situation: 'a whiteboard Panel of another Workspace',
        board: async () => {
          await alsoWorkspaces();
          const dashboardId = nextId();
          await ok('add_dashboard', { workspaceId: 'ws-atlas', dashboardId, panelId: nextId(), name: 'Atlas board' });
          const panelId = nextId();
          await ok('add_panel', { workspaceId: 'ws-atlas', dashboardId, panelId, name: 'Plan', kind: 'whiteboard' });
          return panelId;
        },
        status: 404,
      },
      {
        situation: 'a deleted whiteboard Panel',
        board: async () => {
          const panelId = await aWhiteboard('Sketch');
          await ok('delete_panel', { panelId });
          return panelId;
        },
        status: 404,
      },
    ])('refuses place_card naming $situation, and writes nothing', async ({ board, status }) => {
      const { itemId } = await aFiledItem('Storm scene');
      const panelId = await board();
      const { res } = await place(itemId, panelId);
      expect(res.status).toBe(status);
      expect(await rowsIn('board_cards')).toBe(0);
    });
  });

  describe('a box takes one of the eight colours or none', () => {
    it.each(SWATCHES.map((colour) => ({ colour })))('stores $colour', async ({ colour }) => {
      const boxId = await aBox('People');
      await ok('set_box_colour', { boxId, colour });
      expect((await snapshot()).whiteboards.boxes[0]?.colour).toBe(colour);
    });

    it('stores None', async () => {
      const boxId = await aBox('People');
      await ok('set_box_colour', { boxId, colour: 'rose' });
      await ok('set_box_colour', { boxId, colour: null });
      expect((await snapshot()).whiteboards.boxes[0]?.colour).toBeNull();
    });

    it.each([
      { situation: 'drawn in a colour that is no swatch', send: () => send('draw_box', { boxId: nextId(), panelId: BOARD, parentBoxId: null, label: 'People', colour: '#ff0000', x: 0, y: 0, w: 10, h: 10 }) },
      { situation: 'given a colour that is no swatch', send: async () => send('set_box_colour', { boxId: await aBox('People'), colour: 'magenta' }) },
    ])('refuses a box $situation', async ({ send: sending }) => {
      expect((await sending()).status).toBe(400);
      expect((await snapshot()).whiteboards.boxes.every((box) => box.colour === null)).toBe(true);
    });
  });

  describe('placing a card files its Item', () => {
    it('places an Item from the Inbox, which takes it out of the Inbox', async () => {
      const itemId = await anItem('Loose thought');
      expect(await inTheInbox(itemId)).toBe(true);

      const cardId = await aCard(itemId);

      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([cardId]);
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('places a finished Item that has no other place', async () => {
      const itemId = await anItem('Loose thought');
      await ok('set_done', { itemId, done: true });
      expect((await place(itemId)).res.status).toBe(200);
    });

    it('writes one card for the same placing sent twice, and none more for the same Item on that board with a new card id', async () => {
      const itemId = await anItem('Loose thought');
      const { cardId } = await place(itemId);
      await send('place_card', { cardId, panelId: BOARD, itemId, boxId: null, x: 10, y: 20 });
      await ok('place_card', { cardId: nextId(), panelId: BOARD, itemId, boxId: null, x: 90, y: 90 });
      expect(await cardsOf(itemId)).toHaveLength(1);
    });

    it('settles the Workspace of an Item that belonged to none, as filing it on a Panel does', async () => {
      const itemId = nextId();
      await ok('capture_item', { itemId, message: 'Anywhere thought', workspaceDecided: false });
      const decided = () => inTheStore((sql) => sql.exec<{ decided: number }>('SELECT workspace_decided AS decided FROM items WHERE id = ?', itemId).one().decided);
      expect(await decided()).toBe(0);

      await aCard(itemId);

      expect(await decided()).toBe(1);
    });
  });

  describe('a card is a filing, so changes that leave an Item with a card on no Panel of items keep it filed', () => {
    /** An Item with a card on each of two boards, and one way of taking its other places away. */
    const ways = [
      {
        situation: 'taken off its last Panel',
        arrange: async () => aFiledItem('Storm scene'),
        change: ({ itemId, panelId }: Placed) => ['remove_item_from_panel', { itemId, panelId }] as const,
      },
      {
        situation: 'taken out of its last parent',
        arrange: async () => {
          const { itemId: parentId, panelId } = await aFiledItem('Chapter 3');
          const itemId = await anItem('Storm scene');
          await ok('add_children', { parentId, childIds: [itemId] });
          return { itemId, panelId, parentId };
        },
        change: ({ itemId, parentId }: Placed) => ['remove_child', { parentId, childId: itemId }] as const,
      },
      {
        situation: 'left by the Item holding it, dismissed',
        arrange: async () => {
          const { itemId: parentId, panelId } = await aFiledItem('Chapter 3');
          const itemId = await anItem('Storm scene');
          await ok('add_children', { parentId, childIds: [itemId] });
          return { itemId, panelId, parentId };
        },
        change: ({ parentId }: Placed) => ['set_dismissed', { itemId: parentId, dismissed: true }] as const,
      },
      {
        situation: 'left by its Panel, deleted',
        arrange: async () => aFiledItem('Storm scene'),
        change: ({ panelId }: Placed) => ['delete_panel', { panelId }] as const,
      },
      {
        situation: 'left by its Panel’s Dashboard, deleted',
        arrange: async () => {
          const dashboardId = await aDashboard('Drafts');
          return { ...(await aFiledItem('Storm scene', await aPanel('Scenes', dashboardId))), dashboardId };
        },
        change: ({ dashboardId }: Placed) => ['delete_dashboard', { dashboardId }] as const,
      },
    ];
    type Placed = { itemId: string; panelId: string; parentId?: string; dashboardId?: string };

    async function placedTwice(arrange: () => Promise<Placed>) {
      const placed = await arrange();
      const plot = await aDashboard('Plot');
      const cardIds = [await aCard(placed.itemId), await aCard(placed.itemId, await aWhiteboard('Plan', plot))];
      return { placed, plot, cardIds };
    }

    describe.each(ways)('an Item with cards $situation', ({ arrange, change }) => {
      it('is applied without a question, and the Item stays filed on its boards', async () => {
        const { placed, cardIds } = await placedTwice(arrange);
        const [command, body] = change(placed);

        await ok(command, body);

        expect(await inTheInbox(placed.itemId)).toBe(false);
        expect((await cardsOf(placed.itemId)).map((card) => card.id).sort()).toEqual([...cardIds].sort());
      });

      it('ignores `takeCardsOff` from a tab of the previous release, and keeps the cards', async () => {
        const { placed, cardIds } = await placedTwice(arrange);
        const [command, body] = change(placed);

        await ok(command, { ...body, takeCardsOff: true });

        expect(await inTheInbox(placed.itemId)).toBe(false);
        expect((await cardsOf(placed.itemId)).map((card) => card.id).sort()).toEqual([...cardIds].sort());
      });
    });

    it('sends an Item filed only on a whiteboard to the Inbox when that whiteboard is deleted, with no write to its cards', async () => {
      const itemId = await anItem('Storm scene');
      await aCard(itemId);
      const written = await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_cards WHERE deleted_at IS NOT NULL').one().n);

      await ok('delete_panel', { panelId: BOARD });

      expect(await inTheInbox(itemId)).toBe(true);
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_cards WHERE deleted_at IS NOT NULL').one().n)).toBe(written);
    });

    it('keeps an Item filed that is also on another Panel when its board is deleted', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(itemId);
      await ok('delete_panel', { panelId: BOARD });
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('keeps a finished Item’s cards, and a reopened Item stays filed by them', async () => {
      const itemId = await anItem('Storm scene');
      const cardId = await aCard(itemId);
      await ok('set_done', { itemId, done: true });
      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([cardId]);

      await ok('set_done', { itemId, done: false });

      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([cardId]);
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('keeps the cards of a child whose parent is dismissed, since they file it', async () => {
      const { itemId: parentId } = await aFiledItem('Chapter 3');
      const itemId = await anItem('Storm scene');
      await ok('add_children', { parentId, childIds: [itemId] });
      const cardId = await aCard(itemId);

      await ok('set_dismissed', { itemId: parentId, dismissed: true });

      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([cardId]);
      expect(await inTheInbox(itemId)).toBe(false);
    });
  });

  describe('moving an Item to the Inbox takes every card off, and Undo puts them back', () => {
    it('takes the cards off both boards unasked, and the move back with the cards put back restores them', async () => {
      const { itemId, panelId } = await aFiledItem('Storm scene');
      const cardIds = [await aCard(itemId), await aCard(itemId, await aWhiteboard('Plan', await aDashboard('Plot')))];
      const before = (await snapshot()).whiteboards.cards;

      await ok('move_item_to_panel', { itemId, panelId: null, order: [] });
      expect(await inTheInbox(itemId)).toBe(true);
      expect(await cardsOf(itemId)).toEqual([]);

      await ok('move_item_to_panel', { itemId, panelId, order: [itemId] });
      await ok('put_cards_back', { cardIds });
      expect((await snapshot()).whiteboards.cards).toEqual(before);
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('takes the card off an Item that lives on a whiteboard alone', async () => {
      const itemId = await anItem('Storm scene');
      const cardId = await aCard(itemId);

      await ok('move_item_to_panel', { itemId, panelId: null, order: [] });
      expect(await inTheInbox(itemId)).toBe(true);

      await ok('put_cards_back', { cardIds: [cardId] });
      expect(await inTheInbox(itemId)).toBe(false);
    });
  });

  describe('removing an Item’s only card puts it in the Inbox, and Undo puts the card back', () => {
    it('is in the Inbox once its only card is taken off, and out of it once the card is put back', async () => {
      const itemId = await anItem('Storm scene');
      const cardId = await aCard(itemId);

      await ok('take_card_off', { cardId });
      expect(await inTheInbox(itemId)).toBe(true);
      expect(await inTheStoresInbox(itemId)).toBe(true);

      expect((await ok('put_cards_back', { cardIds: [cardId] })).applied).toBe(true);
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('takes an Item’s card off a whiteboard when it is removed from that Panel, which is how the Item form removes one', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(itemId);

      await ok('remove_item_from_panel', { itemId, panelId: BOARD });

      expect(await cardsOf(itemId)).toEqual([]);
      expect(await inTheInbox(itemId)).toBe(false);
    });

    it('takes off only the card it names, and nothing when no such card exists, so Undo never removes a card the move did not write', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId);

      expect((await ok('remove_item_from_panel', { itemId, panelId: BOARD, cardId: crypto.randomUUID() })).applied).toBeDefined();
      expect(await cardsOf(itemId)).toHaveLength(1);

      await ok('remove_item_from_panel', { itemId, panelId: BOARD, cardId });
      expect(await cardsOf(itemId)).toEqual([]);
    });

    it.each([
      { situation: 'the Panel first', order: ['panel', 'card'] },
      { situation: 'the card first', order: ['card', 'panel'] },
    ])('leaves an Item in the Inbox when one tab removes its Panel and another its only card, $situation', async ({ order }) => {
      const { itemId, panelId } = await aFiledItem('Acme');
      const cardId = await aCard(itemId);
      const removals = {
        panel: () => ok('remove_item_from_panel', { itemId, panelId }),
        card: () => ok('take_card_off', { cardId }),
      };

      for (const which of order as ('panel' | 'card')[]) await removals[which]();

      expect(await inTheInbox(itemId)).toBe(true);
      expect(await inTheStoresInbox(itemId)).toBe(true);
    });

    it('takes a dismissed Item’s cards off every board, and Undo of the dismiss brings them back', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(itemId);
      await aCard(itemId, await aWhiteboard('Plan', await aDashboard('Plot')));
      const before = (await snapshot()).whiteboards.cards;

      await ok('set_dismissed', { itemId, dismissed: true });
      expect((await snapshot()).whiteboards.cards).toEqual([]);

      await ok('set_dismissed', { itemId, dismissed: false });
      expect((await snapshot()).whiteboards.cards).toEqual(before);
    });

    it('brings back the cards of an Item dismissed twice, from two tabs, with one Undo', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(itemId);
      const before = (await snapshot()).whiteboards.cards;
      await ok('set_dismissed', { itemId, dismissed: true });
      await ok('set_dismissed', { itemId, dismissed: true });
      await ok('set_dismissed', { itemId, dismissed: false });
      expect((await snapshot()).whiteboards.cards).toEqual(before);
    });

    it('keeps a finished Item’s card', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const cardId = await aCard(itemId);
      await ok('set_done', { itemId, done: true });
      const read = await snapshot();
      expect(read.whiteboards.cards.map((card) => card.id)).toEqual([cardId]);
      expect(read.items.find((item) => item.id === itemId)?.completedAt).not.toBeNull();
    });
  });
});

describe('Whiteboard', () => {
  describe('dragging a card on the board moves it between boxes and open space and files nothing', () => {
    it.each([
      { situation: 'into a box', into: 'box' as const, boxIs: 'that box' },
      { situation: 'onto open space', into: 'space' as const, boxIs: 'none' },
      { situation: 'into a box inside a box', into: 'inner' as const, boxIs: 'the inner box' },
    ])('puts a card dropped $situation in $boxIs, and leaves every filing as it was', async ({ into }) => {
      const { itemId } = await aFiledItem('Storm scene');
      const outer = await aBox('Act one');
      const inner = await aBox('People', outer);
      const cardId = await aCard(itemId, BOARD, outer);
      const filedBefore = (await snapshot()).filings;

      const boxId = into === 'box' ? outer : into === 'inner' ? inner : null;
      await ok('move_card', { cardId, boxId, x: 30, y: 60 });

      expect(await cardsOf(itemId)).toEqual([{ id: cardId, panelId: BOARD, itemId, boxId, x: 30, y: 60 }]);
      expect((await snapshot()).filings).toEqual(filedBefore);
    });
  });

  describe('taking a card off removes only the card', () => {
    it('leaves its filings, its parents and its children as they were', async () => {
      const { itemId: parentId } = await aFiledItem('Chapter 3');
      const { itemId, panelId } = await aFiledItem('Storm scene');
      const childId = await anItem('Waves');
      await ok('add_children', { parentId, childIds: [itemId] });
      await ok('add_children', { parentId: itemId, childIds: [childId] });
      const cardId = await aCard(itemId);
      const before = await snapshot();

      await ok('take_card_off', { cardId });

      const after = await snapshot();
      expect(after.whiteboards.cards).toEqual([]);
      expect(after.filings).toEqual(before.filings);
      expect(after.children).toEqual(before.children);
      expect(after.filings.some((filing) => filing.panelId === panelId && filing.itemId === itemId)).toBe(true);
      expect(after.items.map((item) => item.id).sort()).toEqual(before.items.map((item) => item.id).sort());
    });
  });

  describe('putting an Item inside a card makes it a parent holding the Item, and never a Panel or a box', () => {
    it('adds the Item to the one on the card, creating no Panel and no box', async () => {
      const target = await aFiledItem('Chapter 3');
      const { itemId } = await aFiledItem('Storm scene');
      await aCard(target.itemId);
      const [panels, boxes] = [(await snapshot()).panels.length, (await snapshot()).whiteboards.boxes.length];

      await ok('add_children', { parentId: target.itemId, childIds: [itemId] });

      const read = await snapshot();
      expect(read.children?.filter((row) => row.parentId === target.itemId).map((row) => row.childId)).toEqual([itemId]);
      expect(read.items.some((item) => item.id === target.itemId)).toBe(true);
      expect([read.panels.length, read.whiteboards.boxes.length]).toEqual([panels, boxes]);
    });
  });

  describe('Combine on the board draws the new parent at the first card’s spot, in its box', () => {
    async function combine(childIds: string[], panelId: string | null, cardId = nextId(), leaves: { itemId: string; panelId: string }[] = []) {
      const parentId = nextId();
      await ok('combine_under_new_parent', {
        parentId,
        title: 'Combined: crossing',
        description: null,
        childIds,
        panelId,
        dashboardId: null,
        onBoard: { panelId: BOARD, cardId },
        ...(leaves.length > 0 ? { leaves } : {}),
      });
      return { parentId, cardId };
    }

    it('moves the Items off the Panel they leave, in the same change, and the parent’s card still goes at the first card’s spot', async () => {
      const first = await aFiledItem('Storm scene');
      const second = await aFiledItem('Ferry scene', first.panelId);
      await aCard(first.itemId);
      await aCard(second.itemId);

      const { parentId, cardId } = await combine([first.itemId, second.itemId], first.panelId, nextId(), [
        { itemId: first.itemId, panelId: first.panelId },
        { itemId: second.itemId, panelId: first.panelId },
      ]);

      const read = await snapshot();
      expect(read.filings.filter((filing) => filing.panelId === first.panelId).map((filing) => filing.itemId)).toEqual([parentId]);
      expect(read.whiteboards.cards).toEqual([{ id: cardId, panelId: BOARD, itemId: parentId, boxId: null, x: 10, y: 20 }]);
    });

    it('puts the parent’s card in the first card’s box, at its spot, and takes the cards of what it holds off', async () => {
      const first = await aFiledItem('Storm scene');
      const second = await aFiledItem('Ferry scene');
      const boxId = await aBox('Act one');
      await aCard(first.itemId, BOARD, boxId);
      await aCard(second.itemId);

      const { parentId, cardId } = await combine([first.itemId, second.itemId], first.panelId);

      expect((await snapshot()).whiteboards.cards).toEqual([{ id: cardId, panelId: BOARD, itemId: parentId, boxId, x: 10, y: 20 }]);
    });

    it('puts it on open space where the first card is on open space', async () => {
      const first = await aFiledItem('Storm scene');
      const second = await aFiledItem('Ferry scene');
      await ok('move_card', { cardId: await aCard(first.itemId), boxId: null, x: 300, y: 80 });

      const { parentId, cardId } = await combine([first.itemId, second.itemId], first.panelId);

      expect((await snapshot()).whiteboards.cards).toEqual([{ id: cardId, panelId: BOARD, itemId: parentId, boxId: null, x: 300, y: 80 }]);
    });

    it('makes the parent a child of the Item the first one is inside, and draws it too', async () => {
      const holder = await aFiledItem('Chapter 3');
      const first = await anItem('Storm scene');
      const second = await anItem('Ferry scene');
      await ok('add_children', { parentId: holder.itemId, childIds: [first, second] });
      await aCard(first);

      const { parentId, cardId } = await combine([first, second], null);

      const read = await snapshot();
      expect(read.children?.some((row) => row.parentId === holder.itemId && row.childId === parentId)).toBe(true);
      expect(read.whiteboards.cards).toEqual([expect.objectContaining({ id: cardId, itemId: parentId })]);
    });

    it('places nothing where the first Item has no card on this board, and leaves the cards it has', async () => {
      const first = await aFiledItem('Storm scene');
      const second = await aFiledItem('Ferry scene');
      const secondCard = await aCard(second.itemId);

      await combine([first.itemId, second.itemId], first.panelId);

      expect((await snapshot()).whiteboards.cards.map((card) => card.id)).toEqual([secondCard]);
    });

    it('places the card of a parent that lands in the Inbox, which files it, and takes the cards of what it holds off', async () => {
      const first = await aFiledItem('Storm scene');
      const second = await aFiledItem('Ferry scene');
      const firstCard = await aCard(first.itemId);

      const { parentId, cardId } = await combine([first.itemId, second.itemId], null);

      expect(await inTheInbox(parentId)).toBe(false);
      expect((await snapshot()).whiteboards.cards).toEqual([expect.objectContaining({ id: cardId, itemId: parentId })]);
      expect(firstCard).not.toBe(cardId);
    });
  });
});

describe('Whiteboard', () => {
  describe('one Workspace never names another’s boards', () => {
    it('refuses a card placed on a whiteboard Panel of another Workspace', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const res = await asUser(`${ORIGIN}/v1/commands/place_card`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: nextId(), issuedAt: later(), workspaceId: 'ws-2', cardId: nextId(), panelId: BOARD, itemId, boxId: null, x: 0, y: 0 }),
      });
      expect(res.status).toBe(404);
      expect(await cardsOn()).toEqual([]);
    });
  });

  describe('the same change sent twice is applied once', () => {
    it('places one card for a card placed twice, though its box has gone since', async () => {
      const { itemId } = await aFiledItem('Storm scene');
      const boxId = await aBox('People');
      const placing = { cardId: nextId(), panelId: BOARD, itemId, boxId, x: 0, y: 0 };
      await ok('place_card', placing);
      await ok('delete_box', { boxId });
      expect((await ok('place_card', placing)).applied).toBe(false);
      expect(await rowsIn('board_cards')).toBe(1);
    });


    describe('a change sent again after its whiteboard Panel’s Dashboard was deleted applies nothing, and is not refused', () => {
      const resends = [
        {
          situation: 'a card placed',
          first: async (panelId: string) => {
            const { itemId } = await aFiledItem('Storm scene');
            return ['place_card', { cardId: nextId(), panelId, itemId, boxId: null, x: 0, y: 0 }] as const;
          },
        },
        {
          situation: 'a box drawn',
          first: async (panelId: string) =>
            ['draw_box', { boxId: nextId(), panelId, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 1, h: 1 }] as const,
        },
        {
          situation: 'a card taken off',
          first: async (panelId: string) => {
            const { itemId } = await aFiledItem('Storm scene');
            return ['take_card_off', { cardId: await aCard(itemId, panelId) }] as const;
          },
        },
        {
          situation: 'a box deleted',
          first: async (panelId: string) => ['delete_box', { boxId: await aBox('People', null, panelId) }] as const,
        },
        {
          situation: 'a deleted box brought back',
          first: async (panelId: string) => {
            const boxId = await aBox('People', null, panelId);
            await ok('delete_box', { boxId });
            return ['restore_box', { boxId }] as const;
          },
        },
      ];

      it.each(resends)('$situation', async ({ first }) => {
        const dashboardId = await aDashboard('Drafts');
        const [command, body] = await first(await aWhiteboard('Plan', dashboardId));
        await ok(command, body);
        await ok('delete_dashboard', { dashboardId });
        const rows = [await rowsIn('board_cards'), await rowsIn('board_boxes')];

        expect((await ok(command, body)).applied).toBe(false);
        expect([await rowsIn('board_cards'), await rowsIn('board_boxes')]).toEqual(rows);
      });

      it.each(resends.slice(0, 2))('$situation first sent to a deleted Dashboard is refused as not found', async ({ first }) => {
        const dashboardId = await aDashboard('Drafts');
        const [command, body] = await first(await aWhiteboard('Plan', dashboardId));
        await ok('delete_dashboard', { dashboardId });

        expect((await send(command, body)).status).toBe(404);
        expect([await rowsIn('board_cards'), await rowsIn('board_boxes')]).toEqual([0, 0]);
      });
    });

    it.each([
      {
        situation: 'a card placed',
        made: async () => {
          const { itemId } = await aFiledItem('Storm scene');
          const placing = { cardId: nextId(), panelId: BOARD, itemId, boxId: null, x: 0, y: 0 };
          await ok('place_card', placing);
          return ['place_card', placing] as const;
        },
      },
      {
        situation: 'a box drawn',
        made: async () => {
          const drawing = { boxId: nextId(), panelId: BOARD, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 1, h: 1 };
          await ok('draw_box', drawing);
          return ['draw_box', drawing] as const;
        },
      },
    ])('refuses $situation sent again from another Workspace, naming that Workspace’s own board, as not found', async ({ made }) => {
      await alsoWorkspaces();
      const [command, body] = await made();
      // Atlas's own live Dashboard, and an Item of Atlas's that may be placed on it.
      const atlas = { workspaceId: 'ws-atlas' };
      const dashboardId = nextId();
      const panelId = nextId();
      await ok('add_dashboard', { ...atlas, dashboardId, panelId, name: 'Atlas board' });
      const itemId = nextId();
      await ok('capture_item', { ...atlas, itemId, message: 'Atlas scene' });
      await ok('move_item_to_panel', { ...atlas, itemId, panelId, order: [itemId] });
      const atlasBoard = nextId();
      await ok('add_panel', { ...atlas, dashboardId, panelId: atlasBoard, name: 'Plan', kind: 'whiteboard' });
      const before = [await rowsIn('board_cards'), await rowsIn('board_boxes')];

      expect((await send(command, { ...body, ...atlas, panelId: atlasBoard, ...('itemId' in body ? { itemId } : {}) })).status).toBe(404);
      expect([await rowsIn('board_cards'), await rowsIn('board_boxes')]).toEqual(before);
    });

    it('draws one box for a box drawn twice', async () => {
      const boxId = await aBox('People');
      expect((await ok('draw_box', { boxId, panelId: BOARD, parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 1, h: 1 })).applied).toBe(false);
      expect(await rowsIn('board_boxes')).toBe(1);
    });
  });
});

/** Filing onto a whiteboard: the move-or-add commands a drop sends, as for any Panel ("Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or Add", issue 2282). */
describe('Whiteboard', () => {
  /** A filing command naming a whiteboard, with the card it becomes. */
  const onto = (itemId: string, extra: Record<string, unknown> = {}, card: Record<string, unknown> | null = {}) => ({
    itemId,
    panelId: BOARD,
    order: [itemId],
    ...(card ? { card: { cardId: nextId(), boxId: null, x: 120, y: 80, ...card } } : {}),
    ...extra,
  });
  const panelRowsOn = (panelId: string) => inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM panel_items WHERE panel_id = ?', panelId).one().n);

  describe('a drop on a whiteboard files its Item as on any Panel: a card in place of a Panel row', () => {
    it('moves an Item from a Panel onto the board at the point it was let go, and Undo puts both back', async () => {
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      const filedBefore = (await snapshot()).filings;
      const card = { cardId: nextId(), boxId: null, x: 120.5, y: -40 };

      expect((await ok('move_item_to_panel', onto(itemId, { fromPanelIds: [panelId] }, card))).applied).toBe(true);

      expect(await cardsOn()).toEqual([{ id: card.cardId, panelId: BOARD, itemId, boxId: null, x: 120.5, y: -40 }]);
      expect((await snapshot()).filings.filter((filing) => filing.itemId === itemId)).toEqual([]);
      expect(await panelRowsOn(BOARD)).toBe(0);
      expect(await inTheInbox(itemId)).toBe(false);

      // The Undo a tab sends: back on the Panel it left, then the card off.
      await ok('move_item_to_panel', { itemId, panelId, order: [itemId] });
      await ok('remove_item_from_panel', { itemId, panelId: BOARD });
      expect(await cardsOn()).toEqual([]);
      expect((await snapshot()).filings).toEqual(filedBefore);
    });

    it('adds an Item to the board and leaves it on the Panel it is on', async () => {
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      expect((await ok('add_item_to_panel', onto(itemId))).applied).toBe(true);
      expect((await cardsOf(itemId)).length).toBe(1);
      expect((await snapshot()).filings.some((filing) => filing.itemId === itemId && filing.panelId === panelId)).toBe(true);
      expect(await panelRowsOn(BOARD)).toBe(0);
    });

    it('moves an Item out of the parent it was dragged from, leaving its other places as they were', async () => {
      const { itemId: parentId, panelId } = await aFiledItem('Chapter 3');
      const childId = await anItem('Storm scene');
      await ok('add_children', { parentId, childIds: [childId] });
      await ok('move_item_to_panel', onto(childId, { fromPanelIds: [panelId], fromParentIds: [parentId] }));
      expect((await cardsOf(childId)).length).toBe(1);
      expect(((await snapshot()).children ?? []).filter((row) => row.childId === childId)).toEqual([]);
      expect(await inTheInbox(childId)).toBe(false);
    });

    it('files an Item from the Inbox, which takes it out of the Inbox', async () => {
      const itemId = await anItem('Storm scene');
      await ok('move_item_to_panel', onto(itemId));
      expect(await inTheInbox(itemId)).toBe(false);
      expect(await inTheStoresInbox(itemId)).toBe(false);
    });

    it('puts the card in the box it was let go on', async () => {
      const itemId = await anItem('Storm scene');
      const boxId = await aBox('People');
      await ok('add_item_to_panel', onto(itemId, {}, { boxId }));
      expect((await cardsOn()).map((card) => card.boxId)).toEqual([boxId]);
    });

    it('writes nothing for an Item already on the board, which keeps its card where it was', async () => {
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      const first = await aCard(itemId);
      const filedBefore = (await snapshot()).filings;

      for (const [name, extra] of [['move_item_to_panel', { fromPanelIds: [panelId] }], ['add_item_to_panel', {}]] as const) {
        expect((await ok(name, onto(itemId, extra, { x: 900, y: 900 }))).applied).toBe(false);
      }

      expect(await cardsOn()).toEqual([{ id: first, panelId: BOARD, itemId, boxId: null, x: 10, y: 20 }]);
      expect((await snapshot()).filings).toEqual(filedBefore);
    });

    it('writes the same card for a tab of the previous release placing one as for an add', async () => {
      const itemId = await anItem('Storm scene');
      const other = await anItem('Ferry');
      const card = { cardId: nextId(), boxId: null, x: 70, y: 30 };
      await ok('add_item_to_panel', onto(itemId, {}, card));
      const { cardId } = await place(other, BOARD, null, { x: 70, y: 30 });

      const [added, placed] = [(await cardsOf(itemId))[0]!, (await cardsOf(other))[0]!];
      expect({ ...placed, id: '', itemId: '' }).toEqual({ ...added, id: '', itemId: '' });
      expect(placed.id).toBe(cardId);
      expect(await inTheInbox(other)).toBe(false);
    });

    it('settles the Workspace of an Item that belonged to none, as filing it on a Panel does', async () => {
      const itemId = nextId();
      await ok('capture_item', { itemId, message: 'Loose thought', workspaceDecided: false });
      const decided = () => inTheStore((sql) => sql.exec<{ decided: number }>('SELECT workspace_decided AS decided FROM items WHERE id = ?', itemId).one().decided);
      expect(await decided()).toBe(0);
      await ok('add_item_to_panel', onto(itemId));
      expect(await decided()).toBe(1);
    });
  });

  describe('a card dragged off a whiteboard onto a Panel and moved takes the card off it', () => {
    it('takes the board’s card off for a move naming it, and keeps it for an add', async () => {
      const itemId = await anItem('Storm scene');
      const cardId = await aCard(itemId);
      const companies = await aPanel('Companies');

      await ok('add_item_to_panel', { itemId, panelId: companies, order: [itemId] });
      expect((await cardsOf(itemId)).map((card) => card.id)).toEqual([cardId]);

      const second = await aPanel('Ideas');
      await ok('move_item_to_panel', { itemId, panelId: second, order: [itemId], fromPanelIds: [BOARD] });
      expect(await cardsOf(itemId)).toEqual([]);
      expect((await snapshot()).filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId).sort()).toEqual([companies, second].sort());
      // Back, as Undo puts it: the card put back.
      await ok('put_cards_back', { cardIds: [cardId] });
      expect((await cardsOf(itemId)).length).toBe(1);
    });

    it('files an Item that lived by its card alone on the Panel it is moved to, never through the Inbox', async () => {
      const itemId = await anItem('Storm scene');
      await aCard(itemId);
      const companies = await aPanel('Companies');
      await ok('move_item_to_panel', { itemId, panelId: companies, order: [itemId], fromPanelIds: [BOARD] });
      expect(await inTheInbox(itemId)).toBe(false);
      expect(await cardsOf(itemId)).toEqual([]);
    });
  });

  describe('the same filing sent twice writes one card and leaves its source once', () => {
    it('writes one card for the same move sent again with a new command id', async () => {
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      const body = onto(itemId, { fromPanelIds: [panelId] });

      expect((await ok('move_item_to_panel', body)).applied).toBe(true);
      expect((await ok('move_item_to_panel', body)).applied).toBe(false);

      expect(await rowsIn('board_cards')).toBe(1);
      expect((await snapshot()).filings.filter((filing) => filing.itemId === itemId)).toEqual([]);
    });
  });

  describe('a filing onto a whiteboard that cannot be written is refused with its reason and writes nothing', () => {
    it.each([
      { situation: 'a point outside the board', card: { x: 5_000_000 }, status: 400 },
    ])('refuses $situation', async ({ card, status }) => {
      const itemId = await anItem('Storm scene');
      const res = await send('add_item_to_panel', onto(itemId, {}, card));
      expect(res.status).toBe(status);
      expect(await rowsIn('board_cards')).toBe(0);
      expect(await inTheInbox(itemId)).toBe(true);
    });

    it('refuses a box of another whiteboard, whichever way it is filed', async () => {
      const other = await aWhiteboard('Ideas');
      const elsewhere = await aBox('Other', null, other);
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      const res = await send('move_item_to_panel', onto(itemId, { fromPanelIds: [panelId] }, { boxId: elsewhere }));
      expect(res.status).toBe(404);
      expect(await rowsIn('board_cards')).toBe(0);
      expect((await snapshot()).filings.some((filing) => filing.itemId === itemId && filing.panelId === panelId)).toBe(true);
    });
  });
});

/** Filing onto a whiteboard with no point: the store places the card ("Whiteboard Panels: File…, Capture and connected apps can't file onto a whiteboard", issue 2283). */
describe('Whiteboard', () => {
  /** A filing onto the board that names no card: File…, a selection's move, a connected app. */
  const filedOn = (itemId: string, extra: Record<string, unknown> = {}) => ({ itemId, panelId: BOARD, order: [itemId], ...extra });
  /** Where the cards of the board are, by Item. */
  const placed = async () => Object.fromEntries((await cardsOn()).map((card) => [card.itemId, { x: card.x, y: card.y }]));
  const onto = (itemId: string, extra: Record<string, unknown> = {}, at: Record<string, unknown> = {}) => ({ ...filedOn(itemId, extra), card: { cardId: nextId(), boxId: null, x: 120, y: 80, ...at } });
  const panelRowsOn = (panelId: string) => inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM panel_items WHERE panel_id = ?', panelId).one().n);
  const COLUMN = { x: 0, y: 0 };
  const STEP = CARD_HEIGHT + PLACED_GAP_Y;

  describe('a card filed with no point is placed by the rule the device draws it with, from the board as stored', () => {
    it('puts the first at the origin of an empty board and the next under it, whichever way each was filed', async () => {
      const [one, two, three] = [await anItem('Storm scene'), await anItem('Ferry'), await anItem('Harbour')];
      await ok('move_item_to_panel', filedOn(one));
      await ok('add_item_to_panel', filedOn(two));
      await ok('move_item_to_panel', filedOn(three));
      expect(await placed()).toEqual({ [one]: COLUMN, [two]: { x: 0, y: STEP }, [three]: { x: 0, y: 2 * STEP } });
    });

    it('puts the card right of what the board holds, level with its topmost content', async () => {
      const [on, filed] = [await anItem('On the board'), await anItem('Filed')];
      await aCard(on, BOARD, null);
      await aBox('People');
      await ok('add_item_to_panel', filedOn(filed));
      // The box is 400 wide at the origin, the card at (10, 20) is inside it.
      expect((await placed())[filed]).toEqual({ x: 400 + PLACED_GAP_X, y: 0 });
    });

    it('files an Item from the Inbox, out of the Inbox, and an Item moved from a Panel leaves it', async () => {
      const inbox = await anItem('Storm scene');
      const { itemId, panelId } = await aFiledItem('Acme', await aPanel('Companies'));
      await ok('move_item_to_panel', filedOn(inbox));
      await ok('move_item_to_panel', filedOn(itemId, { fromPanelIds: [panelId] }));
      expect(await inTheInbox(inbox)).toBe(false);
      expect(await inTheStoresInbox(inbox)).toBe(false);
      expect((await snapshot()).filings.filter((filing) => filing.itemId === itemId)).toEqual([]);
      expect(Object.keys(await placed()).sort()).toEqual([inbox, itemId].sort());
    });

    it('names the card from its command, so the same filing sent again writes no second', async () => {
      const itemId = await anItem('Storm scene');
      const body = { commandId: nextId(), ...filedOn(itemId) };
      expect((await ok('add_item_to_panel', body)).applied).toBe(true);
      expect((await ok('add_item_to_panel', body)).applied).toBe(false);
      expect(await rowsIn('board_cards')).toBe(1);
    });

    it('lands a card a tab drew a point for where that tab said, and the next one under the last placed by the rule', async () => {
      const [dropped, filed, next] = [await anItem('Dropped'), await anItem('Filed'), await anItem('Next')];
      await ok('add_item_to_panel', onto(dropped, {}, { x: 300, y: 100 }));
      await ok('add_item_to_panel', filedOn(filed));
      await ok('add_item_to_panel', filedOn(next));
      const at = await placed();
      expect(at[dropped]).toEqual({ x: 300, y: 100 });
      expect(at[filed]).toEqual({ x: 300 + CARD_WIDTH + PLACED_GAP_X, y: 100 });
      expect(at[next]).toEqual({ x: at[filed]!.x, y: 100 + STEP });
    });

    it('leaves a card where it was when it is already on the board, and writes none', async () => {
      const itemId = await anItem('Storm scene');
      await aCard(itemId);
      expect((await ok('add_item_to_panel', filedOn(itemId))).applied).toBe(false);
      expect(await rowsIn('board_cards')).toBe(1);
    });
  });

  describe('capturing a note onto a whiteboard files it there by a card', () => {
    it('places the card, and the note is not in the Inbox', async () => {
      const itemId = nextId();
      await ok('capture_item', { itemId, message: 'Storm scene', panelIds: [BOARD] });
      expect(await placed()).toEqual({ [itemId]: COLUMN });
      expect(await inTheInbox(itemId)).toBe(false);
      expect(await inTheStoresInbox(itemId)).toBe(false);
      expect(await panelRowsOn(BOARD)).toBe(0);
    });

    it('stacks a second capture under the first, and files on the Panels beside the board as it does without one', async () => {
      const companies = await aPanel('Companies');
      const [first, second] = [nextId(), nextId()];
      await ok('capture_item', { itemId: first, message: 'Storm scene', panelIds: [BOARD, companies] });
      await ok('capture_item', { itemId: second, message: 'Ferry', panelIds: [BOARD] });
      expect(await placed()).toEqual({ [first]: COLUMN, [second]: { x: 0, y: STEP } });
      expect((await snapshot()).filings.filter((filing) => filing.itemId === first).map((filing) => filing.panelId)).toEqual([companies]);
      const choices = await inTheStore((sql) => sql.exec<{ chosen_panel_id: string }>('SELECT chosen_panel_id FROM filing_decisions WHERE item_id = ?', first).toArray());
      expect(choices).toEqual([{ chosen_panel_id: companies }]);
    });

    it('places the card for the board\'s card size, right of a Wide card by its wide edge ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', async () => {
      const dropped = await anItem('Dropped');
      await ok('add_item_to_panel', onto(dropped, {}, { x: 300, y: 100 }));
      await ok('set_panel_settings', { panelId: BOARD, cardSize: 'wide' });
      const itemId = nextId();
      await ok('capture_item', { itemId, message: 'Storm scene', panelIds: [BOARD] });
      expect((await placed())[itemId]).toEqual({ x: 300 + CARD_WIDTHS.wide + PLACED_GAP_X, y: 100 });
    });

    it('writes one card for the capture sent twice', async () => {
      const body = { commandId: nextId(), itemId: nextId(), message: 'Storm scene', panelIds: [BOARD] };
      await ok('capture_item', body);
      await ok('capture_item', body);
      expect(await rowsIn('board_cards')).toBe(1);
    });

    it('ignores a whiteboard that is not there, as it does a Panel, and leaves the note in the Inbox', async () => {
      const itemId = nextId();
      await ok('capture_item', { itemId, message: 'Storm scene', panelIds: [nextId()] });
      expect(await rowsIn('board_cards')).toBe(0);
      expect(await inTheInbox(itemId)).toBe(true);
    });
  });
});

describe('Whiteboard', () => {
  describe('Split, Merge and Combine put their new Items on the whiteboards the originals had a card on (issue 2284)', () => {
    const TWO_PARAGRAPHS = 'Pay the rent before Friday.\n\nBook the ferry to Texel.';
    const PARTS = (rent: string, ferry: string) => [
      { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
      { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
    ];

    /** A note that lives on *Plan* alone: a card files it, so it is in no Panel and not in the Inbox. */
    async function aNoteOnTheBoardAlone(message: string, panelId = BOARD): Promise<string> {
      const itemId = nextId();
      await ok('capture_item', { itemId, message });
      await aCard(itemId, panelId);
      expect(await inTheInbox(itemId)).toBe(false);
      return itemId;
    }

    const cardPanels = async (itemId: string) => (await cardsOf(itemId)).map((card) => card.panelId).sort();

    it.each([
      { situation: 'beside', placement: 'beside' as const, onThePlan: true },
      { situation: 'inside', placement: 'inside' as const, onThePlan: false },
    ])('files the pieces of a Split placed $situation on the original’s whiteboard only where they sit beside it', async ({ placement, onThePlan }) => {
      const original = await aNoteOnTheBoardAlone(TWO_PARAGRAPHS);
      const [rent, ferry] = [nextId(), nextId()];

      await ok('split_item', { itemId: original, was: TWO_PARAGRAPHS, children: PARTS(rent, ferry), originalBlockIds: [], placement });

      const [first, second] = [await cardsOf(rent), await cardsOf(ferry)];
      if (!onThePlan) {
        expect([first, second]).toEqual([[], []]);
        expect(await cardsOf(original)).toHaveLength(1);
        return;
      }
      // Each under the last, right of the original's card, and filed: neither is in the Inbox.
      expect(first).toEqual([expect.objectContaining({ panelId: BOARD, boxId: null, x: 10 + CARD_WIDTH + PLACED_GAP_X, y: 20 })]);
      expect(second).toEqual([expect.objectContaining({ panelId: BOARD, boxId: null, x: first[0]!.x, y: first[0]!.y + CARD_HEIGHT + PLACED_GAP_Y })]);
      expect(await inTheInbox(rent)).toBe(false);
      expect(await inTheInbox(ferry)).toBe(false);
      expect(await inTheStoresInbox(rent)).toBe(false);
      expect(await cardsOf(original)).toHaveLength(1);
    });

    it('takes the pieces’ cards off with the rest when the Split is undone', async () => {
      const original = await aNoteOnTheBoardAlone(TWO_PARAGRAPHS);
      const [rent, ferry] = [nextId(), nextId()];
      await ok('split_item', { itemId: original, was: TWO_PARAGRAPHS, children: PARTS(rent, ferry), originalBlockIds: [], placement: 'beside' });

      await ok('unsplit_item', {
        itemId: original,
        description: TWO_PARAGRAPHS,
        kept: '',
        children: [
          { itemId: rent, additionIds: [], attachmentIds: [] },
          { itemId: ferry, additionIds: [], attachmentIds: [] },
        ],
      });

      expect((await snapshot()).whiteboards.cards.map((card) => card.itemId)).toEqual([original]);
    });

    it('puts a Merge’s new Item on each whiteboard an original is on, once where both are on the same one, and Undo takes them off', async () => {
      const other = await aWhiteboard('Sketch');
      const [first, second, third] = [await aNoteOnTheBoardAlone('Storm scene'), await aNoteOnTheBoardAlone('Ferry scene', other), await aNoteOnTheBoardAlone('Quay scene', other)];
      const merged = nextId();

      await ok('merge_items', { itemId: merged, originalIds: [first, second, third], title: 'The crossing', description: 'All three' });

      expect(await cardPanels(merged)).toEqual([BOARD, other].sort());
      expect(await inTheInbox(merged)).toBe(false);
      // The originals are dismissed with their cards, so the new Item is the only card on each board.
      expect((await snapshot()).whiteboards.cards.map((card) => card.itemId).sort()).toEqual([merged, merged]);

      await ok('unmerge_items', { itemId: merged, originalIds: [first, second, third] });

      expect((await snapshot()).whiteboards.cards.map((card) => card.itemId)).not.toContain(merged);
      expect(await cardPanels(first)).toEqual([BOARD]);
    });

    it('puts a Combine’s new parent on the whiteboard it is combined onto, and dismissing it takes the card off', async () => {
      const [first, second] = [await aFiledItem('Storm scene'), await aFiledItem('Ferry scene')];
      const parentId = nextId();

      await ok('combine_under_new_parent', {
        parentId,
        title: 'Combined: crossing',
        description: null,
        childIds: [first.itemId, second.itemId],
        panelId: BOARD,
        dashboardId: null,
      });

      expect(await cardPanels(parentId)).toEqual([BOARD]);
      expect(await inTheInbox(parentId)).toBe(false);

      await ok('set_dismissed', { itemId: parentId, dismissed: true });

      expect(await cardsOf(parentId)).toEqual([]);
    });
  });
});
