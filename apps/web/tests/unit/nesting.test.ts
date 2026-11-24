import { describe, expect, it } from 'vitest';
import type { ChildRow, Filing } from '@cockpit/shared';
import { aimAfter, isArmed, type Aim } from '../../src/nestingAim';
import { leavesOfAPick, planDropOntoARow, planPuttingInside, refusesNesting, whereOnARow, type DropOntoARow, type RowDropPlan } from '../../src/nesting';

/**
 * F1: where a drop onto a row lands, and what it leaves ("Drag to nest in
 * Panels and the Inbox", issue 1857). The arithmetic is proved here, from
 * boxes and the held copy: jsdom has no layout, and the pointer itself is the
 * browser walk's.
 */

const [CHAPTER_3, CHAPTER_4, STORM, FERRY, FLASHBACK] = ['i-chapter-3', 'i-chapter-4', 'i-storm', 'i-ferry', 'i-flashback'];
const [SCENES, DRAFTS] = ['p-scenes', 'p-drafts'];

const box = { top: 100, height: 40, left: 0, width: 300 };

describe('Panels', () => {
  describe('where a drop on a row lands', () => {
    it.each([
      { situation: 'the middle of a row', y: 120, where: 'inside' },
      { situation: 'just inside the top quarter', y: 109, where: 'before' },
      { situation: 'the top quarter', y: 103, where: 'before' },
      { situation: 'the bottom quarter', y: 137, where: 'after' },
      { situation: 'just past the middle half', y: 131, where: 'after' },
    ])('is $where for $situation', ({ y, where }) => {
      expect(whereOnARow(box, 150, y)).toBe(where);
    });

    it.each([
      { situation: 'the middle of a card', x: 150, where: 'inside' },
      { situation: 'the left edge of a card', x: 20, where: 'before' },
      { situation: 'the right edge of a card', x: 280, where: 'after' },
    ])('is $where for $situation in columns', ({ x, where }) => {
      expect(whereOnARow(box, x, 120, true)).toBe(where);
    });

    const inside: ChildRow[] = [
      { parentId: STORM, childId: FERRY, position: 0 },
      { parentId: FERRY, childId: FLASHBACK, position: 0 },
    ];
    it.each([
      { situation: 'the dragged Item’s own row', carried: [STORM], target: STORM, refused: true },
      { situation: 'a row inside it', carried: [STORM], target: FERRY, refused: true },
      { situation: 'a row two levels inside it', carried: [STORM], target: FLASHBACK, refused: true },
      { situation: 'a row inside one of the Items of a selection', carried: [CHAPTER_3, STORM], target: FERRY, refused: true },
      { situation: 'a row beside it', carried: [STORM], target: CHAPTER_4, refused: false },
      { situation: 'the row holding it', carried: [FERRY], target: STORM, refused: false },
    ])('offers no drop onto $situation: $refused', ({ carried, target, refused }) => {
      expect(refusesNesting(carried, target, inside)).toBe(refused);
    });
  });

  describe('what a drop onto a row leaves, and whether it asks', () => {
    const filed = (itemId: string, panelId: string): Filing => ({ itemId, panelId, position: 0 }) as Filing;
    const drop = (over: Partial<DropOntoARow>): DropOntoARow => ({
      carried: [STORM],
      target: CHAPTER_4,
      rows: [],
      filings: [filed(STORM, SCENES)],
      from: { parentId: null, panelId: SCENES },
      selectionPanels: null,
      list: { panelId: SCENES, heldBy: null },
      keys: { move: false, add: false },
      ...over,
    });
    const planned = (over: Partial<DropOntoARow>) => planDropOntoARow(drop(over)) as Exclude<RowDropPlan, { refused: string }>;

    it.each([
      {
        situation: 'a top-level row onto a row of the same Panel',
        over: {},
        asks: false,
        answer: 'move',
        leaves: [{ itemId: STORM, panelId: SCENES }],
      },
      {
        situation: 'a child onto another row of the same list',
        over: {
          from: { parentId: CHAPTER_3, panelId: null },
          rows: [{ parentId: CHAPTER_3, childId: STORM, position: 0 }],
          filings: [],
          list: { panelId: SCENES, heldBy: CHAPTER_3 },
        },
        asks: false,
        answer: 'move',
        leaves: [{ itemId: STORM, parentId: CHAPTER_3 }],
      },
      {
        situation: 'a row from another Panel',
        over: { list: { panelId: DRAFTS, heldBy: null } },
        asks: true,
        answer: 'ask',
        leaves: [{ itemId: STORM, panelId: SCENES }],
      },
      {
        situation: 'a child from another parent',
        over: {
          from: { parentId: CHAPTER_3, panelId: null },
          rows: [{ parentId: CHAPTER_3, childId: STORM, position: 0 }],
          filings: [],
          list: { panelId: SCENES, heldBy: null },
        },
        asks: true,
        answer: 'ask',
        leaves: [{ itemId: STORM, parentId: CHAPTER_3 }],
      },
      {
        situation: 'a row from another Panel, with Shift held',
        over: { list: { panelId: DRAFTS, heldBy: null }, keys: { move: true, add: false } },
        asks: true,
        answer: 'move',
        leaves: [{ itemId: STORM, panelId: SCENES }],
      },
      {
        situation: 'a row from another Panel, with Ctrl or Option held',
        over: { list: { panelId: DRAFTS, heldBy: null }, keys: { move: false, add: true } },
        asks: true,
        answer: 'add',
        leaves: [{ itemId: STORM, panelId: SCENES }],
      },
      {
        situation: 'a row of the same Panel, with Ctrl held, which asked nothing to answer',
        over: { keys: { move: false, add: true } },
        asks: false,
        answer: 'move',
        leaves: [{ itemId: STORM, panelId: SCENES }],
      },
      {
        situation: 'an Inbox row onto an Inbox row',
        over: { filings: [], from: { parentId: null, panelId: null }, list: { panelId: null, heldBy: null } },
        asks: false,
        answer: 'move',
        leaves: [],
      },
    ])('$situation: asks=$asks, then $answer', ({ over, asks, answer, leaves }) => {
      const plan = planned(over);

      expect(plan).toMatchObject({ asks, answer, leaves, childIds: [STORM], order: [STORM] });
    });

    it('goes inside the end of what the parent holds', () => {
      const plan = planned({ rows: [{ parentId: CHAPTER_4, childId: FERRY, position: 0 }] });

      expect(plan.order).toEqual([FERRY, STORM]);
    });

    it('does nothing for an Item that is inside the row already and leaves nothing', () => {
      const plan = planDropOntoARow(
        drop({ rows: [{ parentId: CHAPTER_4, childId: STORM, position: 0 }], filings: [], from: { parentId: null, panelId: null } }),
      );

      expect(plan).toBeNull();
    });

    it('refuses more Items than a change takes', () => {
      const many = Array.from({ length: 51 }, (_, at) => `i-${at}`);

      const plan = planDropOntoARow(drop({ carried: many, filings: [] }));

      expect(plan).toEqual({ refused: expect.stringContaining('50') });
    });
  });
});

