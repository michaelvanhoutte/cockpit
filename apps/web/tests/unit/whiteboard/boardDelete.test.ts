import { describe, expect, it, vi } from 'vitest';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardBox, BoardCard, BoardLine, ItemLink } from '@cockpit/shared/board';
import { DELETE_AT_MOST, deleteKeyActs, howManyNamed, removalOfSelection, sendRemoval, tooManySaid, whatRemovalTakes, whatWentSaid } from '../../../src/whiteboard/boardDelete';
import { boardDrawnAhead, rememberWhatWasRemoved } from '../../../src/whiteboard/boardDrawn';

/**
 * F1 for Delete on a whiteboard's selection ("Whiteboard: Delete does nothing on
 * several selected cards, boxes and lines…", issue 2058): the key's guard, the
 * change it builds from what the board has selected, what the screen shows at
 * once of the removal and of its Undo, and the line the bar says. What the
 * store removes and brings back is the API's
 * (apps/api/tests/integration/http/whiteboard-delete.test.ts); the key in a
 * real browser is the walk's (tests/e2e/whiteboard.test.ts).
 */

const box = (id: string, parentBoxId: string | null = null, panelId = 'board'): BoardBox => ({ id, panelId, parentBoxId, label: id, colour: null, x: 0, y: 0, w: 400, h: 300, collapsed: false });
const card = (id: string, itemId: string, boxId: string | null = null, panelId = 'board'): BoardCard => ({ id, panelId, itemId, boxId, x: 0, y: 0 });
const link = (id: string, fromItemId: string, toItemId: string): ItemLink => ({ id, fromItemId, toItemId, kindId: 'leads_to', label: null });
const line = (id: string, panelId = 'board'): BoardLine => ({ id, panelId, x1: 0, y1: 0, x2: 10, y2: 10, label: '' });

const press = (over: Partial<Parameters<typeof deleteKeyActs>[0]> = {}) => ({
  key: 'Delete',
  modified: false,
  repeat: false,
  defaultPrevented: false,
  typing: false,
  windowOpen: false,
  focusOnBoard: true,
  readOnly: false,
  named: 3,
  ...over,
});

