import { describe, expect, it } from 'vitest';
import { layoutSchema, panelSchema, type Dashboard, type Layout, type Panel, type ReadableWorkspace, type Workspace } from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import {
  describeStructureNames,
  describeStructurePlace,
  readStructureScope,
} from '../../../src/mcp/structure.js';

/**
 * L1: how a connected app is told how Cockpit is arranged ("MCP structure
 * tools: a connected app can't see how Cockpit is arranged", issue 2312): the
 * Workspaces and Dashboards by name, a Dashboard's rows as the board draws them,
 * and every setting Panel settings sets, as saved. That the store reads it and
 * the app is told is tests/integration/http/mcp-structure.test.ts.
 */

const workspace: Workspace = { id: 'ws', tenantId: 't', name: 'Home', color: '#3a72c8', bar: '#2e5ba0', ground: '#f4f4f2', header: '#2d2e35' };
const dashboard = (id: string, name: string): Dashboard => ({ id, tenantId: 't', workspaceId: 'ws', name });
const panel = (id: string, name: string, extra: Record<string, unknown> = {}, dashboardId = 'd1'): Panel =>
  panelSchema.parse({ id, tenantId: 't', dashboardId, name, kind: 'items', ...extra });
const layout = (rows: Layout['rows'], dashboardId = 'd1'): Layout => layoutSchema.parse({ id: `l-${dashboardId}`, tenantId: 't', dashboardId, rows });

const read = (panels: Panel[], layouts: Layout[] = [], dashboards: Dashboard[] = [dashboard('d1', 'Day to day')]): ReadableWorkspace => ({
  workspace,
  dashboards,
  panels,
  layouts,
});

const where = (w: ReadableWorkspace, lists: StageList[] = [], dashboardId: string | null = 'd1') => describeStructurePlace(w, lists, dashboardId);

