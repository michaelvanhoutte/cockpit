import { describe, expect, it } from 'vitest';
import { panelSchema, type Dashboard, type Panel, type ReadableWorkspace, type Workspace } from '@cockpit/shared';
import type { LineKind } from '@cockpit/shared/board';
import type { WhiteboardRead } from '../../../src/domain/whiteboard-read.js';
import {
  createWhiteboardTool,
  describeWhiteboard,
  describeWhiteboards,
  findDashboard,
  findWhiteboard,
  readBoardName,
  readCreateWhiteboard,
  readWhiteboardTool,
} from '../../../src/mcp/whiteboards.js';

/**
 * L1: how a connected app lists and names whiteboards, names the Dashboard to
 * add one to, and is told what a board holds ("Whiteboard Panels over MCP", issue
 * 2298). That the store reads exactly one board's rows and that a whiteboard is
 * added where Add Panel puts it is tests/integration/http/mcp-whiteboards.test.ts.
 */

const workspace = (id: string, name: string): Workspace => ({
  id,
  tenantId: 't',
  name,
  color: '#6f62b5',
  bar: '#594e91',
  ground: '#e2e2df',
  header: '#2d2e35',
});
const dashboard = (workspaceId: string, id: string, name: string): Dashboard => ({ id, tenantId: 't', workspaceId, name });
const panel = (dashboardId: string, id: string, name: string, kind: 'items' | 'filter' | 'whiteboard' = 'items'): Panel =>
  panelSchema.parse({ id, tenantId: 't', dashboardId, name, kind });

/**
 * Home: Day to day holds a Panel of items "Admin", a Filter "Today" and a whiteboard "Plan".
 * Work: Work holds a whiteboard "Plan" and Sales a whiteboard "Plan" too, and "Quotes", a Panel of items.
 */
const CATALOGUE: ReadableWorkspace[] = [
  {
    workspace: workspace('ws-home', 'Home'),
    dashboards: [dashboard('ws-home', 'd-day', 'Day to day')],
    panels: [panel('d-day', 'p-admin', 'Admin'), panel('d-day', 'p-today', 'Today', 'filter'), panel('d-day', 'p-home-plan', 'Plan', 'whiteboard')],
    layouts: [],
  },
  {
    workspace: workspace('ws-work', 'Work'),
    dashboards: [dashboard('ws-work', 'd-work', 'Work'), dashboard('ws-work', 'd-sales', 'Sales')],
    panels: [panel('d-work', 'p-work-plan', 'Plan', 'whiteboard'), panel('d-sales', 'p-sales-plan', 'Plan', 'whiteboard'), panel('d-sales', 'p-quotes', 'Quotes')],
    layouts: [],
  },
];

const ONE_BOARD: ReadableWorkspace[] = [CATALOGUE[0]!];

