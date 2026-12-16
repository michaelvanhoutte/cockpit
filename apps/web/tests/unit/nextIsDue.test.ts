import { describe, expect, it } from 'vitest';
import { NO_DASHBOARD_FILTER, panelRows, type Filing, type Item, type Panel } from '@cockpit/shared';
import { weekdayDayYearLabel } from '../../src/dateFormat';
import { idsOf, nextIsDue } from '../../src/nextIsDue';

/**
 * F1: when the bar says where the next Item of a repeating Item is, decided over the
 * Workspace as the board held it and as it holds it now. That the bar draws it and Show
 * changes the Panel is tests/unit/components/PanelBoard.test.tsx's.
 */

const TODAY = '2026-11-20';
const IN_31_DAYS = '2026-12-21';
const IN_30_DAYS = '2026-12-20';

const aPanel = (id: string): Panel =>
  ({ id, tenantId: 'tenant', dashboardId: 'today', name: id, kind: 'items', neverPropose: false, filter: null, sort: null, columns: null }) as Panel;

function anItem(id: string, over: Partial<Item> = {}): Item {
  return {
    id,
    title: id,
    description: null,
    nextAction: null,
    completedAt: null,
    startedAt: null,
    priority: null,
    dueDate: null,
    deletedAt: null,
    repeatFrequency: null,
    ...over,
  } as unknown as Item;
}

/** A next Item: it repeats, and is due on `dueDate`. */
const aNext = (id: string, dueDate: string | null, over: Partial<Item> = {}) => anItem(id, { repeatFrequency: 'monthly', dueDate, ...over });

/** What the board holds before and after, with each Panel's own Items filed on it and `shown` the Panels showing later Items. */
function decide(c: {
  before: Item[] | null;
  now: Item[];
  onScreen: Panel[];
  filedOn: Record<string, string[]>;
  shown?: string[];
}) {
  const filings: Filing[] = Object.entries(c.filedOn).flatMap(([panelId, itemIds]) => itemIds.map((itemId, position) => ({ panelId, itemId, position })));
  return nextIsDue({
    seen: c.before === null ? null : idsOf(c.before),
    items: c.now,
    panels: c.onScreen,
    today: TODAY,
    isShown: (panelId) => (c.shown ?? []).includes(panelId),
    rowsOf: (panel, hideLater) =>
      panelRows(panel, {
        items: c.now,
        filings,
        panelsInWorkspace: c.onScreen,
        dashboards: [{ id: 'today' }],
        filter: NO_DASHBOARD_FILTER,
        withAttachments: new Set(),
        withRun: new Set(),
        today: TODAY,
        hideLater,
      }),
  });
}

const rent = aPanel('rent');
const finished = anItem('rent-1', { completedAt: '2026-11-20T08:00:00.000Z', repeatFrequency: 'monthly', dueDate: '2026-11-20' });

describe('Panels', () => {
  describe('the bar says when the next Item of a repeating Item is due where its Panel hides it as later', () => {
    it.each([
      { situation: 'the next Item is due 31 days out', due: IN_31_DAYS, shown: [], says: true },
      { situation: 'the next Item is due 30 days out', due: IN_30_DAYS, shown: [], says: false },
      { situation: 'the next Item is due tomorrow', due: '2026-11-21', shown: [], says: false },
      { situation: 'the Panel already shows its later Items', due: IN_31_DAYS, shown: ['rent'], says: false },
    ])('$situation', ({ due, shown, says }) => {
      const next = aNext('rent-2', due, { title: 'Pay the rent' });
      const said = decide({ before: [finished], now: [finished, next], onScreen: [rent], filedOn: { rent: ['rent-2'] }, shown });
      if (!says) return expect(said).toBeNull();
      expect(said).toEqual({
        panelId: 'rent',
        label: 'Pay the rent',
        what: `Next “Pay the rent” is due ${weekdayDayYearLabel(due)}`,
        split: { title: 'Next “Pay the rent”', rest: ` is due ${weekdayDayYearLabel(due)}` },
      });
    });

    it('says nothing for a next Item that is on no Panel', () => {
      const next = aNext('rent-2', IN_31_DAYS);
      expect(decide({ before: [finished], now: [finished, next], onScreen: [rent], filedOn: {} })).toBeNull();
    });

    it('says it once for a next Item on two Panels, and Show is for the one on screen', () => {
      const elsewhere = aPanel('elsewhere');
      const next = aNext('rent-2', IN_31_DAYS);
      const said = decide({ before: [finished], now: [finished, next], onScreen: [rent], filedOn: { rent: ['rent-2'], elsewhere: ['rent-2'] } });
      expect(said?.panelId).toBe('rent');
      // Neither on screen is the same as the one on screen being the other.
      expect(decide({ before: [finished], now: [finished, next], onScreen: [elsewhere], filedOn: { rent: ['rent-2'] } })).toBeNull();
    });

    it('says nothing for a repeating Item that was already there, hidden, when the Workspace was read', () => {
      const already = aNext('rent-2', IN_31_DAYS);
      expect(decide({ before: [already], now: [already], onScreen: [rent], filedOn: { rent: ['rent-2'] } })).toBeNull();
    });

    it('says nothing for the first read of a board, which only sets what is already there', () => {
      const already = aNext('rent-2', IN_31_DAYS);
      expect(decide({ before: null, now: [already], onScreen: [rent], filedOn: { rent: ['rent-2'] } })).toBeNull();
    });

    it('says nothing a second time for the same read drawn again', () => {
      const next = aNext('rent-2', IN_31_DAYS);
      const read = [finished, next];
      expect(decide({ before: [finished], now: read, onScreen: [rent], filedOn: { rent: ['rent-2'] } })).not.toBeNull();
      // The board holds this read from then on, so drawing it again is a read with nothing new in it.
      expect(decide({ before: read, now: read, onScreen: [rent], filedOn: { rent: ['rent-2'] } })).toBeNull();
    });

    it.each([
      { situation: 'is already finished', over: { completedAt: '2026-11-21T08:00:00.000Z' }, due: IN_31_DAYS },
      { situation: 'is dismissed', over: { deletedAt: '2026-11-21T08:00:00.000Z' }, due: IN_31_DAYS },
      { situation: 'has no due date', over: {}, due: null },
      { situation: 'is overdue', over: {}, due: '2026-11-01' },
    ])('says nothing for a new repeating Item that $situation', ({ over, due }) => {
      const next = aNext('rent-2', due, over);
      expect(decide({ before: [finished], now: [finished, next], onScreen: [rent], filedOn: { rent: ['rent-2'] } })).toBeNull();
    });

    it('says nothing for a new Item that does not repeat', () => {
      const plain = anItem('later', { dueDate: IN_31_DAYS });
      expect(decide({ before: [], now: [plain], onScreen: [rent], filedOn: { rent: ['later'] } })).toBeNull();
    });

    it('keeps the date whole beside a title too long for the bar, which cuts the title and nothing after it', () => {
      const title = 'Pay the rent for the flat on the second floor, and send the receipt to the landlord and the accountant';
      const said = decide({ before: [finished], now: [finished, aNext('rent-2', IN_31_DAYS, { title })], onScreen: [rent], filedOn: { rent: ['rent-2'] } });
      expect(said?.split.title).toBe(`Next “${title}”`);
      expect(said?.split.rest).toBe(` is due ${weekdayDayYearLabel(IN_31_DAYS)}`);
    });
  });
});
