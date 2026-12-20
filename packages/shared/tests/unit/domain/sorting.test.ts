import { describe, expect, it } from 'vitest';
import type { Item, Priority } from '../../../src/domain/item.js';
import type { Panel, PanelSort } from '../../../src/domain/panel.js';
import { categoriesDrawn, datesDrawn, groupedByCategory, groupingOf, inSortOrder, orderOf, sortOf } from '../../../src/domain/sorting.js';

/**
 * L1: the order a sorted Panel draws its rows in is worked out from what it
 * already holds, so it is pure logic with nothing to prove against a store. That
 * a sort is kept on the Panel is apps/api/tests/integration/http/panels.test.ts;
 * that the board draws its rows through this is
 * apps/web/tests/unit/components/PanelBoard.test.tsx.
 *
 * Every list below is handed over in the order you set, which is what a full
 * tie falls back to.
 */

function anItem(
  id: string,
  holding: {
    title?: string;
    dueDate?: string | null;
    priority?: Priority | null;
    createdAt?: string;
    category?: string | null;
  } = {},
): Item {
  return {
    id,
    tenantId: 'tenant',
    workspaceId: 'ws-work',
    workspaceDecided: true,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    title: holding.title ?? id,
    capturedMessage: null,
    description: null,
    textsSettledAt: null,
    textsProposedAt: null,
    readings: null,
    proposedPanelId: null,
    proposedPanelReason: null,
    proposedPanelFit: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: holding.category ?? null,
    colour: null,
    sourceResolvedAt: null,
    nextAction: null,
    completedAt: null,
    startedAt: null,
    priority: holding.priority ?? null,
    prioritySetAt: null,
    dueDateChosenAt: null,
    capturedTimeZone: null,
    dueDate: holding.dueDate ?? null,
    dueDateSetAt: null,
    unseen: false,
    deletedAt: null,
    createdAt: holding.createdAt ?? '2026-08-31T08:00:00.000Z',
    updatedAt: '2026-08-31T08:00:00.000Z',
  };
}

const ids = (items: readonly Item[]) => items.map((item) => item.id);

