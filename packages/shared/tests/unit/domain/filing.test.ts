import { describe, expect, it } from 'vitest';
import type { Dashboard, Item } from '../../../src/domain/item.js';
import type { Filing, Panel } from '../../../src/domain/panel.js';
import { filingsThatFile, itemsInTheInbox, itemsLeftInTheInboxByTakingOff, itemsOnPanel, itemsThatAreFiled, whereItIs } from '../../../src/domain/filing.js';
import { whereItSits } from '../../../src/domain/held-places.js';

/**
 * L1: what the Inbox holds is a view over the snapshot, so this is pure logic
 * with no query to prove against a database. Which filings the server puts in
 * the snapshot at all - deleted panels' are left out - is proved against a real
 * one in apps/api/tests/integration/http/panel-items.test.ts.
 */

function anItem(id: string, completedAt: string | null = null): Item {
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
    title: id,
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
    category: null,
    colour: null,
    sourceResolvedAt: null,
    nextAction: null,
    completedAt,
    startedAt: null,
    priority: null,
    prioritySetAt: null,
    dueDateChosenAt: null,
    capturedTimeZone: null,
    dueDate: null,
    dueDateSetAt: null,
    unseen: false,
    deletedAt: null,
    createdAt: '2026-08-31T08:00:00.000Z',
    updatedAt: '2026-08-31T08:00:00.000Z',
  };
}

/**
 * A dismissed item is not here at all: the workspace leaves it out before the
 * browser sees it, so being finished with one is the only thing these two
 * derivations have to decide about ("An item is either yours to deal with or
 * finished with", issue 154).
 */
const FINISHED = '2026-08-31T09:00:00.000Z';

function filed(panelId: string, itemId: string, position: number): Filing {
  return { panelId, itemId, position };
}

