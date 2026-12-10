import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { Layout, Panel } from '@cockpit/shared';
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
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

/**
 * Integration level, through the whole Worker: a connected app listing and
 * reading whiteboards and adding one ("Whiteboard Panels over MCP", issue 2298).
 * Every case enters the way an app does, through `/mcp`, because what a board
 * holds is a set of per-board queries on the account's own store, a whiteboard is
 * added by the command Add Panel sends and placed in the Layout by the store, and
 * who may reach either is the Worker's. How a board is told and a name found is
 * proved at L1 (tests/unit/mcp/whiteboards.test.ts).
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

async function anItem(message: string, extra: Record<string, unknown> = {}, userId: string = USER_ID): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message, ...extra }, userId);
  return itemId;
}

async function aCard(panelId: string, itemId: string, at: { x: number; y: number; boxId?: string | null } = { x: 0, y: 0 }): Promise<string> {
  const cardId = nextId();
  await send('place_card', { cardId, panelId, itemId, boxId: at.boxId ?? null, x: at.x, y: at.y });
  return cardId;
}

async function aBox(panelId: string, label: string, parentBoxId: string | null = null, colour: string | null = null): Promise<string> {
  const boxId = nextId();
  await send('draw_box', { boxId, panelId, parentBoxId, label, colour, x: 10, y: 20, w: 300, h: 200 });
  return boxId;
}

async function snapshot(): Promise<{ panels: Panel[]; layouts: Layout[] }> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { panels: Panel[]; layouts: Layout[] };
}

async function call(token: string, tool: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const read = (token: string, whiteboard?: string) => call(token, 'read_whiteboard', whiteboard === undefined ? {} : { whiteboard });
const create = (token: string, dashboard: string, name: string) => call(token, 'create_whiteboard', { dashboard, name });
const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

/** How many commands of this name were logged, applied or not. */
const logged = (name: string) =>
  inStoreAsItIs(accountOf(USER_ID), (sql) => sql.exec('SELECT count(*) AS n FROM commands WHERE name = ?', name).one().n);

