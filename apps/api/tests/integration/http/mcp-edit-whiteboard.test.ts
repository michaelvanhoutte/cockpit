import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { CARD_HEIGHT, CARD_WIDTHS, PLACED_GAP_X, PLACED_GAP_Y, itemsInTheInbox, filingsThatFile, type Filing, type Item, type Panel, type ServerEvent } from '@cockpit/shared';
import type { BoardBox, BoardCard, BoardLine, ItemLink } from '@cockpit/shared/board';
import {
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inStoreAsItIs,
  accountOf,
  seedRegister,
  startFromEmpty,
  storeNamed,
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

/**
 * Integration level, through the whole Worker: a connected app arranging a
 * whiteboard with `edit_whiteboard` ("Whiteboard Panels over MCP", issue 2299).
 * Every case enters the way an app does, through `/mcp`, because the whole list
 * applying or none of it is the account store's one transaction, each change files
 * Items by the whiteboard's own queries, and who may arrange which board is the
 * Worker's. How a change list is read, named and stacked is proved at L1
 * (tests/unit/mcp/edit-whiteboard.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
});

afterEach(() => {
  vi.useRealTimers();
});

const AT = '2026-11-30T10:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function send(command: string, body: Record<string, unknown>, userId: string = USER_ID, workspaceId: string = WORKSPACE_ID) {
  const answer = await asUser(
    `${ORIGIN}/v1/commands/${command}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId, ...body }),
    },
    userId,
  );
  expect(answer.status, `${command}: ${await answer.clone().text()}`).toBe(200);
  return answer;
}

async function aWhiteboard(name: string, dashboardId: string = DASHBOARD_ID, workspaceId: string = WORKSPACE_ID, userId: string = USER_ID): Promise<string> {
  const panelId = nextId();
  await send('add_panel', { dashboardId, panelId, name, kind: 'whiteboard' }, userId, workspaceId);
  return panelId;
}

async function anItem(message: string, extra: Record<string, unknown> = {}): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message, ...extra });
  return itemId;
}

async function aCard(panelId: string, itemId: string, at: { x: number; y: number; boxId?: string | null } = { x: 0, y: 0 }): Promise<string> {
  const cardId = nextId();
  await send('place_card', { cardId, panelId, itemId, boxId: at.boxId ?? null, x: at.x, y: at.y });
  return cardId;
}

async function aBox(panelId: string, label: string, parentBoxId: string | null = null): Promise<string> {
  const boxId = nextId();
  await send('draw_box', { boxId, panelId, parentBoxId, label, colour: null, x: 10, y: 20, w: 300, h: 200 });
  return boxId;
}

interface Held {
  items: Item[];
  filings: Filing[];
  panels: Panel[];
  whiteboards?: { boxes: BoardBox[]; cards: BoardCard[]; links: ItemLink[]; lines: BoardLine[] };
}

/** The Workspace as an open tab reads it. */
async function snapshot(workspaceId: string = WORKSPACE_ID): Promise<Held> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`)).json()) as Held;
}

const boxesOn = async (panelId: string) => ((await snapshot()).whiteboards?.boxes ?? []).filter((box) => box.panelId === panelId);
const linksRead = async () => (await snapshot()).whiteboards?.links ?? [];
const linesOn = async (panelId: string) => ((await snapshot()).whiteboards?.lines ?? []).filter((line) => line.panelId === panelId);
const cardsOn = async (panelId: string) => ((await snapshot()).whiteboards?.cards ?? []).filter((card) => card.panelId === panelId);

/** The Items in the Workspace's Inbox, as the Inbox draws them. */
async function inbox(): Promise<string[]> {
  const held = await snapshot();
  return itemsInTheInbox(held.items, filingsThatFile(held.filings, held.panels, held.whiteboards?.cards ?? [])).map((item) => item.id);
}

async function call(token: string, tool: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const edit = (token: string, whiteboard: string, changes: unknown[]) => call(token, 'edit_whiteboard', { whiteboard, changes });
const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

/** How many commands were logged, whatever their name. */
const logged = () => inStoreAsItIs(accountOf(USER_ID), (sql) => sql.exec('SELECT count(*) AS n FROM commands').one().n);

async function newestChange(): Promise<string> {
  const answer = await storeNamed(accountOf(USER_ID)).newestChange(accountOf(USER_ID));
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: string }).value;
}

async function heardSince(since: string): Promise<ServerEvent[]> {
  const answer = await storeNamed(accountOf(USER_ID)).changesSince(accountOf(USER_ID), since);
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: { events: ServerEvent[] } }).value.events;
}

describe('MCP connections', () => {
  describe('a call\'s changes all apply or none do', () => {
    it('writes every change of a valid list, and tells an open tab of one change', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      const before = await newestChange();

      const said = await edit(token, 'Plan', [
        { kind: 'rename_whiteboard', name: 'Roadmap' },
        { kind: 'draw_box', label: 'Prepare', as: 'prep', colour: 'sky' },
        { kind: 'place_card', item: first, in: 'prep' },
        { kind: 'place_card', item: second },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const held = await snapshot();
      expect(held.panels.find((panel) => panel.id === board)?.name).toBe('Roadmap');
      expect((await boxesOn(board)).map((box) => [box.label, box.colour])).toEqual([['Prepare', 'sky']]);
      expect((await cardsOn(board)).map((card) => card.itemId).sort()).toEqual([first, second].sort());
      const events = await heardSince(before);
      expect(events.length).toBeGreaterThan(0);
    });

    it('rolls back 3 boxes drawn and 12 cards moved when the last change places a card for an Item dismissed a moment ago, saying which change and why', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const kept = await aBox(board, 'Kept');
      const cards = [];
      for (let n = 0; n < 12; n += 1) cards.push(await aCard(board, await anItem(`Card ${n}`), { x: n, y: n }));
      const gone = await anItem('Dismissed');
      await send('set_dismissed', { itemId: gone, dismissed: true });
      const boxesBefore = await boxesOn(board);
      const cardsBefore = await cardsOn(board);
      const logBefore = await logged();
      const heardBefore = await newestChange();

      const said = await edit(token, 'Plan', [
        { kind: 'draw_box', label: 'One' },
        { kind: 'draw_box', label: 'Two' },
        { kind: 'draw_box', label: 'Three' },
        ...cards.map((card) => ({ kind: 'move_card', card, in: kept })),
        { kind: 'place_card', item: gone, in: kept },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 16 \(place_card\) was refused: .*Nothing was changed\.$/);
      expect(await boxesOn(board)).toEqual(boxesBefore);
      expect(await cardsOn(board)).toEqual(cardsBefore);
      // No line of the log for any of its commands, so no tab is told anything.
      expect(await logged()).toBe(logBefore);
      expect(await newestChange()).toBe(heardBefore);
      expect(await heardSince(heardBefore)).toEqual([]);
    });

    it('refuses the whole list, writing nothing, when a box was deleted by a person after the board was read and a change then names it', async () => {
      await connected();
      const board = await aWhiteboard('Plan');
      const stale = await aBox(board, 'Stale');
      await send('delete_box', { boxId: stale });
      const logBefore = await logged();
      const account = accountOf(USER_ID);

      // What the Worker sends after a read made before the delete: a rename of the Panel, then a change on the deleted box.
      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'rename_panel', payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, panelId: board, name: 'Renamed' } },
          { name: 'rename_box', payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, boxId: stale, label: 'Late' } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false, stopped: { at: 1 } } });
      expect((await snapshot()).panels.find((panel) => panel.id === board)?.name).toBe('Plan');
      expect(await logged()).toBe(logBefore);
    });

    it('refuses a change the list may not hold, rather than run it', async () => {
      await connected();
      const account = accountOf(USER_ID);

      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [{ name: 'delete_workspace', payload: { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID } }],
        [],
      );

      expect(answer).toMatchObject({ status: 'refused', what: expect.stringContaining('not a whiteboard change') });
      expect((await snapshot()).items).toBeDefined();
    });
  });

  describe('each change does what the same change in the app does', () => {
    it('files an Inbox Item by placing its card, and keeps the card of one already on the board, saying so', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const filed = await anItem('Fresh');
      const had = await anItem('Had a card');
      const cardOfHad = await aCard(board, had, { x: 7, y: 8 });
      expect(await inbox()).toContain(filed);

      const said = await edit(token, 'Plan', [
        { kind: 'place_card', item: filed, x: 40, y: 50 },
        { kind: 'place_card', item: had, x: 900, y: 900 },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(textOf(said)).toContain(`its card ${cardOfHad} was already on the whiteboard`);
      expect(await inbox()).not.toContain(filed);
      expect((await cardsOn(board)).find((card) => card.id === cardOfHad)).toMatchObject({ x: 7, y: 8 });
      expect(await cardsOn(board)).toHaveLength(2);
    });

    it('puts an Item back in the Inbox by taking off its only card, and says so', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const only = await anItem('Only here');
      const twice = await anItem('Also on a Panel');
      const panel = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: panel, name: 'Reading', kind: 'items' });
      await send('add_item_to_panel', { panelId: panel, itemId: twice, order: [twice] });
      const onlyCard = await aCard(board, only);
      const twiceCard = await aCard(board, twice);
      expect(await inbox()).not.toContain(only);

      const said = await edit(token, 'Plan', [
        { kind: 'take_card_off', card: onlyCard },
        { kind: 'take_card_off', card: twiceCard },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await inbox()).toContain(only);
      expect(await inbox()).not.toContain(twice);
      expect(textOf(said)).toContain(`"Only here" (item ${only})`);
      expect(textOf(said)).not.toContain('Also on a Panel');
    });

    it('takes off every card a deleted box held, to any depth, and puts the Items whose only place it was in the Inbox', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const outer = await aBox(board, 'Outer');
      const inner = await aBox(board, 'Inner', outer);
      const deep = await anItem('Deep');
      const shallow = await anItem('Shallow');
      await aCard(board, deep, { x: 1, y: 1, boxId: inner });
      await aCard(board, shallow, { x: 1, y: 1, boxId: outer });

      const said = await edit(token, 'Plan', [{ kind: 'delete_box', box: outer }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await boxesOn(board)).toEqual([]);
      expect(await cardsOn(board)).toEqual([]);
      expect(await inbox()).toEqual(expect.arrayContaining([deep, shallow]));
      expect(textOf(said)).toContain(`item ${deep}`);
      expect(textOf(said)).toContain(`item ${shallow}`);
    });

    it('refuses an Item of another Workspace, writing nothing of the rest', async () => {
      await alsoWorkspaces();
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const panel = nextId();
      await send('add_panel', { dashboardId: 'ws-atlas-dashboard-1', panelId: panel, name: 'Atlas', kind: 'items' }, USER_ID, 'ws-atlas');
      const theirs = await anItem('Theirs', { workspaceId: 'ws-atlas', panelIds: [panel] });
      const logBefore = await logged();

      const said = await edit(token, 'Plan', [
        { kind: 'draw_box', label: 'Should not stay' },
        { kind: 'place_card', item: theirs },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('Change 2 (place_card) was refused');
      expect(await boxesOn(board)).toEqual([]);
      expect(await logged()).toBe(logBefore);
    });

    it('draws, renames, recolours, resizes, collapses, expands and moves a box, and renames the whiteboard, each written', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const box = await aBox(board, 'Old');

      const said = await edit(token, 'Plan', [
        { kind: 'rename_box', box, label: 'New' },
        { kind: 'set_box_colour', box, colour: 'rose' },
        { kind: 'resize_box', box, w: 640, h: 480 },
        { kind: 'move_box', box, x: 100, y: 200 },
        { kind: 'collapse_box', box },
        { kind: 'draw_box', label: 'Second', as: 'second', x: 0, y: 0, w: 50, h: 60 },
        { kind: 'expand_box', box: 'second' },
        { kind: 'rename_whiteboard', name: 'Storyline' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const boxes = await boxesOn(board);
      expect(boxes.find((one) => one.id === box)).toMatchObject({ label: 'New', colour: 'rose', w: 640, h: 480, x: 100, y: 200, collapsed: true });
      expect(boxes.find((one) => one.label === 'Second')).toMatchObject({ w: 50, h: 60, collapsed: false });
      expect((await snapshot()).panels.find((panel) => panel.id === board)?.name).toBe('Storyline');
    });
  });

  describe('a card goes at the whiteboard\'s card size ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
    it('on a whiteboard set Wide, lands a card with no point right of a wide card, and tells the app the size', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      await send('set_panel_settings', { panelId: board, cardSize: 'wide' });
      await aCard(board, await anItem('Ferry scene'), { x: 100, y: 50 });
      const storm = await anItem('Storm scene');

      const said = await edit(token, 'Plan', [{ kind: 'place_card', item: storm }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect((await cardsOn(board)).find((card) => card.itemId === storm)).toMatchObject({ x: 100 + CARD_WIDTHS.wide + PLACED_GAP_X, y: 50 });
      expect(textOf(await call(token, 'read_whiteboard', { whiteboard: 'Plan' }))).toContain('Card size Wide: every card is 340 wide');
    });
  });

  describe('a name given to a new box or card can be used by later changes in the same call, and the reply gives its id', () => {
    it('draws a box prep and places 5 cards in it with no point, one under the last, the box grown to hold them', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const items = [];
      for (let n = 1; n <= 5; n += 1) items.push(await anItem(`Step ${n}`));

      const said = await edit(token, 'Plan', [
        { kind: 'draw_box', label: 'Prepare', as: 'prep', x: 0, y: 0, w: 300, h: 100 },
        ...items.map((item) => ({ kind: 'place_card', item, in: 'prep' })),
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const [box] = await boxesOn(board);
      expect(textOf(said)).toContain(`prep = box ${box!.id}`);
      const cards = (await cardsOn(board)).toSorted((a, b) => a.y - b.y);
      expect(cards.map((card) => card.boxId)).toEqual(Array(5).fill(box!.id));
      expect(cards.map((card) => card.itemId)).toEqual(items);
      // Each under the last, and the box tall enough to hold the last.
      expect(cards.map((card, i) => (i === 0 ? 0 : card.y - cards[i - 1]!.y))).toEqual([0, ...Array(4).fill(CARD_HEIGHT + PLACED_GAP_Y)]);
      expect(box!.h).toBeGreaterThanOrEqual(cards[4]!.y + CARD_HEIGHT);
    });
  });

  describe('a call is refused before anything runs when what it says is invalid', () => {
    it('refuses 201 changes saying 200 at most, and an empty list', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');

      const many = await edit(token, 'Plan', Array.from({ length: 201 }, () => ({ kind: 'draw_box', label: 'B' })));
      const none = await edit(token, 'Plan', []);

      expect(many.isError).toBe(true);
      expect(textOf(many)).toContain('at most 200 changes');
      expect(none.isError).toBe(true);
      expect(await boxesOn(board)).toEqual([]);
    });

    it('applies 200 changes in one call', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');

      const said = await edit(token, 'Plan', Array.from({ length: 200 }, (_, n) => ({ kind: 'draw_box', label: `Box ${n}`, x: n, y: 0 })));

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await boxesOn(board)).toHaveLength(200);
    });

    it('refuses a whiteboard of another account in the very words it refuses one nobody has', async () => {
      const { token } = await connected();
      const panelId = await aWhiteboard('Their secret', DASHBOARD_ID, WORKSPACE_ID, OTHER_USER_ID);

      const byName = await edit(token, 'Their secret', [{ kind: 'rename_whiteboard', name: 'Mine now' }]);
      const byId = await edit(token, panelId, [{ kind: 'rename_whiteboard', name: 'Mine now' }]);
      const nobodys = await edit(token, 'Nobody has this', [{ kind: 'rename_whiteboard', name: 'Mine now' }]);

      expect(byName.isError).toBe(true);
      expect(byId.isError).toBe(true);
      expect(nobodys.isError).toBe(true);
      expect(textOf(byName).replace('Their secret', 'X')).toBe(textOf(nobodys).replace('Nobody has this', 'X'));
      expect(textOf(byId).replace(panelId, 'X')).toBe(textOf(nobodys).replace('Nobody has this', 'X'));
    });

    it('counts one call once against the 60 calls a minute, whatever its length', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');
      for (let n = 1; n <= 59; n += 1) expect((await call(token, 'read_whiteboard')).isError, `read ${n}`).toBeFalsy();

      const sixtieth = await edit(token, 'Plan', Array.from({ length: 50 }, (_, i) => ({ kind: 'draw_box', label: `B${i}`, x: i, y: 0 })));
      const sixtyFirst = await edit(token, 'Plan', [{ kind: 'draw_box', label: 'One too many' }]);

      expect(sixtieth.isError, textOf(sixtieth)).toBeFalsy();
      expect(sixtyFirst.isError).toBe(true);
      expect(textOf(sixtyFirst)).toContain('Too many');
    });
  });
  describe('links and free lines (issue 2300)', () => {
    const LEADS_TO = `${WORKSPACE_ID}:leads-to`;

    it('links two cards with Leads to and a label, drawn on every board holding both, and reads back', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const other = await aWhiteboard('Elsewhere');
      const first = await anItem('First');
      const second = await anItem('Second');
      const cardOfFirst = await aCard(board, first);
      await aCard(board, second, { x: 300, y: 0 });
      await aCard(other, first);
      await aCard(other, second);

      const said = await edit(token, 'Plan', [{ kind: 'link_items', from: cardOfFirst, to: second, line_kind: 'leads TO', label: 'then', as: 'step' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const links = await linksRead();
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ fromItemId: first, toItemId: second, kindId: LEADS_TO, label: 'then' });
      expect(textOf(said)).toContain(`step = link ${links[0]!.id}`);
      const there = await call(token, 'read_whiteboard', { whiteboard: 'Elsewhere' });
      expect(textOf(there)).toContain('then');
    });

    it('refuses an Item with no card on the board, and an unknown kind listing the kinds, writing nothing', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      const loose = await anItem('Not on the board');
      await aCard(board, first);
      await aCard(board, second);
      const logBefore = await logged();

      const off = await edit(token, 'Plan', [{ kind: 'link_items', from: first, to: loose, line_kind: 'Related' }]);
      const unknown = await edit(token, 'Plan', [{ kind: 'link_items', from: first, to: second, line_kind: 'Precedes' }]);

      expect(off.isError).toBe(true);
      expect(textOf(off)).toContain('has no card on this whiteboard');
      expect(unknown.isError).toBe(true);
      expect(textOf(unknown)).toContain('The kinds are "Leads to", "Related"');
      expect(await linksRead()).toEqual([]);
      expect(await logged()).toBe(logBefore);
    });

    it('links a card placed earlier in the same call by its name, and refuses the same two linked that way again', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      await aCard(board, first);

      const said = await edit(token, 'Plan', [
        { kind: 'place_card', item: second, as: 'two' },
        { kind: 'link_items', from: first, to: 'two', line_kind: 'Related' },
      ]);
      const again = await edit(token, 'Plan', [{ kind: 'link_items', from: second, to: first, line_kind: 'Related' }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await linksRead()).toHaveLength(1);
      expect(again.isError).toBe(true);
      expect(textOf(again)).toContain('already linked that way');
    });

    it('changes a link\'s kind to one the Workspace added and its label, then removes it from every board', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      await aCard(board, first);
      await aCard(board, second);
      const kindId = nextId();
      await send('add_line_kind', { kindId, name: 'Blocks', style: 'dashed', colour: 'rose', arrow: true });
      expect((await edit(token, 'Plan', [{ kind: 'link_items', from: first, to: second, line_kind: 'Related', as: 'lk' }])).isError).toBeFalsy();
      const [made] = await linksRead();

      const changed = await edit(token, 'Plan', [
        { kind: 'set_link_kind', link: made!.id, line_kind: 'blocks' },
        { kind: 'set_link_label', link: made!.id, label: 'waits on' },
      ]);

      expect(changed.isError, textOf(changed)).toBeFalsy();
      expect((await linksRead())[0]).toMatchObject({ id: made!.id, kindId, label: 'waits on' });

      const removed = await edit(token, 'Plan', [{ kind: 'unlink_items', link: made!.id }]);

      expect(removed.isError, textOf(removed)).toBeFalsy();
      expect(await linksRead()).toEqual([]);
    });

    it('draws a free line between two points, and one held to a box side then the box moved in the same call, then relabels and removes lines', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');

      const said = await edit(token, 'Plan', [
        { kind: 'draw_line', start: { x: 5, y: 6 }, end: { x: 70, y: 80 }, label: 'loose', as: 'loose' },
        { kind: 'draw_box', label: 'Left', as: 'left', x: 0, y: 0, w: 200, h: 100 },
        { kind: 'draw_box', label: 'Right', as: 'right', x: 500, y: 0, w: 200, h: 100 },
        { kind: 'draw_line', start: { on: 'left', side: 'right' }, end: { on: 'right', side: 'left' }, as: 'held' },
        { kind: 'move_box', box: 'left', x: 0, y: 300 },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const boxes = await boxesOn(board);
      const left = boxes.find((one) => one.label === 'Left')!;
      const right = boxes.find((one) => one.label === 'Right')!;
      expect(left.y).toBe(300);
      const lines = await linesOn(board);
      expect(lines).toHaveLength(2);
      expect(lines.find((one) => one.label === 'loose')).toMatchObject({ x1: 5, y1: 6, x2: 70, y2: 80, start: null, end: null });
      const held = lines.find((one) => one.label === '')!;
      expect(held.start).toEqual({ on: left.id, inside: null, side: 'right' });
      expect(held.end).toEqual({ on: right.id, inside: null, side: 'left' });

      const done = await edit(token, 'Plan', [
        { kind: 'set_line_label', line: held.id, label: 'depends' },
        { kind: 'delete_line', line: lines.find((one) => one.label === 'loose')!.id },
      ]);

      expect(done.isError, textOf(done)).toBeFalsy();
      expect((await linesOn(board)).map((one) => one.label)).toEqual(['depends']);
    });

    it('refuses an end held to a card of another board, writing nothing', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const other = await aWhiteboard('Elsewhere');
      const theirs = await aCard(other, await anItem('Over there'));
      const logBefore = await logged();

      const said = await edit(token, 'Plan', [
        { kind: 'draw_box', label: 'Stays out' },
        { kind: 'draw_line', start: { x: 0, y: 0 }, end: { on: theirs, side: 'top' } },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain(`no card or box ${theirs} is on this whiteboard`);
      expect(await boxesOn(board)).toEqual([]);
      expect(await linesOn(board)).toEqual([]);
      expect(await logged()).toBe(logBefore);
    });

    it('writes nothing of a box drawn and cards placed when the last change links with an unknown kind', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      const logBefore = await logged();

      const said = await edit(token, 'Plan', [
        { kind: 'draw_box', label: 'Gone', as: 'g' },
        { kind: 'place_card', item: first, in: 'g' },
        { kind: 'place_card', item: second, in: 'g' },
        { kind: 'link_items', from: first, to: second, line_kind: 'Nonsense' },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('Change 4 (link_items) was refused');
      expect(await boxesOn(board)).toEqual([]);
      expect(await cardsOn(board)).toEqual([]);
      expect(await logged()).toBe(logBefore);
    });

    it('rolls back a box drawn when the store refuses a link the planner could not know to be wrong', async () => {
      await connected();
      const board = await aWhiteboard('Plan');
      const first = await anItem('First');
      const second = await anItem('Second');
      await aCard(board, first);
      await aCard(board, second);
      await send('set_dismissed', { itemId: second, dismissed: true });
      const logBefore = await logged();
      const account = accountOf(USER_ID);
      const envelope = () => ({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID });

      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'draw_box', payload: { ...envelope(), boxId: nextId(), panelId: board, parentBoxId: null, label: 'Gone', colour: null, x: 0, y: 0, w: 100, h: 100 } },
          { name: 'link_items', payload: { ...envelope(), linkId: nextId(), fromItemId: first, toItemId: second, kindId: LEADS_TO, panelId: board } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false, stopped: { at: 1 } } });
      expect(await boxesOn(board)).toEqual([]);
      expect(await logged()).toBe(logBefore);
    });
  });
});
