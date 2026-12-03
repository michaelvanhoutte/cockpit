import { describe, expect, it } from 'vitest';
import type { AgentRun } from '../../../src/domain/agent-run.js';
import type { Item } from '../../../src/domain/item.js';
import {
  NO_DASHBOARD_FILTER,
  NO_ENDING,
  isFiltering,
  itemIdsWithRun,
  matchesDashboardFilter,
  type DashboardFilter,
} from '../../../src/domain/dashboard-filter.js';

/**
 * L1: which Items a Dashboard filter lets through is a decision over values
 * handed in. That the board and the tabs obey it is
 * apps/web/tests/unit/components/PanelBoard.test.tsx and DashboardBar.test.tsx,
 * and what the browser remembers of a filter is
 * apps/web/tests/unit/dashboardFilter.test.ts. The due windows' own boundaries
 * are filters.test.ts's, which the matcher reuses.
 */

// A Wednesday, so "this week" has a Monday before it and a Sunday after.
const ON = '2026-09-09';

function anItem(fields: Partial<Item> = {}): Item {
  return {
    id: 'item',
    title: 'Pay the invoice',
    description: null,
    nextAction: null,
    sender: null,
    priority: null,
    dueDate: null,
    startedAt: null,
    waitingSince: null,
    completedAt: null,
    ...fields,
  } as Item;
}

function filterOf(fields: Partial<DashboardFilter>): DashboardFilter {
  return { ...NO_DASHBOARD_FILTER, ...fields };
}

const NONE = new Set<string>();
const STARTED = '2026-09-08T09:00:00.000Z';
const DONE = '2026-09-08T17:00:00.000Z';
const WAITING = '2026-09-08T12:00:00.000Z';

