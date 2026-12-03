import { describe, expect, it } from 'vitest';
import {
  boardColumns,
  finishedRows,
  DONE_COLUMN_MS,
  NO_DASHBOARD_FILTER,
  type Filing,
  orderAfterColumnDrop,
  panelIsBoard,
  pickForColumn,
  pickSteps,
  type BoardColumn,
  type ChildRow,
  type Item,
  type Panel,
} from '../../../src/index.js';
import type { StageList } from '../../../src/stages.js';

/**
 * "Board view: a Panel can only be a list" (issue 1896): which column each card
 * is in is a pure function of the Workspace's read, and what a drop on a column
 * sends is the one status path every entry point uses.
 */

const NOW = Date.parse('2026-11-22T12:00:00.000Z');
const HOUR = 3_600_000;

const item = (id: string, over: Partial<Item> = {}): Item =>
  ({ id, title: id, startedAt: null, completedAt: null, waitingSince: null, stageId: null, dueDate: null, ...over }) as Item;
const started = (id: string, stageId: string | null, over: Partial<Item> = {}) => item(id, { startedAt: '2026-11-20T09:00:00.000Z', stageId, ...over });
const finishedAgo = (id: string, hours: number) =>
  item(id, { startedAt: '2026-11-20T09:00:00.000Z', completedAt: new Date(NOW - hours * HOUR).toISOString() });

const JOBS: StageList = {
  id: 'jobs',
  stages: [
    { id: 'applied', name: 'Applied', deleted: false },
    { id: 'interview', name: 'Interview', deleted: false },
    { id: 'old', name: 'Phone screen', deleted: true },
  ],
};
const WRITING: StageList = { id: 'writing', stages: [{ id: 'draft', name: 'Draft', deleted: false }] };
const panels = [
  { id: 'jobs-panel', name: 'Job search', stageListId: 'jobs' },
  { id: 'writing-panel', name: 'Writing', stageListId: 'writing' },
  { id: 'plain-panel', name: 'Today', stageListId: null },
];

function board(over: { panel?: string; rows?: Item[]; finished?: Item[]; items?: Item[]; children?: ChildRow[] }) {
  const panel = panels.find((one) => one.id === (over.panel ?? 'jobs-panel'))!;
  const rows = over.rows ?? [];
  return boardColumns({
    panel,
    panels,
    stageLists: [JOBS, WRITING],
    rows,
    finished: over.finished ?? [],
    items: over.items ?? [...rows, ...(over.finished ?? [])],
    children: over.children ?? [],
    now: NOW,
  });
}
const names = (columns: BoardColumn[]) => columns.map((column) => column.name);
const placed = (columns: BoardColumn[]) =>
  Object.fromEntries(columns.map((column) => [column.name, column.cards.map((card) => card.item.id)]));

