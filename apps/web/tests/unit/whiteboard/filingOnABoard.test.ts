import { describe, expect, it, vi } from 'vitest';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../../src/api/queries';
import { CommandRefused } from '../../../src/api/client';
import type { Undoable } from '../../../src/undo';
import { fileCardOnAPanel, fileOnABoard, filingOntoABoard, growthOf, isFiledElsewhere, whatARowLeaves } from '../../../src/whiteboard/filingOnABoard';

/**
 * F1 for filing onto a whiteboard ("Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or
 * Add", issue 2282): what a drop sends and what its Undo sends back. What the store writes is the API's
 * (apps/api/tests/integration/http/whiteboard.test.ts); which question a drop asks and the label at the pointer are
 * `dragKeys.test.ts`'s; the drag in a real browser is the walk's (tests/e2e/whiteboard.test.ts).
 */

const WORKSPACE = 'ws-work';
const BOARD = '11111111-1111-7111-8111-0000000000e1';
const COMPANIES = '11111111-1111-7111-8111-0000000000d1';
const IDEAS = '11111111-1111-7111-8111-0000000000d2';
const ACME = '11111111-1111-7111-8111-000000000001';
const LOOSE = '11111111-1111-7111-8111-000000000002';
const CARD = { cardId: '11111111-1111-7111-8111-0000000000c1', boxId: null, x: 120, y: 80 };

