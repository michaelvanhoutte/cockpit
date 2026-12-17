import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, sendCommand, uploadAttachment } from '../../../src/api/client';

/**
 * F1, with `fetch` replaced at the network's edge: the outbox gives up on a
 * capture or an upload that takes too long, and what it gives up on has to
 * stop rather than go on beside its own retry (`captureOutboxSender.tsx`).
 * When it gives up is tests/unit/captureOutboxSender.test.tsx's; this is that
 * stopping it reaches the request at all.
 */

/** The network, which stops a request the moment it is told to, as a browser's does. */
function aNetwork() {
  const stopped: string[] = [];
  vi.stubGlobal(
    'fetch',
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const url = input instanceof Request ? input.url : String(input);
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const stop = () => {
          stopped.push(new URL(url, 'http://localhost').pathname);
          reject(new DOMException('aborted', 'AbortError'));
        };
        if (signal?.aborted) stop();
        else signal?.addEventListener('abort', stop);
      }),
  );
  return stopped;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Offline', () => {
  describe('a capture or a file given up on is stopped, not left running', () => {
    it.each([
      {
        situation: 'a capture',
        send: (signal: AbortSignal) =>
          sendCommand(
            'capture_item',
            {
              commandId: '01a0f83f-c040-749a-b6e6-330d17bc4140',
              issuedAt: '2026-10-01T08:00:00.000Z',
              workspaceId: 'ws-work',
              itemId: '01a0f83f-c040-749a-b6e6-330d17bc4141',
              message: 'Ring the plumber',
            },
            signal,
          ),
        path: '/v1/commands/capture_item',
      },
      {
        situation: 'a file',
        send: (signal: AbortSignal) =>
          uploadAttachment({
            itemId: 'item-1',
            workspaceId: 'ws-work',
            attachmentId: 'file-1',
            commandId: 'command-1',
            file: new File(['bytes'], 'receipt.png', { type: 'image/png' }),
            signal,
          }),
        path: '/v1/items/item-1/attachments',
      },
    ])('stops $situation once it is given up on', async ({ send, path }) => {
      const stopped = aNetwork();
      const givingUp = new AbortController();

      const sending = send(givingUp.signal);
      givingUp.abort();

      await expect(sending).rejects.toThrow();
      expect(stopped).toEqual([path]);
    });
  });
});

describe('Whiteboard', () => {
  describe('a change to a whiteboard is sent to its own address, as every change is', () => {
    it('posts placing a card to the place-card address, with what was sent', async () => {
      const sent: { path: string; body: unknown }[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://localhost'), init);
        sent.push({ path: new URL(request.url, 'http://localhost').pathname, body: await request.json() });
        return new Response(JSON.stringify({ ok: true, applied: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      const payload = {
        commandId: '01a0f83f-c040-749a-b6e6-330d17bc4150',
        issuedAt: '2026-10-01T08:00:00.000Z',
        workspaceId: 'ws-work',
        cardId: '01a0f83f-c040-749a-b6e6-330d17bc4151',
        panelId: '01a0f83f-c040-749a-b6e6-330d17bc4153',
        itemId: '01a0f83f-c040-749a-b6e6-330d17bc4152',
        boxId: null,
        x: 10,
        y: 20,
      };

      expect(await sendCommand('place_card', payload)).toEqual({ ok: true, applied: true });
      expect(sent).toEqual([{ path: '/v1/commands/place_card', body: payload }]);
    });
  });
});

describe('Across the app', () => {
  describe('the web app knows which addresses the API has', () => {
    it('refuses an address the API does not have when the code is type checked', () => {
      // Held by the type check, not the run: a client type that fell back to
      // `any` would accept this, and the line below then fails as an unused
      // expectation. Reading the property sends nothing.
      // @ts-expect-error - there is no such address
      const address = api.v1?.nowhere;
      expect(address).toBeDefined();
    });
  });
});