describe('Selection', () => {
  describe('a selection dropped onto a row is one change built from what is picked', () => {
    it('puts every Item inside in one change, each leaving the Panels of the Dashboard it was picked on', () => {
      const plan = planDropOntoARow({
        carried: [STORM, FERRY, FLASHBACK],
        target: CHAPTER_4,
        rows: [],
        filings: [
          { itemId: STORM, panelId: SCENES, position: 0 },
          { itemId: FERRY, panelId: DRAFTS, position: 0 },
        ] as Filing[],
        from: { parentId: null, panelId: SCENES },
        selectionPanels: [SCENES, DRAFTS],
        list: { panelId: SCENES, heldBy: null },
        keys: { move: false, add: false },
      }) as Exclude<RowDropPlan, { refused: string }>;

      expect(plan.childIds).toEqual([STORM, FERRY, FLASHBACK]);
      expect(plan.order).toEqual([STORM, FERRY, FLASHBACK]);
      expect(plan.leaves).toEqual([
        { itemId: STORM, panelId: SCENES },
        { itemId: FERRY, panelId: DRAFTS },
      ]);
      // One of them came from another Panel of the Dashboard, so the whole drop is one question.
      expect(plan.answer).toBe('ask');
    });

    it('asks nothing of a selection picked in the Inbox', () => {
      const plan = planDropOntoARow({
        carried: [STORM, FERRY],
        target: CHAPTER_4,
        rows: [],
        filings: [],
        from: { parentId: null, panelId: null },
        selectionPanels: [],
        list: { panelId: null, heldBy: null },
        keys: { move: false, add: false },
      }) as Exclude<RowDropPlan, { refused: string }>;

      expect(plan).toMatchObject({ childIds: [STORM, FERRY], leaves: [], answer: 'move' });
    });
  });
});