describe('Panels', () => {
  describe('a panel draws exactly the items filed on it, in the order they were filed into', () => {
    it('draws them by position, not by the order the filings arrived in', () => {
      const items = [anItem('a'), anItem('b'), anItem('c')];
      const filings = [filed('falcon', 'c', 2), filed('falcon', 'a', 0), filed('falcon', 'b', 1)];

      expect(itemsOnPanel(items, filings, 'falcon').map((item) => item.id)).toEqual(['a', 'b', 'c']);
    });

    it('draws an item filed on two panels on both of them', () => {
      const items = [anItem('a')];
      const filings = [filed('falcon', 'a', 0), filed('anna', 'a', 0)];

      expect(itemsOnPanel(items, filings, 'falcon').map((i) => i.id)).toEqual(['a']);
      expect(itemsOnPanel(items, filings, 'anna').map((i) => i.id)).toEqual(['a']);
    });

    it('leaves an item that has been finished with off the panel it was filed on', () => {
      const filings = [filed('falcon', 'a', 0), filed('falcon', 'b', 1)];

      expect(
        itemsOnPanel([anItem('a', FINISHED), anItem('b')], filings, 'falcon').map((i) => i.id),
      ).toEqual(['b']);
    });

    it('closes the gap rather than drawing a hole when a filing names an item that has gone', () => {
      // An item dismissed in another tab leaves the snapshot while its filing
      // is still on the panel.
      const filings = [filed('falcon', 'a', 0), filed('falcon', 'gone', 1), filed('falcon', 'b', 2)];

      expect(itemsOnPanel([anItem('a'), anItem('b')], filings, 'falcon').map((i) => i.id)).toEqual([
        'a',
        'b',
      ]);
    });

    it('draws an empty panel as empty', () => {
      expect(itemsOnPanel([anItem('a')], [filed('anna', 'a', 0)], 'falcon')).toEqual([]);
    });

    it('draws an item reopened onto a place another holds in one order, whichever way the filings arrived', () => {
      // `r` was finished long ago and kept its old place while orders left it out.
      const items = [anItem('b'), anItem('r'), anItem('a')];
      const tied = [filed('falcon', 'b', 0), filed('falcon', 'r', 1), filed('falcon', 'a', 1)];

      expect(itemsOnPanel(items, tied, 'falcon').map((i) => i.id)).toEqual(['b', 'a', 'r']);
      expect(itemsOnPanel(items, [...tied].reverse(), 'falcon').map((i) => i.id)).toEqual(['b', 'a', 'r']);
    });
  });

  describe('the Inbox holds every item you still have to deal with that is filed nowhere', () => {
    it.each([
      { situation: 'filed on a panel', filings: [filed('falcon', 'a', 0)], inTheInbox: false },
      { situation: 'filed nowhere', filings: [], inTheInbox: true },
      {
        situation: 'filed only on a panel that is no longer in the snapshot',
        filings: [filed('anna', 'somebody else', 0)],
        inTheInbox: true,
      },
    ])('$situation', ({ filings, inTheInbox }) => {
      const inbox = itemsInTheInbox([anItem('a')], filings).map((item) => item.id);

      expect(inbox.includes('a')).toBe(inTheInbox);
    });

    it('leaves out an item that has been finished with', () => {
      expect(itemsInTheInbox([anItem('a', FINISHED), anItem('b')], []).map((i) => i.id)).toEqual([
        'b',
      ]);
    });

    it('keeps an item waiting for a reply, which is still to deal with', () => {
      expect(itemsInTheInbox([{ ...anItem('a'), waitingSince: '2026-09-01T09:00:00.000Z' }], []).map((i) => i.id)).toEqual(['a']);
    });
  });

  /**
   * "Brainstorming: a Panel is an Item nobody can open" (issue 1846): an Item
   * inside another Item has a parent as surely as one filed on a Panel does.
   * Which rows the snapshot carries - a deleted Panel's filings and a dismissed
   * parent's rows left out - is proved against a real store in
   * apps/api/tests/integration/http/item-children.test.ts.
   */
  describe('the Inbox holds exactly the open Items filed on no Panel and inside no open Item', () => {
    it.each([
      {
        situation: 'a child of an Item that is on no Panel',
        items: [anItem('a'), anItem('chapter')],
        children: [{ parentId: 'chapter', childId: 'a', position: 0 }],
        inTheInbox: false,
      },
      {
        situation: 'finished, with no parent',
        items: [anItem('a', FINISHED)],
        children: [],
        inTheInbox: false,
      },
      {
        situation: 'the parent of another, itself held by none',
        items: [anItem('a'), anItem('scene')],
        children: [{ parentId: 'a', childId: 'scene', position: 0 }],
        inTheInbox: true,
      },
      {
        situation: 'inside only a finished Item',
        items: [anItem('a'), anItem('chapter', FINISHED)],
        children: [{ parentId: 'chapter', childId: 'a', position: 0 }],
        inTheInbox: true,
      },
      {
        situation: 'inside a finished Item and an open one',
        items: [anItem('a'), anItem('chapter', FINISHED), anItem('book')],
        children: [
          { parentId: 'chapter', childId: 'a', position: 0 },
          { parentId: 'book', childId: 'a', position: 0 },
        ],
        inTheInbox: false,
      },
      {
        situation: 'inside only an Item finished more than a day ago, which the Workspace no longer reads',
        items: [anItem('a')],
        children: [{ parentId: 'chapter', childId: 'a', position: 0 }],
        inTheInbox: true,
      },
    ])('$situation', ({ items, children, inTheInbox }) => {
      const inbox = itemsInTheInbox(items, [], children).map((item) => item.id);
      const filed = itemsThatAreFiled(items, [], children).map((item) => item.id);

      expect(inbox.includes('a')).toBe(inTheInbox);
      // Its complement among the open ones: a finished Item is in neither.
      expect(filed.includes('a')).toBe(!inTheInbox && items[0]!.completedAt === null);
    });
  });

  /**
   * "Whiteboard Panels: placing an Item on one files nothing…" (issue 2281): a
   * live card on a whiteboard Panel the Workspace carries is a filing, read
   * from the cards the snapshot holds (`filingsThatFile`).
   */
  describe('a card on a whiteboard files its Item, so the Inbox holds only an Item with none', () => {
    const board = { id: 'plan', dashboardId: 'd-work', name: 'Plan', kind: 'whiteboard' } as Panel;
    const scenes = { id: 'scenes', dashboardId: 'd-work', name: 'Scenes', kind: 'items' } as Panel;
    const card = (panelId: string, itemId = 'a') => ({ panelId, itemId });

    it.each([
      { situation: 'a card on a whiteboard only', panels: [board], filings: [], cards: [card('plan')], inTheInbox: false },
      { situation: 'no card', panels: [board], filings: [], cards: [], inTheInbox: true },
      { situation: 'a card of another Item', panels: [board], filings: [], cards: [card('plan', 'b')], inTheInbox: true },
      { situation: 'a card on a whiteboard the Workspace no longer carries', panels: [scenes], filings: [], cards: [card('plan')], inTheInbox: true },
      { situation: 'a card and a filing on a Panel of items', panels: [board, scenes], filings: [filed('scenes', 'a', 0)], cards: [card('plan')], inTheInbox: false },
    ])('$situation', ({ panels, filings, cards, inTheInbox }) => {
      const read = itemsInTheInbox([anItem('a')], filingsThatFile(filings, panels, cards), []).map((item) => item.id);

      expect(read.includes('a')).toBe(inTheInbox);
    });

    it('does not file an Item inside only a finished Item through that parent, but through its card', () => {
      const items = [anItem('a'), anItem('chapter', FINISHED)];
      const children = [{ parentId: 'chapter', childId: 'a', position: 0 }];

      expect(itemsInTheInbox(items, filingsThatFile([], [board], []), children).map((i) => i.id)).toEqual(['a']);
      expect(itemsInTheInbox(items, filingsThatFile([], [board], [card('plan')]), children)).toEqual([]);
    });

    it.each([
      { situation: 'its only card', filings: [], cards: [{ id: 'k1', ...card('plan') }], taking: ['k1'], backInTheInbox: ['a'] },
      { situation: 'one of two cards', filings: [], cards: [{ id: 'k1', ...card('plan') }, { id: 'k2', ...card('plan2') }], taking: ['k1'], backInTheInbox: [] },
      { situation: 'its only card, filed on a Panel of items too', filings: [filed('scenes', 'a', 0)], cards: [{ id: 'k1', ...card('plan') }], taking: ['k1'], backInTheInbox: [] },
    ])('says an Item is left in the Inbox by taking off $situation: $backInTheInbox', ({ filings, cards, taking, backInTheInbox }) => {
      const panels = [board, { ...board, id: 'plan2' }, scenes];

      const left = itemsLeftInTheInboxByTakingOff({ items: [anItem('a')], filings, panels, whiteboards: { cards } as never }, taking);

      expect(left.map((item) => item.id)).toEqual(backInTheInbox);
    });
  });

  /**
   * The complement of `itemsInTheInbox`, built the same direct way rather than
   * by inverting that function's own result ("Flag a duplicate between two
   * cards on dashboards", issue 410) - so it is proved the same way, at the
   * same level, with the same cases turned around.
   */
  describe('everything still to deal with that is filed somewhere', () => {
    it.each([
      { situation: 'filed on a panel', filings: [filed('falcon', 'a', 0)], filed: true },
      { situation: 'filed nowhere', filings: [], filed: false },
      {
        situation: 'filed only on a panel that is no longer in the snapshot',
        filings: [filed('anna', 'somebody else', 0)],
        filed: false,
      },
    ])('$situation', ({ filings, filed: isFiled }) => {
      expect(itemsThatAreFiled([anItem('a')], filings).map((item) => item.id).includes('a')).toBe(
        isFiled,
      );
    });

    it('leaves out an item that has been finished with, even though it is still filed', () => {
      const filings = [filed('falcon', 'a', 0), filed('falcon', 'b', 1)];

      expect(
        itemsThatAreFiled([anItem('a', FINISHED), anItem('b')], filings).map((i) => i.id),
      ).toEqual(['b']);
    });

    it('keeps an item waiting for a reply on the panels it is filed on', () => {
      const waiting = { ...anItem('a'), waitingSince: '2026-09-01T09:00:00.000Z' };

      expect(itemsThatAreFiled([waiting], [filed('falcon', 'a', 0)]).map((i) => i.id)).toEqual(['a']);
    });
  });
});