describe('Panels', () => {
  describe('a Panel drawn as a board puts each card in exactly one column', () => {
    it.each([
      {
        situation: 'an Item to do is in To do',
        rows: [item('a')],
        column: 'To do',
        says: null,
      },
      {
        situation: 'an Item in a stage of this Panel’s list is in that stage’s column',
        rows: [started('a', 'interview')],
        column: 'Interview',
        says: null,
      },
      {
        situation: 'an Item In progress with no stage on a Panel with stages is Unsupported, and says so',
        rows: [started('a', null)],
        column: 'Unsupported',
        says: 'In progress, no stage',
      },
      {
        situation: 'an Item in another list’s stage is Unsupported, naming that stage and its Panel',
        rows: [started('a', 'draft')],
        column: 'Unsupported',
        says: 'Draft · Writing',
      },
      {
        situation: 'an Item in a deleted stage is Unsupported, naming the stage as deleted',
        rows: [started('a', 'old')],
        column: 'Unsupported',
        says: 'Phone screen (deleted)',
      },
    ])('$situation', ({ rows, column, says }) => {
      const columns = board({ rows });
      expect(placed(columns)[column]).toEqual(['a']);
      expect(columns.find((one) => one.name === column)!.cards[0]!.has).toBe(says);
    });

    it('lays the columns out as To do, each stage in order, Done, and Unsupported last', () => {
      expect(names(board({ rows: [started('a', null)] }))).toEqual(['To do', 'Applied', 'Interview', 'Done', 'Unsupported']);
    });

    it('draws no Unsupported column while nothing is unsupported', () => {
      expect(names(board({ rows: [item('a'), started('b', 'applied')] }))).toEqual(['To do', 'Applied', 'Interview', 'Done']);
    });

    it('draws one In progress column on a Panel without stages, whatever stage an Item is in', () => {
      const columns = board({ panel: 'plain-panel', rows: [started('a', null), started('b', 'draft')] });
      expect(names(columns)).toEqual(['To do', 'In progress', 'Done']);
      expect(placed(columns)['In progress']).toEqual(['a', 'b']);
    });

    it('keeps the Panel’s order within a column', () => {
      const columns = board({ rows: [started('c', 'applied'), started('a', 'applied'), started('b', 'applied')] });
      expect(placed(columns)['Applied']).toEqual(['c', 'a', 'b']);
    });

    it('holds in Done what was finished in the last day, and nothing older', () => {
      const columns = board({ finished: [finishedAgo('recent', 3), finishedAgo('edge', 23), finishedAgo('old', 30)] });
      expect(placed(columns)['Done']).toEqual(['recent', 'edge']);
    });

    it('draws a Filter panel as To do, In progress and Done, whatever list it still names, each Item in In progress whatever its stage', () => {
      const columns = boardColumns({
        panel: { id: 'filter', stageListId: 'writing', kind: 'filter' },
        panels: [...panels, { id: 'filter', name: 'Everything', stageListId: 'writing' }],
        stageLists: [JOBS, WRITING],
        rows: [started('a', 'draft'), started('b', 'interview')],
        finished: [],
        items: [],
        children: [],
        now: NOW,
      });
      expect(names(columns)).toEqual(['To do', 'In progress', 'Done']);
      expect(placed(columns)['In progress']).toEqual(['a', 'b']);
    });
  });

  describe('only a top-level Item is a card', () => {
    const parent = started('parent', 'interview', { childrenCount: 2, childrenDone: 1 });
    const kid = item('kid');
    const other = started('other', null);
    const rows = [parent, kid, other];
    const children: ChildRow[] = [
      { parentId: 'parent', childId: 'kid', position: 0 },
      { parentId: 'parent', childId: 'other', position: 1 },
    ];

    it('draws an open child inside a finished parent’s card in Done, never as a card of its own', () => {
      const done = finishedAgo('done-parent', 3);
      const columns = board({ rows: [item('open-kid')], finished: [done], children: [{ parentId: 'done-parent', childId: 'open-kid', position: 0 }] });
      expect(placed(columns)).toMatchObject({ 'To do': [], Done: ['done-parent'] });
      expect(columns.find((column) => column.name === 'Done')!.cards[0]!.children.map((child) => child.id)).toEqual(['open-kid']);
    });

    it('keeps an open Item a card when the only Item holding it is not drawn, a finished one older than a day or one inside a card', () => {
      const stale = finishedAgo('stale-parent', 30);
      expect(placed(board({ rows: [item('kid')], finished: [stale], children: [{ parentId: 'stale-parent', childId: 'kid', position: 0 }] }))['To do']).toEqual(['kid']);

      const inner = finishedAgo('inner', 3);
      const columns = board({
        rows: [item('outer'), item('grandkid')],
        finished: [inner],
        children: [
          { parentId: 'outer', childId: 'inner', position: 0 },
          { parentId: 'inner', childId: 'grandkid', position: 0 },
        ],
      });
      expect(placed(columns)['To do']).toEqual(['outer', 'grandkid']);
    });

    it('draws a child filed on the Panel inside its parent’s card, never as a card of its own', () => {
      const columns = board({ rows, children });
      expect(placed(columns)).toMatchObject({ 'To do': [], Interview: ['parent'] });
      expect(columns.map((column) => column.name)).not.toContain('Unsupported');
      expect(columns.find((column) => column.name === 'Interview')!.cards[0]!.children.map((child) => child.id)).toEqual(['kid', 'other']);
    });

    it('draws a child whose parent this board does not show as a card', () => {
      const columns = board({ rows: [kid], children, items: [parent, kid] });
      expect(placed(columns)['To do']).toEqual(['kid']);
    });
  });

  describe('a card dropped on a column sends the change that column means', () => {
    const column = (kind: BoardColumn['kind'], stageId?: string) => ({ kind, ...(stageId && { stageId }) });
    const todo = { status: 'to_do', started: false, waiting: false, stage: null } as const;
    const inInterview = { status: 'in_progress', started: true, waiting: false, stage: 'interview' } as const;

    it.each([
      { situation: 'onto a stage, it is started in that stage', drop: column('stage', 'interview'), from: todo, sends: [{ name: 'set_started', started: true, stage: 'interview' }] },
      { situation: 'onto To do, it is To do', drop: column('to_do'), from: inInterview, sends: [{ name: 'set_started', started: false }] },
      { situation: 'onto In progress, it is started with no stage', drop: column('in_progress'), from: inInterview, sends: [{ name: 'set_started', started: true, stage: null }] },
      { situation: 'onto Done, it is finished', drop: column('done'), from: inInterview, sends: [{ name: 'set_done', done: true }] },
    ])('$situation', ({ drop, from, sends }) => {
      expect(pickSteps(from, pickForColumn(drop)!)).toEqual(sends);
    });

    it.each([
      { situation: 'onto an ending, it is finished with that ending', drop: { kind: 'ending', endingId: 'rejected' }, from: inInterview, sends: [{ name: 'set_done', done: true, ending: 'rejected' }] },
      { situation: 'onto another ending, only the ending changes', drop: { kind: 'ending', endingId: 'withdrew' }, from: { status: 'done', started: true, waiting: false, stage: 'interview', ending: 'rejected' }, sends: [{ name: 'set_done', done: true, ending: 'withdrew' }] },
      { situation: 'onto the Closed column itself, it is finished plain', drop: { kind: 'closed' }, from: inInterview, sends: [{ name: 'set_done', done: true }] },
      { situation: 'a closed card onto a stage reopens it there, which clears the ending', drop: column('stage', 'interview'), from: { status: 'done', started: true, waiting: false, stage: 'applied', ending: 'rejected' }, sends: [{ name: 'set_done', done: false, stage: 'interview' }] },
    ] as const)('$situation', ({ drop, from, sends }) => {
      expect(pickSteps(from, pickForColumn(drop)!)).toEqual(sends);
    });

    it('is not a drop target on Unsupported', () => {
      expect(pickForColumn(column('unsupported'))).toBeNull();
    });
  });

  describe('a card dropped among its column’s cards on a Panel in manual order changes the Panel’s order', () => {
    // The Panel holds more than the column draws: x and y are in other columns.
    const held = ['x', 'a', 'y', 'b', 'c'];

    it.each([
      { situation: 'before an earlier card', moved: 'c', among: ['a', 'b', 'c'], at: 0, order: ['x', 'c', 'a', 'y', 'b'] },
      { situation: 'between two cards', moved: 'a', among: ['a', 'b', 'c'], at: 1, order: ['x', 'y', 'b', 'a', 'c'] },
      { situation: 'after the last card', moved: 'a', among: ['a', 'b', 'c'], at: 2, order: ['x', 'y', 'b', 'c', 'a'] },
      { situation: 'where it already is', moved: 'a', among: ['a', 'b', 'c'], at: 0, order: held },
    ])('$situation', ({ moved, among, at, order }) => {
      expect(orderAfterColumnDrop(held, moved, among, at)).toEqual(order);
    });
  });

  describe('a Panel with endings draws one Closed column after its steps, in Done’s place', () => {
    const WITH_ENDINGS: StageList = {
      ...JOBS,
      endings: [
        { id: 'rejected', name: 'Rejected', deleted: false },
        { id: 'withdrew', name: 'Withdrew', deleted: false },
        { id: 'gone', name: 'No reply', deleted: true },
      ],
    };
    const closedAgo = (id: string, hours: number, endingId: string | null) =>
      item(id, { completedAt: new Date(NOW - hours * HOUR).toISOString(), endingId });
    function withEndings(over: { closed: Item[]; held?: string[]; stored?: { endingId: string | null; count: number }[]; today?: boolean; rows?: Item[] }) {
      const rows = over.rows ?? [];
      return boardColumns({
        panel: panels[0]!,
        panels,
        stageLists: [WITH_ENDINGS, WRITING],
        rows,
        finished: [],
        items: [...rows, ...over.closed],
        children: [],
        now: NOW,
        closed: {
          items: over.closed,
          held: new Set(over.held ?? over.closed.map((one) => one.id)),
          stored: over.stored ?? [],
          today: over.today ?? false,
        },
      });
    }
    const closedColumn = (columns: BoardColumn[]) => columns.find((column) => column.kind === 'closed')!;
    const counts = (columns: BoardColumn[]) => Object.fromEntries(closedColumn(columns).rows!.map((row) => [row.name, row.count]));

    it('has the steps, then Closed, and no Done column', () => {
      expect(names(withEndings({ closed: [] }))).toEqual(['To do', 'Applied', 'Interview', 'Closed']);
    });

    it('lists Done while something is closed plain and then each live ending, counting the closings the read holds and the older ones it counts', () => {
      const columns = withEndings({
        closed: [closedAgo('r1', 1, 'rejected'), closedAgo('r2', 2, 'rejected'), closedAgo('r3', 3, 'rejected'), closedAgo('d1', 3, null)],
        stored: [
          { endingId: 'rejected', count: 9 },
          { endingId: 'withdrew', count: 2 },
          { endingId: null, count: 1 },
        ],
      });

      expect(counts(columns)).toEqual({ Done: 2, Rejected: 12, Withdrew: 2 });
      expect(closedColumn(columns).count).toBe(16);
      expect(closedColumn(columns).rows!.map((row) => row.name)).toEqual(['Done', 'Rejected', 'Withdrew']);
    });

    it('counts every ending as 0 where nothing was closed, with no Done row', () => {
      expect(counts(withEndings({ closed: [] }))).toEqual({ Rejected: 0, Withdrew: 0 });
    });

    it('has a Done row only while it holds Items closed plain', () => {
      const none = withEndings({ closed: [closedAgo('r1', 1, 'rejected')] });
      const one = withEndings({ closed: [closedAgo('p1', 1, null)] });
      const older = withEndings({ closed: [], stored: [{ endingId: null, count: 3 }] });
      const today = withEndings({ today: true, closed: [closedAgo('p1', 1, null)] });

      expect(closedColumn(none).rows!.map((row) => row.name)).toEqual(['Rejected', 'Withdrew']);
      expect(closedColumn(one).rows!.map((row) => row.name)).toEqual(['Done', 'Rejected', 'Withdrew']);
      expect(closedColumn(older).rows!.map((row) => row.name)).toEqual(['Done', 'Rejected', 'Withdrew']);
      expect(closedColumn(today).rows!.map((row) => row.name)).toEqual(['Done', 'Rejected', 'Withdrew']);
    });

    it('does not count a page’s Item twice: the read’s count already holds it', () => {
      const columns = withEndings({
        closed: [closedAgo('now', 1, 'rejected'), closedAgo('old', 100, 'rejected')],
        held: ['now'],
        stored: [{ endingId: 'rejected', count: 1 }],
      });

      expect(counts(columns).Rejected).toBe(2);
      expect(closedColumn(columns).rows![0]!.cards.map((card) => card.item.id)).toEqual(['now', 'old']);
    });

    it('lists the cards of a row newest closed first, and the same order for two closed together', () => {
      const columns = withEndings({ closed: [closedAgo('a', 5, 'rejected'), closedAgo('c', 1, 'rejected'), closedAgo('b', 5, 'rejected')] });

      expect(closedColumn(columns).rows![0]!.cards.map((card) => card.item.id)).toEqual(['c', 'b', 'a']);
    });

    it('gives a deleted ending its own row, named as deleted, only while something is closed with it', () => {
      const kept = withEndings({ closed: [closedAgo('a', 1, 'gone')] });
      const none = withEndings({ closed: [] });

      expect(closedColumn(kept).rows!.map((row) => row.name)).toEqual(['Rejected', 'Withdrew', 'No reply (deleted)']);
      expect(closedColumn(none).rows!.map((row) => row.name)).toEqual(['Rejected', 'Withdrew']);
    });

    it('drops on an ending’s row as Done with that ending', () => {
      const row = closedColumn(withEndings({ closed: [] })).rows![0]!;

      expect(pickSteps({ status: 'to_do', started: false, waiting: false }, pickForColumn(row)!)).toEqual([
        { name: 'set_done', done: true, ending: 'rejected' },
      ]);
    });

    it('says Closed today, and counts only what it holds, for the last day alone', () => {
      const columns = withEndings({
        today: true,
        closed: [closedAgo('a', 2, 'rejected')],
        stored: [{ endingId: 'rejected', count: 9 }],
      });

      expect(closedColumn(columns).name).toBe('Closed today');
      expect(counts(columns)).toEqual({ Rejected: 1, Withdrew: 0 });
    });

    it('draws a Panel without endings with Done, as before', () => {
      expect(names(board({ rows: [item('a')] }))).toEqual(['To do', 'Applied', 'Interview', 'Done']);
    });

    it('keeps an open child inside a closed card out of the steps', () => {
      const parent = closedAgo('parent', 1, 'rejected');
      const columns = boardColumns({
        panel: panels[0]!,
        panels,
        stageLists: [WITH_ENDINGS],
        rows: [item('kid')],
        finished: [],
        items: [parent, item('kid')],
        children: [{ parentId: 'parent', childId: 'kid', position: 0 }],
        now: NOW,
        closed: { items: [parent], held: new Set(['parent']), stored: [], today: false },
      });

      expect(placed(columns)['To do']).toEqual([]);
      expect(closedColumn(columns).rows![0]!.cards[0]!.children.map((child) => child.id)).toEqual(['kid']);
    });
  });

  describe('the view is a board only where there are rows to draw', () => {
    const view = (kind: Panel['kind'], v: Panel['view']) => panelIsBoard({ kind, view: v });
    it.each([
      { situation: 'a Panel of items switched to a board', kind: 'items', view: 'board', board: true },
      { situation: 'a Filter switched to a board', kind: 'filter', view: 'board', board: true },
      { situation: 'a Panel never switched', kind: 'items', view: null, board: false },
      { situation: 'a Panel switched back to a list', kind: 'items', view: 'list', board: false },
      { situation: 'a Panel of a kind this release cannot draw, whatever it says', kind: 'timeline', view: 'board', board: false },
      { situation: 'a whiteboard, whatever it says', kind: 'whiteboard', view: 'board', board: false },
    ] as const)('$situation', ({ kind, view: v, board: expected }) => {
      expect(view(kind, v)).toBe(expected);
    });
  });

  describe('Done holds what was finished in the last day that the Panel would show', () => {
    const own = (id: string, over: Partial<Item> = {}) => ({ ...finishedAgo(id, 3), ...over });
    const filed = (panelId: string, ...ids: string[]): Filing[] => ids.map((itemId, position) => ({ itemId, panelId, position }) as Filing);
    const itemsPanel = { id: 'p', kind: 'items', filter: null, sort: null } as unknown as Panel;
    const filterOf = (conditions: unknown[]) => ({ id: 'f', kind: 'filter', sort: null, filter: { sets: [conditions.map((one) => [one])], groupBy: 'none' } }) as unknown as Panel;
    const read = (panel: Panel, items: Item[], filings: Filing[], filter = NO_DASHBOARD_FILTER) =>
      finishedRows(
        panel,
        { items, filings, panelsInWorkspace: [itemsPanel, panel], dashboards: [], filter, withAttachments: new Set(), withRun: new Set(), today: '2026-11-22' },
        NOW,
        DONE_COLUMN_MS,
      ).map((item) => item.id);

    it('is, on a Panel of items, those filed on it that were finished in the last day, newest first', () => {
      const items = [finishedAgo('older', 10), finishedAgo('newer', 2), finishedAgo('stale', 30), finishedAgo('elsewhere', 1)];
      expect(read(itemsPanel, items, [...filed('p', 'older', 'newer', 'stale'), ...filed('other', 'elsewhere')])).toEqual(['newer', 'older']);
    });

    it('is, on a Filter, those finished in the last day that meet its conditions as if reopened', () => {
      const high = own('high', { priority: 'high' } as Partial<Item>);
      const low = own('low', { priority: 'low' } as Partial<Item>);
      const inProgress = filterOf([{ field: 'status', values: ['in_progress'] }, { field: 'priority', values: ['high'] }]);
      expect(read(inProgress, [high, low], filed('p', 'high', 'low'))).toEqual(['high']);
    });

    it('is narrowed by the Dashboard filter as the open rows are', () => {
      const high = own('high', { priority: 'high' } as Partial<Item>);
      const low = own('low', { priority: 'low' } as Partial<Item>);
      const narrowed = { ...NO_DASHBOARD_FILTER, priorities: ['high'] } as typeof NO_DASHBOARD_FILTER;
      expect(read(itemsPanel, [high, low], filed('p', 'high', 'low'), narrowed)).toEqual(['high']);
    });
  });
});
