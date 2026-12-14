import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { sendCommand } from '../../src/api/client';
import { snapshotQuery, useSendCommand, type CommandArgs } from '../../src/api/queries';
import { putCardsBackAfter, putCardsBackBefore } from '../../src/cardsPutBack';

/**
 * F1: *Move to… Inbox* takes every card of the Item off, unasked, since a card
 * files its Item ("Whiteboard Panels: placing an Item on one files nothing…",
 * issue 2281). What the store takes off is the API's
 * (apps/api/tests/integration/http/whiteboard.test.ts); what is the screen's own is
 * that the move is sent once, with no question, and that its answer names the cards
 * the held copy had, so its Undo puts them back behind its own inverse. The server
 * is replaced at the edge (`sendCommand`); the tab's queue is the real one.
 */
vi.mock('../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/api/client')>()),
  sendCommand: vi.fn(),
}));
const sends = vi.mocked(sendCommand);

const held = {
  workspace: { id: 'ws' },
  items: [],
  filings: [],
  panels: [],
  whiteboards: {
    cards: [
      { id: 'card-a1', panelId: 'plan', itemId: 'a', boxId: null, x: 0, y: 0 },
      { id: 'card-a2', panelId: 'ideas', itemId: 'a', boxId: null, x: 0, y: 0 },
      { id: 'card-b', panelId: 'plan', itemId: 'b', boxId: null, x: 0, y: 0 },
      { id: 'card-d1', panelId: 'plan', itemId: 'd', boxId: null, x: 0, y: 0 },
      { id: 'card-d2', panelId: 'ideas', itemId: 'd', boxId: null, x: 0, y: 0 },
      { id: 'card-e', panelId: 'plan', itemId: 'e', boxId: null, x: 0, y: 0 },
      { id: 'card-f1', panelId: 'plan', itemId: 'f', boxId: null, x: 0, y: 0 },
      { id: 'card-f2', panelId: 'scenes', itemId: 'f', boxId: null, x: 0, y: 0 },
    ],
  },
} as unknown as WorkspaceSnapshot;

function aSender() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(snapshotQuery('ws').queryKey, held);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useSendCommand(), { wrapper }).result;
}

const toTheInbox = (itemId: string): CommandArgs => ({
  name: 'move_item_to_panel',
  payload: { commandId: crypto.randomUUID(), issuedAt: '2026-11-20T10:00:00.000Z', workspaceId: 'ws', itemId, panelId: null, order: [] },
});

const ontoAPanel = (itemId: string, fromPanelIds?: string[]): CommandArgs => ({
  name: 'move_item_to_panel',
  payload: { commandId: crypto.randomUUID(), issuedAt: '2026-11-20T10:00:00.000Z', workspaceId: 'ws', itemId, panelId: 'scenes', order: [itemId], ...(fromPanelIds ? { fromPanelIds } : {}) },
});

afterEach(() => sends.mockReset());

describe('Whiteboard', () => {
  describe('an Item sent to the Inbox leaves its whiteboards unasked, and Undo puts its cards back', () => {
    it('sends the move once, with no question, and names the cards the Item had on its answer', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();

      const answer = await act(() => send.current(toTheInbox('a')));

      expect(sends).toHaveBeenCalledTimes(1);
      expect(answer).toMatchObject({ cardsTakenOff: ['card-a1', 'card-a2'] });
    });

    it('names no card for an Item with none', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();

      expect(await act(() => send.current(toTheInbox('c')))).not.toHaveProperty('cardsTakenOff');
    });

    it('puts the cards back behind its own Undo', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();
      // Another Item than the first case moved: the queue keeps a change drawn until a read lands, and a move already drawn leaves no card to name.
      const answer = send.current(toTheInbox('b'));
      await act(() => answer);
      const inverse = () => send.current({ name: 'add_item_to_panel', payload: { commandId: crypto.randomUUID(), issuedAt: '2026-11-20T10:00:01.000Z', workspaceId: 'ws', itemId: 'b', panelId: 'scenes', order: ['b'] } });

      await act(() => putCardsBackAfter(send.current as never, 'ws', [answer], inverse)());

      await waitFor(() => expect(sends.mock.calls.slice(-2).map(([name, payload]) => [name, (payload as { cardIds?: string[] }).cardIds])).toEqual([
        ['add_item_to_panel', undefined],
        ['put_cards_back', ['card-b']],
      ]));
    });
  });
  // "Whiteboard card menu: Move to…, Also show on… and Add a child item…" (issue 2324): a card's Move to… names its whiteboard as
  // the Panel it leaves, which takes that card off, and Undo puts that same card back.
  describe('an Item moved off a whiteboard onto a Panel leaves that board only, and Undo puts its card back first', () => {
    it.each([
      { situation: 'naming the board it leaves', from: ['plan'], cards: ['card-d1'] },
      { situation: 'naming both boards it leaves', from: ['plan', 'ideas'], cards: ['card-d1', 'card-d2'] },
    ])('names the card of the board on its answer, $situation', async ({ from, cards }) => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();

      const answer = await act(() => send.current(ontoAPanel('d', from)));

      expect(answer).toMatchObject({ cardsTakenOff: cards });
    });

    it('never names the card of the board it lands on, which the move does not take off', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();

      const answer = await act(() => send.current(ontoAPanel('f', ['plan', 'scenes'])));

      expect(answer).toMatchObject({ cardsTakenOff: ['card-f1'] });
    });

    it('names no card for a move that leaves no whiteboard', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();

      expect(await act(() => send.current(ontoAPanel('e')))).not.toHaveProperty('cardsTakenOff');
      expect(await act(() => send.current(ontoAPanel('e', ['other'])))).not.toHaveProperty('cardsTakenOff');
    });

    it('still runs its own Undo when the cards cannot be put back, and then says so', async () => {
      const failed = new Error('refused');
      const send = vi.fn().mockRejectedValue(failed);
      const inverse = vi.fn(() => Promise.resolve('undone'));

      await expect(putCardsBackBefore(send, 'ws', [Promise.resolve({ cardsTakenOff: ['card-x'] })], inverse)()).rejects.toBe(failed);

      expect(inverse).toHaveBeenCalledTimes(1);
    });

    it('puts the cards back before its own Undo', async () => {
      sends.mockResolvedValue({ ok: true, applied: true });
      const send = aSender();
      const answer = send.current(ontoAPanel('e', ['plan']));
      await act(() => answer);
      const inverse = vi.fn(() => send.current({ name: 'remove_item_from_panel', payload: { commandId: crypto.randomUUID(), issuedAt: '2026-11-20T10:00:01.000Z', workspaceId: 'ws', itemId: 'e', panelId: 'scenes' } }));

      await act(() => putCardsBackBefore(send.current as never, 'ws', [answer], inverse)());

      await waitFor(() => expect(sends.mock.calls.slice(-2).map(([name, payload]) => [name, (payload as { cardIds?: string[] }).cardIds])).toEqual([
        ['put_cards_back', ['card-e']],
        ['remove_item_from_panel', undefined],
      ]));
    });
  });
});
