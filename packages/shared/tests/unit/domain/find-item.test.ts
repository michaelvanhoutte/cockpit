import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../../src/api/snapshot.js';
import type { AgentRun } from '../../../src/domain/agent-run.js';
import type { Item } from '../../../src/domain/item.js';
import type { Panel } from '../../../src/domain/panel.js';
import { FIND_LIMIT, findItems, indexForFind } from '../../../src/domain/find-item.js';

/**
 * L1: Find item matches over a snapshot, so it is a view over a fixed snapshot.
 * What the column draws from it is
 * apps/web/tests/unit/components/PanelList.test.tsx, and that the browser builds
 * the index once per snapshot is apps/web/tests/unit/itemFind.test.tsx.
 */

function anItem(id: string, over: Partial<Item> = {}): Item {
  return {
    id,
    title: id,
    description: null,
    nextAction: null,
    sender: null,
    completedAt: null,
    updatedAt: '2026-08-31T08:00:00.000Z',
    ...over,
  } as Item;
}

/** Dashboards `today` and `later`; Panels `inbox-ish` and `plan` on Today, `review` on Later; a Filter panel `gather`. */
function aSnapshot(items: Item[], filed: [string, string][] = []): WorkspaceSnapshot {
  return {
    items,
    dashboards: [
      { id: 'today', name: 'Today' },
      { id: 'later', name: 'Later' },
    ],
    panels: [
      { id: 'plan', dashboardId: 'today', name: 'Plan', kind: 'items' },
      { id: 'urgent', dashboardId: 'today', name: 'Urgent', kind: 'items' },
      { id: 'review', dashboardId: 'later', name: 'Review', kind: 'items' },
      { id: 'gather', dashboardId: 'today', name: 'Gathered', kind: 'filter', filter: { sets: [], groupBy: 'none' } },
    ],
    filings: filed.map(([itemId, panelId], position) => ({ itemId, panelId, position })),
    agentRuns: [],
  } as unknown as WorkspaceSnapshot;
}

const rowsFor = (snapshot: WorkspaceSnapshot, query: string) =>
  findItems(indexForFind(snapshot, '2026-09-01'), query, 'today');