describe('Whiteboard', () => {
  describe('Delete or Backspace acts only on the focused board’s selection, and only when nothing else takes the key', () => {
    it.each(['Delete', 'Backspace'])('removes on %s', (key) => {
      expect(deleteKeyActs(press({ key }))).toBe(true);
    });

    it.each([
      { situation: 'a name or title is being typed', over: { typing: true } },
      { situation: 'nothing is selected', over: { named: 0 } },
      { situation: 'the board can’t be edited', over: { readOnly: true } },
      { situation: 'the keyboard is not on this board', over: { focusOnBoard: false } },
      { situation: 'a window or menu is open', over: { windowOpen: true } },
      { situation: 'a modifier is held', over: { modified: true } },
      { situation: 'the key is held down', over: { repeat: true } },
      { situation: 'something else handled the key', over: { defaultPrevented: true } },
      { situation: 'another key is pressed', over: { key: 'x' } },
    ])('does nothing where $situation', ({ over }) => {
      expect(deleteKeyActs(press(over))).toBe(false);
    });
  });

  describe('the change is built from what this board has selected', () => {
    const board = { cards: [card('c1', 'a'), card('c2', 'b')], boxes: [box('b1')], lines: [line('n1')] };

    it('names the selected cards, boxes, arrows and free lines this board draws', () => {
      const removal = removalOfSelection(board, { nodeIds: ['c1', 'b1'], linkIds: new Set(['l1']), lineIds: new Set(['n1']) }, new Set(['l1']));
      expect(removal).toEqual({ cardIds: ['c1'], boxIds: ['b1'], linkIds: ['l1'], lineIds: ['n1'] });
      expect(howManyNamed(removal)).toBe(4);
    });

    it('leaves out whatever this board does not draw: a row picked on another Panel, a card of another board, a line already gone', () => {
      const removal = removalOfSelection(board, { nodeIds: ['row-picked-elsewhere', 'card-of-another-board'], linkIds: new Set(['l9']), lineIds: new Set(['gone']) }, new Set(['l1']));
      expect(removal).toEqual({ cardIds: [], boxIds: [], linkIds: [], lineIds: [] });
    });
  });

  describe('a selection of more than 500 things is refused before anything is sent', () => {
    it('says to select fewer, naming how many are selected and how many go at once', () => {
      expect(DELETE_AT_MOST).toBe(500);
      expect(tooManySaid(501)).toBe('501 things are selected. Select 500 or fewer to delete them at once.');
    });

    it('counts every kind together', () => {
      expect(howManyNamed({ cardIds: Array(300).fill('c'), boxIds: Array(100).fill('b'), linkIds: Array(100).fill('l'), lineIds: Array(1).fill('n') })).toBe(501);
    });
  });

  describe('the bar names what went, leaving out a kind with none', () => {
    const taken = (over: Partial<ReturnType<typeof whatRemovalTakes>>) => ({ cards: [], boxes: [], links: [], lines: [], ...over });

    it.each([
      { situation: 'one of each', rows: taken({ boxes: [box('b')], cards: [card('c', 'a')], lines: [line('n')] }), said: '1 box deleted, 1 card taken off, 1 line removed' },
      {
        situation: 'a box, six cards, an arrow and a line',
        rows: taken({ boxes: [box('b')], cards: ['1', '2', '3', '4', '5', '6'].map((id) => card(id, id)), links: [link('l', 'a', 'b')], lines: [line('n')] }),
        said: '1 box deleted, 6 cards taken off, 2 lines removed',
      },
      { situation: 'cards alone', rows: taken({ cards: [card('c1', 'a'), card('c2', 'b')] }), said: '2 cards taken off' },
      { situation: 'boxes alone', rows: taken({ boxes: [box('b1'), box('b2')] }), said: '2 boxes deleted' },
    ])('for $situation', ({ rows, said }) => {
      expect(whatWentSaid(rows)).toBe(said);
    });

    it.each([
      { situation: 'the one Item left with no place, by its title', back: ['Acme'], said: '2 cards taken off, “Acme” back in the Inbox' },
      { situation: 'several Items left with no place, by their number', back: ['Acme', 'Beta'], said: '2 cards taken off, 2 items back in the Inbox' },
      { situation: 'no Item left with no place', back: [], said: '2 cards taken off' },
    ])('says, for two cards taken off, $situation', ({ back, said }) => {
      expect(whatWentSaid(taken({ cards: [card('c1', 'a'), card('c2', 'b')] }), back)).toBe(said);
    });

    it('sends the removal with the Items it leaves in the Inbox in the line the bar says', () => {
      const offerToUndo = vi.fn();
      const send = vi.fn().mockResolvedValue({});
      sendRemoval(
        { send, offerToUndo, setLine: vi.fn(), why: String, remember: vi.fn(), envelope: () => ({ commandId: 'c', issuedAt: 'now', workspaceId: 'ws' }) },
        { cards: [card('c1', 'a'), card('c2', 'b')], boxes: [], links: [], lines: [] },
        'board',
        { cardIds: ['c1', 'c2'], boxIds: [], linkIds: [], lineIds: [] },
        ['Beta'],
      );
      expect(offerToUndo).toHaveBeenCalledWith(expect.objectContaining({ what: '2 cards taken off, “Beta” back in the Inbox' }));
    });

    it('counts the cards and boxes inside a box deleted with it', () => {
      const rows = whatRemovalTakes(
        { cards: [card('c1', 'a', 'outer'), card('c2', 'b', 'inner'), card('c3', 'c')], boxes: [box('outer'), box('inner', 'outer')], links: [], lines: [] },
        'board',
        { cardIds: [], boxIds: ['outer'], linkIds: [], lineIds: [] },
      );
      expect(whatWentSaid(rows)).toBe('2 boxes deleted, 2 cards taken off');
    });
  });

  describe('the screen shows the removal and its Undo before the server answers', () => {
    const rows = {
      boxes: [box('outer'), box('inner', 'outer'), box('other-board-box', null, 'elsewhere')],
      cards: [card('c1', 'a'), card('c2', 'b', 'inner'), card('c3', 'c'), card('on-elsewhere', 'a', null, 'elsewhere')],
      links: [link('l1', 'a', 'b')],
      lines: [line('n1'), line('n2', 'elsewhere')],
    };
    const snapshot = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws', tenantId: 't' },
        items: ['a', 'b', 'c'].map((id) => ({ id, title: id, completedAt: null }) as Item),
        filings: [],
        children: [],
        panels: [],
        whiteboards: { layouts: [], lineKinds: [], ...structuredClone(rows) },
      }) as unknown as WorkspaceSnapshot;
    const envelope = { commandId: 'cmd', issuedAt: '2026-11-22T10:00:00.000Z', workspaceId: 'ws' };
    const removal = { cardIds: ['c1'], boxIds: ['outer'], linkIds: ['l1'], lineIds: ['n1'] };

    it('draws a removed selection gone at once, with what a box holds, and touches no other board', () => {
      const drawn = boardDrawnAhead(snapshot(), { name: 'remove_from_board', payload: { ...envelope, panelId: 'board', ...removal } }).whiteboards!;
      expect(drawn.cards.map((one) => one.id)).toEqual(['c3', 'on-elsewhere']);
      expect(drawn.boxes.map((one) => one.id)).toEqual(['other-board-box']);
      expect(drawn.links).toEqual([]);
      expect(drawn.lines.map((one) => one.id)).toEqual(['n2']);
    });

    it('draws the Undo back at once from what the tab removed, once the read has dropped it from the held copy', () => {
      const taken = whatRemovalTakes(rows, 'board', removal);
      const gone = boardDrawnAhead(snapshot(), { name: 'remove_from_board', payload: { ...envelope, panelId: 'board', ...removal } });
      rememberWhatWasRemoved('restore-1', taken);
      const back = boardDrawnAhead(gone, { name: 'restore_to_board', payload: { ...envelope, commandId: 'restore-1', panelId: 'board', ...removal, removedAt: envelope.issuedAt } }).whiteboards!;
      expect(back.cards.map((one) => one.id).sort()).toEqual(['c1', 'c2', 'c3', 'on-elsewhere']);
      expect(back.boxes.map((one) => one.id).sort()).toEqual(['inner', 'other-board-box', 'outer']);
      expect(back.cards.find((one) => one.id === 'c2')!.boxId).toBe('inner');
      expect(back.boxes.find((one) => one.id === 'inner')!.parentBoxId).toBe('outer');
      expect(back.links.map((one) => one.id)).toEqual(['l1']);
      expect(back.lines.map((one) => one.id).sort()).toEqual(['n1', 'n2']);
    });

    it('draws no card back for an Item that has another card on that board by then, nor an arrow to an Item that is gone', () => {
      const taken = whatRemovalTakes(rows, 'board', removal);
      const held = snapshot();
      const withoutB: WorkspaceSnapshot = { ...held, items: held.items.filter((item) => item.id !== 'b') };
      const again = boardDrawnAhead(withoutB, { name: 'remove_from_board', payload: { ...envelope, panelId: 'board', ...removal } });
      const placedAgain: WorkspaceSnapshot = { ...again, whiteboards: { ...again.whiteboards!, cards: [...again.whiteboards!.cards, card('c1-again', 'a')] } };
      rememberWhatWasRemoved('restore-2', taken);
      const back = boardDrawnAhead(placedAgain, { name: 'restore_to_board', payload: { ...envelope, commandId: 'restore-2', panelId: 'board', ...removal, removedAt: envelope.issuedAt } }).whiteboards!;
      expect(back.cards.map((one) => one.id)).not.toContain('c1');
      expect(back.cards.map((one) => one.id)).toContain('c1-again');
      expect(back.links).toEqual([]);
    });

    it('draws nothing for an Undo whose rows this tab did not remove', () => {
      const held = snapshot();
      expect(boardDrawnAhead(held, { name: 'restore_to_board', payload: { ...envelope, commandId: 'never-remembered', panelId: 'board', ...removal, removedAt: envelope.issuedAt } })).toBe(held);
    });
  });
  describe('a removal the server refuses is told on the board’s own line, and its Undo names the stamp the removal carried', () => {
    const rows = { boxes: [], cards: [card('c1', 'a')], links: [], lines: [] };
    const removal = { cardIds: ['c1'], boxIds: [], linkIds: [], lineIds: [] };
    const deps = (send: (change: never) => Promise<unknown>) => {
      let n = 0;
      return {
        send,
        offerToUndo: vi.fn(),
        setLine: vi.fn(),
        why: (failure: unknown) => (failure as Error).message,
        remember: vi.fn(),
        envelope: () => ({ commandId: `cmd-${++n}`, issuedAt: `2026-11-22T10:00:0${n}.000Z`, workspaceId: 'ws' }),
      };
    };

    it('says Nothing was deleted and why, and leaves the bar to whatever was offered after', async () => {
      const d = deps(() => Promise.reject(new Error('Plan was deleted.')));
      sendRemoval(d, rows, 'board', removal);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(d.setLine).toHaveBeenCalledWith('Nothing was deleted. Plan was deleted.');
      // The bar was offered the removal once, to be taken away if it is refused, and never offered the refusal.
      expect(d.offerToUndo).toHaveBeenCalledTimes(1);
    });

    it('sends its Undo with the removal’s own issuedAt as removedAt', async () => {
      const sent: { name: string; payload: Record<string, unknown> }[] = [];
      const d = deps(((change: { name: string; payload: Record<string, unknown> }) => {
        sent.push(change);
        return Promise.resolve({ ok: true });
      }) as never);
      sendRemoval(d, rows, 'board', removal);
      await d.offerToUndo.mock.calls[0]![0].undo();
      expect(sent.map((one) => one.name)).toEqual(['remove_from_board', 'restore_to_board']);
      expect(sent[1]!.payload.removedAt).toBe(sent[0]!.payload.issuedAt);
      expect(d.remember).toHaveBeenCalledWith(sent[1]!.payload.commandId, expect.objectContaining({ cards: [card('c1', 'a')] }));
    });
  });
});
