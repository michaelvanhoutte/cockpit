import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { fixedLineKindId, type BoardLinkEnds, type ItemLink, type Whiteboards } from '@cockpit/shared/board';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStoreAsItIs, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';
import { ORIGIN } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: a link's ends held to the dots it
 * was drawn between, per board ("Whiteboard lines: a link ignores the dots it was
 * drawn between…", issue 2067). The sides are rows of `board_link_ends` in the
 * account's store, written by drawing, by a grip and after a drag, and read back
 * with the Workspace, so each holds only against a real one. Which side an end is
 * drawn on and what the tab sends are F1
 * (apps/web/tests/unit/whiteboard/heldLinkEnds.test.ts).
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
const LEADS_TO = fixedLineKindId(WORKSPACE_ID, 'leads_to');
const RELATED = fixedLineKindId(WORKSPACE_ID, 'related');

function post(command: string, body: Record<string, unknown>) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
const send = (command: string, body: Record<string, unknown>) => post(command, { commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID, ...body });

async function ok(command: string, body: Record<string, unknown>): Promise<{ applied: boolean }> {
  const res = await send(command, body);
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as { applied: boolean };
}

async function whiteboardsRead(): Promise<Whiteboards> {
  const res = await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return ((await res.json()) as WorkspaceSnapshot & { whiteboards: Whiteboards }).whiteboards;
}
const sidesRead = async (): Promise<BoardLinkEnds[]> => (await whiteboardsRead()).linkEnds ?? [];
const linkRead = async (linkId: string): Promise<ItemLink | undefined> => (await whiteboardsRead()).links.find((one) => one.id === linkId);
const rowsOf = (linkId: string) =>
  inTheStoreAsItIs((sql) => sql.exec<{ panel_id: string; from_side: string | null; to_side: string | null }>('SELECT panel_id, from_side, to_side FROM board_link_ends WHERE link_id = ? ORDER BY panel_id', linkId).toArray());

async function aFiledItem(message: string): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: `${message} panel`, kind: 'items' });
  const itemId = nextId();
  await ok('capture_item', { itemId, message });
  await ok('move_item_to_panel', { itemId, panelId, order: [itemId] });
  return itemId;
}

async function aWhiteboard(): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: `Plan ${panelId.slice(-4)}`, kind: 'whiteboard' });
  return panelId;
}

async function placed(board: string, itemId: string, x = 0, y = 0): Promise<string> {
  const cardId = nextId();
  await ok('place_card', { cardId, panelId: board, itemId, boxId: null, x, y });
  return cardId;
}

/** A whiteboard holding Ferry, Storm and Acme as cards, Storm holding the Item Lightning, and a second board holding Ferry and Storm. */
async function twoBoards() {
  const [board, second] = [await aWhiteboard(), await aWhiteboard()];
  const [ferry, storm, acme] = [await aFiledItem('Ferry scene'), await aFiledItem('Storm scene'), await aFiledItem('Acme')];
  const lightning = nextId();
  await ok('capture_item', { itemId: lightning, message: 'Lightning' });
  await ok('add_children', { parentId: storm, childIds: [lightning] });
  await placed(board, ferry);
  await placed(board, storm, 600);
  await placed(board, acme, 0, 400);
  await placed(second, ferry);
  await placed(second, storm, 0, 300);
  return { board, second, ferry, storm, acme, lightning };
}

const aLink = (from: string, to: string, more: Record<string, unknown> = {}) => ({ linkId: nextId(), fromItemId: from, toItemId: to, kindId: LEADS_TO, ...more });