describe('Dashboards', () => {

  describe('Find lists the open Items in scope that match what is typed, in any of four fields', () => {
    it('lists nothing until something is typed', () => {
      expect(rowsFor(aSnapshot([anItem('a')]), '  ')).toEqual({ rows: [], more: 0 });
    });

    it.each([
      { situation: 'the title', over: { title: 'Pay conselit.be' } },
      { situation: 'the description', over: { description: 'invoice from conselit.be' } },
      { situation: 'the next action', over: { nextAction: 'Call conselit.be' } },
      { situation: 'the sender', over: { sender: 'billing@conselit.be' } },
    ])('matches in $situation only', ({ over }) => {
      const snapshot = aSnapshot([anItem('a', over), anItem('b')]);
      expect(rowsFor(snapshot, 'CONSELIT.BE').rows.map((row) => row.itemId)).toEqual(['a']);
    });

    it('keeps no finished Item', () => {
      const snapshot = aSnapshot([anItem('done-o', { completedAt: '2026-08-31T09:00:00.000Z' })], [['done-o', 'plan']]);
      expect(rowsFor(snapshot, 'o').rows).toEqual([]);
    });

    it('keeps every open one in the Workspace, the Inbox’s included', () => {
      const snapshot = aSnapshot([anItem('here-o'), anItem('away-o'), anItem('inbox-o')], [['here-o', 'plan'], ['away-o', 'review']]);
      expect(rowsFor(snapshot, 'o').rows.map((row) => row.itemId).toSorted()).toEqual(['away-o', 'here-o', 'inbox-o']);
    });

    it('finds an Item with only a card on a whiteboard, naming the whiteboard', () => {
      const base = aSnapshot([anItem('a-card')]);
      const snapshot = {
        ...base,
        panels: [...base.panels, { id: 'sketch', dashboardId: 'later', name: 'Sketch', kind: 'whiteboard' } as Panel],
        whiteboards: { cards: [{ id: 'k', panelId: 'sketch', itemId: 'a-card', boxId: null, x: 0, y: 0 }] },
      } as unknown as WorkspaceSnapshot;

      expect(rowsFor(snapshot, 'a-card').rows.map((row) => [row.where, row.panel?.panelName])).toEqual([['Later ▸ Sketch', 'Sketch']]);
    });

    it('names an Item filed on a Filter panel only as the Inbox’s', () => {
      const snapshot = aSnapshot([anItem('a')], [['a', 'gather']]);
      expect(rowsFor(snapshot, 'a').rows.map((row) => [row.where, row.panel])).toEqual([['Inbox', null]]);
    });
  });

  describe('Find puts the Items drawn on this Dashboard and the Inbox’s first, then the Items only on another Dashboard', () => {
    const dueToday = { sets: [[[{ field: 'dueDate', window: 'today', orOverdue: false }]]], groupBy: 'none' };
    const filterPanel = (id: string, dashboardId: string, name: string): Panel =>
      ({ id, dashboardId, name, kind: 'filter', filter: dueToday }) as unknown as Panel;
    const withFilters = (item: Item, filedOn: string[], filters: Panel[]) => {
      const base = aSnapshot([item], filedOn.map((panelId) => [item.id, panelId] as [string, string]));
      return { ...base, panels: [...(base.panels ?? []).filter((panel) => panel.id !== 'gather'), ...filters] } as WorkspaceSnapshot;
    };
    const invoice = anItem('invoice', { dueDate: '2026-09-01' } as Partial<Item>);

    it.each([
      {
        situation: 'in the Inbox, filed nowhere',
        snapshot: () => aSnapshot([invoice]),
        expected: [['Inbox', null]],
      },
      {
        situation: 'filed only on a Filter panel of another Dashboard, so the Inbox’s',
        snapshot: () => withFilters(invoice, ['later-gather'], [filterPanel('later-gather', 'later', 'Due later')]),
        expected: [['Inbox', null]],
      },
      {
        situation: 'filed only on a Filter panel here, which does not gather the Inbox’s Items, so the Inbox’s',
        snapshot: () => withFilters(invoice, ['here-gather'], [filterPanel('here-gather', 'today', 'Due today')]),
        expected: [['Inbox', null]],
      },
      {
        situation: 'filed only on a Panel of another Dashboard, which is the second group',
        snapshot: () => aSnapshot([invoice], [['invoice', 'review']]),
        expected: [['Later ▸ Review', 'review']],
      },
      {
        situation: 'filed on a Panel here',
        snapshot: () => aSnapshot([invoice], [['invoice', 'plan']]),
        expected: [['Plan', 'plan']],
      },
    ])('$situation', ({ snapshot, expected }) => {
      const rows = rowsFor(snapshot(), 'invoice').rows;
      expect(rows.map((row) => [row.where, row.panel?.panelId ?? null])).toEqual(expected);
    });
  });

  describe('a row says what the Item is and where, most recently changed first', () => {
    it('names the Panel here with +1 for an Item on a Panel here and one elsewhere, and the Inbox for one filed nowhere', () => {
      const snapshot = aSnapshot([anItem('a'), anItem('b')], [['a', 'plan'], ['a', 'review']]);
      expect(rowsFor(snapshot, 'a').rows).toHaveLength(1);
      expect(rowsFor(snapshot, 'a').rows[0]).toMatchObject({ where: 'Plan +1', here: true });
      expect(rowsFor(snapshot, 'b').rows[0]?.where).toBe('Inbox');
    });

    it('names Dashboard ▸ Panel for an Item only elsewhere, with +n for more Panels there', () => {
      const snapshot = aSnapshot([anItem('a'), anItem('b')], [['a', 'review'], ['b', 'review']]);
      expect(rowsFor(snapshot, 'a').rows[0]).toMatchObject({ where: 'Later ▸ Review', here: false });
    });

    it('names where its parent is drawn for an Item held only by an Item, in the Inbox or on a Panel', () => {
      const snapshot = {
        ...aSnapshot([anItem('scene'), anItem('chapter'), anItem('beat'), anItem('act')], [['act', 'plan']]),
        children: [
          { parentId: 'chapter', childId: 'scene', position: 0 },
          { parentId: 'act', childId: 'beat', position: 0 },
        ],
      };
      expect(rowsFor(snapshot, 'scene').rows[0]?.where).toBe('Inbox');
      expect(rowsFor(snapshot, 'beat').rows[0]?.where).toBe('Plan');
    });

    it('goes to the Panel on the Dashboard on screen for an Item filed there and elsewhere', () => {
      const snapshot = aSnapshot([anItem('a')], [['a', 'review'], ['a', 'urgent']]);
      expect(rowsFor(snapshot, 'a').rows[0]?.panel?.panelId).toBe('urgent');
    });

    it('lists the one changed last first', () => {
      const snapshot = aSnapshot([
        anItem('old', { title: 'rent old', updatedAt: '2026-08-01T00:00:00.000Z' }),
        anItem('new', { title: 'rent new', updatedAt: '2026-08-30T00:00:00.000Z' }),
      ]);
      expect(rowsFor(snapshot, 'rent').rows.map((row) => row.itemId)).toEqual(['new', 'old']);
    });

    it('keeps each group most recently changed first and never interleaves them', () => {
      const snapshot = aSnapshot(
        [
          anItem('away-new', { title: 'rent away new', updatedAt: '2026-08-30T00:00:00.000Z' }),
          anItem('here-old', { title: 'rent here old', updatedAt: '2026-08-01T00:00:00.000Z' }),
          anItem('away-old', { title: 'rent away old', updatedAt: '2026-08-02T00:00:00.000Z' }),
          anItem('here-new', { title: 'rent here new', updatedAt: '2026-08-20T00:00:00.000Z' }),
        ],
        [['away-new', 'review'], ['here-old', 'plan'], ['away-old', 'review'], ['here-new', 'plan']],
      );
      expect(rowsFor(snapshot, 'rent').rows.map((row) => [row.itemId, row.here])).toEqual([
        ['here-new', true],
        ['here-old', true],
        ['away-new', false],
        ['away-old', false],
      ]);
    });
  });

  describe('Find searches open Items only, so a finished match is never listed', () => {
    const snapshot = () =>
      aSnapshot(
        [
          anItem('open-old', { title: 'rent open', updatedAt: '2026-08-01T00:00:00.000Z' }),
          anItem('done-new', {
            title: 'rent done',
            completedAt: '2026-08-31T09:00:00.000Z',
            updatedAt: '2026-08-30T00:00:00.000Z',
          }),
        ],
        [['open-old', 'plan'], ['done-new', 'plan']],
      );

    it('lists the open Item and not the finished one it matches with', () => {
      const { rows, more } = rowsFor(snapshot(), 'rent');

      expect(rows.map((row) => row.itemId)).toEqual(['open-old']);
      expect(more).toBe(0);
    });
  });

  describe('at most 50 rows are drawn', () => {
    const many = (n: number) => aSnapshot(Array.from({ length: n }, (_, at) => anItem(`item-${at}`)));

    it('draws 50 matches with no tail, and 51 with one more counted', () => {
      expect(rowsFor(many(FIND_LIMIT), 'item')).toMatchObject({ more: 0 });
      expect(rowsFor(many(FIND_LIMIT), 'item').rows).toHaveLength(50);
      expect(rowsFor(many(FIND_LIMIT + 1), 'item')).toMatchObject({ more: 1 });
      expect(rowsFor(many(FIND_LIMIT + 1), 'item').rows).toHaveLength(50);
    });

    it('fills the first group first: 3 here and 60 elsewhere draw the 3, then 47 others, and 13 more', () => {
      const here = Array.from({ length: 3 }, (_, at) => anItem(`here-${at}`));
      const away = Array.from({ length: 60 }, (_, at) => anItem(`away-${at}`));
      const filed: [string, string][] = [...here.map((item): [string, string] => [item.id, 'plan']), ...away.map((item): [string, string] => [item.id, 'review'])];
      const { rows, more } = rowsFor(aSnapshot([...away, ...here], filed), '-');
      expect(rows.filter((row) => row.here)).toHaveLength(3);
      expect(rows.filter((row) => !row.here)).toHaveLength(47);
      expect(rows.slice(0, 3).every((row) => row.here)).toBe(true);
      expect(more).toBe(13);
    });
  });

  describe('Find on Dashboard matches every open Item drawn on this Dashboard, filed on a Panel here or gathered by a Filter panel here', () => {
    const dueToday = { sets: [[[{ field: 'dueDate', window: 'today', orOverdue: false }]]], groupBy: 'none' };
    const running = { sets: [[[{ field: 'agent' }]]], groupBy: 'none' };
    const filterPanel = (id: string, dashboardId: string, name: string, filter: object): Panel =>
      ({ id, dashboardId, name, kind: 'filter', filter }) as unknown as Panel;
    /** `invoice` is filed on Review (Later), with these Filter panels in place of the base one. */
    const snapshotWith = (panels: Panel[], item: Partial<Item> = {}, extra: Partial<WorkspaceSnapshot> = {}) => {
      const base = aSnapshot([anItem('invoice', item)], [['invoice', 'review']]);
      return { ...base, panels: [...(base.panels ?? []).filter((panel) => panel.id !== 'gather'), ...panels], ...extra } as WorkspaceSnapshot;
    };
    const found = (snapshot: WorkspaceSnapshot, day = '2026-09-01') =>
      findItems(indexForFind(snapshot, day), 'invoice', 'today').rows.filter((row) => row.here);

    it.each([
      {
        situation: 'filed on another Dashboard, gathered by a Filter panel here',
        panels: [filterPanel('gather', 'today', 'Due today', dueToday)],
        item: { dueDate: '2026-09-01' },
        expected: ['Due today +1'],
      },
      {
        situation: 'filed on another Dashboard, gathered only by a Filter panel on that Dashboard',
        panels: [filterPanel('gather', 'later', 'Due later', dueToday)],
        item: { dueDate: '2026-09-01' },
        expected: [],
      },
      {
        situation: 'filed elsewhere, failing the condition of the Filter panel here',
        panels: [filterPanel('gather', 'today', 'Due today', dueToday)],
        item: { dueDate: '2026-09-30' },
        expected: [],
      },
    ])('$situation', ({ panels, item, expected }) => {
      const rows = found(snapshotWith(panels, item as Partial<Item>));
      expect(rows.map((row) => row.where)).toEqual(expected);
      if (expected.length > 0) expect(rows[0]?.panel?.panelId).toBe('gather');
    });

    it('follows the day: found on the day its Due date window holds, then not the day after', () => {
      const snapshot = snapshotWith([filterPanel('gather', 'today', 'Due today', dueToday)], { dueDate: '2026-09-01' } as Partial<Item>);
      expect(found(snapshot, '2026-09-01')).toHaveLength(1);
      expect(found(snapshot, '2026-09-02')).toHaveLength(0);
    });

    it('follows the open runs: found while the Item has an open run, then not after the run closes', () => {
      const panels = [filterPanel('gather', 'today', 'Busy', running)];
      const open = [{ itemId: 'invoice', status: 'running' }] as unknown as AgentRun[];
      const closed: AgentRun[] = [];
      expect(found(snapshotWith(panels, {}, { agentRuns: open })).map((row) => row.where)).toEqual(['Busy +1']);
      expect(found(snapshotWith(panels, {}, { agentRuns: closed }))).toEqual([]);
    });

    it('is still found when this Dashboard’s own filter would hide it, since the index never reads that filter', () => {
      const snapshot = snapshotWith([filterPanel('gather', 'today', 'Due today', dueToday)], { dueDate: '2026-09-01' } as Partial<Item>);
      expect(found(snapshot)).toHaveLength(1);
    });
  });

  describe('an Item drawn on this Dashboard in several places is one row: the Panel it is filed on first, then the Filter panels in Panel order, the rest counted', () => {
    const dueToday = { sets: [[[{ field: 'dueDate', window: 'today', orOverdue: false }]]], groupBy: 'none' };
    const filterPanel = (id: string, name: string): Panel =>
      ({ id, dashboardId: 'today', name, kind: 'filter', filter: dueToday }) as unknown as Panel;
    const rowsFor2 = (filedOn: string, filters: Panel[]) => {
      const base = aSnapshot([anItem('invoice', { dueDate: '2026-09-01' } as Partial<Item>)], [['invoice', filedOn]]);
      const snapshot = { ...base, panels: [...(base.panels ?? []).filter((panel) => panel.id !== 'gather'), ...filters] } as WorkspaceSnapshot;
      return findItems(indexForFind(snapshot, '2026-09-01'), 'invoice', 'today').rows;
    };

    it('names the Panel it is filed on here with +1, and goes to it', () => {
      const rows = rowsFor2('urgent', [filterPanel('f1', 'Due today')]);
      expect(rows.map((row) => [row.where, row.panel?.panelId])).toEqual([['Urgent +1', 'urgent']]);
    });

    it('names the first Filter panel with +1 for an Item filed elsewhere and gathered by two here', () => {
      const rows = rowsFor2('review', [filterPanel('f1', 'First'), filterPanel('f2', 'Second')]);
      expect(rows.map((row) => [row.where, row.panel?.panelId])).toEqual([['First +2', 'f1']]);
    });
  });

  describe('an Item on another Dashboard is listed there, even when a Filter panel here gathers it', () => {
    it('names the Filter panel here in the first group, with the Panel elsewhere counted', () => {
      const base = aSnapshot([anItem('invoice', { dueDate: '2026-09-01' } as Partial<Item>)], [['invoice', 'review']]);
      const gathering = { id: 'f1', dashboardId: 'today', name: 'Due today', kind: 'filter', filter: { sets: [[[{ field: 'dueDate', window: 'today', orOverdue: false }]]], groupBy: 'none' } };
      const snapshot = { ...base, panels: [...(base.panels ?? []).filter((panel) => panel.id !== 'gather'), gathering] } as unknown as WorkspaceSnapshot;
      const rows = findItems(indexForFind(snapshot, '2026-09-01'), 'invoice', 'today').rows;
      expect(rows.map((row) => [row.where, row.panel?.panelId, row.here])).toEqual([['Due today +1', 'f1', true]]);
    });
  });
});