/**
 * What *All items* says in its *Where it is* column ("Put each setting where a
 * person looks for it", issue 688): the Panels an item is filed on, or *Inbox*.
 * That the page draws it is apps/web/tests/unit/allItems.test.ts.
 */
const DASHBOARDS = [
  { id: 'd-day', name: 'Day to day' },
  { id: 'd-work', name: 'Work' },
] as Dashboard[];
const PANELS = [
  { id: 'p-admin', dashboardId: 'd-day', name: 'Admin & money', kind: 'items' },
  { id: 'p-calls', dashboardId: 'd-work', name: 'Calls', kind: 'items' },
] as Panel[];

describe('Inbox', () => {
  describe('All items names a whiteboard an Item has a card on among the places it is', () => {
    it('lists the Panel of items and the whiteboard, or only the whiteboard', () => {
      const whiteboard = { id: 'p-plan', dashboardId: 'd-work', name: 'Plan', kind: 'whiteboard' } as Panel;
      const panels = [...PANELS, whiteboard];
      const cardOn = filingsThatFile([], panels, [{ panelId: 'p-plan', itemId: 'x' }]);

      expect(whereItSits(anItem('x'), [...filingsThatFile([filed('p-calls', 'x', 0)], panels), ...cardOn], panels, DASHBOARDS)).toBe('Work ▸ Calls, Work ▸ Plan');
      expect(whereItSits(anItem('x'), cardOn, panels, DASHBOARDS)).toBe('Work ▸ Plan');
    });
  });

  describe('All items says where each item is: the panels it is filed on, or the Inbox', () => {
    it.each([
      {
        situation: 'filed on one panel',
        completedAt: null,
        filings: [filed('p-calls', 'x', 0)],
        where: 'Work ▸ Calls',
      },
      {
        situation: 'filed on two panels',
        completedAt: null,
        filings: [filed('p-admin', 'x', 0), filed('p-calls', 'x', 0)],
        where: 'Day to day ▸ Admin & money, Work ▸ Calls',
      },
      { situation: 'never filed', completedAt: null, filings: [], where: 'Inbox' },
      {
        situation: 'finished, and was filed',
        completedAt: '2026-09-11T09:00:00.000Z',
        filings: [filed('p-calls', 'x', 0)],
        where: 'Work ▸ Calls',
      },
      {
        situation: 'finished, and never filed',
        completedAt: '2026-09-11T09:00:00.000Z',
        filings: [],
        where: 'Inbox',
      },
    ])('$situation', ({ completedAt, filings, where }) => {
      expect(whereItIs(anItem('x', completedAt), filings, PANELS, DASHBOARDS)).toBe(where);
    });

    it('names the Item holding one filed nowhere, rather than the Inbox it is not in', () => {
      const chapter = { ...anItem('chapter', null), title: 'Chapter 3' };
      const children = [{ parentId: 'chapter', childId: 'x', position: 0 }];
      expect(whereItSits(anItem('x', null), [], PANELS, DASHBOARDS, children, [chapter])).toBe('Inside Chapter 3');
    });

    it.each([
      { situation: 'finished', chapter: [{ ...anItem('chapter', FINISHED), title: 'Chapter 3' }] },
      { situation: 'finished more than a day ago, and so not read', chapter: [] },
    ])('says the Inbox for one inside only an Item $situation', ({ chapter }) => {
      const children = [{ parentId: 'chapter', childId: 'x', position: 0 }];
      expect(whereItSits(anItem('x', null), [], PANELS, DASHBOARDS, children, chapter)).toBe('Inbox');
    });
  });
});