describe('Panels', () => {
  describe('a sorted panel draws its rows by the first criterion, then the next wherever two tie, then the order you set', () => {
    it.each([
      {
        situation: 'Title, A to Z whatever the case',
        items: [anItem('b', { title: 'banana' }), anItem('c', { title: 'Cherry' }), anItem('a', { title: 'Apple' })],
        field: 'title' as const,
        ascending: ['a', 'b', 'c'],
      },
      {
        situation: 'Priority, Low to High',
        items: [anItem('high', { priority: 'high' }), anItem('low', { priority: 'low' }), anItem('normal', { priority: 'normal' })],
        field: 'priority' as const,
        ascending: ['low', 'normal', 'high'],
      },
      {
        situation: 'Created, oldest first',
        items: [
          anItem('new', { createdAt: '2026-09-03T08:00:00.000Z' }),
          anItem('old', { createdAt: '2026-09-01T08:00:00.000Z' }),
          anItem('mid', { createdAt: '2026-09-02T08:00:00.000Z' }),
        ],
        field: 'createdAt' as const,
        ascending: ['old', 'mid', 'new'],
      },
      {
        situation: 'Due date, soonest first',
        items: [anItem('later', { dueDate: '2026-10-01' }), anItem('soon', { dueDate: '2026-09-20' }), anItem('mid', { dueDate: '2026-09-25' })],
        field: 'dueDate' as const,
        ascending: ['soon', 'mid', 'later'],
      },
    ])('by $situation, and the reverse descending', ({ items, field, ascending }) => {
      expect(ids(inSortOrder(items, [{ field, direction: 'asc' }]))).toEqual(ascending);
      expect(ids(inSortOrder(items, [{ field, direction: 'desc' }]))).toEqual([...ascending].reverse());
    });

    it('breaks a tie on the first criterion by the second', () => {
      const items = [
        anItem('same-day-low', { dueDate: '2026-09-20', priority: 'low' }),
        anItem('later-high', { dueDate: '2026-09-25', priority: 'high' }),
        anItem('same-day-high', { dueDate: '2026-09-20', priority: 'high' }),
      ];
      const sort: PanelSort = [
        { field: 'dueDate', direction: 'asc' },
        { field: 'priority', direction: 'desc' },
      ];

      expect(ids(inSortOrder(items, sort))).toEqual(['same-day-high', 'same-day-low', 'later-high']);
    });

    it('keeps the order you set where every criterion ties', () => {
      const items = [
        anItem('set-first', { priority: 'high' }),
        anItem('set-second', { priority: 'high' }),
        anItem('set-third', { priority: 'high' }),
      ];

      expect(ids(inSortOrder(items, [{ field: 'priority', direction: 'desc' }]))).toEqual([
        'set-first',
        'set-second',
        'set-third',
      ]);
    });
  });

  describe('titles sort by the locale they are asked to, and by the runtime’s own where none is asked', () => {
    const titles = [anItem('z', { title: 'Zebra' }), anItem('a-umlaut', { title: 'Ärlig' }), anItem('a', { title: 'Apa' })];
    const byTitle = [{ field: 'title' as const, direction: 'asc' as const }];

    it.each([
      { language: 'English', locale: 'en', ordered: ['a', 'a-umlaut', 'z'] },
      // Swedish keeps Ä after Z, which English files with A.
      { language: 'Swedish', locale: 'sv', ordered: ['a', 'z', 'a-umlaut'] },
    ])('puts them in $language order', ({ locale, ordered }) => {
      expect(ids(inSortOrder(titles, byTitle, locale))).toEqual(ordered);
    });
  });

  describe('an item with no value for a criterion goes after every item that has one, in either direction', () => {
    it.each([
      {
        situation: 'no due date',
        field: 'dueDate' as const,
        items: [anItem('none'), anItem('late', { dueDate: '2026-10-01' }), anItem('soon', { dueDate: '2026-09-20' })],
      },
      {
        situation: 'no priority',
        field: 'priority' as const,
        items: [anItem('none'), anItem('late', { priority: 'high' }), anItem('soon', { priority: 'low' })],
      },
      {
        situation: 'no title',
        field: 'title' as const,
        items: [anItem('none', { title: '  ' }), anItem('late', { title: 'Zebra' }), anItem('soon', { title: 'Apple' })],
      },
    ])('$situation', ({ field, items }) => {
      expect(ids(inSortOrder(items, [{ field, direction: 'asc' }]))).toEqual(['soon', 'late', 'none']);
      expect(ids(inSortOrder(items, [{ field, direction: 'desc' }]))).toEqual(['late', 'soon', 'none']);
    });
  });

  describe('sorted by Category first, the rows run A to Z by category, no category last, then by the next criterion, then the order you set', () => {
    const rows = [
      anItem('natuur', { category: 'Natuur' }),
      anItem('none', { category: null }),
      anItem('wiskunde-later', { category: 'Wiskunde', dueDate: '2026-10-05' }),
      anItem('muziek', { category: 'Muziek' }),
      anItem('wiskunde-friday', { category: 'Wiskunde', dueDate: '2026-09-04' }),
    ];
    const category = (direction: 'asc' | 'desc') => ({ field: 'category' as const, direction });

    it.each([
      { situation: 'ascending', direction: 'asc' as const, ordered: ['muziek', 'natuur', 'wiskunde-later', 'wiskunde-friday', 'none'] },
      { situation: 'descending', direction: 'desc' as const, ordered: ['wiskunde-later', 'wiskunde-friday', 'natuur', 'muziek', 'none'] },
    ])('$situation, the Items with no category still last', ({ direction, ordered }) => {
      expect(ids(inSortOrder(rows, [category(direction)]))).toEqual(ordered);
    });

    it('inside a category, goes by the next criterion', () => {
      const sorted = inSortOrder(rows, [category('asc'), { field: 'dueDate', direction: 'asc' }]);
      expect(ids(sorted)).toEqual(['muziek', 'natuur', 'wiskunde-friday', 'wiskunde-later', 'none']);
    });

    it('inside a category, leaves the order you set when Category is all of the sort', () => {
      expect(ids(inSortOrder(rows, [category('asc')])).filter((id) => id.startsWith('wiskunde'))).toEqual(['wiskunde-later', 'wiskunde-friday']);
    });

    it('reads “natuur” and “Natuur” as one category', () => {
      const spelt = [anItem('big', { category: 'Natuur' }), anItem('wiskunde', { category: 'Wiskunde' }), anItem('small', { category: 'natuur' })];
      expect(ids(inSortOrder(spelt, [category('asc')]))).toEqual(['big', 'small', 'wiskunde']);
    });

    it('only breaks ties as a later criterion: by date first, category inside a date', () => {
      const dated = [
        anItem('wiskunde-late', { category: 'Wiskunde', dueDate: '2026-09-20' }),
        anItem('natuur-soon', { category: 'Natuur', dueDate: '2026-09-04' }),
        anItem('muziek-late', { category: 'Muziek', dueDate: '2026-09-20' }),
      ];
      const sort: PanelSort = [{ field: 'dueDate', direction: 'asc' }, category('asc')];
      expect(ids(inSortOrder(dated, sort))).toEqual(['natuur-soon', 'muziek-late', 'wiskunde-late']);
    });
  });

  describe('a Panel with categories switched on draws headings, and the sort orders each one', () => {
    const panel = (over: Partial<Panel>): Panel => ({ id: 'p', kind: 'items', sort: null, ...over }) as Panel;
    const due: PanelSort = [{ field: 'dueDate', direction: 'asc' }];
    const rows = [
      anItem('wiskunde', { category: 'Wiskunde', dueDate: '2026-09-01' }),
      anItem('none', { dueDate: '2026-09-02' }),
      anItem('natuur-late', { category: 'Natuur', dueDate: '2026-09-20' }),
      anItem('natuur-soon', { category: 'Natuur', dueDate: '2026-09-04' }),
    ];

    it.each([
      { situation: 'switched on and sorted', over: { showCategories: true, sort: due }, drawn: true },
      { situation: 'switched off', over: { showCategories: false, sort: due }, drawn: false },
      { situation: 'switched on under Manual, which is kept but draws none', over: { showCategories: true, sort: null }, drawn: false },
      { situation: 'a Filter', over: { kind: 'filter' as const, showCategories: true, sort: due }, drawn: false },
      { situation: 'a copy from before the switch, sorted by Category first', over: { sort: [{ field: 'category', direction: 'asc' }, ...due] as PanelSort }, drawn: true },
      { situation: 'a copy from before the switch, sorted by Due date', over: { sort: due }, drawn: false },
    ])('is drawn under headings when $situation: $drawn', ({ over, drawn }) => {
      expect(categoriesDrawn(panel(over))).toBe(drawn);
    });

    it.each([
      { situation: 'grouped by date and sorted', over: { groupedBy: 'date' as const, sort: due }, dates: true, categories: false },
      { situation: 'grouped by date under Manual, where days need no sort', over: { groupedBy: 'date' as const, sort: null }, dates: true, categories: false },
      { situation: 'grouped by category and sorted', over: { groupedBy: 'category' as const, sort: due }, dates: false, categories: true },
      { situation: 'grouped by category under Manual, which draws none', over: { groupedBy: 'category' as const, sort: null }, dates: false, categories: false },
      { situation: 'grouped by nothing, though the older switch says on', over: { groupedBy: 'none' as const, showCategories: true, sort: due }, dates: false, categories: false },
      { situation: 'a Filter, whatever it holds', over: { kind: 'filter' as const, groupedBy: 'date' as const, sort: due }, dates: false, categories: false },
      { situation: 'a copy from before the choice, switched on', over: { showCategories: true, sort: due }, dates: false, categories: true },
    ])('draws the headings of one grouping at most when $situation', ({ over, dates, categories }) => {
      expect(datesDrawn(panel(over))).toBe(dates);
      expect(categoriesDrawn(panel(over))).toBe(categories);
    });

    it('reads one grouping from the choice, else from the older switch, else from the sort', () => {
      expect(groupingOf(panel({ groupedBy: 'date', showCategories: true }))).toBe('date');
      expect(groupingOf(panel({ showCategories: true }))).toBe('category');
      expect(groupingOf(panel({ sort: [{ field: 'category', direction: 'asc' }, ...due] as PanelSort }))).toBe('category');
      expect(groupingOf(panel({ sort: due }))).toBe('none');
    });

    it('leaves the rows in the order the Panel holds under a date grouping', () => {
      const order = orderOf(panel({ groupedBy: 'date', sort: due }));
      expect(ids(inSortOrder(rows, order))).toEqual(['wiskunde', 'none', 'natuur-soon', 'natuur-late']);
    });

    it('runs the headings A to Z with No category last, and each heading in the Panel sort', () => {
      const order = orderOf(panel({ showCategories: true, sort: due }));
      expect(ids(inSortOrder(rows, order))).toEqual(['natuur-soon', 'natuur-late', 'wiskunde', 'none']);
    });

    it('keeps the headings A to Z whichever way the sort runs, and reverses the Items inside', () => {
      const order = orderOf(panel({ showCategories: true, sort: [{ field: 'dueDate', direction: 'desc' }] }));
      expect(ids(inSortOrder(rows, order))).toEqual(['natuur-late', 'natuur-soon', 'wiskunde', 'none']);
    });

    it('reads a copy kept from before as sorted without Category', () => {
      expect(sortOf(panel({ sort: [{ field: 'category', direction: 'asc' }, ...due] as PanelSort }))).toEqual(due);
      expect(sortOf(panel({ sort: [{ field: 'category', direction: 'desc' }] as PanelSort }))).toEqual([{ field: 'title', direction: 'asc' }]);
    });

    it('keeps Category in a Filter sort, which draws no headings', () => {
      const byCategory = [{ field: 'category', direction: 'asc' }, ...due] as PanelSort;
      expect(sortOf(panel({ kind: 'filter', sort: byCategory }))).toEqual(byCategory);
    });

    it('heads each category with its Items, the spelling of the first, and No category last', () => {
      const groups = groupedByCategory([
        anItem('a', { category: 'Natuur' }),
        anItem('b', { category: ' natuur ' }),
        anItem('c', { category: 'Wiskunde' }),
        anItem('d'),
      ]);
      expect(groups?.map((group) => [group.name, ids(group.items)])).toEqual([
        ['Natuur', ['a', 'b']],
        ['Wiskunde', ['c']],
        [null, ['d']],
      ]);
    });

    it.each([
      { situation: 'no Item at all', rows: [] as Item[] },
      { situation: 'every Item without a category', rows: [anItem('a'), anItem('b')] },
    ])('draws no heading for $situation', ({ rows }) => {
      expect(groupedByCategory(rows)).toBeNull();
    });
  });});