describe('MCP connections', () => {
  describe('an app listing the whiteboards is told every live one of the account by its place, and nothing else', () => {
    it('lists whiteboards on Dashboards of two Workspaces, each under its Workspace ▸ Dashboard, and no Panel of items or Filter', async () => {
      await alsoWorkspaces();
      const { token } = await connected();
      await aWhiteboard('Roadmap');
      await aWhiteboard('Launch', 'ws-atlas-dashboard-1', 'ws-atlas');
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Reading list', kind: 'items' });
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Due soon', kind: 'filter' });

      const said = textOf(await read(token));

      expect(said).toContain('2 whiteboards');
      expect(said).toContain('- Workspace 1 ▸ Dashboard 1 ▸ Roadmap');
      expect(said).toContain('- Atlas Copco ▸ Dashboard 1 ▸ Launch');
      expect(said).not.toContain('Reading list');
      expect(said).not.toContain('Due soon');
    });

    it('does not list a whiteboard that was deleted', async () => {
      const { token } = await connected();
      const gone = await aWhiteboard('Gone');
      await aWhiteboard('Kept');
      await send('delete_panel', { panelId: gone });

      const said = textOf(await read(token));

      expect(said).toContain('Kept');
      expect(said).not.toContain('Gone');
    });

    it('says there is none, and how to add one, where no Dashboard has a whiteboard', async () => {
      const { token } = await connected();

      const answer = await read(token);

      expect(answer.isError).toBeFalsy();
      expect(textOf(answer)).toBe('There is no whiteboard yet. Add one to a Dashboard with create_whiteboard.');
    });
  });

  describe('an app reading a whiteboard is told exactly what that board holds, with ids', () => {
    it('reads boxes nested two deep with their parent, colour and collapsed state', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const outer = await aBox(board, 'Prepare', null, 'sky');
      const inner = await aBox(board, 'Pack', outer, 'rose');
      const innermost = await aBox(board, 'Bags', inner);
      await send('set_box_collapsed', { boxId: innermost, collapsed: true });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain(`- box ${outer}: "Prepare", colour sky, at (10, 20), size 300 x 200, on open space, expanded`);
      expect(said).toContain(`- box ${inner}: "Pack", colour rose, at (10, 20), size 300 x 200, in box ${outer}, expanded`);
      expect(said).toContain(`- box ${innermost}: "Bags", colour none, at (10, 20), size 300 x 200, in box ${inner}, collapsed`);
    });

    it('reads a card in a box and one on open space with the Item’s title, status and box, a finished one by its ending', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const box = await aBox(board, 'Prepare');
      const ferry = await anItem('Book the ferry');
      const listId = nextId();
      const endingId = nextId();
      const stagesPanel = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: stagesPanel, name: 'Trips', kind: 'items' });
      await send('set_panel_stages', { panelId: stagesPanel, stages: { use: 'own', listId, stages: [{ id: nextId(), name: 'Booking' }], endings: [{ id: endingId, name: 'Cancelled' }] } });
      const deposit = await anItem('Pay the deposit', { panelIds: [stagesPanel] });
      const inBox = await aCard(board, ferry, { x: 5, y: 6, boxId: box });
      const open = await aCard(board, deposit, { x: 400, y: 0 });
      await send('set_done', { itemId: deposit, done: true, endingId });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain(`- card ${inBox}: item ${ferry} "Book the ferry", status To do, in box ${box}, at (5, 6)`);
      expect(said).toContain(`- card ${open}: item ${deposit} "Pay the deposit", status Cancelled, on open space, at (400, 0)`);
    });

    it('reads a link between two Items on the board, and none to an Item that is not on it or is dismissed', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const a = await anItem('Book the ferry');
      const b = await anItem('Pay the deposit');
      const off = await anItem('Not on this board');
      const gone = await anItem('Dismissed later');
      await aCard(board, a);
      await aCard(board, b, { x: 300, y: 0 });
      await aCard(board, gone, { x: 600, y: 0 });
      const kind = 'ws-1:leads-to';
      const kept = nextId();
      await send('link_items', { linkId: kept, fromItemId: a, toItemId: b, kindId: kind });
      await send('set_link_label', { linkId: kept, label: 'first' });
      await send('link_items', { linkId: nextId(), fromItemId: a, toItemId: off, kindId: kind });
      await send('link_items', { linkId: nextId(), fromItemId: b, toItemId: gone, kindId: kind });
      await send('set_dismissed', { itemId: gone, dismissed: true });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain('Links between the items on this whiteboard (1):');
      expect(said).toContain(`- link ${kept}: "Book the ferry" (item ${a}) to "Pay the deposit" (item ${b}), kind "Leads to", label "first"`);
      expect(said).not.toContain('Not on this board');
    });

    it('reads a free line held to a card’s dot and one with point ends, each with its ends', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      const card = await aCard(board, await anItem('Book the ferry'));
      const held = nextId();
      const loose = nextId();
      await send('draw_line', { lineId: held, panelId: board, x1: 0, y1: 0, x2: 50, y2: 60, label: 'maybe', start: { on: card, inside: null, side: 'right' }, end: null });
      await send('draw_line', { lineId: loose, panelId: board, x1: 10, y1: 20, x2: 300, y2: 40, label: '' });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain(`- line ${held}: from held to ${card}, right side to point (50, 60), label "maybe"`);
      expect(said).toContain(`- line ${loose}: from point (10, 20) to point (300, 40), label none`);
    });

    it('does not read the card an Item has on another whiteboard', async () => {
      const { token } = await connected();
      const plan = await aWhiteboard('Plan');
      const other = await aWhiteboard('Other');
      const shared = await anItem('Both boards');
      await aCard(plan, shared);
      const there = await aCard(other, shared, { x: 77, y: 88 });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain('Cards (1):');
      expect(said).not.toContain(there);
    });

    it('reads an added line kind beside Leads to and Related', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');
      const kindId = nextId();
      await send('add_line_kind', { kindId, name: 'Blocks', style: 'dashed', colour: 'rose', arrow: true });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain(`Line kinds of the workspace: "Leads to" (id ws-1:leads-to), "Related" (id ws-1:related), "Blocks" (id ${kindId}).`);
    });

    it('reads an empty board as empty', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain('It is empty: no boxes, cards or lines.');
      expect(said).toContain('Boxes (0):\nnone\nCards (0):\nnone\nLinks between the items on this whiteboard (0):\nnone\nFree lines (0):\nnone');
    });

    it('reads a board of 300 cards whole', async () => {
      const { token } = await connected();
      const board = await aWhiteboard('Plan');
      for (let n = 0; n < 300; n += 1) await aCard(board, await anItem(`Item ${n}`), { x: n, y: 0 });

      const said = textOf(await read(token, 'Plan'));

      expect(said).toContain('Cards (300):');
      expect(said.match(/^- card /gm)).toHaveLength(300);
    }, 120_000);
  });

  describe('an app naming a whiteboard is refused when the name finds none or two, or is not a whiteboard', () => {
    it('refuses a name no whiteboard has, listing the whiteboards there are', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');

      const answer = await read(token, 'Roadmap');

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toBe('No Panel is called "Roadmap". The whiteboards are Workspace 1: "Plan".');
    });

    it('refuses a name two whiteboards share across Dashboards, naming both places', async () => {
      const { token } = await connected();
      const other = nextId();
      await send('add_dashboard', { dashboardId: other, panelId: nextId(), name: 'Launch' });
      await aWhiteboard('Plan');
      await aWhiteboard('Plan', other);

      const answer = await read(token, 'Plan');

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain('Several Panels are called "Plan": Dashboard 1 ▸ Plan; Launch ▸ Plan.');
    });

    it('refuses a Panel of items as not a whiteboard', async () => {
      const { token } = await connected();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Reading list', kind: 'items' });

      const answer = await read(token, 'Reading list');

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain('"Reading list" is a Panel of items, not a whiteboard.');
    });
  });

  describe('an app adding a whiteboard gets one empty whiteboard on the Dashboard it names, placed as Add Panel places it', () => {
    it('adds a whiteboard of that name in a row of its own under the arrangement, and says its place and id', async () => {
      const { token } = await connected();
      const falcon = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: falcon, name: 'Falcon', kind: 'items' });
      await send('save_layout', { dashboardId: DASHBOARD_ID, layoutId: nextId(), rows: [{ height: null, cells: [{ panelId: falcon, span: 3 }] }] });

      const answer = await create(token, 'Dashboard 1', 'Migration plan');

      expect(answer.isError).toBeFalsy();
      const { panels, layouts } = await snapshot();
      const added = panels.find((panel) => panel.name === 'Migration plan');
      expect(added).toMatchObject({ kind: 'whiteboard', dashboardId: DASHBOARD_ID });
      expect(textOf(answer)).toBe(`Added the whiteboard "Migration plan" to Workspace 1 ▸ Dashboard 1 (id ${added!.id}). Read it with read_whiteboard.`);
      expect(layouts.find((layout) => layout.dashboardId === DASHBOARD_ID)?.rows).toEqual([
        { height: null, cells: [{ panelId: falcon, span: 3 }] },
        { height: null, cells: [{ panelId: added!.id, span: 12 }] },
      ]);
      expect(textOf(await read(token, 'Migration plan'))).toContain('It is empty: no boxes, cards or lines.');
    });

    it('refuses a Dashboard that does not exist, naming the Dashboards there are, and writes nothing', async () => {
      const { token } = await connected();

      const answer = await create(token, 'Roadmap', 'Plan');

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toBe('No Dashboard is called "Roadmap". The Dashboards are Workspace 1: "Dashboard 1".');
      expect(await logged('add_panel')).toBe(0);
    });

    it('refuses a name another Panel of that Dashboard already has, as Add Panel does', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');

      const answer = await create(token, 'Dashboard 1', 'plan');

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain('Plan');
      expect((await snapshot()).panels.filter((panel) => panel.kind === 'whiteboard')).toHaveLength(1);
    });
  });

  describe('only a grant for /mcp reaches the tools, for its own account', () => {
    it('refuses a grant made for /apps', async () => {
      const { token } = await connected(USER_ID, 'Widget', { reading: true });

      const answer = await mcp(token, 'tools/call', { name: 'read_whiteboard', arguments: {} });

      expect(answer.status).toBe(401);
    });

    it('refuses a whiteboard of another account, by name or by id, in the very words it refuses one nobody has', async () => {
      const { token } = await connected();
      const theirs = await aWhiteboard('Their secret', DASHBOARD_ID, WORKSPACE_ID, OTHER_USER_ID);

      const byName = await read(token, 'Their secret');
      const byId = await read(token, theirs);
      const nobodys = await read(token, nextId());

      expect(byName.isError).toBe(true);
      expect(byId.isError).toBe(true);
      expect(textOf(byName).replace('Their secret', 'X')).toBe(textOf(nobodys).replace(/"[^"]*"/, '"X"'));
      expect(textOf(byId).replace(theirs, 'X')).toBe(textOf(nobodys).replace(/"[^"]*"/, '"X"'));
    });

    it('refuses the 61st call of a minute, mixing the whiteboard tools with create_item', async () => {
      const { token } = await connected();
      await aWhiteboard('Plan');
      for (let n = 1; n <= 20; n += 1) {
        expect((await read(token)).isError, `list ${n}`).toBeFalsy();
        expect((await read(token, 'Plan')).isError, `read ${n}`).toBeFalsy();
        expect((await call(token, 'create_item', { message: `Note ${n}`, workspace: 'Workspace 1' })).isError, `note ${n}`).toBeFalsy();
      }

      const sixtyFirst = await create(token, 'Dashboard 1', 'One too many');

      expect(sixtyFirst.isError).toBe(true);
      expect(textOf(sixtyFirst)).toContain('Too many');
      expect((await snapshot()).panels.find((panel) => panel.name === 'One too many')).toBeUndefined();
    });
  });
});