describe('Dashboards', () => {
  // "Endings: All items and connected apps can't see how an Item ended" (issue 1957).
  describe('the Ending condition keeps exactly the Items closed with the endings chosen', () => {
    const REJECTED = 'end-rejected';
    const WITHDREW = 'end-withdrew';
    const closedAs = (endingId: string | null) => anItem({ completedAt: DONE, endingId });
    const on = (filter: DashboardFilter, item: Item) => matchesDashboardFilter(filter, item, NONE, ON, NONE);

    it.each([
      { situation: 'Rejected chosen', chosen: [REJECTED], passes: [closedAs(REJECTED)], stopped: [closedAs(WITHDREW), closedAs(null), anItem()] },
      { situation: 'Rejected and Withdrew chosen', chosen: [REJECTED, WITHDREW], passes: [closedAs(REJECTED), closedAs(WITHDREW)], stopped: [closedAs(null), anItem()] },
      { situation: 'Done, no ending chosen', chosen: [NO_ENDING], passes: [closedAs(null)], stopped: [closedAs(REJECTED), anItem()] },
    ])('$situation', ({ chosen, passes, stopped }) => {
      const filter = filterOf({ endings: chosen });

      expect(passes.map((item) => on(filter, item))).toEqual(passes.map(() => true));
      expect(stopped.map((item) => on(filter, item))).toEqual(stopped.map(() => false));
    });

    it('the Status filter matches by group: In progress takes an Item at any stage and Done one with a deleted ending', () => {
      const atAStage = anItem({ startedAt: STARTED, stageId: 'screening' });
      const endedAndDeleted = closedAs('end-deleted');

      expect(on(filterOf({ statuses: ['in_progress'] }), atAStage)).toBe(true);
      expect(on(filterOf({ statuses: ['done'] }), endedAndDeleted)).toBe(true);
      expect(on(filterOf({ statuses: ['done'] }), atAStage)).toBe(false);
      expect(on(filterOf({ statuses: ['in_progress'] }), endedAndDeleted)).toBe(false);
    });

    it('Status Done with no ending chosen takes every finished Item, whatever its ending', () => {
      const filter = filterOf({ statuses: ['done'] });

      expect([closedAs(REJECTED), closedAs(WITHDREW), closedAs(null)].map((item) => on(filter, item))).toEqual([true, true, true]);
      expect(on(filter, anItem())).toBe(false);
    });

    it('an ending with Status To do takes nothing, since only a finished Item has one', () => {
      const filter = filterOf({ statuses: ['to_do'], endings: [REJECTED, NO_ENDING] });

      expect([closedAs(REJECTED), closedAs(null), anItem(), anItem({ startedAt: STARTED })].map((item) => on(filter, item))).toEqual([false, false, false, false]);
    });

    it('counts as a filter being on', () => {
      expect(isFiltering(filterOf({ endings: [REJECTED] }))).toBe(true);
    });
  });

  describe('a Dashboard filter lets through only the Items meeting every condition set', () => {
    it.each([
      {
        situation: 'Status To do takes Items not started and not finished',
        filter: filterOf({ statuses: ['to_do'] }),
        passes: [anItem()],
        stopped: [anItem({ startedAt: STARTED }), anItem({ completedAt: DONE }), anItem({ startedAt: STARTED, completedAt: DONE })],
      },
      {
        situation: 'Status In progress takes Items started and not finished',
        filter: filterOf({ statuses: ['in_progress'] }),
        passes: [anItem({ startedAt: STARTED })],
        stopped: [anItem(), anItem({ startedAt: STARTED, completedAt: DONE })],
      },
      {
        situation: 'Status To do and In progress take a waiting Item too, whatever its status',
        filter: filterOf({ statuses: ['to_do', 'in_progress'] }),
        passes: [anItem({ waitingSince: WAITING }), anItem({ startedAt: STARTED, waitingSince: WAITING })],
        stopped: [anItem({ completedAt: DONE })],
      },
      {
        situation: 'Waiting takes only Items waiting and not finished, any status',
        filter: filterOf({ waiting: true }),
        passes: [anItem({ waitingSince: WAITING }), anItem({ startedAt: STARTED, waitingSince: WAITING })],
        stopped: [anItem(), anItem({ startedAt: STARTED }), anItem({ waitingSince: WAITING, completedAt: DONE })],
      },
      {
        situation: 'Waiting with Status In progress takes waiting In progress Items only',
        filter: filterOf({ waiting: true, statuses: ['in_progress'] }),
        passes: [anItem({ startedAt: STARTED, waitingSince: WAITING })],
        stopped: [anItem({ waitingSince: WAITING }), anItem({ startedAt: STARTED })],
      },
      {
        situation: 'Status Done takes Items finished, started or not',
        filter: filterOf({ statuses: ['done'] }),
        passes: [anItem({ completedAt: DONE }), anItem({ startedAt: STARTED, completedAt: DONE })],
        stopped: [anItem(), anItem({ startedAt: STARTED })],
      },
      {
        situation: 'Status To do and In progress takes Items in either',
        filter: filterOf({ statuses: ['to_do', 'in_progress'] }),
        passes: [anItem(), anItem({ startedAt: STARTED })],
        stopped: [anItem({ completedAt: DONE })],
      },
      {
        situation: 'Status In progress and Priority High takes only Items meeting both',
        filter: filterOf({ statuses: ['in_progress'], priorities: ['high'] }),
        passes: [anItem({ startedAt: STARTED, priority: 'high' })],
        stopped: [anItem({ startedAt: STARTED, priority: 'low' }), anItem({ priority: 'high' })],
      },
      {
        situation: 'Priority High and No priority takes High and unprioritised Items',
        filter: filterOf({ priorities: ['high', 'none'] }),
        passes: [anItem({ priority: 'high' }), anItem({ priority: null })],
        stopped: [anItem({ priority: 'normal' }), anItem({ priority: 'low' })],
      },
      {
        situation: 'Due this week, or overdue, takes this week and what is past',
        filter: filterOf({ due: { window: 'week', orOverdue: true } }),
        passes: [anItem({ dueDate: '2026-09-13' }), anItem({ dueDate: '2026-08-01' })],
        stopped: [anItem({ dueDate: '2026-09-14' }), anItem({ dueDate: null })],
      },
      {
        situation: 'Due this week, not overdue, leaves what is past out',
        filter: filterOf({ due: { window: 'week', orOverdue: false } }),
        passes: [anItem({ dueDate: '2026-09-09' })],
        stopped: [anItem({ dueDate: '2026-08-01' })],
      },
      {
        situation: 'Due not set takes only Items with no due date',
        filter: filterOf({ due: { window: 'none', orOverdue: true } }),
        passes: [anItem({ dueDate: null })],
        stopped: [anItem({ dueDate: '2026-09-09' })],
      },
      {
        situation: 'Containing "vat" matches title, description and next action, in any case',
        filter: filterOf({ text: ' vat ' }),
        passes: [
          anItem({ title: 'File the VAT return' }),
          anItem({ description: 'about vat' }),
          anItem({ nextAction: 'Ask for the Vat number' }),
        ],
        stopped: [anItem({ sender: 'vat@example.com' }), anItem({ title: 'Pay the invoice' })],
      },
      {
        situation: 'Priority High and Containing "vat" takes only Items meeting both',
        filter: filterOf({ priorities: ['high'], text: 'vat' }),
        passes: [anItem({ title: 'VAT', priority: 'high' })],
        stopped: [anItem({ title: 'VAT', priority: 'low' }), anItem({ title: 'Rent', priority: 'high' })],
      },
      {
        situation: 'nothing set takes every Item',
        filter: NO_DASHBOARD_FILTER,
        passes: [anItem({ priority: 'low', dueDate: '2020-01-01' }), anItem()],
        stopped: [],
      },
    ])('$situation', ({ filter, passes, stopped }) => {
      for (const item of passes) expect(matchesDashboardFilter(filter, item, NONE, ON, NONE)).toBe(true);
      for (const item of stopped) expect(matchesDashboardFilter(filter, item, NONE, ON, NONE)).toBe(false);
    });

    it.each([
      { situation: 'With takes Items holding an attachment', choice: 'with' as const, holds: true },
      { situation: 'Without takes Items holding none', choice: 'without' as const, holds: false },
    ])('Attachments $situation', ({ choice, holds }) => {
      const filter = filterOf({ attachments: choice });
      const withAttachments = new Set(['item']);
      expect(matchesDashboardFilter(filter, anItem(), withAttachments, ON, NONE)).toBe(holds);
      expect(matchesDashboardFilter(filter, anItem({ id: 'other' }), withAttachments, ON, NONE)).toBe(!holds);
    });

    it.each([
      { situation: 'Agent running takes an Item with an open run', filter: filterOf({ agentRunning: true }), item: anItem(), runs: ['item'], shown: true },
      { situation: 'Agent running leaves out an Item with no run', filter: filterOf({ agentRunning: true }), item: anItem(), runs: ['other'], shown: false },
      { situation: 'Agent running leaves out every Item where nothing has a run', filter: filterOf({ agentRunning: true }), item: anItem(), runs: [], shown: false },
      { situation: 'Agent running off makes no difference to what runs exist', filter: filterOf({ priorities: ['high'] }), item: anItem({ priority: 'high' }), runs: [], shown: true },
      { situation: 'Agent running and Priority High leaves out a Low Item that has a run', filter: filterOf({ agentRunning: true, priorities: ['high'] }), item: anItem({ priority: 'low' }), runs: ['item'], shown: false },
      { situation: 'Agent running and Priority High takes a High Item with a run', filter: filterOf({ agentRunning: true, priorities: ['high'] }), item: anItem({ priority: 'high' }), runs: ['item'], shown: true },
    ])('$situation', ({ filter, item, runs, shown }) => {
      expect(matchesDashboardFilter(filter, item, NONE, ON, new Set(runs))).toBe(shown);
    });

    it('reads one Item id per run, whatever its status, over any number of runs', () => {
      const runs = ['starting', 'working', 'failed', 'unknown'].map((status, at) => ({ itemId: `i${at}`, status }) as AgentRun);
      const many = Array.from({ length: 5000 }, (_, at) => ({ itemId: `m${at % 100}` }) as AgentRun);
      expect([...itemIdsWithRun(runs)]).toEqual(['i0', 'i1', 'i2', 'i3']);
      expect(itemIdsWithRun([]).size).toBe(0);
      expect(itemIdsWithRun(many).size).toBe(100);
    });

    it('a filter with only blank text set is not filtering', () => {
      expect(isFiltering(filterOf({ text: '   ' }))).toBe(false);
      expect(isFiltering(filterOf({ attachments: 'with' }))).toBe(true);
      expect(isFiltering(filterOf({ agentRunning: true }))).toBe(true);
      expect(isFiltering(filterOf({ statuses: ['in_progress'] }))).toBe(true);
    });
  });
});
