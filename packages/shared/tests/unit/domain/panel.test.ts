import { describe, expect, it } from 'vitest';
import {
  NO_CONDITIONS,
  isPhoneWidth,
  panelFilterAsStored,
  panelFilterFrom,
  panelGathers,
  panelSortAsStored,
  panelSortFrom,
  panelCategoriesAndSortFrom,
  panelGroupingAndSortFrom,
  panelPlace,
  panelSchema,
  panelTakesItems,
  rowInputSchema,
  statusValuesOf,
  type FilterCondition,
} from '../../../src/domain/panel.js';

/**
 * L1: what a stored filter says, and which panels take a filing, are decisions
 * over a value. That a Filter really reads back as one from a real store is
 * apps/api/tests/integration/http/panels.test.ts, and what it then gathers is
 * packages/shared/tests/unit/domain/filters.test.ts.
 */

const DUE_TODAY: FilterCondition = { field: 'dueDate', window: 'today', orOverdue: true };
const PRIORITY_HIGH: FilterCondition = { field: 'priority', values: ['high'] };
const PANEL_Q3: FilterCondition = { field: 'panel', values: ['panel-q3'] };

describe('Phone shell', () => {
  it.each([
    { situation: 'a Galaxy A55, 480 px', width: 480, phone: true },
    { situation: 'one pixel under the Inbox fitting beside the Dashboard', width: 767, phone: true },
    { situation: 'the Inbox just fitting', width: 768, phone: false },
  ])('$situation', ({ width, phone }) => {
    expect(isPhoneWidth(width)).toBe(phone);
  });
});

describe('Layouts', () => {
  /**
   * A Section's title, as a saved arrangement carries it ("Add, rename and
   * delete a titled Section on a Dashboard", issue 896). That a refusal reaches
   * the person through the real route is
   * apps/api/tests/integration/http/panels.test.ts.
   */
  describe('a Section’s title is required, trimmed, one line, at most 60 characters, and need not be unique', () => {
    const section = (title: string) => rowInputSchema.safeParse({ height: null, title, cells: [] });

    it.each([
      { situation: 'a blank title', title: '', kept: null },
      { situation: 'a title of spaces only', title: '   ', kept: null },
      { situation: 'a title with spaces around it', title: '  This week  ', kept: 'This week' },
      { situation: 'a title of 60 characters', title: 'x'.repeat(60), kept: 'x'.repeat(60) },
      { situation: 'a title of 61 characters', title: 'x'.repeat(61), kept: null },
      { situation: 'a title with a line break', title: 'This\nweek', kept: null },
    ])('$situation', ({ title, kept }) => {
      const parsed = section(title);
      expect(parsed.success ? parsed.data.title : null).toBe(kept);
    });

    it('takes the same title twice in one arrangement, and the title a Panel has', () => {
      // Nothing about a Section's title is compared with anything else's: the
      // schema reads one row at a time, and the store asks no question of it.
      const rows = [
        { height: null, title: 'Falcon', cells: [] },
        { height: null, title: 'Falcon', cells: [] },
      ];
      expect(rows.map((row) => rowInputSchema.safeParse(row).success)).toEqual([true, true]);
    });

    it.each([
      { situation: 'a Section holding a Panel', row: { height: null, title: 'Now', cells: [{ panelId: 'p', span: 12 }] } },
      { situation: 'a Section given a height', row: { height: 300, title: 'Now', cells: [] } },
      { situation: 'a row with neither a title nor a Panel', row: { height: null, cells: [] } },
    ])('refuses $situation', ({ row }) => {
      expect(rowInputSchema.safeParse(row).success).toBe(false);
    });
  });
});