const item = (id: string, over: Partial<Item> = {}) => ({ id, title: id === ACME ? 'Acme' : 'Loose', workspaceDecided: true, ...over }) as Item;
const held = (over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot =>
  ({
    workspace: { id: WORKSPACE },
    items: [item(ACME), item(LOOSE)],
    filings: [
      { panelId: COMPANIES, itemId: ACME, position: 0 },
      { panelId: IDEAS, itemId: ACME, position: 0 },
    ],
    panels: [
      { id: BOARD, dashboardId: 'd', name: 'Plan', kind: 'whiteboard' },
      { id: COMPANIES, dashboardId: 'd', name: 'Companies', kind: 'items' },
      { id: IDEAS, dashboardId: 'e', name: 'Ideas', kind: 'items' },
    ],
    children: [],
    whiteboards: { boxes: [], links: [], lines: [], lineKinds: [], layouts: [], cards: [] },
    ...over,
  }) as unknown as WorkspaceSnapshot;

const BASE = { workspaceId: WORKSPACE, itemId: ACME, boardId: BOARD };

describe('Whiteboard', () => {
  describe('a drop on a board sends the filing every Panel takes, with the card it writes', () => {
    it.each([
      { situation: 'a move from one Panel', answer: 'move' as const, leaving: { panelIds: [COMPANIES], parentIds: [] }, name: 'move_item_to_panel', from: [COMPANIES], parents: undefined },
      { situation: 'a move out of a parent', answer: 'move' as const, leaving: { panelIds: [COMPANIES], parentIds: ['p'] }, name: 'move_item_to_panel', from: [COMPANIES], parents: ['p'] },
      { situation: 'a move that names no Panel, which leaves every one', answer: 'move' as const, leaving: { panelIds: [], parentIds: [] }, name: 'move_item_to_panel', from: undefined, parents: undefined },
      { situation: 'an Item from the Inbox', answer: 'file' as const, leaving: { panelIds: [], parentIds: [] }, name: 'move_item_to_panel', from: undefined, parents: undefined },
      { situation: 'an add, which leaves every place whatever it was lifted from', answer: 'add' as const, leaving: { panelIds: [COMPANIES], parentIds: ['p'] }, name: 'add_item_to_panel', from: undefined, parents: undefined },
    ])('sends $situation', ({ answer, leaving, name, from, parents }) => {
      const sent = filingOntoABoard(BASE, answer, CARD, leaving);

      expect(sent.name).toBe(name);
      const payload = sent.payload as Record<string, unknown>;
      expect(payload).toMatchObject({ itemId: ACME, panelId: BOARD, order: [ACME], card: CARD, how: 'chosen' });
      expect(payload.fromPanelIds).toEqual(from);
      expect(payload.fromParentIds).toEqual(parents);
    });
  });

  describe('a drop asks only for an Item that is somewhere a drop would leave', () => {
    it.each([
      { situation: 'on a Panel of items', data: held(), arrives: true },
      { situation: 'only inside a parent', data: held({ filings: [], children: [{ parentId: LOOSE, childId: ACME, position: 0 }] as never }), arrives: true },
      { situation: 'only on another board', data: held({ filings: [], whiteboards: { boxes: [], links: [], lines: [], lineKinds: [], layouts: [], cards: [{ id: 'k', panelId: 'other', itemId: ACME, boxId: null, x: 0, y: 0 }] } as never, panels: [...held().panels, { id: 'other', dashboardId: 'd', name: 'Ideas', kind: 'whiteboard' }] as never }), arrives: true },
      { situation: 'nowhere, so in the Inbox', data: held({ filings: [] }), arrives: false },
    ])('reads an Item $situation as arriving: $arrives', ({ data, arrives }) => {
      expect(isFiledElsewhere(data, ACME, BOARD)).toBe(arrives);
    });
  });

  describe('what a row leaves is the Panel and parent it was lifted from, or the Panels of the Dashboard a selection was picked on', () => {
    it.each([
      { situation: 'a lone row lifted from Companies', from: { selectionDashboardId: null, panelId: COMPANIES, parentId: null }, leaves: { panelIds: [COMPANIES], parentIds: [] } },
      { situation: 'a lone child lifted from its parent', from: { selectionDashboardId: null, panelId: null, parentId: 'p' }, leaves: { panelIds: [], parentIds: ['p'] } },
      { situation: 'a selection picked on this Dashboard, which holds it on Companies only', from: { selectionDashboardId: 'd', panelId: null, parentId: null }, leaves: { panelIds: [COMPANIES], parentIds: [] } },
      { situation: 'a selection picked on a Dashboard that holds it on no Panel', from: { selectionDashboardId: 'z', panelId: null, parentId: null }, leaves: { panelIds: [], parentIds: [], keeps: true } },
    ])('reads $situation', ({ from, leaves }) => {
      expect(whatARowLeaves(held(), ACME, BOARD, from)).toEqual(leaves);
    });
  });

  describe('the one Undo a drop on a board offers puts back what it left', () => {
    /** The commands sent and the offer on the bar, with a snapshot that answers each read. */
    const dropping = (answer: 'move' | 'add' | 'file', over: { decided?: boolean; data?: WorkspaceSnapshot } = {}) => {
      const sent: CommandArgs[] = [];
      let offered: Undoable | undefined;
      const data = over.data ?? held();
      const deps = {
        workspaceId: WORKSPACE,
        send: vi.fn((change: CommandArgs) => {
          sent.push(change);
          return Promise.resolve({ ok: true });
        }),
        latest: () => Promise.resolve(data),
        offerToUndo: (change: Undoable) => {
          offered = change;
        },
        data,
      };
      fileOnABoard(deps, BOARD, 'Plan', answer, [{ item: item(ACME, over.decided === false ? { workspaceDecided: false } : {}), card: CARD, leaving: { panelIds: [COMPANIES], parentIds: [] } }]);
      return { sent, offered: () => offered! };
    };

    it('takes the card off alone when the Item was added, leaving its places', async () => {
      const { sent, offered } = dropping('add');
      sent.length = 0;

      await offered().undo!();

      expect(sent.map((change) => [change.name, (change.payload as { panelId?: string }).panelId])).toEqual([['remove_item_from_panel', BOARD]]);
    });

    it('puts a moved Item back on every Panel it was on in their orders, then takes the card off', async () => {
      const { sent, offered } = dropping('move');
      sent.length = 0;

      await offered().undo!();

      expect(sent.map((change) => [change.name, (change.payload as { panelId?: string }).panelId])).toEqual([
        ['move_item_to_panel', COMPANIES],
        ['add_item_to_panel', IDEAS],
        ['remove_item_from_panel', BOARD],
      ]);
    });

    it('says what moved and where on the bar', () => {
      expect(dropping('move').offered().what).toBe('“Acme” moved to Plan');
      expect(dropping('add').offered().what).toBe('“Acme” added to Plan');
    });

    it('offers no way back for an Item that belonged to no Workspace, since filing it settles that for good', () => {
      expect(dropping('move', { decided: false }).offered().undo).toBeUndefined();
    });
  });

  describe('a row let go over a box too small for its card grows the box first, and Undo puts the frame back', () => {
    it('sends resize_box ahead of the filing, and Undo takes the card off then resizes the box back', async () => {
      const sent: CommandArgs[] = [];
      let offered: Undoable | undefined;
      const data = held();
      const grew = { boxId: 'box', was: { x: 10, y: 20, w: 160, h: 100 }, now: { x: 10, y: 20, w: 236, h: 100 } };
      fileOnABoard(
        {
          workspaceId: WORKSPACE,
          send: (change: CommandArgs) => {
            sent.push(change);
            return Promise.resolve({ ok: true });
          },
          latest: () => Promise.resolve(data),
          offerToUndo: (change: Undoable) => {
            offered = change;
          },
          data,
        },
        BOARD,
        'Plan',
        'add',
        [{ item: item(ACME), card: { ...CARD, boxId: 'box' }, leaving: { panelIds: [], parentIds: [] }, grew }],
      );

      expect(sent.map((change) => change.name)).toEqual(['resize_box', 'add_item_to_panel']);
      expect(sent[0]!.payload).toMatchObject({ boxId: 'box', x: 10, y: 20, w: 236, h: 100 });
      sent.length = 0;
      await offered!.undo!();
      expect(sent.map((change) => change.name)).toEqual(['remove_item_from_panel', 'resize_box']);
      expect(sent[1]!.payload).toMatchObject({ boxId: 'box', w: 160, h: 100 });
    });

    it('counts a box grown by two rows once, from the frame the first found to the one the last left', () => {
      const a = { boxId: 'box', was: { x: 0, y: 0, w: 100, h: 100 }, now: { x: 0, y: 0, w: 200, h: 100 } };
      const b = { boxId: 'box', was: { x: 0, y: 0, w: 200, h: 100 }, now: { x: 0, y: 0, w: 200, h: 180 } };
      expect(growthOf([{ item: item(ACME), card: CARD, leaving: { panelIds: [], parentIds: [] }, grew: a }, { item: item(LOOSE), card: CARD, leaving: { panelIds: [], parentIds: [] }, grew: b }])).toEqual([
        { boxId: 'box', was: a.was, now: b.now },
      ]);
    });
  });

  describe('a refused drop says why in the undo bar, with no way back offered', () => {
    it('says the server\'s reason for a card let go on a Panel', async () => {
      let offered: Undoable | undefined;
      const refusal = new CommandRefused(409, 'That Item is already on a Panel with other stages.');
      fileCardOnAPanel(
        { workspaceId: WORKSPACE, send: () => Promise.reject(refusal), latest: () => Promise.resolve(held()), offerToUndo: (change) => (offered = change) },
        { panelId: COMPANIES, name: 'Companies', order: [ACME] },
        'move',
        { item: item(ACME), cardId: CARD.cardId, boardId: BOARD },
      );

      expect(await offered!.saidAfter).toEqual({ what: '“Acme” was not moved to Companies: That Item is already on a Panel with other stages.', nothingLanded: true });
      expect(offered!.unlessRefused).toBeUndefined();
    });

    it('says it for a row dropped on the board', async () => {
      let offered: Undoable | undefined;
      fileOnABoard(
        { workspaceId: WORKSPACE, send: () => Promise.reject(new CommandRefused(409, 'Only one stage list.')), latest: () => Promise.resolve(held()), offerToUndo: (change) => (offered = change), data: held() },
        BOARD,
        'Plan',
        'add',
        [{ item: item(ACME), card: CARD, leaving: { panelIds: [], parentIds: [] } }],
      );

      expect(await offered!.saidAfter).toEqual({ what: '“Acme” was not added to Plan: Only one stage list.', nothingLanded: true });
    });
  });

  describe('a move of a card leaves the Panels of another stage list too, and Undo puts them back', () => {
    it('names them in fromPanelIds', async () => {
      const sent: CommandArgs[] = [];
      let offered: Undoable | undefined;
      const stagesA = { ...held().panels[1]!, stageListId: 'a' };
      const stagesB = { id: 'q', dashboardId: 'd', name: 'Q', kind: 'items', stageListId: 'b' };
      const data = held({ panels: [...held().panels.filter((one) => one.id !== COMPANIES), stagesA, stagesB] as never, filings: [{ panelId: COMPANIES, itemId: ACME, position: 0 }] as never });
      fileCardOnAPanel(
        { workspaceId: WORKSPACE, send: (change) => (sent.push(change), Promise.resolve({ ok: true })), latest: () => Promise.resolve(data), offerToUndo: (change) => (offered = change), data },
        { panelId: 'q', name: 'Q', order: [ACME] },
        'move',
        { item: item(ACME), cardId: CARD.cardId, boardId: BOARD },
      );

      expect((sent[0]!.payload as { fromPanelIds: string[] }).fromPanelIds).toEqual([BOARD, COMPANIES]);
      expect(offered!.undo).toBeDefined();
    });
  });

  describe('a drop of several Items undoes only the ones that landed', () => {
    it('skips the refused one, and words an all-keeping move as an add', async () => {
      const sent: CommandArgs[] = [];
      let offered: Undoable | undefined;
      const data = held();
      fileOnABoard(
        {
          workspaceId: WORKSPACE,
          send: (change) => {
            sent.push(change);
            return (change.payload as { itemId: string }).itemId === LOOSE ? Promise.reject(new CommandRefused(409, 'No.')) : Promise.resolve({ ok: true });
          },
          latest: () => Promise.resolve(data),
          offerToUndo: (change) => (offered = change),
          data,
        },
        BOARD,
        'Plan',
        'move',
        [
          { item: item(ACME), card: CARD, leaving: { panelIds: [], parentIds: [], keeps: true } },
          { item: item(LOOSE), card: { ...CARD, cardId: 'k2' }, leaving: { panelIds: [], parentIds: [], keeps: true } },
        ],
      );
      expect(offered!.what).toBe('2 items added to Plan');
      sent.length = 0;

      await offered!.undo!();

      expect(sent.map((change) => [change.name, (change.payload as { itemId: string }).itemId])).toEqual([['remove_item_from_panel', ACME]]);
    });
  });

  describe('a move of a selection that holds nothing on this Dashboard keeps what it is on', () => {
    it('sends an add', () => {
      const sent = filingOntoABoard(BASE, 'move', CARD, { panelIds: [], parentIds: [], keeps: true });

      expect(sent.name).toBe('add_item_to_panel');
    });
  });

  describe('a card let go on another Panel files its Item there, and Undo puts the card back before the Item is taken off', () => {
    const letGo = (answer: 'move' | 'add') => {
      const sent: CommandArgs[] = [];
      let offered: Undoable | undefined;
      const deps = {
        workspaceId: WORKSPACE,
        send: (change: CommandArgs) => {
          sent.push(change);
          return Promise.resolve({ ok: true });
        },
        latest: () => Promise.resolve(held()),
        offerToUndo: (change: Undoable) => {
          offered = change;
        },
      };
      fileCardOnAPanel(deps, { panelId: COMPANIES, name: 'Companies', order: [LOOSE, ACME] }, answer, { item: item(ACME), cardId: CARD.cardId, boardId: BOARD });
      return { sent, offered: () => offered! };
    };

    it('moves it naming the board it leaves, which takes the card off', async () => {
      const { sent, offered } = letGo('move');

      expect(sent).toHaveLength(1);
      expect(sent[0]!.name).toBe('move_item_to_panel');
      expect(sent[0]!.payload).toMatchObject({ itemId: ACME, panelId: COMPANIES, order: [LOOSE, ACME], fromPanelIds: [BOARD] });
      sent.length = 0;

      await offered().undo!();

      expect(sent.map((change) => change.name)).toEqual(['put_cards_back', 'remove_item_from_panel']);
      expect(offered().what).toBe('“Acme” moved to Companies');
    });

    it('adds it leaving the card, and Undo only takes it off the Panel', async () => {
      const { sent, offered } = letGo('add');

      expect(sent.map((change) => change.name)).toEqual(['add_item_to_panel']);
      expect((sent[0]!.payload as { fromPanelIds?: string[] }).fromPanelIds).toBeUndefined();
      sent.length = 0;

      await offered().undo!();

      expect(sent.map((change) => change.name)).toEqual(['remove_item_from_panel']);
    });
  });
});