describe('MCP connections', () => {
  describe('a connected app is told the whiteboards there are by their place, and nothing else', () => {
    it('lists each whiteboard as Workspace ▸ Dashboard ▸ name, leaving out a Panel of items and a Filter', () => {
      const said = describeWhiteboards(CATALOGUE);

      expect(said).toContain('- Home ▸ Day to day ▸ Plan');
      expect(said).toContain('- Work ▸ Work ▸ Plan');
      expect(said).toContain('- Work ▸ Sales ▸ Plan');
      expect(said).not.toContain('Admin');
      expect(said).not.toContain('Today');
      expect(said).not.toContain('Quotes');
      expect(said).toContain('3 whiteboards');
    });

    it('says there is none and how to add one where no Dashboard has a whiteboard', () => {
      const none = CATALOGUE.map((one) => ({ ...one, panels: one.panels.filter((p) => p.kind !== 'whiteboard') }));

      expect(describeWhiteboards(none)).toBe('There is no whiteboard yet. Add one to a Dashboard with create_whiteboard.');
    });
  });

  describe('a whiteboard is found by its place, and a name that finds none or two is refused', () => {
    const refusal = (given: string, catalogue = CATALOGUE) => {
      const found = findWhiteboard(catalogue, given);
      if (found.ok) throw new Error(`${given} found ${found.panel.id}`);
      return found.refusal;
    };

    it.each([
      { situation: 'its name, where only one whiteboard has it', given: 'plan', catalogue: ONE_BOARD, id: 'p-home-plan' },
      { situation: 'its Dashboard and name', given: 'Sales ▸ Plan', catalogue: CATALOGUE, id: 'p-sales-plan' },
      { situation: 'its Workspace, Dashboard and name', given: 'Work ▸ Work ▸ Plan', catalogue: CATALOGUE, id: 'p-work-plan' },
      { situation: 'a name a Panel of items shares with it, on its Dashboard', given: 'Admin', catalogue: [{ ...CATALOGUE[0]!, panels: [...CATALOGUE[0]!.panels, panel('d-day', 'p-board-admin', 'Admin', 'whiteboard')] }], id: 'p-board-admin' },
    ])('finds a whiteboard by $situation', ({ given, catalogue, id }) => {
      const found = findWhiteboard(catalogue, given);

      expect(found.ok && found.panel.id).toBe(id);
    });

    it('refuses a name no whiteboard has, listing the whiteboards there are', () => {
      expect(refusal('Roadmap')).toBe(
        'No Panel is called "Roadmap". The whiteboards are Home: "Plan"; Work: "Work ▸ Plan", "Sales ▸ Plan".',
      );
    });

    it('refuses a name two whiteboards share, naming both places', () => {
      const said = refusal('Plan');

      expect(said).toContain('Several Panels are called "Plan"');
      expect(said).toContain('Home ▸ Day to day ▸ Plan');
      expect(said).toContain('Work ▸ Work ▸ Plan');
      expect(said).toContain('Work ▸ Sales ▸ Plan');
    });

    it('refuses a Panel of items and a Filter as not a whiteboard', () => {
      expect(refusal('Admin')).toContain('"Admin" is a Panel of items, not a whiteboard.');
      expect(refusal('Today')).toContain('"Today" is a Filter panel, not a whiteboard.');
    });

    it('says there are none where the account has no whiteboard', () => {
      const none = ONE_BOARD.map((one) => ({ ...one, panels: one.panels.filter((p) => p.kind !== 'whiteboard') }));

      expect(refusal('Plan', none)).toBe('No Panel is called "Plan". There are no whiteboards yet.');
    });
  });

  describe('a Dashboard to add a whiteboard to is found by its name, and one that does not exist is refused with the Dashboards there are', () => {
    it.each([
      { situation: 'its name', given: 'sales', workspaceId: 'ws-work', dashboardId: 'd-sales' },
      { situation: 'its Workspace and name', given: 'Home ▸ Day to day', workspaceId: 'ws-home', dashboardId: 'd-day' },
    ])('finds a Dashboard by $situation', ({ given, workspaceId, dashboardId }) => {
      const found = findDashboard(CATALOGUE, given);

      expect(found.ok && { workspaceId: found.workspaceId, dashboardId: found.dashboardId }).toEqual({ workspaceId, dashboardId });
    });

    it('refuses a Dashboard that does not exist, naming the ones there are, and never makes one', () => {
      const found = findDashboard(CATALOGUE, 'Roadmap');

      expect(found).toEqual({
        ok: false,
        refusal: 'No Dashboard is called "Roadmap". The Dashboards are Home: "Day to day"; Work: "Work", "Sales".',
      });
    });

    it('refuses a name Dashboards of two Workspaces share, in the form that settles it', () => {
      const twice = [...CATALOGUE, { workspace: workspace('ws-play', 'Play'), dashboards: [dashboard('ws-play', 'd-play-sales', 'Sales')], panels: [], layouts: [] }];

      const found = findDashboard(twice, 'Sales');

      expect(found).toEqual({
        ok: false,
        refusal: 'Several Dashboards are called "Sales": "Work ▸ Sales"; "Play ▸ Sales". Name one as Workspace ▸ Dashboard.',
      });
    });
  });

  describe('a call to read or add a whiteboard is read against what the tools say', () => {
    it.each([
      { situation: 'an argument the tool does not have', read: () => readBoardName({ board: 'Plan' }), said: 'board is not an argument of read_whiteboard; the arguments are whiteboard.' },
      { situation: 'a whiteboard that is not text', read: () => readBoardName({ whiteboard: 4 }), said: 'whiteboard must be the name of a whiteboard' },
      { situation: 'a Dashboard left out', read: () => readCreateWhiteboard({ name: 'Plan' }), said: 'dashboard must be the name of a Dashboard' },
      { situation: 'a name that is blank', read: () => readCreateWhiteboard({ dashboard: 'Work', name: '   ' }), said: 'name must be a name of 1 to 60 characters' },
      { situation: 'a name over two lines', read: () => readCreateWhiteboard({ dashboard: 'Work', name: 'Plan\nB' }), said: 'name must be a name of 1 to 60 characters' },
    ])('refuses $situation', ({ read, said }) => {
      const answer = read();

      expect(!answer.ok && answer.refusal).toContain(said);
    });

    it('lists the whiteboards where none is named, and trims the name it adds', () => {
      expect(readBoardName({})).toEqual({ ok: true, whiteboard: null });
      expect(readCreateWhiteboard({ dashboard: 'Work', name: '  Migration plan ' })).toEqual({ ok: true, dashboard: 'Work', name: 'Migration plan' });
    });

    it('names the Dashboards in the description of the tool that adds one, and requires both its arguments', () => {
      const tool = createWhiteboardTool(CATALOGUE);

      expect(tool.description).toContain('Dashboards: Home: "Day to day"; Work: "Work", "Sales".');
      expect(tool.inputSchema.required).toEqual(['dashboard', 'name']);
      expect(readWhiteboardTool().inputSchema.required).toEqual([]);
    });
  });

  describe('a whiteboard is told to the app with every row and its id', () => {
    const KINDS: LineKind[] = [
      { id: 'ws:leads-to', name: 'Leads to', style: 'solid', colour: 'slate', arrow: true, role: 'leads_to' },
      { id: 'ws:related', name: 'Related', style: 'solid', colour: 'grey', arrow: false, role: 'related' },
      { id: 'k-blocks', name: 'Blocks', style: 'dashed', colour: 'rose', arrow: true, role: null },
    ];
    const BOARD: WhiteboardRead = {
      panelId: 'panel-1',
      name: 'Plan',
      workspaceId: 'ws',
      cardWidth: 220,
      boxes: [
        { id: 'box-outer', panelId: 'panel-1', parentBoxId: null, label: 'Prepare', colour: 'sky', x: 10, y: 20, w: 400, h: 300, collapsed: false },
        { id: 'box-inner', panelId: 'panel-1', parentBoxId: 'box-outer', label: 'Pack', colour: null, x: 5.555, y: 6, w: 100, h: 80, collapsed: true },
      ],
      cards: [
        { id: 'card-1', panelId: 'panel-1', itemId: 'item-a', boxId: 'box-inner', x: 1, y: 2, title: 'Book the ferry', status: 'In progress' },
        { id: 'card-2', panelId: 'panel-1', itemId: 'item-b', boxId: null, x: 500, y: 0, title: 'Pay the deposit', status: 'Cancelled' },
      ],
      links: [{ id: 'link-1', fromItemId: 'item-a', toItemId: 'item-b', kindId: 'k-blocks', label: 'before Friday' }],
      lines: [
        {
          id: 'line-1',
          panelId: 'panel-1',
          x1: 0,
          y1: 0,
          x2: 50,
          y2: 60,
          label: 'maybe',
          start: { on: 'card-1', inside: null, side: 'right' },
          end: null,
        },
      ],
      lineKinds: KINDS,
    };

    it('tells each box with its parent, colour, place, size and whether it is collapsed', () => {
      const said = describeWhiteboard(BOARD, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('- box box-outer: "Prepare", colour sky, at (10, 20), size 400 x 300, on open space, expanded');
      expect(said).toContain('- box box-inner: "Pack", colour none, at (5.56, 6), size 100 x 80, in box box-outer, collapsed');
    });

    it('tells the card size every card is drawn at, Standard or Wide ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      expect(describeWhiteboard(BOARD, 'Home ▸ Day to day ▸ Plan', 'Untitled')).toContain('Card size Standard: every card is 220 wide and 100 tall.');
      expect(describeWhiteboard({ ...BOARD, cardWidth: 340 }, 'Home ▸ Day to day ▸ Plan', 'Untitled')).toContain('Card size Wide: every card is 340 wide and 100 tall.');
    });

    it('tells each card with its Item, title, status and box, a finished Item by its ending', () => {
      const said = describeWhiteboard(BOARD, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('- card card-1: item item-a "Book the ferry", status In progress, in box box-inner, at (1, 2)');
      expect(said).toContain('- card card-2: item item-b "Pay the deposit", status Cancelled, on open space, at (500, 0)');
    });

    it('tells each link by its kind, label and the two Items, and each free line by its ends', () => {
      const said = describeWhiteboard(BOARD, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('- link link-1: "Book the ferry" (item item-a) to "Pay the deposit" (item item-b), kind "Blocks", label "before Friday"');
      expect(said).toContain('- line line-1: from held to card-1, right side to point (50, 60), label "maybe"');
    });

    it('tells a hold on a card no longer on the board as the point the end is drawn at', () => {
      const said = describeWhiteboard({ ...BOARD, cards: BOARD.cards.filter((card) => card.id !== 'card-1') }, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('- line line-1: from point (');
      expect(said).not.toContain('held to card-1');
    });

    it('tells a hold on a box as held, and as its point once the box is gone', () => {
      const held = { ...BOARD, lines: [{ ...BOARD.lines[0]!, start: { on: 'box-inner', inside: null, side: 'left' as const } }] };

      expect(describeWhiteboard(held, 'Home ▸ Day to day ▸ Plan', 'Untitled')).toContain('from held to box-inner, left side');
      expect(describeWhiteboard({ ...held, boxes: [] }, 'Home ▸ Day to day ▸ Plan', 'Untitled')).toContain('from point (');
    });

    it('tells the Workspace’s line kinds beside Leads to and Related', () => {
      const said = describeWhiteboard(BOARD, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('Line kinds of the workspace: "Leads to" (id ws:leads-to), "Related" (id ws:related), "Blocks" (id k-blocks).');
    });

    it('says an empty board is empty, with each part at none', () => {
      const said = describeWhiteboard({ ...BOARD, boxes: [], cards: [], links: [], lines: [] }, 'Home ▸ Day to day ▸ Plan', 'Untitled');

      expect(said).toContain('It is empty: no boxes, cards or lines.');
      expect(said).toContain('Boxes (0):\nnone\nCards (0):\nnone');
    });
  });
});