describe('Panels', () => {
  describe('a panel kept from before Never propose existed reads as proposed like any other', () => {
    it('reads a panel with no such setting as unflagged', () => {
      const kept = { id: 'p1', tenantId: 't', dashboardId: 'd1', name: 'Next up', kind: 'items' };

      expect(panelSchema.parse(kept).neverPropose).toBe(false);
    });
  });

  describe('a panel’s colour is one of the eight or none, however it was kept', () => {
    it.each([
      { situation: 'a colour this version has no swatch for', colour: 'chartreuse', drawn: 'with no colour', reads: null },
      { situation: 'a swatch name in other capitals', colour: 'Rose', drawn: 'with no colour', reads: null },
      { situation: 'none', colour: null, drawn: 'with no colour', reads: null },
      { situation: 'one of the eight', colour: 'rose', drawn: 'in it', reads: 'rose' },
    ])('a Panel kept with $situation is drawn $drawn', ({ colour, reads }) => {
      const kept = { id: 'p1', tenantId: 't', dashboardId: 'd1', name: 'Next up', kind: 'items', colour };

      expect(panelSchema.parse(kept).colour).toBe(reads);
    });

    it('a Panel kept from before colours existed is drawn with no colour', () => {
      const kept = { id: 'p1', tenantId: 't', dashboardId: 'd1', name: 'Next up', kind: 'items' };

      expect(panelSchema.parse(kept).colour ?? null).toBeNull();
    });
  });

  describe('a suggested panel is always named "Dashboard ▸ Panel"', () => {
    it.each([
      { situation: 'a panel on a live dashboard', dashboard: 'Day to day', panel: 'Admin & money', reads: 'Day to day ▸ Admin & money' },
      { situation: 'the same name on one dashboard', dashboard: 'Day to day', panel: 'Inbox', reads: 'Day to day ▸ Inbox' },
      { situation: 'the same name on another dashboard', dashboard: 'Work', panel: 'Inbox', reads: 'Work ▸ Inbox' },
      { situation: 'a workspace with one dashboard', dashboard: 'Only', panel: 'Admin & money', reads: 'Only ▸ Admin & money' },
    ])('$situation', ({ dashboard, panel, reads }) => {
      expect(panelPlace(dashboard, panel)).toBe(reads);
    });
  });

  describe('a panel that gathers what it shows says so however its rows were stored', () => {
    it('reads back exactly what was written', () => {
      expect(panelFilterFrom(panelFilterAsStored([[[DUE_TODAY, PRIORITY_HIGH], [PANEL_Q3]]]))).toEqual({
        sets: [[[DUE_TODAY, PRIORITY_HIGH], [PANEL_Q3]]],
        groupBy: 'none',
      });
    });

    it('reads back a Priority and a Panel condition beside a Due date one', () => {
      // The fields together, each carrying its own value shape - a
      // discriminated union rather than a reshaping of every stored Filter
      // ("Filter a Filter panel by priority and type", issue 464; "Filter a
      // Filter panel by panel, and name the Filters a panel's deletion
      // affects", issue 465).
      expect(
        panelFilterFrom(panelFilterAsStored([[[DUE_TODAY], [PRIORITY_HIGH], [PANEL_Q3]]])),
      ).toEqual({ sets: [[[DUE_TODAY], [PRIORITY_HIGH], [PANEL_Q3]]], groupBy: 'none' });
    });

    it('reads a condition written without exclusion or Status values as including, with Status as In progress', () => {
      // Both additions are optional on the stored shape, so a condition carried
      // into rows from an earlier release is read as what it meant then
      // ("Include or exclude a Filter panel condition's values...", issue 908).
      const read = panelFilterFrom('{"rows":[[{"field":"priority","values":["high"]},{"field":"status"}]]}');

      expect(read?.sets[0]?.[0]?.[0]).toEqual({ field: 'priority', values: ['high'] });
      expect(read?.sets[0]?.[0]?.[0]).not.toHaveProperty('exclude');
      expect(read?.sets[0]?.[0]?.[1]).toEqual({ field: 'status' });
      expect(statusValuesOf({ field: 'status' })).toEqual(['in_progress']);
    });

    it('reads back an exclusion and Status values exactly as written', () => {
      const held: FilterCondition[] = [
        { field: 'priority', values: ['low'], exclude: true },
        { field: 'panel', values: ['panel-q3'], exclude: true },
        { field: 'dashboard', values: ['dashboard-volleyball'], exclude: true },
        { field: 'status', values: ['to_do', 'in_progress'], exclude: true },
      ];
      expect(panelFilterFrom(panelFilterAsStored([[held]]))?.sets).toEqual([[held]]);
    });

    it('reads a Filter stored with sets as those sets, grouping kept', () => {
      const stored = JSON.stringify({ sets: [[[DUE_TODAY]], [[PANEL_Q3], [PRIORITY_HIGH]]], groupBy: 'panel' });
      expect(panelFilterFrom(stored)).toEqual({ sets: [[[DUE_TODAY]], [[PANEL_Q3], [PRIORITY_HIGH]]], groupBy: 'panel' });
    });

    it('reads a Filter stored with rows only as one set holding those rows', () => {
      const stored = JSON.stringify({ rows: [[DUE_TODAY, PRIORITY_HIGH], [PANEL_Q3]], groupBy: 'dashboard' });
      expect(panelFilterFrom(stored)).toEqual({ sets: [[[DUE_TODAY, PRIORITY_HIGH], [PANEL_Q3]]], groupBy: 'dashboard' });
    });

    it('drops a set left empty by an empty row or a condition nobody reads any more, and keeps the others', () => {
      const stored = JSON.stringify({
        sets: [[[{ field: 'type', values: ['x'] }], []], [[DUE_TODAY]]],
        groupBy: 'none',
      });
      expect(panelFilterFrom(stored)).toEqual({ sets: [[[DUE_TODAY]]], groupBy: 'none' });
    });

    it('reads text it cannot make sets of as nothing chosen, never a failure', () => {
      for (const stored of ['not json', '[1,2]', '{"sets":"x"}', '{"sets":[[[{"field":"nope"}]]]}']) {
        expect(panelFilterFrom(stored)).toEqual(NO_CONDITIONS);
      }
    });

    it('is not a filter at all where nothing was stored', () => {
      expect(panelFilterFrom(null)).toBeNull();
    });

    it('reads the same field in two rows as two conditions', () => {
      const notLow: FilterCondition = { field: 'priority', values: ['low'], exclude: true };
      expect(panelFilterFrom(panelFilterAsStored([[[PRIORITY_HIGH, DUE_TODAY], [notLow]]]))?.sets).toEqual([
        [[PRIORITY_HIGH, DUE_TODAY], [notLow]],
      ]);
    });

    it('drops a field repeated within a row, keeping the first, and drops an empty row', () => {
      // A Filter saved with a field twice before "a field appears once" was
      // refused ("Filter a Filter panel by priority and type", issue 464) is
      // carried into rows as it was: read back deduplicated, a later save of
      // the same Panel is not refused for a duplicate nobody just chose.
      const week = { field: 'dueDate', window: 'week', orOverdue: false } as const;
      expect(panelFilterFrom(panelFilterAsStored([[[DUE_TODAY, PRIORITY_HIGH, week], [], [PANEL_Q3]]]))).toEqual({
        sets: [[[DUE_TODAY, PRIORITY_HIGH], [PANEL_Q3]]],
        groupBy: 'none',
      });
    });

    it.each([
      { situation: 'text that is not what was stored at all', stored: '{oops' },
      { situation: 'a shape from some other release', stored: '{"rules":[]}' },
      { situation: 'the flat conditions an older release writes', stored: '{"conditions":[{"field":"dueDate","window":"week"}],"match":"all"}' },
      { situation: 'a window this release has never heard of', stored: '{"rows":[[{"field":"dueDate","window":"fortnight"}]]}' },
      { situation: 'a priority level this release has never heard of', stored: '{"rows":[[{"field":"priority","values":["urgent"]}]]}' },
      { situation: 'a field this release has never heard of', stored: '{"rows":[[{"field":"assignee","values":[]}]]}' },
      { situation: 'a Status value of Done', stored: '{"rows":[[{"field":"status","values":["done"]}]]}' },
      { situation: 'a row of something that is not a condition', stored: '{"rows":[["today"]]}' },
      { situation: 'rows that are not lists', stored: '{"rows":[{"field":"status"}]}' },
      { situation: 'nothing but a number', stored: '7' },
    ])('shows nothing chosen where it holds $situation', ({ stored }) => {
      // Never a failure: a workspace that will not open because one panel holds
      // a shape this release cannot read is far worse than a panel saying it has
      // nothing chosen, which is a state the product already explains.
      expect(panelFilterFrom(stored)).toEqual(NO_CONDITIONS);
    });

    it('takes what was left out as the answer it defaults to', () => {
      // *Or overdue* is ticked unless somebody unticked it, so a condition
      // stored before the tick existed widens rather than narrows.
      expect(panelFilterFrom('{"rows":[[{"field":"dueDate","window":"week"}]]}')).toEqual({
        sets: [[[{ field: 'dueDate', window: 'week', orOverdue: true }]]],
        groupBy: 'none',
      });
    });
  });

  describe('a stored Filter keeps every condition but a Type one', () => {
    const TYPE = { field: 'type', values: ['type-okr'] };
    const stored = (rows: unknown[][]) => JSON.stringify({ rows });

    it.each([
      {
        situation: 'Type in a row of its own beside Priority',
        stored: stored([[TYPE], [PRIORITY_HIGH]]),
        reads: [[[PRIORITY_HIGH]]],
      },
      { situation: 'Type alone, which is nothing chosen', stored: stored([[TYPE]]), reads: [] },
      {
        situation: 'Type is not beside a Due date in one row',
        stored: stored([[{ ...TYPE, exclude: true }, DUE_TODAY]]),
        reads: [[[DUE_TODAY]]],
      },
    ])('reads $situation without the Type', ({ stored, reads }) => {
      expect(panelFilterFrom(stored)).toEqual({ sets: reads, groupBy: 'none' });
    });

    it('still shows nothing chosen for a shape it cannot read, Type or not', () => {
      expect(panelFilterFrom(stored([[{ field: 'assignee', values: [] }, TYPE]]))).toEqual(NO_CONDITIONS);
    });
  });

  describe('a stored Sort keeps its other criteria, in order, and is Manual when none is left', () => {
    const TITLE = { field: 'title', direction: 'asc' } as const;
    const PRIORITY = { field: 'priority', direction: 'desc' } as const;
    const TYPE = { field: 'type', direction: 'asc' } as const;
    const CATEGORY = { field: 'category', direction: 'desc' } as const;
    const stored = (criteria: unknown[]) => JSON.stringify({ criteria });

    it.each([
      { situation: 'Type, then Title', stored: stored([TYPE, TITLE]), reads: [TITLE] },
      { situation: 'Title, then Type, then Priority', stored: stored([TITLE, TYPE, PRIORITY]), reads: [TITLE, PRIORITY] },
      { situation: 'Type alone', stored: stored([TYPE]), reads: null },
      { situation: 'Title, then a field no release knows', stored: stored([TITLE, { field: 'colour', direction: 'asc' }]), reads: null },
      { situation: 'Title, then Category, as saved', stored: panelSortAsStored([TITLE, CATEGORY]), reads: [TITLE, CATEGORY] },
      { situation: 'Category, then a field no release knows (what a release before Category reads Category as)', stored: stored([CATEGORY, { field: 'colour', direction: 'asc' }]), reads: null },
      { situation: 'Title and Priority, as saved', stored: panelSortAsStored([TITLE, PRIORITY]), reads: [TITLE, PRIORITY] },
    ])('reads $situation as the criteria it keeps', ({ stored, reads }) => {
      expect(panelSortFrom(stored)).toEqual(reads);
    });
  });

  describe("a Panel's stored switch and sort read back as whether categories show and what the sort is", () => {
    const sortOf = (...criteria: [string, 'asc' | 'desc'][]) => panelSortAsStored(criteria.map(([field, direction]) => ({ field, direction })) as never);
    const TITLE = { field: 'title', direction: 'asc' } as const;
    const PRIORITY = { field: 'priority', direction: 'desc' } as const;
    const DUE = { field: 'dueDate', direction: 'asc' } as const;

    it.each([
      { situation: 'switch null, Category then Due date', switched: null, stored: sortOf(['category', 'asc'], ['dueDate', 'asc']), shows: true, sort: [DUE] },
      { situation: 'switch null, Category alone', switched: null, stored: sortOf(['category', 'desc']), shows: true, sort: [TITLE] },
      { situation: 'switch null, Due date then Category', switched: null, stored: sortOf(['dueDate', 'asc'], ['category', 'asc']), shows: false, sort: [DUE] },
      { situation: 'switch null, Manual', switched: null, stored: null, shows: false, sort: null },
      { situation: 'switch 0, Category then Title', switched: 0, stored: sortOf(['category', 'asc'], ['title', 'asc']), shows: false, sort: [TITLE] },
      { situation: 'switch 1, Priority', switched: 1, stored: panelSortAsStored([PRIORITY]), shows: true, sort: [PRIORITY] },
      { situation: 'switch 1, Manual, which is kept though nothing is drawn', switched: 1, stored: null, shows: true, sort: null },
    ])('reads $situation', ({ switched, stored, shows, sort }) => {
      expect(panelCategoriesAndSortFrom(stored, switched)).toEqual({ showCategories: shows, sort });
    });

    it('reads a Filter sorted by Category as sorted by Category, showing none, since a Filter draws no headings', () => {
      expect(panelCategoriesAndSortFrom(sortOf(['category', 'asc'], ['dueDate', 'asc']), null, false)).toEqual({
        showCategories: false,
        sort: [{ field: 'category', direction: 'asc' }, DUE],
      });
    });
  });

  describe('a Panel has one grouping: none, category or date, kept beside the older switch for categories', () => {
    const DUE_SORT = panelSortAsStored([{ field: 'dueDate', direction: 'asc' }]);
    const CATEGORY_FIRST = panelSortAsStored([{ field: 'category', direction: 'asc' }, { field: 'dueDate', direction: 'asc' }]);

    it.each([
      { situation: 'grouped by date', switched: 0, grouped: 'date', by: 'date', shows: false },
      { situation: 'grouped by category', switched: 0, grouped: 'category', by: 'category', shows: true },
      { situation: 'grouped by nothing, though the old switch says on', switched: 1, grouped: 'none', by: 'none', shows: false },
      { situation: 'from before the choice, the switch on', switched: 1, grouped: null, by: 'category', shows: true },
      { situation: 'from before the choice, the switch off', switched: 0, grouped: null, by: 'none', shows: false },
      { situation: 'from before the choice, never switched, sorted by Category first', switched: null, grouped: null, by: 'category', shows: true },
      { situation: 'from before the choice, never switched, sorted by Due date', switched: null, grouped: null, by: 'none', shows: false, plain: true },
      { situation: 'a word this release has never heard of', switched: 1, grouped: 'by-colour', by: 'none', shows: false },
    ])('reads $situation', ({ switched, grouped, by, shows, plain }) => {
      const stored = switched === null && plain !== true ? CATEGORY_FIRST : DUE_SORT;
      expect(panelGroupingAndSortFrom(stored, switched, grouped)).toMatchObject({ groupedBy: by, showCategories: shows });
    });

    it('reads a Filter as not grouped, whatever was stored, since it draws no headings', () => {
      expect(panelGroupingAndSortFrom(DUE_SORT, 1, 'date', false)).toMatchObject({ groupedBy: 'none', showCategories: false });
    });

    it('reads a copy from before the choice as having none and a word it cannot read as none', () => {
      expect(panelSchema.shape.groupedBy.parse(undefined)).toBeUndefined();
      expect(panelSchema.shape.groupedBy.parse('by-colour')).toBe('none');
      expect(panelSchema.shape.groupedBy.parse('date')).toBe('date');
    });
  });

  describe('the grouping a filter was saved with reads back as it was, and anything it cannot read is none', () => {
    it.each([
      {
        situation: 'saved grouped by Panel',
        stored: panelFilterAsStored([[[DUE_TODAY, PRIORITY_HIGH]]], 'panel'),
        reads: 'panel',
      },
      {
        situation: 'saved grouped by Dashboard',
        stored: panelFilterAsStored([[[DUE_TODAY, PRIORITY_HIGH]]], 'dashboard'),
        reads: 'dashboard',
      },
      {
        situation: 'stored with no grouping',
        stored: JSON.stringify({ rows: [[DUE_TODAY, PRIORITY_HIGH]] }),
        reads: 'none',
      },
      {
        situation: 'holding a grouping this release does not know',
        stored: JSON.stringify({ rows: [[DUE_TODAY, PRIORITY_HIGH]], groupBy: 'type' }),
        reads: 'none',
      },
    ])('reads $situation, its rows intact', ({ stored, reads }) => {
      // The rows surviving is the point of the last row: a grouping a later
      // release wrote costs the grouping alone, never an empty Filter.
      expect(panelFilterFrom(stored)).toEqual({ sets: [[[DUE_TODAY, PRIORITY_HIGH]]], groupBy: reads });
    });

    it('is written as none where no grouping is given', () => {
      expect(panelFilterFrom(panelFilterAsStored([[[DUE_TODAY]]]))?.groupBy).toBe('none');
    });
  });

  describe('nothing is filed onto a panel that gathers what it shows', () => {
    // Both together, because the point of their being functions is that they
    // cannot come to disagree: a kind added later has one row here rather than
    // two chances to be answered two different ways.
    it.each([
      {
        situation: 'holds the items filed into it',
        kind: 'items' as const,
        takes: true,
        gathers: false,
      },
      {
        situation: 'gathers what matches a rule',
        kind: 'filter' as const,
        takes: false,
        gathers: true,
      },
    ])('a panel that $situation', ({ kind, takes, gathers }) => {
      expect(panelTakesItems({ kind })).toBe(takes);
      expect(panelGathers({ kind })).toBe(gathers);
    });
  });
});