describe('Panels', () => {
  describe('putting Items inside a parent moves them out of the list they were picked in, and nowhere else', () => {
    const filed = (itemId: string, panelId: string): Filing => ({ itemId, panelId, position: 0 }) as Filing;
    const panels = [
      { id: SCENES, dashboardId: 'd-1' },
      { id: DRAFTS, dashboardId: 'd-1' },
      { id: 'p-other', dashboardId: 'd-2' },
    ];
    const pick = (over: Partial<Parameters<typeof leavesOfAPick>[0]>) =>
      leavesOfAPick({
        carried: [STORM, FERRY],
        target: CHAPTER_4,
        rows: [],
        filings: [filed(STORM, SCENES), filed(FERRY, DRAFTS), filed(FERRY, 'p-other')],
        panels,
        where: { panelId: SCENES, heldBy: null, dashboardId: 'd-1', selection: true },
        ...over,
      });

    it.each([
      {
        situation: 'a selection on a Dashboard leaves every Panel of that Dashboard it is on, and none of another Dashboard',
        over: {},
        leaves: [
          { itemId: STORM, panelId: SCENES },
          { itemId: FERRY, panelId: DRAFTS },
        ],
      },
      {
        situation: 'one row’s menu leaves only the Panel that row is on',
        over: { carried: [FERRY], where: { panelId: DRAFTS, heldBy: null, dashboardId: 'd-1', selection: false } },
        leaves: [{ itemId: FERRY, panelId: DRAFTS }],
      },
      {
        situation: 'a child picked in its parent’s list leaves that parent',
        over: {
          carried: [STORM],
          rows: [{ parentId: CHAPTER_3, childId: STORM, position: 0 }],
          filings: [],
          where: { panelId: null, heldBy: CHAPTER_3, dashboardId: null, selection: false },
        },
        leaves: [{ itemId: STORM, parentId: CHAPTER_3 }],
      },
      {
        situation: 'Items picked in the Inbox leave nothing',
        over: { filings: [], where: { panelId: null, heldBy: null, dashboardId: null, selection: true } },
        leaves: [],
      },
    ])('$situation', ({ over, leaves }) => {
      expect(pick(over as never)).toEqual(leaves);
    });

    it('sends no change for an Item already inside the parent with nothing to leave', () => {
      expect(
        planPuttingInside({ carried: [STORM], target: CHAPTER_4, rows: [{ parentId: CHAPTER_4, childId: STORM, position: 0 }], leaves: [] }),
      ).toEqual([]);
    });

    it('sends one change per 50 Items, each with its own leaves and the parent’s whole order at that point', () => {
      const carried = Array.from({ length: 60 }, (_, at) => `i-${at}`);
      const leaves = carried.map((itemId) => ({ itemId, panelId: SCENES }));

      const batches = planPuttingInside({ carried, target: CHAPTER_4, rows: [{ parentId: CHAPTER_4, childId: 'i-held', position: 0 }], leaves });

      expect(batches.map((batch) => batch.childIds.length)).toEqual([50, 10]);
      expect(batches[0]!.leaves).toEqual(leaves.slice(0, 50));
      expect(batches[1]!.leaves).toEqual(leaves.slice(50));
      expect(batches[0]!.order).toEqual(['i-held', ...carried.slice(0, 50)]);
      expect(batches[1]!.order).toEqual(['i-held', ...carried]);
    });
  });
});

describe('Panels', () => {
  describe('a child row ticked in a parent’s list on a Dashboard leaves that parent', () => {
    it('takes a child out of the parent unfolded under a row of the Dashboard, and out of no folded one', () => {
      const pick = (unfolded: string[]) =>
        leavesOfAPick({
          carried: [STORM],
          target: CHAPTER_4,
          rows: [
            { parentId: CHAPTER_3, childId: STORM, position: 0 },
            { parentId: FLASHBACK, childId: STORM, position: 0 },
          ],
          filings: [{ itemId: CHAPTER_3, panelId: SCENES, position: 0 } as Filing],
          panels: [{ id: SCENES, dashboardId: 'd-1' }],
          where: { panelId: null, heldBy: null, dashboardId: 'd-1', selection: true },
          unfolded: new Set(unfolded),
        });

      expect(pick([CHAPTER_3, FLASHBACK])).toEqual([{ itemId: STORM, parentId: CHAPTER_3 }]);
      expect(pick([])).toEqual([]);
    });
  });
});