describe('MCP connections', () => {
  describe('an app reading the structure with no scope is told the Workspaces and Dashboards in tab order, and nothing more', () => {
    it('names each Workspace with its colour and id and each Dashboard with its id, in the order given', () => {
      const said = describeStructureNames([
        { id: 'ws-a', name: 'Home', colour: '#3a72c8', dashboards: [{ id: 'd-2', name: 'Second' }, { id: 'd-1', name: 'First' }] },
        { id: 'ws-b', name: 'Work', colour: '#c06a45', dashboards: [] },
      ]);

      expect(said.split('\n')).toEqual([
        '2 Workspaces, in tab order:',
        '- Workspace "Home", colour Blue, id ws-a',
        '  - Dashboard "Second", id d-2',
        '  - Dashboard "First", id d-1',
        '- Workspace "Work", colour Terracotta, id ws-b',
        '  - no Dashboards',
        'Read one place with read_structure and its name or id.',
      ]);
    });
  });

  describe('an app reading a Dashboard is told its rows, Panels and Sections as the board draws them', () => {
    it('tells two Panels sharing a row, one on its own, and a Section between, in order', () => {
      const w = read(
        [panel('a', 'Admin'), panel('b', 'Calls'), panel('c', 'Later')],
        [
          layout([
            { height: null, cells: [{ panelId: 'a', span: 6 }, { panelId: 'b', span: 6 }] },
            { height: null, title: 'Backlog', cells: [] },
            { height: null, cells: [{ panelId: 'c', span: 12 }] },
          ]),
        ],
      );

      const lines = where(w).split('\n');

      expect(lines[0]).toBe('Dashboard "Day to day" of Workspace "Home", id d1. 3 rows, top to bottom:');
      expect(lines[1]).toBe('Row 1, 2 Panels side by side, left to right:');
      expect(lines[2]).toContain('"Admin", id a');
      expect(lines[3]).toContain('"Calls", id b');
      expect(lines[4]).toBe('Row 2: Section "Backlog"');
      expect(lines[5]).toBe('Row 3:');
      expect(lines[6]).toContain('"Later", id c');
    });

    it('tells a Dashboard never arranged with every Panel, one to a row, in the order the board draws them', () => {
      const w = read([panel('a', 'Admin'), panel('b', 'Calls')]);

      const said = where(w);

      expect(said).toContain('2 rows');
      expect(said.indexOf('"Admin"')).toBeLessThan(said.indexOf('"Calls"'));
    });

    it('leaves out a Panel of another Dashboard and says a Dashboard with none holds none', () => {
      const w = read([panel('x', 'Elsewhere', {}, 'd2')], [], [dashboard('d1', 'Day to day'), dashboard('d2', 'Other')]);

      expect(where(w)).toContain('It holds no Panels.');
      expect(where(w)).not.toContain('Elsewhere');
    });

    it('tells every Dashboard of a Workspace, in tab order, when given the Workspace', () => {
      const w = read([panel('a', 'Admin'), panel('b', 'Calls', {}, 'd2')], [], [dashboard('d1', 'First'), dashboard('d2', 'Second')]);

      const said = where(w, [], null);

      expect(said).toContain('Workspace "Home", colour Blue, id ws.');
      expect(said.indexOf('Dashboard "First"')).toBeLessThan(said.indexOf('Dashboard "Second"'));
      expect(said).toContain('"Calls"');
    });
  });

  describe('an app reading a Panel is told every setting Panel settings sets, as saved', () => {
    const list: StageList = {
      id: 'list-1',
      stages: [{ id: 's1', name: 'Draft', deleted: false }, { id: 's2', name: 'Gone', deleted: true }, { id: 's3', name: 'Review', deleted: false }],
      endings: [{ id: 'e1', name: 'Shipped', deleted: false }],
    };

    it('tells a Panel of items with colour, sort, stages shared with another Panel, board by due date, columns, grouping and Suggest in the Inbox off', () => {
      const w = read([
        panel('a', 'Admin', {
          colour: 'teal',
          sort: [{ field: 'priority', direction: 'desc' }, { field: 'dueDate', direction: 'asc' }],
          stageListId: 'list-1',
          view: 'due',
          columns: 'medium',
          showCategories: true,
          neverPropose: true,
          newSectionsAt: 'top',
        }),
        panel('b', 'Calls', { stageListId: 'list-1' }),
      ]);

      const admin = where(w, [list]).split('\n').find((line) => line.includes('"Admin"'))!;

      expect(admin).toBe(
        '- Panel of items "Admin", id a: colour teal; sort Priority descending, then Due date ascending; stages "Draft", "Review"; endings "Shipped"; the same list as "Calls"; view a board by due date; columns medium; grouped by category; Suggest in the Inbox off; new note sections go at the top',
      );
    });

    it.each([
      { situation: 'by date', groupedBy: 'date' as const, said: 'grouped by date' },
      { situation: 'by category', groupedBy: 'category' as const, said: 'grouped by category' },
      { situation: 'by nothing', groupedBy: 'none' as const, said: 'not grouped' },
    ])('tells a Panel grouped $situation as it is saved', ({ groupedBy, said }) => {
      const line = where(read([panel('a', 'Admin', { groupedBy })])).split('\n').find((one) => one.includes('"Admin"'))!;

      expect(line).toContain(`one list; ${said}; Suggest in the Inbox on`);
    });

    it('tells a Panel with no settings as the defaults: manual, no stages, a list, one list, not grouped, Suggest on, notes at the bottom', () => {
      const bare = where(read([panel('a', 'Admin')])).split('\n').find((line) => line.includes('"Admin"'))!;

      expect(bare).toBe(
        '- Panel of items "Admin", id a: colour none; sort Manual; stages none (one In progress column); view a list; one list; not grouped; Suggest in the Inbox on; new note sections go at the bottom',
      );
    });

    it('tells a Filter panel with two sets of rows and Group by Panel, naming the Panels and Dashboards it gathers from', () => {
      const w = read([
        panel('a', 'Admin'),
        panel('f', 'Soon', {
          kind: 'filter',
          filter: {
            groupBy: 'panel',
            sets: [
              [[{ field: 'priority', values: ['high', 'normal'] }, { field: 'waiting' }], [{ field: 'dueDate', window: 'week', orOverdue: true }]],
              [[{ field: 'panel', values: ['a'], exclude: true }, { field: 'dashboard', values: ['d1'] }]],
            ],
          },
        }),
      ]);

      const soon = where(w).split('\n').find((line) => line.includes('"Soon"'))!;

      expect(soon).toBe(
        '- Filter panel "Soon", id f: colour none; sort Manual; view a list; one list; Group by Panel; sets of rows (an Item shows when it meets every row of any one set; a row is met by any one of its conditions): set 1: row 1: priority is high or normal; or waiting for a reply; row 2: due date is this week or overdue | set 2: row 1: Panel is not "Admin"; or Dashboard is "Day to day"',
      );
    });

    it('tells a Filter condition with no values as nothing, a Due date window as the product words, and a Panel name two Dashboards share with its Dashboard', () => {
      const w = read(
        [
          panel('a', 'Admin'),
          panel('b', 'Admin', {}, 'd2'),
          panel('f', 'Soon', {
            kind: 'filter',
            filter: { groupBy: 'none', sets: [[[{ field: 'status', values: [] }, { field: 'dueDate', window: 'none' }], [{ field: 'panel', values: ['b'] }]]] },
          }),
        ],
        [],
        [dashboard('d1', 'Day to day'), dashboard('d2', 'Work')],
      );

      const soon = where(w).split('\n').find((line) => line.includes('"Soon"'))!;

      expect(soon).toContain('row 1: status is nothing; or due date is not set; row 2: Panel is "Work ▸ Admin"');
    });

    it('tells an is-not condition with no value as excluding nothing, a deleted Panel unquoted, statuses as the product says them, and a shared list by the Panels\' Dashboards', () => {
      const lists: StageList[] = [{ id: 'list-1', stages: [{ id: 's1', name: 'Draft', deleted: false }], endings: [] }];
      const w = read(
        [
          panel('a', 'Admin', { stageListId: 'list-1' }),
          panel('b', 'Admin', { stageListId: 'list-1' }, 'd2'),
          panel('f', 'Soon', {
            kind: 'filter',
            filter: { groupBy: 'none', sets: [[[{ field: 'panel', values: [], exclude: true }, { field: 'panel', values: ['gone'] }, { field: 'status', values: ['to_do'] }]]] },
          }),
        ],
        [],
        [dashboard('d1', 'Day to day'), dashboard('d2', 'Work')],
      );

      const told = where(w, lists).split('\n');

      expect(told.find((line) => line.includes('"Soon"'))).toContain(
        'row 1: Panel holds no value, so it excludes nothing; or Panel is (a deleted Panel); or status is To do',
      );
      expect(told.find((line) => line.includes('"Admin"'))).toContain('the same list as "Work ▸ Admin"');
    });

    it('tells a whiteboard with Wide cards by its kind and card size alone', () => {
      const board = where(read([panel('w', 'Plan', { kind: 'whiteboard', cardSize: 'wide', colour: 'sky' })])).split('\n').find((line) => line.includes('"Plan"'))!;

      expect(board).toMatch(/^- whiteboard "Plan", id w: colour sky; card size Wide \(\d+\)$/);
    });
  });

  describe('an app naming the place to read is refused where its argument is not one', () => {
    it.each([
      { situation: 'nothing', args: {}, scope: null },
      { situation: 'an empty string', args: { scope: '' }, scope: null },
      { situation: 'a name', args: { scope: 'Home' }, scope: 'Home' },
    ])('reads $situation', ({ args, scope }) => {
      expect(readStructureScope(args)).toEqual({ ok: true, scope });
    });

    it.each([
      { situation: 'a number', args: { scope: 4 } },
      { situation: 'a name too long to be one', args: { scope: 'x'.repeat(500) } },
      { situation: 'an argument it does not have', args: { workspace: 'Home' } },
    ])('refuses $situation', ({ args }) => {
      expect(readStructureScope(args).ok).toBe(false);
    });
  });
});
