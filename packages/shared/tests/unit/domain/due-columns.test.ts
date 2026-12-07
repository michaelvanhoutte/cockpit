import { describe, expect, it } from 'vitest';
import {
  NO_DASHBOARD_FILTER,
  dueColumns,
  panelIsDueBoard,
  panelRows,
  panelSchema,
  type Filing,
  type Item,
  type Panel,
  type PanelContents,
} from '../../../src/index.js';

/**
 * "Panels: tasks can't be seen or planned by when they are due…" (issue 2220):
 * which column a due date falls in is a pure function of the date and of today,
 * which every case here hands in.
 */

const task = (id: string, dueDate: string | null, over: Partial<Item> = {}): Item => ({ id, title: id, dueDate, completedAt: null, ...over }) as Item;

/** The names of the columns drawn, in order, and where each task sits. */
function placed(today: string, tasks: Item[]) {
  const columns = dueColumns(tasks, today);
  return {
    drawn: columns.map((column) => column.name),
    in: Object.fromEntries(columns.map((column) => [column.name, column.cards.map((card) => card.id)])) as Record<string, string[]>,
  };
}

describe('Panels', () => {
  describe('a task sits in the board by due date’s column its date falls in, measured from today', () => {
    // Monday 7 December 2026 unless a row says otherwise.
    it.each([
      { situation: 'due the Friday before', today: '2026-12-07', due: '2026-12-04', column: 'Overdue' },
      { situation: 'due today', today: '2026-12-07', due: '2026-12-07', column: 'Today' },
      { situation: 'due tomorrow', today: '2026-12-07', due: '2026-12-08', column: 'Tomorrow' },
      { situation: 'due on Wednesday of this week', today: '2026-12-07', due: '2026-12-09', column: 'This week' },
      { situation: 'due on the Sunday that ends this week', today: '2026-12-07', due: '2026-12-13', column: 'This week' },
      { situation: 'due on the Monday that starts next week', today: '2026-12-07', due: '2026-12-14', column: 'Next week' },
      { situation: 'due on the Sunday that ends next week', today: '2026-12-07', due: '2026-12-20', column: 'Next week' },
      { situation: 'due the Monday after next week', today: '2026-12-07', due: '2026-12-21', column: 'Later' },
      { situation: 'due 70 days out, which a list hides', today: '2026-12-07', due: '2027-02-15', column: 'Later' },
      { situation: 'with no due date', today: '2026-12-07', due: null, column: 'No date' },
      { situation: 'due Sunday, seen on the Saturday before', today: '2026-12-12', due: '2026-12-13', column: 'Tomorrow' },
      { situation: 'due Monday, seen on the Sunday before', today: '2026-12-13', due: '2026-12-14', column: 'Tomorrow' },
      { situation: 'due Tuesday, seen on the Sunday before', today: '2026-12-13', due: '2026-12-15', column: 'Next week' },
      { situation: 'due the Monday after, seen on a Tuesday across a new year', today: '2026-12-29', due: '2027-01-04', column: 'Next week' },
      { situation: 'due the Sunday after, seen on a Tuesday across a new year', today: '2026-12-29', due: '2027-01-10', column: 'Next week' },
      { situation: 'due in February, seen in a leap year’s January', today: '2028-01-31', due: '2028-02-29', column: 'Later' },
    ])('$situation', ({ today, due, column }) => {
      expect(placed(today, [task('a', due)]).in[column]).toEqual(['a']);
    });
  });

  describe('Later is dropped on from the first day after next week', () => {
    it.each([
      { situation: 'a Monday', today: '2026-12-07', from: '2026-12-21' },
      { situation: 'a Sunday, which ends the week', today: '2026-12-13', from: '2026-12-21' },
      { situation: 'a Tuesday across a new year', today: '2026-12-29', from: '2027-01-11' },
    ])('starts on $from on $situation', ({ today, from }) => {
      const columns = dueColumns([], today);

      expect(columns.find((column) => column.name === 'Later')!.from).toBe(from);
      expect(columns.filter((column) => column.from !== undefined)).toHaveLength(1);
    });
  });

  describe('a column with no day left is not drawn', () => {
    const every = ['Overdue', 'Today', 'Tomorrow', 'This week', 'Next week', 'Later', 'No date'];
    it.each([
      { situation: 'on a Monday', today: '2026-12-07', drawn: every },
      { situation: 'on a Friday, whose This week is only the Saturday and the Sunday', today: '2026-12-11', drawn: every },
      { situation: 'on a Saturday, whose tomorrow is the end of the week', today: '2026-12-12', drawn: every.filter((name) => name !== 'This week') },
      { situation: 'on a Sunday, which is the end of the week', today: '2026-12-13', drawn: every.filter((name) => name !== 'This week') },
    ])('$situation', ({ today, drawn }) => {
      expect(placed(today, []).drawn).toEqual(drawn);
    });
  });

  describe('the cards in a column go soonest first, then in the order the Panel holds them', () => {
    it.each([
      { situation: 'two cards in This week, Friday handed in before Wednesday', handed: [task('friday', '2026-12-11'), task('wednesday', '2026-12-09')], column: 'This week', order: ['wednesday', 'friday'] },
      {
        situation: 'two cards due the same day',
        handed: [task('second', '2026-12-10'), task('first', '2026-12-10')],
        column: 'This week',
        order: ['second', 'first'],
      },
      { situation: 'overdue cards, the longest overdue first', handed: [task('recent', '2026-12-06'), task('old', '2026-11-01')], column: 'Overdue', order: ['old', 'recent'] },
      { situation: 'cards with no date', handed: [task('b', null), task('a', null)], column: 'No date', order: ['b', 'a'] },
    ])('$situation', ({ handed, column, order }) => {
      expect(placed('2026-12-07', handed).in[column]).toEqual(order);
    });
  });

  describe('the board by due date holds the Panel’s open top-level Items, the later ones included', () => {
    const panel = { id: 'p', kind: 'items', filter: null, sort: null } as unknown as Panel;
    const filed = (...ids: string[]): Filing[] => ids.map((itemId, position) => ({ itemId, panelId: 'p', position }) as Filing);
    const contents = (items: Item[], over: Partial<PanelContents> = {}): PanelContents => ({
      items,
      filings: filed(...items.map((one) => one.id)),
      panelsInWorkspace: [panel],
      dashboards: [],
      filter: NO_DASHBOARD_FILTER,
      withAttachments: new Set(),
      withRun: new Set(),
      today: '2026-12-07',
      ...over,
    });
    const shown = (items: Item[], over: Partial<PanelContents> = {}) => panelRows(panel, { ...contents(items, over), hideLater: false }).rows.map((one) => one.id);

    it('draws a task due 70 days out, which a list hides, and counts it once', () => {
      const far = task('far', '2027-02-15');
      expect(panelRows(panel, { ...contents([far]), hideLater: true }).rows).toEqual([]);
      expect(shown([far])).toEqual(['far']);
    });

    it('draws no finished task', () => {
      expect(shown([task('done', '2026-12-07', { completedAt: '2026-12-06T09:00:00.000Z' }), task('open', '2026-12-07')])).toEqual(['open']);
    });

    it('draws a child under its parent and not as a card of its own', () => {
      // A child is filed on no Panel: only the parent is.
      const parent = task('parent', '2026-12-09');
      const child = task('child', '2026-12-07');
      const items = [parent, child];
      expect(shown(items, { filings: filed('parent'), children: [{ parentId: 'parent', childId: 'child', position: 0 }] })).toEqual(['parent']);
    });

    it('draws only the matching tasks while a Dashboard filter is on, so the counts narrow', () => {
      const items = [task('write', '2026-12-07', { title: 'Write the report' }), task('call', '2026-12-09', { title: 'Call the bank' })];
      const rows = shown(items, { filter: { ...NO_DASHBOARD_FILTER, text: 'report' } });
      expect(rows).toEqual(['write']);
      expect(placed('2026-12-07', items.filter((one) => rows.includes(one.id))).in['This week']).toEqual([]);
    });
  });

  describe('the view is the board by due date only where there are rows to draw, and a release that does not know it reads a list', () => {
    const due = (kind: Panel['kind'], view: Panel['view']) => panelIsDueBoard({ kind, view });
    it.each([
      { situation: 'a Panel of items switched to it', kind: 'items', view: 'due', board: true },
      { situation: 'a Filter switched to it', kind: 'filter', view: 'due', board: true },
      { situation: 'a Panel switched to the board by step', kind: 'items', view: 'board', board: false },
      { situation: 'a Panel never switched', kind: 'items', view: null, board: false },
      { situation: 'a whiteboard, whatever it says', kind: 'whiteboard', view: 'due', board: false },
    ] as const)('$situation', ({ kind, view, board }) => {
      expect(due(kind, view)).toBe(board);
    });

    it('reads a stored view this release has never heard of as a list', () => {
      const stored = { id: 'p', tenantId: 't', dashboardId: 'd', name: 'Tasks', kind: 'items', view: 'calendar' };
      expect(panelSchema.parse(stored).view).toBeNull();
      expect(panelSchema.parse({ ...stored, view: 'due' }).view).toBe('due');
    });
  });
});