describe('Ordering', () => {
  /** "Drag to nest: drag children to reorder them" (issue 1858): the parent's whole order from the gap among the rows drawn. */
  describe('a drop between a parent’s children puts the row at that gap in the parent’s order', () => {
    const [ONE, TWO, THREE, FOUR, LAST_WEEK] = ['i-one', 'i-two', 'i-three', 'i-four', 'i-last-week'];
    const inOrder = (...ids: string[]): ChildRow[] => ids.map((childId, position) => ({ parentId: CHAPTER_3, childId, position }));
    const among = (over: Partial<DropOntoARow>, at: { drawn: string[]; gap: number }): DropOntoARow => ({
      carried: [TWO],
      target: CHAPTER_3,
      among: { drawn: at.drawn, gap: at.gap, sorted: false },
      rows: inOrder(ONE, TWO, THREE, FOUR),
      filings: [],
      from: { parentId: CHAPTER_3, panelId: null },
      selectionPanels: null,
      list: { panelId: SCENES, heldBy: CHAPTER_3 },
      keys: { move: false, add: false },
      ...over,
    });
    const planned = (over: Partial<DropOntoARow>, at: Parameters<typeof among>[1]) =>
      planDropOntoARow(among(over, at)) as Exclude<RowDropPlan, { refused: string }> | null;

    it.each([
      { situation: 'a child dragged up two places', carried: THREE, gap: 0, order: [THREE, ONE, TWO, FOUR] },
      { situation: 'a child dragged up one place', carried: TWO, gap: 0, order: [TWO, ONE, THREE, FOUR] },
      { situation: 'a child dragged down past one sibling', carried: TWO, gap: 3, order: [ONE, THREE, TWO, FOUR] },
      { situation: 'a child dragged below the last', carried: ONE, gap: 4, order: [TWO, THREE, FOUR, ONE] },
    ])('is the order with $situation where it was let go', ({ carried, gap, order }) => {
      const plan = planned({ carried: [carried] }, { drawn: [ONE, TWO, THREE, FOUR], gap });

      expect(plan).toMatchObject({ childIds: [carried], order, arrived: [], leaves: [], answer: 'move' });
    });

    it.each([
      { situation: 'the gap above it', gap: 1 },
      { situation: 'the gap below it', gap: 2 },
    ])('sends no change for a child let go at $situation, where it started', ({ gap }) => {
      expect(planned({}, { drawn: [ONE, TWO, THREE, FOUR], gap })).toBeNull();
    });

    it('keeps a child finished last week, which is not drawn, where it was, the row landing before the drawn one it was let go above', () => {
      const rows = inOrder(ONE, LAST_WEEK, TWO, THREE);

      const plan = planned({ carried: [THREE], rows }, { drawn: [ONE, TWO, THREE], gap: 1 });

      expect(plan!.order).toEqual([ONE, LAST_WEEK, THREE, TWO]);
    });

    it('puts a row from elsewhere between two children, leaving what it leaves as a drop onto a row does', () => {
      const plan = planned(
        {
          carried: [STORM],
          from: { parentId: null, panelId: DRAFTS },
          filings: [{ itemId: STORM, panelId: DRAFTS, position: 0 }] as Filing[],
        },
        { drawn: [ONE, TWO, THREE, FOUR], gap: 2 },
      );

      expect(plan).toMatchObject({
        childIds: [STORM],
        order: [ONE, TWO, STORM, THREE, FOUR],
        arrived: [STORM],
        leaves: [{ itemId: STORM, panelId: DRAFTS }],
        asks: true,
        answer: 'ask',
      });
    });

    it('moves without asking a top-level row of the same Panel put among the children', () => {
      const plan = planned(
        {
          carried: [STORM],
          from: { parentId: null, panelId: SCENES },
          filings: [{ itemId: STORM, panelId: SCENES, position: 0 }] as Filing[],
        },
        { drawn: [ONE, TWO, THREE, FOUR], gap: 0 },
      );

      expect(plan).toMatchObject({ order: [STORM, ONE, TWO, THREE, FOUR], asks: false, answer: 'move' });
    });

    it('places a selection together at the gap, in the order carried', () => {
      const plan = planned({ carried: [ONE, FOUR] }, { drawn: [ONE, TWO, THREE, FOUR], gap: 2 });

      expect(plan!.order).toEqual([TWO, ONE, FOUR, THREE]);
    });

    it('names the ones it put in another place, which an Undo puts back', () => {
      const plan = planned({ carried: [THREE] }, { drawn: [ONE, TWO, THREE, FOUR], gap: 0 });

      expect(plan!.reordered).toEqual([THREE]);
    });
  });

  describe('a sorted Panel’s children follow the sort and take no reorder', () => {
    const [ONE, TWO, THREE] = ['i-one', 'i-two', 'i-three'];
    const sortedDrop = (over: Partial<DropOntoARow>): DropOntoARow => ({
      carried: [TWO],
      target: CHAPTER_3,
      among: { drawn: [ONE, TWO, THREE], gap: 0, sorted: true },
      rows: [ONE, TWO, THREE].map((childId, position) => ({ parentId: CHAPTER_3, childId, position })),
      filings: [],
      from: { parentId: CHAPTER_3, panelId: null },
      selectionPanels: null,
      list: { panelId: SCENES, heldBy: CHAPTER_3 },
      keys: { move: false, add: false },
      ...over,
    });

    it('does nothing for a child let go among its own siblings', () => {
      expect(planDropOntoARow(sortedDrop({}))).toBeNull();
    });

    it('puts a row from elsewhere at the end of the order, wherever it was let go', () => {
      const plan = planDropOntoARow(sortedDrop({ carried: [STORM], from: { parentId: null, panelId: null } }));

      expect(plan).toMatchObject({ childIds: [STORM], order: [ONE, TWO, THREE, STORM], reordered: [] });
    });
  });
});