describe('Whiteboard', () => {
  describe('a link’s chosen dots are kept per board, and every read gives them back', () => {
    it('reads back the sides it was drawn between on that board, and none on a second board holding both Items', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'bottom', toSide: 'left' });
      await ok('link_items', link);
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: 'bottom', to: 'left' }]);
      expect((await sidesRead()).filter((one) => one.panelId === b.second)).toEqual([]);
    });

    it('keeps one side where the other end was let go away from a dot', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: null });
      await ok('link_items', link);
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: 'right', to: null }]);
    });

    it('accepts a link from a tab of the release before, with no sides', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm);
      await ok('link_items', link);
      expect(await linkRead(link.linkId)).toEqual({ id: link.linkId, fromItemId: b.ferry, toItemId: b.storm, kindId: LEADS_TO, label: null });
      expect(await sidesRead()).toEqual([]);
    });

    it('holds the side of an end drawn to an Item inside an unfolded card', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.lightning, { panelId: b.board, fromSide: 'right', toSide: 'top' });
      await ok('link_items', link);
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: 'right', to: 'top' }]);
    });

    it('reads every held link of a board holding more than a hundred', async () => {
      const b = await twoBoards();
      // Each inside Storm's card, which the board holds, so no card is placed for each.
      const scenes = Array.from({ length: 102 }, () => nextId());
      for (const [n, scene] of scenes.entries()) await ok('capture_item', { itemId: scene, message: `Scene ${n}` });
      for (let at = 0; at < scenes.length; at += 50) await ok('add_children', { parentId: b.storm, childIds: scenes.slice(at, at + 50) });
      const links = [];
      for (const scene of scenes) {
        const link = aLink(b.ferry, scene, { panelId: b.board, fromSide: 'bottom', toSide: 'top' });
        await ok('link_items', link);
        links.push(link.linkId);
      }
      const read = await sidesRead();
      expect(read).toHaveLength(102);
      expect(new Set(read.map((one) => one.linkId))).toEqual(new Set(links));
    }, 90_000);

    it('refuses a link whose sides name a board not holding both Items, and makes nothing', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.acme, { panelId: b.second, fromSide: 'right', toSide: 'left' });
      expect((await send('link_items', link)).status).toBe(404);
      expect(await linkRead(link.linkId)).toBeUndefined();
    });
  });

  describe('a grip moves one end of a link in place, and its Undo puts it back', () => {
    it('changes only that board’s side for an end let go on another dot of the same Item', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.second, end: 'to', itemId: b.storm, side: 'top' });
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.storm, side: 'bottom' });
      expect(await rowsOf(link.linkId)).toEqual(
        [
          { panel_id: b.board, from_side: 'right', to_side: 'bottom' },
          { panel_id: b.second, from_side: null, to_side: 'top' },
        ].sort((x, y) => (x.panel_id < y.panel_id ? -1 : 1)),
      );
      expect((await linkRead(link.linkId))?.toItemId).toBe(b.storm);
    });

    it('joins another Item, keeping the link’s id, kind and label, and Undo brings back the old Item and side', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      await ok('set_link_label', { linkId: link.linkId, label: 'sails to' });
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.acme, side: 'top' });
      expect(await linkRead(link.linkId)).toEqual({ id: link.linkId, fromItemId: b.ferry, toItemId: b.acme, kindId: LEADS_TO, label: 'sails to' });
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: 'right', to: 'top' }]);

      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.storm, side: 'left' });
      expect(await linkRead(link.linkId)).toMatchObject({ toItemId: b.storm, label: 'sails to' });
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: 'right', to: 'left' }]);
    });

    it('leaves every other board’s sides when an end joins another Item, so its Undo puts the link back on them', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.second, end: 'to', itemId: b.storm, side: 'top' });
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.acme, side: 'top' });
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.storm, side: 'left' });
      expect(await rowsOf(link.linkId)).toEqual(
        [
          { panel_id: b.board, from_side: 'right', to_side: 'left' },
          { panel_id: b.second, from_side: null, to_side: 'top' },
        ].sort((x, y) => (x.panel_id < y.panel_id ? -1 : 1)),
      );
    });

    it('lets an Undo put back an end that had no side, keeping no side', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm);
      await ok('link_items', link);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'from', itemId: b.ferry, side: 'bottom' });
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'from', itemId: b.ferry, side: null });
      expect(await sidesRead()).toEqual([{ panelId: b.board, linkId: link.linkId, from: null, to: null }]);
    });

    it.each([
      { situation: 'onto the Item at the other end', target: (b: Boards) => b.ferry, status: 409, says: 'A link can’t join an Item to itself.' },
      { situation: 'onto an Item already linked to the other end by that kind', target: (b: Boards) => b.acme, status: 409, says: 'These two are already linked that way.' },
    ])('refuses an end moved $situation, and nothing changes', async ({ target, status, says }) => {
      const b = await twoBoards();
      await ok('link_items', aLink(b.ferry, b.acme));
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      const res = await send('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: target(b), side: 'top' });
      expect(res.status).toBe(status);
      expect(await res.text()).toContain(says);
      expect((await linkRead(link.linkId))?.toItemId).toBe(b.storm);
      expect(await rowsOf(link.linkId)).toEqual([{ panel_id: b.board, from_side: 'right', to_side: 'left' }]);
    });

    it('moves an end onto an Item linked to the other end by another kind', async () => {
      const b = await twoBoards();
      await ok('link_items', aLink(b.ferry, b.acme, { kindId: RELATED }));
      const link = aLink(b.ferry, b.storm);
      await ok('link_items', link);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.acme, side: 'top' });
      expect((await linkRead(link.linkId))?.toItemId).toBe(b.acme);
    });
  });

  describe('a move of a link end that is not allowed is refused', () => {
    it.each([
      {
        situation: 'onto a dismissed Item',
        arrange: async (b: Boards) => {
          await ok('set_dismissed', { itemId: b.acme, dismissed: true });
          return { itemId: b.acme, panelId: b.board };
        },
        status: 404,
        says: null,
      },
      {
        situation: 'onto an Item of another Workspace',
        arrange: async (b: Boards) => {
          const workspaceId = nextId();
          await ok('create_workspace', { workspaceId, panelId: nextId(), name: 'Home' });
          const theirs = nextId();
          await ok('capture_item', { workspaceId, itemId: theirs, message: 'Elsewhere' });
          return { itemId: theirs, panelId: b.board };
        },
        status: 404,
        says: null,
      },
      { situation: 'naming a board that does not hold both Items', arrange: async (b: Boards) => ({ itemId: b.acme, panelId: b.second }), status: 404, says: null },
    ])('$situation', async ({ arrange, status }) => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      const res = await send('move_link_end', { linkId: link.linkId, end: 'to', side: 'top', ...(await arrange(b)) });
      expect(res.status).toBe(status);
      expect((await linkRead(link.linkId))?.toItemId).toBe(b.storm);
      expect(await rowsOf(link.linkId)).toEqual([{ panel_id: b.board, from_side: 'right', to_side: 'left' }]);
    });

    it('on a removed link, saying so', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm);
      await ok('link_items', link);
      await ok('unlink_items', { linkId: link.linkId });
      const res = await send('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.acme, side: 'top' });
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('This link was removed.');
    });
  });

  describe('after a drag, the links held to what moved keep the facing side on that board only', () => {
    it('writes the named sides of that board, leaves the other board’s and a side never held, and skips a removed link', async () => {
      const b = await twoBoards();
      const both = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', both);
      await ok('move_link_end', { linkId: both.linkId, panelId: b.second, end: 'from', itemId: b.ferry, side: 'right' });
      const oneSide = aLink(b.ferry, b.acme, { panelId: b.board, fromSide: 'bottom', toSide: null });
      await ok('link_items', oneSide);
      const removed = aLink(b.storm, b.acme, { panelId: b.board, fromSide: 'left', toSide: 'right' });
      await ok('link_items', removed);
      await ok('unlink_items', { linkId: removed.linkId });

      const answer = await ok('hold_ends', {
        panelId: b.board,
        lines: [],
        links: [both, oneSide, removed].map((link) => ({ linkId: link.linkId, from: 'top', to: 'bottom' })),
      });

      expect(answer.applied).toBe(true);
      const sides = await sidesRead();
      expect(sides.filter((one) => one.panelId === b.board)).toEqual(
        expect.arrayContaining([
          { panelId: b.board, linkId: both.linkId, from: 'top', to: 'bottom' },
          { panelId: b.board, linkId: oneSide.linkId, from: 'top', to: null },
        ]),
      );
      expect(sides).toContainEqual({ panelId: b.second, linkId: both.linkId, from: 'right', to: null });
      expect(await rowsOf(removed.linkId)).toEqual([{ panel_id: b.board, from_side: 'left', to_side: 'right' }]);
    });

    it('refuses the whole change where a link is of another Workspace', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      const res = await send('hold_ends', { panelId: b.board, lines: [], links: [{ linkId: link.linkId, from: 'top' }, { linkId: nextId(), from: 'top' }] });
      expect(res.status).toBe(404);
      expect(await rowsOf(link.linkId)).toEqual([{ panel_id: b.board, from_side: 'right', to_side: 'left' }]);
    });
  });

  describe('removing a link keeps its sides, so Undo brings it back as it was', () => {
    it('reads the sides back on each board once Undo brings the link back', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'bottom', toSide: 'top' });
      await ok('link_items', link);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.second, end: 'to', itemId: b.storm, side: 'right' });
      await ok('unlink_items', { linkId: link.linkId });
      expect(await sidesRead()).toEqual([]);
      await ok('restore_link', { linkId: link.linkId });
      expect(await sidesRead()).toEqual(
        expect.arrayContaining([
          { panelId: b.board, linkId: link.linkId, from: 'bottom', to: 'top' },
          { panelId: b.second, linkId: link.linkId, from: null, to: 'right' },
        ]),
      );
    });

    it('leaves out the sides of a link touching a dismissed Item, with the link', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'bottom', toSide: 'top' });
      await ok('link_items', link);
      await ok('set_dismissed', { itemId: b.storm, dismissed: true });
      const read = await whiteboardsRead();
      expect(read.links.map((one) => one.id)).not.toContain(link.linkId);
      expect(read.linkEnds).toEqual([]);
    });
  });

  describe('the same change sent twice writes it once', () => {
    const envelope = () => ({ commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID });

    it('makes a link sent again with sides once, with one row of sides', async () => {
      const b = await twoBoards();
      const made = { ...envelope(), ...aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' }) };
      expect((await post('link_items', made)).status).toBe(200);
      expect((await post('link_items', made)).status).toBe(200);
      expect((await whiteboardsRead()).links.filter((one) => one.id === made.linkId)).toHaveLength(1);
      expect(await rowsOf(made.linkId)).toEqual([{ panel_id: b.board, from_side: 'right', to_side: 'left' }]);
    });

    it('moves an end sent again only the first time, so a later move stands', async () => {
      const b = await twoBoards();
      const link = aLink(b.ferry, b.storm, { panelId: b.board, fromSide: 'right', toSide: 'left' });
      await ok('link_items', link);
      const moved = { ...envelope(), linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.acme, side: 'top' };
      expect((await post('move_link_end', moved)).status).toBe(200);
      await ok('move_link_end', { linkId: link.linkId, panelId: b.board, end: 'to', itemId: b.storm, side: 'bottom' });
      expect((await post('move_link_end', moved)).status).toBe(200);
      expect((await linkRead(link.linkId))?.toItemId).toBe(b.storm);
      expect(await rowsOf(link.linkId)).toEqual([{ panel_id: b.board, from_side: 'right', to_side: 'bottom' }]);
    });
  });
});

type Boards = Awaited<ReturnType<typeof twoBoards>>;