/**
 * F1: a row takes a drop inside only once the pointer has rested on its middle half ("Drag to nest: nothing shows
 * that a drop between rows files an Item on the Panel", issue 1982). The rest is arithmetic over the `dragover`
 * events and their times; the list's box and the pointer are the browser walk's.
 */
describe('Panels', () => {
  describe('a row takes a drop inside only once the pointer has rested on its middle half for half a second', () => {
    /** Each event is the row of this list whose middle half the pointer is on (null on none of its rows) and when; says whether the last arms its row. */
    function armedAfter(...events: [at: number, row: string | null][]): boolean {
      let aim: Aim | null = null;
      for (const [at, row] of events) aim = aimAfter(aim, row, at);
      const [at, row] = events[events.length - 1]!;
      return isArmed(aim, row, at);
    }

    it('is not armed on the first drag-over on a row', () => {
      expect(armedAfter([1000, STORM])).toBe(false);
    });

    it('is armed on the same row half a second later', () => {
      expect(armedAfter([1000, STORM], [1200, STORM], [1400, STORM], [1500, STORM])).toBe(true);
    });

    it('is not armed a moment before the half second', () => {
      expect(armedAfter([1000, STORM], [1200, STORM], [1400, STORM], [1499, STORM])).toBe(false);
    });

    it('starts the wait of another row afresh when the pointer moves onto it before the half second', () => {
      expect(armedAfter([1000, STORM], [1200, STORM], [1300, FERRY], [1500, FERRY], [1700, FERRY])).toBe(false);
      expect(armedAfter([1000, STORM], [1200, STORM], [1300, FERRY], [1500, FERRY], [1700, FERRY], [1800, FERRY])).toBe(true);
    });

    it('starts the wait again on the first row once the pointer has left it and come back', () => {
      expect(armedAfter([1000, STORM], [1200, STORM], [1300, FERRY], [1400, STORM], [1600, STORM])).toBe(false);
    });

    it('starts the wait again on a row not seen for more than 0.6 s', () => {
      expect(armedAfter([1000, STORM], [1100, STORM], [1701, STORM], [2200, STORM])).toBe(false);
    });

    it('arms a still pointer in a browser that repeats drag-over as slowly as the spec allows, every 550 ms', () => {
      expect(armedAfter([1000, STORM], [1550, STORM])).toBe(true);
    });

    it('never arms a row whose middle half the pointer is not on, however long', () => {
      expect(armedAfter([1000, null], [2000, null], [5000, null])).toBe(false);
    });

    it('does not reset the wait when a list the row is not in sees the same event', () => {
      // Each list a drag crosses is told of it: the one the row is not in sees no row at all.
      expect(armedAfter([1000, STORM], [1200, null], [1200, STORM], [1400, null], [1400, STORM], [1500, null], [1500, STORM])).toBe(true);
    });
  });
});